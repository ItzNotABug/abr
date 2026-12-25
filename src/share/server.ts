import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { shareUser, type SharedFile } from './link';
import { errorPage, pagePolicy, sharePage } from './page';

export interface Download {
    /** The visitor's address, from Cloudflare. */
    from: string;
    state: 'running' | 'finished' | 'stopped';
    /** Bytes sent of the file, with those a resumed download had already. */
    sent(): number;
    endedAt: number;
}

export interface ShareServer {
    port: number;
    stop(): void;
}

/**
 * Serves the page at `/<token>/` & the file at `/<token>/<name>`, both behind a password.
 * On localhost only, cloudflared runs on the same server.
 *
 * @param onDownload gets every download, once when it starts & once when it ends.
 * @param onProblem gets errors that don't end the share, e.g. too many open files.
 */
export async function startServer(
    file: SharedFile,
    onDownload: (download: Download) => void,
    onProblem: (message: string) => void,
): Promise<ShareServer> {
    const server = http.createServer((request, response) =>
        answer(request, response, file, onDownload),
    );
    // longer than cloudflared keeps idle connections, 90 s: it may reuse one that's just closed & fail with 502.
    server.keepAliveTimeout = 120_000;
    server.headersTimeout = 125_000;
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
    server.on('error', (error) => onProblem(error.message));
    return {
        port: (server.address() as AddressInfo).port,
        stop() {
            server.closeAllConnections();
            server.close();
        },
    };
}

type Message = [title: string, text: string];

const notFound: Message = [
    'Link not found',
    'Check that the link is complete, or ask the sender for it again.',
];

function answer(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    file: SharedFile,
    onDownload: (download: Download) => void,
): void {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Robots-Tag', 'noindex');
    response.setHeader('Referrer-Policy', 'no-referrer');

    // browsers get a page, curl a line of text.
    const isBrowser = request.headers.accept?.includes('text/html') ?? false;
    const reply = (
        code: number,
        message: Message,
        headers: http.OutgoingHttpHeaders = {},
    ) => {
        response.writeHead(code, {
            'Content-Type': `text/${isBrowser ? 'html' : 'plain'}; charset=utf-8`,
            'Content-Security-Policy': pagePolicy,
            ...headers,
        });
        response.end(
            isBrowser ? errorPage(...message) : `${message.join('. ')}\n`,
        );
    };

    // wrong links look the same with & without the password.
    const [, token, name, ...rest] = (request.url ?? '/')
        .split('?')[0]!
        .split('/');
    if (rest.length || !safeEqual(token, file.token)) {
        return reply(404, notFound);
    }
    if (file.expired) {
        return reply(410, [
            'Link expired',
            'This backup is no longer shared. Ask the sender for a new link.',
        ]);
    }
    if (!safeEqual(credentials(request), `${shareUser}:${file.password}`)) {
        return reply(
            401,
            [
                'Password needed',
                `Sign in with the user ${shareUser} and the password from the sender.`,
            ],
            { 'WWW-Authenticate': 'Basic realm="abr", charset="UTF-8"' },
        );
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        return reply(405, ['Method not allowed', 'Use GET or HEAD.'], {
            Allow: 'GET, HEAD',
        });
    }

    if (name === undefined) {
        return reply(308, ['Moved', 'The page moved.'], {
            Location: `/${file.token}/`,
        });
    }
    if (name === '') {
        response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': pagePolicy,
        });
        response.end(request.method === 'HEAD' ? '' : sharePage(file));
        return;
    }
    if (name !== encodeURIComponent(file.name)) return reply(404, notFound);

    const range = parseRange(request.headers.range, file.size);
    if (range === 'unsatisfiable') {
        return reply(416, ['Range not satisfiable', 'The file is shorter.'], {
            'Content-Range': `bytes */${file.size}`,
        });
    }
    send(request, response, file, range, onDownload);
}

/** Sends the file, or the rest of it to resume a download. */
function send(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    file: SharedFile,
    range: { start: number; end: number } | null,
    onDownload: (download: Download) => void,
): void {
    const { start, end } = range ?? { start: 0, end: file.size - 1 };
    response.writeHead(range ? 206 : 200, {
        'Accept-Ranges': 'bytes',
        'Content-Type': 'application/octet-stream',
        'Content-Length': end - start + 1,
        'Content-Disposition': `attachment; filename="${file.name.replace(/[^\w.-]/g, '_')}"`,
        // browsers only resume with one. `If-Range` needs no check, the file never changes.
        ETag: `"${file.sha256}"`,
        ...(range && { 'Content-Range': `bytes ${start}-${end}/${file.size}` }),
    });
    if (request.method === 'HEAD') {
        response.end();
        return;
    }

    const stream = fs.createReadStream(file.path, { start, end });
    const visitor = request.headers['cf-connecting-ip'];
    const download: Download = {
        from: typeof visitor === 'string' ? visitor : 'unknown',
        state: 'running',
        sent: () => start + stream.bytesRead,
        endedAt: 0,
    };
    const finish = (state: Download['state']) => {
        download.state = state;
        download.endedAt = Date.now();
        onDownload(download);
    };
    onDownload(download);
    pipeline(stream, response).then(
        () => finish('finished'),
        () => finish('stopped'),
    );
}

/** A single `bytes=N-` or `bytes=N-M` range, as curl & browsers resume with. `null` sends the whole file. */
export function parseRange(
    header: string | undefined,
    size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
    const [, first, last] = /^bytes=(\d+)-(\d*)$/.exec(header ?? '') ?? [];
    if (!first || (last && Number(last) < Number(first))) return null;

    const start = Number(first);
    if (start >= size) return 'unsatisfiable';
    return { start, end: last ? Math.min(Number(last), size - 1) : size - 1 };
}

/** The `user:password` of the request, empty if it has none. */
function credentials(request: http.IncomingMessage): string {
    const [, encoded] =
        /^basic\s+(\S+)\s*$/i.exec(request.headers.authorization ?? '') ?? [];
    return encoded ? Buffer.from(encoded, 'base64').toString() : '';
}

/** Compares in constant time, so that answers don't give the secrets away bit by bit. */
function safeEqual(a = '', b = ''): boolean {
    const digest = (value: string) =>
        crypto.createHash('sha256').update(value).digest();
    return crypto.timingSafeEqual(digest(a), digest(b));
}
