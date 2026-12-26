import { requireImage } from './docker';

/**
 * The image that writes and reads backups: GNU tar, zstd and GPG in one.
 * Appwrite's own MariaDB image, so installs with MariaDB have it already.
 */
export const helperImage = 'mariadb:10.11';

export function requireHelper(signal?: AbortSignal): Promise<void> {
    return requireImage(helperImage, signal);
}
