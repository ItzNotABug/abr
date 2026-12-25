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
    /** `true` if there's an Appwrite, but nothing proves that it was started from this folder. */
    isUnsure: boolean;
}

/**
 * Finds what runs here. Fails if this server has an Appwrite that may belong to another folder, as a restore would
 * delete that one.
 *
 * It belongs to this folder if Compose reads its project here, or if one of its containers was started from here.
 */
export async function readCurrent(): Promise<Current> {
    const { setup, problem, key } = await readSetup();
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

    const isProven = folders.some(isHere);
    const volumes = isProven ? [] : await listVolumes();
    if (!setup && !isProven) {
        requireNone(containers.length > 0, volumes, problem);
    }
    // a person agreed to an unfinished restore, & it brought another key.
    const isAgreed = isProven || isUnfinished();
    if (!isAgreed) await requireSameKey(containers, key);
    return {
        setup,
        problem,
        containers: containers.map(({ name }) => name),
        isUnsure: !isAgreed && containers.length + volumes.length > 0,
    };
}

const keyVariable = '_APP_OPENSSL_KEY_V1';

async function readSetup(): Promise<
    Pick<Current, 'setup' | 'problem'> & { key?: string | null }
> {
    if (!isInstalled()) return { setup: null, problem: null };
    try {
        const config = await readCompose();
        return {
            setup: describeSetup(config, appwriteDir()),
            problem: isUnfinished() ? unfinished : null,
            key: config.services.appwrite?.environment?.[keyVariable],
        };
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        return {
            setup: null,
            problem: `Compose can’t read this Appwrite: ${error.message}`,
        };
    }
}

interface Container {
    name: string;
    service: string;
    /** Where it was started from. */
    folder: string;
}

/** The project's containers. */
async function listContainers(): Promise<Container[]> {
    const lines = await dockerList([
        'ps',
        '-a',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--format',
        '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}\t{{.Label "com.docker.compose.service"}}',
    ]);
    return lines.map((line) => {
        const [name = '', folder = '', service = ''] = line.split('\t');
        return { name, folder, service };
    });
}

async function listVolumes(): Promise<string[]> {
    const all = await dockerList(['volume', 'ls', '-q']);
    return all.filter(isAppwriteVolume);
}

/** Each install has a key of its own, so another one means another Appwrite. */
async function requireSameKey(
    containers: Container[],
    key: string | null | undefined,
): Promise<void> {
    const main = containers.find(({ service }) => service === 'appwrite');
    if (!main || !key) return;
    const variables = await dockerList([
        'inspect',
        '--format',
        '{{range .Config.Env}}{{println .}}{{end}}',
        main.name,
    ]);
    const running = variables.find((line) =>
        line.startsWith(`${keyVariable}=`),
    );
    // Compose writes a dollar sign twice.
    const here = `${keyVariable}=${key.replaceAll('$$', '$')}`;
    if (!running || running === here) return;
    throw new AbrError(
        `The Appwrite on this server isn’t the one in ${appwriteDir()}, it has another ${keyVariable}.`,
        'Run ABR in the folder it was started from. Nothing was changed.',
    );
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
function requireNone(
    hasContainers: boolean,
    volumes: string[],
    problem: string | null,
): void {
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
