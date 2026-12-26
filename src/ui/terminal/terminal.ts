import type { Setup } from '../../appwrite/install';
import type { BackupFile } from '../../archive/library';
import type { DailyBackup } from '../../backup/schedule';
import type { Shortage } from '../../docker/disk';
import { Interrupted } from '../../errors';
import { formatDuration } from '../../format';
import type { Interrupt } from '../../interrupt';
import type { AppwriteState } from '../../progress';
import type { RestorePlan } from '../../restore/restore';
import type { Download } from '../../share/server';
import type { Share } from '../../share/share';
import { PlainUi } from '../plain';
import {
    Cancelled,
    type BackupChoice,
    type CommandName,
    type ErrorOptions,
    type Overview,
    type PassphrasePurpose,
    type Report,
    type Ui,
} from '../ui';
import { Job } from './job';
import { confirmScreen } from './screens/confirm';
import { filesScreen } from './screens/files';
import { passphraseScreen } from './screens/passphrase';
import { progressScreen } from './screens/progress';
import { errorScreen, reportScreen } from './screens/result';
import { scheduleScreen } from './screens/schedule';
import { shareScreen } from './screens/share';
import { spaceScreen } from './screens/space';
import { startScreen } from './screens/start';
import { stopScreen } from './screens/stop';
import { typeScreen } from './screens/type';
import { serverName, Window, type Screen, type Status } from './window';

/** The full screen, for a person in a terminal. */
export class TerminalUi implements Ui {
    /** Prints what stays in the terminal after the full screen is gone. */
    readonly #afterwards = new PlainUi();
    #receipts: (() => void)[] = [];
    #overview: Overview | null = null;
    /** The last list to choose from. It stays next to what's asked after it. */
    #behind: Screen | null = null;
    #job: Job | null = null;
    #shownPercent = -1;

    /** @param window for tests, everything else uses {@link open}. */
    constructor(
        private readonly window: Window,
        private readonly interrupt: Interrupt,
    ) {
        window.onCtrlC = () => this.#pressCtrlC();
    }

    static async open(interrupt: Interrupt): Promise<TerminalUi> {
        return new TerminalUi(await Window.open(), interrupt);
    }

    close(): void {
        this.window.close();
        const receipts = this.#receipts;
        this.#receipts = [];
        for (const print of receipts) print();
    }

    // questions

    chooseCommand(overview: Overview): Promise<CommandName> {
        this.#overview = overview;
        // a new round, what an earlier one did is over.
        this.#job = null;
        return this.#ask((done, cancel) => startScreen(overview, done, cancel));
    }

    async chooseBackup(
        known: Partial<BackupChoice>,
        overview: Overview,
    ): Promise<BackupChoice> {
        this.#overview = overview;
        const { type, encrypt } = known;
        const create = (
            done: (choice: BackupChoice) => void,
            cancel: () => void,
        ) =>
            (this.#behind = typeScreen(
                known,
                overview,
                this.#status,
                done,
                cancel,
            ));
        if (type && encrypt !== undefined) {
            create(
                () => {},
                () => {},
            );
            return { type, encrypt };
        }
        return this.#ask(create);
    }

    chooseSchedule(
        wanted: DailyBackup,
        overview: Overview,
    ): Promise<DailyBackup | 'off'> {
        this.#overview = overview;
        return this.#ask(
            (done, cancel) =>
                (this.#behind = scheduleScreen(
                    wanted,
                    overview,
                    this.#status,
                    done,
                    cancel,
                )),
        );
    }

    askPassphrase(
        purpose: PassphrasePurpose,
        problem?: string,
    ): Promise<string> {
        return this.#ask((done, cancel) =>
            passphraseScreen(
                purpose,
                problem,
                this.#behind,
                this.#status,
                done,
                cancel,
            ),
        );
    }

    chooseFile(
        backups: BackupFile[],
        purpose: 'restore' | 'share',
        setup: Setup | null,
    ): Promise<BackupFile> {
        return this.#ask(
            (done, cancel) =>
                (this.#behind = filesScreen(
                    backups,
                    purpose,
                    setup,
                    this.#status,
                    done,
                    cancel,
                )),
        );
    }

    confirmSpace(shortage: Shortage): Promise<boolean> {
        return this.#ask((done) =>
            spaceScreen(
                shortage,
                this.#overview?.backups ?? [],
                this.#behind,
                this.#status,
                done,
            ),
        );
    }

    confirmRestore(
        plan: RestorePlan,
        saved: BackupFile | null,
    ): Promise<'restore' | 'backup'> {
        return this.#ask((done, cancel) =>
            confirmScreen(plan, saved, (answer) =>
                answer === 'back' ? cancel() : done(answer),
            ),
        );
    }

    // progress

    begin(command: CommandName, expected?: Map<string, number>): void {
        const { measure, backups } = this.#overview ?? {};
        const last = backups?.[0]?.details?.volumes;
        // a backup is about as large as what the start screen measured, or as the last one.
        const known =
            command === 'backup'
                ? (measure?.sizes ?? new Map(Object.entries(last ?? {})))
                : undefined;
        const job = new Job(command, expected ?? known, this.#job);
        this.#job = job;
        this.window.show(progressScreen(job, this.#status));
    }

    plan(steps: string[]): void {
        const job = this.#job;
        if (!job) return;
        job.plan(steps);
        // a question may have taken its place.
        this.window.show(progressScreen(job, this.#status));
    }

    next(): void {
        this.#job?.next();
        this.#showShare();
    }

    amount(done: number, total: number): void {
        this.#job?.amount(done, total);
        this.#showShare();
    }

    volumes(sizes: Map<string, number>, estimated: Set<string>): void {
        this.#job?.volumes(sizes, estimated);
    }

    moved(volume: string, bytes: number): void {
        this.#job?.moved(volume, bytes);
        this.#showShare();
    }

    appwrite(state: AppwriteState): void {
        this.#job?.appwrite(state);
        this.window.redraw();
    }

    warn(message: string): void {
        this.#job?.warn(message);
        this.window.redraw();
        const print = () => this.#afterwards.warn(message);
        // the last words before a forced exit.
        if (this.window.isClosed) print();
        else this.#receipts.push(print);
    }

    showShare(share: Share): void {
        this.window.show(
            shareScreen(share, this.#status, (text) => this.window.copy(text)),
        );
    }

    downloadChanged(_download: Download): void {
        this.window.redraw();
    }

    // endings

    async showReport(report: Report, next = 'quit'): Promise<void> {
        this.#receipts.push(() => void this.#afterwards.showReport(report));
        const job = this.#job;
        if (!job) return;
        this.window.setTitle(`Done, ${serverName}`);
        this.window.notify(report.title);
        await this.#acknowledge((onClose) =>
            reportScreen(report, job, next, this.#ending(onClose)),
        );
    }

    async showError(
        error: unknown,
        options: ErrorOptions = {},
    ): Promise<boolean> {
        const print = () => void this.#afterwards.showError(error);
        this.#receipts.push(print);
        this.window.setTitle(`Failed, ${serverName}`);
        this.window.notify('That didn’t work');
        let again = false;
        await this.#acknowledge((onClose) =>
            errorScreen(
                error,
                this.#job,
                options,
                this.#ending(onClose),
                () => {
                    again = true;
                    onClose();
                },
            ),
        );
        return again;
    }

    #ending(onClose: () => void) {
        const backups = this.#overview?.backups ?? [];
        return { status: this.#status, backups, onClose };
    }

    /** Shows a last screen until a key is pressed, or a signal says that nobody is there. */
    async #acknowledge(create: (close: () => void) => Screen): Promise<void> {
        const { signal, hasTerminal } = this.interrupt;
        if (signal.aborted || !hasTerminal || this.window.isClosed) return;
        await this.#ask<void>((done) => create(done)).catch(
            (error: unknown) => {
                if (!(error instanceof Interrupted)) throw error;
            },
        );
    }

    /** Shows a screen until it's answered. Ctrl+C & signals end the question too. */
    #ask<T>(
        create: (done: (answer: T) => void, cancel: () => void) => Screen,
    ): Promise<T> {
        const { signal } = this.interrupt;
        return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(new Interrupted());
            const stop = () => reject(new Interrupted());
            signal.addEventListener('abort', stop, { once: true });
            const end = (settle: () => void) => {
                signal.removeEventListener('abort', stop);
                settle();
            };
            this.window.show(
                create(
                    (answer) => end(() => resolve(answer)),
                    () => end(() => reject(new Cancelled())),
                ),
            );
        });
    }

    /** Stopping halfway through a restore leaves Appwrite incomplete, so that's asked first. */
    #pressCtrlC(): void {
        const job = this.#job;
        if (!this.interrupt.isGuarded || !job) {
            return this.interrupt.trigger('SIGINT');
        }
        const progress = progressScreen(job, this.#status);
        this.window.show(
            stopScreen(job, progress, (stops) => {
                this.window.show(progress);
                if (stops) this.interrupt.stop('SIGINT');
            }),
        );
    }

    /** Keeps the tab's title at how far the job is. */
    #showShare(): void {
        const percent = this.#job?.percent ?? null;
        if (percent === null || percent === this.#shownPercent) return;
        this.#shownPercent = percent;
        this.window.setTitle(
            `${percent}% ${this.#job?.command}, ${serverName}`,
        );
    }

    /** What Appwrite is doing, the same words on every screen. */
    readonly #status = (): Status => {
        const job = this.#job;
        if (job && job.state !== 'running') return describeOff(job);
        const good = (text: string): Status => ({
            mark: '●',
            text,
            color: 'good',
        });
        const wasOff =
            job?.downtime &&
            good(
                `Appwrite is running. It was off for ${formatDuration(job.downtime)}`,
            );
        // a restore starts an Appwrite that was stopped before, a backup leaves it as it was.
        if (wasOff && job.command === 'restore') return wasOff;
        const { install, stack } = this.#overview ?? {};
        const name = `Appwrite${install ? ` ${install.version}` : ''}`;
        if (install && stack && !stack.running.length) {
            return { mark: '■', text: `${name} is stopped`, color: 'warn' };
        }
        if (wasOff) return wasOff;
        if (job?.command === 'backup') return good('Appwrite keeps running');
        if (job?.command === 'restore') return good('Nothing is changed yet');
        return install
            ? good(`${name} is running`)
            : { mark: '●', text: 'Nothing is changed yet', color: 'muted' };
    };
}

function describeOff({ state, stateSince, offSince }: Job): Status {
    const off = formatDuration(Date.now() - offSince);
    if (state === 'paused') {
        return {
            mark: 'Ⅱ',
            text: `Paused for ${off}`,
            color: 'warn',
            alert: true,
        };
    }
    if (state === 'starting') {
        const starting = formatDuration(Date.now() - stateSince);
        return {
            mark: '■',
            text: `Starting for ${starting}, off for ${off} so far`,
            color: 'warn',
            alert: true,
        };
    }
    return { mark: '■', text: `Off for ${off}`, color: 'warn', alert: true };
}
