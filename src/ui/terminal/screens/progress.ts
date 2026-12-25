import { formatClock, formatDuration, formatSize } from '../../../format';
import { plural, tasks, timeLeft } from '../../text';
import { below, length, type Canvas, type Rect } from '../canvas';
import type { Job, Step } from '../job';
import { drawLastLog, drawWholeLog } from '../log';
import { drawMovingMap } from '../map';
import { drawNote } from '../panels';
import type { Screen, Status } from '../window';

/** A command at work: how far the whole job is, what's done of each volume & what happened so far. */
export function progressScreen(job: Job, status: () => Status): Screen {
    let isLogOpen = false;
    return {
        title: tasks[job.command],
        status,
        draw(canvas, body) {
            job.tick();
            if (isLogOpen) return drawWholeLog(canvas, body, job.log);

            const isSmall = canvas.size === 'small';
            const top = isSmall
                ? drawNumberLine(canvas, body, job)
                : drawNumber(canvas, body, job);
            drawSteps(canvas, { ...body, y: top }, job.steps);

            const lower = { small: 5, medium: 6, large: 8 }[canvas.size];
            const y = drawWarnings(canvas, below(body, top + 2), job, 2);
            const height = body.y + body.height - y - lower;
            drawVolumesPanel(canvas, { ...body, y, height }, job);
            const log = { ...body, y: y + height, height: lower };
            drawLastLog(canvas, log, job.log);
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
function headline({ command, share, elapsed, state }: Job): string {
    if (state === 'starting') {
        return `${command === 'restore' ? 'Data is back' : 'The file is saved'}. Waiting until Appwrite answers`;
    }
    if (share === null) return 'This takes a few seconds';
    if (share >= 1) return 'Almost done';
    return timeLeft(elapsed, share) || 'Getting going';
}

function amountText({ amounts }: Job): string {
    return amounts.done
        ? `${formatSize(amounts.done)} of ${formatSize(amounts.total)}`
        : '';
}

/** How far it is, or how long Appwrite is off already while nothing else moves. */
function mainNumber({ percent, state, offSince }: Job): string {
    if (state === 'starting') return formatClock(Date.now() - offSince);
    return percent === null ? '' : `${percent}%`;
}

/** The large number with its words, & the speed on the right. Returns the row for the steps. */
function drawNumber(canvas: Canvas, rect: Rect, job: Job): number {
    const { x, y, width } = rect;
    const number = mainNumber(job);
    let words = x;
    if (number) {
        const color = job.state === 'starting' ? 'warn' : 'accent';
        const end = canvas.large(x, y, number.replace('%', ''), color);
        if (number.endsWith('%')) canvas.text(end + 1, y + 2, '%', { color });
        // a fixed place, so that nothing jumps at 10%.
        words = Math.max(x + 14, end + 3);
    }
    const lines =
        job.state === 'starting'
            ? ['so long Appwrite has been off']
            : [
                  amountText(job),
                  `${formatDuration(Date.now() - job.startedAt)} so far`,
              ].filter(Boolean);
    canvas.text(words, y, headline(job), { bold: true });
    lines.forEach((line, i) =>
        canvas.text(words, y + 1 + i, line, { color: i ? 'muted' : 'soft' }),
    );
    if (job.speed > 0) {
        const speed = { x: x + width - 32, y: y + 1, width: 32, height: 2 };
        canvas.textRight(x + width, y, `${formatSize(job.speed)}/s`, {
            color: 'soft',
        });
        canvas.graph(speed, job.speeds, 'other');
    }
    return y + 4;
}

/** The same in one line, for small windows. */
function drawNumberLine(canvas: Canvas, rect: Rect, job: Job): number {
    const { x, y } = rect;
    const { speed } = job;
    const number = mainNumber(job);
    const start = number
        ? canvas.text(x, y, number, {
              color: job.state === 'starting' ? 'warn' : 'accent',
              bold: true,
          }) + 2
        : x;
    const next = canvas.text(start, y, headline(job), { bold: true });
    const right =
        speed > 0
            ? `${formatSize(speed)}/s`
            : formatDuration(Date.now() - job.startedAt);
    const amount = amountText(job);
    const room = x + rect.width - next - 3 - length(right) - 2;
    if (amount && length(amount) <= room) {
        canvas.text(next + 3, y, amount, { color: 'soft' });
    }
    // the time off is there already.
    if (job.state !== 'starting') {
        canvas.textRight(x + rect.width, y, right, { color: 'muted' });
    }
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

/** The map, in grey while sizes are only expected. */
function drawVolumesPanel(canvas: Canvas, rect: Rect, job: Job): void {
    const { sizes, expected, done, estimated, command } = job;
    const finished = [...sizes].filter(
        ([volume, size]) => (done.get(volume) ?? 0) >= size,
    ).length;
    const inner = canvas.panel(rect, 'Volumes', {
        right: sizes.size
            ? `${finished} of ${sizes.size} ${command === 'restore' ? 'restored' : 'saved'}`
            : undefined,
    });
    const known = sizes.size ? sizes : expected;
    if (known.size) {
        // the map has its own rows of labels, so it needs no empty one.
        const y = rect.y + 1;
        const map = { ...inner, y, height: rect.height - 2 };
        drawMovingMap(canvas, map, known, done, estimated);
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

/** The newest warnings in full, above everything that moves. Returns the row after them. */
export function drawWarnings(
    canvas: Canvas,
    rect: Rect,
    { log }: Job,
    most: number,
): number {
    const warnings = log.filter(({ isWarning }) => isWarning).slice(-most);
    const y = warnings.reduce(
        (row, { text }) => drawNote(canvas, below(rect, row), '!', text),
        rect.y,
    );
    return y > rect.y && canvas.size !== 'small' ? y + 1 : y;
}
