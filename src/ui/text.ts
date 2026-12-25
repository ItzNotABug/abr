import { appwriteDir } from '../appwrite/compose';
import { buildsVolume, composeKey, project } from '../appwrite/volumes';
import { lacksFiles, type BackupFile } from '../archive/library';
import { sum } from '../backup/backup';
import { engines } from '../databases';
import { formatSize } from '../format';
import type { RestorePlan } from '../restore/restore';
import type { CommandName } from './ui';

/** Wording that every screen shares. */

export function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** What a command does to this server, before the server's name. */
export const tasks: Record<CommandName, string> = {
    backup: 'Back up',
    restore: 'Restore on',
    share: 'Share from',
};

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** How long ago, in words, e.g. `3 hours ago`. */
export function ago(date: Date): string {
    const passed = Date.now() - date.getTime();
    if (passed < minute) return 'just now';
    if (passed < hour)
        return `${plural(Math.floor(passed / minute), 'minute')} ago`;
    if (passed < day) return `${plural(Math.floor(passed / hour), 'hour')} ago`;
    return `${plural(Math.floor(passed / day), 'day')} ago`;
}

/** How much time lies between a backup & now, e.g. `1 day 9 hours`. */
export function timeSince(date: Date): string {
    const passed = Math.max(minute, Date.now() - date.getTime());
    const parts =
        passed < hour
            ? [plural(Math.floor(passed / minute), 'minute')]
            : passed < day
              ? [plural(Math.floor(passed / hour), 'hour')]
              : [
                    plural(Math.floor(passed / day), 'day'),
                    ...(passed < 7 * day && passed % day >= hour
                        ? [plural(Math.floor((passed % day) / hour), 'hour')]
                        : []),
                ];
    return parts.join(' ');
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
export function keptFacts({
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
            ? ['Compiled functions and sites, this old backup has none']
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
    const hasBuilds = contents.volumes.has(buildsVolume) || removal.keepsBuilds;
    return [
        ...(files.some((name) => name.includes('compose.override.'))
            ? []
            : [
                  'This old backup holds no docker-compose.override.yml. If its server had one, put it into the appwrite folder.',
              ]),
        ...(hasBuilds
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

/** For {@link Current.isUnsure}. */
export const unsure =
    'Nothing tells where this Appwrite was started. Go on only if it’s this folder’s.';

/** What a restore does to this server, as labelled lines. */
export function removalFacts(
    plan: RestorePlan,
): [label: string, value: string][] {
    const { contents, removal, current, otherServices } = plan;
    const facts: [string, string][] = [['Server', describeTarget(plan)]];
    if (removal.isUnsure) facts.push(['Check', unsure]);
    if (removal.problem) facts.push(['Problem', removal.problem]);
    if (removal.volumes.length) {
        facts.push([
            'Deleted',
            `This Appwrite with all its data, ${formatSize(sum(current.values()))}`,
        ]);
    }
    const changes = lostChanges(plan);
    if (changes)
        facts.push(['Lost', `Everything since the backup, ${changes}`]);
    for (const lost of lostForGood(plan)) {
        facts.push(['', `${lost}, for good. The backup doesn’t have it`]);
    }
    facts.push(...keptFacts(plan));
    if (otherServices) facts.push(['Services', otherServices]);
    for (const missing of missingFacts(plan)) facts.push(['Missing', missing]);
    facts.push([
        'Restored',
        `${plural(contents.volumes.size, 'volume')} and ${plural(contents.files.length, 'file')}`,
    ]);
    return facts;
}

/** Whether encryption lets a backup leave this server. */
export function shareable(backups: BackupFile[]): BackupFile[] {
    return backups.filter(({ encrypted }) => encrypted);
}
