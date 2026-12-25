import {
    BoxRenderable,
    RGBA,
    StyledText,
    TextAttributes,
    TextRenderable,
    type Renderable,
    type RenderContext,
} from '@opentui/core';

/** A piece of a screen, built anew for every redraw. */
export type Part = (context: RenderContext) => Renderable;

/** A run of text in one style. */
export type Span = StyledText['chunks'][number];

const plainColor = RGBA.defaultForeground();
/** Appwrite's pink, the only colour. Everything also reads without it. */
const accentColor = process.env.NO_COLOR ? plainColor : RGBA.fromHex('#FD366E');

/** The terminal's own text colour, so that light & dark themes both work. */
export const plain = (text: string) => span(text, plainColor, 0);
export const bold = (text: string) =>
    span(text, plainColor, TextAttributes.BOLD);
export const dim = (text: string) => span(text, plainColor, TextAttributes.DIM);
export const accent = (text: string) =>
    span(text, accentColor, TextAttributes.BOLD);

function span(text: string, fg: RGBA, attributes: number): Span {
    return { __isChunk: true, text, fg, attributes };
}

/** Text that wraps between words. */
export function text(...spans: Span[]): Part {
    return (context) =>
        new TextRenderable(context, {
            content: new StyledText(spans),
            wrapMode: 'word',
            width: '100%',
            flexShrink: 0,
        });
}

/** Text that wraps anywhere, for links & commands without spaces. */
export function unbroken(...spans: Span[]): Part {
    return (context) =>
        new TextRenderable(context, {
            content: new StyledText(spans),
            wrapMode: 'char',
            width: '100%',
            flexShrink: 0,
        });
}

export function gap(lines = 1): Part {
    return (context) =>
        new BoxRenderable(context, { height: lines, flexShrink: 0 });
}

/** Parts side by side: each has a fixed width in columns, or takes what's left. */
export function row(cells: { width?: number; part: Part }[]): Part {
    return (context) => {
        const box = new BoxRenderable(context, {
            flexDirection: 'row',
            width: '100%',
            flexShrink: 0,
        });
        for (const { width, part } of cells) {
            const cell = new BoxRenderable(
                context,
                width === undefined
                    ? { flexGrow: 1, flexBasis: 0 }
                    : { width, flexShrink: 0 },
            );
            cell.add(part(context));
            box.add(cell);
        }
        return box;
    };
}

/** Labels on the left, their values in one column next to them. */
export function facts(
    entries: [label: string, value: string | Part][],
): Part[] {
    const width = Math.max(...entries.map(([label]) => label.length)) + 2;
    return entries.map(([label, value]) =>
        row([
            { width, part: text(dim(label)) },
            { part: typeof value === 'string' ? text(plain(value)) : value },
        ]),
    );
}

export interface Item {
    label: string;
    detail: string;
}

/** A list with one selected entry, marked by a bar & bold text. Long lists show the entries around it. */
export function list(items: Item[], selected: number, rows = 12): Part[] {
    const first = Math.max(
        0,
        Math.min(selected - Math.floor(rows / 2), items.length - rows),
    );
    const width = Math.max(...items.map(({ label }) => label.length)) + 4;
    const parts = items.slice(first, first + rows).map((item, i) => {
        const isSelected = first + i === selected;
        return row([
            { width: 2, part: text(accent(isSelected ? '▌' : ' ')) },
            {
                width,
                part: text(isSelected ? bold(item.label) : plain(item.label)),
            },
            { part: text((isSelected ? plain : dim)(item.detail)) },
        ]);
    });
    if (items.length > rows) {
        parts.push(text(dim(`  ${selected + 1} of ${items.length}`)));
    }
    return parts;
}

/** A heavy line for what's done, a light one for the rest. */
export function bar(share: number, width: number): Part {
    const done = Math.round(Math.min(1, Math.max(0, share)) * width);
    return text(accent('━'.repeat(done)), dim('─'.repeat(width - done)));
}
