import type { Interrupt } from '../interrupt';
import type { Ui } from '../ui/ui';

/** What every command works with. */
export interface Context {
    ui: Ui;
    interrupt: Interrupt;
}
