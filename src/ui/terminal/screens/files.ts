import type { Install } from '../../../appwrite/install';
import type { BackupFile } from '../../../archive/library';
import { sum } from '../../../backup/backup';
import { formatDuration, formatShortTime, formatSize } from '../../../format';
import { ago, plural, timeSince, volumeLabel } from '../../text';
import type { Canvas, Rect } from '../canvas';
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
    install: Install | null,
    status: () => Status,
    onChoose: (file: BackupFile) => void,
    onBack: () => void,
): Screen {
    if (!hasItems(backups)) throw new Error('There are no backups to choose.');
    const choice = new Choice(backups);
    return {
        title: purpose === 'restore' ? 'Restore' : 'Share',
        status,
        draw(canvas, { x, y, width, height }) {
            const left = { small: 39, medium: 43, large: 60 }[canvas.size];
            const list = canvas.panel(
                { x, y, width: left, height },
                'Which backup?',
                { right: String(backups.length) },
            );
            // the history is at the bottom.
            const rows = list.height - 5;
            const { items, after } = choice.visible(rows);
            drawBackups(canvas, { ...list, height: rows }, items, {
                selected: choice.selected,
                after,
            });
            const below = list.y + list.height - 3;
            drawHistory(canvas, list.x, below, backups, choice.selected);
            drawHistoryAxis(canvas, list.x, below + 2);

            drawFile(
                canvas,
                { x: x + left + 1, y, width: width - left - 1, height },
                choice.selected,
                purpose,
                install,
            );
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
    install: Install | null,
): void {
    const { createdAt, details, encrypted, name, size } = file;
    const inner = canvas.panel(
        rect,
        createdAt ? formatShortTime(createdAt).trim() : 'Backup',
        { right: createdAt ? ago(createdAt) : undefined },
    );
    const last = inner.y + inner.height - 1;
    let y = inner.y;
    if (details) {
        const sizes = Object.values(details.volumes);
        const version =
            install?.version === details.appwrite
                ? ', the same as here'
                : install
                  ? `, here it’s ${install.version}`
                  : '';
        canvas.text(inner.x, y, `Appwrite ${details.appwrite}${version}`);
        canvas.text(
            inner.x,
            y + 1,
            `${formatSize(sum(sizes))} in ${plural(sizes.length, 'volume')}, ${formatSize(size)} as a file`,
            { color: 'muted', max: inner.width },
        );
        const isSmall = canvas.size === 'small';
        const height = isSmall ? 6 : Math.max(6, inner.height - 14);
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
        { ...inner, y },
        purpose === 'share' ? shareFacts : restoreFacts(file, install),
    );
    const missing =
        purpose === 'restore' && install && details
            ? install.volumes.filter((volume) => !(volume in details.volumes))
            : [];
    if (missing.length && y < last - 1) {
        drawNote(
            canvas,
            { ...inner, y: canvas.size === 'small' ? y : y + 1 },
            '!',
            `${missing.map(volumeLabel).join(', ')}, here but not in this backup, is lost for good.`,
        );
    }
    canvas.text(inner.x, last, name.replace(/\.tar/, ' UTC$&'), {
        color: 'muted',
        max: inner.width,
    });
}

function restoreFacts(
    { createdAt, details, encrypted }: BackupFile,
    install: Install | null,
): Fact[] {
    const off = details?.restoreDowntime;
    return [
        ...(install && createdAt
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
            value: `until it’s done${off ? `, ${formatDuration(off)} last time` : ''}`,
        },
        {
            label: 'Encrypted',
            value: encrypted ? 'yes, asks for it' : 'no',
        },
    ];
}

const shareFacts: Fact[] = [
    { label: 'They need', value: 'the link, its password and the passphrase' },
    { label: 'Encrypted', value: 'yes, so Cloudflare can’t read it' },
];
