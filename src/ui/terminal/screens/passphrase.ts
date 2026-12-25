import { passphraseProblem } from '../../../commands/context';
import { tasks } from '../../text';
import { below } from '../canvas';
import { drawNote } from '../panels';
import { drawBeside, type Screen, type Status } from '../window';

/**
 * Asks for a passphrase, for a new backup twice: a typo would make it useless.
 *
 * @param behind the question before, which stays on the left.
 */
export function passphraseScreen(
    purpose: 'encrypt' | 'open',
    problem: string | undefined,
    behind: Screen | null,
    status: () => Status,
    onDone: (passphrase: string) => void,
    onBack: () => void,
): Screen {
    const isNew = purpose === 'encrypt';
    const labels = isNew ? ['Passphrase', 'Once more'] : ['Passphrase'];
    const values = labels.map(() => '');
    let current = 0;
    let shown = problem ?? null;

    const enter = () => {
        const [first = '', second = ''] = values;
        shown = passphraseProblem(first);
        if (shown) {
            current = 0;
        } else if (isNew && current === 0) {
            current = 1;
        } else if (isNew && first !== second) {
            shown = 'The two aren’t the same. Type it once more.';
            values[1] = '';
        } else {
            onDone(first);
        }
    };

    return {
        title: isNew ? tasks.backup : tasks.restore,
        status,
        draw(canvas, body) {
            const rect = drawBeside(canvas, body, behind);
            const inner = canvas.panel(
                { ...rect, height: 14 },
                isNew ? 'Choose a passphrase' : 'This backup is encrypted',
            );
            let y = canvas.paragraph(
                inner,
                isNew
                    ? 'It locks the backup. Without it nobody can open the file, not even you, so keep it somewhere else than on this server.'
                    : 'Type the passphrase it was made with. ABR then checks the whole file before anything changes.',
                { color: 'soft' },
            );
            y++;
            labels.forEach((label, i) => {
                const isCurrent = i === current;
                const row = y + i * 2;
                if (isCurrent) {
                    canvas.fill(
                        { x: inner.x, y: row, width: inner.width, height: 1 },
                        'raised',
                    );
                    canvas.text(inner.x, row, '▌', {
                        color: 'accent',
                        on: 'raised',
                    });
                }
                const on = isCurrent ? 'raised' : 'base';
                canvas.text(inner.x + 2, row, label, {
                    on,
                    color: isCurrent ? 'text' : 'muted',
                });
                const room = inner.width - 16;
                const end = canvas.text(
                    inner.x + 14,
                    row,
                    '•'.repeat(Math.min(room, [...(values[i] ?? '')].length)),
                    { on },
                );
                if (isCurrent) {
                    canvas.text(end, row, '▏', { on, color: 'accent' });
                }
            });
            y += labels.length * 2;
            if (shown)
                drawNote(canvas, below(inner, y), '!', shown, {
                    color: 'warn',
                });
        },
        hints: () => [
            {
                key: 'Enter',
                action:
                    isNew && current === 0
                        ? 'next'
                        : isNew
                          ? 'back up'
                          : 'check the backup',
            },
            { key: 'Ctrl+U', action: 'clear' },
            { key: 'Esc', action: 'back' },
        ],
        onKey({ name, ctrl }) {
            if (name === 'escape') {
                // back to the first field, only then out of the screen.
                if (current === 0) return onBack();
                current = 0;
                values[1] = '';
            }
            if (name === 'backspace') {
                values[current] = [...(values[current] ?? '')]
                    .slice(0, -1)
                    .join('');
            }
            if (ctrl && name === 'u') values[current] = '';
            if (name === 'return') enter();
        },
        onText(typed) {
            values[current] += typed;
            shown = null;
        },
    };
}
