import * as fs from 'node:fs';
import * as path from 'node:path';
import { requireHelper } from '../archive/helper';
import type { BackupContents } from '../archive/reader';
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
import { currentInstall } from '../restore/removal';
import { checkBackup, planRestore, restoreBackup } from '../restore/restore';
import { missesOverride, noOverride, shareable } from '../ui/text';
import { Cancelled, type Report, type Ui } from '../ui/ui';
import { backup } from './backup';
import { passphraseVariable, type Context } from './context';

export interface RestoreCommand {
    file?: string;
    /** Replaces the current install without asking. */
    yes?: boolean;
}

/** `abr restore`: checks a backup, shows what it replaces, & only then replaces it. */
export async function restore(
    options: RestoreCommand,
    context: Context,
): Promise<Report> {
    const { ui, interrupt } = context;
    await requireDocker();
    await acquireLock();
    requireDefaultProject();

    const file = await pickBackup(options.file, 'restore', ui);
    ui.begin('restore');
    await requireHelper(interrupt.signal);
    const { contents, passphrase } = await checkWithPassphrase(file, context);

    let plan = await planRestore(file, contents);
    while (!options.yes && (await ui.confirmRestore(plan)) === 'backup') {
        await backUpFirst(context);
        // it took some of the disk.
        plan = await planRestore(file, contents);
    }

    ui.begin('restore');
    const { oldFolder, copiedFiles, otherServices, downtime, answers } =
        await restoreBackup(plan, { passphrase, interrupt, progress: ui });
    return {
        title: answers
            ? 'Restore complete, Appwrite is running'
            : 'Restore complete, but Appwrite doesn’t answer yet',
        facts: [
            ['Backup', describeAge(file)],
            ['Appwrite', `was off for ${formatDuration(downtime)}`],
            ...(oldFolder
                ? ([['Old folder', oldFolder]] satisfies Report['facts'])
                : []),
        ],
        notes: [
            ...(answers
                ? []
                : [
                      'Look at "docker compose logs appwrite" in the appwrite folder.',
                  ]),
            ...(copiedFiles.length
                ? [
                      `The backup didn’t have ${copiedFiles.join(', ')}, so ABR kept this server’s.`,
                  ]
                : []),
            ...(otherServices ? [otherServices] : []),
            ...(missesOverride(plan) ? [noOverride] : []),
            'On a new domain? Change it in appwrite/.env, then run "docker compose up -d" there.',
        ],
    };
}

/** Saves what a restore is about to delete. A person who changes their mind, or a failure, leads back to the question. */
async function backUpFirst(context: Context): Promise<void> {
    try {
        await context.ui.showReport(await backup({}, context));
    } catch (error) {
        if (error instanceof Cancelled) return;
        if (!(error instanceof AbrError)) throw error;
        await context.ui.showError(error);
    }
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
    if (purpose === 'restore') {
        return ui.chooseFile(backups, purpose, await currentInstall());
    }

    const encrypted = shareable(backups);
    if (encrypted.length === 0) {
        throw new AbrError(
            'Only encrypted backups can be shared, as Cloudflare can read what goes through its tunnel.',
            'Make one with "abr backup --encrypt".',
        );
    }
    return ui.chooseFile(encrypted, purpose, null);
}

/** Checks the backup, & asks again for a passphrase that doesn't open it. */
async function checkWithPassphrase(
    file: BackupFile,
    { ui, interrupt }: Context,
): Promise<{ contents: BackupContents; passphrase: string | null }> {
    const known = file.encrypted ? passphraseVariable() : null;
    let problem: string | undefined;
    for (;;) {
        const passphrase = file.encrypted
            ? (known ?? (await ui.askPassphrase('open', problem)))
            : null;
        try {
            const contents = await checkBackup(file, {
                passphrase,
                interrupt,
                progress: ui,
            });
            return { contents, passphrase };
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
