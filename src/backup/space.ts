import type { InstalledDatabase } from '../databases';
import { findShortage, type Measure, type Shortage } from '../docker/disk';
import { sum } from './backup';
import type { BackupType } from './types';

/** The most a dump usually takes of its database's size on the disk, often it's below a tenth. */
const dumpShare = 0.25;

/**
 * Checks the disks before a backup, `null` if there's room for sure.
 *
 * How well data compresses isn't known before, so a shortage only means that it may not fit.
 */
export function checkSpace(
    { sizes, docker, folder }: Measure,
    databases: InstalledDatabase[],
    type: BackupType,
): Shortage | null {
    const dumped = new Set(
        type.interruption === 'none'
            ? databases
                  .filter(({ engine }) => engine.dump)
                  .map(({ engine }) => engine.volume)
            : [],
    );
    const inDumps = [...sizes].map(([volume, size]) =>
        dumped.has(volume) ? size * dumpShare : 0,
    );
    const inFiles = [...sizes].map(([volume, size]) =>
        dumped.has(volume) ? 0 : size,
    );
    return findShortage([
        [docker, sum(inDumps)],
        [folder, sum(inDumps) + sum(inFiles)],
    ]);
}
