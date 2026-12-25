import * as fs from 'node:fs';
import { isInstalled, readInstall, type Install } from '../appwrite/install';
import { readStack } from '../appwrite/stack';
import { requireHelper } from '../archive/helper';
import { backupsDir, listBackups } from '../archive/library';
import type { InstalledDatabase } from '../databases';
import { measure, type Measure } from '../docker/disk';
import { dockerList } from '../docker/docker';
import { describe } from '../errors';
import type { Overview } from '../ui/ui';
import type { Context } from './context';

/** Reads what's on this server. Its measure follows by itself, as large volumes take a while. */
export async function readOverview({ interrupt }: Context): Promise<Overview> {
    const overview: Overview = {
        install: null,
        problem: null,
        stack: null,
        measure: null,
        backups: listBackups(),
    };
    if (!isInstalled()) return overview;
    try {
        const install = await readInstall();
        overview.install = install;
        overview.stack = await readStack();
        // only for show, a backup measures again.
        measureInstall(install, interrupt.signal).then(
            (measured) => (overview.measure = measured),
            () => {},
        );
    } catch (error) {
        overview.problem = describe(error).message;
    }
    return overview;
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
