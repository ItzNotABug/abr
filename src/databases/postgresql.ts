import { volumeName } from '../appwrite/volumes';
import { DatabaseEngine, type CopyOptions, type LiveDatabase } from './engine';

/** Copied as files by `pg_basebackup`, with the indexes and settings, so a restore only unpacks it like any other volume. */
export class PostgreSQL extends DatabaseEngine {
    readonly id = 'postgresql';
    readonly name = 'PostgreSQL';
    readonly volume = volumeName('appwrite-postgresql');
    readonly dataDir = '/var/lib/postgresql';
    readonly method = 'copy';

    protected take(live: LiveDatabase, options: CopyOptions): Promise<number> {
        return this.copyWithTools(live, options, {
            env: {
                PGHOST: '127.0.0.1',
                PGUSER: live.env.POSTGRES_USER || 'postgres',
                PGPASSWORD: live.env.POSTGRES_PASSWORD ?? '',
            },
            script: `copy=/snapshot/$(realpath -m --relative-to=${live.mountPoint} "$PGDATA")
[[ $copy != */..* ]] || { echo 'its data is outside of its volume.' >&2; exit 1; }
pg_basebackup --pgdata="$copy" --checkpoint=fast
# every file against the server's checksums, and that its log is complete.
pg_verifybackup --quiet "$copy"
chown -R postgres:postgres /snapshot`,
        });
    }
}
