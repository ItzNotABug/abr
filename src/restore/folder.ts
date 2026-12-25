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
    filesIn,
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
import type { InstalledDatabase } from '../databases';
import { hasImage } from '../docker/docker';
import { AbrError, DockerError } from '../errors';

/** Where a backup's `appwrite` folder waits: next to the current one, so that paths with `../` mean the same. */
function newDir(): string {
    return path.join(process.cwd(), '.abr-restore');
}

/** Compose names a project by its folder. Here that's the wrong one, unless the backup sets a name itself. */
const newDirProject = 'abr-restore';

/** A backup's `appwrite` folder, unpacked & checked, but not in use yet. */
export interface NewFolder {
    /** The databases that get their data from a dump. */
    databases: InstalledDatabase[];
    /** Images to download first. */
    images: string[];
    /** What services mount & the backup doesn't have. It moves over from the current folder. */
    moved: string[];
    /** The folder that the Compose files named instead of this one, `null` if they fit. */
    formerDir: string | null;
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
    fs.mkdirSync(newDir());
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
    const dir = newDir();
    try {
        fs.rmSync(dir, { recursive: true, force: true });
    } catch {
        await asRoot(path.dirname(dir), ['rm', '-rf', path.basename(dir)]);
    }
}

/** Fails if Appwrite couldn’t start with this folder. */
export async function checkFolder(
    dir: string,
    contents: BackupContents,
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

    const formerDir = findFormerDir(dir, needed);
    if (formerDir && renameFormerDir(dir, formerDir)) {
        return { ...(await checkFolder(dir, contents)), formerDir };
    }

    const moved = new Set<string>();
    for (const source of needed) {
        // Compose resolved the paths, those with the folder's full name still mean the current one.
        const name = insideOf(dir, source) ?? insideOf(appwriteDir(), source);
        const target = name === null ? source : path.join(dir, name);
        // of a folder in this one, a backup has at most some files. All of it is only in the current one.
        if (fs.existsSync(target) && !(name && isFolder(target))) continue;
        if (name && fs.existsSync(path.join(appwriteDir(), name))) {
            moved.add(name);
        } else {
            missing.add(source);
        }
    }
    if (missing.size || !config) throw incomplete(dir, [...missing]);

    return {
        databases: findDatabases(config, dir, contents),
        images: [...images],
        // a folder brings along what's inside of it.
        moved: [...moved].filter(
            (name) => ![...moved].some((other) => name.startsWith(`${other}/`)),
        ),
        formerDir: null,
    };
}

/**
 * The install's folder on the server that the backup is from, if the Compose files still name it. Appwrite's installer
 * writes the full path of some files.
 */
function findFormerDir(dir: string, needed: Set<string>): string | null {
    for (const source of needed) {
        const isHere =
            insideOf(dir, source) !== null ||
            insideOf(appwriteDir(), source) !== null;
        const former = path.dirname(source);
        if (
            !isHere &&
            path.basename(former) === path.basename(appwriteDir()) &&
            fs.existsSync(path.join(dir, path.basename(source)))
        ) {
            return former;
        }
    }
    return null;
}

/** Lets the Compose files name this server's folder. `false` if none of them had the former one in it. */
function renameFormerDir(dir: string, former: string): boolean {
    // not as a part of a longer path.
    const pattern = new RegExp(
        `(?<![\\w./-])${RegExp.escape(former)}(?=/)`,
        'g',
    );
    let isChanged = false;
    for (const name of filesIn(dir).filter((file) => /\.ya?ml$/.test(file))) {
        const file = path.join(dir, name);
        const text = fs.readFileSync(file, 'utf8');
        const renamed = text.replace(pattern, () => appwriteDir());
        if (renamed === text) continue;
        fs.writeFileSync(file, renamed);
        isChanged = true;
    }
    return isChanged;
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
    // ABR 0.0.2 only knew MariaDB. With another database, it saved an empty volume & said nothing.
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

/** Reads the new folder with the Compose files that are there, so that all that's missing is named at once. */
async function readNewCompose(
    dir: string,
    files: string[],
    missing: Set<string>,
): Promise<ComposeConfig | null> {
    const env: Record<string, string> = missing.size
        ? { COMPOSE_FILE: files.join(':'), COMPOSE_PATH_SEPARATOR: ':' }
        : {};
    try {
        const config = await readCompose(dir, env);
        if (config.name !== newDirProject) return config;
        return await readCompose(dir, {
            ...env,
            COMPOSE_PROJECT_NAME: project,
        });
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
        fs.mkdirSync(path.dirname(to), { recursive: true });
        await rename(from, to);
        undo.unshift([to, from]);
    };

    try {
        if (hasOld) await move(appwriteDir(), oldDir);
        await move(newDir(), appwriteDir());
        for (const name of moved) {
            const current = path.join(oldDir, name);
            const target = path.join(appwriteDir(), name);
            const added = path.join(asideDir(), 'new', name);
            const replaced = path.join(asideDir(), 'old', name);
            // the backup may have some files of a folder. They go into it, & those they replace stay behind.
            const files = fs.existsSync(target) ? filesBelow(target) : [];
            if (fs.existsSync(target)) await move(target, added);
            await move(current, target);
            for (const file of files) {
                const place = path.join(target, file);
                if (fs.existsSync(place)) {
                    await move(place, path.join(replaced, file));
                }
                await move(path.join(added, file), place);
            }
            if (fs.existsSync(replaced)) await move(replaced, current);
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

/** Where files wait while a folder is put together, empty afterwards. */
function asideDir(): string {
    return path.join(appwriteDir(), '.abr-aside');
}

function filesBelow(dir: string): string[] {
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .map((entry) =>
            path.relative(dir, path.join(entry.parentPath, entry.name)),
        );
}

/** Appwrite is complete again. */
export async function finishFolder(): Promise<void> {
    fs.rmSync(asideDir(), { recursive: true, force: true });
    fs.rmSync(path.join(appwriteDir(), unfinishedMark), { force: true });
    await removeNewFolder();
}
