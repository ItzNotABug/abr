import * as path from 'node:path';
import { volumeName } from '../appwrite/volumes';
import {
    DatabaseEngine,
    type LiveDatabase,
    type Snapshot,
    type CopyOptions,
} from './engine';

/** Copied as files by `pg_basebackup`, with the indexes & settings, so a restore only unpacks it like any other volume. */
export class PostgreSQL extends DatabaseEngine {
    readonly id = 'postgresql';
    readonly name = 'PostgreSQL';
    readonly volume = volumeName('appwrite-postgresql');
    readonly dataDir = '/var/lib/postgresql';
    readonly method = 'copy';

    /** Appwrite 1.9 mounts the volume next to the folder the image uses, so its data isn't in the volume. */
    override keepsDataInVolume({ mountPoint, env }: LiveDatabase): boolean {
        const data = env.PGDATA ?? mountPoint;
        return !path.posix.relative(mountPoint, data).startsWith('..');
    }

    protected take(
        live: LiveDatabase,
        options: CopyOptions,
    ): Promise<Snapshot> {
        return this.copyWithTools(live, options, {
            env: {
                PGHOST: '127.0.0.1',
                PGUSER: live.env.POSTGRES_USER || 'postgres',
                PGPASSWORD: live.env.POSTGRES_PASSWORD ?? '',
            },
            script: `copy=/snapshot/$(realpath -m --relative-to=${live.mountPoint} "$PGDATA")
pg_basebackup --pgdata="$copy" --checkpoint=fast
# every file against the server's checksums, & that its log is complete.
pg_verifybackup --quiet "$copy"
chown -R postgres:postgres /snapshot`,
        });
    }
}
