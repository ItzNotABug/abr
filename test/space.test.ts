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
    leftOut: [],
    sizes: new Map([
        ['appwrite_appwrite-mariadb', 40],
        ['appwrite_appwrite-clickhouse', 50],
        ['appwrite_appwrite-uploads', 10],
    ]),
    docker: { size: 200, free: docker },
    folder: { size: sameDisk ? 200 : 300, free: folder },
});

test('there’s room', () => {
    expect(checkSpace(measure(1000), databases, type('hot'))).toBeNull();
});

test('the hot backup needs room for a copy of the database first', () => {
    // 40 for the copy & half of it in the backup, 50 of ClickHouse, 10 of files.
    expect(checkSpace(measure(133), databases, type('hot'))).toBeNull();
    expect(checkSpace(measure(131), databases, type('hot'))?.free).toBe(131);
    expect(checkSpace(measure(111), databases, type('cold'))).toBeNull();
    expect(checkSpace(measure(109), databases, type('cold'))?.free).toBe(109);
});

test('disks are counted apart', () => {
    const roomy = measure(45, 89, false);
    expect(checkSpace(roomy, databases, type('hot'))).toBeNull();
    const small = measure(43, 89, false);
    expect(checkSpace(small, databases, type('hot'))?.free).toBe(43);
    const full = measure(45, 87, false);
    expect(checkSpace(full, databases, type('hot'))?.free).toBe(87);
});
