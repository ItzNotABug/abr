/** What Appwrite is doing while ABR works. */
export type AppwriteState = 'running' | 'paused' | 'stopped' | 'starting';

/** How the engine tells a screen what it does. It never knows who listens. */
export interface Progress {
    /** All steps, in order, before the first one starts. */
    plan(steps: string[]): void;
    /** The next step starts, the one before is done. */
    next(): void;
    /** How far the current step is, for steps that aren't about volumes. */
    amount(done: number, total: number): void;
    /** The volumes the job moves & their bytes, in order. All of them together are the whole job. Of estimated ones only the share is right. */
    volumes(sizes: Map<string, number>, estimated: Set<string>): void;
    /** How many bytes of a volume are done by now. */
    moved(volume: string, bytes: number): void;
    /** Appwrite's state changed. */
    appwrite(state: AppwriteState): void;
    /** Something to know that doesn't stop anything. */
    warn(message: string): void;
}

/**
 * Turns the position in an archive into what's done of each volume, as they come one after the other.
 *
 * @param sizes of the volumes in the archive, in its order.
 */
export function followVolumes(
    sizes: Map<string, number>,
    onMoved: (volume: string, bytes: number) => void,
): (position: number) => void {
    return (position) => {
        let start = 0;
        for (const [volume, size] of sizes) {
            if (position <= start) return;
            onMoved(volume, Math.min(size, position - start));
            start += size;
        }
    };
}
