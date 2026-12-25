import { encode } from 'uqr';
import { formatClock, formatSize } from '../../../format';
import { curlCommand, linkTo, shareUser } from '../../../share/link';
import type { Download } from '../../../share/server';
import type { Share } from '../../../share/share';
import { plural, tasks } from '../../text';
import { below, wrap, type Canvas, type Rect } from '../canvas';
import type { Hint, Screen, Status } from '../window';

/** How long a pressed copy key answers in its own hint. */
const answerTime = 2000;

/** When the time left stands out. */
const soon = 2 * 60 * 1000;

/** The link with everything one needs to send it, & who downloads. */
export function shareScreen(
    { file, downloads }: Share,
    status: () => Status,
    copy: (text: string) => void,
): Screen {
    const link = linkTo(file, 'page');
    // the white border is part of the code, cameras need it.
    const code = encode(link, { ecc: 'L', border: 4 });
    let isCodeOpen = false;
    let copied = { key: '', at: 0 };

    const copyHint = (key: string, action: string): Hint => ({
        key,
        // many terminals ignore the request, so it isn't "copied".
        action:
            copied.key === key && Date.now() - copied.at < answerTime
                ? 'sent to your clipboard'
                : action,
    });

    return {
        title: tasks.share,
        status,
        draw(canvas, body) {
            if (isCodeOpen) {
                // alone, in the whole window but the keys.
                canvas.clear();
                const x = Math.floor((canvas.width - code.size) / 2);
                const rows = Math.ceil(code.size / 2);
                const room = canvas.height - 1 - rows;
                canvas.qrCode(x, Math.max(0, Math.floor(room / 2)), code.data);
                return;
            }
            const last = body.y + body.height - 1;
            canvas.text(body.x, last, 'SHA-256', { color: 'muted' });
            canvas.text(body.x + 9, last, file.sha256, { color: 'soft' });

            const y = drawAccess(canvas, body, file, link);
            const rest = below(body, y);
            // as tall as its content, but it may grow a bit.
            const height = Math.min(
                rest.height - 1,
                Math.max(6, downloads.length + 3),
            );
            drawDownloads(canvas, { ...rest, height }, downloads, file.size);
        },
        hints: () =>
            isCodeOpen
                ? [{ key: 'K', action: 'back' }]
                : [
                      copyHint('L', 'copy link'),
                      copyHint('P', 'password'),
                      copyHint('C', 'curl'),
                      { key: 'K', action: 'QR code' },
                      { key: 'Ctrl+C', action: 'stop' },
                  ],
        onKey({ name }) {
            if (name === 'k') isCodeOpen = !isCodeOpen;
            if (name === 'escape') isCodeOpen = false;
            const text = {
                l: link,
                p: file.password,
                c: curlCommand(file),
            }[name];
            if (!text) return;
            copy(text);
            copied = { key: name.toUpperCase(), at: Date.now() };
        },
    };
}

/** What to send in the order one does it, without frames so that it can be selected. Returns the row after it. */
function drawAccess(
    canvas: Canvas,
    { x, y: top, width }: Rect,
    file: Share['file'],
    link: string,
): number {
    const gap = canvas.size === 'small' ? 0 : 1;
    const left = file.deadline - Date.now();
    canvas.text(
        x,
        top,
        file.expired
            ? 'Expired, running downloads may finish'
            : `Open for ${formatClock(left)}`,
        { bold: true, color: left < soon ? 'warn' : 'text' },
    );
    canvas.textRight(x + width, top, formatSize(file.size), { color: 'soft' });

    const inside = { x: x + 3, width: width - 3 };
    let y = top + 1 + gap;
    const step = (number: number, text: string) => {
        canvas.text(x, y, String(number), { color: 'accent', bold: true });
        canvas.text(x + 3, y, text, { color: 'soft' });
        y++;
    };
    step(1, 'Send this link');
    y = canvas.paragraph({ ...inside, y }, link, { bold: true }) + gap;

    step(2, 'Send these another way, for example by phone');
    for (const [label, value] of [
        ['User', shareUser],
        ['Password', file.password],
    ] as const) {
        canvas.text(x + 3, y, label, { color: 'muted' });
        canvas.text(x + 14, y, value, { bold: true });
        y++;
    }
    canvas.text(x + 3, y, 'and the backup’s own passphrase', { color: 'soft' });
    y += 2;

    canvas.text(
        x,
        y,
        'On a server, they can use this instead of the link. It asks for the password:',
        { color: 'muted', max: width },
    );
    y++;
    for (const line of splitCommand(curlCommand(file), inside.width)) {
        canvas.text(inside.x, y++, line);
    }
    return y + gap;
}

/** A command over several rows. It can still be copied as one if it breaks between its arguments. */
function splitCommand(command: string, width: number): string[] {
    const address = command.lastIndexOf(" '");
    return [
        ...wrap(`${command.slice(0, address)} \\`, width),
        ...wrap(command.slice(address + 1), width),
    ];
}

function drawDownloads(
    canvas: Canvas,
    rect: Rect,
    downloads: Download[],
    size: number,
): void {
    if (rect.height < 3) return;
    const count = (state: Download['state']) =>
        downloads.filter((download) => download.state === state).length;
    const inner = canvas.panel(rect, 'Downloads', {
        right: downloads.length
            ? `${count('running')} running, ${count('finished')} finished`
            : undefined,
    });
    if (!downloads.length) {
        canvas.paragraph(
            inner,
            'None yet. It may take a minute until the link opens everywhere.',
            { color: 'muted' },
        );
        return;
    }
    // the last row tells about those that don't fit.
    const rows =
        downloads.length > inner.height ? inner.height - 1 : inner.height;
    const shown = downloads.slice(-rows);
    if (shown.length < downloads.length) {
        const more = plural(downloads.length - rows, 'earlier download');
        canvas.text(inner.x, inner.y + rows, more, { color: 'muted' });
    }
    shown.forEach((download, i) => {
        const { from, state } = download;
        const y = inner.y + i;
        const end = inner.x + inner.width;
        const sent = download.sent();
        canvas.text(inner.x, y, from, { color: 'soft', max: 16 });
        canvas.textRight(end, y, formatSize(sent), { color: 'soft' });
        const x = inner.x + 17;
        if (state === 'finished') {
            canvas.text(x, y, '✓ finished', { color: 'good' });
        } else if (state === 'stopped') {
            canvas.text(x, y, 'stopped, can go on', { color: 'muted' });
        } else {
            const width = inner.width - 17 - 16;
            canvas.bar(x, y, width, sent / size, 'accentArea');
            canvas.textRight(
                x + width + 5,
                y,
                `${Math.floor((sent / size) * 100)}%`,
                { color: 'soft' },
            );
        }
    });
}
