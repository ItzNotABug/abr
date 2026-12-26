import type { BackupFile } from '../../../archive/backups';
import { ago, formatShortTime, formatSize } from '../../../format';
import type { Canvas, Rect, TextStyle } from '../canvas';
import type { Color } from '../theme';

/** Backups with their time, age and size. */
export function drawBackups(
    canvas: Canvas,
    { x, y, width, height }: Rect,
    backups: readonly BackupFile[],
    {
        selected,
        after = 0,
        made,
    }: {
        selected?: BackupFile;
        /** How many follow that aren't in the list. */
        after?: number;
        /** The one that was just made. */
        made?: BackupFile;
    } = {},
): void {
    const total = backups.length + after;
    // the last row says how many don't fit.
    const rows = total > height ? height - 1 : height;
    backups.slice(0, rows).forEach((backup, i) => {
        const row = y + i;
        const isSelected = backup === selected;
        const on: Color = isSelected ? 'selected' : 'base';
        if (isSelected) {
            canvas.fill({ x, y: row, width, height: 1 }, on);
            canvas.text(x, row, '▌', { on, color: 'accent' });
        }
        const style: TextStyle = {
            on,
            color: isSelected ? 'text' : 'soft',
            bold: isSelected,
        };
        const start = selected ? x + 2 : x;
        const end = x + width;
        const { createdAt, encrypted, name, size } = backup;
        // only marks the exception, as most are encrypted. Narrow lists show it instead of the age.
        const isWide = end - start >= 46;
        if (createdAt) {
            canvas.text(start, row, formatShortTime(createdAt), style);
        } else {
            canvas.text(start, row, name, { ...style, max: end - start - 20 });
        }
        if (backup.path === made?.path) {
            canvas.textRight(end - 8, row, '✓ new', { on, color: 'good' });
        } else if (createdAt && (encrypted || isWide)) {
            // sizes have up to 7 columns.
            canvas.textRight(end - 8, row, ago(createdAt), {
                on,
                color: 'muted',
            });
        }
        if (!encrypted) {
            const column = createdAt && isWide ? start + 14 : end - 8 - 11;
            canvas.text(column, row, 'unencrypted', { on, color: 'warn' });
        }
        canvas.textRight(end, row, formatSize(size), style);
    });
    if (total > rows) {
        canvas.text(x, y + rows, `${total - rows} more ↓`, { color: 'muted' });
    }
}

const daysShown = 28;

/** The size of the newest backup of each day, over the last four weeks. Shows gaps and how backups grow. */
export function drawSizes(
    canvas: Canvas,
    { x, y, height }: Pick<Rect, 'x' | 'y' | 'height'>,
    backups: readonly BackupFile[],
): void {
    const sizes = new Array<number>(daysShown).fill(0);
    // the newest come first, so they go over the older ones of a day.
    for (const { createdAt, size } of [...backups].reverse()) {
        const day = createdAt ? calendarDaysSince(createdAt) : -1;
        if (day in sizes) sizes[daysShown - 1 - day] = size;
    }
    canvas.graph({ x, y, width: daysShown, height }, sizes, 'other');
    sizes.forEach((size, i) => {
        if (!size) canvas.text(x + i, y + height - 1, '·', { color: 'muted' });
    });
}

/** A cell per day of the last four weeks, empty without a backup. */
export function drawHistory(
    canvas: Canvas,
    x: number,
    y: number,
    backups: readonly BackupFile[],
    selected?: BackupFile,
): void {
    const daysAgo = ({ createdAt }: BackupFile) =>
        createdAt ? calendarDaysSince(createdAt) : -1;
    const days = new Set(backups.map(daysAgo));
    for (let day = 0; day < daysShown; day++) {
        const has = days.has(day);
        canvas.text(x + daysShown - 1 - day, y, has ? '■' : '·', {
            color: has ? 'soft' : 'muted',
        });
    }
    const marked = selected ? daysAgo(selected) : -1;
    if (marked >= 0 && marked < daysShown) {
        canvas.text(x + daysShown - 1 - marked, y + 1, '▲', {
            color: 'accent',
        });
    }
}

/** What {@link drawHistory} covers, below it. */
export function drawHistoryAxis(canvas: Canvas, x: number, y: number): void {
    canvas.text(x, y, `${daysShown} days ago`, { color: 'muted' });
    canvas.textRight(x + daysShown, y, 'today', { color: 'muted' });
}

function calendarDaysSince(date: Date): number {
    const midnight = (time: Date) =>
        Date.UTC(time.getFullYear(), time.getMonth(), time.getDate());
    return Math.round(
        (midnight(new Date()) - midnight(date)) / (24 * 60 * 60 * 1000),
    );
}
