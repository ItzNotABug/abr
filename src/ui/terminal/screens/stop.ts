import { timeLeft } from '../../../format';
import type { Job } from '../../job';
import type { Canvas } from '../canvas';
import { Choice } from '../choice';
import { drawOptions, type Option } from '../parts/options';
import type { Screen } from '../window';

/** Asks before Ctrl+C stops a restore halfway. The restore goes on below the question. */
export function stopScreen(
    job: Job,
    progress: Screen,
    onAnswer: (stops: boolean) => void,
): Screen {
    const keepGoing: Option = {
        label: 'Keep going',
        get detail() {
            const fraction = job.fraction ?? 0;
            const left = timeLeft(job.elapsed, fraction).toLowerCase();
            return `${job.percent ?? 0}% done${left && `, ${left}`}. It’s still running.`;
        },
    };
    const stop: Option = {
        label: 'Stop now',
        detail: 'Appwrite stays off and half restored, until you restore again.',
    };
    const choice = new Choice([keepGoing, stop]);
    return {
        ...progress,
        draw(canvas: Canvas, body) {
            progress.draw(canvas, body);
            const width = 72;
            const height = canvas.size === 'small' ? 7 : 9;
            const rect = {
                x: Math.floor((canvas.width - width) / 2),
                y: body.y + Math.floor((body.height - height) / 2),
                width,
                height,
            };
            // an empty column on both sides, so that it stands out from the map.
            canvas.fill({ ...rect, x: rect.x - 1, width: width + 2 }, 'base');
            drawOptions(
                canvas,
                canvas.panel(rect, 'Stop now?', {
                    border: 'heavy',
                    color: 'warn',
                    titleColor: 'warn',
                }),
                choice,
                { accent: 'warn' },
            );
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            { key: 'Enter', action: choice.selected.label.toLowerCase() },
            { key: 'Esc', action: 'keep going' },
        ],
        onKey(key) {
            choice.press(key);
            if (key.name === 'return') onAnswer(choice.selected === stop);
            if (key.name === 'escape') onAnswer(false);
        },
    };
}
