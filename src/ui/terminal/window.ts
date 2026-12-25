import {
    createCliRenderer,
    decodePasteBytes,
    Renderable,
    type CliRenderer,
    type KeyEvent,
    type OptimizedBuffer,
} from '@opentui/core';
import * as os from 'node:os';
import { Canvas, length, type Rect } from './canvas';
import { createTheme, type Color, type Theme } from './theme';

/** What a key does, e.g. `{ key: 'Enter', action: 'go' }`. */
export interface Hint {
    key: string;
    action: string;
}

/** What Appwrite is doing, for the strip on top. */
export interface Status {
    mark: string;
    text: string;
    color: Color;
    /** Turns the whole strip amber: Appwrite is off, or is about to be. */
    alert?: boolean;
}

/** What the window shows. It's drawn again after each key & a few times a second. */
export interface Screen {
    /** The task in the strip. Without one, the screen draws the whole window but the keys. */
    title?: string;
    status?(): Status;
    draw(canvas: Canvas, body: Rect): void;
    /** At most five. */
    hints(): Hint[];
    onKey?(key: KeyEvent): void;
    /** For screens with a field. Letters are text there, not keys. */
    onText?(text: string): void;
    /** Whether the field is open, always if it's left out. */
    isTyping?(): boolean;
}

const smallest = { width: 80, height: 24 };
/** Longer lines are hard to follow. */
const widest = 160;
/** Keys that work wherever they make sense, for `?`. */
const commonKeys: Hint[] = [
    { key: '↑↓ J K', action: 'choose' },
    { key: 'Home End', action: 'first and last' },
    { key: 'Enter', action: 'continue' },
    { key: 'Esc', action: 'one step back, never quits' },
    { key: 'Ctrl+C', action: 'stop, everywhere' },
];

/** This server's name, up to the first dot. */
export const serverName = os.hostname().split('.')[0] ?? '';

/** The full screen: a strip on top, one {@link Screen} below it & the keys at the bottom. */
export class Window {
    #screen: Screen | null = null;
    #isHelpOpen = false;
    readonly #extras = new Map<string, () => void>();
    #theme: Theme;
    readonly #timer: ReturnType<typeof setInterval>;

    /** Works on every screen, also while a field is open. */
    onCtrlC = (): void => {};

    private constructor(private readonly renderer: CliRenderer) {
        this.#theme = createTheme(renderer.themeMode);
        renderer.on('theme_mode', (mode) => {
            this.#theme = createTheme(mode);
            this.redraw();
        });
        renderer.root.add(
            new Surface(renderer, (buffer) =>
                this.#draw(new Canvas(buffer, this.#theme)),
            ),
        );
        renderer.keyInput.on('keypress', (key) => {
            if (key.ctrl && key.name === 'c') this.onCtrlC();
            else this.#press(key);
            this.redraw();
        });
        renderer.keyInput.on('paste', ({ bytes }) => {
            // terminals add the line break that was copied along.
            this.#type(decodePasteBytes(bytes).trimEnd());
            this.redraw();
        });
        renderer.on('resize', () => this.redraw());
        // for clocks & progress.
        this.#timer = setInterval(() => {
            this.#sendExtras();
            this.redraw();
        }, 250);
    }

    static async open(): Promise<Window> {
        const renderer = await createCliRenderer({
            // ABR handles them, a backup has to clean up first.
            exitOnCtrlC: false,
            exitSignals: [],
            // so that the terminal's own selection & copying keeps working.
            useMouse: false,
            // the fewer modes are switched on, the less a crash can leave behind.
            useKittyKeyboard: null,
            consoleMode: 'disabled',
            openConsoleOnError: false,
            targetFps: 10,
        });
        // most terminals answer at once, so the first picture has the right colours.
        await renderer.waitForThemeMode(150);
        return new Window(renderer);
    }

    get isClosed(): boolean {
        return this.renderer.isDestroyed;
    }

    show(screen: Screen): void {
        this.#screen = screen;
        this.#isHelpOpen = false;
        this.redraw();
    }

    redraw(): void {
        if (!this.isClosed) this.renderer.requestRender();
    }

    /** The name of the terminal's tab, people switch it while they wait. */
    setTitle(title: string): void {
        this.#extras.set('title', () => this.renderer.setTerminalTitle(title));
    }

    /** Tells a person in another window, if the terminal can. */
    notify(message: string): void {
        this.#extras.set('notification', () =>
            this.renderer.triggerNotification(message, 'ABR'),
        );
    }

    /** Asks the terminal to copy. Many ignore it, & ABR can't tell. */
    copy(text: string): void {
        this.#extras.set('copy', () =>
            this.renderer.copyToClipboardOSC52(text),
        );
        this.#sendExtras();
    }

    /**
     * Sends what isn't part of the picture. OpenTUI throws while a slow connection is behind,
     * which must never reach a backup or restore: it's tried again with the next picture.
     */
    #sendExtras(): void {
        for (const [name, send] of this.#extras) {
            if (this.isClosed) return;
            try {
                send();
                this.#extras.delete(name);
            } catch {
                return;
            }
        }
    }

    close(): void {
        clearInterval(this.#timer);
        if (this.isClosed) return;
        this.setTitle('');
        this.#sendExtras();
        this.renderer.destroy();
    }

    #press(key: KeyEvent): void {
        const screen = this.#screen;
        if (!screen) return;
        if (this.#isHelpOpen) {
            this.#isHelpOpen = false;
            return;
        }
        // keys that type something: no control characters & no Alt.
        const isText = !key.ctrl && !key.meta && isPrintable(key.sequence);
        if (isText && this.#type(key.sequence)) return;
        if (key.sequence === '?') this.#isHelpOpen = true;
        else screen.onKey?.(key);
    }

    /** Whether a field took the text. */
    #type(text: string): boolean {
        const { onText, isTyping } = this.#screen ?? {};
        if (!onText || isTyping?.() === false) return false;
        onText(text);
        return true;
    }

    #draw(canvas: Canvas): void {
        const { width, height } = canvas;
        canvas.fill({ x: 0, y: 0, width, height }, 'base');
        if (!this.#screen) return;
        if (width < smallest.width || height < smallest.height) {
            canvas.paragraph(
                { x: 1, y: 1, width: width - 2 },
                `ABR needs ${smallest.width}x${smallest.height}, this window is ${width}x${height}. Make it larger, or use: abr backup --type hot`,
            );
            return;
        }

        const { title, status } = this.#screen;
        if (title) drawStrip(canvas, title, status?.());
        const top = title ? 2 : 0;
        this.#screen.draw(canvas, {
            x: 1,
            y: top,
            width: Math.min(width, widest) - 2,
            height: height - top - 2,
        });
        if (this.#isHelpOpen) drawHelp(canvas, this.#screen.hints());
        this.#drawHints(canvas);
    }

    #drawHints(canvas: Canvas): void {
        const hints = this.#isHelpOpen
            ? [{ key: 'any key', action: 'back' }]
            : (this.#screen?.hints() ?? []);
        let x = 1;
        for (const { key, action } of hints) {
            x = canvas.text(x, canvas.height - 1, ` ${key} `, { on: 'raised' });
            x = canvas.text(x + 1, canvas.height - 1, action, {
                color: 'muted',
            });
            x += 3;
        }
    }
}

/** One element that covers the window & draws everything. */
class Surface extends Renderable {
    constructor(
        renderer: CliRenderer,
        private readonly onDraw: (buffer: OptimizedBuffer) => void,
    ) {
        super(renderer, { width: '100%', height: '100%' });
    }

    protected override renderSelf(buffer: OptimizedBuffer): void {
        this.onDraw(buffer);
    }
}

function drawStrip(canvas: Canvas, title: string, status?: Status): void {
    const on: Color = status?.alert ? 'warnArea' : 'raised';
    const color: Color = status?.alert ? 'onWarn' : 'text';
    canvas.fill({ x: 0, y: 0, width: canvas.width, height: 1 }, on);
    canvas.text(1, 0, 'ABR', {
        on,
        bold: true,
        color: status?.alert ? 'onWarn' : 'accent',
    });
    canvas.text(6, 0, title, { on, color, bold: true });
    const end = canvas.width - 1;
    canvas.textRight(end, 0, serverName, {
        on,
        color: status?.alert ? 'onWarn' : 'muted',
    });
    if (!status) return;
    const x = canvas.size === 'small' ? 18 : 24;
    canvas.text(x, 0, status.mark, {
        on,
        color: status.alert ? 'onWarn' : status.color,
    });
    canvas.text(x + 2, 0, status.text, {
        on,
        color,
        bold: Boolean(status.alert),
        max: end - length(serverName) - 2 - (x + 2),
    });
}

function drawHelp(canvas: Canvas, hints: Hint[]): void {
    const names = new Set(hints.map(({ action }) => action));
    const keys = [
        ...hints.filter(({ key }) => !['↑↓', '?'].includes(key)),
        ...commonKeys.filter(
            ({ key, action }) =>
                !names.has(action) && !hints.some((hint) => hint.key === key),
        ),
    ];
    const rect: Rect = {
        x: Math.floor((canvas.width - 52) / 2),
        y: Math.floor((canvas.height - keys.length - 4) / 2),
        width: 52,
        height: keys.length + 4,
    };
    canvas.fill(rect, 'base');
    canvas.panel(rect, 'All keys');
    keys.forEach(({ key, action }, i) => {
        const y = rect.y + 2 + i;
        canvas.text(rect.x + 3, y, key);
        canvas.text(rect.x + 15, y, action, { color: 'muted', max: 34 });
    });
}

function isPrintable(sequence: string): boolean {
    return sequence.length > 0 && !/[\x00-\x1f\x7f]/.test(sequence);
}
