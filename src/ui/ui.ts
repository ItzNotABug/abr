import type { Install, Setup } from '../appwrite/install';
import type { StackState } from '../appwrite/stack';
import type { BackupFile } from '../archive/library';
import type { DailyBackup, Schedule } from '../backup/schedule';
import type { BackupType } from '../backup/types';
import type { Measure, Shortage } from '../docker/disk';
import type { Progress } from '../progress';
import type { RestorePlan } from '../restore/restore';
import type { Download } from '../share/server';
import type { Share } from '../share/share';

/** What a person can do, as on the command line. */
export type CommandName = 'backup' | 'schedule' | 'restore' | 'share';

/** This server, as screens show it. */
export interface Overview {
    /** `null` if there's no Appwrite in this folder. */
    install: Install | null;
    /** Why the install can't be read, if it can't. */
    problem: string | null;
    stack: StackState | null;
    /** `null` until it's known, which takes a few seconds. */
    measure: Measure | null;
    /** Newest first. */
    backups: BackupFile[];
    /** `null` if there's no daily backup. */
    schedule: Schedule | null;
}

/** For one new backup, for every scheduled one, or to open one. */
export type PassphrasePurpose = 'encrypt' | 'schedule' | 'open';

/** How to make a backup. */
export interface BackupChoice {
    type: BackupType;
    encrypt: boolean;
}

/** How something ended well. */
export interface Report {
    title: string;
    /** Whether it isn't what the person wanted after all, for the exit code. */
    failed?: boolean;
    facts: [label: string, value: string][];
    /** What to know or do now. */
    notes: string[];
    /** A command to go on with, & what it's for. */
    command?: { purpose: string; line: string };
    /** The backup that was made. */
    saved?: BackupFile;
}

export interface ErrorOptions {
    /** What comes after it, if ABR doesn't end. */
    next?: string;
    /** Whether doing it again right away makes sense. */
    canRetry?: boolean;
}

/**
 * What a person sees & answers. The commands & the engine only know this,
 * so the same code runs on a full screen, as plain text in cron, & in tests.
 *
 * Questions fail with `Cancelled` if the person goes back, & with `UsageError` if nobody can answer.
 */
export interface Ui extends Progress {
    /** Whether a person can answer. */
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
    /** @returns whether to do it again. */
    showError(error: unknown, options?: ErrorOptions): Promise<boolean>;
    /** Gives the terminal back. Must work at any moment, also twice. */
    close(): void;
}

/** The person went back or chose not to do it. Nothing was changed. */
export class Cancelled extends Error {}
