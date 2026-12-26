import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir } from '../appwrite/compose';
import { filesIn } from '../appwrite/install';
import {
    buildsVolume,
    cacheVolume,
    composeKey,
    skippedVolumes,
} from '../appwrite/volumes';
import type { BackupContents } from '../archive/reader';
import { AbrError } from '../errors';
import type { Current } from './current';

/** What a restore replaces. Nothing is removed before a person agreed to exactly this. */
export interface Removal {
    containers: string[];
    volumes: string[];
    /** What's wrong with the Appwrite that's here, if anything. */
    problem: string | null;
    /** Whether there's an `appwrite` folder, which is kept under another name. */
    folder: boolean;
    /** Files of the current folder that the backup doesn't have, so they're kept. */
    filesNotInBackup: string[];
    /** `true` if the backup has no compiled functions & sites, so the ones here stay. */
    keepsBuilds: boolean;
}

/** Finds what's in the way of a backup. Fails if something outside of Appwrite uses it. */
export function findRemoval(
    contents: BackupContents,
    { setup, problem, containers, volumes }: Current,
): Removal {
    const isKept = (name: string) =>
        !contents.volumes.has(name) &&
        // backups of ABR before 0.2 don't have this volume: replacing it with nothing would lose the only copy.
        (name === buildsVolume ||
            // the cache goes, its previews are of files that go away.
            (composeKey(name) in skippedVolumes && name !== cacheVolume));
    const removed = volumes
        // not every volume that looks like Appwrite's, one may be a copy someone made by hand.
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
        containers,
        volumes: removed.map(({ name }) => name),
        problem,
        folder: fs.existsSync(appwriteDir()),
        filesNotInBackup: (setup?.files ?? filesIn(appwriteDir())).filter(
            (file) =>
                !contents.files.includes(file) &&
                fs.existsSync(path.join(appwriteDir(), file)),
        ),
        keepsBuilds:
            isKept(buildsVolume) &&
            volumes.some(({ name }) => name === buildsVolume),
    };
}
