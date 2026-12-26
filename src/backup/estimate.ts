import type { BackupFile } from '../archive/library';
import type { BackupType } from './types';

/** What the next backup probably needs, going by the last one. */
export interface Estimate {
    /** Of the file, `null` if there's no backup of this type yet. */
    size: number | null;
    /** In milliseconds. */
    duration: number;
    downtime: number;
}

/**
 * Estimates a backup from the last one of its type, or else from the last one of any type.
 *
 * @param bytes in the volumes now, `null` while they're measured.
 * @returns `null` if no backup here has its details.
 */
export function estimateBackup(
    type: BackupType,
    backups: BackupFile[],
    bytes: number | null,
): Estimate | null {
    const same = backups.find(({ details }) => details?.type === type.id);
    if (same?.details) {
        const { duration, downtime } = same.details;
        return { size: same.size, duration, downtime };
    }

    const last = backups.find(({ details }) => details)?.details;
    if (!last || bytes === null) return null;
    const duration =
        (bytes / Math.sumPrecise(Object.values(last.volumes))) * last.duration;
    return {
        size: null,
        duration,
        downtime: type.interruption === 'none' ? 0 : duration,
    };
}

/** How many more backups like the last one fit. Each also needs room for its database dumps, for a while. */
export function roomForBackups(free: number, lastSize: number): number {
    return Math.max(0, Math.floor(free / lastSize) - 1);
}
