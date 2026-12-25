import { Choice } from '../choice';
import { drawOptions } from '../panels';
import type { Screen, Status } from '../window';

const keepGoing = {
    label: 'Keep going',
    detail: 'The restore went on in the meantime.',
};
const stop = {
    label: 'Stop now',
    detail: 'Appwrite stays off and half restored, until you restore again.',
};

/** Asks before Ctrl+C stops a restore halfway. The restore goes on behind the question. */
export function stopScreen(
    status: () => Status,
    onAnswer: (stops: boolean) => void,
): Screen {
    const choice = new Choice([keepGoing, stop]);
    return {
        title: 'Restore',
        status,
        draw(canvas, body) {
            const inner = canvas.panel(
                { ...body, width: Math.min(body.width, 76), height: 8 },
                'Stop now?',
                { border: 'heavy', color: 'warn', titleColor: 'warn' },
            );
            drawOptions(canvas, inner, choice, { accent: 'warn' });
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
