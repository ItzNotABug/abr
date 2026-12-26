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

/** What this server has of the Appwrite that a restore from this folder replaces. */
export interface Server {
    /** `null` if there's none, or Compose can't read it. */
    setup: Setup | null;
    /** What's wrong with it, if anything. */
    problem: string | null;
    containers: string[];
    /** Volumes that are named like Appwrite's own. */
    volumes: Volume[];
}

interface Volume {
    name: string;
    /** Whether Compose created it for this project. */
    isOwn: boolean;
    /** Containers outside of the project that use it. */
    usedBy: string[];
}

/**
 * Finds what runs here. Fails if this server has an Appwrite that may belong to another folder, as a restore would
 * delete that one.
 *
 * It's this folder's if one of its containers was started from here, or if it runs with the same key.
 */
export async function readServer(): Promise<Server> {
    const { setup, problem, key } = await readSetup();
    if (setup && setup.project !== project) {
        throw new AbrError(
            `The Appwrite in ${appwriteDir()} is the Compose project ${setup.project}, but ABR only restores the default project, ${project}.`,
            'The name comes from COMPOSE_PROJECT_NAME or from the Compose file. Nothing was changed.',
        );
    }

    const all = await listContainers();
    const containers = all.filter((container) => container.project === project);
    const volumes = await listVolumes(all);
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

    if (!folders.some(isHere)) {
        if (!setup) requireNone(containers, volumes, problem);
        // a restore that didn't finish brought another key.
        else if (!isUnfinished()) await requireSameKey(containers, key);
    }
    return {
        setup,
        problem,
        containers: containers.map(({ name }) => name),
        volumes,
    };
}

const keyVariable = '_APP_OPENSSL_KEY_V1';

async function readSetup(): Promise<
    Pick<Server, 'setup' | 'problem'> & { key?: string | null }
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
    project: string;
    service: string;
    /** Where it was started from. */
    folder: string;
    volumes: string[];
}

/** Every container on this server, also those of other projects. */
async function listContainers(): Promise<Container[]> {
    const label = (name: string) => `{{.Label "com.docker.compose.${name}"}}`;
    const lines = await dockerList([
        'ps',
        '-a',
        '--no-trunc',
        '--format',
        `{{.Names}}\t${label('project')}\t${label('service')}\t${label('project.working_dir')}\t{{.Mounts}}`,
    ]);
    return lines.map((line) => {
        const [
            name = '',
            project = '',
            service = '',
            folder = '',
            mounts = '',
        ] = line.split('\t');
        return { name, project, service, folder, volumes: mounts.split(',') };
    });
}

async function listVolumes(containers: Container[]): Promise<Volume[]> {
    const lines = await dockerList([
        'volume',
        'ls',
        '--format',
        '{{.Name}}\t{{.Label "com.docker.compose.project"}}',
    ]);
    const others = containers.filter(
        (container) => container.project !== project,
    );
    return lines
        .map((line) => line.split('\t') as [string, string])
        .filter(([name]) => isAppwriteVolume(name))
        .map(([name, creator]) => ({
            name,
            isOwn: creator === project,
            usedBy: others
                .filter(({ volumes }) => volumes.includes(name))
                .map((container) => container.name),
        }));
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
 * Whether a container's folder is on this server. Appwrite's own installer runs in a container and leaves its path from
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
    containers: Container[],
    volumes: Volume[],
    problem: string | null,
): void {
    if (!containers.length && !volumes.length) return;
    if (problem) {
        throw new AbrError(
            problem,
            `Fix it until "docker compose config" works in ${appwriteDir()}. Nothing was changed.`,
        );
    }
    if (containers.length) {
        throw new AbrError(
            'There’s an Appwrite on this server, but not in this folder.',
            'Run ABR in the folder that contains its appwrite folder. Nothing was changed.',
        );
    }
    const names = volumes.map(({ name }) => name).join(' ');
    throw new AbrError(
        'This server has volumes of an Appwrite, but nothing tells which folder they belong to.',
        `Run ABR in the folder that contains its appwrite folder. If nobody needs them, remove them: docker volume rm ${names}`,
    );
}
