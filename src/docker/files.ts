import * as fs from 'node:fs';
import * as path from 'node:path';
import { docker } from './docker';
import { helperImage } from './helper';
import { Temporary } from './temporary';

/**
 * The user and group files in the `backups` and `appwrite` folders should belong to, for `chown` in a container.
 * Empty where container users aren't the server's, as in rootless Docker.
 */
export async function hostOwner(): Promise<string> {
    const security = await docker([
        'info',
        '--format',
        '{{json .SecurityOptions}}',
    ]);
    if (/rootless|userns/.test(security) || !process.getuid) return '';
    return `${process.getuid()}:${process.getgid?.() ?? 0}`;
}

/** Renames a file or folder, as root if it isn't ours. */
export async function rename(from: string, to: string): Promise<void> {
    try {
        fs.renameSync(from, to);
    } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== 'EACCES' && code !== 'EPERM') throw error;
        let folder = path.dirname(from);
        while (path.relative(folder, to).startsWith('..')) {
            folder = path.dirname(folder);
        }
        const [source, target] = [from, to].map((name) =>
            path.relative(folder, name),
        ) as [string, string];
        await asRoot(folder, ['mv', '-T', source, target]);
    }
}

/** Removes a file or folder, if there is one, as root if it isn't ours. */
export async function remove(target: string): Promise<void> {
    try {
        fs.rmSync(target, { recursive: true, force: true });
    } catch {
        await asRoot(path.dirname(target), [
            'rm',
            '-rf',
            path.basename(target),
        ]);
    }
}

/** Runs a command as root in a folder, for files that containers created as root. */
export async function asRoot(
    folder: string,
    command: [string, ...string[]],
): Promise<void> {
    await new Temporary().run({
        image: helperImage,
        role: 'files',
        mounts: [`${folder}:/target`],
        flags: ['-w', '/target'],
        command,
    });
}
