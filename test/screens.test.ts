import { afterEach, describe, expect, test } from 'bun:test';
import { createTestRenderer } from '@opentui/core/testing';
import type { Install } from '../src/appwrite/install';
import type { BackupFile } from '../src/archive/library';
import { suggested } from '../src/backup/schedule';
import { engines } from '../src/databases';
import { AbrError } from '../src/errors';
import { Interrupt } from '../src/interrupt';
import type { RestorePlan } from '../src/restore/restore';
import {
    confirmationWord,
    isConfirmed,
} from '../src/ui/terminal/screens/confirm';
import { TerminalUi } from '../src/ui/terminal/terminal';
import { serverName, Window } from '../src/ui/terminal/window';
import type { Overview } from '../src/ui/ui';

const MB = 1024 ** 2;
const sizes = {
    'appwrite_appwrite-mariadb': 4900 * MB,
    'appwrite_appwrite-clickhouse': 2100 * MB,
    'appwrite_appwrite-uploads': 1600 * MB,
    'appwrite-builds': 717 * MB,
    'appwrite_appwrite-functions': 143 * MB,
    'appwrite_appwrite-redis': 24 * MB,
    'appwrite_a-volume-with-a-very-long-name-of-its-own': 8 * MB,
};
const volumes = new Map(Object.entries(sizes));

function backupFrom(daysAgo: number): BackupFile {
    const name = `backup-example-${daysAgo}.tar.zst.gpg`;
    return {
        path: `/srv/backups/${name}`,
        name,
        createdAt: new Date(Date.now() - daysAgo * 86_400_000),
        size: 3400 * MB,
        encrypted: daysAgo % 5 !== 3,
        details: {
            appwrite: '2.8.1',
            type: 'hot',
            volumes: sizes,
            duration: 161_000,
            downtime: 0,
            writing: { bytes: 9000 * MB, duration: 116_000 },
        },
    };
}
const backups = Array.from({ length: 30 }, (_, i) => backupFrom(i));
const [newest = backupFrom(0)] = backups;

const install: Install = {
    project: 'appwrite',
    version: '2.8.1',
    databases: engines
        .filter(({ id }) => ['mariadb', 'clickhouse'].includes(id))
        .map((engine) => ({
            engine,
            service: engine.id,
            isMain: engine.id === 'mariadb',
            container: engine.id,
            mountPoint: engine.dataDir,
        })),
    volumes: [...volumes.keys()],
    skipped: [],
    files: [],
    notCovered: [],
};
const disk = { size: 80_000 * MB, free: 45_000 * MB };
const overview: Overview = {
    install,
    problem: null,
    stack: { running: ['appwrite'], notRunning: ['worker'], uptime: '2 days' },
    measure: { sizes: volumes, leftOut: [], docker: disk, folder: disk },
    backups,
    schedule: {
        daily: '03:00',
        type: 'hot',
        encrypt: true,
        keep: 7,
        folder: process.cwd(),
        state: 'missing',
    },
};

/** The worst case: everything that can be said is said. */
const plan: RestorePlan = {
    file: { ...newest, name: 'backup-old.tar.gz' },
    contents: {
        volumes: new Map([...volumes].slice(1)),
        files: ['.env', 'docker-compose.yml'],
        dumps: [],
        filesEnd: 0,
    },
    current: volumes,
    removal: {
        containers: ['a', 'b'],
        volumes: [...volumes.keys()].map((name, i) => ({
            name,
            inBackup: i > 0,
            usedBy: [],
        })),
        folder: true,
        filesNotInBackup: ['extra.yml', 'clickhouse-config.xml'],
        keepsBuilds: false,
        problem: null,
        isUnsure: true,
    },
    folder: {
        databases: [],
        images: ['one'],
        moved: ['data'],
        formerDir: '/root/appwrite',
    },
};

const windows = [
    [80, 24],
    [100, 30],
    [140, 40],
    [200, 50],
] as const;

let close = async (): Promise<void> => {};
afterEach(() => close());

async function openUi(width: number, height: number) {
    const setup = await createTestRenderer({
        width,
        height,
        exitOnCtrlC: false,
    });
    const interrupt = new Interrupt();
    const window = new Window(setup.renderer);
    const ui = new TerminalUi(window, interrupt);
    close = async () => window.close();
    return {
        ui,
        interrupt,
        keys: setup.mockInput,
        async frame(): Promise<string> {
            await setup.renderOnce();
            return setup.captureCharFrame();
        },
    };
}

/** A question that nobody answers. */
const ask = (question: Promise<unknown>) => void question.catch(() => {});

type Session = Awaited<ReturnType<typeof openUi>>;

const scenes: Record<string, (session: Session) => void> = {
    start: ({ ui }) => ask(ui.chooseCommand(overview)),
    'start on restore': ({ ui, keys }) => {
        ask(ui.chooseCommand(overview));
        keys.pressArrow('down');
        keys.pressArrow('down');
    },
    'start on share': ({ ui, keys }) => {
        ask(ui.chooseCommand(overview));
        keys.pressArrow('down');
        keys.pressArrow('down');
        keys.pressArrow('down');
    },
    'start without anything': ({ ui }) =>
        ask(
            ui.chooseCommand({
                ...overview,
                install: null,
                stack: null,
                measure: null,
                backups: [],
            }),
        ),
    'start on the daily backup': ({ ui, keys }) => {
        ask(ui.chooseCommand(overview));
        keys.pressArrow('down');
    },
    schedule: ({ ui }) =>
        ask(ui.chooseSchedule({ ...suggested, keep: 30 }, overview)),
    'the first schedule': ({ ui }) =>
        ask(
            ui.chooseSchedule(suggested, {
                ...overview,
                measure: null,
                backups: [],
                schedule: null,
            }),
        ),
    'passphrase of a schedule': ({ ui }) => {
        ask(ui.chooseSchedule(suggested, overview));
        ask(ui.askPassphrase('schedule', 'The two aren’t the same.'));
    },
    type: ({ ui }) => ask(ui.chooseBackup({}, overview)),
    'type with folders that no backup has': ({ ui }) =>
        ask(
            ui.chooseBackup(
                {},
                {
                    ...overview,
                    install: {
                        ...install,
                        notCovered: [
                            'the folder /srv/appwrite/data, used by appwrite and appwrite-worker-builds',
                            'the volume shop',
                        ],
                    },
                },
            ),
        ),
    passphrase: ({ ui }) => {
        ask(ui.chooseBackup({}, overview));
        ask(ui.askPassphrase('encrypt', 'The two aren’t the same.'));
    },
    space: ({ ui }) => {
        ask(ui.chooseBackup({}, overview));
        ask(ui.confirmSpace({ need: 9000 * MB, free: 4000 * MB }));
    },
    files: ({ ui }) => ask(ui.chooseFile(backups, 'restore', install)),
    confirm: ({ ui }) => ask(ui.confirmRestore(plan, null)),
    'confirm on an empty server': ({ ui }) =>
        ask(
            ui.confirmRestore(
                {
                    ...plan,
                    removal: { ...plan.removal, containers: [], volumes: [] },
                },
                null,
            ),
        ),
    progress: ({ ui }) => {
        ui.begin('backup');
        ui.plan(['Copy MariaDB', 'Snapshot ClickHouse', 'Write the file']);
        ui.next();
        ui.volumes(volumes, new Set());
        ui.moved('appwrite_appwrite-mariadb', 2000 * MB);
        for (let i = 0; i < 9; i++)
            ui.warn('Something long happened. '.repeat(6));
    },
    report: ({ ui }) => {
        ui.begin('backup');
        ui.volumes(volumes, new Set());
        ask(
            ui.showReport({
                title: 'Backup complete',
                facts: [['File', newest.path]],
                notes: ['Not in the backup: a folder, another one.'],
                command: { purpose: 'Copy it:', line: 'scp example .' },
                saved: newest,
            }),
        );
    },
    error: ({ ui }) => {
        ui.begin('backup');
        ui.next();
        ask(ui.showError(new AbrError('It failed. '.repeat(20), 'Do this.')));
    },
};

describe.each(windows)('at %ix%i', (width, height) => {
    test.each(Object.keys(scenes))('%s has no broken frames', async (name) => {
        const session = await openUi(width, height);
        scenes[name]?.(session);
        const frame = await session.frame();
        expect(findBrokenFrames(frame)).toEqual([]);
        // the keys are always there.
        expect(frame.trimEnd().split('\n')).toHaveLength(height);
    });

    test('the question over a running restore keeps its frame', async () => {
        const { ui, interrupt, keys, frame } = await openUi(width, height);
        ui.begin('restore');
        ui.volumes(volumes, new Set());
        void interrupt.guard(
            () => {},
            () => new Promise(() => {}),
        );
        keys.pressCtrlC();
        const lines = (await frame()).split('\n');
        const top = lines.findIndex((line) => line.includes('┏━ Stop now?'));
        const bottom = lines.findIndex((line) => line.includes('┗━'));
        const left = lines[top]?.indexOf('┏') ?? -1;
        for (const line of lines.slice(top + 1, bottom)) {
            expect(line[left]).toBe('┃');
        }
        expect(bottom).toBeGreaterThan(top);
    });
});

/** Text that runs through a frame leaves a gap in it. */
function findBrokenFrames(frame: string): string[] {
    const rows = frame.split('\n').map((row) => [...row]);
    const at = (x: number, y: number) => rows[y]?.[x];
    const broken: string[] = [];
    rows.forEach((row, top) =>
        row.forEach((cell, left) => {
            if (cell !== '╭' && cell !== '┏') return;
            const [side, line, corner, topRight] =
                cell === '╭' ? ['│', '─', '╰', '╮'] : ['┃', '━', '┗', '┓'];
            const right = row.indexOf(topRight ?? '', left);
            let bottom = top + 1;
            while (at(left, bottom) === side && at(right, bottom) === side) {
                bottom++;
            }
            const last = rows[bottom]?.slice(left + 1, right).join('');
            const isClosed =
                at(left, bottom) === corner &&
                last === line?.repeat(right - left - 1);
            if (!isClosed)
                broken.push(`${left},${top} breaks in row ${bottom}`);
        }),
    );
    return broken;
}

test('a restore needs the server’s name, or a word if that says nothing', async () => {
    expect(confirmationWord('')).toBe('delete');
    expect(confirmationWord('localhost')).toBe('delete');
    expect(confirmationWord('a'.repeat(41))).toBe('delete');
    expect(confirmationWord('ubuntu-s-2vcpu-4gb-fra1-01')).toBe(
        'ubuntu-s-2vcpu-4gb-fra1-01',
    );
    expect(isConfirmed('', 'delete')).toBe(false);
    expect(isConfirmed(' Delete ', 'delete')).toBe(true);
});

test('Enter alone never deletes', async () => {
    const { ui, keys, frame } = await openUi(80, 24);
    let answer: string | null = null;
    ask(ui.confirmRestore(plan, newest).then((given) => (answer = given)));
    keys.pressArrow('down');
    keys.pressEnter();
    keys.pressEnter();
    expect(await frame()).toContain('Type it first');
    expect(answer).toBeNull();

    await keys.typeText('not it');
    keys.pressEnter();
    expect(await frame()).toContain('That’s not it');
    expect(answer).toBeNull();

    keys.pressKey('u', { ctrl: true });
    await keys.typeText(confirmationWord(serverName));
    keys.pressEnter();
    await frame();
    expect(answer).toBe('restore' as never);
});

test('after a backup of this server, the first answer is to go back', async () => {
    const { ui, frame } = await openUi(80, 24);
    ask(ui.confirmRestore(plan, newest));
    const text = await frame();
    expect(text).toContain('▌ Go back');
    expect(text).toContain('only in the new backup');
    expect(text).not.toContain('gone for good');
});

test('100% only shows once Appwrite answers', async () => {
    const { ui, frame } = await openUi(80, 24);
    ui.begin('restore');
    ui.plan(['Restore', 'Start Appwrite']);
    ui.next();
    ui.appwrite('stopped');
    ui.volumes(volumes, new Set());
    for (const [volume, size] of volumes) ui.moved(volume, size);
    expect(await frame()).toContain('99%');
    ui.next();
    ui.appwrite('starting');
    const text = await frame();
    expect(text).toContain('0:00  Data is back');
    expect(text).not.toContain('100%');
});

test('a dump shows how far it is, but no bytes', async () => {
    const { ui, frame } = await openUi(100, 30);
    const dump = 'appwrite_appwrite-postgresql';
    const uploads = 'appwrite_appwrite-uploads';
    ui.begin('backup');
    ui.plan(['Dump PostgreSQL', 'Write the file']);
    ui.next();
    const all = new Map([
        [dump, 7700 * MB],
        [uploads, 900 * MB],
    ]);
    ui.volumes(all, new Set([dump]));
    ui.moved(dump, 0.36 * 7700 * MB);
    const during = await frame();
    expect(during).toContain('36%');
    // the size of a volume is right, but nothing was copied yet.
    expect(during).not.toMatch(/B of|B\/s/);

    ui.moved(dump, 7700 * MB);
    ui.next();
    ui.moved(uploads, 450 * MB);
    const after = await frame();
    expect(after).toMatch(/Saved PostgreSQL +│|Saved PostgreSQL *$/m);
    // the total has no byte of the dump in it.
    expect(after).toContain('450 MB of 900 MB');
    expect(after).toContain('PostgreSQL ✓');
    // the file has much less than that of it.
    expect(after).not.toContain('7.5 GB');
});

test('a schedule that someone edited is on, but nobody knows when', async () => {
    const { ui, keys, frame } = await openUi(140, 40);
    const edited = { ...suggested, folder: '', state: 'edited' as const };
    ask(ui.chooseCommand({ ...overview, schedule: edited }));
    keys.pressArrow('down');
    const text = await frame();
    expect(text).toContain('! /etc/cron.d/abr was edited');
    expect(text).not.toContain('the next in');
});
