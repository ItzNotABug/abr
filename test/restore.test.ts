import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ComposeConfig } from '../src/appwrite/compose';
import { unfinishedMark } from '../src/appwrite/install';
import type { BackupContents } from '../src/archive/reader';
import { readCurrent } from '../src/restore/current';
import { checkFolder, swapFolders } from '../src/restore/folder';
import { findRemoval } from '../src/restore/removal';

/** Answers like Docker on a server with the containers, volumes & Compose config in the files next to it. */
const fakeDocker = `#!/bin/sh
here=$(dirname "$0")
case "$*" in
    "compose config"*) cat "$here/config" 2>/dev/null || { echo "yaml: broken" >&2; exit 1; } ;;
    "ps -a --filter label="*) cat "$here/containers" ;;
    "ps -a --filter volume=shared"*) printf 'appwrite\\nshop\\n' ;;
    "ps -a --filter volume="*) ;;
    "volume ls -q"*) cat "$here/volumes" ;;
    "image ls -q "*) cat "$here/images" ;;
    *) echo "unexpected: docker $*" >&2; exit 1 ;;
esac
`;

const before = { dir: process.cwd(), path: process.env.PATH };
let root: string;
let server: string;

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abr-')));
    server = path.join(root, 'server');
    fs.mkdirSync(path.join(root, 'here'));
    fs.mkdirSync(server);
    fs.writeFileSync(path.join(server, 'docker'), fakeDocker, { mode: 0o755 });
    answer({ containers: [], volumes: [], images: [] });
    process.chdir(path.join(root, 'here'));
    process.env.PATH = `${server}:${before.path}`;
});
afterEach(() => {
    process.chdir(before.dir);
    process.env.PATH = before.path;
    fs.rmSync(root, { recursive: true });
});

function answer(answers: Record<string, string[]>): void {
    for (const [name, lines] of Object.entries(answers)) {
        const text = lines.map((line) => `${line}\n`).join('');
        fs.writeFileSync(path.join(server, name), text);
    }
}

/** Puts an `appwrite` folder into a folder of the test's own. */
function install(parent: string, files: string[] = []): string {
    const dir = path.join(root, parent, 'appwrite');
    fs.mkdirSync(dir, { recursive: true });
    for (const file of ['.env', 'docker-compose.yml', ...files]) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), parent);
    }
    return dir;
}

/** What Compose says about the install, whichever folder it's asked in. */
function compose(config: Partial<ComposeConfig> = {}): void {
    answer({
        config: [
            JSON.stringify({
                name: 'appwrite',
                services: { appwrite: { image: 'appwrite/appwrite:2.8.1' } },
                ...config,
            }),
        ],
    });
}

const runsFrom = (dir: string) =>
    answer({ containers: [`appwrite\t${dir}`, `appwrite-mariadb\t${dir}`] });

const contents = (
    volumes: string[],
    files = ['.env', 'docker-compose.yml'],
): BackupContents => ({
    volumes: new Map(volumes.map((name) => [name, 1])),
    files,
    dumps: [],
    filesEnd: 0,
});

describe('which Appwrite a restore replaces', () => {
    test('the one of this folder', async () => {
        runsFrom(install('here'));
        compose();
        const current = await readCurrent();
        expect(current.problem).toBeNull();
        expect(current.containers).toEqual(['appwrite', 'appwrite-mariadb']);
    });

    test('nothing on an empty server', async () => {
        const current = await readCurrent();
        expect(current).toEqual({ setup: null, problem: null, containers: [] });
    });

    test('its own, even if Compose can’t read it anymore', async () => {
        runsFrom(install('here'));
        const { problem, containers } = await readCurrent();
        expect(problem).toContain('yaml: broken');
        expect(containers).toHaveLength(2);
    });

    test('its own, if the installer’s container left a path that isn’t here', async () => {
        install('here');
        compose();
        runsFrom('/usr/src/code/appwrite');
        expect((await readCurrent()).containers).toHaveLength(2);
    });

    test('never another project', async () => {
        install('here');
        compose({ name: 'staging' });
        runsFrom(install('production'));
        await expect(readCurrent()).rejects.toThrow('project staging');
    });

    test('never one of another folder', async () => {
        const production = install('production');
        runsFrom(production);
        await expect(readCurrent()).rejects.toThrow(production);

        install('here');
        compose();
        await expect(readCurrent()).rejects.toThrow(production);
    });

    test('never one that nothing connects with this folder', async () => {
        runsFrom('/usr/src/code/appwrite');
        await expect(readCurrent()).rejects.toThrow('not in this folder');

        // Compose can't read it, so it may be another one.
        install('here');
        await expect(readCurrent()).rejects.toThrow('yaml: broken');

        answer({ containers: [], volumes: ['appwrite_appwrite-mariadb'] });
        await expect(readCurrent()).rejects.toThrow('yaml: broken');
        fs.rmSync(path.join(root, 'here/appwrite'), { recursive: true });
        await expect(readCurrent()).rejects.toThrow(
            'nothing tells which folder',
        );
    });
});

test('only Appwrite’s volumes are removed, & builds stay if an old backup has none', async () => {
    install('here', ['extra.yml']);
    compose();
    answer({
        volumes: [
            'appwrite-builds',
            'appwrite_appwrite-cache',
            'appwrite_appwrite-mariadb',
            'appwrite_appwrite-mariadb-copy',
            'appwrite_appwrite-models',
            'shop_database',
        ],
    });
    // the copy looks like Appwrite's, but nothing says that it is.
    fs.writeFileSync(
        path.join(server, 'docker'),
        fakeDocker.replace(
            '"volume ls -q"*)',
            '"volume ls -q --filter"*) ;;\n    "volume ls -q"*)',
        ),
    );
    const current = await readCurrent().catch(() => null);
    expect(current).not.toBeNull();
    if (!current) return;

    const old = contents(['appwrite_appwrite-mariadb']);
    const removal = await findRemoval(old, current);
    expect(removal.keepsBuilds).toBe(true);
    expect(removal.volumes.map(({ name }) => name)).toEqual([
        'appwrite_appwrite-cache',
        'appwrite_appwrite-mariadb',
    ]);
    expect(removal.filesNotInBackup).toEqual(['extra.yml']);

    const full = contents(['appwrite_appwrite-mariadb', 'appwrite-builds']);
    const { volumes, keepsBuilds } = await findRemoval(full, current);
    expect(keepsBuilds).toBe(false);
    expect(volumes.map(({ name }) => name)).toContain('appwrite-builds');
});

describe('the folder from a backup', () => {
    const mount = (source: string) => ({ type: 'bind', source, target: '/x' });

    test('names all that’s missing, & takes what’s mounted from the current one', async () => {
        const current = install('here', ['data/file', 'certs/file']);
        const dir = install('staged');
        fs.writeFileSync(
            path.join(dir, '.env'),
            'COMPOSE_FILE=docker-compose.yml:extra.yml',
        );
        const withMounts = (...sources: string[]) =>
            compose({
                services: {
                    appwrite: {
                        image: 'appwrite/appwrite:2.8.1',
                        volumes: sources.map(mount),
                    },
                },
            });
        withMounts(path.join(dir, 'data'), path.join(dir, 'init.sh'));
        await expect(checkFolder(dir, contents([]))).rejects.toThrow(
            'without extra.yml, init.sh,',
        );

        fs.writeFileSync(path.join(dir, 'extra.yml'), '');
        withMounts(path.join(dir, 'data'), path.join(current, 'certs'));
        const folder = await checkFolder(dir, contents([]));
        expect(folder.moved).toEqual(['data', 'certs']);
        expect(folder.images).toEqual(['appwrite/appwrite:2.8.1']);
    });

    test('takes the current one’s place, with what moves over', async () => {
        install('here', ['data/file']);
        install('here/.abr-restore', ['new.yml']);
        const old = await swapFolders(['data']);
        expect(old).toStartWith('appwrite-old-');
        expect(fs.readdirSync('appwrite').toSorted()).toEqual([
            '.env',
            'data',
            'docker-compose.yml',
            'new.yml',
        ]);
        expect(fs.readdirSync(old ?? '').toSorted()).toEqual([
            '.env',
            'docker-compose.yml',
        ]);
    });

    test('leaves everything as it was if a part of it fails', async () => {
        install('here', ['data/file']);
        install('here/.abr-restore');
        await expect(swapFolders(['data', 'gone'])).rejects.toThrow(
            'can’t be replaced',
        );
        expect(fs.readFileSync('appwrite/data/file', 'utf8')).toBe('here');
        expect(fs.readFileSync('appwrite/.env', 'utf8')).toBe('here');
        expect(fs.readdirSync('.').toSorted()).toEqual([
            '.abr-restore',
            'appwrite',
        ]);
    });

    test('names what a failed restore left here', async () => {
        install('here', [unfinishedMark]);
        install('here/.abr-restore');
        expect(await swapFolders([])).toStartWith('appwrite-unfinished-');
    });
});
