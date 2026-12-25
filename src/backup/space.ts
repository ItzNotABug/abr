import type { InstalledDatabase } from '../databases';
import { findShortage, type Measure, type Shortage } from '../docker/disk';
import { sum } from './backup';
import type { BackupType } from './types';

export interface SpaceProblem extends Shortage {
    /** `true` if it can't work. Otherwise the backup may still fit, once it's compressed. */
    certain: boolean;
}

/**
 * Checks the disks before a backup, `null` if there's room.
 *
 * Copies of the databases are as large as the databases. How well a backup compresses isn't known before.
 */
export function checkSpace(
    { sizes, docker, folder }: Measure,
    databases: InstalledDatabase[],
    type: BackupType,
): SpaceProblem | null {
    const copies =
        type.interruption === 'none'
            ? sum(
                  databases
                      .filter(({ engine }) => engine.copiesData)
                      .map(({ engine }) => sizes.get(engine.volume) ?? 0),
              )
            : 0;

    const forCopies = findShortage([[docker, copies]]);
    if (forCopies) return { ...forCopies, certain: true };

    const forAll = findShortage([
        [docker, copies],
        [folder, sum(sizes.values())],
    ]);
    return forAll && { ...forAll, certain: false };
}
