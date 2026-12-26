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

/** Eighths of a cell, from the left and from below. */
const fromLeft = ' ▏▎▍▌▋▊▉█';
const fromBelow = ' ▁▂▃▄▅▆▇█';

/** Longer lines are hard to read, so wider windows have empty sides. */
const widest = 160;

/** Draws on the screen by columns and rows. Everything a screen shows goes through here. */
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
        return x + textWidth(fitting);
    }

    /** Text that ends before column `x`. */
    textRight(x: number, y: number, text: string, style?: TextStyle): void {
        this.text(x - textWidth(text), y, text, style);
    }

    /** Text in as many rows as it needs, or as there are. Returns the row after it. */
    paragraph(
        { x, y, width, height = Infinity }: Area,
        text: string,
        style?: TextStyle,
    ): number {
        if (height < 1) return y;
        const lines = wrap(text, width);
        if (lines.length > height) {
            // the last row that fits stands for all the others.
            const rest = lines.splice(height - 1).join(' ');
            lines.push(shorten(rest, width));
        }
        lines.forEach((line, i) => this.text(x, y + i, line, style));
        return y + lines.length;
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

    /** A frame with a title in its line and something short on the right. Returns the room inside. */
    panel(
        rect: Rect,
        title: string,
        {
            right,
            color = 'line',
            titleColor = 'soft',
            border = 'rounded',
        }: {
            right?: string;
            color?: Color;
            titleColor?: Color;
            /** A heavy one is for what gets deleted. */
            border?: 'rounded' | 'heavy';
        } = {},
    ): Rect {
        const { x, y, width, height } = rect;
        this.buffer.drawBox({
            ...rect,
            x: this.#left + x,
            border: true,
            borderStyle: border,
            borderColor: this.theme[color],
            backgroundColor: this.theme.base,
            shouldFill: false,
        });
        if (title) {
            this.text(x + 2, y, ` ${title} `, {
                color: titleColor,
                bold: true,
            });
        }
        // the title matters more if there's no room for both.
        if (right && textWidth(title) + textWidth(right) + 8 <= width) {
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
    sizeBar(x: number, y: number, width: number, share: number, color: Color) {
        this.text(x, y, eighths(Math.max(1 / 8 / width, share), width), {
            color,
        });
    }

    /** Something that fills up. It only looks full at 100%. */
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
            column += textWidth(rows[0]) + 1;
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

/** A list on the left and what it means on the right. The same on every screen, so that nothing jumps between them. */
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
export function textWidth(text: string): number {
    return Bun.stringWidth(text);
}

/** Longer text ends in `…`. */
function shorten(text: string, max: number): string {
    return Bun.sliceAnsi(text, 0, max, '…');
}

/** Breaks text between words, and words that are too long anywhere. */
export function wrap(text: string, width: number): string[] {
    return Bun.wrapAnsi(text, width, { hard: true }).split('\n');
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
