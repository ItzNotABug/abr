import { appwriteDir, readCompose } from '../appwrite/compose';
import { describeInstall } from '../appwrite/install';
import { answers, start } from '../appwrite/stack';
import { composeKey } from '../appwrite/volumes';
import { writeDetails, type BackupDetails } from '../archive/details';
import { backupsDir, type BackupFile } from '../archive/library';
import {
    extractBackup,
    readBackup,
    type BackupContents,
} from '../archive/reader';
import { sum } from '../backup/backup';
import type { DatabaseEngine } from '../databases';
import { findShortage, measure, type Disk } from '../docker/disk';
import { docker } from '../docker/docker';
import { Temporary } from '../docker/temporary';
import { AbrError } from '../errors';
import { formatSize } from '../format';
import type { Interrupt } from '../interrupt';
import { followVolumes, type Progress } from '../progress';
import { completeFolder, setFolderAside } from './folder';
import { findRemoval, type Removal } from './removal';

/** A checked backup & what it replaces. Nothing is changed yet. */
export interface RestorePlan {
    file: BackupFile;
    contents: BackupContents;
    removal: Removal;
    /** The bytes of the volumes that are here now. */
    current: Map<string, number>;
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
    /** Files taken from there, as the backup didn't have them. */
    copiedFiles: string[];
    /** How the services differ from those before, `null` if they don't. */
    otherServices: string | null;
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

/** Finds what a checked backup would replace. Fails if it can't be restored, before anything changes. */
export async function planRestore(
    file: BackupFile,
    contents: BackupContents,
): Promise<RestorePlan> {
    const removal = await findRemoval(contents);
    requireRemovable(removal);
    const { sizes, docker: disk } = await measure(
        removal.volumes.map(({ name }) => name),
        backupsDir(),
    );
    requireSpace(contents, file.details, disk, sum(sizes.values()));
    return { file, contents, removal, current: sizes };
}

/** Replaces the current install with the backup & starts it. Only after a person agreed to the plan. */
export async function restoreBackup(
    { file, contents, removal }: RestorePlan,
    { passphrase, interrupt, progress }: RestoreOptions,
): Promise<RestoreResult> {
    const { volumes, dumps } = contents;
    const { details } = file;
    const sizes = new Map(
        [...volumes].map(([volume, size]) => [
            volume,
            details?.volumes[volume] ?? size,
        ]),
    );
    progress.plan([
        'Remove the current Appwrite',
        'Restore volumes and files',
        ...dumps.map(({ name }) => `Load ${name}`),
        'Start Appwrite',
    ]);
    progress.volumes(sizes);

    const temporary = new Temporary();
    const startedAt = Date.now();
    let oldFolder: string | null = null;
    let copiedFiles = removal.filesNotInBackup;
    let otherServices: string | null = null;
    let changing = true;
    interrupt.onForce(() => {
        temporary.removeNow();
        if (changing) progress.warn(incomplete);
    });

    try {
        await interrupt.guard(
            () =>
                progress.warn(
                    'Stopping now leaves Appwrite incomplete. Press Ctrl+C again to stop anyway.',
                ),
            async () => {
                progress.next();
                progress.appwrite('stopped');
                await removeInstall(removal);
                if (removal.folder) {
                    oldFolder = await setFolderAside(removal.filesNotInBackup);
                }

                progress.next();
                await createVolumes(volumes.keys());
                await extractBackup(file, volumes.keys(), {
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
                const { copied, services } = await completeFolder(
                    dumps.length
                        ? '"abr restore" again'
                        : `"docker compose up -d" in ${appwriteDir()}`,
                );
                copiedFiles = [...copiedFiles, ...copied];
                otherServices = compareServices(removal.services, services);
                if (otherServices) progress.warn(otherServices);
                await loadDumps(dumps, sizes, progress);
            },
        );
    } catch (error) {
        progress.warn(incomplete);
        throw error;
    } finally {
        await temporary.remove();
    }
    changing = false;

    progress.next();
    progress.appwrite('starting');
    await start();
    const isUp = await answers(interrupt.signal);
    if (isUp) progress.appwrite('running');

    const downtime = Date.now() - startedAt;
    if (details) rememberDowntime(file, details, downtime);
    return { oldFolder, copiedFiles, otherServices, downtime, answers: isUp };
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

/** For the next restore's estimate, which works without it too. */
function rememberDowntime(
    file: BackupFile,
    details: BackupDetails,
    restoreDowntime: number,
): void {
    try {
        writeDetails(file.path, { ...details, restoreDowntime });
    } catch {}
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
            'com.docker.compose.project=appwrite',
            '--label',
            `com.docker.compose.volume=${composeKey(volume)}`,
            volume,
        ]);
    }
}

async function loadDumps(
    dumps: DatabaseEngine[],
    sizes: Map<string, number>,
    progress: Progress,
): Promise<void> {
    if (dumps.length === 0) return;
    const { databases } = describeInstall(await readCompose(), appwriteDir());
    for (const engine of dumps) {
        progress.next();
        const database = databases.find((found) => found.engine === engine);
        if (!database) {
            throw new AbrError(
                `The backup has a copy of ${engine.name}, but its Compose files have no such service.`,
            );
        }
        const size = sizes.get(engine.volume) ?? 0;
        await engine.loadDump(database, (share) =>
            progress.moved(engine.volume, share * size),
        );
        progress.moved(engine.volume, size);
    }
}

function requireRemovable({ volumes }: Removal): void {
    const users = new Set(volumes.flatMap(({ usedBy }) => usedBy));
    if (users.size) {
        throw new AbrError(
            `Containers that aren’t part of Appwrite use its volumes: ${[...users].join(', ')}.`,
            'Remove them, then try again. Nothing was changed.',
        );
    }
}

/** How much larger a loaded dump can be, for backups that don't say it. */
const dumpGrowth = 15;

/** Fails if the backup won't fit. Once the current install is gone, there's no way back. */
function requireSpace(
    { volumes, dumps }: BackupContents,
    details: BackupDetails | null,
    disk: Disk,
    freed: number,
): void {
    const archive = sum(volumes.values());
    const loaded = dumps.map(
        ({ volume }) =>
            details?.volumes[volume] ?? (volumes.get(volume) ?? 0) * dumpGrowth,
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
}
