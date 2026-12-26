import type { BackupFile } from '../../archive/library';
import { sum } from '../../backup/backup';
import type { Disk } from '../../docker/disk';
import { formatShortTime, formatSize } from '../../format';
import { ago, volumeLabel } from '../text';
import {
    below,
    wrap,
    type Area,
    type Canvas,
    type Rect,
    type TextStyle,
} from './canvas';
import type { Choice } from './choice';
import { drawMap, volumeColor } from './map';
import type { Color } from './theme';
import { drawKey } from './window';

/** What several screens draw inside of their panels. */

export interface Fact {
    label: string;
    value: string;
    color?: Color;
}

const labelWidth = 12;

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
    return sum(
        facts.map(({ value }) => wrap(value, width - labelWidth).length),
    );
}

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

/** Backups with their time, age & size. */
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
    canvas.graph({ x, y, width: daysShown, height }, sizes, 'other');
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
 * @param before the last backup, to show what grew.
 */
export function drawVolumes(
    canvas: Canvas,
    { x, y, width, height }: Rect,
    volumes: string[],
    sizes: Map<string, number> | null,
    before?: BackupFile,
): void {
    const size = (volume: string) => sizes?.get(volume) ?? 0;
    const sorted = [...volumes].sort((a, b) => size(b) - size(a));
    const old = canvas.size === 'large' ? before?.details?.volumes : undefined;
    if (sizes && old && before?.createdAt) {
        const day = formatShortTime(before.createdAt).split(',')[0]?.trim();
        // in the empty row on top.
        canvas.textRight(x + width, y - 1, `since ${day}`, { color: 'muted' });
    }
    const alone = sorted.slice(0, sorted.length > height ? height - 1 : height);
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
        const then = old?.[volume];
        if (!sizes || then === undefined) return;
        const change = size(volume) - then;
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
}

/** How full the disk is, & what's added to it. */
export function drawDisk(
    canvas: Canvas,
    { x, y, width }: Area,
    { free, size }: Disk,
    { added, isTight, text }: { added: number; isTight: boolean; text: string },
): void {
    const isLarge = canvas.size === 'large';
    const height = isLarge ? 2 : 1;
    const bar = Math.min(width - labelWidth, isLarge ? 60 : 40);
    canvas.text(x, y, 'Disk', { color: 'muted' });
    const used = Math.floor(((size - free) / size) * bar);
    // at least a cell, so that it shows.
    const more = added ? Math.max(1, Math.round((added / size) * bar)) : 0;
    for (let row = y; row < y + height; row++) {
        canvas.bar(
            x + labelWidth,
            row,
            bar,
            (used + more) / bar,
            isTight ? 'warnArea' : 'accentArea',
        );
        canvas.bar(x + labelWidth, row, used, 1, 'other');
    }
    canvas.text(x + labelWidth, y + height, text, {
        color: isTight ? 'warn' : 'soft',
        max: width - labelWidth,
    });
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
