import * as fs from 'node:fs';

/** What happens to Appwrite during a backup: it keeps running, is paused or is stopped. */
export const backupTypes = ['hot', 'semi-hot', 'cold'] as const;

export type BackupType = (typeof backupTypes)[number];

/** What's known about a backup without opening it, from a small file next to it. It holds no secrets. */
export interface BackupDetails {
    /** Appwrite's version. */
    appwrite: string;
    type: BackupType;
    /** The bytes of each volume on the server. */
    volumes: Record<string, number>;
    /** How long it took, in milliseconds. */
    duration: number;
    downtime: number;
    /** Whether a schedule made it, so that `--keep` may delete it. */
    scheduled?: boolean;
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

/** The file may be edited or cut off, and screens calculate with its numbers. */
function isDetails(value: Partial<BackupDetails> | null): boolean {
    return (
        typeof value?.appwrite === 'string' &&
        typeof value.type === 'string' &&
        typeof value.duration === 'number' &&
        typeof value.downtime === 'number' &&
        typeof value.volumes === 'object' &&
        Object.values(value.volumes ?? {}).every(
            (size) => typeof size === 'number',
        )
    );
}
