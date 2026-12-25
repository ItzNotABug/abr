import type { Setup } from '../../../appwrite/install';
import type { BackupFile } from '../../../archive/library';
import { sum } from '../../../backup/backup';
import { formatShortTime, formatSize } from '../../../format';
import { ago, tasks, timeSince, volumeLabel } from '../../text';
import { below, columns, wrap, type Canvas, type Rect } from '../canvas';
import { Choice, hasItems } from '../choice';
import {
    drawBackups,
    drawContents,
    drawFacts,
    drawHistory,
    drawHistoryAxis,
    drawNote,
    type Fact,
} from '../panels';
import type { Screen, Status } from '../window';

/** Which backup to restore or share, with a look at what's in it. */
export function filesScreen(
    backups: BackupFile[],
    purpose: 'restore' | 'share',
    setup: Setup | null,
    status: () => Status,
    onChoose: (file: BackupFile) => void,
    onBack: () => void,
): Screen {
    if (!hasItems(backups)) throw new Error('There are no backups to choose.');
    const choice = new Choice(backups);
    return {
        title: tasks[purpose],
        status,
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

function drawFile(
    canvas: Canvas,
    rect: Rect,
    file: BackupFile,
    purpose: 'restore' | 'share',
    setup: Setup | null,
): void {
    const { createdAt, details, encrypted, name, size } = file;
    const inner = canvas.panel(
        rect,
        createdAt ? formatShortTime(createdAt).trim() : 'Backup',
        { right: createdAt ? ago(createdAt) : undefined },
    );
    // the whole name, people look for it in the folder.
    const footer = wrap(`${name}, time in UTC`, inner.width);
    const last = inner.y + inner.height - footer.length;
    let y = inner.y;
    if (details) {
        const sizes = Object.values(details.volumes);
        const version =
            setup?.version === details.appwrite
                ? ', the same as here'
                : setup
                  ? `, here it’s ${setup.version}`
                  : '';
        canvas.text(inner.x, y, `Appwrite ${details.appwrite}${version}`);
        canvas.text(
            inner.x,
            y + 1,
            `${formatSize(size)} file, ${formatSize(sum(sizes))} of data`,
            { color: 'muted', max: inner.width },
        );
        const isSmall = canvas.size === 'small';
        const height = isSmall
            ? 6
            : Math.min(20, Math.max(6, inner.height - 14));
        const top = y + 3;
        drawContents(
            canvas,
            { ...inner, y: top, height },
            new Map(Object.entries(details.volumes)),
        );
        y = top + height + 1;
    } else {
        y = canvas.paragraph(
            inner,
            `${formatSize(size)}. What’s in it shows after ${encrypted ? 'the passphrase' : 'a check'}.`,
            { color: 'soft' },
        );
        y++;
    }

    y = drawFacts(
        canvas,
        { ...below(inner, y), height: last - y },
        purpose === 'share' ? shareFacts : restoreFacts(file, setup),
    );
    const missing =
        purpose === 'restore' && setup && details
            ? setup.volumes.filter((volume) => !(volume in details.volumes))
            : [];
    if (missing.length && y < last - 1) {
        drawNote(
            canvas,
            { ...inner, y, height: last - y },
            '!',
            `${missing.map(volumeLabel).join(', ')}, here but not in this backup, is lost for good.`,
        );
    }
    footer.forEach((line, i) =>
        canvas.text(inner.x, last + i, line, { color: 'muted' }),
    );
}

function restoreFacts(
    { createdAt, encrypted }: BackupFile,
    setup: Setup | null,
): Fact[] {
    return [
        ...(setup && createdAt
            ? [
                  {
                      label: 'You lose',
                      value: `${timeSince(createdAt)} of changes`,
                      color: 'warn' as const,
                  },
              ]
            : []),
        {
            label: 'Downtime',
            value: 'until it’s done',
        },
        {
            label: 'Encrypted',
            value: encrypted ? 'yes, needs its passphrase' : 'no',
        },
    ];
}

const shareFacts: Fact[] = [
    { label: 'They need', value: 'the link, its password and the passphrase' },
    { label: 'Encrypted', value: 'yes, so Cloudflare can’t read it' },
];
