import { expect, test } from 'bun:test';
import { checkSpace } from '../src/backup/space';
import { backupTypes, type BackupType } from '../src/backup/types';
import { engines, type InstalledDatabase } from '../src/databases';
import type { Measure } from '../src/docker/disk';

const type = (id: string) =>
    backupTypes.find((type) => type.id === id) as BackupType;
const database = (id: string) =>
    ({
        engine: engines.find((engine) => engine.id === id),
    }) as InstalledDatabase;
const databases = [database('mariadb'), database('clickhouse')];

/** 40 of MariaDB, 50 of ClickHouse & 10 of files. */
const measure = (
    docker: number,
    folder = docker,
    sameDisk = true,
): Measure => ({
    sizes: new Map([
        ['appwrite_appwrite-mariadb', 40],
        ['appwrite_appwrite-clickhouse', 50],
        ['appwrite_appwrite-uploads', 10],
    ]),
    docker: { id: 1, free: docker },
    folder: { id: sameDisk ? 1 : 2, free: folder },
});

test('there’s room', () => {
    expect(checkSpace(measure(1000), databases, type('hot'))).toBeNull();
});

test('only the hot backup copies databases, & ClickHouse needs no copy', () => {
    expect(checkSpace(measure(42), databases, type('hot'))).toMatchObject({
        need: expect.any(Number),
        certain: true,
    });
    // 40 for the copy fit, the backup next to it may not.
    expect(checkSpace(measure(100), databases, type('hot'))?.certain).toBe(
        false,
    );
    expect(checkSpace(measure(115), databases, type('cold'))).toBeNull();
});

test('disks are counted apart', () => {
    expect(
        checkSpace(measure(50, 120, false), databases, type('hot')),
    ).toBeNull();
    expect(
        checkSpace(measure(50, 20, false), databases, type('hot')),
    ).toMatchObject({ free: 20, certain: false });
});
