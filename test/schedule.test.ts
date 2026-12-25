import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BackupDetails } from '../src/archive/details';
import { deleteOldScheduled, listBackups } from '../src/archive/library';
import {
    checkLast,
    cronText,
    parseCron,
    passphraseFile,
    runTimes,
    suggested,
} from '../src/backup/schedule';

const before = process.cwd();
let folder = '';
beforeEach(() => {
    folder = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'abr-test-')),
    );
    fs.mkdirSync(path.join(folder, 'backups'));
    process.chdir(folder);
});
afterEach(() => {
    process.chdir(before);
    fs.rmSync(folder, { recursive: true });
});

const details: BackupDetails = {
    appwrite: '2.8.1',
    type: 'hot',
    volumes: { example: 1 },
    duration: 1,
    downtime: 0,
    writing: { bytes: 1, duration: 1 },
};

/** @param text of its details file, `null` for none. */
function add(name: string, text: string | null): string {
    fs.writeFileSync(`backups/${name}`, 'a backup');
    if (text !== null) fs.writeFileSync(`backups/${name}.json`, text);
    return name;
}
const byAbr = JSON.stringify({ ...details, scheduled: true });
const byHand = JSON.stringify(details);
const scheduledOn = (day: number, text = byAbr) =>
    add(
        `backup-2026-12-${String(day).padStart(2, '0')}T03-00-01.tar.zst.gpg`,
        text,
    );

/** Deletes as after a backup that made the file with this name. */
function keep(count: number, made: string): string[] {
    const file = listBackups().find(({ name }) => name === made);
    if (!file) throw new Error(`There’s no ${made}.`);
    return deleteOldScheduled(count, file);
}

describe('--keep', () => {
    test('deletes the oldest scheduled ones with their details', () => {
        const [first, second, third, made] = [1, 2, 3, 4].map((day) =>
            scheduledOn(day),
        );
        expect(keep(2, made ?? '')).toEqual([second ?? '', first ?? '']);
        expect(fs.readdirSync('backups').sort()).toEqual([
            third,
            `${third}.json`,
            made,
            `${made}.json`,
        ] as string[]);
        // there's nothing more to delete.
        expect(keep(2, made ?? '')).toEqual([]);
    });

    test('never deletes anything else', () => {
        const others = [
            add('backup-2026-01-01T03-00-01.tar.zst.gpg', byHand),
            add('backup-2026-01-02T03-00-01.tar.zst', null),
            add('backup-2026-01-03T03-00-01.tar.zst', '{"scheduled": true}'),
            add('backup-2026-01-04T03-00-01.tar.zst', byAbr.slice(0, 40)),
            add('backup-2026-01-05T03-00-01.tar.gz', null),
            add('backup-2026-01-06T03-00-01-keep-this.tar.zst', byAbr),
            add('backup-before-the-upgrade.tar.zst', byAbr),
            add('.partial-backup-2026-01-07T03-00-01.tar.zst', byAbr),
            add('something-else.tar.zst', byAbr),
        ];
        const outside = `${folder}/backup-2026-01-08T03-00-01.tar.zst`;
        fs.writeFileSync(outside, 'not in backups/');
        fs.writeFileSync(`${outside}.json`, byAbr);
        const was = fs.readdirSync('backups').sort();

        const old = scheduledOn(1);
        const made = scheduledOn(2);
        expect(keep(1, made)).toEqual([old]);
        expect(fs.readdirSync('backups').sort()).toEqual(
            [...was, made, `${made}.json`].sort(),
        );
        expect(others.every((name) => fs.existsSync(`backups/${name}`))).toBe(
            true,
        );
        expect(fs.existsSync(outside)).toBe(true);
    });

    test('never deletes the one that was just made, whatever the clock says', () => {
        const later = [10, 11, 12].map((day) => scheduledOn(day));
        // the clock was set back, so it has the oldest name.
        const made = scheduledOn(1);
        expect(keep(1, made)).toEqual(later.reverse());
        expect(listBackups().map(({ name }) => name)).toEqual([made]);
    });

    test('counts the new one, also if its details could not be saved', () => {
        const [first, second] = [scheduledOn(1), scheduledOn(2)];
        const made = add('backup-2026-12-03T03-00-01.tar.zst.gpg', null);
        expect(keep(2, made)).toEqual([first]);
        expect(fs.existsSync(`backups/${second}`)).toBe(true);
    });
});

describe('what cron reads', () => {
    const folders = [
        '/root',
        '/srv/my server',
        '/srv/100% & more',
        `/srv/it's "quoted"`,
        '/srv/$HOME and `date`',
        '/srv/back\\slash',
    ];

    test.each(folders)('has the folder %p as it is', (name) => {
        const plan = { ...suggested, daily: '22:05', keep: 14 };
        const text = cronText(plan, name, '/root/.bun/bin/abr', '/bin/docker');
        expect(parseCron(text)).toEqual({ ...plan, folder: name });
        const command = text.split('\n').at(-2) ?? '';
        expect(command).toStartWith('5 22 * * * root ');
        // cron would end the command there.
        expect(command).not.toContain('%');
        expect(text).toEndWith('\n');
    });

    test('has the type & no passphrase if it isn’t encrypted', () => {
        const plan = {
            ...suggested,
            type: 'semi-hot' as const,
            encrypt: false,
        };
        const text = cronText(plan, '/srv', '/abr', '/snap/bin/docker');
        expect(parseCron(text)).toEqual({ ...plan, folder: '/srv' });
        expect(text).toContain('--no-encrypt');
        expect(text).not.toContain('PASSPHRASE');
        expect(text).toContain('PATH=/snap/bin:');
    });

    test('is not taken for ABR’s if someone rewrote it', () => {
        const text = cronText(suggested, '/srv', '/abr', '/bin/docker');
        expect(parseCron(text.replace('* * * root', '* * 1 root'))).toBeNull();
        expect(parseCron(text.replace('--type hot', '--type warm'))).toBeNull();
        expect(parseCron('')).toBeNull();
    });

    test('runs in a shell with the exact folder & passphrase', async () => {
        const odd = `${folder}/it's 100% "odd" $HOME`;
        fs.mkdirSync(odd);
        const program = `${odd}/abr`;
        const script =
            '#!/bin/sh\npwd\nprintf "%s\\n" "$ABR_GPG_PASSPHRASE" "$@"\n';
        fs.writeFileSync(program, script, { mode: 0o755 });
        const passphrase = `a "b" 'c' $HOME \`date\` \\n 100% ü`;
        fs.writeFileSync('passphrase', passphrase);

        const text = cronText(suggested, odd, program, '/bin/docker')
            .replaceAll(passphraseFile, `${folder}/passphrase`)
            .replaceAll('/var/log/abr.log', `${folder}/log`);
        const lines = text.trim().split('\n').slice(1);
        const command = lines.pop()?.split(' root ')[1] ?? '';
        // as cron does it: up to the first "=" is the name, the rest is the value.
        const env = Object.fromEntries(
            lines.map((line) => {
                const at = line.indexOf('=');
                return [line.slice(0, at), line.slice(at + 1)];
            }),
        );
        await Bun.spawn(['/bin/sh', '-c', command], { env }).exited;
        const [, ...log] = fs.readFileSync('log', 'utf8').trim().split('\n');
        expect(log).toEqual([
            odd,
            passphrase,
            ...'backup --type hot --encrypt --keep 7'.split(' '),
        ]);
    });
});

describe('the time', () => {
    const at = (day: number, hour: number, minute = 0) =>
        new Date(2026, 11, day, hour, minute);

    test('is due at that minute, not before', () => {
        expect(runTimes('03:00', at(5, 2, 59))).toEqual({
            last: at(4, 3),
            next: at(5, 3),
        });
        expect(runTimes('03:00', at(5, 3))).toEqual({
            last: at(5, 3),
            next: at(6, 3),
        });
        // over the end of a year.
        expect(runTimes('00:00', at(31, 12)).next).toEqual(
            new Date(2027, 0, 1),
        );
    });

    test('tells whether the last one worked', () => {
        const check = (now: Date, since = at(1, 12)) =>
            checkLast('03:00', since, listBackups(), now);
        /** Names have the UTC time. */
        const addAt = (date: Date, text: string | null) =>
            add(
                `backup-${date.toISOString().slice(0, 19).replaceAll(':', '-')}.tar.zst`,
                text,
            );
        // set up at noon, so nothing was due yet.
        expect(check(at(1, 13))).toBe('waiting');
        expect(check(at(2, 4))).toBe('missing');
        addAt(at(1, 14), byAbr);
        expect(check(at(2, 4))).toBe('missing');
        // one made by hand says nothing about the schedule.
        addAt(at(2, 3, 30), byHand);
        expect(check(at(2, 4))).toBe('missing');
        addAt(new Date(at(2, 3).getTime() + 4000), byAbr);
        expect(check(at(2, 4))).toBe('worked');
        expect(check(at(3, 2))).toBe('worked');
        expect(check(at(3, 3, 1))).toBe('missing');
    });
});
