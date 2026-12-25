import { RGBA } from '@opentui/core';

/**
 * What each colour is for. Every one has a single job:
 * pink for where a person is & what's moving, amber for what needs attention, green for what runs or is done,
 * violet, blue & teal only for what kind of data a volume holds.
 */
export interface Theme {
    base: RGBA;
    /** The strip on top, keys & the empty part of bars. */
    raised: RGBA;
    selected: RGBA;
    line: RGBA;

    text: RGBA;
    /** Values in a list. */
    soft: RGBA;
    /** Labels, times & hints. The darkest that's still text. */
    muted: RGBA;

    /** Pink as text & as an area. */
    accent: RGBA;
    accentArea: RGBA;
    /** Green as text & as an area. */
    good: RGBA;
    done: RGBA;
    /** Amber as text & as an area, with the text on it. */
    warn: RGBA;
    warnArea: RGBA;
    onWarn: RGBA;

    database: RGBA;
    files: RGBA;
    code: RGBA;
    other: RGBA;
    /** The same as large blocks with text on them. */
    databaseArea: RGBA;
    filesArea: RGBA;
    codeArea: RGBA;
    otherArea: RGBA;
}

export type Color = keyof Theme;

const dark: Record<Color, string> = {
    base: '#111013',
    raised: '#25222A',
    selected: '#4A1A2B',
    line: '#4A4553',
    text: '#EEEBF1',
    soft: '#C9C4D0',
    muted: '#958EA0',
    accent: '#FD366E',
    accentArea: '#FD366E',
    done: '#1D5641',
    good: '#41C492',
    warn: '#EAB54A',
    warnArea: '#EAB54A',
    onWarn: '#111013',
    database: '#8F7BE8',
    files: '#4F9FDC',
    code: '#3FB7A8',
    other: '#6E6878',
    databaseArea: '#3D3566',
    filesArea: '#24475F',
    codeArea: '#1F4F4B',
    otherArea: '#322E38',
};

const light: Record<Color, string> = {
    base: '#FDFDFC',
    raised: '#EFEDF1',
    selected: '#FDE3EA',
    line: '#CFCAD6',
    text: '#26262B',
    soft: '#4A4652',
    muted: '#6B6577',
    accent: '#D11A50',
    accentArea: '#FD366E',
    done: '#BCE5D2',
    good: '#0F7A55',
    warn: '#9A5B00',
    warnArea: '#EAB54A',
    onWarn: '#111013',
    database: '#8F7BE8',
    files: '#4F9FDC',
    code: '#3FB7A8',
    other: '#A7A1B0',
    databaseArea: '#DDD6FA',
    filesArea: '#CFE4F5',
    codeArea: '#CBEBE6',
    otherArea: '#E4E1E8',
};

/** For terminals with 256 colours, as is usual over SSH. The nearest ones would turn the pink into a red. */
const dark256: Record<Color, number> = {
    base: 233,
    raised: 236,
    selected: 236,
    line: 240,
    text: 255,
    soft: 251,
    muted: 247,
    accent: 197,
    accentArea: 197,
    done: 22,
    good: 78,
    warn: 179,
    warnArea: 179,
    onWarn: 233,
    database: 99,
    files: 74,
    code: 73,
    other: 242,
    databaseArea: 60,
    filesArea: 24,
    codeArea: 23,
    otherArea: 238,
};

const light256: Record<Color, number> = {
    base: 231,
    raised: 255,
    selected: 224,
    line: 251,
    text: 235,
    soft: 239,
    muted: 242,
    accent: 161,
    accentArea: 197,
    done: 151,
    good: 29,
    warn: 94,
    warnArea: 179,
    onWarn: 233,
    database: 99,
    files: 74,
    code: 73,
    other: 247,
    databaseArea: 189,
    filesArea: 153,
    codeArea: 152,
    otherArea: 254,
};

/** @param mode of the terminal, dark if it doesn't say. */
export function createTheme(mode: 'dark' | 'light' | null): Theme {
    const isLight = mode === 'light';
    const entries = hasTrueColor()
        ? mapColors(isLight ? light : dark, (hex) => RGBA.fromHex(hex))
        : mapColors(isLight ? light256 : dark256, (index) =>
              RGBA.fromIndex(index),
          );
    return entries as unknown as Theme;
}

function mapColors<T>(
    colors: Record<Color, T>,
    create: (value: T) => RGBA,
): Record<string, RGBA> {
    return Object.fromEntries(
        Object.entries<T>(colors).map(([name, value]) => [name, create(value)]),
    );
}

/** Terminals say so in `COLORTERM`. SSH doesn't pass it on, so there it's 256 colours. */
export function hasTrueColor(): boolean {
    return /truecolor|24bit/i.test(process.env.COLORTERM ?? '');
}
