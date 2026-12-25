import type { KeyEvent } from '@opentui/core';
import type { BackupFile } from '../../archive/library';
import type { SpaceProblem } from '../../backup/space';
import type { BackupType } from '../../backup/types';
import { passphraseProblem } from '../../commands/context';
import { describe, Interrupted } from '../../errors';
import {
    formatCountdown,
    formatDuration,
    formatSize,
    formatTime,
} from '../../format';
import type { Interrupt } from '../../interrupt';
import type { RestorePlan } from '../../restore/restore';
import { curlCommand, linkTo, shareUser } from '../../share/link';
import type { Download } from '../../share/server';
import type { Share } from '../../share/share';
import { PlainUi } from '../plain';
import {
    ago,
    amountText,
    lostForGood,
    plural,
    removalFacts,
    timeLeft,
} from '../text';
import {
    Cancelled,
    type CommandName,
    type Overview,
    type Report,
    type Ui,
} from '../ui';
import {
    accent,
    bar,
    bold,
    dim,
    facts,
    gap,
    list,
    plain,
    row,
    text,
    unbroken,
    type Item,
    type Part,
} from './parts';
import { Window, type Screen } from './window';

const chooseHints: Screen['hints'] = [
    ['↑↓', 'choose'],
    ['Enter', 'continue'],
    ['Esc', 'back'],
];

/** The full screen, for a person in a terminal. */
export class TerminalUi implements Ui {
    /** What stays in the terminal after the full screen is gone. */
    readonly #afterwards = new PlainUi();
    #title = '';
    #note = '';
    #steps: { name: string; took: number | null }[] = [];
    #startedAt = 0;
    #amount: { done: number; total?: number } | null = null;
    #warnings: string[] = [];

    private constructor(
        private readonly window: Window,
        private readonly interrupt: Interrupt,
    ) {}

    static async open(interrupt: Interrupt): Promise<TerminalUi> {
        const window = await Window.open(() => interrupt.trigger('SIGINT'));
        return new TerminalUi(window, interrupt);
    }

    close(): void {
        this.window.close();
    }

    // questions

    async chooseCommand(overview: Overview): Promise<CommandName> {
        const { install, problem, isRunning, backups } = overview;
        let size: string = install ? 'measuring…' : '';
        overview.size.then((bytes) => {
            size = bytes === null ? 'unknown' : formatSize(bytes);
        });

        const last = backups[0];
        const choices: (Item & { value: CommandName })[] = [
            ...(install
                ? [
                      {
                          value: 'backup' as const,
                          label: 'Back up',
                          detail: 'Save everything to a file in backups/',
                      },
                  ]
                : []),
            {
                value: 'restore',
                label: 'Restore',
                detail: last
                    ? `${install ? 'Replace this Appwrite with' : 'Bring Appwrite back from'} one of ${plural(backups.length, 'backup')}`
                    : 'Needs a backup in backups/',
            },
            {
                value: 'share',
                label: 'Share',
                detail: 'Send an encrypted backup through a temporary link',
            },
        ];
        return this.#choose(
            'Appwrite backup and restore',
            choices,
            (items) => [
                ...(install
                    ? [
                          text(
                              bold(`Appwrite ${install.version}`),
                              plain(isRunning ? ' is running' : ' is stopped'),
                          ),
                          gap(),
                          ...facts([
                              [
                                  'Databases',
                                  install.databases
                                      .map(({ engine }) => engine.name)
                                      .join(', '),
                              ],
                              [
                                  'Data',
                                  `${size} in ${plural(install.volumes.length, 'volume')}`,
                              ],
                              ['Last backup', describeLast(last)],
                          ]),
                      ]
                    : [
                          text(
                              bold(
                                  problem
                                      ? 'This Appwrite can’t be backed up'
                                      : 'There’s no Appwrite in this folder',
                              ),
                          ),
                          text(
                              dim(
                                  problem ??
                                      'You can restore one here, or run abr next to the appwrite folder.',
                              ),
                          ),
                      ]),
                gap(2),
                ...items,
            ],
            [
                ['↑↓', 'choose'],
                ['Enter', 'continue'],
                ['Esc', 'quit'],
            ],
        );
    }

    chooseBackupType(types: BackupType[]): Promise<BackupType> {
        return this.#choose(
            'Backup',
            types.map((type) => ({
                value: type,
                label: type.name,
                detail: type.downtime,
            })),
            (items, selected) => [
                text(bold('Choose a backup type')),
                gap(),
                ...items,
                gap(),
                text(plain(selected.explanation)),
            ],
        );
    }

    chooseEncryption(): Promise<boolean> {
        const known = Boolean(process.env.ABR_GPG_PASSPHRASE);
        return this.#choose(
            'Backup',
            [
                {
                    value: true,
                    label: 'Encrypt',
                    detail: known
                        ? 'With the passphrase from ABR_GPG_PASSPHRASE'
                        : 'With a passphrase. Only these backups can be shared.',
                },
                {
                    value: false,
                    label: 'Don’t encrypt',
                    detail: 'Anyone with the file can read your data and keys.',
                },
            ],
            (items) => [text(bold('Encrypt the backup?')), gap(), ...items],
        );
    }

    async askPassphrase(
        purpose: 'encrypt' | 'open',
        problem?: string,
    ): Promise<string> {
        for (;;) {
            const passphrase = await this.#type(
                purpose === 'encrypt' ? 'Backup' : 'Restore',
                [
                    text(
                        bold(
                            purpose === 'encrypt'
                                ? 'Choose a passphrase'
                                : 'This backup is encrypted',
                        ),
                    ),
                    text(
                        dim(
                            purpose === 'encrypt'
                                ? 'Without it nobody can open the backup, not even you. Keep it in a safe place.'
                                : 'Enter the passphrase it was made with.',
                        ),
                    ),
                ],
                'Passphrase',
                { hidden: true, check: passphraseProblem, problem },
            );
            if (purpose === 'open') return passphrase;

            const repeated = await this.#type(
                'Backup',
                [
                    text(bold('Enter it once more')),
                    text(dim('So that a typo doesn’t lock you out.')),
                ],
                'Passphrase',
                { hidden: true, check: () => null },
            );
            if (repeated === passphrase) return passphrase;
            problem = 'The two didn’t match. Try again.';
        }
    }

    chooseBackup(
        backups: BackupFile[],
        purpose: 'restore' | 'share',
    ): Promise<BackupFile> {
        const lockText = (backup: BackupFile) =>
            purpose === 'share' || !backup.encrypted ? '' : 'encrypted';
        return this.#choose(
            purpose === 'restore' ? 'Restore' : 'Share',
            backups.map((backup) => ({
                value: backup,
                label: backup.createdAt
                    ? formatTime(backup.createdAt)
                    : backup.name,
                detail: [
                    formatSize(backup.size).padEnd(9),
                    (backup.createdAt ? ago(backup.createdAt) : '').padEnd(15),
                    lockText(backup),
                ].join('  '),
            })),
            (items, { name }) => [
                text(bold('Which backup?')),
                gap(),
                ...items,
                gap(),
                unbroken(dim(name)),
            ],
        );
    }

    confirmSpace({ need, free }: SpaceProblem): Promise<boolean> {
        return this.#choose(
            this.#title,
            [
                {
                    value: false,
                    label: 'Stop',
                    detail: 'Free some space first',
                },
                {
                    value: true,
                    label: 'Go ahead',
                    detail: 'A full disk can stop Appwrite from saving data',
                },
            ],
            (items) => [
                text(bold('The backup may not fit')),
                text(
                    plain(
                        `It needs up to ${formatSize(need)}, but only ${formatSize(free)} are free. Compressed, it may still fit.`,
                    ),
                ),
                gap(),
                ...items,
            ],
        );
    }

    async confirmRestore(plan: RestorePlan): Promise<boolean> {
        const word = 'restore';
        const { file, removal } = plan;
        const lost = lostForGood(plan);
        const isEmpty = !removal.containers.length && !removal.volumes.length;
        await this.#type(
            'Restore',
            [
                text(
                    bold(
                        isEmpty
                            ? 'The backup is fine, and nothing is in its way'
                            : 'This replaces the Appwrite on this server',
                    ),
                ),
                text(
                    dim(
                        `with the backup from ${file.createdAt ? formatTime(file.createdAt) : file.name}. It can’t be undone.`,
                    ),
                ),
                gap(),
                ...facts(removalFacts(plan)),
                ...(lost ? warning(lost) : []),
            ],
            `Type "${word}" to go ahead`,
            {
                hidden: false,
                check: (value) =>
                    value.trim().toLowerCase() === word
                        ? null
                        : `That’s not the word "${word}". Press Esc to go back.`,
            },
        );
        return true;
    }

    // progress

    begin(title: string, note = ''): void {
        this.#title = title;
        this.#note = note;
        this.#steps = [];
        this.#warnings = [];
    }

    plan(steps: string[]): void {
        // steps that are done stay, e.g. measuring before a backup.
        this.#finishStep();
        this.#steps = [
            ...this.#steps.filter(({ took }) => took !== null),
            ...steps.map((name) => ({ name, took: null })),
        ];
        this.window.show({
            title: this.#title,
            parts: () => this.#progressParts(),
            hints: [['Ctrl+C', 'stop']],
        });
    }

    next(): void {
        this.#finishStep();
        this.#startedAt = Date.now();
        this.#amount = null;
        this.window.redraw();
    }

    amount(done: number, total?: number): void {
        this.#amount = { done, total };
    }

    warn(message: string): void {
        this.#warnings.push(message);
        this.window.redraw();
        // the last words before a forced exit.
        if (this.window.renderer.isDestroyed) this.#afterwards.warn(message);
    }

    #finishStep(): void {
        const current = this.#steps.find(({ took }) => took === null);
        if (current && this.#startedAt) {
            current.took = Date.now() - this.#startedAt;
        }
        this.#startedAt = 0;
    }

    #progressParts(): Part[] {
        const current = this.#steps.find(({ took }) => took === null);
        const steps = this.#steps.flatMap(({ name, took }, i) => {
            const isCurrent = name === current?.name && this.#startedAt > 0;
            const elapsed = isCurrent ? Date.now() - this.#startedAt : took;
            const mark = took !== null ? '✓' : isCurrent ? '▌' : ' ';
            const line = row([
                { width: 2, part: text(isCurrent ? accent(mark) : dim(mark)) },
                {
                    part: text(
                        isCurrent
                            ? bold(name)
                            : took === null
                              ? dim(name)
                              : plain(name),
                    ),
                },
                {
                    width: 12,
                    part: text(
                        dim(
                            (elapsed === null || elapsed < 1000
                                ? ''
                                : formatDuration(elapsed)
                            ).padStart(12),
                        ),
                    ),
                },
            ]);
            return isCurrent && this.#amount
                ? [
                      line,
                      ...this.#amountParts(this.#amount),
                      ...(i < this.#steps.length - 1 ? [gap()] : []),
                  ]
                : [line];
        });
        return [
            ...(this.#note ? [text(plain(this.#note)), gap()] : []),
            ...steps,
            ...this.#warningParts(),
        ];
    }

    #amountParts({ done, total }: { done: number; total?: number }): Part[] {
        const share = total ? Math.min(1, done / total) : 0;
        const left = timeLeft(Date.now() - this.#startedAt, share);
        const indent = (part: Part) =>
            row([{ width: 2, part: gap() }, { part }]);
        return [
            ...(total ? [indent(bar(share, this.window.width - 2))] : []),
            indent(
                text(
                    ...(total
                        ? [bold(`${Math.floor(share * 100)}%`), plain('   ')]
                        : []),
                    plain(amountText(done, total)),
                    dim(left && `   ${left}`),
                ),
            ),
        ];
    }

    #warningParts(): Part[] {
        // the newest ones, a small terminal has no room for more.
        return this.#warnings.slice(-3).flatMap(warning);
    }

    // sharing

    showShare(share: Share): void {
        const { file } = share;
        const page = linkTo(file, 'page');
        let copied = '';
        const copy = (what: string, value: string) => {
            copied = this.window.renderer.copyToClipboardOSC52(value)
                ? `Copied the ${what}.`
                : 'This terminal doesn’t let ABR copy. Select the text instead.';
        };
        this.window.show({
            title: 'Share',
            parts: () => [
                text(
                    bold(
                        file.expired
                            ? 'The link expired'
                            : `The link works for ${formatCountdown(file.deadline - Date.now())}`,
                    ),
                ),
                text(
                    dim(
                        file.expired
                            ? 'Running downloads may finish, new ones are refused.'
                            : 'It may take a minute until it opens everywhere.',
                    ),
                ),
                gap(),
                ...facts([
                    ['File', `${file.name}, ${formatSize(file.size)}`],
                    ['Link', unbroken(bold(page))],
                    ['User', shareUser],
                    ['Password', unbroken(bold(file.password))],
                    ['SHA-256', unbroken(plain(file.sha256))],
                ]),
                gap(),
                text(
                    plain(
                        'Send the password and the passphrase separately from the link.',
                    ),
                ),
                gap(),
                ...downloadParts(share.downloads, file.size),
                ...(copied ? [gap(), text(accent(copied))] : []),
            ],
            hints: [
                ['l', 'copy link'],
                ['p', 'password'],
                ['c', 'curl command'],
                ['Ctrl+C', 'stop sharing'],
            ],
            onKey: ({ name }) => {
                if (name === 'l') copy('link', page);
                if (name === 'p') copy('password', file.password);
                if (name === 'c') copy('curl command', curlCommand(file));
            },
        });
    }

    downloadChanged(): void {
        this.window.redraw();
    }

    // endings

    async showReport(report: Report): Promise<void> {
        const warnings = this.#warnings;
        await this.#acknowledge([
            text(accent('✓ '), bold(report.title)),
            gap(),
            ...facts(report.facts),
            ...report.notes.flatMap((note) => [gap(), text(plain(note))]),
            ...this.#warningParts(),
        ]);
        this.close();
        // the full screen is gone now, but the file's name & the warnings are still needed.
        warnings.forEach((message) => this.#afterwards.warn(message));
        await this.#afterwards.showReport(report);
    }

    async showError(error: unknown): Promise<void> {
        const { message, nextStep } = describe(error);
        if (!this.window.renderer.isDestroyed) {
            await this.#acknowledge([
                text(accent('× '), bold('That didn’t work')),
                gap(),
                text(plain(message)),
                ...(nextStep
                    ? [gap(), text(dim('What to do')), text(plain(nextStep))]
                    : []),
                ...this.#warningParts(),
            ]);
        }
        this.close();
        this.#warnings.forEach((message) => this.#afterwards.warn(message));
        await this.#afterwards.showError(error);
    }

    /** Shows a last screen until a key is pressed, or a signal says that nobody is there. */
    async #acknowledge(parts: Part[]): Promise<void> {
        if (this.interrupt.signal.aborted) return;
        await this.#ask<void>((done) => ({
            title: this.#title,
            parts: () => parts,
            hints: [['Enter', 'close']],
            onKey: ({ name }) => {
                if (['return', 'escape', 'q'].includes(name)) done();
            },
        })).catch((error: unknown) => {
            if (!(error instanceof Interrupted)) throw error;
        });
    }

    // the kinds of questions

    /** Shows a screen until it's answered. Ctrl+C & signals end the question too. */
    #ask<T>(
        screen: (done: (answer: T) => void, cancel: () => void) => Screen,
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
                screen(
                    (answer) => end(() => resolve(answer)),
                    () => end(() => reject(new Cancelled())),
                ),
            );
        });
    }

    #choose<T>(
        title: string,
        choices: (Item & { value: T })[],
        parts: (items: Part[], selected: T) => Part[],
        hints = chooseHints,
    ): Promise<T> {
        let selected = 0;
        const move = (by: number) => {
            selected = Math.min(choices.length - 1, Math.max(0, selected + by));
        };
        const value = () => (choices[selected] as Item & { value: T }).value;
        return this.#ask<T>((done, cancel) => ({
            title,
            hints,
            parts: () =>
                parts(
                    // room for the title, the question, the text below & the keys.
                    list(
                        choices,
                        selected,
                        Math.max(4, this.window.height - 13),
                    ),
                    value(),
                ),
            onKey({ name }: KeyEvent) {
                if (name === 'up' || name === 'k') move(-1);
                if (name === 'down' || name === 'j') move(1);
                if (name === 'pageup') move(-10);
                if (name === 'pagedown') move(10);
                if (name === 'return') done(value());
                if (name === 'escape') cancel();
            },
        }));
    }

    #type(
        title: string,
        above: Part[],
        label: string,
        options: {
            hidden: boolean;
            /** What's wrong with the text, `null` if it's fine. */
            check: (value: string) => string | null;
            problem?: string | undefined;
        },
    ): Promise<string> {
        let value = '';
        let problem = options.problem ?? null;
        return this.#ask<string>((done, cancel) => ({
            title,
            hints: [
                ['Enter', 'continue'],
                ['Esc', 'back'],
            ],
            parts: () => [
                ...above,
                gap(),
                row([
                    { width: 2, part: text(accent('▌')) },
                    { width: label.length + 3, part: text(plain(label)) },
                    {
                        part: unbroken(
                            bold(
                                options.hidden
                                    ? '•'.repeat([...value].length)
                                    : value,
                            ),
                            accent('▏'),
                        ),
                    },
                ]),
                ...(problem ? [gap(), text(accent('! '), plain(problem))] : []),
            ],
            onKey({ name, ctrl }: KeyEvent) {
                if (name === 'escape') cancel();
                if (name === 'backspace') {
                    value = [...value].slice(0, -1).join('');
                }
                if (ctrl && name === 'u') value = '';
                if (name === 'return') {
                    problem = options.check(value);
                    if (!problem) done(value);
                }
            },
            onText(typed) {
                value += typed;
                problem = null;
            },
        }));
    }
}

function warning(message: string): Part[] {
    return [
        gap(),
        row([
            { width: 2, part: text(accent('!')) },
            { part: text(plain(message)) },
        ]),
    ];
}

function describeLast(backup: BackupFile | undefined): string {
    if (!backup) return 'none in this folder';
    const { createdAt, size, encrypted } = backup;
    return [
        createdAt ? ago(createdAt) : backup.name,
        formatSize(size),
        encrypted ? 'encrypted' : 'not encrypted',
    ].join(', ');
}

function downloadParts(downloads: Download[], size: number): Part[] {
    if (downloads.length === 0) return [text(dim('No downloads yet'))];
    return downloads.slice(-4).map((download) => {
        const { from, state } = download;
        return row([
            { width: 2, part: text(accent(state === 'running' ? '▌' : ' ')) },
            { width: 22, part: text(plain(from)) },
            {
                part: text(
                    state === 'running'
                        ? plain(
                              `${Math.floor((download.sent() / size) * 100)}%   ${amountText(download.sent(), size)}`,
                          )
                        : dim(state === 'finished' ? 'finished' : 'stopped'),
                ),
            },
        ]);
    });
}
