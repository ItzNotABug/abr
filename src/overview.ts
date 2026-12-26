import * as fs from 'node:fs';
import { isInstalled, readInstall, type Install } from './appwrite/install';
import { readStack, type StackState } from './appwrite/stack';
import { backupsDir, listBackups, type BackupFile } from './archive/backups';
import { readSchedule, type Schedule } from './backup/schedule';
import type { InstalledDatabase } from './databases';
import { measure, type Measure } from './docker/disk';
import { dockerList } from './docker/docker';
import { requireHelper } from './docker/helper';
import { describe } from './errors';

/** This server, as screens show it. */
export interface Overview {
    /** `null` if there's no Appwrite in this folder. */
    install: Install | null;
    /** Why the install can't be read, `null` if it can. */
    problem: string | null;
    stack: StackState | null;
    /** `null` until it's known, which takes a few seconds. */
    measure: Measure | null;
    /** Newest first. */
    backups: BackupFile[];
    /** `null` if there's no daily backup. */
    schedule: Schedule | null;
}

/**
 * Reads what's on this server, all but the volumes' sizes.
 *
 * @param install if it was read already.
 */
export async function readOverview(install?: Install): Promise<Overview> {
    const backups = listBackups();
    const overview: Overview = {
        install: null,
        problem: null,
        stack: null,
        measure: null,
        backups,
        schedule: readSchedule(backups),
    };
    if (!isInstalled()) return overview;
    try {
        [overview.install, overview.stack] = await Promise.all([
            install ?? readInstall(),
            readStack(),
        ]);
    } catch (error) {
        overview.problem = describe(error).message;
    }
    return overview;
}

/** Starts to measure an install, which takes a while with large volumes. `overview` gets the result once it's there. */
export function startMeasuring(
    overview: Overview,
    install: Install,
    signal: AbortSignal,
) {
    const stopped = new AbortController();
    const measured = measureInstall(
        install,
        AbortSignal.any([signal, stopped.signal]),
    );
    const shown = measured.then(
        (measure) => void (overview.measure = measure),
        () => {},
    );
    return {
        measured,
        /** Removes the container that measures. It would keep ABR from exiting, and a restore from removing the volumes. */
        stop() {
            stopped.abort();
            return shown;
        },
    };
}

/** Asks a question while the volumes are measured. Only the question shows their sizes, so the answer stops that. */
export async function whileMeasuring<T>(
    overview: Overview,
    signal: AbortSignal,
    ask: () => Promise<T>,
): Promise<T> {
    if (!overview.install || overview.measure) return ask();
    const measuring = startMeasuring(overview, overview.install, signal);
    try {
        return await ask();
    } finally {
        await measuring.stop();
    }
}

/** Measures the install's volumes that exist, the others belong to services that never started. */
async function measureInstall(
    { volumes, databases }: Install,
    signal?: AbortSignal,
): Promise<Measure> {
    // otherwise Docker creates it for the mount, owned by root.
    fs.mkdirSync(backupsDir(), { recursive: true });
    await requireHelper(signal);
    const existing = await dockerList(['volume', 'ls', '-q']);
    return measure(
        volumes.filter((name) => existing.includes(name)),
        backupsDir(),
        await findDisposable(databases),
        signal,
    );
}

/** What the running databases make again by themselves, so that it needn't be in a backup. */
async function findDisposable(
    databases: InstalledDatabase[],
): Promise<string[]> {
    const found = await Promise.all(
        databases.map(async (database) => {
            const { engine } = database;
            const live = await engine.inspect(database);
            if (live?.status !== 'running') return [];
            const patterns = await engine.disposable(live);
            return patterns.map((pattern) => `${engine.volume}/${pattern}`);
        }),
    );
    return found.flat();
}
