import type { Fact } from '../../text';
import {
    below,
    wrap,
    type Area,
    type Canvas,
    type Rect,
    type TextStyle,
} from '../canvas';

/** The columns of the labels, with the space after them. */
export const labelWidth = 12;

/** Labels with their values, which may need several rows. Returns the row after them. */
export function drawFacts(canvas: Canvas, rect: Rect, facts: Fact[]): number {
    const { x, y, width, height } = rect;
    let row = y;
    for (const { label, value, color = 'soft' } of facts) {
        if (row >= y + height) break;
        canvas.text(x, row, label, { color: 'muted' });
        row = canvas.paragraph(
            {
                ...below(rect, row),
                x: x + labelWidth,
                width: width - labelWidth,
            },
            value,
            { color },
        );
    }
    return row;
}

/** The rows that {@link drawFacts} needs. */
export function countRows(facts: Fact[], width: number): number {
    return Math.sumPrecise(
        facts.map(({ value }) => wrap(value, width - labelWidth).length),
    );
}

/** A line with a mark, over as many rows as it needs. Returns the row after it. */
export function drawNote(
    canvas: Canvas,
    { x, y, width, height }: Area,
    mark: '✓' | '!' | '×',
    text: string,
    style: TextStyle = {},
): number {
    canvas.text(x, y, mark, { color: mark === '✓' ? 'good' : 'warn' });
    return canvas.paragraph(
        { x: x + 2, y, width: width - 2, height },
        text,
        style,
    );
}
