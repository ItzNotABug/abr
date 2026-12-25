import { encode } from 'uqr';
import { formatCountdown, formatSize } from '../../../format';
import { curlCommand, linkTo, shareUser } from '../../../share/link';
import type { Download } from '../../../share/server';
import type { Share } from '../../../share/share';
import { wrap, type Canvas, type Rect } from '../canvas';
import type { Hint, Screen, Status } from '../window';

/** How long a pressed copy key answers in its own hint. */
const answerTime = 2000;

/** The link with everything one needs to send it, & who downloads. */
export function shareScreen(
    { file, downloads }: Share,
    status: () => Status,
    copy: (text: string) => void,
): Screen {
    const link = linkTo(file, 'page');
    // the white border is part of the code, cameras need it.
    const code = encode(link, { ecc: 'L', border: 4 });
    const openedAt = Date.now();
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
    const codeRows = Math.ceil(code.size / 2);

    return {
        title: 'Share',
        status,
        draw(canvas, body) {
            const { x, width } = body;
            if (isCodeOpen) {
                // alone, in the whole window but the keys.
                canvas.fill(
                    { x: 0, y: 0, width: canvas.width, height: canvas.height },
                    'base',
                );
                canvas.qrCode(
                    Math.floor((canvas.width - code.size) / 2),
                    0,
                    code.data,
                );
                return;
            }

            // without a frame, so that it can be selected.
            const lines = wrap(link, width);
            lines.forEach((line, i) =>
                canvas.text(x, body.y + i, line, { bold: true }),
            );
            const top = body.y + lines.length + 1;
            const bottom = body.y + body.height - 1;
            canvas.text(x, bottom, 'SHA-256', { color: 'muted' });
            canvas.text(x + 9, bottom, file.sha256, { color: 'soft' });

            const isTall =
                canvas.size === 'large' && bottom - top - codeRows >= 8;
            const hasCode = canvas.size !== 'small' && codeRows <= bottom - top;
            // framed like everything else, if there's room for it.
            const frame = isTall ? 1 : 0;
            if (isTall) {
                canvas.panel(
                    { x, y: top, width: code.size + 2, height: codeRows + 2 },
                    'The link as a code',
                );
            }
            if (hasCode) canvas.qrCode(x + frame, top + frame, code.data);
            const left = hasCode ? code.size + 2 + frame : 0;
            const right = { x: x + left, width: width - left };

            // the downloads go below the code if there's room, else below the access.
            const access = isTall ? codeRows + 2 : hasCode ? 13 : 8;
            drawAccess(
                canvas,
                { ...right, y: top, height: access },
                { file, openedAt },
                isTall,
            );
            drawDownloads(
                canvas,
                {
                    ...(isTall ? body : right),
                    y: top + access,
                    height: bottom - top - access,
                },
                downloads,
                file.size,
            );
        },
        hints: () =>
            isCodeOpen
                ? [{ key: 'K', action: 'back' }]
                : [
                      copyHint('L', 'copy link'),
                      copyHint('P', 'password'),
                      copyHint('C', 'curl'),
                      { key: 'K', action: 'code' },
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

/** How long the link is open & what to send, in the order one does it. */
function drawAccess(
    canvas: Canvas,
    rect: Rect,
    { file, openedAt }: Pick<Share, 'file'> & { openedAt: number },
    isLarge: boolean,
): void {
    const left = file.deadline - Date.now();
    const inner = canvas.panel(
        rect,
        file.expired
            ? 'Expired, running downloads may finish'
            : `Open for ${formatCountdown(left)}`,
        { right: formatSize(file.size) },
    );
    const { x, width } = inner;
    canvas.bar(
        x,
        inner.y,
        width,
        left / (file.deadline - openedAt),
        'accentArea',
    );

    const gap = canvas.size === 'small' ? 0 : 1;
    let y = inner.y + 1 + gap;
    const step = (number: number, text: string) => {
        canvas.text(x, y, String(number), { color: 'accent', bold: true });
        canvas.text(x + 3, y, text, { max: width - 3 });
        y += 1;
    };
    const field = (label: string, value: string) => {
        const height = isLarge ? 3 : 1;
        const on = 'raised';
        canvas.fill({ x: x + 3, y, width: width - 3, height }, on);
        const row = y + (isLarge ? 1 : 0);
        canvas.text(x + 5, row, label, { on, color: 'muted' });
        canvas.text(x + 17, row, value, { on, bold: true });
        y += height + (isLarge ? 1 : 0);
    };

    step(1, 'Send the link, or let them scan the code');
    y += gap;
    step(2, 'Send these another way, for example by phone');
    if (isLarge) y += 1;
    field('User', shareUser);
    field('Password', file.password);
    if (!isLarge) y += gap;
    step(3, 'They need the backup’s passphrase too');
}

function drawDownloads(
    canvas: Canvas,
    rect: Rect,
    downloads: Download[],
    size: number,
): void {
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
    downloads.slice(-inner.height).forEach((download, i) => {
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
