import { describe } from '../../../errors';
import type { Canvas, Rect } from '../canvas';
import type { Job } from '../job';
import { drawLastLog } from '../log';
import { drawMovingMap } from '../map';
import { drawFacts, drawNote } from '../panels';
import type { Report } from '../../ui';
import type { Screen, Status } from '../window';

const titles = { backup: 'Back up', restore: 'Restore', share: 'Share' };
const failures = {
    backup: 'The backup failed',
    restore: 'The restore failed',
    share: 'Sharing failed',
};

function closing(onClose: () => void): Pick<Screen, 'hints' | 'onKey'> {
    return {
        hints: () => [{ key: 'Enter', action: 'close' }],
        onKey({ name }) {
            if (['return', 'escape', 'q'].includes(name)) onClose();
        },
    };
}

/** How a command ended well, with the finished map below it. */
export function reportScreen(
    { title, facts, notes, command }: Report,
    job: Job,
    status: () => Status,
    onClose: () => void,
): Screen {
    return {
        title: titles[job.command],
        status,
        draw(canvas, body) {
            const { x, width } = body;
            let y = body.y;
            y = drawNote(canvas, { x, y, width }, '✓', title, { bold: true });
            y = drawFacts(
                canvas,
                { ...body, x: x + 2, y: y + 1, width: width - 2 },
                facts.map(([label, value]) => ({ label, value })),
            );
            if (command) {
                y = canvas.paragraph(
                    { x: x + 2, y: y + 1, width: width - 2 },
                    command.purpose,
                    { color: 'muted' },
                );
                y = canvas.paragraph(
                    { x: x + 2, y, width: width - 2 },
                    command.line,
                );
            }
            for (const note of notes) {
                y = canvas.paragraph(
                    { x: x + 2, y: y + 1, width: width - 2 },
                    note,
                    { color: 'soft' },
                );
            }
            y = drawWarnings(canvas, { ...body, y: y + 1 }, job);
            drawFinishedMap(canvas, { ...body, y }, body, job);
        },
        ...closing(onClose),
    };
}

/** The same map as during the job, all of it done. Left out if there's no room. */
function drawFinishedMap(
    canvas: Canvas,
    rect: Rect,
    body: Rect,
    { sizes, done, command }: Job,
): void {
    const height = body.y + body.height - rect.y;
    if (!sizes.size || height < 7) return;
    const inner = canvas.panel(
        { ...rect, height },
        command === 'restore' ? 'Restored' : 'Saved',
        { right: `${sizes.size} of ${sizes.size}` },
    );
    drawMovingMap(
        canvas,
        { ...inner, y: rect.y + 1, height: height - 2 },
        sizes,
        done,
    );
}

/** What went wrong & what to do. Whether Appwrite still runs is in the strip. */
export function errorScreen(
    error: unknown,
    job: Job | null,
    status: () => Status,
    onClose: () => void,
): Screen {
    const { message, nextStep } = describe(error);
    const step = job?.current;
    return {
        title: job ? titles[job.command] : 'Error',
        status,
        draw(canvas, body) {
            const { x, width } = body;
            let y = drawNote(
                canvas,
                { x, y: body.y, width },
                '×',
                job
                    ? `${failures[job.command]}${step ? `, at "${step.name}"` : ''}`
                    : 'ABR can’t do that',
                { bold: true },
            );
            const inside = { x: x + 2, width: Math.min(width - 2, 100) };
            y = canvas.paragraph({ ...inside, y: y + 1 }, message, {
                color: 'soft',
            });
            if (nextStep) {
                canvas.text(inside.x, y + 1, 'What to do', { color: 'muted' });
                y = canvas.paragraph({ ...inside, y: y + 2 }, nextStep);
            }
            if (!job) return;
            y = drawWarnings(canvas, { ...body, y: y + 1 }, job);
            const height = Math.min(10, body.y + body.height - y);
            if (height < 4) return;
            drawLastLog(
                canvas,
                { ...body, y: body.y + body.height - height, height },
                job.log.filter(({ isWarning }) => !isWarning),
            );
        },
        ...closing(onClose),
    };
}

function drawWarnings(canvas: Canvas, rect: Rect, { log }: Job): number {
    // the newest ones, a small window has no room for more.
    const warnings = log.filter(({ isWarning }) => isWarning).slice(-3);
    return warnings.reduce(
        (y, { text }) => drawNote(canvas, { ...rect, y }, '!', text),
        rect.y,
    );
}
