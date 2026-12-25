import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SharedFile } from '../src/share/link';
import {
    parseRange,
    startServer,
    type Download,
    type ShareServer,
} from '../src/share/server';
import { parseLifetime } from '../src/share/share';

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

test.each([
    [undefined, null],
    ['bytes=0-', { start: 0, end: 9 }],
    ['bytes=4-', { start: 4, end: 9 }],
    ['bytes=2-5', { start: 2, end: 5 }],
    ['bytes=2-99', { start: 2, end: 9 }],
    ['bytes=10-', 'unsatisfiable'],
    ['bytes=5-2', null],
    ['bytes=0-1,4-5', null],
    ['bytes=-5', null],
])('the range %s of ten bytes', (header, range) => {
    expect(parseRange(header, 10)).toEqual(
        range as ReturnType<typeof parseRange>,
    );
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
            sha256: 'example',
            token: 'example-token',
            password: 'example-password',
            url: 'https://example.test',
            deadline: Date.now() + 60_000,
            expired: false,
        };
        server = await startServer(
            file,
            (download) => downloads.push(download),
            () => {},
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

    test('sends the page & the file with the password', async () => {
        const page = await get('/example-token/');
        expect(page.status).toBe(200);
        expect(await page.text()).toContain(file.name);

        const all = await get(`/example-token/${file.name}`);
        expect(all.status).toBe(200);
        expect(await all.text()).toBe(content);
        // the last bytes can arrive before the server knows.
        while (downloads.at(-1)?.state === 'running') await Bun.sleep(5);
        expect(downloads.at(-1)?.state).toBe('finished');
    });

    test('goes on with a download', async () => {
        const rest = await get(`/example-token/${file.name}`, {
            Range: 'bytes=13-',
        });
        expect(rest.status).toBe(206);
        expect(await rest.text()).toBe('backup');
        const beyond = await get(`/example-token/${file.name}`, {
            Range: 'bytes=999-',
        });
        expect(beyond.status).toBe(416);
    });

    test('says no without the password, & doesn’t say more about wrong links', async () => {
        expect((await get('/example-token/', { password: '' })).status).toBe(
            401,
        );
        expect(
            (await get('/example-token/', { password: 'wrong' })).status,
        ).toBe(401);
        for (const target of [
            '/',
            '/wrong/',
            '/example-token/other',
            '/example-token/../../etc/passwd',
            `/example-token/${file.name}/x`,
        ]) {
            expect((await get(target)).status).toBe(404);
        }
        const [known, unknown] = await Promise.all([
            get('/wrong/'),
            get('/wrong/', { password: '' }),
        ]);
        expect(await known.text()).toBe(await unknown.text());
    });

    test('is over once it expired', async () => {
        file.expired = true;
        expect((await get(`/example-token/${file.name}`)).status).toBe(410);
        file.expired = false;
    });
});
