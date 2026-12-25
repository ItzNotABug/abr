import type { Install } from '../appwrite/install';
import { answers, pausedServices, Stack } from '../appwrite/stack';
import { redisVolume } from '../appwrite/volumes';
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
import { appwriteDir, compose } from '../appwrite/compose';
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
    /** Marks it, so that a later one may delete it. */
    scheduled: boolean;
    interrupt: Interrupt;
    progress: Progress;
}

export interface BackupResult {
    file: BackupFile;
    /** How long Appwrite was paused or stopped, in milliseconds. */
    downtime: number;
    /** `false` if Appwrite was started again, but didn't answer for a few minutes. */
    answers: boolean;
}

/** Makes a backup. Appwrite runs again & nothing temporary is left when this returns, throws or is interrupted. */
export async function createBackup({
    install,
    measure,
    type,
    passphrase,
    scheduled,
    interrupt,
    progress,
}: BackupOptions): Promise<BackupResult> {
    const { signal } = interrupt;
    const { sizes } = measure;
    const volumes = [...sizes.keys()];
    await requireNotPaused();
    requireData(install.databases, sizes);
    const databases = await findRunning(install, volumes, type, progress);
    const frozen = databases.filter(
        ({ engine }) => engine.method === 'snapshot',
    );
    const copies = databases.filter((database) => !frozen.includes(database));
    const snapshots = new Map<string, Snapshot>();

    progress.plan([
        ...[...frozen, ...copies].map(
            ({ engine }) => `${verbs[engine.method]} ${engine.name}`,
        ),
        ...interruptionSteps[type.interruption].before,
        // it starts with what's frozen, while the others are copied.
        copies.length ? 'Write the rest' : 'Write the file',
        ...interruptionSteps[type.interruption].after,
    ]);
    const copied = new Set(copies.map(({ engine }) => engine.volume));
    progress.volumes(sizes, copied);

    const file = newBackupPath(passphrase !== null);
    const temporary = new Temporary();
    const stack = new Stack();
    const startedAt = Date.now();
    let interruptedAt = 0;
    let downtime = 0;
    let isUp = true;
    let writing = { bytes: 0, duration: 0 };
    // whether its last save worked, as far as ABR knows.
    let isRedisFine = true;
    const failed = new AbortController();
    let running: Promise<unknown>[] = [];

    interrupt.onForce(() => {
        warnLeft(temporary.removeNow(), progress);
        removePartialNow(file);
        warnDown(stack, progress);
    });
    try {
        const options = {
            temporary,
            signal: AbortSignal.any([signal, failed.signal]),
        };
        for (const { engine, live } of frozen) {
            progress.next();
            const snapshot = await engine.snapshot(live, {
                ...options,
                volume: engine.volume,
                onProgress() {},
            });
            snapshots.set(engine.volume, snapshot);
        }
        const pending = await Promise.all(
            copies.map(async ({ engine, live }) => {
                // the archive needs the volume before anything is in it.
                const target = await temporary.volume(engine.id);
                snapshots.set(engine.volume, { volume: target, folder: '' });
                return { engine, live, target };
            }),
        );

        const save = async (command: 'save' | 'bgsave') => {
            if (!volumes.includes(redisVolume)) return;
            // if ABR is stopped meanwhile, only a `bgsave` goes on & can still fail.
            isRedisFine = command === 'save';
            isRedisFine = await saveRedis(command, progress, options.signal);
        };
        // the plain one is the quickest, & Appwrite pauses in a moment anyway.
        if (type.interruption === 'pause') await save('save');
        if (type.interruption !== 'none') {
            progress.next();
            interruptedAt = Date.now();
            if (type.interruption === 'pause') {
                progress.appwrite('paused');
                await stack.pause();
            } else {
                progress.appwrite('stopped');
                await stack.stop(
                    install.databases.map(({ service }) => service),
                );
            }
            await requireQuiet(install.databases);
        }

        const first = [...frozen, ...copies].map(({ engine }) => engine.volume);
        // Redis is next: it saves while the databases are written, & its jobs are as old as they are.
        if (volumes.includes(redisVolume)) first.push(redisVolume);
        const inFile = new Map(
            [...first, ...volumes].map((volume) => [
                volume,
                sizes.get(volume) ?? 0,
            ]),
        );
        let position = 0;
        let rest = { position, since: 0 };
        const copyAll = async () => {
            for (const { engine, live, target } of pending) {
                const { volume } = engine;
                const size = sizes.get(volume) ?? 0;
                progress.next();
                const snapshot = await engine.snapshot(live, {
                    ...options,
                    volume: target,
                    // half of it is the copy, the other half its way into the file.
                    onProgress: (share) =>
                        progress.moved(volume, (share * size) / 2),
                });
                snapshots.set(volume, snapshot);
                inFile.set(volume, snapshot.size ?? 0);
                progress.moved(volume, size / 2);
            }
            progress.next();
            rest = { position, since: Date.now() };
        };
        const follow = followVolumes(inFile, (volume, bytes) => {
            if (!copied.has(volume)) return progress.moved(volume, bytes);
            const size = sizes.get(volume) ?? 0;
            // unknown until the copy is done.
            const copy = snapshots.get(volume)?.size;
            if (copy) progress.moved(volume, ((1 + bytes / copy) * size) / 2);
        });
        const copying = copyAll();
        // after the copies, so that every job for what's in them is saved.
        const saving =
            type.interruption === 'none'
                ? copying.then(() => save('bgsave'))
                : copying;
        const archive = writeArchive(
            file,
            {
                volumes: [...inFile.keys()],
                ready(volume) {
                    if (snapshots.has(volume) && !copied.has(volume)) return;
                    // a file uploaded during a copy is in the database, so it has to be there.
                    return volume === redisVolume ? saving : copying;
                },
                snapshots,
                files: install.files,
                leftOut: measure.leftOut,
            },
            passphrase,
            temporary,
            options.signal,
            (bytes) => {
                position = bytes;
                follow(bytes);
            },
        );
        running = [archive, copying, saving];
        await Promise.all(running);
        const changed = await archive;
        for (const [volume, size] of sizes) progress.moved(volume, size);
        writing = {
            // since nothing had to wait for a copy anymore.
            bytes: sum(inFile.values()) - rest.position,
            duration: Date.now() - rest.since,
        };
        requireUnchanged(changed, install.databases, snapshots);
        warnChanged(changed, progress);
    } catch (error) {
        // the other one must not run on.
        failed.abort();
        await Promise.allSettled(running);
        await removePartial(file);
        throw error;
    } finally {
        if (interruptedAt) {
            if (!signal.aborted) progress.next();
            isUp = await bringBack(stack, type, progress, signal);
            downtime = Date.now() - interruptedAt;
        }
        warnLeft(await temporary.remove(), progress);
        // now that there's room again.
        if (!isRedisFine) await reviveRedis(progress);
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
            scheduled,
        });
    } catch (error) {
        progress.warn(
            `The backup is fine, only the file with its details could not be saved: ${describe(error).message}`,
        );
    }
    return { file: describeBackup(file), downtime, answers: isUp };
}

const verbs = { snapshot: 'Snapshot', copy: 'Copy', dump: 'Dump' };

const interruptionSteps = {
    none: { before: [], after: [] },
    pause: { before: ['Pause Appwrite'], after: ['Resume Appwrite'] },
    stop: { before: ['Stop Appwrite'], after: ['Start Appwrite'] },
};

/** A backup that was killed leaves Appwrite paused. The next one would find nothing to pause, & nothing to resume. */
async function requireNotPaused(): Promise<void> {
    if (!(await pausedServices()).length) return;
    throw new AbrError(
        'Appwrite is paused, probably by a backup that was killed.',
        `Run "docker compose unpause" in ${appwriteDir()}, then try again.`,
    );
}

/** Even a new database has more. With less, its data is somewhere else & the backup would be worthless. */
const leastData = 1024 * 1024;

function requireData(
    databases: InstalledDatabase[],
    sizes: Map<string, number>,
): void {
    for (const { engine, isMain } of databases) {
        const size = sizes.get(engine.volume);
        if (!isMain || size === undefined || size >= leastData) continue;
        throw new AbrError(
            `The volume ${engine.volume} is almost empty, so ${engine.name} keeps its data somewhere else.`,
            'Appwrite 1.9 does this with PostgreSQL. Upgrade Appwrite first.',
        );
    }
}

/** Whether Redis says so about its saves. */
const askRedis = `is() { redis-cli info persistence | grep -q "^$1"; }`;

/**
 * Redis only writes to its volume now & then, by default once an hour. Its queue has jobs that nobody may lose.
 *
 * @param command `save` stops Redis for everyone until it's done, which takes seconds with a few hundred MB.
 * @returns whether it worked.
 */
async function saveRedis(
    command: 'save' | 'bgsave',
    progress: Progress,
    signal: AbortSignal,
): Promise<boolean> {
    const script = `${askRedis}
fail() { echo "$1."' "docker compose logs redis" says why.' >&2; exit 1; }
# Redis may be at it already, & only does one at a time.
while is rdb_bgsave_in_progress:1; do sleep 1; done
answer=$(redis-cli -e ${command} 2>&1) || fail "$answer"
while is rdb_bgsave_in_progress:1; do sleep 1; done
is rdb_last_bgsave_status:ok || fail 'The save failed'`;
    try {
        await compose(['exec', '-T', 'redis', 'sh', '-c', script], { signal });
        return true;
    } catch (error) {
        if (signal.aborted) throw error;
        progress.warn(
            `Redis could not save its data first, so jobs in the queue may be missing in the backup: ${describe(error).message}`,
        );
        return false;
    }
}

/** After a failed `bgsave`, Redis refuses every write until a save works. By itself, it may only try again in an hour. */
async function reviveRedis(progress: Progress): Promise<void> {
    const script = `${askRedis}
is rdb_last_bgsave_status:err || exit 0
while is rdb_bgsave_in_progress:1; do sleep 1; done
is rdb_last_bgsave_status:ok || redis-cli -e save || echo refuses`;
    const answer = await compose(['exec', '-T', 'redis', 'sh', '-c', script])
        // it isn't running, so it has nothing to refuse.
        .catch(() => '');
    if (!answer.includes('refuses')) return;
    progress.warn(
        `Redis refuses every write until it can save again, so Appwrite doesn’t work. Free some space, then run "docker compose exec redis redis-cli save" in ${appwriteDir()}.`,
    );
}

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
                'Start Appwrite and try again, or choose "Pause it" (semi-hot).',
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

/**
 * Brings Appwrite back, & tells whether it answers. A failure is only reported, so it can't hide why the backup
 * failed.
 */
async function bringBack(
    stack: Stack,
    { interruption }: BackupType,
    progress: Progress,
    signal: AbortSignal,
): Promise<boolean> {
    try {
        await stack.bringBack();
        // a resumed Appwrite answers right away.
        if (interruption === 'stop') {
            progress.appwrite('starting');
            // after Ctrl+C nobody waits for it.
            if (!(await answers(signal)) && !signal.aborted) return false;
        }
        progress.appwrite('running');
        return true;
    } catch (error) {
        progress.warn(describe(error).message);
        warnDown(stack, progress);
        return false;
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
