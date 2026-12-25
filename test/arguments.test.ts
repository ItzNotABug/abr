import { describe, expect, test } from 'bun:test';
import { parseCommand } from '../src/arguments';
import { UsageError } from '../src/errors';

describe('the command line', () => {
    test('starts with an overview', () => {
        expect(parseCommand([])).toEqual({ name: 'start' });
    });

    test('has everything a script needs', () => {
        expect(
            parseCommand(['backup', '--type', 'hot', '--encrypt', '--yes']),
        ).toEqual({
            name: 'backup',
            options: { type: 'hot', encrypt: true, yes: true },
        });
        expect(parseCommand(['restore', '--file', 'a.tar.zst'])).toMatchObject({
            name: 'restore',
            options: { file: 'a.tar.zst' },
        });
        expect(parseCommand(['backup', '--no-encrypt'])).toMatchObject({
            options: { encrypt: false },
        });
    });

    test('has everything for a schedule', () => {
        const words =
            'schedule --daily 3:00 --type hot --encrypt --keep 7'.split(' ');
        expect(parseCommand(words)).toEqual({
            name: 'schedule',
            options: {
                daily: '03:00',
                type: 'hot',
                encrypt: true,
                keep: 7,
                off: undefined,
            },
        });
        expect(parseCommand(['schedule', '--off'])).toMatchObject({
            options: { off: true },
        });
        expect(parseCommand(['backup', '--keep', '2'])).toMatchObject({
            options: { keep: 2 },
        });
    });

    test.each([
        [['schedule', '--daily', '24:00']],
        [['schedule', '--daily', '3']],
        [['schedule', '--off', '--keep', '2']],
        [['schedule', '--yes']],
        [['backup', '--keep', '0']],
        [['backup', '--keep', '-1']],
        [['backup', '--keep', '2.5']],
        [['backup', '--keep', 'all']],
        [['backup', '--daily', '03:00']],
        [['restore', '--keep', '2']],
        [['restroe']],
        [['backup', 'restore']],
        [['backup', '--type', 'warm']],
        [['backup', '--file', 'x']],
        [['restore', '--type', 'hot']],
        [['--yes']],
        [['share', '--expires']],
        [['backup', '--encrypted']],
    ])('refuses %p', (args) => {
        expect(() => parseCommand(args)).toThrow(UsageError);
    });
});
