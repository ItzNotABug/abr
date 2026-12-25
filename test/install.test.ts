import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ComposeConfig, ComposeService } from '../src/appwrite/compose';
import { composeFiles } from '../src/appwrite/compose';
import { describeInstall } from '../src/appwrite/install';
import { isAppwriteVolume, knownVolumes } from '../src/appwrite/volumes';

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-'));
    fs.writeFileSync(path.join(dir, '.env'), '');
    fs.writeFileSync(path.join(dir, 'docker-compose.yml'), '');
});
afterEach(() => fs.rmSync(dir, { recursive: true }));

const volume = (source: string, target: string) => ({
    type: 'volume',
    source,
    target,
});

const mariadb: ComposeService = {
    container_name: 'appwrite-mariadb',
    volumes: [volume('appwrite-mariadb', '/var/lib/mysql')],
};
const mongodb: ComposeService = {
    container_name: 'appwrite-mongodb',
    volumes: [
        volume('appwrite-mongodb', '/data/db'),
        volume('appwrite-mongodb-keyfile', '/data/keyfile'),
    ],
};
const postgresql: ComposeService = {
    volumes: [volume('appwrite-postgresql', '/var/lib/postgresql')],
};
const clickhouse: ComposeService = {
    volumes: [volume('appwrite-clickhouse', '/var/lib/clickhouse')],
};

/** An install as Compose describes it, with a volume entry for every volume the services mount. */
function config(
    services: Record<string, ComposeService>,
    adapter: string | null = null,
    version = '2.8.1',
): ComposeConfig {
    const all: ComposeConfig['services'] = {
        appwrite: {
            image: `appwrite/appwrite:${version}`,
            environment: { _APP_DB_ADAPTER: adapter },
            volumes: [volume('appwrite-uploads', '/storage/uploads')],
        },
        ...services,
    };
    const keys = Object.values(all)
        .flatMap(({ volumes }) => volumes ?? [])
        .filter(({ type }) => type === 'volume')
        .map(({ source }) => source as string);
    return {
        name: 'appwrite',
        services: all,
        volumes: Object.fromEntries(
            keys.map((key) => [key, { name: `appwrite_${key}` }]),
        ),
    };
}

const mainDatabase = (install: ReturnType<typeof describeInstall>) =>
    install.databases.find(({ isMain }) => isMain)?.engine.id;

describe('databases', () => {
    test('1.8 has no adapter variable & only MariaDB', () => {
        const install = describeInstall(
            config({ mariadb }, null, '1.8.1'),
            dir,
        );
        expect(install.version).toBe('1.8.1');
        expect(mainDatabase(install)).toBe('mariadb');
        expect(install.databases[0]?.container).toBe('appwrite-mariadb');
    });

    test.each([
        ['mariadb', { mariadb }],
        ['mongodb', { mongodb }],
        ['postgresql', { postgresql }],
    ])('2.x on %s, next to ClickHouse', (adapter, database) => {
        const install = describeInstall(
            config({ ...database, clickhouse }, adapter),
            dir,
        );
        expect(mainDatabase(install)).toBe(adapter);
        expect(install.databases.map(({ engine }) => engine.id)).toEqual([
            adapter,
            'clickhouse',
        ]);
        // without a fixed name, Compose makes one of project & service.
        expect(install.databases.at(-1)?.container).toBe(
            'appwrite-clickhouse-1',
        );
    });

    test('several at once, e.g. DocumentsDB on MongoDB next to PostgreSQL', () => {
        const install = describeInstall(
            config({ postgresql, mongodb, clickhouse }, 'postgresql'),
            dir,
        );
        expect(mainDatabase(install)).toBe('postgresql');
        expect(install.databases).toHaveLength(3);
    });

    test('refuses an install without its main database', () => {
        expect(() =>
            describeInstall(config({ clickhouse }, 'postgresql'), dir),
        ).toThrow('PostgreSQL isn’t in the volume');
        expect(() =>
            describeInstall(config({ mariadb }, 'oracle'), dir),
        ).toThrow('doesn’t know the database "oracle"');
    });

    test('refuses a database in a volume of another project', () => {
        const other = config({ mariadb });
        other.volumes = { 'appwrite-mariadb': { name: 'shop_mariadb' } };
        expect(() => describeInstall(other, dir)).toThrow();
    });
});

describe('what goes into a backup', () => {
    test('Appwrite’s volumes, but no caches & nothing foreign', () => {
        const input = config({ mariadb });
        input.volumes = {
            ...input.volumes,
            'appwrite-builds': { name: 'appwrite-builds' },
            'appwrite-models': { name: 'appwrite_appwrite-models' },
            'my-data': { name: 'appwrite_my-data' },
            shop: { name: 'shop_database' },
        };
        const install = describeInstall(input, dir);
        expect(install.volumes.toSorted()).toEqual([
            'appwrite-builds',
            'appwrite_appwrite-mariadb',
            'appwrite_appwrite-uploads',
        ]);
        expect(install.skipped).toEqual(['appwrite_appwrite-models']);
        expect(install.notCovered).toEqual([
            'the volume appwrite_my-data',
            'the volume shop_database',
        ]);
    });

    test('Compose files, .env & mounted files, but no folders or files elsewhere', () => {
        fs.writeFileSync(path.join(dir, 'clickhouse-init.sh'), '');
        fs.writeFileSync(path.join(dir, 'docker-compose.override.yml'), '');
        fs.mkdirSync(path.join(dir, 'data'));
        // not the system's temporary folder: on Linux that's `/tmp`, which ABR leaves out.
        const outside = '/usr';
        const input = config({
            mariadb: {
                ...mariadb,
                volumes: [
                    ...(mariadb.volumes ?? []),
                    {
                        type: 'bind',
                        source: path.join(dir, 'clickhouse-init.sh'),
                        target: '/init.sh',
                    },
                    {
                        type: 'bind',
                        source: path.join(dir, 'data'),
                        target: '/data',
                    },
                    { type: 'bind', source: outside, target: '/outside' },
                    {
                        type: 'bind',
                        source: '/var/run/no-such.sock',
                        target: '/var/run/docker.sock',
                    },
                ],
            },
        });
        const install = describeInstall(input, dir);
        expect(install.files.toSorted()).toEqual([
            '.env',
            'clickhouse-init.sh',
            'docker-compose.override.yml',
            'docker-compose.yml',
        ]);
        expect(install.notCovered).toEqual([
            `the folder ${path.join(dir, 'data')}, used by mariadb`,
            `the folder ${outside}, used by mariadb`,
        ]);
    });

    test('COMPOSE_FILE from .env names the Compose files', () => {
        fs.writeFileSync(
            path.join(dir, '.env'),
            'COMPOSE_FILE=docker-compose.yml:docker-compose.custom.yml\n',
        );
        expect(composeFiles(dir)).toEqual([
            'docker-compose.yml',
            'docker-compose.custom.yml',
        ]);
    });
});

test('only Appwrite’s own volume names pass', () => {
    expect(knownVolumes.every(isAppwriteVolume)).toBe(true);
    for (const name of [
        'appwrite',
        'appwrite_mariadb',
        'appwrite_appwrite-',
        'shop_appwrite-mariadb',
        'appwrite_appwrite-mariadb:/etc',
        '/etc',
        'appwrite_appwrite-../etc',
        'appwrite_appwrite-a\nb',
    ]) {
        expect(isAppwriteVolume(name)).toBe(false);
    }
});
