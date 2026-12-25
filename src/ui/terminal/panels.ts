import type { BackupFile } from '../../archive/library';
import { sum } from '../../backup/backup';
import { formatShortTime, formatSize } from '../../format';
import { ago, volumeLabel } from '../text';
import { type Canvas, type Rect, type TextStyle } from './canvas';
import type { Choice } from './choice';
import { drawMap, volumeColor } from './map';
import type { Color } from './theme';

/** What several screens draw inside of their panels. */

export interface Fact {
    label: string;
    value: string;
    color?: Color;
}

const labelWidth = 12;

/** Labels with their values, which may need several rows. Returns the row after them. */
export function drawFacts(
    canvas: Canvas,
    { x, y, width, height }: Rect,
    facts: Fact[],
): number {
    let row = y;
    for (const { label, value, color = 'soft' } of facts) {
        if (row >= y + height) break;
        canvas.text(x, row, label, { color: 'muted' });
        row = canvas.paragraph(
            { x: x + labelWidth, y: row, width: width - labelWidth },
            value,
            { color },
        );
    }
    return row;
}

export interface Option {
    label: string;
    detail: string;
    /** Something short on the right, e.g. its key. */
    right?: string;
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
        if (option.right) {
            canvas.textRight(x + width - 1, row, option.right, {
                on,
                color: 'muted',
            });
        }
        canvas.text(x + 2, row + 1, option.detail, {
            on,
            color: isSelected ? 'soft' : 'muted',
            max: width - 3,
        });
        row += 2 + gap;
    }
    return row - gap;
}

/** Backups with their time, age & size. */
export function drawBackups(
    canvas: Canvas,
    { x, y, width, height }: Rect,
    backups: readonly BackupFile[],
    { selected, after = 0 }: { selected?: BackupFile; after?: number } = {},
): void {
    const total = backups.length + after;
    // the last row tells about those that don't fit.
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
        // the exception, encryption is what one expects. Narrow lists have it instead of the age.
        const isWide = end - start >= 46;
        if (createdAt) {
            canvas.text(start, row, formatShortTime(createdAt), style);
        } else {
            canvas.text(start, row, name, { ...style, max: end - start - 20 });
        }
        if (createdAt && (encrypted || isWide)) {
            // sizes have up to 7 columns.
            canvas.textRight(end - 8, row, ago(createdAt), {
                on,
                color: 'muted',
            });
        }
        if (!encrypted) {
            const x = createdAt && isWide ? start + 14 : end - 8 - 11;
            canvas.text(x, row, 'unencrypted', { on, color: 'warn' });
        }
        canvas.textRight(end, row, formatSize(size), style);
    });
    if (total > rows) {
        canvas.text(x, y + rows, `${total - rows} more ↓`, { color: 'muted' });
    }
}

const daysShown = 28;

/** The size of the newest backup of each day, over the last four weeks. Shows gaps & how backups grow. */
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
    canvas.graph({ x, y, width: daysShown, height }, sizes, 'soft');
    sizes.forEach((size, i) => {
        if (!size) canvas.text(x + i, y + height - 1, '·', { color: 'muted' });
    });
}

/** A cell per day of the last four weeks. The gaps are the message. */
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

/**
 * The largest volumes with their sizes as lengths, the small ones together.
 *
 * @param sizes `null` while they're measured.
 * @param before the sizes in the last backup, to show what grew.
 */
export function drawVolumes(
    canvas: Canvas,
    { x, y, width, height }: Rect,
    volumes: string[],
    sizes: Map<string, number> | null,
    before?: Record<string, number>,
): void {
    const size = (volume: string) => sizes?.get(volume) ?? 0;
    const sorted = [...volumes].sort((a, b) => size(b) - size(a));
    // what the last column means goes below it.
    const showsGrowth = canvas.size === 'large' && sizes && before;
    const rows = showsGrowth ? height - 1 : height;
    const alone = sorted.slice(0, sorted.length > rows ? rows - 1 : rows);
    const rest = sorted.slice(alone.length);
    const total = sum(sorted.map(size)) || 1;
    const largest = size(sorted[0] ?? '') || 1;
    const growthWidth = canvas.size === 'large' ? 12 : 0;
    const barWidth = Math.min(width - 28 - growthWidth, 40);
    const draw = (row: number, label: string, bytes: number, color: Color) => {
        canvas.text(x, row, label, { max: 13 });
        if (!sizes) return;
        canvas.length(x + 14, row, barWidth, bytes / largest, color);
        const end = x + width;
        canvas.textRight(end - growthWidth - 5, row, formatSize(bytes));
        canvas.textRight(end - growthWidth, row, percentOf(bytes, total), {
            color: 'muted',
        });
    };
    alone.forEach((volume, i) => {
        draw(y + i, volumeLabel(volume), size(volume), volumeColor(volume));
        const old = before?.[volume];
        if (!growthWidth || !sizes || old === undefined) return;
        const change = size(volume) - old;
        // smaller changes are noise.
        if (Math.abs(change) < 1024 * 1024) return;
        canvas.textRight(
            x + width,
            y + i,
            `${change < 0 ? '−' : '+'}${formatSize(Math.abs(change))}`,
            { color: 'muted' },
        );
    });
    if (rest.length) {
        draw(
            y + alone.length,
            `${rest.length} more`,
            sum(rest.map(size)),
            'other',
        );
    }
    if (showsGrowth) {
        const below = y + alone.length + Math.sign(rest.length);
        canvas.textRight(x + width, below, 'since the last backup', {
            color: 'muted',
        });
    }
}

/** What a backup holds: a map, or a list in windows too small for one. */
export function drawContents(
    canvas: Canvas,
    rect: Rect,
    sizes: Map<string, number>,
): void {
    if (canvas.size === 'small') {
        drawVolumes(canvas, rect, [...sizes.keys()], sizes);
    } else {
        drawMap(canvas, rect, sizes);
    }
}

function percentOf(bytes: number, total: number): string {
    const percent = Math.round((bytes / total) * 100);
    return percent || !bytes ? `${percent}%` : '<1%';
}

/** A line with a mark, over as many rows as it needs. Returns the row after it. */
export function drawNote(
    canvas: Canvas,
    { x, y, width }: { x: number; y: number; width: number },
    mark: '✓' | '!' | '×',
    text: string,
    style: TextStyle = {},
): number {
    canvas.text(x, y, mark, { color: mark === '✓' ? 'good' : 'warn' });
    return canvas.paragraph({ x: x + 2, y, width: width - 2 }, text, style);
}
