import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ComposeConfig } from '../src/appwrite/compose';
import { unfinishedMark } from '../src/appwrite/install';
import type { BackupContents } from '../src/archive/reader';
import { checkFolder } from '../src/restore/folder';
import { findReplaced } from '../src/restore/plan';
import { swapFolders } from '../src/restore/restore';
import { readServer, type Server } from '../src/restore/server';

/** Answers like Docker on a server with the containers, volumes and Compose config in the files next to it. */
const fakeDocker = `#!/bin/sh
here=$(dirname "$0")
case "$*" in
    "compose config"*) cat "$here/config" 2>/dev/null || { echo "yaml: broken" >&2; exit 1; } ;;
    "ps -a "*) cat "$here/containers" ;;
    "volume ls "*) cat "$here/volumes" ;;
    "inspect --format"*) cat "$here/variables" ;;
    "image ls -q "*) cat "$here/images" ;;
    *) echo "unexpected: docker $*" >&2; exit 1 ;;
esac
`;

const before = { dir: process.cwd(), path: process.env.PATH };
let root: string;
let server: string;

// one for all tests, as macOS takes up to two seconds for the first start of a new program.
beforeAll(() => {
    server = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-docker-'));
    fs.writeFileSync(path.join(server, 'docker'), fakeDocker, { mode: 0o755 });
});
afterAll(() => fs.rmSync(server, { recursive: true }));

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abr-')));
    fs.mkdirSync(path.join(root, 'here'));
    fs.rmSync(path.join(server, 'config'), { force: true });
    fs.rmSync(path.join(server, 'variables'), { force: true });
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
function compose({ name = 'appwrite', services }: Partial<ComposeConfig> = {}) {
    const config: ComposeConfig = {
        name,
        services: {
            appwrite: { image: 'appwrite/appwrite:2.8.1' },
            mariadb: {
                volumes: [
                    {
                        type: 'volume',
                        source: 'appwrite-mariadb',
                        target: '/var/lib/mysql',
                    },
                ],
            },
            ...services,
        },
        volumes: { 'appwrite-mariadb': { name: 'appwrite_appwrite-mariadb' } },
    };
    answer({ config: [JSON.stringify(config)] });
}

const runsFrom = (dir: string) =>
    answer({
        containers: [
            `appwrite\tappwrite\tappwrite\t${dir}`,
            `appwrite-mariadb\tappwrite\tmariadb\t${dir}`,
        ],
    });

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
        const current = await readServer();
        expect(current.problem).toBeNull();
        expect(current.containers).toEqual(['appwrite', 'appwrite-mariadb']);
    });

    test('nothing on an empty server', async () => {
        const current = await readServer();
        expect(current).toEqual({
            setup: null,
            problem: null,
            containers: [],
            volumes: [],
        });
    });

    test('its own, even if Compose can’t read it anymore', async () => {
        runsFrom(install('here'));
        const { problem, containers } = await readServer();
        expect(problem).toContain('yaml: broken');
        expect(containers).toHaveLength(2);
    });

    test('one from a path that isn’t here, but never with another key', async () => {
        install('here');
        const withKey = (_APP_OPENSSL_KEY_V1: string) =>
            compose({
                services: {
                    appwrite: { environment: { _APP_OPENSSL_KEY_V1 } },
                },
            });
        withKey('own$$key');
        runsFrom('/usr/src/code/appwrite');
        answer({ variables: ['A=1', '_APP_OPENSSL_KEY_V1=own$key'] });
        expect((await readServer()).containers).toHaveLength(2);

        withKey('another');
        await expect(readServer()).rejects.toThrow('_APP_OPENSSL_KEY_V1');

        // the restore ended after its folder with another key was in place, but before the containers were gone.
        fs.writeFileSync(`appwrite/${unfinishedMark}`, '');
        expect((await readServer()).containers).toHaveLength(2);
    });

    test('never another project', async () => {
        install('here');
        compose({ name: 'staging' });
        runsFrom(install('production'));
        await expect(readServer()).rejects.toThrow('project staging');
    });

    test('never one of another folder', async () => {
        const production = install('production');
        runsFrom(production);
        await expect(readServer()).rejects.toThrow(production);

        install('here');
        compose();
        await expect(readServer()).rejects.toThrow(production);
    });

    test('never one that nothing connects with this folder', async () => {
        runsFrom('/usr/src/code/appwrite');
        await expect(readServer()).rejects.toThrow('not in this folder');

        // Compose can't read it, so it may be another one.
        install('here');
        await expect(readServer()).rejects.toThrow('yaml: broken');

        answer({
            containers: [],
            volumes: ['appwrite_appwrite-mariadb\tappwrite'],
        });
        await expect(readServer()).rejects.toThrow('yaml: broken');
        fs.rmSync(path.join(root, 'here/appwrite'), { recursive: true });
        await expect(readServer()).rejects.toThrow(
            'nothing tells which folder',
        );
    });
});

describe('what a restore removes', () => {
    const volume = (name: string, isOwn = true, usedBy: string[] = []) => ({
        name,
        isOwn,
        usedBy,
    });
    const here: Server = {
        setup: null,
        problem: null,
        containers: [],
        volumes: [
            volume('appwrite-builds'),
            volume('appwrite_appwrite-cache'),
            volume('appwrite_appwrite-mariadb'),
            volume('appwrite_appwrite-mariadb-copy', false),
            volume('appwrite_appwrite-models'),
        ],
    };

    test('only Appwrite’s volumes, and no builds if an old backup has none', () => {
        install('here', ['extra.yml']);
        const old = contents(['appwrite_appwrite-mariadb']);
        const replaced = findReplaced(old, here);
        expect(replaced.keepsBuilds).toBe(true);
        expect(replaced.volumes).toEqual([
            'appwrite_appwrite-cache',
            'appwrite_appwrite-mariadb',
        ]);
        expect(replaced.keptFiles).toEqual(['extra.yml']);

        const full = contents(['appwrite_appwrite-mariadb', 'appwrite-builds']);
        const { volumes, keepsBuilds } = findReplaced(full, here);
        expect(keepsBuilds).toBe(false);
        expect(volumes).toContain('appwrite-builds');

        // the name before Appwrite 2.0, which ABR 0.0.2 saved for any version.
        const before2 = contents(['appwrite_appwrite-builds']);
        expect(findReplaced(before2, here).keepsBuilds).toBe(true);
    });

    test('nothing that another container uses', async () => {
        answer({
            containers: ['build-1\t\t\t\tappwrite-builds,shop'],
            volumes: ['appwrite-builds\tappwrite', 'shop\t'],
        });
        install('here');
        compose();
        const full = contents(['appwrite-builds']);
        const now = await readServer();
        expect(() => findReplaced(full, now)).toThrow('build-1');
    });
});

describe('the folder from a backup', () => {
    const mount = (source: string) => ({ type: 'bind', source, target: '/x' });

    /** What's unpacked from a backup, before it's in use. */
    function stage(files: string[] = []): string {
        const dir = path.resolve('.abr-restore');
        for (const file of ['.env', 'docker-compose.yml', ...files]) {
            const target = path.join(dir, file);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, 'new');
        }
        return dir;
    }

    test('names all that’s missing, and takes what’s mounted from the current one', async () => {
        const current = install('here', ['data/file', 'certs/file']);
        const dir = install('staged');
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
        await expect(
            checkFolder(dir, contents(['appwrite_appwrite-mariadb'])),
        ).rejects.toThrow('without init.sh,');

        withMounts(path.join(dir, 'data'), path.join(current, 'certs'));
        const folder = await checkFolder(
            dir,
            contents(['appwrite_appwrite-mariadb']),
        );
        expect(folder.moved).toEqual(['data', 'certs']);
        expect(folder.images).toEqual(['appwrite/appwrite:2.8.1']);
    });

    test('is refused if the backup lacks the database that Appwrite uses', async () => {
        const dir = stage();
        compose({
            services: {
                appwrite: { environment: { _APP_DB_ADAPTER: 'mongodb' } },
                mongodb: {
                    volumes: [
                        {
                            type: 'volume',
                            source: 'appwrite_appwrite-mongodb',
                            target: '/data/db',
                        },
                    ],
                },
            },
        });
        // empty, from ABR 0.0.2.
        const old = contents(['appwrite_appwrite-mariadb']);
        await expect(checkFolder(dir, old)).rejects.toThrow(
            'uses MongoDB, but the backup has no copy',
        );
        const full = contents(['appwrite_appwrite-mongodb']);
        expect((await checkFolder(dir, full)).databases).toEqual([]);
    });

    test('takes the current one’s place, with what moves over', async () => {
        install('here', ['data/file']);
        stage(['new.yml']);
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

    test('keeps a mounted folder as a whole, also if the backup has a file of it', async () => {
        const files = ['data/app.conf'];
        install('here', ['data/app.conf', 'data/important.db']);
        const dir = stage(files);
        compose({
            services: {
                appwrite: {
                    volumes: ['data/app.conf', 'data', 'data/deep'].map(
                        (name) => mount(path.join(dir, name)),
                    ),
                },
            },
        });
        fs.mkdirSync('appwrite/data/deep');
        const wanted = contents(['appwrite_appwrite-mariadb']);
        const { moved } = await checkFolder(dir, wanted);
        expect(moved).toEqual(['data']);
        await swapFolders(moved);
        expect(fs.readdirSync('appwrite/data').toSorted()).toEqual([
            'app.conf',
            'deep',
            'important.db',
        ]);

        // on a new server, a few of its files aren't enough.
        fs.rmSync('appwrite', { recursive: true });
        stage(files);
        await expect(checkFolder(dir, wanted)).rejects.toThrow('without data,');
    });

    test('fits another folder than the one it’s from', async () => {
        const dir = stage(['init.sh']);
        fs.writeFileSync(
            path.join(dir, 'docker-compose.yml'),
            '- /root/appwrite/init.sh:/a\n- ./sub/appwrite/init.sh:/b\n',
        );
        // like Compose, from what the file says.
        fs.writeFileSync(
            path.join(server, 'docker'),
            fakeDocker.replace(
                'cat "$here/config" 2>/dev/null',
                'source=$(sed -n "s/^- \\(.*\\):.a$/\\1/p" docker-compose.yml) && sed "s#SOURCE#$source#" "$here/config"',
            ),
        );
        compose({ services: { appwrite: { volumes: [mount('SOURCE')] } } });
        const { formerDir } = await checkFolder(
            dir,
            contents(['appwrite_appwrite-mariadb'], ['init.sh']),
        );
        expect(formerDir).toBe('/root/appwrite');
        expect(
            fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8'),
        ).toBe(
            `- ${path.resolve('appwrite')}/init.sh:/a\n- ./sub/appwrite/init.sh:/b\n`,
        );
    });

    test('leaves everything as it was if a part of it fails', async () => {
        install('here', ['data/file']);
        stage(['data/file']);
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
        stage();
        expect(await swapFolders([])).toStartWith('appwrite-unfinished-');
    });
});
