import { parseArgs } from 'node:util';
import { backupTypes, type BackupType } from './backup/types';
import type { BackupCommand } from './commands/backup';
import type { RestoreCommand } from './commands/restore';
import type { ScheduleCommand } from './commands/schedule';
import type { ShareCommand } from './commands/share';
import { UsageError } from './errors';

export type Command =
    | { name: 'start' }
    | { name: 'help' }
    | { name: 'version' }
    | { name: 'backup'; options: BackupCommand }
    | { name: 'schedule'; options: ScheduleCommand }
    | { name: 'restore'; options: RestoreCommand }
    | { name: 'share'; options: ShareCommand };

export const help = `Back up, restore and share your self-hosted Appwrite.
Run it from the folder that contains the appwrite folder.

  abr                      Shows what's installed and what you can do
  abr backup               Saves everything to a file in backups/
  abr schedule             Does that every day, or turns it off
  abr restore              Replaces the current install with a backup
  abr share                Shares an encrypted backup through a temporary link

Backup
  --type <type>            hot (no downtime), semi-hot (paused) or cold (stopped)
  --encrypt                Encrypts with a passphrase, --no-encrypt doesn't ask
  --yes                    Goes ahead even if the disk may be too small
  --keep <n>               Marks it as scheduled, and keeps the newest n of those

Schedule
  --daily <time>           When, in the server's time, e.g. 03:00
  --type, --encrypt        As above. Hot and encrypted by default
  --keep <n>               How many scheduled backups stay, 7 by default
  --off                    Turns it off. Backups stay

Restore
  --file <name>            The backup to restore
  --yes                    Replaces the current install without asking

Share
  --file <name>            The backup to share
  --expires <time>         How long the link works, e.g. 1h30m. 15m by default, up to 24h

  --help, --version

ABR_GPG_PASSPHRASE holds the passphrase for scripts. Without a terminal, ABR
prints plain text and never asks. It exits with 0 only if everything worked.`;

/** Reads the command line, fails with a hint if it makes no sense. */
export function parseCommand(args: string[]): Command {
    const { values, positionals } = parse(args);
    if (values.help) return { name: 'help' };
    if (values.version) return { name: 'version' };

    const [name, ...rest] = positionals;
    if (rest.length) throw unknown(rest.join(' '));
    const { type, encrypt, yes, file, expires, daily, keep, off } = values;
    switch (name) {
        case undefined:
            allow(values, []);
            return { name: 'start' };
        case 'backup':
            allow(values, ['type', 'encrypt', 'yes', 'keep']);
            return {
                name,
                options: {
                    type: parseType(type),
                    encrypt,
                    yes,
                    keep: parseKeep(keep),
                },
            };
        case 'schedule':
            allow(values, off ? ['off'] : ['daily', 'type', 'encrypt', 'keep']);
            return {
                name,
                options: {
                    off,
                    daily: parseDaily(daily),
                    type: parseType(type),
                    encrypt,
                    keep: parseKeep(keep),
                },
            };
        case 'restore':
            allow(values, ['file', 'yes']);
            return { name, options: { file, yes } };
        case 'share':
            allow(values, ['file', 'expires']);
            return { name, options: { file, expires } };
        default:
            throw unknown(name);
    }
}

function parse(args: string[]) {
    try {
        return parseArgs({
            args,
            allowPositionals: true,
            allowNegative: true,
            options: {
                type: { type: 'string' },
                encrypt: { type: 'boolean' },
                yes: { type: 'boolean' },
                file: { type: 'string' },
                expires: { type: 'string' },
                daily: { type: 'string' },
                keep: { type: 'string' },
                off: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
                version: { type: 'boolean', short: 'v' },
            },
        });
    } catch (error) {
        throw new UsageError(
            error instanceof Error ? error.message : String(error),
            hint,
        );
    }
}

/** An option that a command would ignore is a mistake, e.g. `--type` on a restore. */
function allow(values: object, allowed: string[]): void {
    const extra = Object.keys(values).find((name) => !allowed.includes(name));
    if (extra) throw unknown(`--${extra}`);
}

function parseType(type: string | undefined): BackupType['id'] | undefined {
    const known = backupTypes.find(({ id }) => id === type);
    if (type !== undefined && !known) {
        throw new UsageError(
            `There’s no backup type "${type}".`,
            `Use one of ${backupTypes.map(({ id }) => id).join(', ')}.`,
        );
    }
    return known?.id;
}

function parseDaily(daily: string | undefined): string | undefined {
    if (daily !== undefined && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(daily)) {
        throw new UsageError(
            `"${daily}" isn’t a time for --daily.`,
            'Use e.g. 03:00 or 22:30, in the server’s time.',
        );
    }
    return daily?.padStart(5, '0');
}

function parseKeep(keep: string | undefined): number | undefined {
    if (keep !== undefined && !/^[1-9]\d{0,3}$/.test(keep)) {
        throw new UsageError(`--keep needs a number from 1 on, not "${keep}".`);
    }
    return keep === undefined ? undefined : Number(keep);
}

const hint = 'See "abr --help".';

function unknown(word: string): UsageError {
    return new UsageError(`ABR doesn’t know "${word}" here.`, hint);
}
