import * as path from 'node:path';
import { appwriteDir } from '../appwrite/compose';
import { requiredFiles } from '../appwrite/install';
import { isAppwriteVolume } from '../appwrite/volumes';
import { engines, type DatabaseEngine } from '../databases';
import type { Temporary } from '../docker/temporary';
import { AbrError, DockerError, WrongPassphrase } from '../errors';
import { checkpoint, gpg, helperImage, hostOwner, record } from './helper';
import { isEncrypted, type BackupFile } from './library';

/** What a backup holds, checked & safe to restore. */
export interface BackupContents {
    volumes: string[];
    /** Files for the `appwrite` folder, relative to it. */
    files: string[];
    /** Databases that come as a dump, which has to be loaded. */
    dumps: DatabaseEngine[];
    /** The disk it takes once it's restored, in bytes. */
    size: number;
}

interface ReadOptions {
    /** `null` if it's not encrypted. */
    passphrase: string | null;
    temporary: Temporary;
    signal: AbortSignal;
    /** Gets the bytes of the file read so far. */
    onProgress: (bytes: number) => void;
}

/** Reads a whole backup, which also checks its encryption & compression, & returns what it holds. */
export async function readBackup(
    file: BackupFile,
    options: ReadOptions,
): Promise<BackupContents> {
    const listing = new Listing();
    try {
        // `-P`: names in older backups start with `/`, tar would warn about each.
        await runTar(
            file,
            `-tP --checkpoint=${checkpoint} --checkpoint-action='echo=%u'`,
            [],
            options,
            listing,
        );
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        if (/bad session key/i.test(error.output)) {
            throw new WrongPassphrase(
                'This passphrase doesn’t open the backup.',
            );
        }
        throw new AbrError(
            `The backup is damaged or incomplete: ${error.message}`,
            'Pick another backup. Nothing was changed.',
            { cause: error },
        );
    }
    return listing.contents();
}

/** Extracts a backup into its volumes & the `appwrite` folder, as root to keep each file's owner. */
export async function extractBackup(
    file: BackupFile,
    volumes: string[],
    options: ReadOptions,
): Promise<void> {
    await runTar(
        file,
        '-x -C /restore --numeric-owner',
        [
            ...volumes.map((volume) => `${volume}:/restore/backup/${volume}`),
            // docker creates the folder, as root.
            `${appwriteDir()}:/restore/backup/appwrite`,
        ],
        options,
    );
}

/** Streams a backup through GPG & its decompression into tar. */
async function runTar(
    file: BackupFile,
    tarArgs: string,
    mounts: string[],
    { passphrase, temporary, signal, onProgress }: ReadOptions,
    listing?: Listing,
): Promise<void> {
    const steps = [
        ...(isEncrypted(file.name) ? [`${gpg} --decrypt <&4`] : []),
        `${file.name.includes('.tar.zst') ? 'zstd' : 'gzip'} -dcq${isEncrypted(file.name) ? '' : ' <&4'}`,
        // reads on after tar's end, as the checksums come last.
        `{ tar ${tarArgs}; code=$?; cat > /dev/null; exit $code; }`,
    ];
    await temporary.run(
        {
            image: helperImage,
            role: 'archive',
            mounts: [`${path.dirname(file.path)}:/archive:ro`, ...mounts],
            flags: ['--env', 'LC_ALL=C'],
            command: [
                'bash',
                '-c',
                `set -o pipefail
exec 3<&0 4<"/archive/$1"
# how far the file is read, from its own descriptor.
while sleep 0.5; do read -r _ position < /proc/$$/fdinfo/4; echo "@$position" >&2; done &
${steps.join(' | ')} || exit 1
[ -z "$2" ] || chown -R "$2" /restore/backup/appwrite`,
                'bash',
                file.name,
                mounts.length ? await hostOwner() : '',
            ],
        },
        {
            signal,
            input: passphrase ?? '',
            onLine: (name) => listing?.add(name),
            onNote(line) {
                const position = /^@(\d+)$/.exec(line)?.[1];
                if (position) onProgress(Number(position));
                const blocks = /^tar: (\d+)$/.exec(line)?.[1];
                if (blocks) listing?.setSize(Number(blocks) * record);
                return Boolean(position || blocks);
            },
        },
    );
}

/**
 * Sorts the names in a backup as they stream by, there can be millions.
 *
 * Only Appwrite's own volumes & files for the `appwrite` folder pass, as `backup/<volume>/…` & `backup/appwrite/…`.
 */
export class Listing {
    readonly #volumes = new Set<string>();
    readonly #files = new Set<string>();
    readonly #dumps = new Set<DatabaseEngine>();
    /** Volumes that hold more than a dump, e.g. a cold backup with a forgotten dump next to the data. */
    readonly #filled = new Set<string>();
    readonly #unexpected = new Set<string>();
    #size = 0;

    setSize(bytes: number): void {
        this.#size = bytes;
    }

    add(name: string): void {
        // tar drops empty parts too, as in `/backup` or `backup//x`.
        const parts = name.split('/').filter(Boolean);
        const [root, folder, child] = parts;

        // tar skips names with `..` & then fails, when Appwrite is already gone.
        if (root !== 'backup' || parts.includes('..')) {
            this.#unexpected.add(name);
        } else if (folder === 'appwrite') {
            // folders end with a slash, or are listed before what's in them.
            if (child) this.#files.add(parts.slice(2).join('/'));
        } else if (folder && isAppwriteVolume(folder)) {
            this.#volumes.add(folder);
            if (child) this.#addToVolume(folder, parts.slice(2).join('/'));
        } else if (folder) {
            this.#unexpected.add(`backup/${folder}`);
        }
    }

    #addToVolume(volume: string, name: string): void {
        const dump = engines.find(
            (engine) => engine.volume === volume && engine.dumpFile === name,
        );
        if (dump) this.#dumps.add(dump);
        else this.#filled.add(volume);
    }

    contents(): BackupContents {
        if (this.#unexpected.size) {
            throw refused(
                `it has entries that aren’t Appwrite’s: ${[...this.#unexpected].slice(0, 5).join(', ')}`,
            );
        }
        const missing = requiredFiles.filter((name) => !this.#files.has(name));
        if (missing.length) {
            throw refused(`it has no ${missing.join(' and no ')}`);
        }
        const hasDatabase = engines.some(
            ({ holdsProjects, volume }) =>
                holdsProjects && this.#volumes.has(volume),
        );
        if (!hasDatabase) throw refused('it has no database');

        return {
            volumes: [...this.#volumes],
            files: [...this.#files],
            dumps: [...this.#dumps].filter(
                ({ volume }) => !this.#filled.has(volume),
            ),
            size: this.#size,
        };
    }
}

function refused(reason: string): AbrError {
    return new AbrError(
        `ABR can’t restore this backup, ${reason}.`,
        'Pick another backup. Nothing was changed.',
    );
}
