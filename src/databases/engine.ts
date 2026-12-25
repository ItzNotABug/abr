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

/** A consistent copy of a database's files. It goes into the backup in place of the live volume. */
export interface Snapshot {
    volume: string;
    /** The folder in `volume` that holds the files, empty for all of it. */
    folder: string;
}

/**
 * What ABR has to know about a database. One subclass per database, listed in `index.ts`.
 *
 * A snapshot restores like a plain copy of the volume, unless the engine has a {@link dumpFile}.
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
    /** Whether a snapshot needs as much disk as the database. */
    readonly copiesData: boolean = true;
    /** The dump that snapshots hold instead of data files, loaded again by {@link loadDump}. */
    readonly dumpFile: string | null = null;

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

    /** Takes a consistent copy while Appwrite keeps running. `temporary` removes it later. */
    async snapshot(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
    ): Promise<Snapshot> {
        try {
            return await this.take(live, temporary, signal);
        } catch (error) {
            if (error instanceof Interrupted) throw error;
            const reason = error instanceof Error ? error.message : error;
            throw new AbrError(
                `${this.name} could not be copied: ${reason}`,
                'Try a semi-hot or cold backup instead.',
                { cause: error },
            );
        }
    }

    protected abstract take(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
    ): Promise<Snapshot>;

    /** Loads a restored {@link dumpFile} into the empty database, before Appwrite starts. */
    async loadDump(_service: string): Promise<void> {}

    /**
     * Runs the database's own tools next to it, with its network & data, writing into a new volume at `/snapshot`.
     *
     * @returns that volume, as the snapshot.
     */
    protected async copyWithTools(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
        tools: {
            script: string;
            /** Passed on by name, so that secrets stay out of `ps` & `docker inspect` on the server's side. */
            env?: Record<string, string>;
            input?: string;
        },
    ): Promise<Snapshot> {
        const volume = await temporary.volume(this.id);
        const env = tools.env ?? {};
        await temporary.run(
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
                command: ['sh', '-c', `set -e\n${tools.script}`],
            },
            { signal, env, input: tools.input },
        );
        return { volume, folder: '' };
    }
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
