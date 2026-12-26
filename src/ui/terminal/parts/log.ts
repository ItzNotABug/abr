import type { Job, LogEntry } from '../../job';
import { below, wrap, type Canvas, type Rect } from '../canvas';
import { drawNote } from './facts';

/** The last lines in a panel. Warnings have their own place on the screen. */
export function drawLastLog(
    canvas: Canvas,
    rect: Rect,
    entries: LogEntry[],
): void {
    const inner = canvas.panel(rect, 'Log');
    // it's text only, so it needs no empty row on top.
    const height = rect.height - 2;
    entries
        .filter(({ isWarning }) => !isWarning)
        .slice(-height)
        .forEach(({ at, text }, i) => {
            const y = rect.y + 1 + i;
            canvas.text(inner.x, y, at.toLocaleTimeString('en-GB'), {
                color: 'muted',
            });
            canvas.text(inner.x + 10, y, text, {
                color: 'soft',
                max: inner.width - 10,
            });
        });
}

/** Everything that happened, the newest at the end. */
export function drawWholeLog(
    canvas: Canvas,
    rect: Rect,
    log: LogEntry[],
): void {
    const inner = canvas.panel(rect, 'Log');
    const lines = log.flatMap(({ at, text, isWarning }) =>
        wrap(isWarning ? `! ${text}` : text, inner.width - 10).map(
            (line, i) => ({
                time: i ? '' : at.toLocaleTimeString('en-GB'),
                line,
                isWarning,
            }),
        ),
    );
    lines.slice(-inner.height).forEach(({ time, line, isWarning }, i) => {
        canvas.text(inner.x, inner.y + i, time, { color: 'muted' });
        canvas.text(inner.x + 10, inner.y + i, line, {
            color: isWarning ? 'warn' : 'soft',
        });
    });
}

/** The newest warnings in full, above everything that moves. Returns the row after them. */
export function drawWarnings(
    canvas: Canvas,
    rect: Rect,
    { log }: Job,
    most: number,
): number {
    const warnings = log.filter(({ isWarning }) => isWarning).slice(-most);
    const y = warnings.reduce(
        (row, { text }) => drawNote(canvas, below(rect, row), '!', text),
        rect.y,
    );
    return y > rect.y && canvas.size !== 'small' ? y + 1 : y;
}
