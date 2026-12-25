import * as fs from 'node:fs';
import * as path from 'node:path';
import { readInstall, type Install } from '../appwrite/install';
import { requireHelper } from '../archive/helper';
import { backupsDir, listPartials } from '../archive/library';
import { createBackup, type BackupResult } from '../backup/backup';
import { checkSpace } from '../backup/space';
import { backupTypes, type BackupType } from '../backup/types';
import { measure, type Measure } from '../docker/disk';
import { dockerList, requireDocker } from '../docker/docker';
import { acquireLock } from '../docker/lock';
import { leftoverVolumes } from '../docker/temporary';
import { AbrError } from '../errors';
import { formatDuration, formatSize } from '../format';
import { Cancelled, type Report, type Ui } from '../ui/ui';
import { passphraseVariable, type Context } from './context';

export interface BackupCommand {
    type?: BackupType['id'];
    encrypt?: boolean;
    /** Goes ahead even if the disk may be too small. */
    yes?: boolean;
}

/** `abr backup`: asks for what the options leave open, then makes the backup. */
export async function backup(
    options: BackupCommand,
    { ui, interrupt }: Context,
): Promise<Report> {
    await requireDocker();
    await acquireLock();
    const install = await readInstall();

    const type =
        backupTypes.find(({ id }) => id === options.type) ??
        (await ui.chooseBackupType(backupTypes));
    const encrypt = options.encrypt ?? (await ui.chooseEncryption());
    // before Appwrite is paused or stopped.
    const passphrase = encrypt
        ? (passphraseVariable() ?? (await ui.askPassphrase('encrypt')))
        : null;

    ui.begin(`${type.name} backup`, notes[type.interruption]);
    ui.plan(['Measure Appwrite']);
    ui.next();
    await warnLeftovers(ui);
    const startedAt = Date.now();
    const sizes = await measureInstall(install, interrupt.signal);
    const problem = checkSpace(sizes, install.databases, type);
    if (problem?.certain) {
        throw new AbrError(
            `Copying the databases needs ${formatSize(problem.need)} on Docker’s disk, but only ${formatSize(problem.free)} are free.`,
            'Free some space, or make a semi-hot backup, which needs no copies.',
        );
    }
    if (problem && !options.yes && !(await ui.confirmSpace(problem))) {
        throw new Cancelled();
    }

    const result = await createBackup({
        install,
        measure: sizes,
        type,
        passphrase,
        interrupt,
        progress: ui,
    });
    return report(result, install, Date.now() - startedAt);
}

const notes: Record<BackupType['interruption'], string> = {
    none: 'Appwrite keeps running.',
    pause: 'Appwrite is paused while the backup is written.',
    stop: 'Appwrite is stopped while the backup is written.',
};

/** Measures the install's volumes that exist, the others belong to services that never started. */
export async function measureInstall(
    { volumes }: Install,
    signal?: AbortSignal,
): Promise<Measure> {
    // ABR's own, docker would create it as root.
    fs.mkdirSync(backupsDir(), { recursive: true });
    await requireHelper(signal);
    const existing = await dockerList(['volume', 'ls', '-q']);
    return measure(
        volumes.filter((name) => existing.includes(name)),
        backupsDir(),
        signal,
    );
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

function report(
    { file, contentSize, downtime }: BackupResult,
    { notCovered }: Install,
    took: number,
): Report {
    return {
        title: 'Backup complete',
        facts: [
            ['File', path.join('backups', file.name)],
            [
                'Size',
                `${formatSize(file.size)}, from ${formatSize(contentSize)}`,
            ],
            ['Encrypted', file.encrypted ? 'yes' : 'no'],
            ['Took', formatDuration(took)],
            ['Downtime', downtime ? formatDuration(downtime) : 'none'],
        ],
        notes: [
            ...(notCovered.length
                ? [`Not in the backup: ${notCovered.join('; ')}.`]
                : []),
            'Copy it to another place. If this server is lost, the backup is too.',
        ],
    };
}
