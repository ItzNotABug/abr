import type { Install } from '../appwrite/install';
import type { BackupFile } from '../archive/library';
import type { SpaceProblem } from '../backup/space';
import type { BackupType } from '../backup/types';
import type { Progress } from '../progress';
import type { RestorePlan } from '../restore/restore';
import type { Download } from '../share/server';
import type { Share } from '../share/share';

/** What a person can do, as on the command line. */
export type CommandName = 'backup' | 'restore' | 'share';

/** What the first screen knows about this server. */
export interface Overview {
    /** `null` if there's no Appwrite in this folder. */
    install: Install | null;
    /** Why the install can't be read, if it can't. */
    problem: string | null;
    isRunning: boolean;
    /** The bytes in its volumes, which takes a while to find out. */
    size: Promise<number | null>;
    backups: BackupFile[];
}

/** How something ended well. */
export interface Report {
    title: string;
    facts: [label: string, value: string][];
    /** What to know or do now. */
    notes: string[];
}

/**
 * What a person sees & answers. The commands & the engine only know this,
 * so the same code runs on a full screen, as plain text in cron, & in tests.
 *
 * Questions fail with `Cancelled` if the person goes back, & with `UsageError` if nobody can answer.
 */
export interface Ui extends Progress {
    chooseCommand(overview: Overview): Promise<CommandName>;
    chooseBackupType(types: BackupType[]): Promise<BackupType>;
    chooseEncryption(): Promise<boolean>;
    /** @param problem why the one before didn't work. */
    askPassphrase(
        purpose: 'encrypt' | 'open',
        problem?: string,
    ): Promise<string>;
    chooseBackup(
        backups: BackupFile[],
        purpose: 'restore' | 'share',
    ): Promise<BackupFile>;
    /** Whether to go ahead with a backup that may not fit. */
    confirmSpace(problem: SpaceProblem): Promise<boolean>;
    /** Whether to replace the current install. */
    confirmRestore(plan: RestorePlan): Promise<boolean>;

    /** Names what the coming steps belong to, with what it means for Appwrite meanwhile. */
    begin(title: string, note?: string): void;
    showShare(share: Share): void;
    downloadChanged(download: Download): void;

    showReport(report: Report): Promise<void>;
    showError(error: unknown): Promise<void>;
    /** Gives the terminal back. Must work at any moment, also twice. */
    close(): void;
}

/** The person went back or chose not to do it. Nothing was changed. */
export class Cancelled extends Error {}
