import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    describeBackup,
    listBackups,
    listPartials,
    newBackupPath,
    startsEncrypted,
} from '../src/archive/library';
import { Listing } from '../src/archive/reader';

/** What a backup holds, going by the names in it. Every entry takes two blocks. */
function read(names: string[]) {
    const listing = new Listing();
    names.forEach((name, i) => listing.add(`block ${i * 2}: ${name}`));
    listing.add(`block ${names.length * 2}: ** Block of NULs **`);
    return listing.contents();
}

const files = ['backup/appwrite/.env', 'backup/appwrite/docker-compose.yml'];
const mariadb = 'backup/appwrite_appwrite-mariadb';

describe('reading a backup', () => {
    test('of this version', () => {
        const contents = read([
            ...files,
            'backup/appwrite/clickhouse-init.sh',
            `${mariadb}/`,
            `${mariadb}/ibdata1`,
            'backup/appwrite_appwrite-clickhouse/metadata/default.sql',
            'backup/appwrite-builds/app-1/build.tar.gz',
            'backup/appwrite_appwrite-certificates/',
        ]);
        expect([...contents.volumes]).toEqual([
            ['appwrite_appwrite-mariadb', 2048],
            ['appwrite_appwrite-clickhouse', 1024],
            ['appwrite-builds', 1024],
            // empty volumes come back too.
            ['appwrite_appwrite-certificates', 1024],
        ]);
        expect(contents.files).toEqual([
            '.env',
            'docker-compose.yml',
            'clickhouse-init.sh',
        ]);
        expect(contents.dumps).toEqual([]);
    });

    test('of today’s ABR, whose names start with a slash', () => {
        const contents = read([
            '/backup',
            '/backup/appwrite',
            ...files.map((name) => `/${name}`),
            `/${mariadb}`,
            `/${mariadb}/ibdata1`,
        ]);
        expect([...contents.volumes.keys()]).toEqual([
            'appwrite_appwrite-mariadb',
        ]);
        expect(contents.files).toEqual(['.env', 'docker-compose.yml']);
    });

    test('with dumps of several files', () => {
        const contents = read([
            ...files,
            `${mariadb}/`,
            `${mariadb}/mariadb.dump/`,
            `${mariadb}/mariadb.dump/first.sql.zst`,
            `${mariadb}/mariadb.dump/complete`,
            `${mariadb}/mariadb.dump/.my-healthcheck.cnf`,
        ]);
        expect(contents.dumps.map(({ id }) => id)).toEqual(['mariadb']);
    });

    test('with a dump that isn’t complete', () => {
        const dump = `${mariadb}/mariadb.dump/first.sql.zst`;
        expect(() => read([...files, dump])).toThrow('dump is incomplete');
    });

    test('with a line that isn’t an entry', () => {
        const listing = new Listing();
        [...files, `${mariadb}/x`].forEach((name) =>
            listing.add(`block 1: ${name}`),
        );
        listing.add('something else');
        expect(() => listing.contents()).toThrow('something else');
    });

    test('with a dump of MongoDB', () => {
        const folder = 'backup/appwrite_appwrite-mongodb';
        const [dump] = read([...files, `${folder}/${dumpName}`]).dumps;
        expect(dump?.id).toBe('mongodb');
        // a cold backup has the data itself, a dump next to it is old.
        const cold = [`${folder}/${dumpName}`, `${folder}/WiredTiger`];
        expect(read([...files, ...cold]).dumps).toEqual([]);
        const parts = ['oplog.bson', 'complete'];
        const now = parts.map((name) => `${folder}/mongodb.dump/${name}`);
        expect(read([...files, ...now]).dumps).toHaveLength(1);
    });

    test.each([
        ['a foreign volume', 'backup/shop_database/x'],
        ['a system folder', 'backup/../etc/passwd'],
        ['a way out of a volume', `${mariadb}/../../etc/passwd`],
        ['another root', 'etc/passwd'],
        ['a mount trick', 'backup/appwrite_appwrite-x:ro/y'],
    ])('refuses %s', (_, name) => {
        expect(() => read([...files, `${mariadb}/ibdata1`, name])).toThrow(
            'aren’t Appwrite’s',
        );
    });

    test('refuses incomplete backups', () => {
        expect(() => read([`${mariadb}/ibdata1`])).toThrow(
            'no .env and no docker-compose.yml',
        );
        expect(() => read(files)).toThrow('no database');
        expect(() =>
            read([...files, 'backup/appwrite_appwrite-clickhouse/x']),
        ).toThrow('no database');
    });
});

/** Also the name in backups of ABR before 0.2. */
const dumpName = 'mongodb.archive.gz';

describe('the backups folder', () => {
    const cwd = process.cwd();
    let dir: string;

    beforeEach(() => {
        dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'abr-')));
        fs.mkdirSync(path.join(dir, 'backups'));
        process.chdir(dir);
    });
    afterEach(() => {
        process.chdir(cwd);
        fs.rmSync(dir, { recursive: true });
    });
    const add = (name: string, content = 'x') =>
        fs.writeFileSync(path.join(dir, 'backups', name), content);

    test('lists old & new backups, newest first', () => {
        add('backup-2026-01-02T03-04-05.tar.gz');
        add('backup-2026-12-25T10-00-00.tar.zst.gpg');
        add('backup-2026-06-01T00-00-00.tar.gz.gpg');
        add('.partial-backup-2026-12-26T00-00-00.tar.zst');
        add('notes.txt');
        const backups = listBackups();
        expect(backups.map(({ name }) => name)).toEqual([
            'backup-2026-12-25T10-00-00.tar.zst.gpg',
            'backup-2026-06-01T00-00-00.tar.gz.gpg',
            'backup-2026-01-02T03-04-05.tar.gz',
        ]);
        expect(backups.map(({ encrypted }) => encrypted)).toEqual([
            true,
            true,
            false,
        ]);
        // names are in UTC.
        expect(backups[0]?.createdAt?.toISOString()).toBe(
            '2026-12-25T10:00:00.000Z',
        );
        expect(listPartials()).toHaveLength(1);
    });

    test('names a new backup without replacing one', () => {
        const first = newBackupPath(true);
        expect(first).toEndWith('.tar.zst.gpg');
        fs.writeFileSync(first, '');
        expect(newBackupPath(true)).not.toBe(first);
        expect(describeBackup(first).createdAt).not.toBeNull();
    });

    test('tells encrypted files by their content', () => {
        fs.writeFileSync(path.join(dir, 'e'), Buffer.from([0x8c, 0x0d, 4]));
        fs.writeFileSync(path.join(dir, 'zstd'), Buffer.from([0x28, 0xb5]));
        expect(startsEncrypted(path.join(dir, 'e'))).toBe(true);
        expect(startsEncrypted(path.join(dir, 'zstd'))).toBe(false);
    });
});
