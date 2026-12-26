import { RGBA } from '@opentui/core';

/**
 * Every colour has a single job: pink for the selection and what's moving, amber for what needs attention, green for
 * what runs or is done, violet, blue and teal only for what kind of data a volume holds.
 *
 * Each has a value for dark and light terminals, then the same for those with 256 colours, as is usual over SSH.
 * The nearest ones would turn the pink into a red and dark areas into greys.
 */
const palette = {
    base: ['#111013', '#FDFDFC', 233, 231],
    // The strip on top, keys and the empty part of bars.
    raised: ['#25222A', '#EFEDF1', 236, 255],
    selected: ['#4A1A2B', '#FDE3EA', 236, 224],
    line: ['#4A4553', '#CFCAD6', 240, 251],
    text: ['#EEEBF1', '#26262B', 255, 235],
    // Values in a list.
    soft: ['#C9C4D0', '#4A4652', 251, 239],
    // Labels, times and hints. The darkest that’s still text.
    muted: ['#958EA0', '#6B6577', 247, 242],
    // As text, and below as an area. The same for the others.
    accent: ['#FD366E', '#D11A50', 197, 161],
    accentArea: ['#FD366E', '#FD366E', 197, 197],
    good: ['#41C492', '#0F7A55', 78, 29],
    done: ['#1D5641', '#BCE5D2', 22, 151],
    warn: ['#EAB54A', '#9A5B00', 179, 94],
    warnArea: ['#EAB54A', '#EAB54A', 179, 179],
    // Text on `warnArea`.
    onWarn: ['#111013', '#111013', 233, 233],
    database: ['#8F7BE8', '#8F7BE8', 99, 99],
    files: ['#4F9FDC', '#4F9FDC', 74, 74],
    code: ['#3FB7A8', '#3FB7A8', 73, 73],
    other: ['#6E6878', '#A7A1B0', 242, 247],
    // The volumes again, as large blocks with text on them.
    databaseArea: ['#3D3566', '#DDD6FA', 60, 189],
    filesArea: ['#24475F', '#CFE4F5', 24, 153],
    codeArea: ['#1F4F4B', '#CBEBE6', 23, 152],
    otherArea: ['#322E38', '#E4E1E8', 238, 254],
} satisfies Record<string, [string, string, number, number]>;

export type Color = keyof typeof palette;
export type Theme = Record<Color, RGBA>;

/** @param mode of the terminal, dark if it doesn't say. */
export function createTheme(mode: 'dark' | 'light' | null): Theme {
    const isLight = mode === 'light';
    const theme = Object.entries(palette).map(
        ([name, [dark, light, dark256, light256]]) => [
            name,
            hasTrueColor()
                ? RGBA.fromHex(isLight ? light : dark)
                : RGBA.fromIndex(isLight ? light256 : dark256),
        ],
    );
    return Object.fromEntries(theme) as Theme;
}

/** Terminals say so in `COLORTERM`. SSH doesn't pass it on, so there it's 256 colours. */
function hasTrueColor(): boolean {
    return /truecolor|24bit/i.test(process.env.COLORTERM ?? '');
}
