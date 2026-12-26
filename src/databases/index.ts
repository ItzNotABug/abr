import { ClickHouse } from './clickhouse';
import type { DatabaseEngine } from './engine';
import { MariaDB } from './mariadb';
import { MongoDB } from './mongodb';
import { PostgreSQL } from './postgresql';

export { DatabaseEngine } from './engine';
export type { InstalledDatabase, LiveDatabase, Target } from './engine';

/** Every database ABR knows, in the order hot backups copy them. A new one is a file here and a line in this list. */
export const engines: DatabaseEngine[] = [
    new MariaDB(),
    new PostgreSQL(),
    new MongoDB(),
    new ClickHouse(),
];
