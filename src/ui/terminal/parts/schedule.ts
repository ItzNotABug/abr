import { estimateBackup } from '../../../backup/estimate';
import {
    logFile,
    passphraseFile,
    runTimes,
    type DailyBackup,
} from '../../../backup/schedule';
import { formatDuration, formatSize, timeZone, until } from '../../../format';
import type { Overview } from '../../../overview';
import { below, type Canvas, type Rect } from '../canvas';
import { drawDisk } from './disk';
import { drawFacts } from './facts';

/** The time in large digits, and what follows from the plan. */
export function drawDay(
    canvas: Canvas,
    rect: Rect,
    plan: DailyBackup,
    { backups, usage, schedule }: Overview,
): void {
    const { daily, encrypt } = plan;
    const title = schedule ? 'Every day' : 'Not on yet';
    const inner = canvas.panel(rect, title, { right: timeZone });
    canvas.large(inner.x, inner.y, daily, 'accent');
    const bytes = usage && Math.sumPrecise(usage.sizes.values());
    const estimate = estimateBackup(plan.type, backups, bytes);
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

/** Which backups stay, and whether the disk has room for them. */
export function drawKept(
    canvas: Canvas,
    rect: Rect,
    { type, keep }: DailyBackup,
    { backups, usage }: Overview,
): void {
    const inner = canvas.panel(rect, 'What stays');
    const { x, y, width } = inner;
    const start = canvas.text(x, y, '· · · ', { color: 'muted' });
    const shown = Math.min(keep, Math.floor((width - 6) / 2));
    canvas.text(start, y, '■ '.repeat(shown), { color: 'accent' });
    const text = `The newest ${keep}, and those you make yourself`;
    canvas.text(x, y + 1, text, { color: 'soft', max: width });
    if (!usage) return;
    const last = backups.find(({ details }) => details?.type === type);
    const size = (last ?? backups[0])?.size ?? 0;
    const there = backups.filter(({ details }) => details?.scheduled).length;
    // the oldest one is only deleted once the new one is complete.
    const added = Math.max(1, keep + 1 - there) * size;
    const { free } = usage.folder;
    drawDisk(canvas, { ...inner, y: y + 3 }, usage.folder, {
        added,
        isTight: added > free,
        text: size
            ? `${formatSize(free)} free, they need ${formatSize(added)} more`
            : `${formatSize(free)} free`,
    });
}
