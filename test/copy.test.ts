import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { checkedCopy } from '../src/databases/engine';
import { compareServices } from '../src/restore/restore';

/** Runs a copy with these tables on the server before & after it, & these in it. */
function copy(before: string[], after: string[], copied: string[]) {
    const print = (lines: string[]) => `printf '%s\\n' ${lines.join(' ')}`;
    const { status, stderr } = spawnSync(
        'sh',
        [
            '-c',
            `set -e\nnow=before\n${checkedCopy({
                tables: `if [ $now = before ]; then ${print(before)}; else ${print(after)}; fi`,
                script: 'now=after',
                copied: print(copied),
            })}`,
        ],
        { encoding: 'utf8' },
    );
    return { isFine: status === 0, stderr };
}

test('a copy with every table is fine, in any order', () => {
    expect(copy(['a', 'b'], ['b', 'a'], ['b', 'a']).isFine).toBe(true);
});

test('tables that came or went during the copy don’t count', () => {
    expect(copy(['a', 'gone'], ['a', 'new'], ['a']).isFine).toBe(true);
});

test('a copy without one of the tables fails & names it', () => {
    const { isFine, stderr } = copy(['a', 'b'], ['a', 'b'], ['a']);
    expect(isFine).toBe(false);
    expect(stderr).toContain('1 of 2 tables are missing in the copy, e.g. b.');
});

test('changed services are named', () => {
    expect(compareServices(['appwrite', 'redis'], ['redis', 'appwrite'])).toBe(
        null,
    );
    expect(compareServices(null, ['appwrite'])).toBe(null);
    expect(compareServices(['appwrite', 'mine'], ['appwrite', 'geo'])).toBe(
        'Unlike before, Appwrite also starts geo and doesn’t start mine. That’s how the backup’s Compose files have it.',
    );
});
