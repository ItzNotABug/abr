/** How the engine tells a screen what it does. It never knows who listens. */
export interface Progress {
    /** All steps, in order, before the first one starts. */
    plan(steps: string[]): void;
    /** The next step starts, the one before is done. */
    next(): void;
    /** How far the current step is. Without `total`, only `done` is known. */
    amount(done: number, total?: number): void;
    /** Something to know that doesn't stop anything. */
    warn(message: string): void;
}
