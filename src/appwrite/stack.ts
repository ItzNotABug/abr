import { setTimeout as wait } from 'node:timers/promises';
import { compose } from './compose';

/** For people. Without names, Compose stops at the first container that isn't paused. */
export const unpauseCommand =
    'docker compose unpause $(docker compose ps --services --status paused)';

/** Stops or pauses the install's containers for a backup and brings back the ones that were running. */
export class Stack {
    #state: 'running' | 'paused' | 'stopped' = 'running';
    #services: string[] = [];

    /** How to bring Appwrite back by hand, `null` if there's nothing to bring back. */
    get recoveryCommand(): string | null {
        if (this.#state === 'running') return null;
        return this.#state === 'paused'
            ? unpauseCommand
            : 'docker compose up -d';
    }

    /** Leaves Redis running, so that it can still save. Nothing changes its data while the others are paused. */
    async pause(): Promise<void> {
        const running = await list('running');
        const services = running.filter((service) => service !== 'redis');
        if (services.length === 0) return;
        // marked first, a failed pause may have paused some of them.
        this.#state = 'paused';
        await compose(['pause', ...services]);
    }

    /** @param databases services that need time to write everything out. Docker kills the others after 10 seconds. */
    async stop(databases: string[]): Promise<void> {
        this.#services = await list('running', 'restarting');
        if (this.#services.length === 0) return;
        this.#state = 'stopped';
        const isDatabase = (service: string) => databases.includes(service);
        const others = this.#services.filter((name) => !isDatabase(name));
        const slow = this.#services.filter(isDatabase);
        // without names, Compose would stop all of them.
        if (others.length) await compose(['stop', ...others]);
        if (slow.length) await compose(['stop', '--timeout', '120', ...slow]);
    }

    async bringBack(): Promise<void> {
        if (this.#state === 'paused') {
            const services = await list('paused');
            if (services.length) await compose(['unpause', ...services]);
        }
        if (this.#state === 'stopped') {
            // `start`, not `up`: the same containers again, even if the Compose files changed since.
            await compose(['start', ...this.#services]);
        }
        this.#state = 'running';
    }
}

/** What the install's containers are doing. */
export interface StackState {
    running: string[];
    /** Services with a container that doesn't run. */
    notRunning: string[];
    /** How long the main one is up, in Docker's words, e.g. `12 days`. */
    uptime: string | null;
}

export async function readStack(): Promise<StackState> {
    const lines = await compose(['ps', '--all', '--format', 'json']);
    const containers = lines
        .split('\n')
        .filter(Boolean)
        .map((line): { Service: string; State: string; Status: string } =>
            JSON.parse(line),
        );
    const names = (isRunning: boolean) =>
        containers
            .filter(({ State }) => (State === 'running') === isRunning)
            .map(({ Service }) => Service);
    const main = containers.find(({ Service }) => Service === 'appwrite');
    return {
        running: names(true),
        notRunning: names(false),
        uptime:
            /^Up (?:About )?(.+?)(?: \(.+\))?$/.exec(main?.Status ?? '')?.[1] ??
            null,
    };
}

export function startAppwrite(): Promise<string> {
    return compose(['up', '-d']);
}

/** How long Appwrite may take to start, slow disks need a while. */
const apiTimeout = 3 * 60 * 1000;

/** Waits until Appwrite's API answers, `false` if it doesn't within a few minutes. */
export async function waitUntilUp(signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + apiTimeout;
    // the same request as its own healthcheck, with PHP for images without curl.
    const script = `host="Host: \${_APP_DOMAIN:-localhost}"; url=http://localhost/v1/health/version
curl -fsS -m 5 -o /dev/null -H "$host" $url || php -r 'exit(file_get_contents($argv[2], false, stream_context_create(["http" => ["header" => $argv[1], "timeout" => 5]])) === false ? 1 : 0);' "$host" $url`;
    while (Date.now() < deadline && !signal.aborted) {
        const works = await compose([
            'exec',
            '-T',
            'appwrite',
            'sh',
            '-c',
            script,
        ]).then(
            () => true,
            () => false,
        );
        if (works) return true;
        await wait(1000);
    }
    return false;
}

export function pausedServices(): Promise<string[]> {
    return list('paused');
}

export async function isRunning(service: string): Promise<boolean> {
    return (await list('running')).includes(service);
}

async function list(...states: string[]): Promise<string[]> {
    const services = await compose([
        'ps',
        '--services',
        ...states.flatMap((state) => ['--status', state]),
    ]);
    return services.split('\n').filter(Boolean);
}
