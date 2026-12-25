import { formatSize } from '../format';
import type { RestorePlan } from '../restore/restore';

/** Wording that every screen shares. */

export function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** How long ago, in words, e.g. `3 hours ago`. */
export function ago(date: Date): string {
    const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${plural(hours, 'hour')} ago`;
    return `${plural(Math.floor(hours / 24), 'day')} ago`;
}

/** e.g. `4.1 GB of 12 GB`, or only what's done while the total isn't known. */
export function amountText(done: number, total?: number): string {
    return total === undefined
        ? formatSize(done)
        : `${formatSize(done)} of ${formatSize(total)}`;
}

/** Estimates the time left from the time so far, empty until that means something. */
export function timeLeft(elapsed: number, share: number): string {
    if (elapsed < 5000 || share < 0.03 || share >= 1) return '';
    const minutes = Math.round((elapsed / share - elapsed) / 60_000);
    return minutes < 1
        ? 'less than a minute left'
        : `about ${plural(minutes, 'minute')} left`;
}

/** What a restore does to the current install, as labelled lines. */
export function removalFacts({
    contents,
    removal,
}: RestorePlan): [label: string, value: string][] {
    const { containers, volumes, folder, filesNotInBackup, keepsBuilds } =
        removal;
    const facts: [string, string][] = [];
    if (containers.length || volumes.length) {
        facts.push([
            'Deleted',
            `${plural(containers.length, 'container')} and ${plural(volumes.length, 'volume')} with all their data`,
        ]);
    }
    if (folder) {
        facts.push([
            'Kept',
            `The current appwrite folder, renamed to appwrite-old-…${filesNotInBackup.length ? `. Files that the backup lacks are used from there: ${filesNotInBackup.join(', ')}` : ''}`,
        ]);
    }
    if (keepsBuilds) {
        facts.push([
            'Also kept',
            'Compiled functions and sites. The backup is from an ABR that didn’t save them.',
        ]);
    }
    facts.push([
        'Restored',
        `${plural(contents.volumes.length, 'volume')} and ${plural(contents.files.length, 'file')}, ${formatSize(contents.size)}`,
    ]);
    return facts;
}

/** Names the volumes that are deleted & that the backup can't bring back, empty if it has all of them. */
export function lostForGood({ removal }: RestorePlan): string {
    const names = removal.volumes
        .filter(({ inBackup }) => !inBackup)
        .map(({ name }) => name);
    return names.length
        ? `The backup doesn’t have ${names.join(', ')}. That data is lost for good.`
        : '';
}
