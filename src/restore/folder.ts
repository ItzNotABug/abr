import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    appwriteDir,
    readCompose,
    type ComposeConfig,
} from '../appwrite/compose';
import {
    describeInstall,
    filesIn,
    insideOf,
    isUnfinished,
    unfinishedMark,
} from '../appwrite/install';
import { project } from '../appwrite/volumes';
import type { BackupFile } from '../archive/backups';
import {
    extractFolder,
    type BackupContents,
    type ReadOptions,
} from '../archive/reader';
import type { InstalledDatabase } from '../databases';
import { hasImage } from '../docker/docker';
import { remove, rename } from '../docker/files';
import { AbrError, describe, DockerError } from '../errors';

/** Where a backup's `appwrite` folder waits: next to the current one, so that paths with `../` mean the same. */
function stagedDir(): string {
    return path.join(process.cwd(), '.abr-restore');
}

/** What Compose calls the unpacked folder's project, going by the folder. Only if its files don't set a name. */
const newDirProject = 'abr-restore';

/** A backup's `appwrite` folder, unpacked and checked, but not in use yet. */
export interface NewFolder {
    /** The databases that get their data from a dump. */
    databases: InstalledDatabase[];
    /** Images to download first. */
    images: string[];
    /** What services mount and the backup doesn't have. It moves over from the current folder. */
    moved: string[];
    /** The folder that the Compose files named instead of this one, `null` if they fit. */
    formerDir: string | null;
}

/**
 * Unpacks the backup's `appwrite` folder next to the current one, and fails if Appwrite couldn't start with it.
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
    fs.mkdirSync(stagedDir());
    await extractFolder(
        file,
        contents,
        { from: appwriteDir(), to: stagedDir(), kept },
        options,
    );
    fs.writeFileSync(path.join(stagedDir(), unfinishedMark), '');
    return checkFolder(stagedDir(), contents);
}

/** Removes a folder from {@link unpackFolder} that didn't get used. */
export function removeNewFolder(): Promise<void> {
    return remove(stagedDir());
}

/** Fails if Appwrite couldn’t start with this folder. */
export async function checkFolder(
    dir: string,
    contents: BackupContents,
): Promise<NewFolder> {
    const formerDir = fixPaths(dir, contents.files);
    const config = await readNewCompose(dir);
    if (config.name !== project) {
        throw new AbrError(
            `This backup would start as the Compose project ${config.name}, but ABR only restores the default project, ${project}.`,
            'The name comes from COMPOSE_PROJECT_NAME, in this shell or in the backup’s .env, or from its Compose file. Nothing was changed.',
        );
    }

    const needed = new Set<string>();
    const images = new Set<string>();
    for (const [name, service] of Object.entries(config.services)) {
        const { image, build, volumes = [] } = service;
        for (const { type, source } of volumes) {
            if (type === 'bind' && source) needed.add(source);
        }
        if (!build) {
            if (image) images.add(image);
        } else if (
            // only a folder has to be there, it can be a web address too.
            build.context?.startsWith('/') &&
            !(await hasImage(image ?? `${project}-${name}`))
        ) {
            needed.add(build.context);
        }
    }

    const moved = new Set<string>();
    const missing: string[] = [];
    for (const source of needed) {
        // Compose resolved the paths, those with the folder's full name still mean the current one.
        const name = insideOf(dir, source) ?? insideOf(appwriteDir(), source);
        const target = name === null ? source : path.join(dir, name);
        // a backup never has a whole folder, so a mounted one has to come from the current install.
        if (fs.existsSync(target) && !(name && isFolder(target))) continue;
        if (name && fs.existsSync(path.join(appwriteDir(), name))) {
            moved.add(name);
        } else {
            missing.push(name ?? source);
        }
    }
    if (missing.length) throw incomplete(missing);

    return {
        databases: findDatabases(config, dir, contents),
        images: await findMissing([...images]),
        // a folder brings along what's inside of it.
        moved: [...moved].filter(
            (name) => ![...moved].some((other) => name.startsWith(`${other}/`)),
        ),
        formerDir,
    };
}

async function findMissing(images: string[]): Promise<string[]> {
    const isHere = await Promise.all(images.map(hasImage));
    return images.filter((_, i) => !isHere[i]);
}

/**
 * Appwrite's installer writes the full path of some files into the Compose file, e.g. `/root/appwrite/mongo-init.js`.
 * Lets those of the backup's files name this server's folder.
 *
 * @returns the folder that they named before, `null` if it's this one.
 */
function fixPaths(dir: string, files: string[]): string | null {
    const names = files.map((name) => RegExp.escape(name)).join('|');
    const pattern = new RegExp(
        `(?<=[\\s'"])(?:/[^\\s:'"]*)?/appwrite(?=/(?:${names})\\b)`,
        'g',
    );
    let former: string | null = null;
    for (const name of filesIn(dir).filter((name) => /\.ya?ml$/.test(name))) {
        const file = path.join(dir, name);
        const text = fs.readFileSync(file, 'utf8');
        const fixed = text.replace(pattern, (found) => {
            if (found !== appwriteDir()) former = found;
            return appwriteDir();
        });
        if (fixed !== text) fs.writeFileSync(file, fixed);
    }
    return former;
}

function isFolder(target: string): boolean {
    return fs.statSync(target).isDirectory();
}

/** Where to load each dump. Fails if the backup doesn't have Appwrite's own database. */
function findDatabases(
    config: ComposeConfig,
    dir: string,
    { dumps, volumes }: BackupContents,
): InstalledDatabase[] {
    const { databases } = describeInstall(config, dir);
    // ABR 0.0.2 only knew MariaDB. With another database, it saved an empty volume and said nothing.
    const main = databases.filter(({ isMain }) => isMain);
    if (!main.some(({ engine }) => volumes.has(engine.volume))) {
        throw new AbrError(
            `The backup’s Appwrite uses ${main.map(({ engine }) => engine.name).join(' or ')}, but the backup has no copy of it.`,
            'Pick another backup. Nothing was changed.',
        );
    }
    return dumps.map((engine) => {
        const found = databases.find((database) => database.engine === engine);
        if (found) return found;
        throw new AbrError(
            `The backup has a copy of ${engine.name}, but its Compose files have no such service.`,
            'Pick another backup. Nothing was changed.',
        );
    });
}

async function readNewCompose(dir: string): Promise<ComposeConfig> {
    try {
        const config = await readCompose(dir);
        if (config.name !== newDirProject) return config;
        return await readCompose(dir, { COMPOSE_PROJECT_NAME: project });
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        throw new AbrError(
            `Compose can’t read the backup’s files: ${error.message.replaceAll(dir, appwriteDir())}`,
            `If a file is missing, put it into ${appwriteDir()} and try again, ABR takes it from there. Nothing was changed.`,
            { cause: error },
        );
    }
}

function incomplete(missing: string[]): AbrError {
    return new AbrError(
        `Appwrite can’t start without ${missing.join(', ')}, and the backup doesn’t have that.`,
        `Put it into ${appwriteDir()}, or right there if it’s a full path, then try again. Nothing was changed.`,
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
    // so that nobody takes the leftovers of a failed restore for the old install.
    const name = isUnfinished() ? 'unfinished' : 'old';
    const oldDir = path.join(process.cwd(), `appwrite-${name}-${time}`);
    const hasOld = fs.existsSync(appwriteDir());
    const undo: [from: string, to: string][] = [];
    const move = async (from: string, to: string) => {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        await rename(from, to);
        undo.unshift([to, from]);
    };

    try {
        if (hasOld) await move(appwriteDir(), oldDir);
        for (const name of moved) {
            const target = path.join(stagedDir(), name);
            // the backup may have some of the folder's files, but not all.
            fs.rmSync(target, { recursive: true, force: true });
            await move(path.join(oldDir, name), target);
        }
        await move(stagedDir(), appwriteDir());
    } catch (error) {
        for (const [from, to] of undo) await rename(from, to);
        throw new AbrError(
            `The appwrite folder can’t be replaced: ${describe(error).message}`,
            'ABR has to rename it, which fails e.g. if it’s a mount point. Nothing was changed.',
            { cause: error },
        );
    }
    return hasOld ? path.basename(oldDir) : null;
}

/** Removes the mark of an unfinished restore, once all data is back. */
export function finishFolder(): void {
    fs.rmSync(path.join(appwriteDir(), unfinishedMark), { force: true });
}
