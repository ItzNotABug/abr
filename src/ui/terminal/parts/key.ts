import type { Canvas } from '../canvas';

/** A key, the same everywhere. Returns the column after it. */
export function drawKey(
    canvas: Canvas,
    x: number,
    y: number,
    key: string,
): number {
    return canvas.text(x, y, ` ${key} `, { on: 'raised' });
}
