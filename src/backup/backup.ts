import type { Install } from '../appwrite/install';
import { answers, Stack } from '../appwrite/stack';
import { writeDetails } from '../archive/details';
import {
    describeBackup,
    newBackupPath,
    type BackupFile,
} from '../archive/library';
import {
    finishArchive,
    removePartial,
    removePartialNow,
    writeArchive,
} from '../archive/writer';
import { appwriteDir } from '../appwrite/compose';
import type { InstalledDatabase, LiveDatabase, Snapshot } from '../databases';
import type { Measure } from '../docker/disk';
import { Temporary } from '../docker/temporary';
import { AbrError, describe } from '../errors';
import type { Interrupt } from '../interrupt';
import { followVolumes, type Progress } from '../progress';
import type { BackupType } from './types';

export interface BackupOptions {
    install: Install;
    /** Of the volumes that exist, a subset of the install's. */
    measure: Measure;
    type: BackupType;
    /** Encrypts the backup, if any. */
    passphrase: string | null;
    interrupt: Interrupt;
    progress: Progress;
}

export interface BackupResult {
    file: BackupFile;
    /** How long Appwrite was paused or stopped, in milliseconds. */
    downtime: number;
}

/** Makes a backup. Appwrite runs again & nothing temporary is left when this returns, throws or is interrupted. */
export async function createBackup({
    install,
    measure,
    type,
    passphrase,
    interrupt,
    progress,
}: BackupOptions): Promise<BackupResult> {
    const { signal } = interrupt;
    const { sizes } = measure;
    const volumes = [...sizes.keys()];
    const databases = await findRunning(install, volumes, type, progress);
    const snapshots = new Map<string, Snapshot>();

    progress.plan([
        ...databases.map(({ engine }) =>
            engine.dump ? `Dump ${engine.name}` : `Snapshot ${engine.name}`,
        ),
        ...interruptionSteps[type.interruption].before,
        'Write the file',
        ...interruptionSteps[type.interruption].after,
    ]);
    progress.volumes(sizes);

    const file = newBackupPath(passphrase !== null);
    const temporary = new Temporary();
    const stack = new Stack();
    const startedAt = Date.now();
    let interruptedAt = 0;
    let downtime = 0;
    let writing = { bytes: 0, duration: 0 };

    interrupt.onForce(() => {
        warnLeft(temporary.removeNow(), progress);
        removePartialNow(file);
        warnDown(stack, progress);
    });
    try {
        for (const { engine, live } of databases) {
            const { volume } = engine;
            const size = sizes.get(volume) ?? 0;
            progress.next();
            const snapshot = await engine.snapshot(live, {
                temporary,
                signal,
                onProgress: (share) => progress.moved(volume, share * size),
            });
            snapshots.set(volume, snapshot);
            if (engine.dump) progress.moved(volume, size);
        }

        if (type.interruption !== 'none') {
            progress.next();
            interruptedAt = Date.now();
            if (type.interruption === 'pause') {
                progress.appwrite('paused');
                await stack.pause();
            } else {
                progress.appwrite('stopped');
                await stack.stop();
            }
            await requireQuiet(install.databases);
        }

        progress.next();
        const writingSince = Date.now();
        const inFile = new Map(
            volumes.map((volume) => [
                volume,
                snapshots.get(volume)?.size ?? sizes.get(volume) ?? 0,
            ]),
        );
        const changed = await writeArchive(
            file,
            {
                volumes,
                snapshots,
                files: install.files,
                leftOut: measure.leftOut,
            },
            passphrase,
            temporary,
            signal,
            followVolumes(inFile, (volume, bytes) => {
                // a dump's volume is done already.
                if (snapshots.get(volume)?.size === undefined) {
                    progress.moved(volume, bytes);
                }
            }),
        );
        for (const [volume, size] of sizes) progress.moved(volume, size);
        writing = {
            bytes: sum(inFile.values()),
            duration: Date.now() - writingSince,
        };
        requireUnchanged(changed, install.databases, snapshots);
        warnChanged(changed, progress);
    } catch (error) {
        await removePartial(file);
        throw error;
    } finally {
        if (interruptedAt) {
            if (!signal.aborted) progress.next();
            await bringBack(stack, type, progress, signal);
            downtime = Date.now() - interruptedAt;
        }
        warnLeft(await temporary.remove(), progress);
    }

    // after Appwrite is back, writing the last bytes to the disk can take a while.
    await finishArchive(file);
    if (stack.rescue) {
        throw new AbrError(
            `The backup is complete, but Appwrite is still down: ${file}`,
            `Run "${stack.rescue}" in ${appwriteDir()}.`,
        );
    }

    try {
        writeDetails(file, {
            appwrite: install.version,
            type: type.id,
            volumes: Object.fromEntries(sizes),
            duration: Date.now() - startedAt,
            downtime,
            writing,
        });
    } catch (error) {
        progress.warn(
            `The backup is fine, only the file with its details could not be saved: ${describe(error).message}`,
        );
    }
    return { file: describeBackup(file), downtime };
}

const interruptionSteps = {
    none: { before: [], after: [] },
    pause: { before: ['Pause Appwrite'], after: ['Resume Appwrite'] },
    stop: { before: ['Stop Appwrite'], after: ['Start Appwrite'] },
};

/** The running databases a hot backup has to copy first, none for the other types. */
async function findRunning(
    install: Install,
    volumes: string[],
    type: BackupType,
    progress: Progress,
): Promise<(InstalledDatabase & { live: LiveDatabase })[]> {
    const found = [];
    for (const database of install.databases) {
        const { engine, isMain } = database;
        // never started, so there's nothing to back up.
        if (!volumes.includes(engine.volume)) {
            if (!isMain) continue;
            throw new AbrError(
                `${engine.name}’s volume ${engine.volume} doesn’t exist.`,
                'Start Appwrite once, then try again.',
            );
        }

        const live = await engine.inspect(database);
        if (live && !engine.keepsDataInVolume(live)) {
            const problem = `${engine.name} keeps its data outside of its volume here`;
            if (isMain) {
                throw new AbrError(
                    `${problem}, so ABR can’t back it up.`,
                    'Appwrite 1.9 does this with PostgreSQL. Upgrade Appwrite first.',
                );
            }
            progress.warn(`${problem}, so it’s not in the backup.`);
            continue;
        }
        if (type.interruption !== 'none') continue;
        if (live?.status !== 'running') {
            throw new AbrError(
                `A hot backup needs ${engine.name} running, its container is ${live?.status ?? 'missing'}.`,
                'Start Appwrite and try again, or make a semi-hot backup.',
            );
        }
        found.push({ ...database, live });
    }
    return found;
}

/** Fails if a database still runs although Appwrite is paused or stopped, e.g. one that keeps restarting. */
async function requireQuiet(databases: InstalledDatabase[]): Promise<void> {
    for (const database of databases) {
        const live = await database.engine.inspect(database);
        if (live && ['running', 'restarting'].includes(live.status)) {
            throw new AbrError(
                `${database.engine.name} could not be paused or stopped, its container is ${live.status}.`,
                `Look at "docker logs ${database.container}", then try again.`,
            );
        }
    }
}

/** Fails if a database's own files changed while they were archived: something else writes to them. */
function requireUnchanged(
    changed: string[],
    databases: InstalledDatabase[],
    snapshots: Map<string, Snapshot>,
): void {
    for (const { engine } of databases) {
        if (snapshots.has(engine.volume)) continue;
        if (changed.some((name) => name.startsWith(`${engine.volume}/`))) {
            throw new AbrError(
                `${engine.name}’s files changed while they were copied, so the backup would be broken.`,
                `Stop whatever else uses the volume ${engine.volume}, then try again.`,
            );
        }
    }
}

function warnChanged(changed: string[], progress: Progress): void {
    if (changed.length === 0) return;
    const names = changed.slice(0, 3).join(', ');
    progress.warn(
        `${changed.length === 1 ? 'A file' : `${changed.length} files`} changed or disappeared while copying, as Appwrite was in use: ${names}${changed.length > 3 ? ', …' : ''}`,
    );
}

/** Brings Appwrite back. A failure is only reported, so it can't hide why the backup failed. */
async function bringBack(
    stack: Stack,
    { interruption }: BackupType,
    progress: Progress,
    signal: AbortSignal,
): Promise<void> {
    try {
        await stack.bringBack();
        // a resumed Appwrite answers right away.
        if (interruption === 'stop') {
            progress.appwrite('starting');
            await answers(signal);
        }
        progress.appwrite('running');
    } catch (error) {
        progress.warn(describe(error).message);
        warnDown(stack, progress);
    }
}

function warnDown({ rescue }: Stack, progress: Progress): void {
    if (rescue) {
        progress.warn(
            `Appwrite is still down. Bring it back with "${rescue}" in ${appwriteDir()}.`,
        );
    }
}

function warnLeft(volumes: string[], progress: Progress): void {
    if (volumes.length) {
        progress.warn(
            `A copy of the database could not be removed. Remove it with "docker volume rm ${volumes.join(' ')}".`,
        );
    }
}

export function sum(numbers: Iterable<number>): number {
    let total = 0;
    for (const number of numbers) total += number;
    return total;
}
