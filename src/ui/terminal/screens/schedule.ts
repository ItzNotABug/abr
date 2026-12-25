import {
    logFile,
    passphraseFile,
    runTimes,
    type DailyBackup,
} from '../../../backup/schedule';
import { sum } from '../../../backup/backup';
import { estimateBackup } from '../../../backup/estimate';
import { backupTypes, type BackupType } from '../../../backup/types';
import { formatDuration, formatSize } from '../../../format';
import { tasks, timeZone, until } from '../../text';
import type { Overview } from '../../ui';
import { below, clamp, columns, type Canvas, type Rect } from '../canvas';
import { Choice } from '../choice';
import { drawDisk, drawFacts, drawOptions, type Option } from '../panels';
import type { Screen, Status } from '../window';
import { drawBenefits } from './type';

function typeOf({ type }: DailyBackup): BackupType {
    return backupTypes.find(({ id }) => id === type) ?? backupTypes[0]!;
}

/** When, how & how many: everything about the daily backup at once. */
export function scheduleScreen(
    wanted: DailyBackup,
    overview: Overview,
    status: () => Status,
    onDone: (plan: DailyBackup | 'off') => void,
    onBack: () => void,
): Screen {
    const plan = { ...wanted };
    const { schedule } = overview;
    const time: Option = {
        label: 'Every day at',
        detail: `The server’s time, ${timeZone}`,
    };
    const type: Option = { label: 'Type', detail: '' };
    const encrypted: Option = { label: 'Encrypted', detail: '' };
    const kept: Option = {
        label: 'Keep the newest',
        detail: 'Backups you make yourself stay',
    };
    const off: Option = { label: 'Turn it off', detail: 'Your backups stay' };
    const end = schedule ? [off] : [];
    const choice = new Choice([time, type, encrypted, kept, ...end]);

    /** @param step 1 for the next value, -1 for the one before. */
    const change = (step: number) => {
        const { selected } = choice;
        if (selected === time) plan.daily = shift(plan.daily, step * 15);
        if (selected === encrypted) plan.encrypt = !plan.encrypt;
        if (selected === kept) plan.keep = clamp(plan.keep + step, 1, 9999);
        if (selected === type) {
            const at = backupTypes.indexOf(typeOf(plan)) + step;
            plan.type = backupTypes.at(at % backupTypes.length)?.id ?? 'hot';
        }

        time.value = plan.daily;
        type.value = plan.type;
        type.detail = typeOf(plan).downtime;
        encrypted.value = plan.encrypt ? 'yes' : 'no';
        encrypted.detail = schedule?.encrypt
            ? 'With the saved passphrase'
            : 'You choose a passphrase next';
        if (!plan.encrypt) encrypted.detail = 'Anyone with a file can read it';
        kept.value = String(plan.keep);
    };
    // changes nothing, but shows the values.
    change(0);

    return {
        title: tasks.schedule,
        status,
        draw(canvas, body) {
            const isSmall = canvas.size === 'small';
            const [left, right] = columns(canvas, body);
            const gap = isSmall ? 0 : 1;
            const upper = choice.items.length * (2 + gap) + 2;
            const lower = {
                y: body.y + upper,
                height: Math.min(body.height - upper, 12),
            };
            drawOptions(
                canvas,
                canvas.panel({ ...left, height: upper }, 'When and how?'),
                choice,
                { gap },
            );
            drawDay(canvas, { ...right, height: upper }, plan, overview);
            drawBenefits(canvas, { ...left, ...lower }, typeOf(plan));
            drawKept(canvas, { ...right, ...lower }, plan, overview);
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            ...(choice.selected === off
                ? []
                : [{ key: '←→', action: 'change' }]),
            {
                key: 'Enter',
                action: choice.selected === off ? 'turn it off' : 'save',
            },
            { key: 'Esc', action: 'back' },
        ],
        onKey(key) {
            choice.press(key);
            if (key.name === 'left') change(-1);
            if (key.name === 'right') change(1);
            if (key.name === 'escape') onBack();
            if (key.name === 'return') {
                onDone(choice.selected === off ? 'off' : plan);
            }
        },
    };
}

function shift(daily: string, by: number): string {
    const [hours = 0, minutes = 0] = daily.split(':').map(Number);
    // a day without a change of the clocks.
    const time = new Date(2000, 0, 1, hours, minutes + by);
    return time.toTimeString().slice(0, 5);
}

/** The time in large digits, & what follows from the plan. */
export function drawDay(
    canvas: Canvas,
    rect: Rect,
    plan: DailyBackup,
    { backups, measure, schedule }: Overview,
): void {
    const { daily, encrypt } = plan;
    const title = schedule ? 'Every day' : 'Not on yet';
    const inner = canvas.panel(rect, title, { right: timeZone });
    canvas.large(inner.x, inner.y, daily, 'accent');
    const bytes = measure && sum(measure.sizes.values());
    const estimate = estimateBackup(typeOf(plan), backups, bytes);
    drawFacts(canvas, below(inner, inner.y + 4), [
        { label: 'Next', value: until(runTimes(daily).next), color: 'text' },
        {
            label: 'Takes',
            value: estimate
                ? `about ${formatDuration(estimate.duration)}`
                : 'known afterwards',
        },
        { label: 'Log', value: logFile },
        ...(encrypt ? [{ label: 'Passphrase', value: passphraseFile }] : []),
    ]);
}

/** Which backups stay, & whether the disk has room for them. */
export function drawKept(
    canvas: Canvas,
    rect: Rect,
    { type, keep }: DailyBackup,
    { backups, measure }: Overview,
): void {
    const inner = canvas.panel(rect, 'What stays');
    const { x, y, width } = inner;
    const start = canvas.text(x, y, '· · · ', { color: 'muted' });
    const shown = Math.min(keep, Math.floor((width - 6) / 2));
    canvas.text(start, y, '■ '.repeat(shown), { color: 'accent' });
    const text = `The newest ${keep}, and those you make yourself`;
    canvas.text(x, y + 1, text, { color: 'soft', max: width });
    if (!measure) return;
    const last = backups.find(({ details }) => details?.type === type);
    const size = (last ?? backups[0])?.size ?? 0;
    const there = backups.filter(({ details }) => details?.scheduled).length;
    // the oldest one is only deleted once the new one is complete.
    const added = Math.max(1, keep + 1 - there) * size;
    const { free } = measure.folder;
    drawDisk(canvas, { ...inner, y: y + 3 }, measure.folder, {
        added,
        isTight: added > free,
        text: size
            ? `${formatSize(free)} free, they need ${formatSize(added)} more`
            : `${formatSize(free)} free`,
    });
}
