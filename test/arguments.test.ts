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

    test.each([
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
