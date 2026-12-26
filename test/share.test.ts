import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SharedFile } from '../src/share/link';
import {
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
