import { backupTypes } from '../../../archive/details';
import type { DailyBackup } from '../../../backup/schedule';
import { timeZone } from '../../../format';
import type { Overview } from '../../../overview';
import { tasks } from '../../text';
import { clamp, columns } from '../canvas';
import { Choice } from '../choice';
import { drawOptions, type Option } from '../parts/options';
import { drawDay, drawKept } from '../parts/schedule';
import { drawBenefits, typeTexts } from '../parts/types';
import type { Screen } from '../window';

/** When, how and how many: everything about the daily backup at once. */
export function scheduleScreen(
    wanted: DailyBackup,
    overview: Overview,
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
            const at = backupTypes.indexOf(plan.type) + step;
            plan.type = backupTypes.at(at % backupTypes.length) ?? 'hot';
        }
        showValues();
    };
    const showValues = () => {
        time.value = plan.daily;
        type.value = plan.type;
        type.detail = typeTexts[plan.type].downtime;
        encrypted.value = plan.encrypt ? 'yes' : 'no';
        encrypted.detail = schedule?.encrypt
            ? 'With the saved passphrase'
            : 'You choose a passphrase next';
        if (!plan.encrypt) encrypted.detail = 'Anyone with a file can read it';
        kept.value = String(plan.keep);
    };
    showValues();

    return {
        title: tasks.schedule,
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
            drawBenefits(canvas, { ...left, ...lower }, plan.type);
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
    // a day on which the clocks don't change.
    const time = new Date(2000, 0, 1, hours, minutes + by);
    return time.toTimeString().slice(0, 5);
}
