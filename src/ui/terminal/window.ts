import {
    BoxRenderable,
    createCliRenderer,
    decodePasteBytes,
    type CliRenderer,
    type KeyEvent,
} from '@opentui/core';
import * as os from 'node:os';
import { accent, bold, dim, plain, row, text, type Part } from './parts';

/** What the window shows until the next one: its parts are asked for again on every redraw. */
export interface Screen {
    title: string;
    parts(): Part[];
    /** What keys do, e.g. `['Enter', 'continue']`. */
    hints: [key: string, action: string][];
    onKey?(key: KeyEvent): void;
    onText?(text: string): void;
}

/** Wider lines are hard to read. */
const maxWidth = 94;
const margin = 3;

/** The full screen: a title on top, one {@link Screen} below it & the keys at the bottom. */
export class Window {
    #screen: Screen | null = null;
    readonly #timer: ReturnType<typeof setInterval>;

    private constructor(
        readonly renderer: CliRenderer,
        onCtrlC: () => void,
    ) {
        renderer.keyInput.on('keypress', (key) => {
            if (key.ctrl && key.name === 'c') return onCtrlC();
            this.#screen?.onKey?.(key);
            // keys that type something: no control characters & no Alt.
            if (!key.ctrl && !key.meta && isPrintable(key.sequence)) {
                this.#screen?.onText?.(key.sequence);
            }
            this.redraw();
        });
        renderer.keyInput.on('paste', ({ bytes }) => {
            // terminals add the line break that was copied along.
            this.#screen?.onText?.(decodePasteBytes(bytes).trimEnd());
            this.redraw();
        });
        renderer.on('resize', () => this.redraw());
        // for clocks & progress.
        this.#timer = setInterval(() => this.redraw(), 250);
    }

    static async open(onCtrlC: () => void): Promise<Window> {
        const renderer = await createCliRenderer({
            // ABR handles them, a backup has to clean up first.
            exitOnCtrlC: false,
            exitSignals: [],
            // so that the terminal's own selection & copying keeps working.
            useMouse: false,
            // the fewer modes are switched on, the less a crash can leave behind.
            useKittyKeyboard: null,
            consoleMode: 'disabled',
            targetFps: 10,
        });
        return new Window(renderer, onCtrlC);
    }

    /** Columns for the parts of a screen. */
    get width(): number {
        return Math.min(this.renderer.width - 2 * margin, maxWidth);
    }

    get height(): number {
        return this.renderer.height;
    }

    show(screen: Screen): void {
        this.#screen = screen;
        this.redraw();
    }

    redraw(): void {
        if (!this.#screen || this.renderer.isDestroyed) return;
        const { title, parts, hints } = this.#screen;
        const { root } = this.renderer;
        for (const child of root.getChildren()) child.destroyRecursively();

        const host = os.hostname();
        const frame = new BoxRenderable(this.renderer, {
            flexDirection: 'column',
            width: this.width + 2 * margin,
            height: '100%',
            paddingX: margin,
            paddingY: 1,
        });
        frame.add(
            row([
                { part: text(accent('ABR'), bold(`  ${title}`)) },
                { width: host.length, part: text(dim(host)) },
            ])(this.renderer),
        );
        const body = new BoxRenderable(this.renderer, {
            flexDirection: 'column',
            flexGrow: 1,
            flexBasis: 0,
            marginTop: 1,
            overflow: 'hidden',
        });
        for (const part of parts()) body.add(part(this.renderer));
        frame.add(body);
        frame.add(
            text(
                ...hints.flatMap(([key, action], i) => [
                    plain(`${i ? '    ' : ''}${key}`),
                    dim(` ${action}`),
                ]),
            )(this.renderer),
        );
        root.add(frame);
    }

    close(): void {
        clearInterval(this.#timer);
        if (!this.renderer.isDestroyed) this.renderer.destroy();
    }
}

function isPrintable(sequence: string): boolean {
    return sequence.length > 0 && !/[\x00-\x1f\x7f]/.test(sequence);
}
