import type { BackupFile } from '../archive/library';
import type { BackupType } from './types';

/** What the next backup probably needs, going by earlier ones. */
export interface Estimate {
    /** Of the file, `null` if there's no backup of this type yet. */
    size: number | null;
    /** In milliseconds. */
    duration: number;
    downtime: number;
}

/**
 * Estimates a backup from the last one of its type, or from how fast the last one of any type was written.
 *
 * @param bytes in the volumes now, `null` while they're measured.
 * @returns `null` if no backup here has its details.
 */
export function estimateBackup(
    type: BackupType,
    backups: BackupFile[],
    bytes: number | null,
): Estimate | null {
    const last = backups.find(({ details }) => details?.type === type.id);
    if (last?.details) {
        const { duration, downtime } = last.details;
        return { size: last.size, duration, downtime };
    }

    const writing = backups.find(({ details }) => details)?.details?.writing;
    if (!writing?.bytes || !writing.duration || bytes === null) return null;
    const duration = (bytes / writing.bytes) * writing.duration;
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
