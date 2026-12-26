import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir } from '../appwrite/compose';
import { isUnfinished, unfinishedMark } from '../appwrite/install';
import { startAppwrite, waitUntilUp } from '../appwrite/stack';
import { composeKey, project } from '../appwrite/volumes';
import { extractVolumes } from '../archive/reader';
import type { InstalledDatabase } from '../databases';
import { docker, requireImage } from '../docker/docker';
import { rename } from '../docker/files';
import { Temporary } from '../docker/temporary';
import { AbrError, describe, DockerError } from '../errors';
import { followVolumes, type Progress } from '../progress';
import { stagedDir } from './folder';
import {
    checkAgain,
    type Replaced,
    type RestoreOptions,
    type RestorePlan,
} from './plan';

export interface RestoreResult {
    /** The name of the folder with the replaced install's files, if there was one. */
    oldFolder: string | null;
    /** How long Appwrite was off, in milliseconds. */
    downtime: number;
    /** `false` if Appwrite was started, but didn't answer for a few minutes. */
    isUp: boolean;
}

/** Replaces the current install with the backup and starts it. Only after the user agreed to the plan. */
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
    progress.volumes(sizes, new Set(dumps.map(({ volume }) => volume)));

    const temporary = new Temporary();
    let startedAt = Date.now();
    let oldFolder: string | null = null;
    let changing = false;
    interrupt.onForce(() => {
        temporary.removeLater();
        if (changing) progress.warn(incomplete);
    });

    try {
        if (folder.images.length) {
            // while Appwrite still runs: if an image can't be downloaded, nothing is lost.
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
                const old = await checkAgain(plan);
                oldFolder = await swapFolders(folder.moved);
                changing = true;
                startedAt = Date.now();
                progress.appwrite('stopped');
                await removeInstall(old);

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
                        if (isDump) return;
                        // tar's headers count too.
                        const size = sizes.get(volume) ?? 0;
                        progress.moved(volume, Math.min(bytes, size));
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
                fs.rmSync(path.join(appwriteDir(), unfinishedMark), {
                    force: true,
                });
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
        await startAppwrite();
    } catch (error) {
        throw new AbrError(
            `All data is restored, but Appwrite didn’t start: ${describe(error).message}`,
            `Once that’s fixed, run "docker compose up -d" in ${appwriteDir()}.`,
            { cause: error },
        );
    }
    const isUp = await waitUntilUp(interrupt.signal);
    if (isUp) progress.appwrite('running');
    return { oldFolder, downtime: Date.now() - startedAt, isUp };
}

/**
 * Puts the new folder in place of the current one, which is kept under another name. If a part of it fails, everything
 * is as before.
 *
 * @returns the current one's new name, `null` if there was none.
 */
export async function swapFolders(moved: string[]): Promise<string | null> {
    const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    // so that nobody takes the leftovers of a failed restore for the old install.
    const name = isUnfinished() ? 'unfinished' : 'old';
    const oldDir = path.join(process.cwd(), `appwrite-${name}-${time}`);
    const hasOld = fs.existsSync(appwriteDir());
    const undo: [from: string, to: string][] = [];
    const move = async (from: string, to: string) => {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        await rename(from, to);
        undo.unshift([to, from]);
    };

    try {
        if (hasOld) await move(appwriteDir(), oldDir);
        for (const name of moved) {
            const target = path.join(stagedDir(), name);
            // the backup may have some of the folder's files, but not all.
            fs.rmSync(target, { recursive: true, force: true });
            await move(path.join(oldDir, name), target);
        }
        await move(stagedDir(), appwriteDir());
    } catch (error) {
        for (const [from, to] of undo) await rename(from, to);
        throw new AbrError(
            `The appwrite folder can’t be replaced: ${describe(error).message}`,
            'ABR has to rename it, which fails e.g. if it’s a mount point. Nothing was changed.',
            { cause: error },
        );
    }
    return hasOld ? path.basename(oldDir) : null;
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

async function removeInstall({ containers, volumes }: Replaced): Promise<void> {
    if (containers.length) {
        // with their anonymous volumes, e.g. those of MongoDB's image.
        await docker(['rm', '-f', '-v', ...containers], { untimed: true });
    }
    if (volumes.length) {
        await docker(['volume', 'rm', '-f', ...volumes], { untimed: true });
    }
}

/** Creates them with Compose's labels, as it warns about volumes without them. */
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
            volume: engine.volume,
            folder: '',
            size,
            onProgress: (fraction) =>
                progress.moved(engine.volume, fraction * size),
        });
        progress.moved(engine.volume, size);
    }
}
