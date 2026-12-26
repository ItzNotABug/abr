import { appwriteDir } from '../appwrite/compose';
import { insideOf, isUnfinished } from '../appwrite/install';
import type { BackupFile } from '../archive/backups';
import type { BackupContents } from '../archive/reader';
import { requireDocker } from '../docker/docker';
import { requireHelper } from '../docker/helper';
import { acquireLock } from '../docker/lock';
import { AbrError, Cancelled, UsageError, WrongPassphrase } from '../errors';
import { formatDuration, formatTime } from '../format';
import { passphraseVariable } from '../passphrase';
import { removeNewFolder } from '../restore/folder';
import { checkBackup, planRestore, type RestorePlan } from '../restore/plan';
import { restoreBackup, type RestoreResult } from '../restore/restore';
import { readServer } from '../restore/server';
import { missingNotes } from '../ui/text';
import type { Fact, Report } from '../ui/ui';
import { backup } from './backup';
import type { Context } from './context';
import { pickBackup } from './pick';

export interface RestoreCommand {
    file?: string;
    /** Replaces the current install without asking. */
    yes?: boolean;
}

/** `abr restore`: checks a backup, shows what it replaces, and only then replaces it. */
export async function restore(
    { file: name, yes }: RestoreCommand,
    context: Context,
): Promise<Report> {
    const { ui, interrupt } = context;
    if (!yes && !ui.canAsk) {
        throw new UsageError(
            'Without a terminal, ABR can’t ask whether to replace Appwrite.',
            'Add --yes if you want that.',
        );
    }
    await requireDocker();
    await acquireLock();
    // fails early if the Appwrite here belongs to another folder, as checking a backup takes long.
    const { setup, containers, volumes: current } = await readServer();
    if (yes && current.length && !containers.length && !isUnfinished()) {
        throw new AbrError(
            `There are volumes of an Appwrite, but no containers that tell whether it’s the one in ${appwriteDir()}.`,
            'Start it with "docker compose up -d" first, or restore in a terminal without --yes. Nothing was changed.',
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
            // again, as the new backup takes up space.
            plan = await planRestore(file, contents, options);
        }

        ui.begin('restore');
        return report(plan, await restoreBackup(plan, options));
    } finally {
        await removeNewFolder();
    }
}

function report(
    plan: RestorePlan,
    { oldFolder, downtime, isUp }: RestoreResult,
): Report {
    const { file, keptFiles, folder } = plan;
    const facts: Fact[] = [
        { label: 'Backup', value: describeAge(file) },
        { label: 'Appwrite', value: `was off for ${formatDuration(downtime)}` },
    ];
    if (oldFolder) facts.push({ label: 'Old folder', value: oldFolder });

    const notes: string[] = [];
    if (!isUp) {
        notes.push(
            'Look at "docker compose logs appwrite" in the appwrite folder.',
        );
    }
    const kept = [...keptFiles, ...folder.moved];
    if (kept.length) {
        notes.push(
            `The backup didn’t have ${kept.join(', ')}, so ABR kept this server’s.`,
        );
    }
    if (folder.formerDir) {
        notes.push(
            `The backup’s Compose files named ${folder.formerDir}, now they name ${appwriteDir()}.`,
        );
    }
    notes.push(
        ...missingNotes(plan),
        'On a new domain? Change it in appwrite/.env, then run "docker compose up -d" there.',
    );
    return {
        title: isUp
            ? 'Restore complete, Appwrite is running'
            : 'Everything is restored, but Appwrite doesn’t answer yet',
        failed: !isUp,
        facts,
        notes,
    };
}

/** The restore renames the `appwrite` folder, so a backup inside of it couldn't be found anymore. */
function requireOutside({ path: file }: BackupFile): void {
    if (insideOf(appwriteDir(), file) === null) return;
    throw new AbrError(
        'This backup is inside the appwrite folder, which a restore replaces.',
        'Move it into the backups folder, then try again. Nothing was changed.',
    );
}

/** Backs up what a restore is about to delete. `null` if that was cancelled or failed. */
async function backUpFirst(context: Context): Promise<BackupFile | null> {
    const next = 'back to the restore';
    try {
        const made = await backup({}, context);
        await context.ui.showReport(made, next);
        return made.saved ?? null;
    } catch (error) {
        if (error instanceof Cancelled) return null;
        if (!(error instanceof AbrError)) throw error;
        await context.ui.showError(error, next);
        return null;
    }
}

/** Checks the backup, and asks again for a passphrase that doesn't open it. */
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
