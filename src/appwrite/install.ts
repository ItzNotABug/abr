import * as fs from 'node:fs';
import * as path from 'node:path';
import { engines, type InstalledDatabase } from '../databases';
import { AbrError, DockerError } from '../errors';
import {
    appwriteDir,
    composeFiles,
    readCompose,
    type ComposeConfig,
} from './compose';
import { isAppwriteVolume, skippedVolumes } from './volumes';

/** What's installed in the `appwrite` folder, & what of it goes into a backup. */
export interface Install {
    project: string;
    /** From the main service's image, e.g. `2.8.1`. */
    version: string;
    /** The services Compose starts, without those of other profiles. */
    services: string[];
    databases: InstalledDatabase[];
    /** Volumes to back up. */
    volumes: string[];
    /** Volumes left out on purpose, see {@link skippedVolumes}. */
    skipped: string[];
    /** Files to back up, relative to the `appwrite` folder. */
    files: string[];
    /** Volumes, folders & files the install uses that don't go into a backup, with who uses them. */
    notCovered: string[];
}

/** Whether there's an install in the current folder. */
export function isInstalled(): boolean {
    return requiredFiles.every((name) =>
        fs.existsSync(path.join(appwriteDir(), name)),
    );
}

/** No backup & no restore without these. */
export const requiredFiles = ['.env', 'docker-compose.yml'];

/** Reads the install, fails with the reason if ABR can't back it up. */
export async function readInstall(): Promise<Install> {
    if (!isInstalled()) {
        throw new AbrError(
            'There’s no Appwrite in this folder.',
            'Run abr from the folder that contains the appwrite folder.',
        );
    }

    let config: ComposeConfig;
    try {
        config = await readCompose();
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        throw new AbrError(
            `Compose can’t read this install: ${error.message}`,
            `Fix it until "docker compose config" works in ${appwriteDir()}.`,
            { cause: error },
        );
    }
    return describeInstall(config, appwriteDir());
}

/**
 * Picks what to back up from a Compose config.
 *
 * @param config from {@link readCompose}.
 * @param dir the install's folder.
 */
export function describeInstall(config: ComposeConfig, dir: string): Install {
    const databases = findDatabases(config);

    const volumes = Object.entries(config.volumes ?? {}).map(
        ([key, volume]) => ({ key, name: volume?.name ?? key }),
    );
    const skipped = volumes.filter(({ key }) => key in skippedVolumes);
    const others = volumes.filter((volume) => !skipped.includes(volume));
    const mounts = findMounts(config, dir);

    return {
        project: config.name,
        version: imageTag(config.services.appwrite?.image),
        databases,
        volumes: others
            .map(({ name }) => name)
            .filter((name) => isAppwriteVolume(name)),
        skipped: skipped.map(({ name }) => name),
        services: Object.keys(config.services),
        files: [
            ...new Set(
                ['.env', ...composeFiles(dir), ...mounts.files]
                    .map((file) => insideOf(dir, path.resolve(dir, file)))
                    .filter((file) => file !== null),
            ),
        ],
        notCovered: [
            ...others
                .filter(({ name }) => !isAppwriteVolume(name))
                .map(({ name }) => `the volume ${name}`),
            ...composeFiles(dir)
                .filter((file) => !insideOf(dir, path.resolve(dir, file)))
                .map((file) => `the Compose file ${file}`),
            ...mounts.notCovered,
        ],
    };
}

/** The services that keep a database in one of Appwrite's volumes, in the order of {@link engines}. */
function findDatabases(config: ComposeConfig): InstalledDatabase[] {
    // not set by installs that only knew one database.
    const adapter = Object.values(config.services)
        .map(({ environment }) => environment?._APP_DB_ADAPTER)
        .find(Boolean);

    const databases = engines.flatMap((engine) => {
        for (const [service, settings] of Object.entries(config.services)) {
            const mount = settings.volumes?.find(
                ({ type, source, target }) =>
                    type === 'volume' &&
                    target.startsWith(engine.dataDir) &&
                    source !== undefined &&
                    (config.volumes?.[source]?.name ?? source) ===
                        engine.volume,
            );
            if (!mount) continue;
            return {
                engine,
                service,
                container:
                    settings.container_name ?? `${config.name}-${service}-1`,
                mountPoint: mount.target,
                isMain: adapter ? engine.id === adapter : engine.holdsProjects,
            };
        }
        return [];
    });

    if (!databases.some(({ isMain }) => isMain)) {
        throw unknownDatabase(adapter);
    }
    return databases;
}

function unknownDatabase(adapter: string | null | undefined): AbrError {
    const known = engines.filter(({ holdsProjects }) => holdsProjects);
    const engine = known.find(({ id }) => id === adapter);
    if (adapter && !engine) {
        return new AbrError(
            `ABR doesn’t know the database "${adapter}" from _APP_DB_ADAPTER.`,
            `It works with ${known.map(({ name }) => name).join(', ')}.`,
        );
    }
    return new AbrError(
        `Appwrite’s ${engine?.name ?? 'database'} isn’t in the volume where ABR expects it${engine ? `, ${engine.volume}` : ''}.`,
        'ABR needs the default Compose project, appwrite, with the database in its own volume.',
    );
}

/** The files & folders services mount from the server. Files in the `appwrite` folder are backed up. */
function findMounts(config: ComposeConfig, dir: string) {
    const files: string[] = [];
    const notCovered: string[] = [];
    const add = (source: string, user: string) => {
        const kind = statKind(source);
        const inside = insideOf(dir, source);
        if (kind === 'file' && inside) files.push(inside);
        // the socket is Docker's own & `/tmp` holds nothing to keep.
        else if (kind !== 'other' && source !== '/tmp') {
            notCovered.push(`the ${kind} ${source}, used by ${user}`);
        }
    };

    for (const [name, service] of Object.entries(config.services)) {
        for (const { type, source } of service.volumes ?? []) {
            if (type === 'bind' && source) add(source, name);
        }
    }
    for (const { file } of [
        ...Object.values(config.configs ?? {}),
        ...Object.values(config.secrets ?? {}),
    ]) {
        if (file) add(file, 'Compose');
    }
    return { files, notCovered: [...new Set(notCovered)] };
}

/** `other` includes what isn't there or can't be read. */
function statKind(target: string): 'file' | 'folder' | 'other' {
    try {
        const stat = fs.statSync(target);
        return stat.isFile() ? 'file' : stat.isDirectory() ? 'folder' : 'other';
    } catch {
        return 'other';
    }
}

/** `target` relative to `dir`, `null` if it's elsewhere. Compose may have resolved a symlinked folder. */
export function insideOf(dir: string, target: string): string | null {
    const real = (name: string) => {
        try {
            return fs.realpathSync(name);
        } catch {
            return name;
        }
    };
    const relative = path.relative(
        real(dir),
        path.join(real(path.dirname(target)), path.basename(target)),
    );
    return relative.startsWith('..') || path.isAbsolute(relative)
        ? null
        : relative;
}

function imageTag(image = ''): string {
    const name = image.split('@')[0]?.split('/').pop() ?? '';
    return name.split(':')[1] ?? 'unknown version';
}
