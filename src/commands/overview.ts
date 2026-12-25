import * as fs from 'node:fs';
import { isInstalled, readInstall, type Install } from '../appwrite/install';
import { readStack } from '../appwrite/stack';
import { requireHelper } from '../archive/helper';
import { backupsDir, listBackups } from '../archive/library';
import { readSchedule } from '../backup/schedule';
import type { InstalledDatabase } from '../databases';
import { measure, type Measure } from '../docker/disk';
import { dockerList } from '../docker/docker';
import { isLocked } from '../docker/lock';
import { describe } from '../errors';
import type { Overview } from '../ui/ui';
import type { Context } from './context';

/** Reads what's on this server, without its measure. */
export async function readOverview(): Promise<Overview> {
    const backups = listBackups();
    const schedule = readSchedule(backups);
    if (schedule?.state === 'missing' && (await isLocked())) {
        schedule.state = 'running';
    }
    const overview: Overview = {
        install: null,
        problem: null,
        stack: null,
        measure: null,
        backups,
        schedule,
    };
    if (!isInstalled()) return overview;
    try {
        overview.install = await readInstall();
        overview.stack = await readStack();
    } catch (error) {
        overview.problem = describe(error).message;
    }
    return overview;
}

/**
 * Asks a question while the overview's measure is taken, which takes a while with large volumes. It's only for show, so
 * the answer stops it: it would keep ABR from ending & a restore from removing the volumes.
 */
export async function whileMeasuring<T>(
    overview: Overview,
    { interrupt }: Context,
    ask: () => Promise<T>,
): Promise<T> {
    if (!overview.install || overview.measure) return ask();
    const stop = new AbortController();
    const measuring = measureInstall(
        overview.install,
        AbortSignal.any([interrupt.signal, stop.signal]),
    ).then(
        (measure) => {
            overview.measure = measure;
        },
        () => {},
    );
    try {
        return await ask();
    } finally {
        stop.abort();
        await measuring;
    }
}

/** Measures the install's volumes that exist, the others belong to services that never started. */
export async function measureInstall(
    { volumes, databases }: Install,
    signal?: AbortSignal,
): Promise<Measure> {
    // ABR's own, docker would create it as root.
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
