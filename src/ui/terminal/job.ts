import { formatSize } from '../../format';
import type { AppwriteState, Progress } from '../../progress';
import { volumeLabel } from '../text';
import type { CommandName } from '../ui';

export interface Step {
    name: string;
    startedAt: number | null;
    /** In milliseconds, `null` until it's done. */
    took: number | null;
}

export interface LogEntry {
    at: Date;
    text: string;
    isWarning: boolean;
}

/** The speed is an average over this time, single seconds jump around. */
const speedSpan = 5;

/** What a command did so far, collected for the screens. */
export class Job implements Progress {
    readonly startedAt = Date.now();
    steps: Step[] = [];
    readonly log: LogEntry[] = [];
    sizes = new Map<string, number>();
    readonly done = new Map<string, number>();
    estimated = new Set<string>();
    /** Bytes moved in each second. */
    readonly speeds: number[] = [];
    state: AppwriteState = 'running';
    stateSince = Date.now();
    /** When it was last paused or stopped. */
    offSince = Date.now();
    /** How long Appwrite was off, in milliseconds. */
    downtime = 0;

    #part: { done: number; total: number } | null = null;
    #movingSince: number | null = null;
    #sampled = { at: Date.now(), bytes: 0 };

    /**
     * @param expected the volumes with their sizes, if they're known before the job measured them.
     * @param before the previous job, if any. Appwrite may still be off because of it.
     */
    constructor(
        readonly command: CommandName,
        readonly expected = new Map<string, number>(),
        before: Job | null = null,
    ) {
        if (!before || before.state === 'running') return;
        this.state = before.state;
        this.stateSince = before.stateSince;
        this.offSince = before.offSince;
    }

    /** The {@link fraction} as shown. It stops at 99%, as only the result says that all is done. */
    get percent(): number | null {
        const { fraction } = this;
        return fraction === null
            ? null
            : Math.min(99, Math.floor(fraction * 100));
    }

    get current(): Step | undefined {
        return this.steps.find(
            ({ startedAt, took }) => startedAt !== null && took === null,
        );
    }

    /** How much of the whole job is done, `null` while nothing tells. */
    get fraction(): number | null {
        const { done, total } = this.#add([...this.sizes.keys()]);
        return total ? Math.min(1, done / total) : null;
    }

    /** The bytes that were really copied, so without estimated ones. */
    get amounts(): { done: number; total: number } {
        const volumes = [...this.sizes.keys()];
        return this.#add(volumes.filter((name) => !this.estimated.has(name)));
    }

    #add(volumes: string[]): { done: number; total: number } {
        if (this.sizes.size === 0) return this.#part ?? { done: 0, total: 0 };
        return {
            done: Math.sumPrecise(
                volumes.map((name) => this.done.get(name) ?? 0),
            ),
            total: Math.sumPrecise(
                volumes.map((name) => this.sizes.get(name) ?? 0),
            ),
        };
    }

    /** The time since the first bytes moved. The steps before say nothing about the time left. */
    get elapsed(): number {
        return this.#movingSince === null ? 0 : Date.now() - this.#movingSince;
    }

    /** Bytes per second. */
    get speed(): number {
        const last = this.speeds.slice(-speedSpan);
        return last.length ? Math.sumPrecise(last) / last.length : 0;
    }

    plan(names: string[]): void {
        // steps from an earlier plan stay in the list, e.g. measuring before a backup.
        this.#finishStep();
        this.steps = [
            ...this.steps.filter(({ took }) => took !== null),
            ...names.map((name) => ({ name, startedAt: null, took: null })),
        ];
    }

    next(): void {
        this.#finishStep();
        this.#part = null;
        const step = this.steps.find(({ startedAt }) => startedAt === null);
        if (!step) return;
        step.startedAt = Date.now();
        this.#write(step.name);
    }

    amount(done: number, total: number): void {
        this.#movingSince ??= Date.now();
        this.#part = { done, total };
    }

    volumes(sizes: Map<string, number>, estimated: Set<string>): void {
        this.sizes = sizes;
        this.estimated = estimated;
        this.#movingSince = null;
        this.#sampled = { at: Date.now(), bytes: 0 };
        this.speeds.length = 0;
    }

    moved(volume: string, bytes: number): void {
        this.#movingSince ??= Date.now();
        const size = this.sizes.get(volume) ?? 0;
        const wasDone = (this.done.get(volume) ?? 0) >= size;
        this.done.set(volume, bytes);
        if (!wasDone && bytes >= size) {
            const verb = this.command === 'restore' ? 'Restored' : 'Saved';
            const amount = this.estimated.has(volume)
                ? ''
                : `, ${formatSize(size)}`;
            this.#write(`${verb} ${volumeLabel(volume)}${amount}`);
        }
    }

    appwrite(state: AppwriteState): void {
        if (state === this.state) return;
        const now = Date.now();
        if (this.state === 'running') this.offSince = now;
        if (state === 'running') this.downtime += now - this.offSince;
        this.state = state;
        this.stateSince = now;
    }

    warn(message: string): void {
        this.#write(message, true);
    }

    /** Samples the speed. Called with every redraw, notes one value per second. */
    tick(): void {
        const seconds = Math.floor((Date.now() - this.#sampled.at) / 1000);
        if (seconds < 1 || this.#movingSince === null) return;
        const bytes = this.amounts.done;
        const perSecond = Math.max(0, bytes - this.#sampled.bytes) / seconds;
        for (let i = 0; i < seconds; i++) this.speeds.push(perSecond);
        this.#sampled = { at: this.#sampled.at + seconds * 1000, bytes };
    }

    #finishStep(): void {
        const { current } = this;
        if (current?.startedAt) current.took = Date.now() - current.startedAt;
    }

    #write(text: string, isWarning = false): void {
        this.log.push({ at: new Date(), text, isWarning });
    }
}
