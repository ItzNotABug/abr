import { parseArgs } from 'node:util';
import { backupTypes, type BackupType } from './backup/types';
import type { BackupCommand } from './commands/backup';
import type { RestoreCommand } from './commands/restore';
import type { ShareCommand } from './commands/share';
import { UsageError } from './errors';

export type Command =
    | { name: 'start' }
    | { name: 'help' }
    | { name: 'version' }
    | { name: 'backup'; options: BackupCommand }
    | { name: 'restore'; options: RestoreCommand }
    | { name: 'share'; options: ShareCommand };

export const help = `Back up, restore and share your self-hosted Appwrite.
Run it from the folder that contains the appwrite folder.

  abr                      Shows what's installed and what you can do
  abr backup               Saves everything to a file in backups/
  abr restore              Replaces the current install with a backup
  abr share                Shares an encrypted backup through a temporary link

Backup
  --type <type>            hot (no downtime), semi-hot (paused) or cold (stopped)
  --encrypt                Encrypts with a passphrase, --no-encrypt doesn't ask
  --yes                    Goes ahead even if the disk may be too small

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
    const { type, encrypt, yes, file, expires } = values;
    switch (name) {
        case undefined:
            allow(values, []);
            return { name: 'start' };
        case 'backup':
            allow(values, ['type', 'encrypt', 'yes']);
            return {
                name,
                options: { type: parseType(type), encrypt, yes },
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

const hint = 'See "abr --help".';

function unknown(word: string): UsageError {
    return new UsageError(`ABR doesn’t know "${word}" here.`, hint);
}
