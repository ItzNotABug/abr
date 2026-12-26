import type { Setup } from '../../../appwrite/install';
import type { BackupFile } from '../../../archive/backups';
import { ago, formatShortTime, formatSize, timeSince } from '../../../format';
import { volumeLabel } from '../../text';
import type { Fact } from '../../ui';
import { below, wrap, type Canvas, type Rect } from '../canvas';
import { drawFacts, drawNote } from './facts';
import { drawContents } from './volumes';

/** What's in a backup, and what restoring or sharing it means. */
export function drawFile(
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
    // the whole name, to find the file in the folder.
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
            `${formatSize(size)} file, ${formatSize(Math.sumPrecise(sizes))} of data`,
            { color: 'muted', max: inner.width },
        );
        const isSmall = canvas.size === 'small';
        const height = isSmall
            ? 6
            : Math.min(20, Math.max(9, inner.height - 14));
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
