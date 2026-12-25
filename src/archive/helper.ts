import * as path from 'node:path';
import { docker, requireImage } from '../docker/docker';
import { Temporary } from '../docker/temporary';

/**
 * The image that writes & reads backups: GNU tar, zstd & GPG in one.
 * Appwrite's own MariaDB image, so installs with MariaDB have it already.
 */
export const helperImage = 'mariadb:10.11';

/** The passphrase comes from file descriptor 3, as data flows through stdin. `docker inspect` would show variables. */
export const gpg =
    'gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3';

/** tar reads & writes records of 10 KiB, & reports its progress every `checkpoint` of them. */
export const record = 10 * 1024;
export const checkpoint = 1000;

export function requireHelper(signal?: AbortSignal): Promise<void> {
    return requireImage(helperImage, signal);
}

/**
 * The user & group files in the `backups` & `appwrite` folders should belong to, for `chown` in a container.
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

/** Runs a command as root in the folder of `target`, for files that containers created as root. */
export async function asRoot(
    target: string,
    command: [string, ...string[]],
): Promise<void> {
    await new Temporary().run({
        image: helperImage,
        role: 'files',
        mounts: [`${path.dirname(target)}:/target`],
        flags: ['-w', '/target'],
        command,
    });
}
