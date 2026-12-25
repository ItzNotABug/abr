import { expect, test } from 'bun:test';
import { DumpProgress, parseSizes } from '../src/databases/dump-progress';
import { followVolumes } from '../src/progress';

test('a position in the archive is a share of each volume', () => {
    const moved = new Map<string, number>();
    const follow = followVolumes(
        new Map([
            ['a', 100],
            ['b', 50],
        ]),
        (volume, bytes) => moved.set(volume, bytes),
    );
    follow(30);
    expect([...moved]).toEqual([['a', 30]]);
    follow(120);
    expect([...moved]).toEqual([
        ['a', 100],
        ['b', 20],
    ]);
    // the archive is a bit larger than what's in it.
    follow(1000);
    expect(moved.get('b')).toBe(50);
});

test('a dump is as far as its tables', () => {
    const shares: number[] = [];
    const progress = new DumpProgress(
        parseSizes(['100 orders', '300 with space']),
        (share) => shares.push(share),
    );
    progress.at('orders', 0);
    progress.at('orders', 50);
    progress.at('with space', 0);
    // SQL can be larger than the table's files.
    progress.at('with space', 900);
    progress.at('unknown', 10);
    expect(shares).toEqual([0, 0.125, 0.25, 1, 1]);
});
