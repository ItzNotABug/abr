import * as path from 'node:path';
import { volumeName } from '../appwrite/volumes';
import type { Temporary } from '../docker/temporary';
import { DatabaseEngine, type LiveDatabase, type Snapshot } from './engine';

/** Copied by `pg_basebackup` with the log it needs, so it recovers to the end of the copy on its first start. */
export class PostgreSQL extends DatabaseEngine {
    readonly id = 'postgresql';
    readonly name = 'PostgreSQL';
    readonly volume = volumeName('appwrite-postgresql');
    readonly dataDir = '/var/lib/postgresql';

    /** Appwrite 1.9 mounts the volume next to the folder the image uses, so its data isn't in the volume. */
    override keepsDataInVolume(live: LiveDatabase): boolean {
        return !dataFolder(live).startsWith('..');
    }

    protected take(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
    ): Promise<Snapshot> {
        const data = dataFolder(live);
        return this.copyWithTools(live, temporary, signal, {
            env: {
                PGUSER: live.env.POSTGRES_USER || 'postgres',
                PGPASSWORD: live.env.POSTGRES_PASSWORD ?? '',
            },
            // no sync & no manifest: the copy only lives until it's archived, & the archive has its own checksums.
            script: `mkdir -p "/snapshot/${data}"
pg_basebackup --pgdata="/snapshot/${data}" --host=127.0.0.1 --port=5432 --wal-method=stream --checkpoint=fast --no-sync --no-manifest --no-password
chown -R postgres:postgres /snapshot`,
        });
    }
}

/** The folder in the volume with the data, which the image names after the version. */
function dataFolder({ mountPoint, env }: LiveDatabase): string {
    return path.posix.relative(mountPoint, env.PGDATA ?? mountPoint);
}
