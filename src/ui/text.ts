import * as os from 'node:os';
import { appwriteDir } from '../appwrite/compose';
import {
    buildsVolume,
    composeKey,
    hasBuilds,
    project,
} from '../appwrite/volumes';
import { lacksFiles } from '../archive/backups';
import { engines } from '../databases';
import { plural, timeSince } from '../format';
import type { RestorePlan } from '../restore/plan';
import type { CommandName, Fact } from './ui';

/** This server's name, up to the first dot. */
export const serverName = os.hostname().split('.')[0] || 'localhost';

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
export function lostChanges({ file, volumes }: RestorePlan): string | null {
    return file.createdAt && volumes.length ? timeSince(file.createdAt) : null;
}

/** What a restore leaves here. */
export function keptFacts({
    hasFolder,
    keptFiles,
    keepsBuilds,
    folder,
}: RestorePlan): Fact[] {
    const kept: string[] = [];
    if (hasFolder) kept.push('The appwrite folder, renamed to appwrite-old-…');
    const files = [...keptFiles, ...folder.moved];
    if (files.length) {
        kept.push(`${files.join(', ')}, as the backup has none`);
    }
    if (keepsBuilds) {
        kept.push(
            `The volume ${buildsVolume} with compiled functions and sites, as the backup has none`,
        );
    }
    return kept.map((value, i) => ({ label: i ? '' : 'Kept', value }));
}

/** Files that an old backup may lack and that aren't here either. */
export function missingNotes({
    file,
    contents,
    keptFiles,
    keepsBuilds,
}: RestorePlan): string[] {
    if (!lacksFiles(file)) return [];
    const notes: string[] = [];
    const files = [...contents.files, ...keptFiles];
    if (!files.some((name) => name.includes('compose.override.'))) {
        notes.push(
            'This old backup holds no docker-compose.override.yml. If its server had one, put it into the appwrite folder.',
        );
    }
    if (!hasBuilds(contents.volumes) && !keepsBuilds) {
        notes.push(
            'This old backup holds no compiled functions and sites. Deploy them again after the restore.',
        );
    }
    return notes;
}

/** Names the Appwrite that's replaced, as a server can have more than one. */
export function describeTarget({ containers }: RestorePlan): string {
    return [
        appwriteDir(),
        `project ${project}`,
        ...(containers.length ? [plural(containers.length, 'container')] : []),
    ].join(', ');
}
