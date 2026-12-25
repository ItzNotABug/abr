import * as fs from 'node:fs';
import type { BackupType } from '../backup/types';

/** What's known about a backup without opening it, from a small file next to it. It holds no secrets. */
export interface BackupDetails {
    /** Appwrite's version. */
    appwrite: string;
    type: BackupType['id'];
    /** The bytes of each volume on the server. */
    volumes: Record<string, number>;
    /** How long it took, in milliseconds. */
    duration: number;
    downtime: number;
    /** How much was read while the file was written & how long that took, to estimate the next one. */
    writing: { bytes: number; duration: number };
    /** How long Appwrite was off when this backup was restored, if it was. */
    restoreDowntime?: number;
}

/** @param file the backup's path. */
export function readDetails(file: string): BackupDetails | null {
    try {
        const details = JSON.parse(fs.readFileSync(`${file}.json`, 'utf8'));
        return isDetails(details) ? details : null;
    } catch {
        return null;
    }
}

export function writeDetails(file: string, details: BackupDetails): void {
    fs.writeFileSync(`${file}.json`, JSON.stringify(details, null, 2), {
        mode: 0o600,
    });
}

/** People can edit or cut off the file, & screens calculate with it. */
function isDetails(value: Partial<BackupDetails> | null): boolean {
    return (
        typeof value?.appwrite === 'string' &&
        typeof value.type === 'string' &&
        typeof value.duration === 'number' &&
        typeof value.downtime === 'number' &&
        typeof value.writing?.bytes === 'number' &&
        typeof value.writing.duration === 'number' &&
        typeof value.volumes === 'object' &&
        Object.values(value.volumes ?? {}).every(
            (size) => typeof size === 'number',
        )
    );
}
