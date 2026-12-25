import { compose } from '../appwrite/compose';
import { docker, dockerList } from '../docker/docker';
import type { Temporary } from '../docker/temporary';
import { AbrError, Interrupted } from '../errors';

/** A database of an install: which engine it is & where it runs. */
export interface InstalledDatabase {
    engine: DatabaseEngine;
    /** Its Compose service. */
    service: string;
    container: string;
    /** Where the container mounts the engine's volume. */
    mountPoint: string;
    /** Whether Appwrite's own data is in it. */
    isMain: boolean;
}

/** A database's container, from {@link DatabaseEngine.inspect}. */
export interface LiveDatabase {
    container: string;
    /** Docker's word for its state, e.g. `running`. */
    status: string;
    /** The container's own image, so tools & server always match. */
    image: string;
    mountPoint: string;
    env: Record<string, string>;
}

/** A consistent copy of a database, as its files or a dump. It goes into the backup in place of the live volume. */
export interface Snapshot {
    volume: string;
    /** The folder in `volume` that holds the files, empty for all of it. */
    folder: string;
    /** Its bytes, if they differ from the live volume's. */
    size?: number;
}

export interface CopyOptions {
    /** Removes what the copy needed. */
    temporary: Temporary;
    signal: AbortSignal;
    /** Gets how much of the database is copied or loaded, from 0 to 1. */
    onProgress: (share: number) => void;
}

/**
 * What ABR has to know about a database. One subclass per database, listed in `index.ts`.
 *
 * A snapshot restores like a plain copy of the volume, unless the engine has a {@link dump}.
 */
export abstract class DatabaseEngine {
    /** Its value of `_APP_DB_ADAPTER`. */
    abstract readonly id: string;
    abstract readonly name: string;
    /** The volume with its data, in every install that ABR supports. */
    abstract readonly volume: string;
    /** Its data folder in the container. The volume is mounted there or further down. */
    abstract readonly dataDir: string;

    /** Whether it can be the database with Appwrite's own data, so that a backup is worthless without one. */
    readonly holdsProjects: boolean = true;
    /** The folder that snapshots hold instead of data files, loaded again by {@link loadDump}. */
    readonly dump: string | null = null;
    /** The most a dump usually takes of its database's size on the disk, to tell whether a backup fits. */
    readonly dumpShare: number = 0.25;
    /** The bytes that loading the dump takes on the disk for a while, besides the data. */
    readonly loadSpace: number = 0;
    /** The file that ABR before 0.2 wrote instead, which still has to load. */
    readonly oldDump: string | null = null;

    /** Reads the database's container, `null` if there's none, e.g. after `docker compose down`. */
    async inspect(database: InstalledDatabase): Promise<LiveDatabase | null> {
        const { container, mountPoint } = database;
        const found = await dockerList([
            'container',
            'ls',
            '-aq',
            '--filter',
            `name=^/?${container}$`,
        ]);
        if (found.length === 0) return null;

        const [info] = JSON.parse(
            await docker(['container', 'inspect', container]),
        ) as [ContainerInfo];
        return {
            container,
            status: info.State.Status,
            image: info.Image,
            mountPoint,
            env: Object.fromEntries(
                info.Config.Env.map((line) => {
                    const at = line.indexOf('=');
                    return [line.slice(0, at), line.slice(at + 1)];
                }),
            ),
        };
    }

    /** Whether the database really keeps its data in its volume. If not, no backup can have it. */
    keepsDataInVolume(_live: LiveDatabase): boolean {
        return true;
    }

    /** What a backup can go without, as patterns relative to the volume. The database makes it again. */
    async disposable(_live: LiveDatabase): Promise<string[]> {
        return [];
    }

    /** Takes a consistent copy while Appwrite keeps running. */
    async snapshot(
        live: LiveDatabase,
        options: CopyOptions,
    ): Promise<Snapshot> {
        try {
            return await this.take(live, options);
        } catch (error) {
            if (error instanceof Interrupted) throw error;
            const reason = error instanceof Error ? error.message : error;
            throw new AbrError(
                `${this.name} could not be copied: ${reason}`,
                'Choose "Pause it" (semi-hot) instead, it needs no dumps.',
                { cause: error },
            );
        }
    }

    protected abstract take(
        live: LiveDatabase,
        options: CopyOptions,
    ): Promise<Snapshot>;

    /** Loads a restored {@link dump} into the empty database & removes it, before Appwrite starts. */
    async loadDump(
        _database: InstalledDatabase,
        _options: CopyOptions,
    ): Promise<void> {}

    /** Runs a Bash script in a container like the service's own, with its image, volumes & variables. */
    protected async runInstead(
        service: string,
        script: string,
        { temporary, signal }: CopyOptions,
        onNote: (line: string) => boolean,
    ): Promise<void> {
        await compose(
            [
                'run',
                '--rm',
                '--name',
                temporary.container('load'),
                '--no-deps',
                '-T',
                '--entrypoint',
                'bash',
                service,
                '-c',
                `set -eo pipefail\n${script}`,
            ],
            { signal, onNote },
        );
    }

    /**
     * Runs the database's own tools next to it, with its network & data, writing into a new volume at `/snapshot`.
     *
     * @returns that volume, as the snapshot.
     */
    protected async copyWithTools(
        live: LiveDatabase,
        { temporary, signal }: CopyOptions,
        tools: CheckedCopy & {
            args?: string[];
            /** Passed on by name, so that secrets stay out of `ps`. */
            env?: Record<string, string>;
            input?: string;
            /** Gets stderr line by line, returns `true` for lines that aren't errors. */
            onNote?: (line: string) => boolean;
        },
    ): Promise<Snapshot> {
        const volume = await temporary.volume(this.id);
        const env = tools.env ?? {};
        const output = await temporary.run(
            {
                image: live.image,
                role: this.id,
                mounts: [`${volume}:/snapshot`],
                flags: [
                    '--volumes-from',
                    `${live.container}:ro`,
                    '--network',
                    `container:${live.container}`,
                    ...Object.keys(env).flatMap((name) => ['--env', name]),
                ],
                command: [
                    'bash',
                    '-c',
                    `set -eo pipefail\n${checkedCopy(tools)}\n: > /snapshot/${this.dump}/${completeMark}\ndu -sb /snapshot`,
                    'bash',
                    ...(tools.args ?? []),
                ],
            },
            { signal, env, input: tools.input, onNote: tools.onNote },
        );
        return { volume, folder: '', size: Number.parseInt(output, 10) };
    }
}

/** The last file of a dump. Without it, a restore refuses the dump before anything changes. */
export const completeMark = 'complete';

/** A copy that's compared with the server. All three are shell scripts, each table is a line in both lists. */
export interface CheckedCopy {
    script: string;
    /** Prints the tables on the server. */
    tables: string;
    /** Prints the tables that really are in the copy, by reading what was written. */
    copied: string;
}

/** The script, which fails if a table is missing in the copy. Those that came or went meanwhile don't count. */
export function checkedCopy({ script, tables, copied }: CheckedCopy): string {
    return `tables() {
${tables}
}
copied() {
${copied}
}
lists=$(mktemp -d)
trap 'rm -rf "$lists"' EXIT
tables > $lists/before
${script}
tables > $lists/after
copied > $lists/copied
for list in before after copied; do LC_ALL=C sort -u -o $lists/$list $lists/$list; done
LC_ALL=C comm -12 $lists/before $lists/after | LC_ALL=C comm -23 - $lists/copied > $lists/missing
if [ -s $lists/missing ]; then
  echo "$(($(wc -l < $lists/missing))) of $(($(wc -l < $lists/before))) tables are missing in the copy, e.g. $(head -n 1 $lists/missing)." >&2
  exit 1
fi`;
}

interface ContainerInfo {
    State: { Status: string };
    Image: string;
    Config: { Env: string[] };
}

/**
 * Shell line raising the soft limit of open files to the hard one: databases need about one per table,
 * & Docker often starts containers with 1024. Capped, as MariaDB's tools allocate memory per allowed file.
 */
export const raiseOpenFiles =
    'hard=$(ulimit -Hn); { [ "$hard" = unlimited ] || [ "$hard" -gt 1048576 ]; } && hard=1048576; ulimit -n "$hard" || true';
