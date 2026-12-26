import { columns, type Canvas, type Rect } from '../canvas';
import type { Screen } from '../window';

/**
 * Draws the previous question on the left, as it was. Returns the room for the next one, on the right.
 * Without a previous one, that's the middle.
 */
export function drawBeside(
    canvas: Canvas,
    body: Rect,
    behind: Screen | null,
): Rect {
    if (!behind) {
        const width = Math.min(body.width, 76);
        const x = body.x + Math.floor((body.width - width) / 2);
        return { ...body, x, width };
    }
    behind.draw(canvas, body);
    const [, right] = columns(canvas, body);
    canvas.fill(right, 'base');
    return { ...right, width: Math.min(right.width, 76) };
}
