import type { Disk } from '../../../docker/disk';
import type { Area, Canvas } from '../canvas';
import { labelWidth } from './facts';

/** How full the disk is, and what's added to it. */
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
