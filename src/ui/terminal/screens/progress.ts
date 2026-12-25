import { formatDuration, formatSize } from '../../../format';
import { plural, timeLeft } from '../../text';
import { length, type Canvas, type Rect } from '../canvas';
import type { Job, Step } from '../job';
import { drawLastLog, drawWholeLog } from '../log';
import { drawMovingMap } from '../map';
import type { Screen, Status } from '../window';

const titles = { backup: 'Back up', restore: 'Restore', share: 'Share' };

/** A command at work: how far the whole job is, what's done of each volume & what happened so far. */
export function progressScreen(job: Job, status: () => Status): Screen {
    let isLogOpen = false;
    return {
        title: titles[job.command],
        status,
        draw(canvas, body) {
            job.tick();
            if (isLogOpen) return drawWholeLog(canvas, body, job.log);

            const isSmall = canvas.size === 'small';
            const top = isSmall
                ? drawNumberLine(canvas, body, job)
                : drawNumber(canvas, body, job);
            drawSteps(canvas, { ...body, y: top }, job.steps);

            const lower = { small: 6, medium: 6, large: 8 }[canvas.size];
            const y = top + 2;
            const height = body.y + body.height - y - lower;
            drawVolumesPanel(canvas, { ...body, y, height }, job);
            drawLower(canvas, { ...body, y: y + height, height: lower }, job);
        },
        hints: () => [
            {
                key: 'Ctrl+C',
                action:
                    job.command === 'restore' && job.state !== 'running'
                        ? 'stop, asks first'
                        : job.state === 'running'
                          ? 'stop, Appwrite stays as it is'
                          : 'stop, Appwrite starts again',
            },
            { key: 'L', action: isLogOpen ? 'close the log' : 'whole log' },
            { key: '?', action: 'all keys' },
        ],
        onKey({ name }) {
            if (name === 'l') isLogOpen = !isLogOpen;
            if (name === 'escape') isLogOpen = false;
        },
    };
}

/** What a person wants to know first, in words. */
function headline({ share, elapsed, current }: Job): string {
    if (share === null) return current?.name ?? 'Getting ready';
    if (share >= 1) return current?.name ?? 'Almost done';
    return timeLeft(elapsed, share) || (current?.name ?? '');
}

function amountText({ amounts }: Job): string {
    return amounts
        ? `${formatSize(amounts.done)} of ${formatSize(amounts.total)}`
        : '';
}

/** The large number with its words. Returns the row for the steps. */
function drawNumber(canvas: Canvas, { x, y, width }: Rect, job: Job): number {
    const { share, speed } = job;
    let words = x;
    if (share !== null) {
        const end = canvas.large(
            x,
            y,
            String(Math.floor(share * 100)),
            'accent',
        );
        canvas.text(end + 1, y + 2, '%', { color: 'accent' });
        // a fixed place, so that nothing jumps at 10%.
        words = x + 16;
    }
    const end = x + width;
    canvas.text(words, y, headline(job), { bold: true });
    canvas.text(words, y + 1, amountText(job), { color: 'soft' });
    canvas.text(
        words,
        y + 2,
        `${formatDuration(Date.now() - job.startedAt)} so far`,
        { color: 'muted' },
    );
    if (speed > 0) {
        canvas.textRight(end, y, `${formatSize(speed)}/s`, { color: 'soft' });
    }
    return y + 4;
}

/** The same in one line, for small windows. */
function drawNumberLine(canvas: Canvas, rect: Rect, job: Job): number {
    const { x, y } = rect;
    const { share, speed } = job;
    const start =
        share === null
            ? x
            : canvas.text(x, y, `${Math.floor(share * 100)}%`, {
                  color: 'accent',
                  bold: true,
              }) + 2;
    const next = canvas.text(start, y, headline(job), { bold: true });
    const amount = amountText(job);
    if (amount) canvas.text(next + 3, y, amount, { color: 'soft' });
    canvas.textRight(
        x + rect.width,
        y,
        speed > 0
            ? `${formatSize(speed)}/s`
            : formatDuration(Date.now() - job.startedAt),
        { color: 'muted' },
    );
    return y + 2;
}

interface Label {
    text: string;
    mark: '✓' | '▌' | ' ';
}

/** The steps in one row. What's done gets shorter first if they don't fit. */
function drawSteps(canvas: Canvas, { x, y, width }: Rect, steps: Step[]): void {
    const done = steps.filter(({ took }) => took !== null);
    const current = steps.filter(
        ({ startedAt, took }) => startedAt !== null && took === null,
    );
    const later = steps.filter(({ startedAt }) => startedAt === null);
    const label = (mark: Label['mark']) => (step: Step) => ({
        mark,
        text: step.name,
    });
    const timed = done.map(({ name, took }) => ({
        mark: '✓' as const,
        text: `${name} ${formatDuration(took ?? 0)}`,
    }));
    const doneShort: Label[] = done.length
        ? [{ mark: '✓', text: plural(done.length, 'step') }]
        : [];
    const laterShort: Label[] = later.length
        ? [{ mark: ' ', text: `${later.length} more` }]
        : [];
    const now = current.map(label('▌'));
    const variants: Label[][] = [
        [...timed, ...now, ...later.map(label(' '))],
        [...done.map(label('✓')), ...now, ...later.map(label(' '))],
        [...doneShort, ...now, ...later.map(label(' '))],
        [...doneShort, ...now, ...laterShort],
    ];
    const lengthOf = (labels: Label[]) =>
        labels.reduce((all, { text }) => all + length(text) + 5, -3);
    const fitting =
        variants.find((labels) => lengthOf(labels) <= width) ??
        variants.at(-1) ??
        [];

    let column = x;
    for (const { mark, text } of fitting) {
        canvas.text(column, y, mark, {
            color: mark === '✓' ? 'good' : 'accent',
        });
        const start = mark === ' ' ? column : column + 2;
        column =
            canvas.text(start, y, text, {
                color: mark === '▌' ? 'text' : 'muted',
                bold: mark === '▌',
            }) + 3;
    }
}

function drawVolumesPanel(canvas: Canvas, rect: Rect, job: Job): void {
    const { sizes, done, command } = job;
    const finished = [...sizes].filter(
        ([volume, size]) => (done.get(volume) ?? 0) >= size,
    ).length;
    const inner = canvas.panel(rect, 'Volumes', {
        right: sizes.size
            ? `${finished} of ${sizes.size} ${command === 'restore' ? 'restored' : 'saved'}`
            : undefined,
    });
    if (sizes.size) {
        // the map has its own rows of labels, so it needs no empty one.
        const extra = canvas.size === 'small' ? 0 : 1;
        drawMovingMap(
            canvas,
            { ...inner, y: inner.y - extra, height: inner.height + extra },
            sizes,
            done,
        );
        return;
    }
    canvas.paragraph(
        inner,
        command === 'restore'
            ? 'ABR reads the whole backup first. A damaged one is found before anything changes.'
            : 'They show up here once ABR knows their sizes.',
        { color: 'muted' },
    );
}

/** The speed & the last log lines. Small windows only have room for the log. */
function drawLower(canvas: Canvas, rect: Rect, job: Job): void {
    const half =
        canvas.size === 'small' ? -1 : Math.floor((rect.width - 1) / 2);
    if (half > 0) {
        const inner = canvas.panel({ ...rect, width: half }, 'Speed', {
            right: job.speed > 0 ? `${formatSize(job.speed)}/s` : undefined,
        });
        canvas.graph({ ...inner, height: 2 }, job.speeds, 'accentArea');
    }
    drawLastLog(
        canvas,
        { ...rect, x: rect.x + half + 1, width: rect.width - half - 1 },
        job.log,
    );
}
