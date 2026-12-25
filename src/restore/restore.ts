import { appwriteDir, readCompose } from '../appwrite/compose';
import { describeInstall } from '../appwrite/install';
import { start } from '../appwrite/stack';
import { composeKey } from '../appwrite/volumes';
import { backupsDir, type BackupFile } from '../archive/library';
import {
    extractBackup,
    readBackup,
    type BackupContents,
} from '../archive/reader';
import { findShortage, measure } from '../docker/disk';
import { docker } from '../docker/docker';
import { Temporary } from '../docker/temporary';
import { AbrError } from '../errors';
import { formatSize } from '../format';
import type { Interrupt } from '../interrupt';
import type { Progress } from '../progress';
import { completeFolder, setFolderAside } from './folder';
import { findRemoval, type Removal } from './removal';

/** A checked backup & what it replaces. Nothing is changed yet. */
export interface RestorePlan {
    file: BackupFile;
    passphrase: string | null;
    contents: BackupContents;
    removal: Removal;
}

export interface RestoreResult {
    /** The name of the folder with the replaced install's files, if there was one. */
    oldFolder: string | null;
    /** Files taken from there, as the backup didn't have them. */
    copiedFiles: string[];
}

/** Reads the whole backup & finds what it would replace. Fails if it can't be restored, before anything changes. */
export async function planRestore(
    file: BackupFile,
    passphrase: string | null,
    interrupt: Interrupt,
    progress: Progress,
): Promise<RestorePlan> {
    progress.plan(['Check the backup']);
    progress.next();
    const temporary = new Temporary();
    interrupt.onForce(() => temporary.removeNow());
    try {
        const contents = await readBackup(file, {
            passphrase,
            temporary,
            signal: interrupt.signal,
            onProgress: (bytes) => progress.amount(bytes, file.size),
        });
        const removal = await findRemoval(contents);
        requireRemovable(removal);
        await requireSpace(contents, removal);
        return { file, passphrase, contents, removal };
    } finally {
        await temporary.remove();
    }
}

/** Replaces the current install with the backup & starts it. Only after a person agreed to the plan. */
export async function restoreBackup(
    { file, passphrase, contents, removal }: RestorePlan,
    interrupt: Interrupt,
    progress: Progress,
): Promise<RestoreResult> {
    progress.plan([
        'Remove the current Appwrite',
        'Restore volumes and files',
        ...contents.dumps.map(({ name }) => `Load ${name}`),
        'Start Appwrite',
    ]);

    const temporary = new Temporary();
    let oldFolder: string | null = null;
    let copiedFiles: string[] = [];
    let changing = true;
    interrupt.onForce(() => {
        temporary.removeNow();
        if (changing) progress.warn(incomplete);
    });

    try {
        await interrupt.guard(
            () =>
                progress.warn(
                    'Stopping now leaves Appwrite incomplete. Press Ctrl+C again to stop anyway.',
                ),
            async () => {
                progress.next();
                await removeInstall(removal);
                if (removal.folder) oldFolder = await setFolderAside();

                progress.next();
                await createVolumes(contents.volumes);
                await extractBackup(file, contents.volumes, {
                    passphrase,
                    temporary,
                    signal: interrupt.signal,
                    onProgress: (bytes) => progress.amount(bytes, file.size),
                });
                copiedFiles = await completeFolder(
                    contents.dumps.length
                        ? '"abr restore" again'
                        : `"docker compose up -d" in ${appwriteDir()}`,
                );
                await loadDumps(contents, progress);
            },
        );
    } catch (error) {
        progress.warn(incomplete);
        throw error;
    } finally {
        await temporary.remove();
    }
    changing = false;

    progress.next();
    await start();
    return { oldFolder, copiedFiles };
}

const incomplete =
    'Appwrite is incomplete now. Run "abr restore" again to replace it.';

async function removeInstall({ containers, volumes }: Removal): Promise<void> {
    if (containers.length) {
        // with their anonymous volumes, e.g. those of MongoDB's image.
        await docker(['rm', '-f', '-v', ...containers], { untimed: true });
    }
    if (volumes.length) {
        await docker(
            ['volume', 'rm', '-f', ...volumes.map(({ name }) => name)],
            {
                untimed: true,
            },
        );
    }
}

/** With Compose's own labels, it warns about volumes that it didn't create. */
async function createVolumes(volumes: string[]): Promise<void> {
    for (const volume of volumes) {
        await docker([
            'volume',
            'create',
            '--label',
            'com.docker.compose.project=appwrite',
            '--label',
            `com.docker.compose.volume=${composeKey(volume)}`,
            volume,
        ]);
    }
}

async function loadDumps(
    { dumps }: BackupContents,
    progress: Progress,
): Promise<void> {
    if (dumps.length === 0) return;
    const { databases } = describeInstall(await readCompose(), appwriteDir());
    for (const engine of dumps) {
        progress.next();
        const database = databases.find((found) => found.engine === engine);
        if (!database) {
            throw new AbrError(
                `The backup has a copy of ${engine.name}, but its Compose files have no such service.`,
            );
        }
        await engine.loadDump(database.service);
    }
}

function requireRemovable({ volumes }: Removal): void {
    const users = new Set(volumes.flatMap(({ usedBy }) => usedBy));
    if (users.size) {
        throw new AbrError(
            `Containers that aren’t part of Appwrite use its volumes: ${[...users].join(', ')}.`,
            'Remove them, then try again. Nothing was changed.',
        );
    }
}

/** Fails if the backup won't fit. Once the current install is gone, there's no way back. */
async function requireSpace(
    { size }: BackupContents,
    { volumes }: Removal,
): Promise<void> {
    const { sizes, docker: disk } = await measure(
        volumes.map(({ name }) => name),
        backupsDir(),
    );
    const freed = [...sizes.values()].reduce((a, b) => a + b, 0);
    const shortage = findShortage([
        [{ ...disk, free: disk.free + freed }, size],
    ]);
    if (shortage) {
        throw new AbrError(
            `The backup needs ${formatSize(shortage.need)} on Docker’s disk, but only ${formatSize(shortage.free)} would be free.`,
            'Free some space, then try again. Nothing was changed.',
        );
    }
}
