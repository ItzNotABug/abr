import * as os from 'node:os';
import { readInstall, type Install } from '../appwrite/install';
import {
    deleteOldScheduled,
    listPartials,
    type BackupFile,
} from '../archive/backups';
import type { BackupType } from '../archive/details';
import { createBackup, type BackupResult } from '../backup/backup';
import { checkSpace } from '../backup/space';
import { requireDocker } from '../docker/docker';
import { acquireLock } from '../docker/lock';
import { leftoverVolumes } from '../docker/temporary';
import { Cancelled, describe } from '../errors';
import { formatDuration, formatSize } from '../format';
import { readOverview, startMeasuring, type Overview } from '../overview';
import { passphraseVariable } from '../passphrase';
import { quote } from '../shell';
import type { BackupChoice, Report, Ui } from '../ui/ui';
import type { Context } from './context';

export interface BackupCommand {
    type?: BackupType;
    encrypt?: boolean;
    /** Goes ahead even if the disk may be too small. */
    yes?: boolean;
    /** Marks it as scheduled, and deletes the oldest of those beyond this number. */
    keep?: number;
}

/** `abr backup`: asks for what the options leave open, then makes the backup. */
export async function backup(
    options: BackupCommand,
    context: Context,
    known?: Overview,
): Promise<Report> {
    const { ui, interrupt } = context;
    await requireDocker();
    await acquireLock();
    const install = await readInstall();
    const overview = known ?? (await readOverview(install));
    // goes on while the questions are open.
    const measuring = startMeasuring(overview, install, interrupt.signal);
    let choice: BackupChoice;
    let passphrase: string | null = null;
    try {
        choice = await ui.chooseBackup(
            { type: options.type, encrypt: options.encrypt },
            overview,
        );
        // asked now, not while Appwrite is paused or stopped.
        if (choice.encrypt) {
            passphrase =
                passphraseVariable() ?? (await ui.askPassphrase('encrypt'));
        }
    } catch (error) {
        await measuring.stop();
        throw error;
    }

    const { type } = choice;
    ui.begin('backup');
    ui.plan(['Measure']);
    ui.next();
    await warnLeftovers(ui);
    const startedAt = Date.now();
    const usage = await measuring.usage;
    const shortage = checkSpace(usage, install.databases, type);
    if (shortage && !options.yes && !(await ui.confirmSpace(shortage))) {
        throw new Cancelled();
    }

    const result = await createBackup({
        install,
        usage,
        type,
        passphrase,
        scheduled: options.keep !== undefined,
        interrupt,
        progress: ui,
    });
    const done = report(result, install, Date.now() - startedAt);
    // only once the new one is complete, even if the disk has no room for both.
    if (options.keep && !done.failed) {
        const old = deleteOld(options.keep, result, ui);
        if (old.length)
            done.facts.push({ label: 'Deleted', value: old.join(', ') });
    }
    return done;
}

/** Warns about leftovers of killed runs. Only the user can tell whether they're still needed. */
async function warnLeftovers(ui: Ui): Promise<void> {
    const volumes = await leftoverVolumes();
    if (volumes.length) {
        ui.warn(
            `An interrupted backup left copies of databases. Remove them with "docker volume rm ${volumes.join(' ')}".`,
        );
    }
    const partials = listPartials();
    if (partials.length) {
        ui.warn(
            `An interrupted backup left unfinished files in backups/. Delete them: ${partials.join(', ')}.`,
        );
    }
}

function deleteOld(keep: number, { file }: BackupResult, ui: Ui): string[] {
    try {
        return deleteOldScheduled(keep, file);
    } catch (error) {
        ui.warn(
            `An old backup could not be deleted: ${describe(error).message}`,
        );
        return [];
    }
}

function report(
    { file, downtime, isUp }: BackupResult,
    { notCovered }: Install,
    took: number,
): Report {
    const notes: string[] = [];
    if (!isUp) {
        notes.push(
            'Look at "docker compose logs appwrite" in the appwrite folder.',
        );
    }
    if (notCovered.length) {
        notes.push(`Not in the backup: ${notCovered.join('; ')}.`);
    }
    return {
        title: !isUp
            ? 'Backup complete, but Appwrite doesn’t answer yet'
            : notCovered.length
              ? 'Backup complete, but something isn’t in it'
              : downtime
                ? `Backup complete, Appwrite was off for ${formatDuration(downtime)}`
                : 'Backup complete, Appwrite was never off',
        failed: !isUp,
        facts: [
            { label: 'File', value: file.path },
            {
                label: 'Size',
                value: `${formatSize(file.size)}, ${file.encrypted ? 'encrypted' : 'not encrypted'}`,
            },
            { label: 'Took', value: formatDuration(took) },
        ],
        notes,
        command: copyCommand(file),
        saved: file,
    };
}

/** Addresses that only work inside of a network. A server behind NAT knows itself by one of these. */
const privateAddress =
    /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|f[cd]|fe80|::1)/i;

/** The command that copies a backup to the user's computer. Only over SSH, which tells the server's address. */
function copyCommand({ path }: BackupFile): Report['command'] {
    // the client's address and port, then the server's.
    const [, , host, port] = process.env.SSH_CONNECTION?.split(' ') ?? [];
    if (!host || privateAddress.test(host)) return undefined;
    const user = os.userInfo().username;
    const address = host.includes(':') ? `[${host}]` : host;
    return {
        purpose: 'Keep a copy somewhere else. Run this on your computer:',
        line: `scp ${port === '22' ? '' : `-P ${port} `}${user}@${address}:${quote(path)} .`,
    };
}
