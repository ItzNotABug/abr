import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir } from '../appwrite/compose';
import { insideOf, isUnfinished, type Setup } from '../appwrite/install';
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
import { readCurrent } from '../restore/current';
import { removeNewFolder } from '../restore/folder';
import {
    checkBackup,
    planRestore,
    restoreBackup,
    type RestorePlan,
    type RestoreResult,
} from '../restore/restore';
import { missingFacts, shareable } from '../ui/text';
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
    { file: name, yes }: RestoreCommand,
    context: Context,
): Promise<Report> {
    const { ui, interrupt } = context;
    await requireDocker();
    await acquireLock();
    // refuses another folder's Appwrite before a long check. The plan looks again.
    const { setup, isUnsure } = await readCurrent();
    if (yes && isUnsure) {
        throw new AbrError(
            `Nothing tells whether this server’s Appwrite was started from ${appwriteDir()}, so ABR has to ask.`,
            'Run it in a terminal, without --yes. Nothing was changed.',
        );
    }

    const file = await pickBackup(name, 'restore', ui, setup);
    requireOutside(file);
    const volumes =
        file.details && new Map(Object.entries(file.details.volumes));
    ui.begin('restore', volumes ?? undefined);
    await requireHelper(interrupt.signal);
    const { contents, passphrase } = await checkWithPassphrase(file, context);

    const options = { passphrase, interrupt, progress: ui };
    try {
        let plan = await planRestore(file, contents, options);
        let saved: BackupFile | null = null;
        while (!yes && (await ui.confirmRestore(plan, saved)) === 'backup') {
            saved = await backUpFirst(context);
            // it took some of the disk.
            plan = await planRestore(file, contents, options);
        }

        const startedAt = Date.now();
        for (let isFirst = true; ; isFirst = false) {
            ui.begin('restore');
            try {
                const result = await restoreBackup(plan, options);
                if (!isFirst) result.downtime = Date.now() - startedAt;
                return report(plan, result);
            } catch (error) {
                // the person already agreed to it, & Appwrite is off until it works.
                if (interrupt.signal.aborted || !isUnfinished()) throw error;
                if (!(await ui.showError(error, { canRetry: true }))) {
                    throw new Cancelled();
                }
            }
            plan = await planRestore(file, contents, options);
        }
    } finally {
        await removeNewFolder();
    }
}

function report(
    plan: RestorePlan,
    { oldFolder, downtime, answers }: RestoreResult,
): Report {
    const { file, removal, folder, otherServices } = plan;
    const kept = [...removal.filesNotInBackup, ...folder.moved];
    return {
        title: answers
            ? 'Restore complete, Appwrite is running'
            : 'Everything is restored, but Appwrite doesn’t answer yet',
        failed: !answers,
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
            ...(kept.length
                ? [
                      `The backup didn’t have ${kept.join(', ')}, so ABR kept this server’s.`,
                  ]
                : []),
            ...(folder.formerDir
                ? [
                      `The backup’s Compose files named ${folder.formerDir}, now they name ${appwriteDir()}.`,
                  ]
                : []),
            ...(otherServices ? [otherServices] : []),
            ...missingFacts(plan),
            'On a new domain? Change it in appwrite/.env, then run "docker compose up -d" there.',
        ],
    };
}

/** The `appwrite` folder gets another name, & the backup's path would be wrong. */
function requireOutside({ path: file }: BackupFile): void {
    if (insideOf(appwriteDir(), file) === null) return;
    throw new AbrError(
        'This backup is inside the appwrite folder, which a restore replaces.',
        'Move it into the backups folder, then try again. Nothing was changed.',
    );
}

/** Saves what a restore is about to delete. A person who changes their mind, or a failure, leads back to the question. */
async function backUpFirst(context: Context): Promise<BackupFile | null> {
    const next = 'back to the restore';
    try {
        const made = await backup({}, context);
        await context.ui.showReport(made, next);
        return made.saved ?? null;
    } catch (error) {
        if (error instanceof Cancelled) return null;
        if (!(error instanceof AbrError)) throw error;
        await context.ui.showError(error, { next });
        return null;
    }
}

/**
 * The backup from `--file`, by its name or path, or the one a person picks.
 *
 * @param setup what's here now, to compare it with the backups.
 */
export async function pickBackup(
    name: string | undefined,
    purpose: 'restore' | 'share',
    ui: Ui,
    setup: Setup | null = null,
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
        return ui.chooseFile(backups, purpose, setup);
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

function describeAge({ createdAt, name }: BackupFile): string {
    return createdAt ? `${formatTime(createdAt)}, ${name}` : name;
}
