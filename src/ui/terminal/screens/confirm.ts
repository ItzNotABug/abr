import type { BackupFile } from '../../../archive/library';
import { sum } from '../../../backup/backup';
import { formatShortTime, formatSize } from '../../../format';
import type { RestorePlan } from '../../../restore/restore';
import {
    ago,
    describeTarget,
    keptFacts,
    lostChanges,
    missingFacts,
    unsure,
    plural,
    tasks,
    volumeLabel,
} from '../../text';
import { below, clamp, length, type Canvas, type Rect } from '../canvas';
import { Choice } from '../choice';
import { countRows, drawContents, drawFacts, type Fact } from '../panels';
import type { Color } from '../theme';
import { serverName, type Screen } from '../window';

type Answer = 'backup' | 'restore' | 'back';

interface AnswerOption {
    answer: Answer;
    label: string;
    detail: string;
}

/** Wider tables are hard to read across. */
const tableWidth = 76;
/** The volumes that are the same here & in the backup, the largest ones. */
const sameShown = 4;

/** The word to type before anything is deleted: the server's name, if that says anything & isn't too long to type. */
export function confirmationWord(name: string): string {
    const isName = name && name !== 'localhost' && length(name) <= 40;
    return isName ? name : 'delete';
}

export function isConfirmed(typed: string, word: string): boolean {
    return typed.trim().toLowerCase() === word.toLowerCase();
}

/**
 * The last look before a restore deletes what's here. Pressing Enter twice by habit must not get past it.
 *
 * @param saved the backup that was just made of this server, `null` if there's none.
 */
export function confirmScreen(
    plan: RestorePlan,
    saved: BackupFile | null,
    onAnswer: (answer: Answer) => void,
): Screen {
    const { removal } = plan;
    const deletes = removal.volumes.length > 0 || removal.containers.length > 0;
    // a backup needs an install that can be read.
    const canBackUp = deletes && removal.folder && !removal.problem && !saved;
    const safe: AnswerOption = canBackUp
        ? {
              answer: 'backup',
              label: 'Back up this server first',
              detail: 'Then you’re back here. Recommended.',
          }
        : { answer: 'back', label: 'Go back', detail: 'Nothing happens.' };
    const go: AnswerOption = {
        answer: 'restore',
        label: deletes ? 'Delete and restore' : 'Restore',
        detail: deletes ? '' : 'Nothing here is in its way.',
    };
    const choice = new Choice<AnswerOption>(deletes ? [safe, go] : [go, safe]);
    const word = confirmationWord(serverName);
    let typed = '';
    let problem = '';
    const isTyping = () => deletes && choice.selected === go;

    return {
        title: tasks.restore,
        status: () =>
            deletes
                ? {
                      mark: '!',
                      text: isTyping()
                          ? 'This deletes what’s here'
                          : 'Nothing is deleted yet',
                      color: 'warn',
                      alert: isTyping(),
                  }
                : { mark: '✓', text: 'The backup is fine', color: 'good' },
        draw(canvas, body) {
            const answers = deletes ? 5 : canvas.size === 'small' ? 2 : 3;
            const room = { ...body, height: body.height - answers };
            const end = deletes
                ? drawChanges(canvas, room, plan, saved)
                : drawPutBack(canvas, room, plan);
            // right below the rest, also in a tall window.
            const gap = canvas.size === 'small' ? 0 : 1;
            const y = Math.min(end + gap, body.y + room.height);
            if (deletes) {
                const field = isTyping() ? { typed, problem } : null;
                drawDelete(canvas, { ...body, y }, choice, safe, word, field);
            } else {
                choice.items.forEach((option, i) =>
                    drawAnswer(
                        canvas,
                        { ...body, y: y + i },
                        option,
                        choice.selected === option,
                    ),
                );
            }
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            {
                key: 'Enter',
                action: {
                    backup: 'back up first',
                    back: 'back',
                    restore: deletes ? 'delete and restore' : 'restore',
                }[choice.selected.answer],
            },
            { key: 'Esc', action: 'back, nothing happens' },
        ],
        onKey(key) {
            const { name, ctrl } = key;
            problem = '';
            choice.press(key);
            if (name === 'escape') onAnswer('back');
            if (name === 'backspace') typed = [...typed].slice(0, -1).join('');
            if (ctrl && name === 'u') typed = '';
            if (name !== 'return') return;
            if (!isTyping() || isConfirmed(typed, word)) {
                return onAnswer(choice.selected.answer);
            }
            problem = typed ? 'That’s not it' : 'Type it first';
        },
        isTyping,
        onText(text) {
            typed += text;
            problem = '';
        },
    };
}

/** What's deleted, what comes instead & what else to know. Returns the row after it. */
function drawChanges(
    canvas: Canvas,
    rect: Rect,
    plan: RestorePlan,
    saved: BackupFile | null,
): number {
    const { x, y } = rect;
    const width = Math.min(rect.width, tableWidth);
    const isWide = canvas.size === 'large';
    const gap = canvas.size === 'small' ? 0 : 1;
    const lost = lostChanges(plan);
    const timeRows = lost ? 2 + gap : 0;
    const facts = listFacts(plan, saved);
    // the facts come first if there isn't room for all of it: the table can put volumes together.
    const factRows = isWide ? 0 : countRows(facts, width) + gap;
    const frame = 4 + gap;
    const rows = listChanges(
        plan,
        clamp(rect.height - timeRows - factRows - frame, 2, 9),
        saved,
    );
    const table = { x, y, width, height: rows.length + frame };
    if (isWide) {
        const side = { ...table, x: x + width + 1 };
        side.width = rect.width - width - 1;
        // both as tall as the longer one.
        table.height = Math.max(
            table.height,
            countRows(facts, side.width - 4) + 3,
        );
        side.height = table.height;
        drawFacts(canvas, canvas.panel(side, 'What to know'), facts);
    }
    drawTable(canvas, table, plan, rows);
    let end = y + table.height;
    if (lost && plan.file.createdAt) {
        const line = { x, y: end + gap, width: isWide ? rect.width : width };
        drawTimeLine(canvas, line, plan.file.createdAt, lost);
        end += timeRows;
    }
    if (isWide) return end;
    return drawFacts(canvas, { ...below(rect, end + gap), width }, facts);
}

/** A row of the table: what's here now, & what the backup has instead. */
interface Change {
    label: string;
    now: string;
    then: string;
    isLost?: boolean;
}

/** What differs first, then the largest volumes, then all others together. */
function listChanges(
    { contents, current, removal }: RestorePlan,
    limit: number,
    saved: BackupFile | null,
): Change[] {
    const names = new Set([
        ...removal.volumes.map(({ name }) => name),
        ...contents.volumes.keys(),
    ]);
    const volumes = [...names]
        .map((name) => ({
            name,
            now: current.get(name),
            then: contents.volumes.get(name),
        }))
        .sort(
            (a, b) =>
                Math.max(b.now ?? 0, b.then ?? 0) -
                Math.max(a.now ?? 0, a.then ?? 0),
        );
    const isSame = ({ now, then }: (typeof volumes)[number]) =>
        now !== undefined && then !== undefined;
    // what's lost before what's new.
    const different = volumes
        .filter((volume) => !isSame(volume))
        .sort((a, b) => Number(!b.then) - Number(!a.then));
    const same = volumes.filter(isSame);
    const fitting = [...different, ...same.slice(0, sameShown)];
    const alone =
        fitting.length > limit || same.length > sameShown
            ? fitting.slice(0, limit - 1)
            : fitting;
    const rest = volumes.filter((volume) => !alone.includes(volume));
    const total = (all: typeof volumes, side: 'now' | 'then') =>
        formatSize(sum(all.map((volume) => volume[side] ?? 0)));
    return [
        ...alone.map(({ name, now, then }) => ({
            label: volumeLabel(name),
            now: now === undefined ? 'not here' : formatSize(now),
            then:
                then !== undefined
                    ? formatSize(then)
                    : saved?.details && name in saved.details.volumes
                      ? 'only in the new backup'
                      : 'nothing, it’s gone for good',
            isLost: then === undefined,
        })),
        ...(rest.length
            ? [
                  {
                      label: `${rest.length} more`,
                      now: total(rest, 'now'),
                      then: total(rest, 'then'),
                  },
              ]
            : []),
        {
            label: 'Together',
            now: total(volumes, 'now'),
            then: total(volumes, 'then'),
        },
    ];
}

function drawTable(
    canvas: Canvas,
    rect: Rect,
    { file }: RestorePlan,
    rows: Change[],
): void {
    const inner = canvas.panel(rect, 'What happens to your data');
    const now = inner.x + 32;
    const then = now + 8;
    canvas.textRight(now, inner.y, 'deleted', { color: 'muted' });
    const from = file.createdAt && formatShortTime(file.createdAt).trim();
    canvas.text(then, inner.y, `put back${from ? `, from ${from}` : ''}`, {
        color: 'muted',
    });
    rows.forEach((row, i) => {
        const isTotal = i === rows.length - 1;
        // a line between the volumes & their sum.
        const y = inner.y + 1 + i + (isTotal ? 1 : 0);
        if (isTotal) {
            canvas.text(inner.x, y - 1, '─'.repeat(inner.width), {
                color: 'line',
            });
        }
        const color: Color = row.isLost ? 'warn' : isTotal ? 'text' : 'soft';
        if (row.isLost) canvas.text(inner.x, y, '!', { color });
        canvas.text(inner.x + 2, y, row.label, { color, max: 20 });
        canvas.textRight(now, y, row.now, { color });
        canvas.text(then, y, row.then, { color });
    });
}

/** The time between the backup & now, which a restore takes away. */
function drawTimeLine(
    canvas: Canvas,
    { x, y, width }: Omit<Rect, 'height'>,
    from: Date,
    lost: string,
): void {
    const start = formatShortTime(from).trim();
    const end = `now, ${formatShortTime(new Date()).trim()}`;
    canvas.text(x, y, start, { color: 'soft' });
    canvas.textRight(x + width, y, end, { color: 'soft' });
    const text = ` ${lost} of changes are lost `;
    canvas.text(x, y + 1, `●${'━'.repeat(width - 2)}○`, { color: 'warn' });
    canvas.text(x + Math.floor((width - length(text)) / 2), y + 1, text, {
        color: 'warn',
        bold: true,
    });
}

/** What the table can't say. The first ones matter most, as a small window may not have room for all. */
function listFacts(plan: RestorePlan, saved: BackupFile | null): Fact[] {
    const { removal, otherServices, folder } = plan;
    return [
        { label: 'Replaces', value: describeTarget(plan) },
        ...(removal.isUnsure
            ? [{ label: 'Check', value: unsure, color: 'warn' as const }]
            : []),
        ...(removal.problem
            ? [
                  {
                      label: 'Problem',
                      value: removal.problem,
                      color: 'warn' as const,
                  },
              ]
            : []),
        ...(saved?.createdAt
            ? [
                  {
                      label: 'Saved',
                      value: `✓ This server, ${ago(saved.createdAt)}, ${formatSize(saved.size)}. You can come back to it`,
                      color: 'good' as const,
                  },
              ]
            : []),
        ...(otherServices
            ? [
                  {
                      label: 'Services',
                      value: otherServices,
                      color: 'warn' as const,
                  },
              ]
            : []),
        ...missingFacts(plan).map((value) => ({
            label: 'Missing',
            value,
            color: 'warn' as const,
        })),
        ...keptFacts(plan).map(([label, value]) => ({ label, value })),
        ...(folder.images.length
            ? [
                  {
                      label: 'Downloads',
                      value: `${plural(folder.images.length, 'image')} first, Appwrite still runs meanwhile`,
                  },
              ]
            : []),
        {
            label: 'Downtime',
            value: 'Appwrite is off until the restore is done',
        },
    ];
}

/** On an empty server nothing is lost, so it's only about the backup. */
function drawPutBack(canvas: Canvas, rect: Rect, plan: RestorePlan): number {
    const { file, contents } = plan;
    const isSmall = canvas.size === 'small';
    const height = isSmall ? 10 : 14;
    const inner = canvas.panel({ ...rect, height }, 'What gets put back', {
        right: `${formatSize(sum(contents.volumes.values()))} in ${plural(contents.volumes.size, 'volume')}`,
    });
    drawContents(canvas, inner, contents.volumes);
    const version = file.details?.appwrite;
    return drawFacts(canvas, below(rect, rect.y + height + (isSmall ? 0 : 1)), [
        {
            label: 'Backup',
            value: `${version ? `Appwrite ${version}, ` : ''}${file.createdAt ? `${formatShortTime(file.createdAt).trim()}, ${ago(file.createdAt)}` : file.name}`,
        },
        { label: 'Goes to', value: describeTarget(plan) },
        ...listFacts(plan, null).filter(({ label }) =>
            ['Missing', 'Downloads'].includes(label),
        ),
    ]);
}

/** An answer in one row. Returns the column after its label. */
function drawAnswer(
    canvas: Canvas,
    { x, y, width }: Omit<Rect, 'height'>,
    { label, detail }: AnswerOption,
    isSelected: boolean,
): void {
    const on: Color = isSelected ? 'selected' : 'base';
    if (isSelected) {
        canvas.fill(
            { x, y, width: Math.min(width, tableWidth), height: 1 },
            on,
        );
        canvas.text(x, y, '▌', { on, color: 'accent' });
    }
    canvas.text(x + 2, y, label, { on, bold: isSelected });
    canvas.text(x + 30, y, detail, {
        on,
        color: isSelected ? 'soft' : 'muted',
    });
}

/** The safe answer, & the other one in a heavy frame of its own with the field. */
function drawDelete(
    canvas: Canvas,
    { x, y, width }: Rect,
    choice: Choice<AnswerOption>,
    safe: AnswerOption,
    word: string,
    field: { typed: string; problem: string } | null,
): void {
    drawAnswer(canvas, { x, y, width }, safe, choice.selected === safe);
    const isSelected = field !== null;
    const frame = {
        x,
        y: y + 1,
        width: Math.min(width, tableWidth),
        height: 4,
    };
    canvas.panel(frame, 'Delete and restore', {
        border: 'heavy',
        color: isSelected ? 'warn' : 'line',
        titleColor: isSelected ? 'warn' : 'soft',
    });
    const label = word === serverName ? 'this server’s name' : 'this word';
    const value = x + 30;
    const color: Color = isSelected ? 'soft' : 'muted';
    canvas.text(x + 2, y + 2, `Type ${label}:`, { color });
    canvas.text(value, y + 2, word, { color, bold: isSelected });
    if (!field) return;
    const on = 'raised';
    canvas.fill({ x: x + 2, y: y + 3, width: frame.width - 4, height: 1 }, on);
    canvas.text(x + 2, y + 3, '▌', { on, color: 'warn' });
    canvas.text(x + 4, y + 3, field.problem, { on, color: 'warn' });
    const end = canvas.text(value, y + 3, field.typed, {
        on,
        bold: true,
        max: frame.width - 33,
    });
    canvas.text(end, y + 3, '▏', { on, color: 'warn' });
}
