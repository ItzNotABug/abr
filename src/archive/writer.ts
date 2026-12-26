import * as fs from 'node:fs';
import * as path from 'node:path';
import { appwriteDir } from '../appwrite/compose';
import type { Target } from '../databases';
import type { Temporary } from '../docker/temporary';
import { AbrError } from '../errors';
import {
    asRoot,
    checkpoint,
    gpg,
    helperImage,
    hostOwner,
    record,
} from './helper';
import { partialPath } from './library';

/** What to archive as a volume: its live files, or a copy of them. */
export interface Source extends Target {
    /** Its bytes, if they differ from the live volume's. */
    size?: number;
    /** Runs once tar has all names before this one, so while it still reads them. */
    prepare?: () => Promise<void>;
}

export interface ArchiveContents {
    /** By volume, in the order of the archive. */
    sources: Map<string, Source>;
    /** Files from the `appwrite` folder, relative to it. */
    files: string[];
    /** Patterns of what stays out, as `<volume>/<path>`. */
    leftOut: string[];
}

/** tar's words for a file that changed while it was read, which is normal in the volumes of a running Appwrite. */
const changedFile =
    /^tar: (.+): (?:file changed as we read it|File removed before we read it|File shrank by \d+ bytes.*)$/;

/**
 * Writes a backup in one pass, straight into the `backups` folder: tar, compressed on every core, then encrypted.
 *
 * It keeps its partial name until {@link finishArchive}.
 *
 * @param passphrase encrypts it, if any.
 * @param onProgress gets the uncompressed bytes read so far.
 * @returns the files that changed while they were read, as `<volume>/<path>`.
 */
export async function writeArchive(
    file: string,
    contents: ArchiveContents,
    passphrase: string | null,
    temporary: Temporary,
    signal: AbortSignal,
    onProgress: (bytes: number) => void,
): Promise<string[]> {
    const { mounts, tarArgs, names } = layOut(contents);
    let failure: unknown;
    /** What goes to stdin: the passphrase, then the names for tar. */
    async function* input() {
        // the files first, so they're found without reading the rest.
        yield `${passphrase ?? ''}\nbackup/appwrite\n`;
        try {
            for (const [name, prepare] of names) {
                await prepare?.();
                yield `${name}\n`;
            }
        } catch (error) {
            failure = error;
            throw error;
        }
        yield '\n';
    }
    const changed: string[] = [];
    const steps = [
        'names',
        `tar -c -C / --numeric-owner --checkpoint=${checkpoint} --checkpoint-action='echo=@%u' "\${@:3}" --verbatim-files-from -T -`,
        'zstd -q -T0',
        ...(passphrase
            ? [
                  `${gpg} --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --compress-algo none 3< <(printf '%s' "$pass")`,
              ]
            : []),
        'dd of="/archive/$1" bs=4M iflag=fullblock $direct status=none',
    ];

    const running = temporary.run(
        {
            image: helperImage,
            role: 'archive',
            mounts: [...mounts, `${path.dirname(file)}:/archive`],
            // leaves the processor to Appwrite whenever it needs it.
            flags: ['--cpu-shares', '128', '--env', 'LC_ALL=C'],
            command: [
                'bash',
                '-c',
                `set -eo pipefail
umask 077
# the passphrase is the first line, then come the names for tar. An empty one ends them, without it ABR is gone.
IFS= read -r pass
names() { while IFS= read -r name; do [ -n "$name" ] || return 0; echo "$name"; done; return 1; }
# whatever fails ends all of it, as tar may still wait for names. Its 1 is a file that changed while it was read.
run() { "$@" || [ "$1 $?" = 'tar 1' ] || kill -KILL 0; }
# past the server's memory: often faster on virtual servers, & other files stay in there. Not every disk can.
direct=; dd if=/dev/zero of="/archive/$1" bs=4K count=1 oflag=direct status=none 2>/dev/null && direct=oflag=direct
${steps.map((step) => `run ${step}`).join(' | ')}
[ -z "$2" ] || chown "$2" "/archive/$1"`,
                'bash',
                path.basename(partialPath(file)),
                await hostOwner(),
                ...tarArgs,
            ],
        },
        {
            signal,
            input: input(),
            onNote(line) {
                const blocks = /^tar: @(\d+)$/.exec(line)?.[1];
                if (blocks) onProgress(Number(blocks) * record);

                const name = changedFile.exec(line)?.[1];
                if (name) changed.push(name.replace(/^backup\//, ''));
                return Boolean(
                    blocks || name || line.endsWith('socket ignored'),
                );
            },
        },
    );
    // tar only knows that no more names came.
    await running.catch((error) => {
        throw failure ?? error;
    });
    return changed;
}

/** What to mount & what to tell tar, so that the archive has `backup/appwrite/<file>` & `backup/<volume>/…`. */
function layOut({ sources, files, leftOut }: ArchiveContents) {
    const mounts = files.map(
        (file) =>
            `${path.join(appwriteDir(), file)}:/backup/appwrite/${file}:ro`,
    );
    const renames: string[] = [];
    const names: [string, Source['prepare']][] = [];

    for (const [volume, { volume: source, folder, prepare }] of sources) {
        if (folder) {
            // `S`: links keep pointing where they do.
            const from = `snapshots/${volume}/${folder}`;
            mounts.push(`${source}:/snapshots/${volume}:ro`);
            renames.push(
                `--transform=flags=rSh;s,^${from}\\(/\\|$\\),backup/${volume}\\1,`,
            );
            names.push([from, prepare]);
        } else {
            mounts.push(`${source}:/backup/${volume}:ro`);
            names.push([`backup/${volume}`, prepare]);
        }
    }
    const excludes = leftOut.map((pattern) => `--exclude=backup/${pattern}`);
    return { mounts, tarArgs: [...excludes, ...renames], names };
}

/** Gives a complete archive its final name, once it's safely on the disk. */
export async function finishArchive(file: string): Promise<void> {
    const partial = partialPath(file);
    try {
        await sync(partial);
        await rename(partial, file);
    } catch (error) {
        throw new AbrError(
            `The backup is complete, but could not be renamed: ${error instanceof Error ? error.message : error}`,
            `Rename it by hand: sudo mv "${partial}" "${file}"`,
            { cause: error },
        );
    }
}

async function sync(file: string): Promise<void> {
    const handle = await fs.promises.open(file, 'r');
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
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

/** Removes an unfinished archive, if any. */
export async function removePartial(file: string): Promise<void> {
    const partial = partialPath(file);
    try {
        fs.rmSync(partial, { force: true });
    } catch {
        await asRoot(path.dirname(partial), [
            'rm',
            '-f',
            path.basename(partial),
        ]);
    }
}

/** {@link removePartial} for a forced exit. One that stays is reported by the next backup. */
export function removePartialNow(file: string): void {
    try {
        fs.rmSync(partialPath(file), { force: true });
    } catch {}
}
