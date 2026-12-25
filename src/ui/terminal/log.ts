import { wrap, type Canvas, type Rect } from './canvas';
import type { LogEntry } from './job';

/** The last lines in a panel. A warning stays on top, the rest goes by. */
export function drawLastLog(
    canvas: Canvas,
    rect: Rect,
    entries: LogEntry[],
): void {
    const inner = canvas.panel(rect, 'Log');
    // it's text only, so it needs no empty row on top.
    const height = rect.height - 2;
    const warning = entries.findLast(({ isWarning }) => isWarning);
    const others = entries.filter(({ isWarning }) => !isWarning);
    const shown = [
        ...(warning ? [warning] : []),
        ...others.slice(warning ? 1 - height : -height),
    ];
    shown.forEach((entry, i) =>
        drawLogEntry(canvas, { ...inner, y: rect.y + 1 + i }, entry),
    );
}

function drawLogEntry(
    canvas: Canvas,
    { x, y, width }: { x: number; y: number; width: number },
    { at, text, isWarning }: LogEntry,
): void {
    canvas.text(x, y, at.toLocaleTimeString('en-GB'), { color: 'muted' });
    canvas.text(x + 10, y, isWarning ? `! ${text}` : text, {
        color: isWarning ? 'warn' : 'soft',
        max: width - 10,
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
