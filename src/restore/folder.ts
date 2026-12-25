import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    appwriteDir,
    composeFiles,
    readCompose,
    type ComposeConfig,
} from '../appwrite/compose';
import { insideOf } from '../appwrite/install';
import { rename } from '../archive/writer';
import { AbrError } from '../errors';

const oldPrefix = 'appwrite-old-';

/**
 * Moves the `appwrite` folder aside & returns its new name.
 *
 * @param kept files that the backup lacks. Copied back at once, so that another try finds them if this one fails.
 */
export async function setFolderAside(kept: string[]): Promise<string> {
    const time = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    const target = path.join(process.cwd(), `${oldPrefix}${time}`);
    await rename(appwriteDir(), target);
    for (const file of kept) {
        fs.cpSync(path.join(target, file), path.join(appwriteDir(), file), {
            recursive: true,
        });
    }
    return path.basename(target);
}

/**
 * Makes sure every file is there that the restored install starts with. Those that are still missing are copied from
 * the folders that were set aside by earlier restores.
 *
 * @param nextStep what to do once the missing files were added by hand.
 * @returns the copied files & the services that will start. Fails with the names of the missing files, as Docker would
 * create folders in their place.
 */
export async function completeFolder(
    nextStep: string,
): Promise<{ copied: string[]; services: string[] }> {
    const dir = appwriteDir();
    const composePaths = composeFiles(dir).map((file) =>
        path.resolve(dir, file),
    );
    const copied = takeMissing(composePaths, nextStep);
    // only Compose knows what the services mount, & it needs all of its own files first.
    const config = await readCompose();
    copied.push(...takeMissing(mountedPaths(config), nextStep));
    return { copied, services: Object.keys(config.services) };
}

function mountedPaths(config: ComposeConfig): string[] {
    return Object.values(config.services)
        .flatMap(({ volumes = [] }) => volumes)
        .flatMap(({ type, source }) =>
            type === 'bind' && source ? [source] : [],
        );
}

function takeMissing(files: string[], nextStep: string): string[] {
    const missing = [...new Set(files)].filter((file) => !fs.existsSync(file));
    const copied: string[] = [];
    const notFound: string[] = [];
    for (const file of missing) {
        const name = insideOf(appwriteDir(), file);
        const source = name && findInOldFolders(name);
        if (source) {
            fs.cpSync(source, file, { recursive: true });
            copied.push(name);
        } else {
            notFound.push(file);
        }
    }
    if (notFound.length) {
        throw new AbrError(
            `Appwrite can’t start without ${notFound.join(' and ')}, and the backup doesn’t have ${notFound.length === 1 ? 'it' : 'them'}.`,
            `Add what’s missing, then run ${nextStep}.`,
        );
    }
    return copied;
}

/** The newest set aside folder's copy, an earlier restore may have failed halfway. */
function findInOldFolders(name: string): string | null {
    const folders = fs
        .readdirSync(process.cwd())
        .filter((folder) => folder.startsWith(oldPrefix))
        .sort()
        .reverse();
    return (
        folders
            .map((folder) => path.join(process.cwd(), folder, name))
            .find((file) => fs.existsSync(file)) ?? null
    );
}
