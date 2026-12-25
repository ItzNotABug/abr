import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    appwriteDir,
    composeFiles,
    readCompose,
    type ComposeConfig,
} from '../appwrite/compose';
import {
    describeInstall,
    insideOf,
    isUnfinished,
    unfinishedMark,
} from '../appwrite/install';
import { project } from '../appwrite/volumes';
import { asRoot } from '../archive/helper';
import type { BackupFile } from '../archive/library';
import {
    extractFolder,
    type BackupContents,
    type ReadOptions,
} from '../archive/reader';
import { rename } from '../archive/writer';
import type { DatabaseEngine, InstalledDatabase } from '../databases';
import { hasImage } from '../docker/docker';
import { AbrError, DockerError } from '../errors';

/** Where a backup's `appwrite` folder waits. Compose names the project by the folder, so it has the same name in here. */
function stagingDir(): string {
    return path.join(process.cwd(), '.abr-restore');
}

function newDir(): string {
    return path.join(stagingDir(), 'appwrite');
}

/** A backup's `appwrite` folder, unpacked & checked, but not in use yet. */
export interface NewFolder {
    /** The databases that get their data from a dump. */
    databases: InstalledDatabase[];
    /** The services that Compose will start. */
    services: string[];
    /** Images to download first. */
    images: string[];
    /** What services mount & the backup doesn't have. It moves over from the current folder. */
    moved: string[];
}

/**
 * Unpacks the backup's `appwrite` folder next to the current one, & fails if Appwrite couldn't start with it.
 * Nothing that's in use changes.
 *
 * @param kept files of the current folder that the backup doesn't have, they're copied.
 */
export async function unpackFolder(
    file: BackupFile,
    contents: BackupContents,
    kept: string[],
    options: ReadOptions,
): Promise<NewFolder> {
    await removeNewFolder();
    fs.mkdirSync(newDir(), { recursive: true });
    // it has secrets.
    fs.chmodSync(stagingDir(), 0o700);
    await extractFolder(
        file,
        contents,
        { from: appwriteDir(), to: newDir(), kept },
        options,
    );
    fs.writeFileSync(path.join(newDir(), unfinishedMark), '');
    return checkFolder(newDir(), contents);
}

/** Removes a folder from {@link unpackFolder} that didn't get used. */
export async function removeNewFolder(): Promise<void> {
    const dir = stagingDir();
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        await asRoot(path.dirname(dir), ['rm', '-rf', path.basename(dir)]);
    }
}

/** Fails if Appwrite couldn’t start with this folder. */
export async function checkFolder(
    dir: string,
    { dumps }: BackupContents,
): Promise<NewFolder> {
    const named = composeFiles(dir).map((file) => path.resolve(dir, file));
    const missing = new Set(named.filter((file) => !fs.existsSync(file)));
    const config = await readNewCompose(
        dir,
        named.filter((file) => !missing.has(file)),
        missing,
    );
    if (config && config.name !== project) {
        throw new AbrError(
            `This backup would start as the Compose project ${config.name}, but ABR only restores the default project, ${project}.`,
            'The name comes from COMPOSE_PROJECT_NAME, in this shell or in the backup’s .env, or from its Compose file. Nothing was changed.',
        );
    }

    const services = Object.entries(config?.services ?? {});
    const images = new Set<string>();
    const needed = new Set<string>();
    for (const [name, { image, build, volumes = [] }] of services) {
        for (const { type, source } of volumes) {
            if (type === 'bind' && source) needed.add(source);
        }
        if (await hasImage(image ?? `${project}-${name}`)) continue;
        if (image && !build) images.add(image);
        // a folder, it can be a web address too.
        else if (build?.context?.startsWith('/')) needed.add(build.context);
    }

    const moved: string[] = [];
    for (const source of needed) {
        // Compose resolved the paths, those with the folder's full name still mean the current one.
        const name = insideOf(dir, source) ?? insideOf(appwriteDir(), source);
        if (fs.existsSync(name === null ? source : path.join(dir, name))) {
            continue;
        }
        if (name && fs.existsSync(path.join(appwriteDir(), name))) {
            moved.push(name);
        } else {
            missing.add(source);
        }
    }
    if (missing.size || !config) throw incomplete(dir, [...missing]);

    return {
        databases: findDatabases(config, dir, dumps),
        services: services.map(([name]) => name),
        images: [...images],
        moved,
    };
}

/** Where to load each dump. */
function findDatabases(
    config: ComposeConfig,
    dir: string,
    dumps: DatabaseEngine[],
): InstalledDatabase[] {
    if (!dumps.length) return [];
    const { databases } = describeInstall(config, dir);
    return dumps.map((engine) => {
        const found = databases.find((database) => database.engine === engine);
        if (found) return found;
        throw new AbrError(
            `The backup has a copy of ${engine.name}, but its Compose files have no such service.`,
            'Pick another backup. Nothing was changed.',
        );
    });
}

/** Reads the new folder with the Compose files that are there, so that all that's missing is named at once. */
async function readNewCompose(
    dir: string,
    files: string[],
    missing: Set<string>,
): Promise<ComposeConfig | null> {
    try {
        return await readCompose(
            dir,
            missing.size
                ? { COMPOSE_FILE: files.join(':'), COMPOSE_PATH_SEPARATOR: ':' }
                : {},
        );
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        if (missing.size) return null;
        throw new AbrError(
            `Compose can’t read the backup’s files: ${error.message.replaceAll(dir, appwriteDir())}`,
            `If a file is missing, put it into ${appwriteDir()} and try again, ABR takes it from there. Nothing was changed.`,
            { cause: error },
        );
    }
}

function incomplete(dir: string, missing: string[]): AbrError {
    const names = missing.map((file) => insideOf(dir, file) ?? file);
    const them = names.length === 1 ? 'it' : 'them';
    return new AbrError(
        `Appwrite can’t start without ${names.join(', ')}, and the backup doesn’t have ${them}.`,
        `Put ${them} into ${appwriteDir()} and try again, ABR takes ${them} from there. ${
            names.some((name) => path.isAbsolute(name))
                ? 'Those with a full path belong right there. '
                : ''
        }Nothing was changed.`,
    );
}

/**
 * Puts the new folder in place of the current one, which is kept under another name. If a part of it fails, everything
 * is as before.
 *
 * @returns the current one's new name, `null` if there was none.
 */
export async function swapFolders(moved: string[]): Promise<string | null> {
    const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    // what a restore that failed left here isn't what a person looks for later.
    const name = isUnfinished() ? 'unfinished' : 'old';
    const oldDir = path.join(process.cwd(), `appwrite-${name}-${time}`);
    const hasOld = fs.existsSync(appwriteDir());
    const undo: [from: string, to: string][] = [];
    const move = async (from: string, to: string) => {
        await rename(from, to);
        undo.unshift([to, from]);
    };

    try {
        if (hasOld) await move(appwriteDir(), oldDir);
        await move(newDir(), appwriteDir());
        for (const name of moved) {
            const target = path.join(appwriteDir(), name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            await move(path.join(oldDir, name), target);
        }
    } catch (error) {
        for (const [from, to] of undo) await rename(from, to);
        throw new AbrError(
            `The appwrite folder can’t be replaced: ${error instanceof Error ? error.message : error}`,
            'ABR has to rename it, which fails e.g. if it’s a mount point. Nothing was changed.',
            { cause: error },
        );
    }
    return hasOld ? path.basename(oldDir) : null;
}

/** Appwrite is complete again. */
export async function finishFolder(): Promise<void> {
    fs.rmSync(path.join(appwriteDir(), unfinishedMark), { force: true });
    await removeNewFolder();
}
