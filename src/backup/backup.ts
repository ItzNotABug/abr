import type { Install } from '../appwrite/install';
import { Stack } from '../appwrite/stack';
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
import type { Progress } from '../progress';
import type { BackupType } from './types';

export interface BackupOptions {
    install: Install;
    /** The volumes that exist, a subset of the install's. */
    measure: Measure;
    type: BackupType;
    /** Encrypts the backup, if any. */
    passphrase: string | null;
    interrupt: Interrupt;
    progress: Progress;
}

export interface BackupResult {
    file: BackupFile;
    /** The bytes before compression. */
    contentSize: number;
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
    const volumes = [...measure.sizes.keys()];
    const contentSize = sum(measure.sizes.values());
    const databases = await findRunning(install, volumes, type, progress);
    const snapshots = new Map<string, Snapshot>();

    progress.plan([
        ...databases.map(({ engine }) => `Copy ${engine.name}`),
        ...interruptionSteps[type.interruption].before,
        'Write the backup',
        ...interruptionSteps[type.interruption].after,
    ]);

    const file = newBackupPath(passphrase !== null);
    const temporary = new Temporary();
    const stack = new Stack();
    let interruptedAt = 0;
    let downtime = 0;

    interrupt.onForce(() => {
        warnLeft(temporary.removeNow(), progress);
        removePartialNow(file);
        warnDown(stack, progress);
    });
    try {
        for (const { engine, live } of databases) {
            progress.next();
            snapshots.set(
                engine.volume,
                await engine.snapshot(live, temporary, signal),
            );
        }

        if (type.interruption !== 'none') {
            progress.next();
            interruptedAt = Date.now();
            await (type.interruption === 'pause'
                ? stack.pause()
                : stack.stop());
            await requireQuiet(install.databases);
        }

        progress.next();
        const changed = await writeArchive(
            file,
            { volumes, snapshots, files: install.files },
            passphrase,
            temporary,
            signal,
            (bytes) =>
                progress.amount(Math.min(bytes, contentSize), contentSize),
        );
        requireUnchanged(changed, install.databases, snapshots);
        warnChanged(changed, progress);
    } catch (error) {
        await removePartial(file);
        throw error;
    } finally {
        if (interruptedAt) {
            if (!signal.aborted) progress.next();
            await bringBack(stack, progress);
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
    return { file: describeBackup(file), contentSize, downtime };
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
async function bringBack(stack: Stack, progress: Progress): Promise<void> {
    try {
        await stack.bringBack();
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
