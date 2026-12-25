import { RGBA, TextAttributes, type OptimizedBuffer } from '@opentui/core';
import type { Color, Theme } from './theme';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Where text goes. Without a height it takes the rows it needs. */
export type Area = Omit<Rect, 'height'> & { height?: number };

export interface TextStyle {
    color?: Color;
    /** The surface below the text. */
    on?: Color;
    bold?: boolean;
    /** Columns to fit in, longer text ends in `…`. */
    max?: number;
}

/** Eighths of a cell, from the left & from below. */
const fromLeft = ' ▏▎▍▌▋▊▉█';
const fromBelow = ' ▁▂▃▄▅▆▇█';

/** The frames of panels: a light one, & a heavy one for what gets deleted. */
const borders = {
    light: ['╭', '─', '╮', '│', '╰', '╯'],
    heavy: ['┏', '━', '┓', '┃', '┗', '┛'],
} as const;

/** Longer lines are hard to follow, so wider windows have everything in the middle. */
const widest = 160;

/** Draws on the screen by columns & rows. Everything a screen shows goes through here. */
export class Canvas {
    readonly width: number;
    /** The columns of the window before the first one. */
    readonly #left: number;

    constructor(
        private readonly buffer: OptimizedBuffer,
        private readonly theme: Theme,
    ) {
        this.width = Math.min(buffer.width, widest);
        this.#left = Math.floor((buffer.width - this.width) / 2);
    }

    get height(): number {
        return this.buffer.height;
    }

    /** Three fixed arrangements, screens pick theirs by this. */
    get size(): 'small' | 'medium' | 'large' {
        if (this.width >= 130 && this.height >= 38) return 'large';
        return this.width >= 100 && this.height >= 30 ? 'medium' : 'small';
    }

    /** @returns the column after the text. */
    text(
        x: number,
        y: number,
        text: string,
        { color = 'text', on = 'base', bold, max }: TextStyle = {},
    ): number {
        const fitting = max === undefined ? text : shorten(text, max);
        this.buffer.drawText(
            fitting,
            this.#left + x,
            y,
            this.theme[color],
            this.theme[on],
            bold ? TextAttributes.BOLD : TextAttributes.NONE,
        );
        return x + length(fitting);
    }

    /** Text that ends before column `x`. */
    textRight(x: number, y: number, text: string, style?: TextStyle): void {
        this.text(x - length(text), y, text, style);
    }

    /** Text in as many rows as it needs, or as there are. Returns the row after it. */
    paragraph(
        { x, y, width, height = Infinity }: Area,
        text: string,
        style?: TextStyle,
    ): number {
        if (height < 1) return y;
        const lines = wrap(text, width);
        const shown = lines.slice(0, height);
        if (lines.length > shown.length) {
            const last = shown.pop() ?? '';
            shown.push(shorten(`${last}…`, width).replace(/……$/, '…'));
        }
        shown.forEach((line, i) => this.text(x, y + i, line, style));
        return y + shown.length;
    }

    /** The whole window, also what's beside the middle. */
    clear(): void {
        const { width, height } = this.buffer;
        this.buffer.fillRect(0, 0, width, height, this.theme.base);
    }

    /** A row from edge to edge of the window. */
    fillRow(y: number, color: Color): void {
        this.buffer.fillRect(0, y, this.buffer.width, 1, this.theme[color]);
    }

    fill({ x, y, width, height }: Rect, color: Color): void {
        if (width > 0 && height > 0) {
            this.buffer.fillRect(
                this.#left + x,
                y,
                width,
                height,
                this.theme[color],
            );
        }
    }

    /** A frame with a title in its line & something short on the right. Returns the room inside. */
    panel(
        rect: Rect,
        title: string,
        {
            right,
            color = 'line',
            titleColor = 'soft',
            border = 'light',
        }: {
            right?: string;
            color?: Color;
            titleColor?: Color;
            border?: keyof typeof borders;
        } = {},
    ): Rect {
        const { x, y, width, height } = rect;
        const [topLeft, line, topRight, side, bottomLeft, bottomRight] =
            borders[border];
        const lines = line.repeat(width - 2);
        this.text(x, y, topLeft + lines + topRight, { color });
        for (let row = y + 1; row < y + height - 1; row++) {
            this.text(x, row, side, { color });
            this.text(x + width - 1, row, side, { color });
        }
        this.text(x, y + height - 1, bottomLeft + lines + bottomRight, {
            color,
        });
        if (title) {
            this.text(x + 2, y, ` ${title} `, {
                color: titleColor,
                bold: true,
            });
        }
        // the title matters more if there's no room for both.
        if (right && length(title) + length(right) + 8 <= width) {
            this.textRight(x + width - 2, y, ` ${right} `, { color: 'muted' });
        }
        // small windows have no row to spare.
        const top = this.size === 'small' ? 1 : 2;
        return {
            x: x + 2,
            y: y + top,
            width: width - 4,
            height: height - 1 - top,
        };
    }

    /** A length without a track, for comparing sizes. At least a sliver, so that nothing looks empty. */
    length(x: number, y: number, width: number, share: number, color: Color) {
        this.text(x, y, eighths(Math.max(1 / 8 / width, share), width), {
            color,
        });
    }

    /** Something that fills up. Full means full. */
    bar(
        x: number,
        y: number,
        width: number,
        share: number,
        color: Color,
        track: Color = 'raised',
    ): void {
        this.fill({ x, y, width, height: 1 }, track);
        this.text(x, y, eighths(share, width), { color, on: track });
    }

    /** All values as columns, as wide as there's room. Several share a column if there are more. */
    graph(rect: Rect, values: number[], color: Color): void {
        if (!values.length) return;
        const shown = Array.from({ length: rect.width }, (_, column) => {
            const from = Math.floor((column * values.length) / rect.width);
            const to = Math.floor(((column + 1) * values.length) / rect.width);
            const part = values.slice(from, Math.max(to, from + 1));
            return part.reduce((all, value) => all + value, 0) / part.length;
        });
        const highest = Math.max(1, ...shown);
        for (let row = 0; row < rect.height; row++) {
            const below = rect.height - 1 - row;
            const line = shown.map((value) => {
                const eighth = Math.round((value / highest) * rect.height * 8);
                return fromBelow[clamp(eighth - below * 8, 0, 8)];
            });
            this.text(rect.x, rect.y + row, line.join(''), { color });
        }
    }

    /** Large letters, three rows high. Returns the column after them. */
    large(x: number, y: number, text: string, color: Color): number {
        let column = x;
        for (const letter of text) {
            const rows = largeLetters[letter];
            if (!rows) continue;
            rows.forEach((row, i) => this.text(column, y + i, row, { color }));
            column += length(rows[0]) + 1;
        }
        return column - 1;
    }

    /** Black on white in any theme, as cameras expect it. One cell holds two rows of the code. */
    qrCode(x: number, y: number, code: boolean[][]): void {
        const black = RGBA.fromHex('#111013');
        const white = RGBA.fromHex('#FFFFFF');
        for (let row = 0; row < code.length; row += 2) {
            const line = code[row]?.map((isBlack, column) => {
                const isBlackBelow = code[row + 1]?.[column] ?? false;
                if (isBlack) return isBlackBelow ? ' ' : '▄';
                return isBlackBelow ? '▀' : '█';
            });
            this.buffer.drawText(
                line?.join('') ?? '',
                this.#left + x,
                y + row / 2,
                white,
                black,
            );
        }
    }
}

function eighths(share: number, width: number): string {
    const total = Math.round(clamp(share, 0, 1) * width * 8);
    const rest = total % 8;
    return '█'.repeat(Math.floor(total / 8)) + (rest ? fromLeft[rest] : '');
}

/** A list on the left & what it means on the right. The same on every screen, so that nothing jumps between them. */
export function columns(
    canvas: Canvas,
    { x, y, width, height }: Rect,
): [left: Rect, right: Rect] {
    const left = { small: 39, medium: 42, large: 56 }[canvas.size];
    return [
        { x, y, width: left, height },
        { x: x + left + 1, y, width: width - left - 1, height },
    ];
}

/** The rest of an area from this row on. */
export function below(rect: Rect, y: number): Rect {
    return { ...rect, y, height: Math.max(0, rect.y + rect.height - y) };
}

export function clamp(value: number, lowest: number, highest: number): number {
    return Math.min(highest, Math.max(lowest, value));
}

/** The columns a text takes. */
export function length(text: string): number {
    return Bun.stringWidth(text);
}

function shorten(text: string, max: number): string {
    if (length(text) <= max) return text;
    return max > 0 ? `${[...text].slice(0, max - 1).join('')}…` : '';
}

/** Breaks text between words, & words that are too long anywhere. */
export function wrap(text: string, width: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(' ')) {
        const longer = line ? `${line} ${word}` : word;
        if (length(longer) <= width) {
            line = longer;
            continue;
        }
        if (line) lines.push(line);
        line = word;
        while (length(line) > width) {
            lines.push(line.slice(0, width));
            line = line.slice(width);
        }
    }
    return [...lines, line];
}

const largeLetters: Record<string, [string, string, string]> = {
    '0': ['█▀▀█', '█  █', '▀▀▀▀'],
    '1': [' ▀█ ', '  █ ', ' ▀▀▀'],
    '2': ['▀▀▀█', '█▀▀▀', '▀▀▀▀'],
    '3': ['▀▀▀█', ' ▀▀█', '▀▀▀▀'],
    '4': ['█  █', '▀▀▀█', '   ▀'],
    '5': ['█▀▀▀', '▀▀▀█', '▀▀▀▀'],
    '6': ['█▀▀▀', '█▀▀█', '▀▀▀▀'],
    '7': ['▀▀▀█', '   █', '   ▀'],
    '8': ['█▀▀█', '█▀▀█', '▀▀▀▀'],
    '9': ['█▀▀█', '▀▀▀█', '▀▀▀▀'],
    ':': ['▄', ' ', '▀'],
    A: ['▄▀▀▄', '█▀▀█', '▀  ▀'],
    B: ['█▀▀▄', '█▀▀▄', '▀▀▀ '],
    R: ['█▀▀▄', '█▀▀▄', '▀  ▀'],
};
