import { sum } from '../../../backup/backup';
import { formatDuration, formatShortTime, formatSize } from '../../../format';
import type { RestorePlan } from '../../../restore/restore';
import {
    keptFacts,
    lostChanges,
    lostForGood,
    missesOverride,
    plural,
    noOverride,
    volumeLabel,
} from '../../text';
import { length, type Canvas, type Rect } from '../canvas';
import { Choice } from '../choice';
import { drawFacts, drawNote, type Fact } from '../panels';
import type { Color } from '../theme';
import { serverName, type Screen, type Status } from '../window';

type Answer = 'backup' | 'restore' | 'back';

/** One row of what's here now & what the backup has instead. */
interface Row {
    label: string;
    now: string;
    then: string;
    /** Only here or only in the backup. */
    isDifferent: boolean;
}

const status: Status = {
    mark: '!',
    text: 'Nothing is changed yet. The next step deletes.',
    color: 'warn',
    alert: true,
};

/** The last look before a restore deletes what's here. Pressing Enter twice by habit must not get past it. */
export function confirmScreen(
    plan: RestorePlan,
    onAnswer: (answer: Answer) => void,
): Screen {
    const { removal, file } = plan;
    const deletes = removal.volumes.length > 0 || removal.containers.length > 0;
    // a backup needs the install's files.
    const canBackUp = deletes && removal.folder;
    const safe = canBackUp
        ? {
              answer: 'backup' as const,
              label: 'Back up this server first',
              detail: 'Then you’re back here. Recommended.',
          }
        : {
              answer: 'back' as const,
              label: 'Go back',
              detail: 'Nothing happens.',
          };
    const go = {
        answer: 'restore' as const,
        label: deletes ? 'Delete and restore' : 'Restore',
        detail: deletes
            ? `Type the server’s name, ${serverName}:`
            : 'Nothing here is in its way.',
    };
    const choice = new Choice<typeof safe | typeof go>(
        deletes ? [safe, go] : [go, safe],
    );
    let typed = '';
    let problem = '';
    const isTyping = () => deletes && choice.selected === go;

    return {
        title: 'Restore',
        status: () =>
            deletes
                ? status
                : { mark: '✓', text: 'The backup is fine', color: 'good' },
        draw(canvas, rect) {
            const isSmall = canvas.size === 'small';
            const rows = compare(plan);
            const tables = Math.min(
                { small: 8, medium: 11, large: 17 }[canvas.size],
                rows.length + (isSmall ? 2 : 3),
            );
            drawTables(
                canvas,
                { ...rect, height: tables },
                plan,
                rows,
                deletes,
            );

            let y = rect.y + tables + (isSmall ? 0 : 1);
            const lost = lostChanges(plan);
            if (lost && file.createdAt) {
                drawTimeLine(canvas, { ...rect, y }, file.createdAt, lost);
                y += isSmall ? 2 : 3;
            }
            const answersHeight = canvas.size === 'large' ? 8 : 6;
            const lowest = rect.y + rect.height - answersHeight;
            const end = drawFacts(
                canvas,
                { ...rect, y, height: lowest - y },
                facts(plan, deletes, canvas.size === 'large'),
            );
            // right below the facts, also in a tall window.
            const answers = Math.min(lowest, end + 1);
            drawAnswers(
                canvas,
                { ...rect, y: answers, height: answersHeight },
                choice,
                deletes,
                isTyping() ? typed : null,
                problem,
            );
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
            if (!isTyping()) return onAnswer(choice.selected.answer);
            if (typed.trim().toLowerCase() === serverName.toLowerCase()) {
                return onAnswer('restore');
            }
            problem = typed
                ? 'That’s not this server’s name.'
                : 'Type the name first.';
        },
        isTyping,
        onText(text) {
            typed += text;
        },
    };
}

/** What differs first: that's what a person has to see. */
function compare({ contents, current, removal }: RestorePlan): Row[] {
    const names = new Set([
        ...removal.volumes.map(({ name }) => name),
        ...contents.volumes.keys(),
    ]);
    const rows = [...names].map((name) => {
        const now = current.get(name);
        const then = contents.volumes.get(name);
        return {
            name,
            size: Math.max(now ?? 0, then ?? 0),
            // on an empty server that's true for all, so it says nothing.
            isDifferent:
                current.size > 0 &&
                (now === undefined) !== (then === undefined),
            now: now === undefined ? 'not here' : formatSize(now),
            then: then === undefined ? 'not in this backup' : formatSize(then),
        };
    });
    return rows
        .sort(
            (a, b) =>
                Number(b.isDifferent) - Number(a.isDifferent) ||
                b.size - a.size,
        )
        .map(({ name, now, then, isDifferent }) => ({
            label: volumeLabel(name),
            now,
            then,
            isDifferent,
        }));
}

function drawTables(
    canvas: Canvas,
    { x, y, width, height }: Rect,
    plan: RestorePlan,
    rows: Row[],
    deletes: boolean,
): void {
    const { file, contents, current } = plan;
    const half = Math.floor((width - 4) / 2);
    const left = canvas.panel(
        { x, y, width: half, height },
        deletes ? 'Deleted: this server now' : 'This server now',
        {
            right: deletes ? formatSize(sum(current.values())) : 'empty',
            ...(deletes
                ? {
                      border: 'heavy' as const,
                      color: 'warn' as const,
                      titleColor: 'warn' as const,
                  }
                : {}),
        },
    );
    const right = canvas.panel(
        { x: x + half + 4, y, width: width - half - 4, height },
        `Put back: ${file.createdAt ? formatShortTime(file.createdAt).trim() : 'the backup'}`,
        { right: formatSize(sum(contents.volumes.values())) },
    );
    const shown = rows.slice(
        0,
        rows.length > left.height ? left.height - 1 : left.height,
    );
    shown.forEach(({ label, now, then, isDifferent }, i) => {
        const row = left.y + i;
        const color: Color = isDifferent ? 'text' : 'muted';
        for (const [inner, value] of [
            [left, now],
            [right, then],
        ] as const) {
            if (isDifferent) canvas.text(inner.x, row, '!', { color: 'warn' });
            canvas.text(inner.x + 2, row, label, {
                color,
                max: inner.width - length(value) - 3,
            });
            canvas.textRight(inner.x + inner.width, row, value, { color });
        }
        canvas.text(x + half + 1, row, '→', { color: 'muted' });
    });
    if (rows.length > shown.length) {
        const more = `${rows.length - shown.length} more`;
        const row = left.y + shown.length;
        canvas.text(left.x + 2, row, more, { color: 'muted' });
        canvas.text(right.x + 2, row, more, { color: 'muted' });
    }
}

/** The time between the backup & now, which a restore takes away. */
function drawTimeLine(
    canvas: Canvas,
    { x, y, width }: Rect,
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

function facts(plan: RestorePlan, deletes: boolean, hasRoom: boolean): Fact[] {
    const { file, contents } = plan;
    const version = file.details?.appwrite;
    const last = file.details?.restoreDowntime;
    return [
        ...lostForGood(plan).map((lost) => ({
            label: 'Lost',
            value: `${lost}, for good. This backup doesn’t have it.`,
            color: 'warn' as const,
        })),
        ...(deletes
            ? [
                  {
                      label: 'Downtime',
                      value: `Appwrite is off until the restore is done${last ? `, ${formatDuration(last)} last time` : ''}`,
                  },
              ]
            : []),
        ...keptFacts(plan).map(([label, value]) => ({ label, value })),
        ...(hasRoom
            ? [
                  {
                      label: 'Put back',
                      value: `${version ? `Appwrite ${version}, ` : ''}${plural(contents.volumes.size, 'volume')} and ${plural(contents.files.length, 'file')}`,
                  },
                  {
                      label: 'Checked',
                      value: 'ABR read the whole backup, nothing in it is damaged',
                  },
              ]
            : []),
        ...(missesOverride(plan)
            ? [{ label: 'Missing', value: noOverride, color: 'warn' as const }]
            : []),
    ];
}

function drawAnswers(
    canvas: Canvas,
    rect: Rect,
    choice: Choice<{ answer: Answer; label: string; detail: string }>,
    deletes: boolean,
    typed: string | null,
    problem: string,
): void {
    canvas.panel(
        rect,
        '',
        deletes ? { border: 'heavy', color: 'warn' } : undefined,
    );
    const x = rect.x + 2;
    const width = rect.width - 4;
    // each answer with its explanation below it, or next to it.
    const isTall = canvas.size === 'large';
    choice.items.forEach((item, i) => {
        const y = rect.y + 1 + i * (isTall ? 3 : 2);
        const below = isTall ? y + 1 : y;
        const isSelected = item === choice.selected;
        const on: Color = isSelected ? 'raised' : 'base';
        if (isSelected) {
            canvas.fill({ x, y, width, height: below - y + 1 }, on);
            for (let row = y; row <= below; row++) {
                canvas.text(x, row, '▌', {
                    on,
                    color: deletes ? 'warn' : 'accent',
                });
            }
        }
        canvas.text(x + 2, y, item.label, { on, bold: isSelected });
        const end = canvas.text(x + (isTall ? 2 : 30), below, item.detail, {
            on,
            color: isSelected ? 'soft' : 'muted',
        });
        if (item.answer !== 'restore' || typed === null) return;
        const cursor = canvas.text(end + 1, below, typed, {
            on,
            bold: true,
            max: Math.max(0, x + width - end - 2),
        });
        canvas.text(cursor, below, '▏', { on, color: 'warn' });
    });
    if (problem) {
        drawNote(
            canvas,
            {
                x: x + (isTall ? 2 : 30),
                y: rect.y + (isTall ? 6 : 4),
                width: width - 30,
            },
            '!',
            problem,
            { color: 'warn' },
        );
    }
}
