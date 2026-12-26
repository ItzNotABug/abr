import { appwriteDir } from '../appwrite/compose';
import {
    buildsVolume,
    composeKey,
    hasBuilds,
    project,
} from '../appwrite/volumes';
import { lacksFiles, type BackupFile } from '../archive/backups';
import { engines } from '../databases';
import { plural, timeSince } from '../format';
import type { RestorePlan } from '../restore/restore';
import type { CommandName } from './ui';

/** A labelled line, as many screens show them. */
export interface Fact {
    label: string;
    value: string;
    color?: 'text' | 'soft' | 'warn' | 'good';
}

/** What a command does to this server, before the server's name. */
export const tasks: Record<CommandName, string> = {
    backup: 'Back up',
    schedule: 'Daily backup of',
    restore: 'Restore on',
    share: 'Share from',
};

/** A volume's name on screens, e.g. `Uploads` for `appwrite_appwrite-uploads`. */
export function volumeLabel(volume: string): string {
    const engine = engines.find((known) => known.volume === volume);
    if (engine) return engine.name;
    const key = composeKey(volume)
        .replace(/^appwrite-/, '')
        .replaceAll('-', ' ');
    return key.charAt(0).toUpperCase() + key.slice(1);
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
            ? [
                  `The volume ${buildsVolume} with compiled functions and sites, as the backup has none`,
              ]
            : []),
    ];
    return kept.map((value, i) => [i ? '' : 'Kept', value]);
}

/** Files that an old backup may lack and that aren't here either. */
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

/** Names the Appwrite that's replaced, as a server can have more than one. */
export function describeTarget({ removal }: RestorePlan): string {
    return [
        appwriteDir(),
        `project ${project}`,
        ...(removal.containers.length
            ? [plural(removal.containers.length, 'container')]
            : []),
    ].join(', ');
}

/** The backups that may leave this server: only encrypted ones. */
export function shareable(backups: BackupFile[]): BackupFile[] {
    return backups.filter(({ encrypted }) => encrypted);
}
