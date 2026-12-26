import * as os from 'node:os';
import {
    createCliRenderer,
    decodePasteBytes,
    Renderable,
    type CliRenderer,
    type KeyEvent,
    type OptimizedBuffer,
} from '@opentui/core';
import { Canvas, columns, textWidth, type Rect } from './canvas';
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

/** What the window shows. It's drawn again after each key and a few times a second. */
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
export const serverName = os.hostname().split('.')[0] || 'localhost';

/** The full screen: a strip on top, one {@link Screen} below it and the keys at the bottom. */
export class Window {
    #screen: Screen | null = null;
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
        // for times and progress, which change without a key.
        this.#timer = setInterval(() => this.redraw(), 250);
    }

    static async open(): Promise<Window> {
        const renderer = await createCliRenderer({
            // ABR handles them, a backup has to clean up first.
            exitOnCtrlC: false,
            exitSignals: [],
            // so that the terminal's own selection and copying keeps working.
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
        this.redraw();
    }

    redraw(): void {
        if (!this.isClosed) this.renderer.requestRender();
    }

    /** The name of the terminal's tab, which also shows while another tab is open. */
    setTitle(title: string): void {
        this.#send(() => this.renderer.setTerminalTitle(title));
    }

    /** Shows a notification outside of the terminal, if it can. */
    notify(message: string): void {
        this.#send(() => this.renderer.triggerNotification(message, 'ABR'));
    }

    /** Asks the terminal to copy. Many ignore that, and ABR isn't told. */
    copy(text: string): void {
        this.#send(() => this.renderer.copyToClipboardOSC52(text));
    }

    /** OpenTUI throws while a slow connection is behind, which must never reach a backup or restore. */
    #send(send: () => void): void {
        if (this.isClosed) return;
        try {
            send();
        } catch {
            // only the title, a notification or a copy is lost.
        }
    }

    close(): void {
        clearInterval(this.#timer);
        if (this.isClosed) return;
        this.setTitle('');
        this.renderer.destroy();
    }

    #press(key: KeyEvent): void {
        const screen = this.#screen;
        if (!screen) return;
        // keys that type something: no control characters and no Alt.
        const isText = !key.ctrl && !key.meta && isPrintable(key.sequence);
        if (isText && this.#type(key.sequence)) return;
        screen.onKey?.(key);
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
        this.#drawHints(canvas);
    }

    #drawHints(canvas: Canvas): void {
        const hints = this.#screen?.hints() ?? [];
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

/** One element that covers the window and draws everything. */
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

/** What's done on which server, as terminal tabs are easy to mix up, and what Appwrite is doing. */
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
    const room = end - name - textWidth(status.text) - 5;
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

function isPrintable(sequence: string): boolean {
    return sequence.length > 0 && !/[\x00-\x1f\x7f]/.test(sequence);
}
