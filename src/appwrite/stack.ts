import { compose } from './compose';

/** Stops or pauses the install's containers for a backup & brings back the ones that were running. */
export class Stack {
    #state: 'running' | 'paused' | 'stopped' = 'running';
    #services: string[] = [];

    /** How to bring Appwrite back by hand, `null` if there's nothing to bring back. */
    get rescue(): string | null {
        if (this.#state === 'running') return null;
        return this.#state === 'paused'
            ? 'docker compose unpause'
            : 'docker compose up -d';
    }

    async pause(): Promise<void> {
        const services = await list('running');
        if (services.length === 0) return;
        // marked first, a failed pause may have paused some of them.
        this.#state = 'paused';
        await compose(['pause', ...services]);
    }

    async stop(): Promise<void> {
        this.#services = await list('running', 'restarting', 'paused');
        if (this.#services.length === 0) return;
        this.#state = 'stopped';
        await compose(['stop']);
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

/** Whether any of the install's containers is running. */
export async function isRunning(): Promise<boolean> {
    return (await list('running')).length > 0;
}

/** Starts Appwrite with its current Compose files. */
export function start(): Promise<string> {
    return compose(['up', '-d']);
}

async function list(...states: string[]): Promise<string[]> {
    const services = await compose([
        'ps',
        '--services',
        ...states.flatMap((state) => ['--status', state]),
    ]);
    return services.split('\n').filter(Boolean);
}
