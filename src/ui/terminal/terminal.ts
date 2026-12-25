import type { Setup } from '../../appwrite/install';
import type { BackupFile } from '../../archive/library';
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
    type Overview,
    type Report,
    type Ui,
} from '../ui';
import { Job } from './job';
import { confirmScreen } from './screens/confirm';
import { filesScreen } from './screens/files';
import { passphraseScreen } from './screens/passphrase';
import { progressScreen } from './screens/progress';
import { errorScreen, reportScreen } from './screens/result';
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
    #job: Job | null = null;
    #shownPercent = -1;

    private constructor(
        private readonly window: Window,
        private readonly interrupt: Interrupt,
    ) {}

    static async open(interrupt: Interrupt): Promise<TerminalUi> {
        const window = await Window.open();
        const ui = new TerminalUi(window, interrupt);
        window.onCtrlC = () => ui.#pressCtrlC();
        return ui;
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
        if (type && encrypt !== undefined) return { type, encrypt };
        return this.#ask((done, cancel) =>
            typeScreen(known, overview, this.#status, done, cancel),
        );
    }

    askPassphrase(
        purpose: 'encrypt' | 'open',
        problem?: string,
    ): Promise<string> {
        return this.#ask((done, cancel) =>
            passphraseScreen(purpose, problem, this.#status, done, cancel),
        );
    }

    chooseFile(
        backups: BackupFile[],
        purpose: 'restore' | 'share',
        setup: Setup | null,
    ): Promise<BackupFile> {
        return this.#ask((done, cancel) =>
            filesScreen(backups, purpose, setup, this.#status, done, cancel),
        );
    }

    confirmSpace(shortage: Shortage): Promise<boolean> {
        return this.#ask((done) => spaceScreen(shortage, this.#status, done));
    }

    confirmRestore(plan: RestorePlan): Promise<'restore' | 'backup'> {
        return this.#ask((done, cancel) =>
            confirmScreen(plan, (answer) =>
                answer === 'back' ? cancel() : done(answer),
            ),
        );
    }

    // progress

    begin(command: CommandName): void {
        const job = new Job(command);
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

    volumes(sizes: Map<string, number>): void {
        this.#job?.volumes(sizes);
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

    async showReport(report: Report): Promise<void> {
        this.#receipts.push(() => void this.#afterwards.showReport(report));
        const job = this.#job;
        if (!job) return;
        this.window.setTitle(`Done, ${serverName}`);
        this.window.notify(report.title);
        await this.#acknowledge((close) =>
            reportScreen(report, job, this.#status, close),
        );
    }

    async showError(error: unknown): Promise<void> {
        this.#receipts.push(() => void this.#afterwards.showError(error));
        this.window.setTitle(`Failed, ${serverName}`);
        this.window.notify('That didn’t work');
        await this.#acknowledge((close) =>
            errorScreen(error, this.#job, this.#status, close),
        );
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
        this.window.show(
            stopScreen(this.#status, (stops) => {
                this.window.show(progressScreen(job, this.#status));
                if (stops) this.interrupt.stop('SIGINT');
            }),
        );
    }

    /** Keeps the tab's title at how far the job is. */
    #showShare(): void {
        const share = this.#job?.share;
        if (share === null || share === undefined) return;
        const percent = Math.floor(share * 100);
        if (percent === this.#shownPercent) return;
        this.#shownPercent = percent;
        this.window.setTitle(
            `${percent}% ${this.#job?.command}, ${serverName}`,
        );
    }

    /** What Appwrite is doing, the same words on every screen. */
    readonly #status = (): Status => {
        const job = this.#job;
        if (job && job.state !== 'running') return describeOff(job);
        const { install, stack } = this.#overview ?? {};
        const isStopped = stack && !stack.running.length;
        const name = `Appwrite${install ? ` ${install.version}` : ''}`;
        if (install && isStopped) {
            return { mark: '■', text: `${name} is stopped`, color: 'warn' };
        }
        if (job?.command === 'backup') {
            return {
                mark: '●',
                text: job.downtime
                    ? `Appwrite is running. It was off for ${formatDuration(job.downtime)}`
                    : 'Appwrite keeps running',
                color: 'good',
            };
        }
        if (job?.command === 'restore') {
            return job.downtime
                ? {
                      mark: '●',
                      text: `Appwrite is running. It was off for ${formatDuration(job.downtime)}`,
                      color: 'good',
                  }
                : {
                      mark: '●',
                      text: 'Nothing is changed yet',
                      color: 'good',
                  };
        }
        return install
            ? { mark: '●', text: `${name} is running`, color: 'good' }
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
