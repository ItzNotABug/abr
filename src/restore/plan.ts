import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir } from '../appwrite/compose';
import { filesIn } from '../appwrite/install';
import {
    buildsVolume,
    cacheVolume,
    composeKey,
    leftOutVolumes,
} from '../appwrite/volumes';
import { backupsDir, type BackupFile } from '../archive/backups';
import { readBackup, type BackupContents } from '../archive/reader';
import { findShortage, measure, type Disk } from '../docker/disk';
import { Temporary } from '../docker/temporary';
import { AbrError } from '../errors';
import { formatSize } from '../format';
import type { Interrupt } from '../interrupt';
import type { Progress } from '../progress';
import { unpackFolder, type NewFolder } from './folder';
import { readServer, type Server } from './server';

/** What a restore does with the Appwrite that's here. */
export interface Replaced {
    /** What's wrong with it, if anything. */
    problem: string | null;
    /** Whether there's an `appwrite` folder, which is kept under another name. */
    hasFolder: boolean;
    /** Containers to remove. */
    containers: string[];
    /** Volumes to remove. */
    volumes: string[];
    /** Files of the folder that the backup doesn't have, so they move to the new one. */
    keptFiles: string[];
    /** `true` if the backup has no compiled functions and sites, so the ones here stay. */
    keepsBuilds: boolean;
}

/** A checked backup and what it replaces. Nothing is changed before the user agreed to exactly this. */
export interface RestorePlan extends Replaced {
    file: BackupFile;
    contents: BackupContents;
    /** The bytes of the volumes to remove. */
    sizes: Map<string, number>;
    /** The backup's `appwrite` folder, ready next to the current one. */
    folder: NewFolder;
}

export interface RestoreOptions {
    /** `null` if the backup isn't encrypted. */
    passphrase: string | null;
    interrupt: Interrupt;
    progress: Progress;
}

/** Reads the whole backup, so that a damaged one is found before anything changes. */
export async function checkBackup(
    file: BackupFile,
    { passphrase, interrupt, progress }: RestoreOptions,
): Promise<BackupContents> {
    progress.plan(['Check the backup']);
    progress.next();
    const temporary = new Temporary();
    interrupt.onForce(() => temporary.removeLater());
    try {
        return await readBackup(file, {
            passphrase,
            temporary,
            signal: interrupt.signal,
            onProgress: (bytes) => progress.amount(bytes, file.size),
        });
    } finally {
        await temporary.remove();
    }
}

/**
 * Finds what a checked backup would replace, and prepares its `appwrite` folder. Fails if it can't be restored, before
 * anything changes.
 */
export async function planRestore(
    file: BackupFile,
    contents: BackupContents,
    { passphrase, interrupt }: RestoreOptions,
): Promise<RestorePlan> {
    const replaced = findReplaced(contents, await readServer());
    const { sizes, docker: disk } = await measure(
        replaced.volumes,
        backupsDir(),
    );
    requireSpace(file, contents, disk, sizes);

    const temporary = new Temporary();
    interrupt.onForce(() => temporary.removeLater());
    const folder = await unpackFolder(file, contents, replaced.keptFiles, {
        passphrase,
        temporary,
        signal: interrupt.signal,
    }).finally(() => temporary.remove());
    return { ...replaced, file, contents, sizes, folder };
}

/**
 * Looks again right before the deletion. Appwrite ran on while the question was open and images were downloaded, so a
 * build may use a volume by now, or the disk is fuller.
 */
export async function checkAgain({
    file,
    contents,
    sizes,
}: RestorePlan): Promise<Replaced> {
    // without the volumes: counting them again takes long and changes little.
    const { docker: disk } = await measure([], backupsDir());
    requireSpace(file, contents, disk, sizes);
    return findReplaced(contents, await readServer());
}

/** Finds what's in the way of a backup. Fails if something outside of Appwrite uses it. */
export function findReplaced(
    contents: BackupContents,
    { setup, problem, containers, volumes }: Server,
): Replaced {
    const isKept = (name: string) =>
        !contents.volumes.has(name) &&
        // backups of ABR before 0.2 don't have this volume: replacing it with nothing would lose the only copy.
        (name === buildsVolume ||
            // the cache goes, its previews are of files that go away.
            (composeKey(name) in leftOutVolumes && name !== cacheVolume));
    const removed = volumes
        // a volume that only looks like Appwrite's may be a copy that someone made by hand.
        .filter(
            ({ name, isOwn }) =>
                isOwn ||
                setup?.volumes.includes(name) ||
                contents.volumes.has(name),
        )
        .filter(({ name }) => !isKept(name));

    const users = new Set(removed.flatMap(({ usedBy }) => usedBy));
    if (users.size) {
        throw new AbrError(
            `Containers that aren’t part of Appwrite use its volumes: ${[...users].join(', ')}.`,
            'If Appwrite builds a function or site, wait until it’s done. Otherwise remove them, then try again. Nothing was changed.',
        );
    }
    return {
        problem,
        hasFolder: fs.existsSync(appwriteDir()),
        containers,
        volumes: removed.map(({ name }) => name),
        keptFiles: (setup?.files ?? filesIn(appwriteDir())).filter(
            (file) =>
                !contents.files.includes(file) &&
                fs.existsSync(path.join(appwriteDir(), file)),
        ),
        keepsBuilds:
            isKept(buildsVolume) &&
            volumes.some(({ name }) => name === buildsVolume),
    };
}

/** How much larger a loaded dump can be, for backups that don't say it. */
const dumpGrowth = 15;

/**
 * Fails if the backup won't fit. Once the current install is gone, there's no way back.
 *
 * @param removed the bytes of each volume that a restore removes.
 */
function requireSpace(
    { details }: BackupFile,
    { volumes, dumps }: BackupContents,
    disk: Disk,
    removed: Map<string, number>,
): void {
    const freed = Math.sumPrecise(removed.values());
    const archive = Math.sumPrecise(volumes.values());
    const loaded = dumps.map(
        ({ volume }) =>
            details?.volumes[volume] ?? (volumes.get(volume) ?? 0) * dumpGrowth,
    );
    const shortage = findShortage([
        [
            { ...disk, free: disk.free + freed },
            archive + Math.sumPrecise(loaded),
        ],
    ]);
    if (shortage) {
        throw new AbrError(
            `The backup needs ${formatSize(shortage.need)} on Docker’s disk, but only ${formatSize(shortage.free)} would be free.`,
            'Free some space, then try again. Nothing was changed.',
        );
    }
}
