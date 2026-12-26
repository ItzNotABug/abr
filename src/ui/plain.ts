import { sum } from '../backup/backup';
import { backupTypes } from '../backup/types';
import type { Shortage } from '../docker/disk';
import { describe, UsageError } from '../errors';
import { formatDuration, formatSize, formatTime } from '../format';
import type { RestorePlan } from '../restore/restore';
import { curlCommand, linkTo, shareUser } from '../share/link';
import type { Download } from '../share/server';
import type { Share } from '../share/share';
import { changeFacts, restoreFacts } from './text';
import type {
    BackupChoice,
    CommandName,
    PassphrasePurpose,
    Report,
    Ui,
} from './ui';

/** Lines of text for scripts, cron & pipes. Nobody can answer, so every question names the option that does. */
export class PlainUi implements Ui {
    #command: CommandName | null = null;
    #steps: string[] = [];
    #current = 0;
    #startedAt = 0;
    #percent = 0;
    #total = 0;
    readonly #moved = new Map<string, number>();
    /** Then the bytes of the whole job aren't known. */
    #hasEstimates = false;

    async chooseCommand(): Promise<never> {
        throw new UsageError(
            'Say what to do: abr backup, abr schedule, abr restore or abr share.',
        );
    }

    async chooseBackup({
        type,
        encrypt,
    }: Partial<BackupChoice>): Promise<BackupChoice> {
        if (!type) {
            throw new UsageError(
                'Without a terminal, ABR can’t ask for the type of backup.',
                `Add --type with one of ${backupTypes.map(({ id }) => id).join(', ')}.`,
            );
        }
        if (encrypt === undefined && process.env.ABR_GPG_PASSPHRASE) {
            this.warn(
                'ABR_GPG_PASSPHRASE is set, but backups are only encrypted with --encrypt.',
            );
        }
        return { type, encrypt: encrypt ?? false };
    }

    async chooseSchedule(): Promise<never> {
        throw new UsageError(
            'Without a terminal, ABR can’t ask when to back up.',
            'Add --daily with a time, e.g. --daily 03:00, or --off.',
        );
    }

    async askPassphrase(
        _purpose: PassphrasePurpose,
        problem?: string,
    ): Promise<never> {
        throw new UsageError(
            problem ?? 'Without a terminal, ABR can’t ask for the passphrase.',
            'Set it in ABR_GPG_PASSPHRASE.',
        );
    }

    async chooseFile(): Promise<never> {
        throw new UsageError(
            'Without a terminal, ABR can’t ask for the backup.',
            'Add --file with its name.',
        );
    }

    async confirmSpace({ need, free }: Shortage): Promise<never> {
        throw new UsageError(
            `The backup may need ${formatSize(need)}, but only ${formatSize(free)} are free.`,
            'Free some space. Or run "abr backup --yes": compressed, it may still fit.',
        );
    }

    async confirmRestore(plan: RestorePlan): Promise<never> {
        const facts = [...restoreFacts(plan), ...changeFacts(plan)];
        this.#facts(facts.map(({ label, value }) => [label, value]));
        throw new UsageError(
            'Without a terminal, ABR can’t ask whether to replace Appwrite.',
            'Add --yes if you want that.',
        );
    }

    begin(command: CommandName): void {
        this.#finishStep();
        // a restore begins twice: with the check, & after the question.
        if (command === this.#command) return;
        this.#command = command;
        print(command.charAt(0).toUpperCase() + command.slice(1));
    }

    plan(steps: string[]): void {
        this.#steps = steps;
        this.#current = 0;
        this.#percent = 0;
    }

    next(): void {
        this.#finishStep();
        this.#startedAt = Date.now();
        print(this.#steps[this.#current] ?? '');
        this.#current++;
    }

    volumes(sizes: Map<string, number>, estimated: Set<string>): void {
        this.#moved.clear();
        this.#hasEstimates = estimated.size > 0;
        this.#total = sum(sizes.values());
    }

    moved(volume: string, bytes: number): void {
        this.#moved.set(volume, bytes);
        this.amount(sum(this.#moved.values()), this.#total);
    }

    // the steps say it already.
    appwrite(): void {}

    /** A line every tenth is enough for a log. */
    amount(done: number, total: number): void {
        const percent = Math.floor((done / total) * 10) * 10;
        if (percent <= this.#percent || percent >= 100) return;
        this.#percent = percent;
        const bytes = `, ${formatSize(done)} of ${formatSize(total)}`;
        print(`  ${percent}%${this.#hasEstimates ? '' : bytes}`);
    }

    warn(message: string): void {
        console.error(`Warning: ${message}`);
    }

    showShare({ file }: Share): void {
        this.#finishStep();
        print(`\nShared until ${formatTime(new Date(file.deadline))}`);
        this.#facts([
            ['File', `${file.name}, ${formatSize(file.size)}`],
            ['Link', linkTo(file, 'page')],
            ['User', shareUser],
            ['Password', file.password],
            ['SHA-256', file.sha256],
            ['curl', curlCommand(file)],
        ]);
        print('The link may take a minute to work. Press Ctrl+C to stop.');
    }

    downloadChanged({ from, state }: Download): void {
        print(
            `Download by ${from} ${state === 'running' ? 'started' : state}.`,
        );
    }

    async showReport({ title, facts, notes, command }: Report): Promise<void> {
        this.#finishStep();
        print(`\n${title}`);
        this.#facts(facts);
        notes.forEach((note) => print(note));
        if (command) print(`${command.purpose}\n${command.line}`);
    }

    async showError(error: unknown): Promise<false> {
        const { message, nextStep } = describe(error);
        console.error(`Error: ${message}`);
        if (nextStep) console.error(nextStep);
        return false;
    }

    close(): void {}

    /** Says how long the last step took, if that's worth a line. */
    #finishStep(): void {
        const took = Date.now() - this.#startedAt;
        if (this.#startedAt && took >= 1000) {
            print(`  done in ${formatDuration(took)}`);
        }
        this.#startedAt = 0;
    }

    #facts(facts: [string, string][]): void {
        const width = Math.max(...facts.map(([label]) => label.length));
        for (const [label, value] of facts) {
            print(`  ${label.padEnd(width)}  ${value}`);
        }
    }
}

function print(line: string): void {
    console.log(line);
}
