import type { StackState } from './appwrite/stack';
import type { BackupFile } from './archive/backups';
import type { Schedule } from './backup/schedule';
import * as fs from 'node:fs';
import { isInstalled, readInstall, type Install } from './appwrite/install';
import { readStack } from './appwrite/stack';
import { requireHelper } from './docker/helper';
import { backupsDir, listBackups } from './archive/backups';
import { readSchedule } from './backup/schedule';
import type { InstalledDatabase } from './databases';
import { measure, type Measure } from './docker/disk';
import { dockerList } from './docker/docker';
import { describe } from './errors';
import type { Context } from './commands/context';

/** This server, as screens show it. */
export interface Overview {
    /** `null` if there's no Appwrite in this folder. */
    install: Install | null;
    /** Why the install can't be read, if it can't. */
    problem: string | null;
    stack: StackState | null;
    /** `null` until it's known, which takes a few seconds. */
    measure: Measure | null;
    /** Newest first. */
    backups: BackupFile[];
    /** `null` if there's no daily backup. */
    schedule: Schedule | null;
}

/** Reads what's on this server, without its measure. */
export async function readOverview(): Promise<Overview> {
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
