import { expect, test } from 'bun:test';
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
