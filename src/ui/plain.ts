import { backupTypes, type BackupType } from '../backup/types';
import type { SpaceProblem } from '../backup/space';
import { describe, UsageError } from '../errors';
import { formatDuration, formatSize, formatTime } from '../format';
import type { RestorePlan } from '../restore/restore';
import { curlCommand, linkTo, shareUser } from '../share/link';
import type { Download } from '../share/server';
import type { Share } from '../share/share';
import { amountText, lostForGood, removalFacts } from './text';
import type { Report, Ui } from './ui';

/** Lines of text for scripts, cron & pipes. Nobody can answer, so every question names the option that does. */
export class PlainUi implements Ui {
    #steps: string[] = [];
    #current = 0;
    #startedAt = 0;
    #percent = 0;

    async chooseCommand(): Promise<never> {
        throw new UsageError(
            'Say what to do: abr backup, abr restore or abr share.',
        );
    }

    async chooseBackupType(): Promise<never> {
        const ids = backupTypes.map(({ id }: BackupType) => id).join(', ');
        throw new UsageError(
            'Without a terminal, ABR can’t ask for the type of backup.',
            `Add --type with one of ${ids}.`,
        );
    }

    async chooseEncryption(): Promise<boolean> {
        if (process.env.ABR_GPG_PASSPHRASE) {
            this.warn(
                'ABR_GPG_PASSPHRASE is set, but backups are only encrypted with --encrypt.',
            );
        }
        return false;
    }

    async askPassphrase(
        _purpose: 'encrypt' | 'open',
        problem?: string,
    ): Promise<never> {
        throw new UsageError(
            problem ?? 'Without a terminal, ABR can’t ask for the passphrase.',
            'Set it in ABR_GPG_PASSPHRASE.',
        );
    }

    async chooseBackup(): Promise<never> {
        throw new UsageError(
            'Without a terminal, ABR can’t ask for the backup.',
            'Add --file with its name.',
        );
    }

    async confirmSpace({ need, free }: SpaceProblem): Promise<never> {
        throw new UsageError(
            `The backup may need ${formatSize(need)}, but only ${formatSize(free)} are free.`,
            'Free some space, or add --yes to try it anyway. Compressed, it may still fit.',
        );
    }

    async confirmRestore(plan: RestorePlan): Promise<never> {
        this.#facts(removalFacts(plan));
        const lost = lostForGood(plan);
        if (lost) this.warn(lost);
        throw new UsageError(
            'Without a terminal, ABR can’t ask whether to replace Appwrite.',
            'Add --yes if you want that.',
        );
    }

    begin(title: string): void {
        print(title);
    }

    plan(steps: string[]): void {
        this.#steps = steps;
        this.#current = 0;
    }

    next(): void {
        this.#finishStep();
        this.#startedAt = Date.now();
        this.#percent = 0;
        print(this.#steps[this.#current] ?? '');
        this.#current++;
    }

    /** A line every tenth is enough for a log. */
    amount(done: number, total?: number): void {
        if (!total) return;
        const percent = Math.floor((done / total) * 10) * 10;
        if (percent <= this.#percent || percent >= 100) return;
        this.#percent = percent;
        print(`  ${percent}%, ${amountText(done, total)}`);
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

    async showReport({ title, facts, notes }: Report): Promise<void> {
        this.#finishStep();
        print(`\n${title}`);
        this.#facts(facts);
        notes.forEach((note) => print(note));
    }

    async showError(error: unknown): Promise<void> {
        const { message, nextStep } = describe(error);
        console.error(`Error: ${message}`);
        if (nextStep) console.error(nextStep);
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
