import * as os from 'node:os';

const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

export type StopSignal = (typeof signals)[number];

/**
 * Ctrl+C and signals, from the terminal or a screen's own key.
 *
 * The first one aborts `signal`, so whatever runs can clean up and bring Appwrite back.
 * The second one exits within seconds, after the `onForce` steps.
 */
export class Interrupt {
    readonly #controller = new AbortController();
    readonly #forceSteps: (() => void)[] = [];
    #received: StopSignal | null = null;
    #hasTerminal = true;
    #guard: { warn: () => void; warned: boolean } | null = null;

    get signal(): AbortSignal {
        return this.#controller.signal;
    }

    /** The shell's exit code for the signal that stopped ABR, e.g. 130 for Ctrl+C. */
    get exitCode(): number | null {
        return this.#received && 128 + os.constants.signals[this.#received];
    }

    /** `false` once the terminal is gone, so nobody can answer anymore. */
    get hasTerminal(): boolean {
        return this.#hasTerminal;
    }

    listen(): void {
        // `on`, not `once`: without a listener the second signal would end ABR before its cleanup.
        for (const name of signals) process.on(name, () => this.trigger(name));
        // once the terminal is closed, writes to it fail with EIO. That must not stop the cleanup.
        process.stdout.on('error', () => {});
        process.stderr.on('error', () => {});
    }

    /** Whether stopping now would leave Appwrite incomplete, see {@link guard}. */
    get isGuarded(): boolean {
        return this.#guard !== null;
    }

    trigger(name: StopSignal): void {
        if (this.#guard) {
            // a dropped SSH connection sends it more than once, the work goes on.
            if (name === 'SIGHUP') {
                this.#hasTerminal = false;
                return;
            }
            if (!this.#guard.warned) {
                this.#guard.warned = true;
                return this.#guard.warn();
            }
        }
        this.stop(name);
    }

    /** Stops even guarded work, for screens that asked first. */
    stop(name: StopSignal): void {
        if (this.#received) {
            // newest first: a screen closes before cleanups print.
            for (const step of this.#forceSteps.reverse()) step();
            process.exit(this.exitCode ?? 1);
        }
        this.#received = name;
        this.#controller.abort();
    }

    /** Runs `step` before a forced exit. Nothing async runs anymore by then. */
    onForce(step: () => void): void {
        this.#forceSteps.push(step);
    }

    /**
     * While `work` runs, the first Ctrl+C only calls `warn`: stopping halfway would leave Appwrite incomplete.
     * A dropped SSH connection doesn't stop it at all.
     */
    async guard<T>(warn: () => void, work: () => Promise<T>): Promise<T> {
        this.#guard = { warn, warned: false };
        try {
            return await work();
        } finally {
            this.#guard = null;
        }
    }
}
