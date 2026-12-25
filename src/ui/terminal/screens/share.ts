import { encode } from 'uqr';
import { formatCountdown, formatSize } from '../../../format';
import { curlCommand, linkTo, shareUser } from '../../../share/link';
import type { Download } from '../../../share/server';
import type { Share } from '../../../share/share';
import { wrap, type Canvas, type Rect } from '../canvas';
import { drawFacts } from '../panels';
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

            const hasRoom = canvas.size !== 'small' && codeRows <= bottom - top;
            if (hasRoom) canvas.qrCode(x, top, code.data);
            const left = hasRoom ? code.size + 2 : 0;
            const rect = { x: x + left, width: width - left };
            const isSmall = canvas.size === 'small';
            const access = isSmall ? 5 : 7;
            const advice = isSmall ? 5 : 8;
            drawAccess(
                canvas,
                { ...rect, y: top, height: access },
                { file, openedAt },
            );
            drawDownloads(
                canvas,
                {
                    ...rect,
                    y: top + access,
                    height: bottom - top - access - advice,
                },
                downloads,
                file.size,
            );
            drawAdvice(canvas, {
                ...rect,
                y: bottom - advice,
                height: advice,
            });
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

function drawAccess(
    canvas: Canvas,
    rect: Rect,
    { file, openedAt }: Pick<Share, 'file'> & { openedAt: number },
): void {
    const left = file.deadline - Date.now();
    const inner = canvas.panel(
        rect,
        file.expired
            ? 'Expired, running downloads may finish'
            : `Open for ${formatCountdown(left)}`,
        { right: formatSize(file.size) },
    );
    canvas.bar(
        inner.x,
        inner.y,
        inner.width,
        left / (file.deadline - openedAt),
        'accent',
    );
    drawFacts(
        canvas,
        { ...inner, y: inner.y + (canvas.size === 'small' ? 1 : 2) },
        [
            { label: 'User', value: shareUser },
            { label: 'Password', value: file.password, color: 'text' },
        ],
    );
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
            canvas.bar(x, y, width, sent / size, 'accent');
            canvas.textRight(
                x + width + 5,
                y,
                `${Math.floor((sent / size) * 100)}%`,
                { color: 'soft' },
            );
        }
    });
}

function drawAdvice(canvas: Canvas, rect: Rect): void {
    const inner = canvas.panel(rect, 'How to send it');
    const y = canvas.paragraph(
        inner,
        '1  The link: copy it, or scan the code',
        { color: 'soft' },
    );
    canvas.text(inner.x, y, '2', { color: 'soft' });
    canvas.paragraph(
        { x: inner.x + 3, y, width: inner.width - 3 },
        'The password and the backup’s passphrase: another way, for example by phone',
        { color: 'soft' },
    );
}
