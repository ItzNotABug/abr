import type { BackupFile } from '../../../archive/backups';
import { formatShortTime, formatSize } from '../../../format';
import { volumeLabel } from '../../text';
import type { Canvas, Rect } from '../canvas';
import type { Color } from '../theme';
import { drawMap, volumeColor } from './map';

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
    const total = Math.sumPrecise(sorted.map(size)) || 1;
    const largest = size(sorted[0] ?? '') || 1;
    const growthWidth = canvas.size === 'large' ? 12 : 0;
    const barWidth = Math.min(width - 28 - growthWidth, 40);
    const draw = (row: number, label: string, bytes: number, color: Color) => {
        canvas.text(x, row, label, { max: 13 });
        if (!sizes) return;
        canvas.sizeBar(x + 14, row, barWidth, bytes / largest, color);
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
        // smaller changes happen all the time.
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
            Math.sumPrecise(rest.map(size)),
            'other',
        );
    }
}

function percentOf(bytes: number, total: number): string {
    const percent = Math.round((bytes / total) * 100);
    return percent || !bytes ? `${percent}%` : '<1%';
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
