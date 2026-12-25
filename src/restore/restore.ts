import { appwriteDir } from '../appwrite/compose';
import { answers, start } from '../appwrite/stack';
import { composeKey, project } from '../appwrite/volumes';
import { backupsDir, type BackupFile } from '../archive/library';
import {
    extractVolumes,
    readBackup,
    type BackupContents,
} from '../archive/reader';
import { sum } from '../backup/backup';
import type { InstalledDatabase } from '../databases';
import { findShortage, measure } from '../docker/disk';
import { docker, requireImage } from '../docker/docker';
import { Temporary } from '../docker/temporary';
import { AbrError, DockerError } from '../errors';
import { formatSize } from '../format';
import type { Interrupt } from '../interrupt';
import { followVolumes, type Progress } from '../progress';
import { readCurrent } from './current';
import {
    finishFolder,
    swapFolders,
    unpackFolder,
    type NewFolder,
} from './folder';
import { findRemoval, type Removal } from './removal';

/** A checked backup & what it replaces. Nothing is changed yet. */
export interface RestorePlan {
    file: BackupFile;
    contents: BackupContents;
    removal: Removal;
    /** The bytes of the volumes that are here now. */
    current: Map<string, number>;
    /** The backup's `appwrite` folder, ready next to the current one. */
    folder: NewFolder;
    /** How the services will differ from those that are here now, `null` if they don't. */
    otherServices: string | null;
}

export interface RestoreOptions {
    /** `null` if the backup isn't encrypted. */
    passphrase: string | null;
    interrupt: Interrupt;
    progress: Progress;
}

export interface RestoreResult {
    /** The name of the folder with the replaced install's files, if there was one. */
    oldFolder: string | null;
    /** How long Appwrite was off, in milliseconds. */
    downtime: number;
    /** `false` if Appwrite was started, but didn't answer for a few minutes. */
    answers: boolean;
}

/** Reads the whole backup, so that a damaged one is found before anything changes. */
export async function checkBackup(
    file: BackupFile,
    { passphrase, interrupt, progress }: RestoreOptions,
): Promise<BackupContents> {
    progress.plan(['Check the backup']);
    progress.next();
    const temporary = new Temporary();
    interrupt.onForce(() => temporary.removeNow());
    try {
        return await readBackup(file, {
            passphrase,
            temporary,
            signal: interrupt.signal,
            onProgress: (bytes) => progress.amount(bytes, file.size),
        });
    } finally {
        await temporary.remove();
    }
}

/**
 * Finds what a checked backup would replace, & prepares its `appwrite` folder. Fails if it can't be restored, before
 * anything changes.
 */
export async function planRestore(
    file: BackupFile,
    contents: BackupContents,
    { passphrase, interrupt }: RestoreOptions,
): Promise<RestorePlan> {
    const removal = await findRemovable(contents);
    const sizes = await requireSpace(file, contents, removal);

    const temporary = new Temporary();
    interrupt.onForce(() => temporary.removeNow());
    const folder = await unpackFolder(
        file,
        contents,
        removal.filesNotInBackup,
        { passphrase, temporary, signal: interrupt.signal },
    ).finally(() => temporary.remove());
    return {
        file,
        contents,
        removal,
        current: sizes,
        folder,
        otherServices: compareServices(removal.services, folder.services),
    };
}

/** What a backup replaces now. Fails if ABR can't remove all of it. */
async function findRemovable(contents: BackupContents): Promise<Removal> {
    const removal = await findRemoval(contents, await readCurrent());
    const users = new Set(removal.volumes.flatMap(({ usedBy }) => usedBy));
    if (users.size) {
        throw new AbrError(
            `Containers that aren’t part of Appwrite use its volumes: ${[...users].join(', ')}.`,
            'If Appwrite builds a function or site, wait until it’s done. Otherwise remove them, then try again. Nothing was changed.',
        );
    }
    return removal;
}

/**
 * Looks again right before the deletion. Appwrite ran on while the question was open & images were downloaded, so a
 * build may use a volume by now, or the disk is fuller.
 */
async function checkAgain({
    file,
    contents,
    removal,
}: RestorePlan): Promise<Removal> {
    await requireSpace(file, contents, removal);
    const found = await findRemovable(contents);
    const known = removal.volumes.map(({ name }) => name);
    const added = found.volumes.filter(({ name }) => !known.includes(name));
    if (added.length) {
        throw new AbrError(
            `Appwrite has new volumes since ABR asked: ${added.map(({ name }) => name).join(', ')}.`,
            'Start the restore again to see what it replaces. Nothing was changed.',
        );
    }
    return found;
}

/** Replaces the current install with the backup & starts it. Only after a person agreed to the plan. */
export async function restoreBackup(
    plan: RestorePlan,
    { passphrase, interrupt, progress }: RestoreOptions,
): Promise<RestoreResult> {
    const { file, contents, folder } = plan;
    const { volumes, dumps } = contents;
    const { details } = file;
    const sizes = new Map(
        [...volumes].map(([volume, size]) => [
            volume,
            details?.volumes[volume] ?? size,
        ]),
    );
    progress.plan([
        ...(folder.images.length ? ['Download images'] : []),
        'Remove the current Appwrite',
        'Restore volumes and files',
        ...dumps.map(({ name }) => `Load ${name}`),
        'Start Appwrite',
    ]);
    progress.volumes(sizes);

    const temporary = new Temporary();
    let startedAt = Date.now();
    let oldFolder: string | null = null;
    let changing = false;
    interrupt.onForce(() => {
        temporary.removeNow();
        if (changing) progress.warn(incomplete);
    });

    try {
        if (folder.images.length) {
            // Appwrite still runs. An image that can't be downloaded must not be found out after it's gone.
            progress.next();
            await downloadImages(folder.images, interrupt.signal);
        }
        await interrupt.guard(
            () =>
                progress.warn(
                    'Stopping now leaves Appwrite incomplete. Press Ctrl+C again to stop anyway.',
                ),
            async () => {
                progress.next();
                const removal = await checkAgain(plan);
                oldFolder = await swapFolders(folder.moved);
                changing = true;
                startedAt = Date.now();
                progress.appwrite('stopped');
                await removeInstall(removal);

                progress.next();
                await createVolumes(volumes.keys());
                await extractVolumes(file, volumes.keys(), {
                    passphrase,
                    temporary,
                    signal: interrupt.signal,
                    onProgress: followVolumes(volumes, (volume, bytes) => {
                        const isDump = dumps.some(
                            (engine) => engine.volume === volume,
                        );
                        // these are only there once they're loaded.
                        if (!isDump) progress.moved(volume, bytes);
                    }),
                });
                for (const [volume, size] of sizes) {
                    if (!dumps.some((engine) => engine.volume === volume)) {
                        progress.moved(volume, size);
                    }
                }
                await loadDumps(folder.databases, sizes, progress, {
                    temporary,
                    signal: interrupt.signal,
                });
                await finishFolder();
                changing = false;
            },
        );
    } catch (error) {
        if (changing) progress.warn(incomplete);
        throw error;
    } finally {
        await temporary.remove();
    }

    progress.next();
    progress.appwrite('starting');
    try {
        await start();
    } catch (error) {
        throw new AbrError(
            `All data is restored, but Appwrite didn’t start: ${error instanceof Error ? error.message : error}`,
            `Once that’s fixed, run "docker compose up -d" in ${appwriteDir()}.`,
            { cause: error },
        );
    }
    const isUp = await answers(interrupt.signal);
    if (isUp) progress.appwrite('running');
    return { oldFolder, downtime: Date.now() - startedAt, answers: isUp };
}

async function downloadImages(
    images: string[],
    signal: AbortSignal,
): Promise<void> {
    for (const image of images) {
        try {
            await requireImage(image, signal);
        } catch (error) {
            if (!(error instanceof DockerError)) throw error;
            throw new AbrError(
                `Appwrite needs the image ${image}, which can’t be downloaded: ${error.message}`,
                'Nothing was changed, Appwrite runs as before.',
                { cause: error },
            );
        }
    }
}

const incomplete =
    'Appwrite is incomplete now. Run "abr restore" again to replace it.';

/** Tells what starts now that didn't before, & the other way round. `null` if it's the same, or nothing was here. */
export function compareServices(
    before: string[] | null,
    after: string[],
): string | null {
    if (!before) return null;
    const without = (all: string[], others: string[]) =>
        all.filter((service) => !others.includes(service)).join(', ');
    const started = without(after, before);
    const gone = without(before, after);
    const changes = [
        ...(started ? [`also starts ${started}`] : []),
        ...(gone ? [`doesn’t start ${gone}`] : []),
    ];
    return changes.length
        ? `Unlike before, Appwrite ${changes.join(' and ')}. That’s how the backup’s Compose files have it.`
        : null;
}

async function removeInstall({ containers, volumes }: Removal): Promise<void> {
    if (containers.length) {
        // with their anonymous volumes, e.g. those of MongoDB's image.
        await docker(['rm', '-f', '-v', ...containers], { untimed: true });
    }
    if (volumes.length) {
        await docker(
            ['volume', 'rm', '-f', ...volumes.map(({ name }) => name)],
            {
                untimed: true,
            },
        );
    }
}

/** With Compose's own labels, it warns about volumes that it didn't create. */
async function createVolumes(volumes: Iterable<string>): Promise<void> {
    for (const volume of volumes) {
        await docker([
            'volume',
            'create',
            '--label',
            `com.docker.compose.project=${project}`,
            '--label',
            `com.docker.compose.volume=${composeKey(volume)}`,
            volume,
        ]);
    }
}

async function loadDumps(
    databases: InstalledDatabase[],
    sizes: Map<string, number>,
    progress: Progress,
    options: { temporary: Temporary; signal: AbortSignal },
): Promise<void> {
    for (const database of databases) {
        const { engine } = database;
        const size = sizes.get(engine.volume) ?? 0;
        progress.next();
        await engine.loadDump(database, {
            ...options,
            onProgress: (share) => progress.moved(engine.volume, share * size),
        });
        progress.moved(engine.volume, size);
    }
}

/** How much larger a loaded dump can be, for backups that don't say it. */
const dumpGrowth = 15;

/**
 * Fails if the backup won't fit. Once the current install is gone, there's no way back.
 *
 * @returns the bytes of each volume that a restore removes.
 */
async function requireSpace(
    { details }: BackupFile,
    { volumes, dumps }: BackupContents,
    removal: Removal,
): Promise<Map<string, number>> {
    const { sizes, docker: disk } = await measure(
        removal.volumes.map(({ name }) => name),
        backupsDir(),
    );
    const freed = sum(sizes.values());
    const archive = sum(volumes.values());
    const loaded = dumps.map(
        ({ volume, loadSpace }) =>
            loadSpace +
            (details?.volumes[volume] ??
                (volumes.get(volume) ?? 0) * dumpGrowth),
    );
    const shortage = findShortage([
        [{ ...disk, free: disk.free + freed }, archive + sum(loaded)],
    ]);
    if (shortage) {
        throw new AbrError(
            `The backup needs ${formatSize(shortage.need)} on Docker’s disk, but only ${formatSize(shortage.free)} would be free.`,
            'Free some space, then try again. Nothing was changed.',
        );
    }
    return sizes;
}
