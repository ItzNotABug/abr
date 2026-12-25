import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir, readCompose } from '../appwrite/compose';
import {
    describeSetup,
    isInstalled,
    isUnfinished,
    realPath,
    unfinished,
    type Setup,
} from '../appwrite/install';
import { isAppwriteVolume, project } from '../appwrite/volumes';
import { dockerList } from '../docker/docker';
import { AbrError, DockerError } from '../errors';

/** The Appwrite that a restore from this folder replaces. */
export interface Current {
    /** `null` if there's none, or Compose can't read it. */
    setup: Setup | null;
    /** What's wrong with it, if anything. */
    problem: string | null;
    containers: string[];
}

/**
 * Finds what runs here. Fails if this server has an Appwrite that may belong to another folder, as a restore would
 * delete that one.
 *
 * It belongs to this folder if Compose reads its project here, or if one of its containers was started from here.
 */
export async function readCurrent(): Promise<Current> {
    const { setup, problem } = await readSetup();
    if (setup && setup.project !== project) {
        throw new AbrError(
            `The Appwrite in ${appwriteDir()} is the Compose project ${setup.project}, but ABR only restores the default project, ${project}.`,
            'The name comes from COMPOSE_PROJECT_NAME or from the Compose file. Nothing was changed.',
        );
    }

    const containers = await listContainers();
    const folders = [...new Set(containers.map(({ folder }) => folder))];
    const isHere = (folder: string) =>
        realPath(folder) === realPath(appwriteDir());
    const others = folders.filter(
        (folder) => !isHere(folder) && mayExist(folder),
    );
    if (others.length) {
        throw new AbrError(
            `This server’s Appwrite belongs to another folder: ${others.join(' and ')}.`,
            `Run ABR in ${path.dirname(others[0] ?? '')} to replace it. If nothing uses that folder anymore, move it away first. Nothing was changed.`,
        );
    }

    if (!setup && !folders.some(isHere)) {
        await requireNone(containers.length > 0, problem);
    }
    return { setup, problem, containers: containers.map(({ name }) => name) };
}

async function readSetup(): Promise<Pick<Current, 'setup' | 'problem'>> {
    if (!isInstalled()) return { setup: null, problem: null };
    try {
        return {
            setup: describeSetup(await readCompose(), appwriteDir()),
            problem: isUnfinished() ? unfinished : null,
        };
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        return {
            setup: null,
            problem: `Compose can’t read this Appwrite: ${error.message}`,
        };
    }
}

/** The project's containers, each with the folder it was started from. */
async function listContainers(): Promise<{ name: string; folder: string }[]> {
    const lines = await dockerList([
        'ps',
        '-a',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--format',
        '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}',
    ]);
    return lines.map((line) => {
        const [name = '', folder = ''] = line.split('\t');
        return { name, folder };
    });
}

/**
 * Whether a container's folder is on this server. Appwrite's own installer runs in a container & leaves its path from
 * there, which says nothing about this server.
 */
function mayExist(folder: string): boolean {
    if (!folder) return false;
    try {
        fs.statSync(folder);
        return true;
    } catch (error) {
        // this user may not be allowed to look.
        const { code } = error as NodeJS.ErrnoException;
        return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
}

/** Fails if there's an Appwrite, of which nothing tells that it's the one of this folder. */
async function requireNone(
    hasContainers: boolean,
    problem: string | null,
): Promise<void> {
    const all = await dockerList(['volume', 'ls', '-q']);
    const volumes = all.filter(isAppwriteVolume);
    if (!hasContainers && !volumes.length) return;
    if (problem) {
        throw new AbrError(
            problem,
            `Fix it until "docker compose config" works in ${appwriteDir()}. Nothing was changed.`,
        );
    }
    if (hasContainers) {
        throw new AbrError(
            'There’s an Appwrite on this server, but not in this folder.',
            'Run ABR in the folder that contains its appwrite folder. Nothing was changed.',
        );
    }
    throw new AbrError(
        'This server has volumes of an Appwrite, but nothing tells which folder they belong to.',
        `Run ABR in the folder that contains its appwrite folder. If nobody needs them, remove them: docker volume rm ${volumes.join(' ')}`,
    );
}
