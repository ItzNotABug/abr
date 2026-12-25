import { ClickHouse } from './clickhouse';
import type { DatabaseEngine } from './engine';
import { MariaDB } from './mariadb';
import { MongoDB } from './mongodb';
import { PostgreSQL } from './postgresql';

export { completeMark, DatabaseEngine } from './engine';
export type { InstalledDatabase, LiveDatabase, Snapshot } from './engine';

/** Every database ABR knows, in the order hot backups copy them. A new one is a file here & a line in this list. */
export const engines: DatabaseEngine[] = [
    new MariaDB(),
    new PostgreSQL(),
    new MongoDB(),
    new ClickHouse(),
];
