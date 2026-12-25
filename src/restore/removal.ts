import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir, composeFiles, readCompose } from '../appwrite/compose';
import { describeInstall, type Install } from '../appwrite/install';
import {
    buildsVolume,
    cacheVolume,
    isAppwriteVolume,
    knownVolumes,
    skippedVolumes,
    volumeName,
} from '../appwrite/volumes';
import type { BackupContents } from '../archive/reader';
import { dockerList } from '../docker/docker';

/** What a restore replaces. Nothing is removed before a person agreed to exactly this. */
export interface Removal {
    containers: string[];
    volumes: {
        name: string;
        /** Whether the backup brings it back. */
        inBackup: boolean;
        /** Containers outside of Appwrite that use it, & would keep it from being removed. */
        usedBy: string[];
    }[];
    /** Whether there's an `appwrite` folder, which is kept under another name. */
    folder: boolean;
    /** The services that Compose starts now, `null` if there's no working install. */
    services: string[] | null;
    /** Files Appwrite uses now that the backup doesn't have, so they're kept. */
    filesNotInBackup: string[];
    /** `true` if the backup has no compiled functions & sites, so the ones here stay. */
    keepsBuilds: boolean;
}

/** Finds what's in the way of a backup: the install's containers, & Appwrite's volumes. */
export async function findRemoval(contents: BackupContents): Promise<Removal> {
    const install = await currentInstall();
    // the install's own project, another stack named `appwrite` isn't part of it.
    const project = `label=com.docker.compose.project=${install?.project ?? 'appwrite'}`;
    const [containers, projectVolumes, allVolumes] = await Promise.all([
        dockerList(['ps', '-a', '--filter', project, '--format', '{{.Names}}']),
        dockerList(['volume', 'ls', '-q', '--filter', project]),
        dockerList(['volume', 'ls', '-q']),
    ]);

    // backups of ABR before 0.2 have no builds: replacing them with nothing would lose the only copy.
    const keepsBuilds =
        !contents.volumes.has(buildsVolume) &&
        allVolumes.includes(buildsVolume);
    const kept = [
        ...Object.keys(skippedVolumes).map(volumeName),
        ...(install?.skipped ?? []),
        ...(keepsBuilds ? [buildsVolume] : []),
    ].filter(
        (name) =>
            !contents.volumes.has(name) &&
            // its previews are of the files that go away.
            name !== cacheVolume,
    );

    // not every volume that looks like Appwrite's, one may be a copy someone made by hand.
    const wanted = [
        ...projectVolumes.filter((name) => isAppwriteVolume(name)),
        ...knownVolumes,
        ...(install?.volumes ?? []),
        ...contents.volumes.keys(),
    ];
    const names = allVolumes.filter(
        (name) => wanted.includes(name) && !kept.includes(name),
    );

    return {
        containers,
        volumes: await Promise.all(
            names.map(async (name) => ({
                name,
                inBackup: contents.volumes.has(name),
                usedBy: (
                    await dockerList([
                        'ps',
                        '-a',
                        '--filter',
                        `volume=${name}`,
                        '--format',
                        '{{.Names}}',
                    ])
                ).filter((user) => !containers.includes(user)),
            })),
        ),
        folder: fs.existsSync(appwriteDir()),
        services: install?.services ?? null,
        // a restore that failed halfway may have left only these.
        filesNotInBackup: (
            install?.files ?? composeFiles(appwriteDir())
        ).filter(
            (file) =>
                !contents.files.includes(file) &&
                fs.existsSync(path.join(appwriteDir(), file)),
        ),
        keepsBuilds,
    };
}

/** The install that's here now, `null` if there's none or it's too broken to read, e.g. after a failed restore. */
export async function currentInstall(): Promise<Install | null> {
    if (!fs.existsSync(appwriteDir())) return null;
    try {
        return describeInstall(await readCompose(), appwriteDir());
    } catch {
        return null;
    }
}
