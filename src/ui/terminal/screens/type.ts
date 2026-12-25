import { sum } from '../../../backup/backup';
import { estimateBackup, type Estimate } from '../../../backup/estimate';
import { checkSpace } from '../../../backup/space';
import { backupTypes, type BackupType } from '../../../backup/types';
import { formatDuration, formatSize } from '../../../format';
import type { BackupChoice, Overview } from '../../ui';
import type { Canvas, Rect } from '../canvas';
import { Choice, hasItems } from '../choice';
import { drawFacts, drawNote, drawOptions, type Option } from '../panels';
import type { Screen, Status } from '../window';

interface TypeOption extends Option {
    type: BackupType;
}

/** What may happen to Appwrite during the backup, & whether it's encrypted. */
export function typeScreen(
    known: Partial<BackupChoice>,
    overview: Overview,
    status: () => Status,
    onChoose: (choice: BackupChoice) => void,
    onBack: () => void,
): Screen {
    const options = backupTypes.map((type) => ({
        type,
        label: type.name,
        detail: type.downtime,
        // what scripts call it.
        right: type.id,
    }));
    if (!hasItems(options)) throw new Error('There are no backup types.');
    const choice = new Choice<TypeOption>(
        options,
        options.find(({ type }) => type === known.type),
    );
    let encrypt = known.encrypt ?? true;
    const hasPassphrase = Boolean(process.env.ABR_GPG_PASSPHRASE);

    return {
        title: 'Back up',
        status,
        draw(canvas, { x, y, width, height }) {
            const isSmall = canvas.size === 'small';
            const left = isSmall ? 38 : Math.floor(width * 0.41);
            const upper = isSmall ? 10 : 15;
            // as tall as their texts, a tall window doesn't stretch them.
            const lower = Math.min(height - upper, 12);
            const right = { x: x + left + 1, width: width - left - 1 };
            drawOptions(
                canvas,
                canvas.panel(
                    { x, y, width: left, height: upper },
                    'What may happen to Appwrite?',
                ),
                choice,
                { gap: isSmall ? 1 : 2 },
            );
            drawTimes(
                canvas,
                { ...right, y, height: upper },
                overview,
                choice.selected.type,
            );
            drawThisBackup(
                canvas,
                { x, y: y + upper, width: left, height: lower },
                overview,
                { type: choice.selected.type, encrypt },
            );
            drawBenefits(
                canvas,
                { ...right, y: y + upper, height: lower },
                choice.selected.type,
            );
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            {
                key: 'Enter',
                action:
                    encrypt && !hasPassphrase ? 'next: passphrase' : 'back up',
            },
            { key: 'E', action: encrypt ? 'don’t encrypt' : 'encrypt' },
            { key: 'Esc', action: 'back' },
        ],
        onKey(key) {
            choice.press(key);
            if (key.name === 'e') encrypt = !encrypt;
            if (key.name === 'escape') onBack();
            if (key.name === 'return') {
                onChoose({ type: choice.selected.type, encrypt });
            }
        },
    };
}

/** How long Appwrite would be off, all types on the same scale. */
function drawTimes(
    canvas: Canvas,
    rect: Rect,
    { backups, measure }: Overview,
    selected: BackupType,
): void {
    const inner = canvas.panel(rect, 'Appwrite during the backup', {
        right: canvas.size === 'small' ? undefined : 'estimated',
    });
    const bytes = measure && sum(measure.sizes.values());
    const estimates = backupTypes.map((type) => ({
        type,
        estimate: estimateBackup(type, backups, bytes),
    }));
    const longest = Math.max(
        ...estimates.map(({ estimate }) => estimate?.downtime ?? 0),
    );
    const gap = canvas.size === 'small' ? 0 : 1;
    let y = inner.y;
    for (const { type, estimate } of estimates) {
        const isSelected = type === selected;
        canvas.text(inner.x, y, type.name, {
            color: isSelected ? 'text' : 'muted',
            bold: isSelected,
        });
        const x = inner.x + 17;
        const width = inner.width - 17;
        // a bit before & after it, so that the line shows when Appwrite is back.
        const off = estimate?.downtime
            ? Math.max(
                  1,
                  Math.round((estimate.downtime / longest) * width * 0.7),
              )
            : 0;
        if (estimate) {
            const before = off ? 3 : 0;
            canvas.text(x, y, '━'.repeat(width), { color: 'good' });
            if (off)
                canvas.text(x + before, y, '┅'.repeat(off), { color: 'warn' });
        }
        canvas.text(x, estimate ? y + 1 : y, describeTime(type, estimate), {
            color: isSelected ? 'soft' : 'muted',
            max: width,
        });
        y += 2 + gap;
    }
    if (longest) {
        const row = inner.y + inner.height - 1;
        let x = canvas.text(inner.x, row, '━', { color: 'good' });
        x = canvas.text(x + 1, row, 'on', { color: 'muted' });
        x = canvas.text(x + 3, row, '┅', { color: 'warn' });
        canvas.text(x + 1, row, 'paused or off', { color: 'muted' });
    }
}

function describeTime(type: BackupType, estimate: Estimate | null): string {
    if (type.interruption === 'none') return 'on all the time';
    if (!estimate) {
        return type.interruption === 'pause'
            ? 'waits until done'
            : 'off until done';
    }
    const time = formatDuration(estimate.downtime);
    return type.interruption === 'pause' ? `waits ${time}` : `off ${time}`;
}

function drawThisBackup(
    canvas: Canvas,
    rect: Rect,
    { install, backups, measure }: Overview,
    { type, encrypt }: BackupChoice,
): void {
    const inner = canvas.panel(rect, 'This backup');
    const bytes = measure && sum(measure.sizes.values());
    const estimate = estimateBackup(type, backups, bytes);
    const shortage =
        install && measure && checkSpace(measure, install.databases, type);
    const free = measure && formatSize(measure.folder.free);
    const row = drawFacts(canvas, inner, [
        {
            label: 'Size',
            value: estimate?.size
                ? `about ${formatSize(estimate.size)}`
                : 'known afterwards',
        },
        {
            label: 'Fits',
            value: !free
                ? 'measuring'
                : shortage
                  ? `maybe not, ${free} free`
                  : `yes, ${free} free`,
            color: shortage ? 'warn' : 'soft',
        },
        {
            label: 'Encrypted',
            value: encrypt ? 'yes' : 'no',
            color: encrypt ? 'soft' : 'warn',
        },
    ]);
    canvas.textRight(inner.x + inner.width, row - 1, 'E', { color: 'muted' });
    canvas.paragraph(
        { ...inner, y: row + 1 },
        encrypt
            ? 'Nobody can open it without the passphrase, not even you. Keep that somewhere else.'
            : 'Anyone with the file can read your data and keys, and it can’t be shared.',
        { color: 'muted' },
    );
}

function drawBenefits(canvas: Canvas, rect: Rect, type: BackupType): void {
    const inner = canvas.panel(rect, 'What you get');
    const gap = canvas.size === 'small' ? 0 : 1;
    let y = inner.y;
    for (const benefit of type.benefits) {
        y = drawNote(canvas, { ...inner, y }, '✓', benefit);
    }
    y = drawNote(canvas, { ...inner, y: y + gap }, '!', type.caution);
    canvas.paragraph({ ...inner, y: y + 1 }, type.advice, { color: 'muted' });
}
