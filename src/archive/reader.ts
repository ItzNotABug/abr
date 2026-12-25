import * as path from 'node:path';
import { requiredFiles } from '../appwrite/install';
import { isAppwriteVolume } from '../appwrite/volumes';
import { completeMark, engines, type DatabaseEngine } from '../databases';
import type { Temporary } from '../docker/temporary';
import { AbrError, DockerError, WrongPassphrase } from '../errors';
import { checkpoint, gpg, helperImage, hostOwner, record } from './helper';
import { isEncrypted, type BackupFile } from './library';

/** tar counts positions in blocks of this size. */
const blockSize = 512;

/** What a backup holds, checked & safe to restore. */
export interface BackupContents {
    /** Each volume's bytes in the archive, in its order. */
    volumes: Map<string, number>;
    /** Files for the `appwrite` folder, relative to it. */
    files: string[];
    /** Where the last one ends in the unpacked archive, in bytes. */
    filesEnd: number;
    /** Databases that come as a dump, which has to be loaded. */
    dumps: DatabaseEngine[];
}

export interface ReadOptions {
    /** `null` if it's not encrypted. */
    passphrase: string | null;
    temporary: Temporary;
    signal: AbortSignal;
    /** Gets how far it is, in bytes: of the file for {@link readBackup}, of the unpacked archive for {@link extractVolumes}. */
    onProgress?: (bytes: number) => void;
}

/** Reads a whole backup, which also checks its encryption & compression, & returns what it holds. */
export async function readBackup(
    file: BackupFile,
    options: ReadOptions,
): Promise<BackupContents> {
    const listing = new Listing();
    try {
        await runTar(
            file,
            {
                // `-P`: names in older backups start with `/`, tar would warn about each.
                // `-R`: with the position of each, in blocks.
                args: '-tPR',
                onLine: (line) => listing.add(line),
                onRead: options.onProgress,
            },
            options,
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

/** Extracts a backup's volumes, as root to keep each file's owner. */
export async function extractVolumes(
    file: BackupFile,
    volumes: Iterable<string>,
    options: ReadOptions,
): Promise<void> {
    await runTar(
        file,
        {
            args: `-x -C /restore --numeric-owner --checkpoint=${checkpoint} --checkpoint-action='echo=%u'`,
            // the few files of the `appwrite` folder go away with the container.
            mounts: [...volumes].map(
                (volume) => `${volume}:/restore/backup/${volume}`,
            ),
            onUnpacked: options.onProgress,
        },
        options,
    );
}

/**
 * Extracts only the files of the `appwrite` folder, without reading the volumes after them.
 *
 * @param folders where to, & where the kept files come from, which the backup doesn't have.
 */
export async function extractFolder(
    file: BackupFile,
    { filesEnd }: BackupContents,
    { from, to, kept }: { from: string; to: string; kept: string[] },
    options: ReadOptions,
): Promise<void> {
    await runTar(
        file,
        {
            // names in older backups start with a slash.
            args: '-x -C /restore --numeric-owner --no-anchored backup/appwrite',
            mounts: [
                `${to}:/restore/backup/appwrite`,
                ...(kept.length ? [`${from}:/current:ro`] : []),
            ],
            until: filesEnd,
            kept,
            // root can keep each file's owner, others couldn't use their own files then.
            owner: process.getuid?.() ? await hostOwner() : '',
        },
        options,
    );
}

interface TarRun {
    args: string;
    mounts?: string[];
    /** The bytes of the unpacked archive to read, the archive's end isn't checked then. */
    until?: number;
    /** Files to copy from `/current` afterwards. */
    kept?: string[];
    /** Who gets the `appwrite` folder. */
    owner?: string;
    onLine?: (line: string) => void;
    /** Gets the bytes of the file read so far. */
    onRead?: (bytes: number) => void;
    /** Gets the bytes of the archive unpacked so far. */
    onUnpacked?: (bytes: number) => void;
}

/** Streams a backup through GPG & its decompression into tar. */
async function runTar(
    file: BackupFile,
    {
        args,
        mounts = [],
        until,
        kept = [],
        owner = '',
        onLine,
        onRead,
        onUnpacked,
    }: TarRun,
    { passphrase, temporary, signal }: ReadOptions,
): Promise<void> {
    const steps = [
        ...(isEncrypted(file.name) ? [`${gpg} --decrypt <&4`] : []),
        `${file.name.includes('.tar.zst') ? 'zstd' : 'gzip'} -dcq${isEncrypted(file.name) ? '' : ' <&4'}`,
        until
            ? `head -c ${until} | tar ${args}`
            : // reads on after tar's end, as the checksums come last.
              `{ tar ${args}; code=$?; cat > /dev/null; exit $code; }`,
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
                `${until ? '' : 'set -o pipefail\n'}exec 3<&0 4<"/archive/$1"
# how far the file is read, from its own descriptor.
while sleep 0.5; do read -r _ position < /proc/$$/fdinfo/4; echo "@$position" >&2; done &
${steps.join(' | ')} || exit 1
owner=$2; shift 2
[ $# = 0 ] || { cd /current && cp -a --parents -- "$@" /restore/backup/appwrite; } || exit 1
[ -z "$owner" ] || chown -R "$owner" /restore/backup/appwrite`,
                'bash',
                file.name,
                owner,
                ...kept,
            ],
        },
        {
            signal,
            input: passphrase ?? '',
            onLine,
            onNote(line) {
                const position = /^@(\d+)$/.exec(line)?.[1];
                if (position) onRead?.(Number(position));
                const blocks = /^tar: (\d+)$/.exec(line)?.[1];
                if (blocks) onUnpacked?.(Number(blocks) * record);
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
    /** Where each volume starts in the archive. */
    readonly #volumes = new Map<string, number>();
    readonly #files = new Set<string>();
    /** Whether each dump is complete. */
    readonly #dumps = new Map<DatabaseEngine, boolean>();
    /** Volumes that hold more than a dump, e.g. a cold backup with a forgotten dump next to the data. */
    readonly #filled = new Set<string>();
    readonly #unexpected = new Set<string>();
    #end = 0;
    #filesEnd = 0;
    #isInFolder = false;

    /** @param line from `tar -tR`: `block 17: backup/…`, & one without a name at the archive's end. */
    add(line: string): void {
        const [, block, name] = /^block (\d+): (.*)$/.exec(line) ?? [];
        if (name === undefined) {
            this.#unexpected.add(line);
            return;
        }
        this.#end = Number(block) * blockSize;
        if (this.#isInFolder) this.#filesEnd = this.#end;
        if (name !== '** Block of NULs **') this.#sort(name);
    }

    #sort(name: string): void {
        // tar drops empty parts too, as in `/backup` or `backup//x`.
        const parts = name.split('/').filter(Boolean);
        const [root, folder, child] = parts;
        this.#isInFolder = folder === 'appwrite';

        // tar skips names with `..` & then fails, when Appwrite is already gone.
        if (root !== 'backup' || parts.includes('..')) {
            this.#unexpected.add(name);
        } else if (folder === 'appwrite') {
            // folders end with a slash, or are listed before what's in them.
            if (child) this.#files.add(parts.slice(2).join('/'));
        } else if (folder && isAppwriteVolume(folder)) {
            if (!this.#volumes.has(folder)) {
                this.#volumes.set(folder, this.#end);
            }
            if (child) this.#addToVolume(folder, parts.slice(2).join('/'));
        } else if (folder) {
            this.#unexpected.add(`backup/${folder}`);
        }
    }

    #addToVolume(volume: string, name: string): void {
        const engine = engines.find(
            ({ volume: own, dump, oldDump }) =>
                own === volume &&
                [dump, oldDump].includes(name.split('/')[0] ?? ''),
        );
        if (!engine) {
            this.#filled.add(volume);
            return;
        }
        const isComplete =
            name === engine.oldDump ||
            name === `${engine.dump}/${completeMark}`;
        this.#dumps.set(engine, isComplete || !!this.#dumps.get(engine));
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

        const dumps = [...this.#dumps].filter(
            ([{ volume }]) => !this.#filled.has(volume),
        );
        for (const [{ name }, isComplete] of dumps) {
            if (!isComplete) throw refused(`its ${name} dump is incomplete`);
        }

        return {
            volumes: this.#sizes(),
            files: [...this.#files],
            filesEnd: this.#filesEnd,
            dumps: dumps.map(([engine]) => engine),
        };
    }

    /** ABR writes one volume after the other, so each ends where the next one starts. */
    #sizes(): Map<string, number> {
        const volumes = [...this.#volumes];
        return new Map(
            volumes.map(([volume, start], i) => [
                volume,
                (volumes[i + 1]?.[1] ?? this.#end) - start,
            ]),
        );
    }
}

function refused(reason: string): AbrError {
    return new AbrError(
        `ABR can’t restore this backup, ${reason}.`,
        'Pick another backup. Nothing was changed.',
    );
}
