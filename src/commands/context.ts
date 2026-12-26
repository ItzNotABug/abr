import type { Interrupt } from '../interrupt';
import type { Ui } from '../ui/ui';

export interface Context {
    ui: Ui;
    interrupt: Interrupt;
}
