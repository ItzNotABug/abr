import { backupsDir } from '../../../archive/library';
import { estimateBackup, roomForBackups } from '../../../backup/estimate';
import { checkSpace } from '../../../backup/space';
import { backupTypes } from '../../../backup/types';
import { sum } from '../../../backup/backup';
import { formatDuration, formatShortTime, formatSize } from '../../../format';
import { ago, plural, shareable, timeSince } from '../../text';
import type { CommandName, Overview } from '../../ui';
import { columns, length, type Canvas, type Rect } from '../canvas';
import { Choice, hasItems } from '../choice';
import {
    drawBackups,
    drawContents,
    drawFacts,
    drawHistory,
    drawHistoryAxis,
    drawSizes,
    drawOptions,
    drawVolumes,
    type Fact,
    type Option,
} from '../panels';
import { serverName, type Screen } from '../window';

interface CommandOption extends Option {
    command: CommandName;
}

/** How tall the sizes of the last weeks are, in large windows. */
const sizeRows = 4;

const week = 7 * 24 * 60 * 60 * 1000;

/** The first screen: whether everything is fine, what one can do & what that would mean. */
export function startScreen(
    overview: Overview,
    onChoose: (command: CommandName) => void,
    onQuit: () => void,
): Screen {
    const options = commandOptions(overview);
    const choice = new Choice<CommandOption>(options);
    return {
        draw(canvas) {
            const { width, height, size } = canvas;
            const top = size === 'small' ? 4 : 5;
            if (size === 'small') drawShortHeader(canvas, overview);
            else drawHeader(canvas, overview);

            const [left, right] = columns(canvas, {
                x: 1,
                y: top,
                width: width - 2,
                height: height - 2 - top,
            });
            const upper = { small: 10, medium: 12, large: 15 }[size];
            // the history or the facts, with their frame. A tall window doesn't stretch them.
            const { history, facts } = {
                small: { history: 0, facts: 7 },
                medium: { history: 3, facts: 7 },
                large: { history: sizeRows + 2, facts: 9 },
            }[size];
            const content =
                Math.max(history + overview.backups.length, facts) + 3;
            const lower = {
                y: top + upper,
                height: Math.min(left.height - upper, content),
            };
            drawOptions(
                canvas,
                canvas.panel(
                    { ...left, height: upper },
                    'What do you want to do?',
                ),
                choice,
            );
            drawBackupsPanel(canvas, { ...left, ...lower }, overview);
            drawPreview[choice.selected.command](
                canvas,
                { ...right, height: upper },
                { ...right, ...lower },
                overview,
            );
        },
        hints: () => [
            { key: '↑↓', action: 'choose' },
            { key: 'Enter', action: choice.selected.label.toLowerCase() },
            { key: '?', action: 'all keys' },
            { key: 'Q', action: 'quit' },
        ],
        onKey(key) {
            choice.press(key);
            const byLetter = options.find(
                (option) => option.key?.toLowerCase() === key.name,
            );
            if (byLetter) choice.select(byLetter);
            if (key.name === 'return' || byLetter) {
                onChoose(choice.selected.command);
            }
            if (key.name === 'q') onQuit();
        },
    };
}

function commandOptions({
    install,
    backups,
}: Overview): [CommandOption, ...CommandOption[]] {
    const backup: CommandOption = {
        command: 'backup',
        label: 'Back up',
        detail: 'Save everything to a file',
        key: 'B',
    };
    const others: [CommandOption, CommandOption] = [
        {
            command: 'restore',
            label: 'Restore',
            detail: backups.length
                ? `Go back to one of ${plural(backups.length, 'backup')}`
                : 'Needs a backup in backups/',
            key: 'R',
        },
        {
            command: 'share',
            label: 'Share',
            detail: 'Send one through a link',
            key: 'S',
        },
    ];
    return install ? [backup, ...others] : others;
}

/** Whether there's a backup to fall back on, the reason people open ABR. */
function safety({ install, problem, backups, measure }: Overview): {
    text: string;
    isFine: boolean;
} {
    const last = backups[0]?.createdAt;
    if (!install) {
        return problem
            ? { text: '! This Appwrite can’t be backed up', isFine: false }
            : {
                  text: `There’s no Appwrite in ${process.cwd()}`,
                  isFine: true,
              };
    }
    if (!last) return { text: '! No backup yet', isFine: false };
    const [hot] = backupTypes;
    if (hot && measure && checkSpace(measure, install.databases, hot)) {
        return {
            text: '! The disk may have no room for the next backup',
            isFine: false,
        };
    }
    const isOld = Date.now() - last.getTime() > week;
    return {
        text: `${isOld ? '! ' : ''}Last backup ${ago(last)}`,
        isFine: !isOld,
    };
}

function describeStack({ install, stack, problem }: Overview): {
    text: string;
    isFine: boolean;
} {
    if (!install) {
        return {
            text:
                problem ??
                'Restore one here, or run abr next to the appwrite folder',
            isFine: !problem,
        };
    }
    const name = `Appwrite ${install.version}`;
    if (!stack?.running.length) {
        return { text: `${name} is stopped`, isFine: false };
    }
    const [first, ...others] = stack.notRunning;
    if (first) {
        const all = stack.running.length + stack.notRunning.length;
        return {
            text: `${stack.running.length} of ${all} containers run, not ${first}${others.length ? ` and ${others.length} more` : ''}`,
            isFine: false,
        };
    }
    return {
        text: [
            `${name} is running`,
            plural(stack.running.length, 'container'),
            ...(stack.uptime ? [`up ${stack.uptime}`] : []),
        ].join(', '),
        isFine: true,
    };
}

function describeRoom({ measure, backups }: Overview): string {
    if (!measure) return '';
    const { free } = measure.folder;
    const last = backups[0];
    const more = last ? roomForBackups(free, last.size) : 0;
    return `${formatSize(free)} free${more ? `, room for about ${more} more` : ''}`;
}

function drawHeader(canvas: Canvas, overview: Overview): void {
    canvas.large(1, 1, 'ABR', 'accent');
    const x = 19;
    const end = canvas.width - 1;
    const { text, isFine } = safety(overview);
    // the usual accident is the wrong terminal tab, so where one is stands out too.
    const folder = process.cwd();
    const isLong = length(folder) > 40;
    const place = Math.max(length(serverName), isLong ? 0 : length(folder));
    canvas.text(x, 1, text, {
        bold: true,
        color: isFine ? 'text' : 'warn',
        max: end - x - length(serverName) - 2,
    });
    canvas.textRight(end, 1, serverName, { bold: true });
    if (!isLong) canvas.textRight(end, 2, folder, { color: 'soft' });

    const stack = describeStack(overview);
    const start = overview.install
        ? canvas.text(x, 2, stack.isFine ? '● ' : '! ', {
              color: stack.isFine ? 'good' : 'warn',
          })
        : x;
    canvas.text(start, 2, stack.text, {
        color: 'soft',
        max: end - start - place - 2,
    });
    const room = describeRoom(overview);
    canvas.text(
        x,
        3,
        room && `${room} backups`.replace(/(free) backups$/, '$1'),
        {
            color: 'muted',
        },
    );
}

function drawShortHeader(canvas: Canvas, overview: Overview): void {
    const end = canvas.width - 1;
    canvas.fillRow(0, 'raised');
    const on = 'raised';
    canvas.text(1, 0, 'ABR', { on, color: 'accent', bold: true });
    const x = canvas.text(6, 0, serverName, { on, bold: true, max: 30 }) + 3;
    const { text, isFine } = describeStack(overview);
    const start = overview.install
        ? canvas.text(x, 0, isFine ? '● ' : '! ', {
              on,
              color: isFine ? 'good' : 'warn',
          })
        : x;
    canvas.text(start, 0, text, { on, max: end - start });
    const state = safety(overview);
    const room = describeRoom(overview);
    canvas.text(1, 2, state.text, {
        bold: true,
        color: state.isFine ? 'text' : 'warn',
        max: end - 1 - length(room) - 2,
    });
    canvas.textRight(end, 2, room, { color: 'muted' });
}

function drawBackupsPanel(
    canvas: Canvas,
    rect: Rect,
    { backups }: Overview,
): void {
    const inWords = `${backups.length} in ${backupsDir()}`;
    const inner = canvas.panel(rect, 'Backups', {
        // a long folder is left out, but not the number.
        right:
            length(inWords) + 16 <= rect.width
                ? inWords
                : String(backups.length),
    });
    if (!backups.length) {
        canvas.paragraph(inner, 'None in the backups folder yet.', {
            color: 'muted',
        });
        return;
    }
    const isSmall = canvas.size === 'small';
    const rows = canvas.size === 'large' ? sizeRows : 1;
    const above = isSmall ? 0 : rows + 2;
    if (canvas.size === 'large') {
        drawSizes(canvas, { ...inner, height: rows }, backups);
    } else if (!isSmall) {
        drawHistory(canvas, inner.x, inner.y, backups);
    }
    if (!isSmall) drawHistoryAxis(canvas, inner.x, inner.y + rows);
    drawBackups(
        canvas,
        { ...inner, y: inner.y + above, height: inner.height - above },
        backups,
    );
}

type Preview = (
    canvas: Canvas,
    upper: Rect,
    lower: Rect,
    overview: Overview,
) => void;

/** What each choice means, before one takes it. */
const drawPreview: Record<CommandName, Preview> = {
    backup(canvas, upper, lower, { install, measure, backups }) {
        if (!install) return;
        const { volumes, databases } = install;
        const isSmall = canvas.size === 'small';
        const isLarge = canvas.size === 'large';
        const bytes = measure && sum(measure.sizes.values());
        drawVolumes(
            canvas,
            canvas.panel(upper, 'What gets saved', {
                right: !bytes
                    ? 'measuring'
                    : isSmall
                      ? formatSize(bytes)
                      : `${formatSize(bytes)} in ${plural(volumes.length, 'volume')}`,
            }),
            volumes,
            measure?.sizes ?? null,
            backups[0],
        );

        const inner = canvas.panel(lower, 'This backup');
        const [hot] = backupTypes;
        const estimate = hot && estimateBackup(hot, backups, bytes);
        const size = estimate?.size ?? null;
        const facts: Fact[] = [
            {
                label: 'Size',
                value: size
                    ? `about ${formatSize(size)}${isSmall ? '' : ', like the last one'}`
                    : 'known afterwards',
            },
            ...(estimate
                ? [
                      {
                          label: 'Time',
                          value: `about ${formatDuration(estimate.duration)}`,
                      },
                  ]
                : []),
            {
                label: 'Downtime',
                value: isSmall ? 'none' : 'none, unless you want it',
            },
            ...(isSmall
                ? []
                : [
                      {
                          label: 'Left out',
                          value: 'caches and ClickHouse’s own logs',
                      },
                  ]),
            ...(isLarge
                ? [
                      {
                          label: 'Steps',
                          value: [
                              ...databases.map(
                                  ({ engine }) =>
                                      `${engine.dump ? 'dump' : 'snapshot'} ${engine.name}`,
                              ),
                              'write the file',
                          ].join(', '),
                      },
                  ]
                : []),
        ];
        const row = drawFacts(canvas, inner, facts);
        if (!measure) return;
        const shortage = hot && checkSpace(measure, databases, hot);
        const { free, size: all } = measure.folder;
        const y = isSmall ? row : row + 1;
        const width = Math.min(inner.width - 12, isLarge ? 60 : 40);
        const height = isLarge ? 2 : 1;
        canvas.text(inner.x, y, 'Disk', { color: 'muted' });
        const used = Math.floor(((all - free) / all) * width);
        // what the backup adds, at least a cell so that it shows.
        const added = size ? Math.max(1, Math.round((size / all) * width)) : 0;
        for (let row = y; row < y + height; row++) {
            canvas.bar(
                inner.x + 12,
                row,
                width,
                (used + added) / width,
                shortage ? 'warnArea' : 'accentArea',
            );
            canvas.bar(inner.x + 12, row, used, 1, 'other');
        }
        canvas.text(
            inner.x + 12,
            y + height,
            size
                ? `${isSmall ? '' : `${formatSize(free)} free, `}${formatSize(Math.max(0, free - size))} ${isSmall ? 'free ' : ''}after it`
                : `${formatSize(free)} free`,
            { color: shortage ? 'warn' : 'soft' },
        );
    },

    restore(canvas, upper, lower, { install, backups }) {
        const [newest] = backups;
        if (!newest) {
            canvas.paragraph(
                canvas.panel(upper, 'Restore'),
                'ABR looks for backups in the backups folder next to appwrite. Copy one there first.',
                { color: 'soft' },
            );
            canvas.panel(lower, '');
            return;
        }
        const { createdAt, details, size, encrypted } = newest;
        const map = canvas.panel(upper, 'The newest backup', {
            right: createdAt ? formatShortTime(createdAt).trim() : undefined,
        });
        if (details) {
            drawContents(canvas, map, new Map(Object.entries(details.volumes)));
        } else {
            canvas.paragraph(
                map,
                encrypted
                    ? `${formatSize(size)}. What’s in it shows after the passphrase.`
                    : `${formatSize(size)}. What’s in it shows after a check.`,
                { color: 'soft' },
            );
        }
        drawFacts(canvas, canvas.panel(lower, 'This restore'), [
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
                value: 'until it’s done',
            },
            ...(encrypted
                ? [{ label: 'Asks for', value: 'the backup’s passphrase' }]
                : []),
            {
                label: 'First',
                value: 'you choose a backup, ABR checks it and asks again',
            },
        ]);
    },

    share(canvas, upper, lower, { backups }) {
        const encrypted = shareable(backups);
        const list = canvas.panel(upper, 'Encrypted backups', {
            right: String(encrypted.length),
        });
        if (hasItems(encrypted)) drawBackups(canvas, list, encrypted);
        else {
            canvas.paragraph(
                list,
                'Only encrypted backups can be shared, as the link goes through Cloudflare. Make one first.',
                { color: 'warn' },
            );
        }
        drawFacts(canvas, canvas.panel(lower, 'This link'), [
            {
                label: 'Open for',
                value: '15 minutes',
            },
            {
                label: 'They need',
                value: 'link, password and the backup’s passphrase',
            },
            {
                label: 'Through',
                value: 'Cloudflare, opens no port',
            },
        ]);
    },
};
