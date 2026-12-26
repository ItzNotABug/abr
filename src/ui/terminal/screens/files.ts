import type { Setup } from '../../../appwrite/install';
import type { BackupFile } from '../../../archive/backups';
import { tasks } from '../../text';
import { columns } from '../canvas';
import { Choice } from '../choice';
import { drawBackups, drawHistory, drawHistoryAxis } from '../parts/backups';
import { drawFile } from '../parts/file';
import type { Screen } from '../window';

/** Which backup to restore or share, with a look at what's in it. */
export function filesScreen(
    backups: BackupFile[],
    purpose: 'restore' | 'share',
    setup: Setup | null,
    onChoose: (file: BackupFile) => void,
    onBack: () => void,
): Screen {
    const choice = new Choice(backups);
    return {
        title: tasks[purpose],
        draw(canvas, body) {
            const [left, right] = columns(canvas, body);
            const list = canvas.panel(left, 'Which backup?', {
                right: String(backups.length),
            });
            // the history has three rows, right below the list.
            const rows = Math.min(list.height - 4, backups.length);
            const { items, after } = choice.visible(rows);
            drawBackups(canvas, { ...list, height: rows }, items, {
                selected: choice.selected,
                after,
            });
            const history = list.y + rows + 1;
            drawHistory(canvas, list.x, history, backups, choice.selected);
            drawHistoryAxis(canvas, list.x, history + 2);

            drawFile(canvas, right, choice.selected, purpose, setup);
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            {
                key: 'Enter',
                action:
                    purpose === 'share'
                        ? 'create the link'
                        : choice.selected.encrypted &&
                            !process.env.ABR_GPG_PASSPHRASE
                          ? 'next: passphrase, then a check'
                          : 'next: check it',
            },
            { key: 'Esc', action: 'back' },
        ],
        onKey(key) {
            choice.press(key);
            if (key.name === 'return') onChoose(choice.selected);
            if (key.name === 'escape') onBack();
        },
    };
}
