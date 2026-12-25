import type { Shortage } from '../../../docker/disk';
import { formatSize } from '../../../format';
import { Choice } from '../choice';
import { drawFacts, drawOptions } from '../panels';
import type { Screen, Status } from '../window';

const stop = {
    label: 'Stop',
    detail: 'Free some space first. Nothing was changed.',
};
const goOn = {
    label: 'Try it anyway',
    detail: 'A full disk can stop Appwrite from saving data.',
};

/** A backup that may not fit. */
export function spaceScreen(
    { need, free }: Shortage,
    status: () => Status,
    onAnswer: (goesOn: boolean) => void,
): Screen {
    const choice = new Choice([stop, goOn]);
    return {
        title: 'Back up',
        status,
        draw(canvas, body) {
            const width = Math.min(body.width, 76);
            const isSmall = canvas.size === 'small';
            const upper = canvas.panel(
                { ...body, width, height: isSmall ? 8 : 9 },
                'The backup may not fit',
                { color: 'warn', titleColor: 'warn' },
            );
            canvas.bar(upper.x, upper.y, upper.width, free / need, 'warnArea');
            drawFacts(canvas, { ...upper, y: upper.y + 2 }, [
                { label: 'Free', value: formatSize(free) },
                { label: 'Needed', value: `up to ${formatSize(need)}` },
                {
                    label: '',
                    value: 'It gets compressed, so it may still fit.',
                    color: 'muted',
                },
            ]);
            const lower = canvas.panel(
                {
                    ...body,
                    y: body.y + (isSmall ? 8 : 9),
                    width,
                    height: isSmall ? 7 : 8,
                },
                'What now?',
            );
            drawOptions(canvas, lower, choice);
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            { key: 'Enter', action: choice.selected.label.toLowerCase() },
            { key: 'Esc', action: 'stop' },
        ],
        onKey(key) {
            choice.press(key);
            if (key.name === 'return') onAnswer(choice.selected === goOn);
            if (key.name === 'escape') onAnswer(false);
        },
    };
}
