import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { docker, dockerList, type DockerOptions } from './docker';

/** Marks ABR's own containers and volumes, to find what killed runs left behind. */
const label = 'com.itznotabug.abr';

export interface TemporaryContainer {
    image: string;
    /** Names the container `abr-<role>-<id>`. */
    role: string;
    /** `docker run -v` mounts. */
    mounts?: string[];
    /** More `docker run` flags. */
    flags?: string[];
    /** The command and its arguments, in place of the image's entrypoint. */
    command: [string, ...string[]];
}

/**
 * The containers and volumes one backup or restore needs for a while, all removed by {@link remove}.
 */
export class Temporary {
    readonly id = String(Date.now());
    #undo: string[] = [];
    readonly #containers = new Set<string>();
    readonly #volumes = new Set<string>();

    /** The name for a container that something else runs. It's removed at the end, if it's still there. */
    container(role: string): string {
        const name = `abr-${role}-${this.id}`;
        this.#containers.add(name);
        return name;
    }

    /** Runs a command in a container that's gone afterwards and returns its stdout. */
    async run(
        { image, role, mounts = [], flags = [], command }: TemporaryContainer,
        options: DockerOptions = {},
    ): Promise<string> {
        const name = this.container(role);
        const [entrypoint, ...args] = command;
        return docker(
            [
                'run',
                '--rm',
                // passes signals on, so that a stopped command ends its container.
                '--init',
                '--name',
                name,
                '--label',
                `${label}=helper`,
                ...(options.input === undefined ? [] : ['-i']),
                ...flags,
                ...mounts.flatMap((mount) => ['-v', mount]),
                '--entrypoint',
                entrypoint,
                image,
                ...args,
            ],
            { untimed: true, ...options },
        );
    }

    /** Creates an empty volume and returns its name. */
    async volume(role: string): Promise<string> {
        const name = `abr-${role}-${this.id}`;
        this.#volumes.add(name);
        await docker([
            'volume',
            'create',
            '--label',
            `${label}=snapshot`,
            name,
        ]);
        return name;
    }

    /** Runs this docker command at the end, however it ends. */
    undoWith(args: string[]): void {
        this.#undo = args;
    }

    /** Removes everything, returns the volumes that could not be removed. */
    async remove(): Promise<string[]> {
        // containers first, they use the volumes.
        await this.#removeContainers();
        if (this.#undo.length) await ignore(docker(this.#undo));

        // a volume stays in use for a moment while its container is torn down.
        for (let attempt = 0; attempt < 10; attempt++) {
            // again: Docker may only now have created the one of a stopped command.
            await this.#removeContainers();
            for (const volume of this.#volumes) {
                const removed = await docker(['volume', 'rm', '-f', volume])
                    .then(() => true)
                    .catch(() => false);
                if (removed) this.#volumes.delete(volume);
            }
            if (this.#volumes.size === 0) break;
            await wait(500);
        }
        return [...this.#volumes];
    }

    async #removeContainers(): Promise<void> {
        if (this.#containers.size === 0) return;
        // `-v` takes their anonymous volumes too.
        await ignore(docker(['rm', '-f', '-v', ...this.#containers]));
    }

    /** {@link remove} for a forced exit: goes on by itself after ABR ended. The next backup names what's left. */
    removeLater(): void {
        const script = `[ $# = 0 ] || docker "$@"
for try in 1 2 3 4 5; do
  docker rm -f -v $containers
  docker volume rm -f $volumes && exit
  sleep 1
done`;
        const env = {
            ...process.env,
            containers: [...this.#containers].join(' '),
            volumes: [...this.#volumes].join(' '),
        };
        spawn('sh', ['-c', script, 'sh', ...this.#undo], {
            env,
            detached: true,
            stdio: 'ignore',
        }).unref();
    }
}

/** For cleanups: one that fails must not keep the others from running, or hide the error that led to it. */
async function ignore(work: Promise<unknown>): Promise<void> {
    await work.catch(() => {});
}

/** Database copies left by killed runs. Each can be as large as the database. */
export function leftoverVolumes(): Promise<string[]> {
    return dockerList([
        'volume',
        'ls',
        '-q',
        '--filter',
        `label=${label}=snapshot`,
    ]);
}
