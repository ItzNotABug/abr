import { appwriteDir, compose } from '../appwrite/compose';
import type { Install } from '../appwrite/install';
import {
    isRunning,
    pausedServices,
    Stack,
    unpauseCommand,
    waitUntilUp,
} from '../appwrite/stack';
import { redisVolume } from '../appwrite/volumes';
import {
    describeBackup,
    newBackupPath,
    type BackupFile,
} from '../archive/backups';
import { writeDetails, type BackupType } from '../archive/details';
import {
    finishArchive,
    removePartial,
    removePartialNow,
    writeArchive,
    type Source,
} from '../archive/writer';
import type { InstalledDatabase, LiveDatabase } from '../databases';
import type { DiskUsage } from '../docker/disk';
import { Temporary } from '../docker/temporary';
import { AbrError, describe } from '../errors';
import type { Interrupt } from '../interrupt';
import type { Progress } from '../progress';

interface BackupOptions {
    install: Install;
    /** Of the volumes that exist, a subset of the install's. */
    usage: DiskUsage;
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
    isUp: boolean;
}

/** Makes a backup. Appwrite runs again and nothing temporary is left when this returns, throws or is interrupted. */
export async function createBackup({
    install,
    usage,
    type,
    passphrase,
    scheduled,
    interrupt,
    progress,
}: BackupOptions): Promise<BackupResult> {
    const { signal } = interrupt;
    const { sizes } = usage;
    await requireNotPaused();
    const databases = await checkDatabases(install, sizes, type, progress);
    // frozen ones first: they're written while the others are copied.
    databases.sort((a, b) => Number(isFrozen(b)) - Number(isFrozen(a)));
    const copied = new Set(
        databases
            .filter((database) => !isFrozen(database))
            .map(({ engine }) => engine.volume),
    );

    progress.plan([
        ...databases.map(
            ({ engine }) => `${verbs[engine.method]} ${engine.name}`,
        ),
        ...interruptionSteps[type].before,
        copied.size ? 'Write the rest' : 'Write the file',
        ...interruptionSteps[type].after,
    ]);
    progress.volumes(sizes, copied);

    const file = newBackupPath(passphrase !== null);
    const temporary = new Temporary();
    const stack = new Stack();
    const startedAt = Date.now();
    let interruptedAt = 0;
    let downtime = 0;
    let isUp = true;
    // whether Redis's last save worked, as far as ABR knows.
    let isRedisFine = true;

    interrupt.onForce(() => {
        temporary.removeLater();
        removePartialNow(file);
        warnDown(stack, progress);
    });
    try {
        const save = async (command: 'save' | 'bgsave') => {
            if (!sizes.has(redisVolume)) return;
            // it saved everything when it stopped.
            if (!(await isRunning('redis'))) return;
            // if ABR is stopped meanwhile, only a `bgsave` goes on and can still fail.
            isRedisFine = command === 'save';
            isRedisFine = await saveRedis(command, progress, signal);
        };
        /** By volume, in the order of the file. Each is prepared while the ones before it are written. */
        const sources = new Map<string, Source>();
        for (const { engine, live } of databases) {
            const size = sizes.get(engine.volume) ?? 0;
            const target = await engine.target(temporary);
            const source: Source = {
                ...target,
                async prepare() {
                    source.size = await engine.copy(live, {
                        temporary,
                        signal,
                        ...target,
                        size,
                        // half of it is the copy, the other half its way into the file.
                        onProgress: (fraction) =>
                            progress.moved(
                                engine.volume,
                                (fraction * size) / 2,
                            ),
                    });
                    progress.next();
                },
            };
            sources.set(engine.volume, source);
        }

        if (type !== 'hot') {
            progress.next();
            interruptedAt = Date.now();
            if (type === 'semi-hot') {
                progress.appwrite('paused');
                await stack.pause();
                // blocks Redis, but nothing needs it now, and it's quicker than `bgsave`.
                await save('save');
            } else {
                progress.appwrite('stopped');
                await stack.stop(
                    install.databases.map(({ service }) => service),
                );
            }
        }

        // after the databases, so that the backup also has the jobs and files for what's in them.
        if (type === 'hot' && sizes.has(redisVolume)) {
            sources.set(redisVolume, {
                volume: redisVolume,
                folder: '',
                prepare: () => save('bgsave'),
            });
        }
        for (const volume of sizes.keys()) {
            if (!sources.has(volume))
                sources.set(volume, { volume, folder: '' });
        }

        progress.next();
        const changed = await writeArchive(
            file,
            { sources, files: install.files, leftOut: usage.leftOut },
            passphrase,
            temporary,
            signal,
            (position) => {
                let start = 0;
                for (const [volume, source] of sources) {
                    const isCopy = copied.has(volume);
                    // tar isn't this far yet, or it waits for the copy.
                    if (position <= start || (isCopy && !source.size)) return;
                    const size = sizes.get(volume) ?? 0;
                    const inFile = source.size ?? size;
                    const fraction = Math.min(
                        1,
                        (position - start) / inFile || 0,
                    );
                    const done = isCopy ? (1 + fraction) / 2 : fraction;
                    progress.moved(volume, done * size);
                    start += inFile;
                }
            },
        );
        for (const [volume, size] of sizes) progress.moved(volume, size);
        if (type !== 'hot') {
            requireUnchanged(changed, install.databases);
        }
        warnChanged(changed, progress);
    } catch (error) {
        await removePartial(file);
        throw error;
    } finally {
        if (interruptedAt) {
            if (!signal.aborted) progress.next();
            isUp = await bringBack(stack, type, progress, signal);
            downtime = Date.now() - interruptedAt;
        }
        // also ends a copy that still runs although the file failed.
        warnLeft(await temporary.remove(), progress);
        // the partial file is gone, so there may be room for a save again.
        if (!isRedisFine) await reviveRedis(progress);
    }

    // after Appwrite is back, writing the last bytes to the disk can take a while.
    await finishArchive(file);
    if (stack.recoveryCommand) {
        throw new AbrError(
            `The backup is complete, but Appwrite is still down: ${file}`,
            `Run "${stack.recoveryCommand}" in ${appwriteDir()}.`,
        );
    }

    try {
        writeDetails(file, {
            appwrite: install.version,
            type,
            volumes: Object.fromEntries(sizes),
            duration: Date.now() - startedAt,
            downtime,
            scheduled,
        });
    } catch (error) {
        progress.warn(
            `The backup is fine, only the file with its details could not be saved: ${describe(error).message}`,
        );
    }
    return { file: describeBackup(file), downtime, isUp };
}

const isFrozen = ({ engine }: InstalledDatabase) =>
    engine.method === 'snapshot';

const verbs = { snapshot: 'Snapshot', copy: 'Copy', dump: 'Dump' };

const interruptionSteps = {
    hot: { before: [], after: [] },
    'semi-hot': { before: ['Pause Appwrite'], after: ['Resume Appwrite'] },
    cold: { before: ['Stop Appwrite'], after: ['Start Appwrite'] },
};

/** A backup that was killed leaves Appwrite paused. The next one would only find paused containers, and leave them like that. */
async function requireNotPaused(): Promise<void> {
    if (!(await pausedServices()).length) return;
    throw new AbrError(
        'Appwrite is paused, probably by a backup that was killed.',
        `Run "${unpauseCommand}" in ${appwriteDir()}, then try again.`,
    );
}

/** A shell function that looks for a line in what Redis tells about its saves. */
const askRedis = `is() { redis-cli info persistence | grep -q "^$1"; }`;

/**
 * Lets Redis write everything to its volume. It does that about once an hour, so the newest jobs are only in memory.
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
# Redis may be at it already, and only does one at a time.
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
        // Redis isn't running, so it can't refuse writes.
        .catch(() => '');
    if (!answer.includes('refuses')) return;
    progress.warn(
        `Redis refuses every write until it can save again, so Appwrite doesn’t work. Free some space, then run "docker compose exec redis redis-cli save" in ${appwriteDir()}.`,
    );
}

/** Even a new database has more. With less, its data is somewhere else and the backup would be worthless. */
const leastData = 1024 * 1024;

/**
 * Fails if a database can't be backed up, before Appwrite is paused or stopped.
 *
 * @returns the running ones, which a hot backup has to copy first. None for the other types.
 */
async function checkDatabases(
    { databases }: Install,
    sizes: Map<string, number>,
    type: BackupType,
    progress: Progress,
): Promise<(InstalledDatabase & { live: LiveDatabase })[]> {
    const running = [];
    for (const database of databases) {
        const { engine, isMain, container } = database;
        const size = sizes.get(engine.volume);
        if (size === undefined) {
            // never started, so there's nothing to back up.
            if (!isMain) continue;
            throw new AbrError(
                `${engine.name}’s volume ${engine.volume} doesn’t exist.`,
                'Start Appwrite once, then try again.',
            );
        }
        if (engine.holdsProjects && size < leastData) {
            const problem = `${engine.name} keeps its data outside of its volume ${engine.volume}`;
            if (isMain) {
                throw new AbrError(
                    `${problem}, so ABR can’t back it up.`,
                    'Appwrite 1.9 does this with PostgreSQL. Upgrade Appwrite first.',
                );
            }
            progress.warn(`${problem}, so it’s not in the backup.`);
            continue;
        }

        const live = await engine.inspect(database);
        if (type === 'semi-hot' && live?.status === 'restarting') {
            throw new AbrError(
                `${engine.name} keeps restarting, so it can’t be paused.`,
                `Look at "docker logs ${container}", then try again.`,
            );
        }
        if (type !== 'hot') continue;
        if (live?.status !== 'running') {
            throw new AbrError(
                `A hot backup needs ${engine.name} running, its container is ${live?.status ?? 'missing'}.`,
                'Start Appwrite and try again, or choose "Pause it" (semi-hot).',
            );
        }
        running.push({ ...database, live });
    }
    return running;
}

/** Fails if a database's own files changed while they were archived: something else writes to them. */
function requireUnchanged(
    changed: string[],
    databases: InstalledDatabase[],
): void {
    for (const { engine } of databases) {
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
 * Brings Appwrite back, and tells whether it answers. A failure is only reported, so it can't hide why the backup
 * failed.
 */
async function bringBack(
    stack: Stack,
    type: BackupType,
    progress: Progress,
    signal: AbortSignal,
): Promise<boolean> {
    try {
        await stack.bringBack();
        // a resumed Appwrite answers right away.
        if (type === 'cold') {
            progress.appwrite('starting');
            // Ctrl+C ends the wait early, which is no failure.
            if (!(await waitUntilUp(signal)) && !signal.aborted) return false;
        }
        progress.appwrite('running');
        return true;
    } catch (error) {
        progress.warn(describe(error).message);
        warnDown(stack, progress);
        return false;
    }
}

function warnDown({ recoveryCommand }: Stack, progress: Progress): void {
    if (recoveryCommand) {
        progress.warn(
            `Appwrite is still down. Bring it back with "${recoveryCommand}" in ${appwriteDir()}.`,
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
