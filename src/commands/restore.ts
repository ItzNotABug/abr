import * as fs from 'node:fs';
import * as path from 'node:path';
import { requireHelper } from '../archive/helper';
import {
    backupsDir,
    describeBackup,
    listBackups,
    type BackupFile,
} from '../archive/library';
import { requireDocker } from '../docker/docker';
import { acquireLock } from '../docker/lock';
import { AbrError, WrongPassphrase } from '../errors';
import { formatDuration, formatTime } from '../format';
import { planRestore, restoreBackup } from '../restore/restore';
import { Cancelled, type Report, type Ui } from '../ui/ui';
import { passphraseVariable, type Context } from './context';

export interface RestoreCommand {
    file?: string;
    /** Replaces the current install without asking. */
    yes?: boolean;
}

/** `abr restore`: checks a backup, shows what it replaces, & only then replaces it. */
export async function restore(
    options: RestoreCommand,
    { ui, interrupt }: Context,
): Promise<Report> {
    await requireDocker();
    await acquireLock();
    requireDefaultProject();

    const file = await pickBackup(options.file, 'restore', ui);
    ui.begin('Restore', 'Nothing is changed yet.');
    await requireHelper(interrupt.signal);
    const plan = await planWithPassphrase(file, { ui, interrupt });
    if (!options.yes && !(await ui.confirmRestore(plan))) throw new Cancelled();

    ui.begin('Restore', 'Appwrite is down until this is done.');
    const startedAt = Date.now();
    const { oldFolder, copiedFiles } = await restoreBackup(plan, interrupt, ui);
    return {
        title: 'Restore complete',
        facts: [
            ['Backup', describeAge(file)],
            ['Took', formatDuration(Date.now() - startedAt)],
            ...(oldFolder
                ? ([['Old folder', oldFolder]] satisfies Report['facts'])
                : []),
        ],
        notes: [
            'Appwrite is starting. That can take a minute.',
            ...(copiedFiles.length
                ? [
                      `The backup didn’t have ${copiedFiles.join(', ')}, so ABR used the current ones.`,
                  ]
                : []),
            'On a new domain? Change it in appwrite/.env, then run "docker compose up -d" there.',
        ],
    };
}

/** The backup from `--file`, by its name or path, or the one a person picks. */
export async function pickBackup(
    name: string | undefined,
    purpose: 'restore' | 'share',
    ui: Ui,
): Promise<BackupFile> {
    if (name) {
        const found = [path.resolve(name), path.join(backupsDir(), name)].find(
            (file) => fs.existsSync(file),
        );
        if (found) return describeBackup(found);
        throw new AbrError(`There’s no backup ${name}.`);
    }

    const backups = listBackups();
    if (backups.length === 0) {
        throw new AbrError(
            'There are no backups in this folder.',
            'Put them into a folder called backups, next to the appwrite folder.',
        );
    }
    if (purpose === 'restore') return ui.chooseBackup(backups, purpose);

    const encrypted = backups.filter((backup) => backup.encrypted);
    if (encrypted.length === 0) {
        throw new AbrError(
            'Only encrypted backups can be shared, as Cloudflare can read what goes through its tunnel.',
            'Make one with "abr backup --encrypt".',
        );
    }
    return ui.chooseBackup(encrypted, purpose);
}

/** Checks the backup, & asks again for a passphrase that doesn't open it. */
async function planWithPassphrase(
    file: BackupFile,
    { ui, interrupt }: Context,
) {
    const known = file.encrypted ? passphraseVariable() : null;
    let problem: string | undefined;
    for (;;) {
        const passphrase = file.encrypted
            ? (known ?? (await ui.askPassphrase('open', problem)))
            : null;
        try {
            return await planRestore(file, passphrase, interrupt, ui);
        } catch (error) {
            if (!(error instanceof WrongPassphrase)) throw error;
            if (known) {
                throw new AbrError(
                    'The passphrase in ABR_GPG_PASSPHRASE doesn’t open this backup.',
                );
            }
            problem = error.message;
        }
    }
}

/** Restores write `appwrite_*` volumes, which Compose only uses in the project `appwrite`. */
function requireDefaultProject(): void {
    const project = process.env.COMPOSE_PROJECT_NAME;
    if (project && project !== 'appwrite') {
        throw new AbrError(
            `COMPOSE_PROJECT_NAME is ${project}, but ABR only restores the default project, appwrite.`,
            'Unset it, then try again.',
        );
    }
}

function describeAge({ createdAt, name }: BackupFile): string {
    return createdAt ? `${formatTime(createdAt)}, ${name}` : name;
}
