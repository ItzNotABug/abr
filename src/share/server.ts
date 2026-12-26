import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { shareUser, type SharedFile } from './link';
import { sharePage } from './page';

export interface Download {
    /** The visitor's address, from Cloudflare. */
    from: string;
    state: 'running' | 'finished' | 'stopped';
    /** Bytes sent of the file, with those a resumed download had already. */
    sent(): number;
}

export interface ShareServer {
    port: number;
    stop(): void;
}

/**
 * Serves the page at `/` and the file at `/<name>`, both behind a password.
 * On localhost only, cloudflared runs on the same server.
 *
 * @param onDownload gets every download, once when it starts and once when it ends.
 */
export async function startServer(
    file: SharedFile,
    onDownload: (download: Download) => void,
): Promise<ShareServer> {
    const server = http.createServer((request, response) =>
        answer(request, response, file, onDownload),
    );
    // longer than cloudflared keeps idle connections, 90 s: it may reuse one that's just closed and fail with 502.
    server.keepAliveTimeout = 120_000;
    server.headersTimeout = 125_000;
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    return {
        port: (server.address() as AddressInfo).port,
        stop() {
            server.closeAllConnections();
            server.close();
        },
    };
}

function answer(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    file: SharedFile,
    onDownload: (download: Download) => void,
): void {
    const reply = (code: number, text: string, headers = {}) =>
        response
            .writeHead(code, { 'Content-Type': 'text/plain', ...headers })
            .end(`${text}\n`);

    response.setHeader('Cache-Control', 'no-store');
    if (!isAllowed(request, file.password)) {
        return void reply(
            401,
            `Sign in with the user ${shareUser} and the password from the sender.`,
            { 'WWW-Authenticate': 'Basic realm="abr", charset="UTF-8"' },
        );
    }
    if (file.expired) {
        return void reply(
            410,
            'This link expired. Ask the sender for a new one.',
        );
    }
    // messengers add their own parameters to links.
    const [target] = (request.url ?? '').split('?');
    if (target === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(sharePage(file));
        return;
    }
    if (target !== `/${encodeURIComponent(file.name)}`) {
        return void reply(404, 'Not found. Check that the link is complete.');
    }

    const start = resumeAt(request.headers.range);
    if (start && start >= file.size) {
        return void reply(416, 'The file is shorter.', {
            'Content-Range': `bytes */${file.size}`,
        });
    }
    send(request, response, file, start, onDownload);
}

/** Sends the file, or the rest of it to resume a download. */
function send(
    request: http.IncomingMessage,
    response: http.ServerResponse,
    { path, size }: SharedFile,
    start: number | null,
    onDownload: (download: Download) => void,
): void {
    response.writeHead(start === null ? 200 : 206, {
        'Accept-Ranges': 'bytes',
        'Content-Type': 'application/octet-stream',
        'Content-Length': size - (start ?? 0),
        // browsers only resume with one. `If-Range` needs no check, the file never changes.
        ETag: `"${size}"`,
        ...(start !== null && {
            'Content-Range': `bytes ${start}-${size - 1}/${size}`,
        }),
    });
    if (request.method === 'HEAD') return void response.end();

    const stream = fs.createReadStream(path, { start: start ?? 0 });
    const download: Download = {
        from: String(request.headers['cf-connecting-ip'] ?? 'unknown'),
        state: 'running',
        sent: () => (start ?? 0) + stream.bytesRead,
    };
    const finish = (state: Download['state']) => {
        download.state = state;
        onDownload(download);
    };
    onDownload(download);
    pipeline(stream, response).then(
        () => finish('finished'),
        () => finish('stopped'),
    );
}

/** Where a download goes on, as curl and browsers ask with `bytes=N-`. `null` sends the whole file. */
function resumeAt(range = ''): number | null {
    const [, start] = /^bytes=(\d+)-$/.exec(range) ?? [];
    return start ? Number(start) : null;
}

/** Whether the request has the password. Compares in constant time, so that answers don't give it away bit by bit. */
function isAllowed({ headers }: http.IncomingMessage, password: string) {
    const expected = `Basic ${btoa(`${shareUser}:${password}`)}`;
    const digest = (value: string) => crypto.hash('sha256', value, 'buffer');
    return crypto.timingSafeEqual(
        digest(headers.authorization ?? ''),
        digest(expected),
    );
}
