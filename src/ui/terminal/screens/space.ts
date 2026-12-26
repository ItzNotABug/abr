import type { BackupFile } from '../../../archive/backups';
import type { Shortage } from '../../../docker/disk';
import { formatSize } from '../../../format';
import { tasks } from '../../text';
import { below } from '../canvas';
import { Choice } from '../choice';
import { drawBackups } from '../parts/backups';
import { drawBeside } from '../parts/beside';
import { drawFacts } from '../parts/facts';
import { drawOptions } from '../parts/options';
import type { Screen } from '../window';

const stop = { label: 'Stop', detail: 'Free some space first.' };
const goOn = {
    label: 'Try it anyway',
    detail: 'A full disk can stop Appwrite.',
};

/**
 * A backup that may not fit.
 *
 * @param behind the previous question, which stays on the left.
 */
export function spaceScreen(
    { need, free }: Shortage,
    backups: BackupFile[],
    behind: Screen | null,
    onAnswer: (goesOn: boolean) => void,
): Screen {
    const choice = new Choice([stop, goOn]);
    return {
        title: tasks.backup,
        draw(canvas, body) {
            const rect = drawBeside(canvas, body, behind);
            const isSmall = canvas.size === 'small';
            const upper = canvas.panel(
                { ...rect, height: isSmall ? 7 : 9 },
                'The backup may not fit',
                { color: 'warn', titleColor: 'warn' },
            );
            canvas.bar(upper.x, upper.y, upper.width, free / need, 'warnArea');
            const y = drawFacts(
                canvas,
                below(upper, upper.y + (isSmall ? 1 : 2)),
                [
                    { label: 'Free', value: formatSize(free) },
                    { label: 'Needed', value: `up to ${formatSize(need)}` },
                ],
            );
            canvas.paragraph(below(upper, y), 'Compressed, it may still fit.', {
                color: 'muted',
            });

            const middle = below(rect, rect.y + (isSmall ? 7 : 9));
            const height = isSmall ? 7 : 8;
            drawOptions(
                canvas,
                canvas.panel({ ...middle, height }, 'What now?'),
                choice,
            );

            // deleting one of these makes room.
            const lower = below(rect, middle.y + height);
            if (!backups.length || lower.height < 4) return;
            const list = { ...lower, height: Math.min(lower.height, 11) };
            drawBackups(
                canvas,
                canvas.panel(list, 'Your oldest backups'),
                [...backups].reverse(),
            );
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
