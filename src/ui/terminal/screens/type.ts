import { backupTypes, type BackupType } from '../../../archive/details';
import { estimateBackup, type Estimate } from '../../../backup/estimate';
import { checkSpace } from '../../../backup/space';
import { formatDuration, formatSize } from '../../../format';
import type { Overview } from '../../../overview';
import { tasks } from '../../text';
import type { BackupChoice } from '../../ui';
import { columns, type Canvas, type Rect } from '../canvas';
import { Choice } from '../choice';
import { drawFacts } from '../parts/facts';
import { drawKey } from '../parts/key';
import { drawOptions, type Option } from '../parts/options';
import { drawBenefits, typeTexts } from '../parts/types';
import type { Screen } from '../window';

interface TypeOption extends Option {
    type: BackupType;
}

/** What may happen to Appwrite during the backup, and whether it's encrypted. */
export function typeScreen(
    known: Partial<BackupChoice>,
    overview: Overview,
    onChoose: (choice: BackupChoice) => void,
    onBack: () => void,
): Screen {
    const options = backupTypes.map((type) => ({
        type,
        label: typeTexts[type].name,
        detail: typeTexts[type].downtime,
        // what scripts call it.
        id: type,
    }));
    const choice = new Choice<TypeOption>(
        options,
        options.find(({ type }) => type === known.type),
    );
    let encrypt = known.encrypt ?? true;
    const hasPassphrase = Boolean(process.env.ABR_GPG_PASSPHRASE);

    return {
        title: tasks.backup,
        draw(canvas, body) {
            const isSmall = canvas.size === 'small';
            const [left, right] = columns(canvas, body);
            const upper = isSmall ? 10 : 15;
            const lower = {
                y: body.y + upper,
                // as tall as their texts, a tall window doesn't stretch them.
                height: Math.min(body.height - upper, 12),
            };
            drawOptions(
                canvas,
                canvas.panel(
                    { ...left, height: upper },
                    'What may happen to Appwrite?',
                ),
                choice,
                { gap: isSmall ? 1 : 2 },
            );
            drawTimes(
                canvas,
                { ...right, height: upper },
                overview,
                choice.selected.type,
            );
            drawThisBackup(canvas, { ...left, ...lower }, overview, {
                type: choice.selected.type,
                encrypt,
            });
            drawBenefits(canvas, { ...right, ...lower }, choice.selected.type);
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

/** How long Appwrite would be off, with the same scale for all types. */
function drawTimes(
    canvas: Canvas,
    rect: Rect,
    { backups, usage }: Overview,
    selected: BackupType,
): void {
    const inner = canvas.panel(rect, 'Appwrite during the backup', {
        right: canvas.size === 'small' ? undefined : 'estimated',
    });
    const bytes = usage && Math.sumPrecise(usage.sizes.values());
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
        canvas.text(inner.x, y, typeTexts[type].name, {
            color: isSelected ? 'text' : 'muted',
            bold: isSelected,
        });
        const x = inner.x + 17;
        const width = inner.width - 17;
        // a bit before and after it, so that the line shows when Appwrite is back.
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
    if (type === 'hot') return 'on all the time';
    if (!estimate) {
        return type === 'semi-hot' ? 'waits until done' : 'off until done';
    }
    const time = formatDuration(estimate.downtime);
    return type === 'semi-hot' ? `waits ${time}` : `off ${time}`;
}

function drawThisBackup(
    canvas: Canvas,
    rect: Rect,
    { install, backups, usage }: Overview,
    { type, encrypt }: BackupChoice,
): void {
    const inner = canvas.panel(rect, 'This backup');
    const bytes = usage && Math.sumPrecise(usage.sizes.values());
    const estimate = estimateBackup(type, backups, bytes);
    const shortage =
        install && usage && checkSpace(usage, install.databases, type);
    const free = usage && formatSize(usage.folder.free);
    let row = drawFacts(canvas, inner, [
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
    drawKey(canvas, inner.x + inner.width - 3, row - 1, 'E');
    const [first, ...others] = install?.notCovered ?? [];
    if (first) {
        row = drawFacts(canvas, { ...inner, y: row }, [
            {
                label: 'Not in it',
                value: others.length
                    ? `${first} and ${others.length} more`
                    : first,
                color: 'warn',
            },
        ]);
        // a small window only has room for one of them.
        if (canvas.size === 'small') return;
    }
    canvas.paragraph(
        { ...inner, y: row + 1 },
        encrypt
            ? 'Nobody can open it without the passphrase, not even you. Keep that somewhere else.'
            : 'Anyone with the file can read your data and keys, and it can’t be shared.',
        { color: 'muted' },
    );
}
