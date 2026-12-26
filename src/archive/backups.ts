import * as fs from 'node:fs';
import * as path from 'node:path';
import { readDetails, type BackupDetails } from './details';

/** Compressed with zstd, or gzip before ABR 0.2. */
const extensions = ['.tar.zst', '.tar.gz'];
const encryptedExtension = '.gpg';

/** Names start with the UTC time, `backup-YYYY-MM-DDTHH-MM-SS`. */
const timePattern = /^backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/;

/** Archives in the making, which restores don't list. */
const partialPrefix = '.partial-';

/** A finished backup in the `backups` folder. */
export interface BackupFile {
    path: string;
    name: string;
    /** From its name, `null` if someone renamed it. */
    createdAt: Date | null;
    /** In bytes. */
    size: number;
    encrypted: boolean;
    /** `null` for backups from older versions of ABR, or copied without their file. */
    details: BackupDetails | null;
}

/** Backups of ABR before 0.2 only have `.env` and `docker-compose.yml` of the `appwrite` folder. */
export function lacksFiles({ name }: BackupFile): boolean {
    return name.includes('.tar.gz');
}

export function backupsDir(): string {
    return path.join(process.cwd(), 'backups');
}

export function isEncrypted(file: string): boolean {
    return file.endsWith(encryptedExtension);
}

/** The finished backups, newest first. */
export function listBackups(): BackupFile[] {
    if (!fs.existsSync(backupsDir())) return [];
    return fs
        .readdirSync(backupsDir())
        .filter((name) => name.startsWith('backup-') && baseName(name) !== name)
        .sort((a, b) =>
            // numeric, so `-2` comes before `-10`.
            baseName(b).localeCompare(baseName(a), 'en', { numeric: true }),
        )
        .map((name) => describeBackup(path.join(backupsDir(), name)));
}

export function describeBackup(file: string): BackupFile {
    const name = path.basename(file);
    const [, date, hours, minutes, seconds] = timePattern.exec(name) ?? [];
    return {
        path: file,
        name,
        createdAt: date
            ? new Date(`${date}T${hours}:${minutes}:${seconds}Z`)
            : null,
        size: fs.statSync(file).size,
        encrypted: isEncrypted(name),
        details: readDetails(file),
    };
}

/** The backups that may leave this server: only encrypted ones. */
export function shareable(backups: BackupFile[]): BackupFile[] {
    return backups.filter(({ encrypted }) => encrypted);
}

/** How ABR names a backup. Renamed ones aren't deleted by a schedule. */
const ownName = /^backup-[\dT-]+\.tar\.zst(\.gpg)?$/;

/**
 * Deletes the oldest scheduled backups, so that `keep` are left with the one that was just made.
 * Never one that the user made or renamed, or that has no readable details.
 */
export function deleteOldScheduled(keep: number, made: BackupFile): string[] {
    const old = listBackups()
        .filter(({ name, details }) => ownName.test(name) && details?.scheduled)
        .filter(({ name }) => name !== made.name)
        .slice(keep - 1);
    for (const { path } of old) {
        fs.rmSync(path);
        fs.rmSync(`${path}.json`);
    }
    return old.map(({ name }) => name);
}

/** An unused path for a new backup. */
export function newBackupPath(encrypted: boolean): string {
    const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    const files = fs.readdirSync(backupsDir()).map(baseName);

    // a clock that was set back must not overwrite a backup.
    let base = `backup-${time}`;
    for (let i = 1; files.includes(base); i++) base = `backup-${time}-${i}`;
    return path.join(
        backupsDir(),
        `${base}${extensions[0]}${encrypted ? encryptedExtension : ''}`,
    );
}

/** Where a backup is written until it's complete. */
export function partialPath(file: string): string {
    return path.join(
        path.dirname(file),
        `${partialPrefix}${path.basename(file)}`,
    );
}

/** Unfinished backups of killed runs. They can be large. */
export function listPartials(): string[] {
    if (!fs.existsSync(backupsDir())) return [];
    return fs
        .readdirSync(backupsDir())
        .filter((name) => name.startsWith(partialPrefix));
}

/**
 * Whether the file starts like a message that GPG encrypted with a passphrase.
 * A renamed plain backup starts with its compression's header instead.
 */
export function startsEncrypted(file: string): boolean {
    const header = Buffer.alloc(1);
    const fd = fs.openSync(file, 'r');
    try {
        fs.readSync(fd, header, 0, 1, 0);
    } finally {
        fs.closeSync(fd);
    }
    // the tags of a packet for a passphrase, in GPG's old and new format. Files for a private key start with others.
    return [0x8c, 0x8d, 0x8e, 0x8f, 0xc3].includes(header[0] ?? 0);
}

/** The name without its extensions, or as it is if it's not a backup's. */
function baseName(name: string): string {
    const plain = name
        .replace(partialPrefix, '')
        .replace(new RegExp(`\\${encryptedExtension}$`), '');
    const extension = extensions.find((known) => plain.endsWith(known));
    return extension ? plain.slice(0, -extension.length) : name;
}
