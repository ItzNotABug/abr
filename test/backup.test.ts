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
import type { Install } from '../src/appwrite/install';
import { listBackups } from '../src/archive/backups';
import type { BackupType } from '../src/archive/details';
import { createBackup } from '../src/backup/backup';
import { engines } from '../src/databases';
import type { DiskUsage } from '../src/docker/disk';
import { Interrupt } from '../src/interrupt';
import type { Progress } from '../src/progress';

/**
 * Plays Docker for a backup and logs what happens. A database copy is a process in `copying`, until it ends or its
 * container is removed.
 */
const fakeDocker = `#!/bin/sh
log() { echo "$*" >> "$FAKE_DIR/log"; }
fail() { echo "$*" >&2; exit 1; }
services='appwrite
redis
mariadb
clickhouse'
case "$*" in
    'info '*) echo '[]' ;;
    'container ls '*) echo id ;;
    'container inspect '*) echo '[{"State":{"Status":"running"},"Image":"image","Config":{"Env":["MYSQL_ROOT_PASSWORD=x"]}}]' ;;
    'volume create '*) log 'create volume' ;;
    'volume rm '*) log 'remove volume' ;;
    'rm -f '*)
        [ -f "$FAKE_DIR/copying" ] || exit 0
        kill "$(cat "$FAKE_DIR/copying")"
        rm "$FAKE_DIR/copying"
        log 'end copy' ;;
    'exec '*'KILL QUERY'*) log 'remove snapshot' ;;
    'exec '*) log 'snapshot ClickHouse' ;;
    'compose exec -T redis '*'-e save'*) log 'save Redis' ;;
    'compose exec -T redis '*'-e bgsave'*) log 'save Redis in the background' ;;
    'compose exec -T appwrite '*) log 'ask Appwrite' ;;
    'compose ps '*paused) cat "$FAKE_DIR/paused" 2>/dev/null || true ;;
    'compose ps '*) echo "$services" ;;
    'compose pause '*)
        log "$*"
        shift 2
        printf '%s\\n' "$@" > "$FAKE_DIR/paused" ;;
    'compose '*) log "$*" ;;
    *' --name abr-mariadb-'*)
        echo $$ > "$FAKE_DIR/copying"
        # still copies when the file fails.
        [ "$FAIL" != file ] || exec sleep 60
        rm "$FAKE_DIR/copying"
        [ "$FAIL" != copy ] || fail 'the server is gone'
        log 'copy MariaDB'
        echo '80000000 /snapshot' ;;
    *' --name abr-archive-'*)
        for arg; do case $arg in .partial-*) touch "$FAKE_DIR/backups/$arg" ;; esac; done
        read -r passphrase
        while read -r name; do
            [ -n "$name" ] || { log 'finish file'; exit 0; }
            log "archive $name"
            [ "$FAIL" = file ] && [ "$name" != backup/appwrite ] || continue
            # in a hot backup, once MariaDB is being copied.
            case $name in snapshots/*) until [ -s "$FAKE_DIR/copying" ]; do sleep 0.01; done ;; esac
            fail 'No space left on device'
        done
        fail 'the names have no end' ;;
    *) fail "unexpected: docker $*" ;;
esac
`;

const mariadb = 'appwrite_appwrite-mariadb';
const clickhouse = 'appwrite_appwrite-clickhouse';
const redis = 'appwrite_appwrite-redis';
const uploads = 'appwrite_appwrite-uploads';
const MB = 1024 ** 2;
const disk = { size: 1000 * MB, free: 900 * MB };
const usage: DiskUsage = {
    sizes: new Map([
        [uploads, 10 * MB],
        [mariadb, 90 * MB],
        [redis, MB],
        [clickhouse, 20 * MB],
    ]),
    leftOut: [],
    docker: disk,
    folder: disk,
};
const install: Install = {
    project: 'appwrite',
    version: '2.8.1',
    volumes: [...usage.sizes.keys()],
    files: ['.env'],
    notCovered: [],
    databases: engines
        .filter(({ volume }) => [mariadb, clickhouse].includes(volume))
        .map((engine) => ({
            engine,
            service: engine.id,
            isMain: engine.volume === mariadb,
            container: `appwrite-${engine.id}`,
            mountPoint: engine.dataDir,
        })),
};

const before = { cwd: process.cwd(), path: process.env.PATH };
let bin: string;
let dir: string;
let warnings: string[];

// one for all tests, as macOS takes up to two seconds for the first start of a new program.
beforeAll(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-docker-'));
    fs.writeFileSync(path.join(bin, 'docker'), fakeDocker, { mode: 0o755 });
});
afterAll(() => fs.rmSync(bin, { recursive: true }));

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abr-backup-'));
    process.chdir(dir);
    process.env.PATH = `${bin}:${before.path}`;
    process.env.FAKE_DIR = dir;
    fs.mkdirSync('appwrite');
    fs.mkdirSync('backups');
    warnings = [];
});

afterEach(() => {
    process.chdir(before.cwd);
    process.env.PATH = before.path;
    delete process.env.FAKE_DIR;
    delete process.env.FAIL;
    fs.rmSync(dir, { recursive: true });
});

function backUp(type: BackupType) {
    const progress: Progress = {
        plan() {},
        next() {},
        amount() {},
        volumes() {},
        moved() {},
        appwrite() {},
        warn: (message) => warnings.push(message),
    };
    return createBackup({
        install,
        usage,
        type,
        passphrase: null,
        scheduled: false,
        interrupt: new Interrupt(),
        progress,
    });
}

/** What happened, with the ID of the snapshot's folder left out. */
function events(): string[] {
    const log = fs.readFileSync(path.join(dir, 'log'), 'utf8');
    return log
        .replace(/shadow\/abr_\w+/, 'shadow')
        .trim()
        .split('\n');
}

/** The folder and the volumes, for backups that copy no database first. */
const archived = [
    'archive backup/appwrite',
    ...install.volumes.map((volume) => `archive backup/${volume}`),
];

describe('a backup', () => {
    test('while Appwrite runs, with each database copied before it’s archived', async () => {
        const { file, isUp, downtime } = await backUp('hot');
        expect(isUp).toBe(true);
        expect(downtime).toBe(0);
        expect(listBackups()).toEqual([file]);
        expect(file.details?.type).toBe('hot');
        expect(warnings).toEqual([]);

        const all = events();
        // the jobs and files come after the databases, which may name them.
        expect(all.filter((event) => event.startsWith('archive '))).toEqual([
            'archive backup/appwrite',
            `archive snapshots/${clickhouse}/shadow`,
            `archive backup/${mariadb}`,
            `archive backup/${redis}`,
            `archive backup/${uploads}`,
        ]);
        const expectOrder = (first: string, second: string) => {
            expect(all).toContain(first);
            expect(all.indexOf(first)).toBeLessThan(all.indexOf(second));
        };
        expectOrder(
            'snapshot ClickHouse',
            `archive snapshots/${clickhouse}/shadow`,
        );
        expectOrder('copy MariaDB', `archive backup/${mariadb}`);
        expectOrder('save Redis in the background', `archive backup/${redis}`);
        expect(all.slice(-3)).toEqual([
            'finish file',
            'remove snapshot',
            'remove volume',
        ]);
    });

    test('with Appwrite paused, Redis saves once nothing changes it', async () => {
        const { file, isUp } = await backUp('semi-hot');
        expect(isUp).toBe(true);
        expect(listBackups()).toEqual([file]);
        expect(warnings).toEqual([]);
        expect(events()).toEqual([
            'compose pause appwrite mariadb clickhouse',
            'save Redis',
            ...archived,
            'finish file',
            'compose unpause appwrite mariadb clickhouse',
        ]);
    });

    test('with Appwrite stopped, the databases after everything else', async () => {
        const { file, isUp } = await backUp('cold');
        expect(isUp).toBe(true);
        expect(listBackups()).toEqual([file]);
        expect(warnings).toEqual([]);
        expect(events()).toEqual([
            'compose stop appwrite redis',
            'compose stop --timeout 120 mariadb clickhouse',
            ...archived,
            'finish file',
            'compose start appwrite redis mariadb clickhouse',
            'ask Appwrite',
        ]);
    });
});

describe('a failed backup leaves nothing behind', () => {
    test('when a database can’t be copied', async () => {
        process.env.FAIL = 'copy';
        await expect(backUp('hot')).rejects.toThrow('the server is gone');
        expect(fs.readdirSync('backups')).toEqual([]);
        expect(events().slice(-2)).toEqual([
            'remove snapshot',
            'remove volume',
        ]);
    });

    test('when the file can’t be written while a database is copied', async () => {
        process.env.FAIL = 'file';
        await expect(backUp('hot')).rejects.toThrow('No space left on device');
        expect(fs.readdirSync('backups')).toEqual([]);
        expect(events().slice(-3)).toEqual([
            'end copy',
            'remove snapshot',
            'remove volume',
        ]);
    });

    test('when the file can’t be written while Appwrite is paused', async () => {
        process.env.FAIL = 'file';
        await expect(backUp('semi-hot')).rejects.toThrow(
            'No space left on device',
        );
        expect(fs.readdirSync('backups')).toEqual([]);
        expect(events().at(-1)).toBe(
            'compose unpause appwrite mariadb clickhouse',
        );
    });
});
