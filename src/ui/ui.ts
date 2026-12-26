import type { Setup } from '../appwrite/install';
import type { BackupFile } from '../archive/backups';
import type { BackupType } from '../archive/details';
import type { DailyBackup } from '../backup/schedule';
import type { Shortage } from '../docker/disk';
import type { Overview } from '../overview';
import type { Progress } from '../progress';
import type { RestorePlan } from '../restore/plan';
import type { Download } from '../share/server';
import type { Share } from '../share/share';

/** The commands to choose from, named as on the command line. */
export type CommandName = 'backup' | 'schedule' | 'restore' | 'share';

/** For one new backup, for every scheduled one, or to open one. */
export type PassphrasePurpose = 'encrypt' | 'schedule' | 'open';

/** How to make a backup. */
export interface BackupChoice {
    type: BackupType;
    encrypt: boolean;
}

/** A labelled line, as many screens show them. */
export interface Fact {
    label: string;
    value: string;
    color?: 'text' | 'soft' | 'warn' | 'good';
}

/** How something ended well. */
export interface Report {
    title: string;
    /** Whether it didn't fully work, for the exit code. */
    failed?: boolean;
    facts: Fact[];
    /** What to know or do now. */
    notes: string[];
    /** A command to go on with, and what it's for. */
    command?: { purpose: string; line: string };
    /** The backup that was made. */
    saved?: BackupFile;
}

/**
 * What the user sees and answers. Commands, backups and restores only know this,
 * so the same code runs on a full screen, as plain text in cron, and in tests.
 *
 * Questions fail with `Cancelled` if the user goes back, and with `UsageError` without a terminal.
 */
export interface Ui extends Progress {
    /** Whether it can ask questions. */
    readonly canAsk: boolean;
    /** Changes of the overview show up while the question is open. */
    chooseCommand(overview: Overview): Promise<CommandName>;
    /** @param known what the command line said already. */
    chooseBackup(
        known: Partial<BackupChoice>,
        overview: Overview,
    ): Promise<BackupChoice>;
    /**
     * @param wanted what to start with.
     * @returns `off` to end the daily backup that's there.
     */
    chooseSchedule(
        wanted: DailyBackup,
        overview: Overview,
    ): Promise<DailyBackup | 'off'>;
    /** @param problem why the one before didn't work. */
    askPassphrase(
        purpose: PassphrasePurpose,
        problem?: string,
    ): Promise<string>;
    /** @param setup what's here now, `null` for nothing. */
    chooseFile(
        backups: BackupFile[],
        purpose: 'restore' | 'share',
        setup: Setup | null,
    ): Promise<BackupFile>;
    /** Whether to go ahead with a backup that may not fit. */
    confirmSpace(shortage: Shortage): Promise<boolean>;
    /**
     * Whether to replace what's here, or to back it up first.
     *
     * @param saved the backup that was just made of it, `null` if there's none.
     */
    confirmRestore(
        plan: RestorePlan,
        saved: BackupFile | null,
    ): Promise<'restore' | 'backup'>;

    /**
     * A command starts to work, its steps follow.
     *
     * @param expected the volumes with their sizes, if they're known already.
     */
    begin(command: CommandName, expected?: Map<string, number>): void;
    showShare(share: Share): void;
    downloadChanged(download: Download): void;

    /** @param next what comes after it, if ABR doesn't end. */
    showReport(report: Report, next?: string): Promise<void>;
    showError(error: unknown, next?: string): Promise<void>;
    /** Gives the terminal back. Must work at any moment, also twice. */
    close(): Promise<void>;
}
