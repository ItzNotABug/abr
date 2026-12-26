import { appwriteDir } from '../appwrite/compose';
import {
    buildsVolume,
    composeKey,
    hasBuilds,
    project,
} from '../appwrite/volumes';
import { lacksFiles, type BackupFile } from '../archive/library';
import { sum } from '../backup/backup';
import { engines } from '../databases';
import { formatSize } from '../format';
import type { RestorePlan } from '../restore/restore';
import type { CommandName } from './ui';

/** Wording that every screen shares. */

export interface Fact {
    label: string;
    value: string;
    color?: 'text' | 'soft' | 'warn' | 'good';
}

export function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** What a command does to this server, before the server's name. */
export const tasks: Record<CommandName, string> = {
    backup: 'Back up',
    schedule: 'Daily backup of',
    restore: 'Restore on',
    share: 'Share from',
};

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** A time in its largest unit, e.g. `3 hours`. */
function inWords(ms: number): string {
    if (ms < hour) return plural(Math.floor(ms / minute), 'minute');
    if (ms < day) return plural(Math.floor(ms / hour), 'hour');
    return plural(Math.floor(ms / day), 'day');
}

/** How long ago, in words, e.g. `3 hours ago`. */
export function ago(date: Date): string {
    const passed = Date.now() - date.getTime();
    return passed < minute ? 'just now' : `${inWords(passed)} ago`;
}

/** How long until then, in words, e.g. `in 3 hours`. */
export function until(date: Date): string {
    return `in ${inWords(Math.max(minute, date.getTime() - Date.now()))}`;
}

/** The server's, e.g. `Europe/Berlin`. */
export const { timeZone } = Intl.DateTimeFormat().resolvedOptions();

/** How much time lies between a backup & now, e.g. `1 day 9 hours`. */
export function timeSince(date: Date): string {
    const passed = Math.max(minute, Date.now() - date.getTime());
    const hours = passed % day;
    // the hours matter in the first week.
    const isExact = passed > day && passed < 7 * day && hours >= hour;
    return inWords(passed) + (isExact ? ` ${inWords(hours)}` : '');
}

/** A volume's name for people, e.g. `Uploads` for `appwrite_appwrite-uploads`. */
export function volumeLabel(volume: string): string {
    const engine = engines.find((known) => known.volume === volume);
    if (engine) return engine.name;
    const key = composeKey(volume)
        .replace(/^appwrite-/, '')
        .replaceAll('-', ' ');
    return key.charAt(0).toUpperCase() + key.slice(1);
}

/** Estimates the time left from the time so far, empty until that means something. */
export function timeLeft(elapsed: number, share: number): string {
    if (elapsed < 5000 || share < 0.03 || share >= 1) return '';
    const seconds = (elapsed / share - elapsed) / 1000;
    if (seconds < 10) return 'A few seconds left';
    if (seconds < 55)
        return `About ${Math.ceil(seconds / 10) * 10} seconds left`;
    return `About ${plural(Math.round(seconds / 60), 'minute')} left`;
}

/** What's deleted by a restore & not in the backup, so that nothing can bring it back. */
function lostForGood({ removal, current }: RestorePlan): string[] {
    return removal.volumes
        .filter(({ inBackup }) => !inBackup)
        .map(
            ({ name }) =>
                `${volumeLabel(name)}, ${formatSize(current.get(name) ?? 0)}`,
        );
}

/** The changes that a restore loses, `null` if there's nothing here or the backup's age isn't known. */
export function lostChanges({ file, removal }: RestorePlan): string | null {
    return file.createdAt && removal.volumes.length
        ? timeSince(file.createdAt)
        : null;
}

/** What a restore leaves here, as labelled lines. */
function keptFacts({
    removal,
    folder,
}: RestorePlan): [label: string, value: string][] {
    const kept = [
        ...(removal.folder
            ? ['The appwrite folder, renamed to appwrite-old-…']
            : []),
        ...(removal.filesNotInBackup.length || folder.moved.length
            ? [
                  `${[...removal.filesNotInBackup, ...folder.moved].join(', ')}, as the backup has none`,
              ]
            : []),
        ...(removal.keepsBuilds
            ? [
                  `The volume ${buildsVolume} with compiled functions and sites, as the backup has none`,
              ]
            : []),
    ];
    return kept.map((value, i) => [i ? '' : 'Kept', value]);
}

/** What a backup by an old ABR may lack, & isn't here either. */
export function missingFacts({
    file,
    contents,
    removal,
}: RestorePlan): string[] {
    if (!lacksFiles(file)) return [];
    const files = [...contents.files, ...removal.filesNotInBackup];
    return [
        ...(files.some((name) => name.includes('compose.override.'))
            ? []
            : [
                  'This old backup holds no docker-compose.override.yml. If its server had one, put it into the appwrite folder.',
              ]),
        ...(hasBuilds(contents.volumes) || removal.keepsBuilds
            ? []
            : [
                  'This old backup holds no compiled functions and sites. Deploy them again after the restore.',
              ]),
    ];
}

/** What exactly is replaced: a server can have more than one Appwrite. */
export function describeTarget({ removal }: RestorePlan): string {
    return [
        appwriteDir(),
        `project ${project}`,
        ...(removal.containers.length
            ? [plural(removal.containers.length, 'container')]
            : []),
    ].join(', ');
}

/** What to know before a restore, the most important first. */
export function restoreFacts(plan: RestorePlan): Fact[] {
    const { removal, folder } = plan;
    const facts: Fact[] = [{ label: 'Replaces', value: describeTarget(plan) }];
    const warn = (label: string, value: string) =>
        facts.push({ label, value, color: 'warn' });
    // see `Current.isUnsure`.
    if (removal.isUnsure) {
        warn(
            'Check',
            'Nothing tells where this Appwrite was started. Go on only if it’s this folder’s.',
        );
    }
    if (removal.problem) warn('Problem', removal.problem);
    for (const missing of missingFacts(plan)) warn('Missing', missing);
    for (const [label, value] of keptFacts(plan)) facts.push({ label, value });
    if (folder.images.length) {
        facts.push({
            label: 'Downloads',
            value: `${plural(folder.images.length, 'image')} first, Appwrite still runs meanwhile`,
        });
    }
    facts.push({
        label: 'Downtime',
        value: 'Appwrite is off until the restore is done',
    });
    return facts;
}

/** What a restore takes away & brings back. The terminal has a table for it. */
export function changeFacts(plan: RestorePlan): Fact[] {
    const { contents, removal, current } = plan;
    const changes = lostChanges(plan);
    return [
        ...(removal.volumes.length
            ? [
                  {
                      label: 'Deleted',
                      value: `This Appwrite with all its data, ${formatSize(sum(current.values()))}`,
                  },
              ]
            : []),
        ...(changes
            ? [
                  {
                      label: 'Lost',
                      value: `Everything since the backup, ${changes}`,
                  },
              ]
            : []),
        ...lostForGood(plan).map((lost) => ({
            label: '',
            value: `${lost}, for good. The backup doesn’t have it`,
        })),
        {
            label: 'Restored',
            value: `${plural(contents.volumes.size, 'volume')} and ${plural(contents.files.length, 'file')}`,
        },
    ];
}

/** Whether encryption lets a backup leave this server. */
export function shareable(backups: BackupFile[]): BackupFile[] {
    return backups.filter(({ encrypted }) => encrypted);
}
