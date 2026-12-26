import type { Canvas, Rect } from '../canvas';
import type { Choice } from '../choice';
import type { Color } from '../theme';
import { drawKey } from './key';

export interface Option {
    label: string;
    detail: string;
    /** The key that does the same. */
    key?: string;
    /** What scripts call it. */
    id?: string;
    /** What it's set to, ←→ change it. */
    value?: string;
}

/** Options with a line of explanation each. Returns the row after them. */
export function drawOptions<T extends Option>(
    canvas: Canvas,
    { x, y, width }: Rect,
    choice: Choice<T>,
    { gap = 1, accent = 'accent' }: { gap?: number; accent?: Color } = {},
): number {
    let row = y;
    for (const option of choice.items) {
        const isSelected = option === choice.selected;
        const on: Color = isSelected ? 'selected' : 'base';
        if (isSelected) {
            canvas.fill({ x, y: row, width, height: 2 }, on);
            canvas.text(x, row, '▌', { on, color: accent });
            canvas.text(x, row + 1, '▌', { on, color: accent });
        }
        canvas.text(x + 2, row, option.label, { on, bold: isSelected });
        if (option.id) {
            canvas.textRight(x + width - 1, row, option.id, {
                on,
                color: 'muted',
            });
        }
        if (option.value) {
            const value = isSelected ? `‹ ${option.value} ›` : option.value;
            canvas.textRight(x + width - (isSelected ? 1 : 3), row, value, {
                on,
                bold: isSelected,
            });
        }
        if (option.key) drawKey(canvas, x + width - 4, row, option.key);
        canvas.text(x + 2, row + 1, option.detail, {
            on,
            color: isSelected ? 'soft' : 'muted',
            max: width - 3,
        });
        row += 2 + gap;
    }
    return row - gap;
}
