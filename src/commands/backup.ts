import { readInstall, type Install } from '../appwrite/install';
import { deleteOldScheduled, listPartials } from '../archive/backups';
import { createBackup, type BackupResult } from '../backup/backup';
import { checkSpace } from '../backup/space';
import type { BackupType } from '../archive/details';
import { requireDocker } from '../docker/docker';
import { acquireLock } from '../docker/lock';
import { leftoverVolumes } from '../docker/temporary';
import { describe } from '../errors';
import { formatDuration, formatSize } from '../format';
import { Cancelled } from '../errors';
import { type Overview } from '../overview';
import type { BackupChoice, Report, Ui } from '../ui/ui';
import { passphraseVariable } from '../passphrase';
import { type Context } from './context';
import { copyCommand } from './copy';
import { readOverview, startMeasuring } from '../overview';

export interface BackupCommand {
    type?: BackupType;
    encrypt?: boolean;
    /** Goes ahead even if the disk may be too small. */
    yes?: boolean;
    /** Marks it as scheduled, & deletes the oldest of those beyond this number. */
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
    // it goes on while a person answers.
    const measuring = startMeasuring(overview, install, interrupt.signal);
    let choice: BackupChoice;
    let passphrase: string | null = null;
    try {
        choice = await ui.chooseBackup(
            { type: options.type, encrypt: options.encrypt },
            overview,
        );
        // before Appwrite is paused or stopped.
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
    const measured = await measuring.measured;
    const shortage = checkSpace(measured, install.databases, type);
    if (shortage && !options.yes && !(await ui.confirmSpace(shortage))) {
        throw new Cancelled();
    }

    const result = await createBackup({
        install,
        measure: measured,
        type,
        passphrase,
        scheduled: options.keep !== undefined,
        interrupt,
        progress: ui,
    });
    const done = report(result, install, Date.now() - startedAt);
    // only once the new one is fine, also if the disk is too small for both.
    if (options.keep && !done.failed) {
        const old = deleteOld(options.keep, result, ui);
        if (old.length) done.facts.push(['Deleted', old.join(', ')]);
    }
    return done;
}

/** Tells about what killed runs left behind. Not removed, as nobody knows whether it's still needed. */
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
    { file, downtime, answers }: BackupResult,
    { notCovered }: Install,
    took: number,
): Report {
    return {
        title: !answers
            ? 'Backup complete, but Appwrite doesn’t answer yet'
            : notCovered.length
              ? 'Backup complete, but something isn’t in it'
              : downtime
                ? `Backup complete, Appwrite was off for ${formatDuration(downtime)}`
                : 'Backup complete, Appwrite was never off',
        failed: !answers,
        facts: [
            ['File', file.path],
            [
                'Size',
                `${formatSize(file.size)}, ${file.encrypted ? 'encrypted' : 'not encrypted'}`,
            ],
            ['Took', formatDuration(took)],
        ],
        notes: [
            ...(answers
                ? []
                : [
                      'Look at "docker compose logs appwrite" in the appwrite folder.',
                  ]),
            ...(notCovered.length
                ? [`Not in the backup: ${notCovered.join('; ')}.`]
                : []),
        ],
        command: copyCommand(file),
        saved: file,
    };
}
