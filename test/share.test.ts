import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BackupFile } from '../src/archive/backups';
import type { SharedFile } from '../src/share/link';
import {
    startServer,
    type Download,
    type ShareServer,
} from '../src/share/server';
import { parseLifetime, startShare } from '../src/share/share';

test.each([
    ['90s', 90_000],
    ['30m', 1_800_000],
    ['1h30m', 5_400_000],
    ['24h', 86_400_000],
    ['25h', null],
    ['0m', null],
    ['', null],
    ['30', null],
    ['-5m', null],
])('a link for "%s"', (text, ms) => {
    expect(parseLifetime(text)).toBe(ms);
});

describe('the server', () => {
    const content = 'an encrypted backup';
    let folder: string;
    let file: SharedFile;
    let server: ShareServer;
    const downloads: Download[] = [];

    beforeAll(async () => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-share-'));
        const name = 'backup.tar.zst.gpg';
        fs.writeFileSync(path.join(folder, name), content);
        file = {
            path: path.join(folder, name),
            name,
            size: content.length,
            password: 'example-password',
            url: 'https://example.test',
            deadline: Date.now() + 60_000,
            expired: false,
        };
        server = await startServer(file, (download) =>
            downloads.push(download),
        );
    });
    afterAll(() => {
        server.stop();
        fs.rmSync(folder, { recursive: true });
    });

    const get = (
        target: string,
        { password = file.password, ...headers }: Record<string, string> = {},
    ) =>
        fetch(`http://127.0.0.1:${server.port}${target}`, {
            headers: {
                ...(password && {
                    Authorization: `Basic ${btoa(`abr:${password}`)}`,
                }),
                ...headers,
            },
        });

    test('sends the page and the file with the password', async () => {
        const page = await get('/');
        expect(page.status).toBe(200);
        expect(await page.text()).toContain(file.name);

        const all = await get(`/${file.name}`);
        expect(all.status).toBe(200);
        expect(await all.text()).toBe(content);
        // the last bytes can arrive before the server knows.
        while (downloads.at(-1)?.state === 'running') await Bun.sleep(5);
        expect(downloads.at(-1)?.state).toBe('finished');
    });

    test('goes on with a download', async () => {
        const rest = await get(`/${file.name}`, {
            Range: 'bytes=13-',
        });
        expect(rest.status).toBe(206);
        expect(await rest.text()).toBe('backup');
        const beyond = await get(`/${file.name}`, {
            Range: 'bytes=999-',
        });
        expect(beyond.status).toBe(416);
    });

    test('says no without the password', async () => {
        for (const password of ['', 'wrong']) {
            expect((await get('/', { password })).status).toBe(401);
            expect((await get('/other', { password })).status).toBe(401);
        }
        for (const target of [
            '/other',
            '/../../etc/passwd',
            `/${file.name}/x`,
        ]) {
            expect((await get(target)).status).toBe(404);
        }
    });
});

test('a download that runs at the deadline finishes, a new one is refused', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-share-'));
    const name = 'backup.tar.zst.gpg';
    const file = path.join(folder, name);
    // more than fits into the buffers on the way, so that it still runs at the deadline.
    const size = 64 * 1024 * 1024;
    fs.writeFileSync(file, Buffer.from([0x8c]));
    fs.truncateSync(file, size);
    // takes the place of cloudflared: says that it's connected, and ends when it's told to.
    fs.writeFileSync(
        path.join(folder, 'cloudflared'),
        `#!/bin/sh
trap 'exit 0' TERM
for last; do :; done
echo "$last" > '${folder}/target'
echo 'https://example.trycloudflare.com Registered tunnel connection' >&2
while :; do sleep 0.05; done
`,
        { mode: 0o755 },
    );
    const which = spyOn(Bun, 'which').mockReturnValue(`${folder}/cloudflared`);
    try {
        const share = await startShare(
            { path: file, name, size, encrypted: true } as BackupFile,
            300,
            new AbortController().signal,
            () => {},
        );
        const target = fs.readFileSync(`${folder}/target`, 'utf8').trim();
        const get = () =>
            fetch(`${target}/${name}`, {
                headers: {
                    Authorization: `Basic ${btoa(`abr:${share.file.password}`)}`,
                },
            });
        const running = await get();
        while (!share.file.expired) await Bun.sleep(5);
        expect((await get()).status).toBe(410);
        expect((await running.arrayBuffer()).byteLength).toBe(size);
        expect(await share.ended).toBe('expired');
        expect(share.downloads.map(({ state }) => state)).toEqual(['finished']);
    } finally {
        which.mockRestore();
        fs.rmSync(folder, { recursive: true });
    }
});
