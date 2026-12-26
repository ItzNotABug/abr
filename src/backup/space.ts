import type { InstalledDatabase } from '../databases';
import { findShortage, type Measure, type Shortage } from '../docker/disk';
import { sum } from './backup';
import type { BackupType } from './types';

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
    const shares = new Map(
        databases
            .filter(({ engine }) => engine.dump && type.interruption === 'none')
            .map(({ engine }) => [engine.volume, engine.dumpShare]),
    );
    const inDumps = [...sizes].map(
        ([volume, size]) => size * (shares.get(volume) ?? 0),
    );
    // a copy of files is only compressed in the backup, to half of its size or less.
    const inFile = [...sizes].map(([volume, size]) => {
        const share = shares.get(volume);
        return size * (share ? Math.min(0.5, share) : 1);
    });
    return findShortage([
        [docker, sum(inDumps)],
        [folder, sum(inFile)],
    ]);
}
