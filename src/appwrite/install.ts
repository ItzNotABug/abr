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

/** What the `appwrite` folder sets up, & what of it goes into a backup. */
export interface Setup {
    project: string;
    /** From the main service's image, e.g. `2.8.1`. */
    version: string;
    /** The services Compose starts, without those of other profiles. */
    services: string[];
    /** Volumes to back up. */
    volumes: string[];
    /** Volumes left out on purpose, see {@link skippedVolumes}. */
    skipped: string[];
    /** Files to back up, relative to the `appwrite` folder. */
    files: string[];
    /** Volumes, folders & files the install uses that don't go into a backup, with who uses them. */
    notCovered: string[];
}

/** An install that ABR can back up, as it knows its databases. */
export interface Install extends Setup {
    databases: InstalledDatabase[];
}

/** Whether there's an install in the current folder. */
export function isInstalled(): boolean {
    return requiredFiles.every((name) =>
        fs.existsSync(path.join(appwriteDir(), name)),
    );
}

/** In the folder from the start of a restore until all data is back. */
export const unfinishedMark = '.abr-unfinished';

/** Whether the last restore ended halfway. Appwrite may start then, but with an empty or incomplete database. */
export function isUnfinished(): boolean {
    return fs.existsSync(path.join(appwriteDir(), unfinishedMark));
}

export const unfinished =
    'The last restore here didn’t finish, so this Appwrite is incomplete.';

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
    if (isUnfinished()) {
        throw new AbrError(unfinished, 'Run "abr restore" again.');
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
 * Picks what to back up from a Compose config. Fails if ABR can't back up its databases.
 *
 * @param config from {@link readCompose}.
 * @param dir the install's folder.
 */
export function describeInstall(config: ComposeConfig, dir: string): Install {
    return { ...describeSetup(config, dir), databases: findDatabases(config) };
}

/** {@link describeInstall} without the databases, so also for installs that ABR can't back up. */
export function describeSetup(config: ComposeConfig, dir: string): Setup {
    const volumes = Object.entries(config.volumes ?? {}).map(
        ([key, volume]) => ({ key, name: volume?.name ?? key }),
    );
    const skipped = volumes.filter(({ key }) => key in skippedVolumes);
    const others = volumes.filter((volume) => !skipped.includes(volume));
    const { files, notCovered } = findFiles(config, dir);

    return {
        project: config.name,
        version: imageTag(config.services.appwrite?.image),
        volumes: others
            .map(({ name }) => name)
            .filter((name) => isAppwriteVolume(name)),
        skipped: skipped.map(({ name }) => name),
        services: Object.keys(config.services),
        files,
        notCovered: [
            ...others
                .filter(({ name }) => !isAppwriteVolume(name))
                .map(({ name }) => `the volume ${name}`),
            ...notCovered,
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

/**
 * The files an install needs, & what else it uses. Compose doesn't tell all it reads, e.g. for `env_file` & `include`,
 * so every file directly in the folder is one of them.
 */
function findFiles(config: ComposeConfig, dir: string) {
    const files = new Set(filesIn(dir));
    const notCovered = new Map<string, Set<string>>();
    const add = (source: string, user?: string) => {
        const kind = statKind(source);
        const inside = insideOf(dir, source);
        if (kind === 'file' && inside) files.add(inside);
        // the socket is Docker's own & `/tmp` holds nothing to keep.
        else if (kind !== 'other' && source !== '/tmp') {
            const users = notCovered.get(source) ?? new Set();
            notCovered.set(source, user ? users.add(user) : users);
        }
    };

    for (const file of composeFiles(dir)) {
        add(path.resolve(dir, file), 'Compose');
    }
    for (const { file } of [
        ...Object.values(config.configs ?? {}),
        ...Object.values(config.secrets ?? {}),
    ]) {
        if (file) add(file, 'Compose');
    }
    for (const [name, { volumes, build }] of Object.entries(config.services)) {
        for (const { type, source } of volumes ?? []) {
            if (type === 'bind' && source) add(source, name);
        }
        if (build?.context) add(build.context, name);
    }
    // folders & large files that nothing mounts are at least named.
    for (const name of fs.readdirSync(dir).sort()) {
        const target = path.join(dir, name);
        if (!files.has(name) && !notCovered.has(target)) {
            if (statKind(target) === 'file') notCovered.set(target, new Set());
            else add(target);
        }
    }

    return {
        files: [...files],
        notCovered: [...notCovered].map(
            ([source, users]) =>
                `the ${statKind(source)} ${source}${users.size ? `, used by ${[...users].join(' and ')}` : ''}`,
        ),
    };
}

/** Larger files are something else, e.g. a dump that someone put there. */
const largestFile = 10 * 1024 * 1024;

/** The files directly in an install's folder, without large ones. */
export function filesIn(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir)
        .sort()
        .filter((name) => {
            if (name === unfinishedMark) return false;
            const stat = fs.statSync(path.join(dir, name), {
                throwIfNoEntry: false,
            });
            return stat?.isFile() && stat.size <= largestFile;
        });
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
    const relative = path.relative(
        realPath(dir),
        path.join(realPath(path.dirname(target)), path.basename(target)),
    );
    return relative.startsWith('..') || path.isAbsolute(relative)
        ? null
        : relative;
}

/** Without symlinks, or as it is if there's nothing. */
export function realPath(name: string): string {
    try {
        return fs.realpathSync(name);
    } catch {
        return name;
    }
}

function imageTag(image = ''): string {
    const name = image.split('@')[0]?.split('/').pop() ?? '';
    return name.split(':')[1] ?? 'unknown version';
}
