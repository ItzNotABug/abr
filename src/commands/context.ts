import { UsageError } from '../errors';
import type { Interrupt } from '../interrupt';
import type { Ui } from '../ui/ui';

/** What every command works with. */
export interface Context {
    ui: Ui;
    interrupt: Interrupt;
}

/** What's wrong with a passphrase, `null` if it's fine. */
export function passphraseProblem(passphrase: string): string | null {
    if (!passphrase) return 'Enter a passphrase.';
    // GPG reads up to the first line break & tools may trim the ends: such a backup could never be opened.
    if (/[\r\n]/.test(passphrase)) return 'It can’t have line breaks.';
    if (passphrase.trim() !== passphrase) {
        return 'It can’t start or end with a space.';
    }
    return null;
}

/** The passphrase from `ABR_GPG_PASSPHRASE`, `null` if it isn't set. Fails if it's unusable. */
export function passphraseVariable(): string | null {
    const passphrase = process.env.ABR_GPG_PASSPHRASE;
    if (!passphrase) return null;
    const problem = passphraseProblem(passphrase);
    if (problem) {
        throw new UsageError(`ABR_GPG_PASSPHRASE can’t be used. ${problem}`);
    }
    return passphrase;
}
