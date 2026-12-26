import type { KeyEvent } from '@opentui/core';
import { clamp } from './canvas';

/** A list with one selected item, moved by the arrow keys. */
export class Choice<T> {
    #index: number;

    constructor(
        /** At least one. */
        readonly items: readonly T[],
        selected?: T,
    ) {
        this.#index = selected ? items.indexOf(selected) : 0;
    }

    get selected(): T {
        return this.items[this.#index]!;
    }

    select(item: T): void {
        this.#moveTo(this.items.indexOf(item));
    }

    press({ name }: KeyEvent): void {
        const last = this.items.length - 1;
        if (name === 'up' || name === 'k') this.#moveTo(this.#index - 1);
        if (name === 'down' || name === 'j') this.#moveTo(this.#index + 1);
        if (name === 'pageup') this.#moveTo(this.#index - 10);
        if (name === 'pagedown') this.#moveTo(this.#index + 10);
        if (name === 'home') this.#moveTo(0);
        if (name === 'end') this.#moveTo(last);
    }

    /** The items around the selected one that fit into `rows`, and how many follow. */
    visible(rows: number): { items: readonly T[]; after: number } {
        const { length } = this.items;
        const start = clamp(
            this.#index - Math.floor(rows / 2),
            0,
            Math.max(0, length - rows),
        );
        return {
            items: this.items.slice(start, start + rows),
            after: Math.max(0, length - start - rows),
        };
    }

    #moveTo(index: number): void {
        this.#index = clamp(index, 0, this.items.length - 1);
    }
}
