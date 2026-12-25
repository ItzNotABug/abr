import type { BackupFile } from '../../../archive/library';
import { describe } from '../../../errors';
import { ago, tasks } from '../../text';
import type { ErrorOptions, Report } from '../../ui';
import { below, type Canvas, type Rect } from '../canvas';
import type { Job } from '../job';
import { drawLastLog } from '../log';
import { drawMovingMap } from '../map';
import { drawBackups, drawFacts, drawNote } from '../panels';
import type { Screen, Status } from '../window';
import { drawWarnings } from './progress';

const failures = {
    backup: 'The backup failed',
    schedule: 'The schedule isn’t saved',
    restore: 'The restore failed',
    share: 'Sharing failed',
};

/** What a last screen needs besides what happened. */
interface Ending {
    status: () => Status;
    /** Newest first, from before the command. */
    backups: BackupFile[];
    onClose: () => void;
}

/** The map only says "all of it" here, so it stays small. */
const mapRows = 8;

/** How a command ended well, with the finished map & the new backup next to the older ones. */
export function reportScreen(
    { title, facts, notes, command, saved, failed }: Report,
    job: Job,
    next: string,
    { status, backups, onClose }: Ending,
): Screen {
    return {
        title: tasks[job.command],
        status,
        draw(canvas, body) {
            const inside = { x: body.x + 2, width: body.width - 2 };
            let y = drawNote(canvas, body, failed ? '!' : '✓', title, {
                bold: true,
            });
            y = drawFacts(
                canvas,
                { ...below(body, y + 1), ...inside },
                facts.map(([label, value]) => ({ label, value })),
            );
            if (command) {
                y = canvas.paragraph({ ...inside, y: y + 1 }, command.purpose, {
                    color: 'muted',
                });
                y = canvas.paragraph({ ...inside, y }, command.line);
            }
            for (const note of notes) {
                y = canvas.paragraph({ ...inside, y: y + 1 }, note, {
                    color: 'soft',
                });
            }
            y = drawWarnings(canvas, below(body, y + 1), job, 3);
            // a small window only has room for one of them.
            if (!saved || canvas.size !== 'small') {
                y = drawFinishedMap(canvas, below(body, y), job);
            }
            if (!saved) return;
            const all = [saved, ...backups];
            const list = below(body, y);
            const height = Math.min(list.height, all.length + 3);
            if (height < 4) return;
            const inner = canvas.panel(
                { ...list, height, width: Math.min(list.width, 76) },
                'Your backups',
                { right: String(all.length) },
            );
            drawBackups(canvas, inner, all, { made: saved });
        },
        ...closing(next, onClose),
    };
}

function closing(
    next: string,
    onClose: () => void,
): Pick<Screen, 'hints' | 'onKey'> {
    return {
        hints: () => [{ key: 'Enter', action: next }],
        onKey({ name }) {
            if (['return', 'escape', 'q'].includes(name)) onClose();
        },
    };
}

/** The same map as during the job. Left out if there's no room. Returns the row after it. */
function drawFinishedMap(
    canvas: Canvas,
    rect: Rect,
    { sizes, done, estimated, command }: Job,
): number {
    if (!sizes.size || rect.height < 7) return rect.y;
    const height = Math.min(rect.height, mapRows + 2);
    const inner = canvas.panel(
        { ...rect, height },
        command === 'restore' ? 'Restored' : 'Saved',
        {
            right: `${sizes.size} of ${sizes.size}${command === 'restore' ? '' : ', before compression'}`,
        },
    );
    const map = { ...inner, y: rect.y + 1, height: height - 2 };
    drawMovingMap(canvas, map, sizes, done, estimated);
    return rect.y + height;
}

/** What went wrong & what to do. Whether Appwrite still runs is in the strip. */
export function errorScreen(
    error: unknown,
    job: Job | null,
    { next = 'quit', canRetry }: ErrorOptions,
    { status, backups, onClose }: Ending,
    onRetry: () => void,
): Screen {
    const { message, nextStep } = describe(error);
    const failure = job && failures[job.command];
    const step = job?.current;
    const last = backups[0]?.createdAt;
    const { hints, onKey } = closing(next, onClose);
    return {
        title: job ? tasks[job.command] : 'Error on',
        status() {
            const { text, ...rest } = status();
            if (!failure) return { text, ...rest };
            return {
                ...rest,
                mark: '×',
                text: `${failure}. ${text}`,
                color: 'warn',
            };
        },
        draw(canvas, body) {
            const title = failure
                ? `${failure}${step ? `, at "${step.name}"` : ''}`
                : 'ABR can’t do that';
            let y = drawNote(canvas, body, '×', title, {
                bold: true,
                color: 'warn',
            });
            const inside = {
                x: body.x + 2,
                width: Math.min(body.width - 2, 100),
            };
            if (job?.command === 'backup') {
                // the question in this moment is whether there's one at all.
                y = canvas.paragraph(
                    { ...inside, y },
                    `There’s no new backup. ${last ? `The last one is from ${ago(last)}.` : 'There’s none from before either.'}`,
                );
            }
            y = canvas.paragraph({ ...inside, y: y + 1 }, message, {
                color: 'soft',
            });
            if (nextStep) {
                canvas.text(inside.x, y + 1, 'What to do', { color: 'muted' });
                y = canvas.paragraph({ ...inside, y: y + 2 }, nextStep);
            }
            if (!job) return;
            y = drawWarnings(canvas, below(body, y + 1), job, 3);
            const height = Math.min(10, body.y + body.height - y);
            if (height < 4) return;
            drawLastLog(canvas, { ...body, y, height }, job.log);
        },
        hints: () => [
            ...(canRetry ? [{ key: 'R', action: 'restore again' }] : []),
            ...hints(),
        ],
        onKey(key) {
            if (canRetry && key.name === 'r') onRetry();
            else onKey?.(key);
        },
    };
}
