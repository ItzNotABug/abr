import { buildsVolume, volumeName } from '../../../appwrite/volumes';
import { engines } from '../../../databases';
import { formatSize } from '../../../format';
import { volumeLabel } from '../../text';
import { clamp, textWidth, type Canvas, type Rect } from '../canvas';
import type { Color } from '../theme';

/** A block of the map: one volume, or all the small ones together. */
interface Block extends Rect {
    volumes: string[];
    label: string;
    size: number;
}

const smallest = { width: 11, height: 4 };
/** Enough for the longest names. */
const comfortableWidth = 14;
/** Columns and rows between blocks. */
const gap = { column: 1, row: 1 };

/**
 * Arranges volumes as blocks, as large as their share of the data. The same volumes always get the same places,
 * so a map looks the same before, during and after a job.
 */
function layOutMap(sizes: Map<string, number>, rect: Rect): Block[] {
    const sorted = [...sizes].sort(([, a], [, b]) => b - a);
    // as many blocks of their own as fit, the smaller volumes share one.
    for (let own = sorted.length; own > 0; own--) {
        const blocks = place(group(sorted, own), rect);
        if (blocks.every(isReadable)) return blocks;
    }
    return place(group(sorted, 0), rect);
}

function group(
    sorted: [string, number][],
    own: number,
): Omit<Block, keyof Rect>[] {
    const alone = sorted.slice(0, own).map(([volume, size]) => ({
        volumes: [volume],
        label: volumeLabel(volume),
        size,
    }));
    const rest = sorted.slice(own);
    if (rest.length === 0) return alone;
    return [
        ...alone,
        {
            volumes: rest.map(([volume]) => volume),
            label: own ? `${rest.length} more` : `${rest.length} volumes`,
            size: Math.sumPrecise(rest.map(([, size]) => size)),
        },
    ];
}

function isReadable({ width, height, label }: Block): boolean {
    return (
        width >= Math.max(smallest.width, textWidth(label) + 4) &&
        height >= smallest.height
    );
}

/** Halves the blocks and the room between them, again and again. */
function place(blocks: Omit<Block, keyof Rect>[], rect: Rect): Block[] {
    const [first] = blocks;
    if (!first) return [];
    if (blocks.length === 1) return [{ ...first, ...rect }];

    const total = Math.sumPrecise(blocks.map(({ size }) => size)) || 1;
    let count = 0;
    let before = 0;
    do before += blocks[count++]?.size ?? 0;
    while (
        count < blocks.length - 1 &&
        before + (blocks[count]?.size ?? 0) / 2 < total / 2
    );

    // cells are about twice as high as wide. Halves that are too narrow for a name go below each other, if that fits.
    const isFlat = rect.height < 2 * smallest.height + gap.row;
    const isNarrow = rect.width < 2 * comfortableWidth + gap.column;
    const isWide = isFlat || (!isNarrow && rect.width > rect.height * 2.2);
    const room = isWide ? rect.width - gap.column : rect.height - gap.row;
    const least = isWide ? smallest.width : smallest.height;
    const part = clamp(
        Math.round((before / total) * room),
        Math.min(least, Math.floor(room / 2)),
        Math.max(room - least, Math.ceil(room / 2)),
    );
    const [one, other]: [Rect, Rect] = isWide
        ? [
              { ...rect, width: part },
              {
                  ...rect,
                  x: rect.x + part + gap.column,
                  width: room - part,
              },
          ]
        : [
              { ...rect, height: part },
              { ...rect, y: rect.y + part + gap.row, height: room - part },
          ];
    return [
        ...place(blocks.slice(0, count), one),
        ...place(blocks.slice(count), other),
    ];
}

/** What kind of data a volume holds, by its colour. */
export function volumeColor(
    volume: string,
): 'database' | 'files' | 'code' | 'other' {
    if (engines.some((engine) => engine.volume === volume)) return 'database';
    if (codeVolumes.has(volume)) return 'code';
    return fileVolumes.has(volume) ? 'files' : 'other';
}

const codeVolumes = new Set([
    buildsVolume,
    ...['appwrite-builds', 'appwrite-functions', 'appwrite-sites'].map(
        volumeName,
    ),
]);
const fileVolumes = new Set(
    ['appwrite-uploads', 'appwrite-videos', 'appwrite-imports'].map(volumeName),
);

/** The map of a server or a backup, in the colours of what the volumes hold. */
export function drawMap(
    canvas: Canvas,
    rect: Rect,
    sizes: Map<string, number>,
): void {
    for (const block of layOutMap(sizes, rect)) {
        const [first = ''] = block.volumes;
        const color: Color =
            block.volumes.length > 1
                ? 'otherArea'
                : `${volumeColor(first)}Area`;
        canvas.fill(block, color);
        canvas.text(block.x + 1, block.y, block.label, {
            on: color,
            bold: true,
        });
        canvas.text(block.x + 1, block.y + 1, formatSize(block.size), {
            on: color,
        });
    }
}

/** The same map during a job. Its labels have rows of their own, so that the bar never runs through text. */
export function drawMovingMap(
    canvas: Canvas,
    rect: Rect,
    sizes: Map<string, number>,
    moved: Map<string, number>,
    estimated: Set<string>,
): void {
    for (const block of layOutMap(sizes, rect)) {
        const { x, y, width, height, label, size } = block;
        const done = Math.sumPrecise(
            block.volumes.map((volume) => moved.get(volume) ?? 0),
        );
        const isDone = done >= size;
        const isMoving = done > 0 && !isDone;
        const on: Color = isDone ? 'done' : 'raised';
        canvas.fill(block, on);
        canvas.text(x + 1, y, isDone ? `${label} ✓` : label, {
            on,
            bold: isDone || isMoving,
            color: isDone || isMoving ? 'text' : 'soft',
        });
        const isEstimated = block.volumes.some((volume) =>
            estimated.has(volume),
        );
        const amount = !isMoving
            ? isDone && isEstimated
                ? ''
                : formatSize(size)
            : isEstimated
              ? `${Math.floor((done / size) * 100)}%`
              : `${formatSize(done)} of ${formatSize(size)}`;
        canvas.text(
            x + 1,
            y + 1,
            textWidth(amount) <= width - 2 ? amount : formatSize(done),
            { on, color: isDone || isMoving ? 'text' : 'soft' },
        );
        if (!isMoving) continue;
        for (let row = y + 2; row < y + height; row++) {
            canvas.bar(x, row, width, done / size, 'accentArea');
        }
    }
}
