import { setTimeout as wait } from 'node:timers/promises';
import { docker, dockerList, dockerNow, type DockerOptions } from './docker';

/** Marks ABR's own containers & volumes, to find what killed runs left behind. */
const label = 'com.itznotabug.abr';

export interface TemporaryContainer {
    image: string;
    /** Names the container `abr-<role>-<id>`. */
    role: string;
    /** `docker run -v` mounts. */
    mounts?: string[];
    /** More `docker run` flags. */
    flags?: string[];
    /** The command & its arguments, in place of the image's entrypoint. */
    command: [string, ...string[]];
}

/**
 * The containers & volumes one backup or restore needs for a while, all removed by {@link remove}.
 *
 * What to undo is kept as docker commands, so a forced exit can run the same ones without anything async.
 */
export class Temporary {
    readonly id = String(Date.now());
    readonly #undo: string[][] = [];
    readonly #containers = new Set<string>();
    readonly #volumes = new Set<string>();

    /** The name for a container that something else runs. It's removed at the end, if it's still there. */
    container(role: string): string {
        const name = `abr-${role}-${this.id}`;
        this.#containers.add(name);
        return name;
    }

    /** Runs a command in a container that's gone afterwards & returns its stdout. */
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

    /** Creates an empty volume & returns its name. */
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
        this.#undo.unshift(args);
    }

    /** Removes everything, returns the volumes that could not be removed. */
    async remove(): Promise<string[]> {
        // containers first, they use the volumes.
        await this.#removeContainers();
        for (const args of this.#undo) await ignore(docker(args));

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

    /** {@link remove} for a forced exit, for up to a few seconds. */
    removeNow(): string[] {
        const containers = [...this.#containers];
        const deadline = Date.now() + 5000;
        if (containers.length) dockerNow(['rm', '-f', '-v', ...containers]);
        for (const args of this.#undo) dockerNow(args);
        while (this.#volumes.size && Date.now() < deadline) {
            // the containers again too, one may have started late.
            dockerNow(['rm', '-f', '-v', ...containers]);
            for (const volume of this.#volumes) {
                if (dockerNow(['volume', 'rm', '-f', volume])) {
                    this.#volumes.delete(volume);
                }
            }
        }
        return [...this.#volumes];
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
