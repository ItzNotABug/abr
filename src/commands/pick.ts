import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Setup } from '../appwrite/install';
import {
    backupsDir,
    describeBackup,
    listBackups,
    type BackupFile,
} from '../archive/backups';
import { AbrError } from '../errors';
import { shareable } from '../ui/text';
import type { Ui } from '../ui/ui';

/**
 * The backup from `--file`, by its name or path, or the one a person picks.
 *
 * @param setup what's here now, to compare it with the backups.
 */
export async function pickBackup(
    name: string | undefined,
    purpose: 'restore' | 'share',
    ui: Ui,
    setup: Setup | null = null,
): Promise<BackupFile> {
    if (name) {
        const found = [path.resolve(name), path.join(backupsDir(), name)].find(
            (file) => fs.existsSync(file),
        );
        if (found) return describeBackup(found);
        throw new AbrError(`There’s no backup ${name}.`);
    }

    const backups = listBackups();
    if (backups.length === 0) {
        throw new AbrError(
            'There are no backups in this folder.',
            'Put them into a folder called backups, next to the appwrite folder.',
        );
    }
    if (purpose === 'restore') {
        return ui.chooseFile(backups, purpose, setup);
    }

    const encrypted = shareable(backups);
    if (encrypted.length === 0) {
        throw new AbrError(
            'Only encrypted backups can be shared, as Cloudflare can read what goes through its tunnel.',
            'Make one with "abr backup --encrypt".',
        );
    }
    return ui.chooseFile(encrypted, purpose, null);
}
