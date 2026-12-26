import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BackupFile } from '../archive/library';
import { backupTypes, type BackupType } from './types';

/** Cron reads every file in this folder, but only those without a dot in their name. */
export const cronFile = '/etc/cron.d/abr';
export const passphraseFile = '/etc/abr-passphrase';
export const logFile = '/var/log/abr.log';

/** What a person decides about the backup of every day. */
export interface DailyBackup {
    /** In the server's time zone, e.g. `03:00`. */
    daily: string;
    type: BackupType['id'];
    encrypt: boolean;
    /** How many of them stay. */
    keep: number;
}

export const suggested: DailyBackup = {
    daily: '03:00',
    type: 'hot',
    encrypt: true,
    keep: 7,
};

export interface Schedule extends DailyBackup {
    /** The one with the `appwrite` folder. */
    folder: string;
    /** Whether the last one worked. `waiting` if none was due since it was set up, `edited` if only cron knows the plan. */
    state:
        | 'waiting'
        | 'running'
        | 'worked'
        | 'missing'
        | 'elsewhere'
        | 'edited';
}

/**
 * What cron reads. The paths are variables, which cron takes as they are: in a command, `%` would end the line &
 * quotes would need more quotes.
 */
export function cronText(
    { daily, type, encrypt, keep }: DailyBackup,
    folder: string,
    program: string,
    docker: string,
): string {
    const [hour, minute] = daily.split(':').map(Number);
    const passphrase = `ABR_GPG_PASSPHRASE="$(cat ${passphraseFile})" `;
    const options = `--type ${type} --${encrypt ? '' : 'no-'}encrypt --keep ${keep}`;
    return `# Written by "abr schedule", which also changes it & turns it off.
PATH=${path.dirname(docker)}:/usr/local/bin:/usr/bin:/bin
ABR_FOLDER=${folder}
ABR_PROGRAM=${program}
${minute} ${hour} * * * root { date; cd "$ABR_FOLDER" && ${encrypt ? passphrase : ''}"$ABR_PROGRAM" backup ${options}; } >> ${logFile} 2>&1
`;
}

/** The opposite of {@link cronText}, `null` if someone rewrote it. */
export function parseCron(
    text: string,
): (DailyBackup & { folder: string }) | null {
    const [, folder] = /^ABR_FOLDER=(.+)$/m.exec(text) ?? [];
    const [, minute = '', hour = '', id, no, keep] =
        /^(\d+) (\d+) \* \* \* root .* --type (\S+) --(no-)?encrypt --keep (\d+)/m.exec(
            text,
        ) ?? [];
    const type = backupTypes.find((known) => known.id === id)?.id;
    if (!folder || !type) return null;
    const daily = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
    return { folder, daily, type, encrypt: !no, keep: Number(keep) };
}

/** The schedule of this server, going by its files & the backups in this folder. */
export function readSchedule(backups: BackupFile[]): Schedule | null {
    if (!fs.existsSync(cronFile)) return null;
    const known = parseCron(fs.readFileSync(cronFile, 'utf8'));
    if (!known) return { ...suggested, folder: '', state: 'edited' };
    const isElsewhere =
        known.folder !== process.cwd() && fs.existsSync(known.folder);
    const since = fs.statSync(cronFile).mtime;
    return {
        ...known,
        state: isElsewhere
            ? 'elsewhere'
            : checkLast(known.daily, since, backups),
    };
}

/** Whether there's a backup from the last time it was due. */
export function checkLast(
    daily: string,
    since: Date,
    backups: BackupFile[],
    now = new Date(),
): 'waiting' | 'worked' | 'missing' {
    const { last } = runTimes(daily, now);
    if (last < since) return 'waiting';
    const worked = backups.some(
        ({ createdAt, details }) =>
            createdAt &&
            createdAt >= last &&
            // only root can read the details, so for others any backup counts.
            (!details || details.scheduled),
    );
    return worked ? 'worked' : 'missing';
}

/** The last time it was due & the next one. */
export function runTimes(daily: string, now = new Date()) {
    const [hours, minutes] = daily.split(':').map(Number);
    const at = (days: number) => {
        const date = new Date(now);
        date.setDate(now.getDate() + days);
        date.setHours(hours ?? 0, minutes, 0, 0);
        return date;
    };
    return at(0) <= now
        ? { last: at(0), next: at(1) }
        : { last: at(-1), next: at(0) };
}

/** @param passphrase to save, `null` keeps the one that's there. */
export function writeSchedule(
    plan: DailyBackup,
    passphrase: string | null,
    program: string,
    docker: string,
): void {
    if (!plan.encrypt) fs.rmSync(passphraseFile, { force: true });
    if (passphrase) replace(passphraseFile, passphrase, 0o600);
    replace(cronFile, cronText(plan, process.cwd(), program, docker), 0o644);
}

export function removeSchedule(): void {
    fs.rmSync(cronFile, { force: true });
    fs.rmSync(passphraseFile, { force: true });
}

/** In one step, so that nothing ever reads half of it. */
function replace(file: string, text: string, mode: number): void {
    // cron ignores names that start with a dot.
    const draft = path.join(path.dirname(file), `.${path.basename(file)}`);
    fs.rmSync(draft, { force: true });
    fs.writeFileSync(draft, text, { mode });
    // the shell's umask may have taken some away.
    fs.chmodSync(draft, mode);
    fs.renameSync(draft, file);
}
