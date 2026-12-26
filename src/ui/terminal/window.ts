import {
    createCliRenderer,
    decodePasteBytes,
    Renderable,
    type CliRenderer,
    type KeyEvent,
    type OptimizedBuffer,
} from '@opentui/core';
import * as os from 'node:os';
import { Canvas, columns, length, type Rect } from './canvas';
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
    /** The task in the strip, up to the server's name. Without one, the screen draws the whole window but the keys. */
    title?: string;
    /** Changes what the strip says, e.g. after an error. */
    status?(usual: Status): Status;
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

    /** What Appwrite is doing, the same words on every screen. */
    status = (): Status => ({ mark: '', text: '', color: 'muted' });

    /** @param renderer for tests, everything else uses {@link open}. */
    constructor(private readonly renderer: CliRenderer) {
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
        canvas.clear();
        if (!this.#screen) return;
        if (width < smallest.width || height < smallest.height) {
            canvas.paragraph(
                { x: 1, y: 1, width: width - 2 },
                `ABR needs ${smallest.width}x${smallest.height}, this window is ${width}x${height}. Make it larger, or use: abr backup --type hot`,
            );
            return;
        }

        const { title, status } = this.#screen;
        const usual = this.status();
        if (title) drawStrip(canvas, title, status?.(usual) ?? usual);
        const top = title ? 2 : 0;
        this.#screen.draw(canvas, {
            x: 1,
            y: top,
            width: width - 2,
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
            x = drawKey(canvas, x, canvas.height - 1, key);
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

/** What's done on which server, & what Appwrite is doing. The usual accident is the wrong terminal tab. */
function drawStrip(canvas: Canvas, title: string, status: Status): void {
    const isAlert = status.alert ?? false;
    const on: Color = isAlert ? 'warnArea' : 'raised';
    const color: Color = isAlert ? 'onWarn' : 'text';
    canvas.fillRow(0, on);
    canvas.text(1, 0, 'ABR', {
        on,
        bold: true,
        color: isAlert ? 'onWarn' : 'accent',
    });
    const end = canvas.width - 1;
    const name = canvas.text(6, 0, title, { on, color }) + 1;
    // the status matters more than the end of a long name.
    const room = end - name - length(status.text) - 5;
    const x =
        canvas.text(name, 0, serverName, {
            on,
            color,
            bold: true,
            max: Math.max(8, room),
        }) + 3;
    canvas.text(x, 0, status.mark, {
        on,
        color: isAlert ? 'onWarn' : status.color,
    });
    canvas.text(x + 2, 0, status.text, { on, color, max: end - x - 2 });
}

/** The keys that work on this screen, also those without room at the bottom. */
function drawHelp(canvas: Canvas, hints: Hint[]): void {
    const keys = hints.flatMap((hint) =>
        hint.key === '?'
            ? []
            : hint.key === '↑↓'
              ? [
                    { key: '↑↓ J K', action: 'choose' },
                    { key: 'Home End', action: 'first and last' },
                ]
              : [hint],
    );
    if (!hints.some(({ key }) => key === 'Ctrl+C')) {
        keys.push({ key: 'Ctrl+C', action: 'stop' });
    }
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
        drawKey(canvas, rect.x + 3, y, key);
        canvas.text(rect.x + 15, y, action, { color: 'muted', max: 34 });
    });
}

/** A key, the same everywhere. Returns the column after it. */
export function drawKey(
    canvas: Canvas,
    x: number,
    y: number,
    key: string,
): number {
    return canvas.text(x, y, ` ${key} `, { on: 'raised' });
}

/**
 * Draws the question before on the left, as it was. Returns the room for the next one, on the right.
 * Without one before, that's the middle.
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

function isPrintable(sequence: string): boolean {
    return sequence.length > 0 && !/[\x00-\x1f\x7f]/.test(sequence);
}
