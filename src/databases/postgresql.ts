import * as path from 'node:path';
import { volumeName } from '../appwrite/volumes';
import { dockerList } from '../docker/docker';
import { DumpProgress, parseSizes } from './dump-progress';
import {
    DatabaseEngine,
    type InstalledDatabase,
    type LiveDatabase,
    type Snapshot,
    type CopyOptions,
} from './engine';

/** Settings a person may have changed. They're files next to the data, not in it. */
const settingFiles =
    'postgresql.conf postgresql.auto.conf pg_hba.conf pg_ident.conf';

/** SQL for the databases to save. */
const ownDatabases =
    'FROM pg_database WHERE datallowconn AND NOT datistemplate';

/**
 * Dumped by `pg_dump`, each database as of one moment. About half as large as its files in the backup,
 * as the indexes are made again. `pg_restore` loads several tables at once.
 */
export class PostgreSQL extends DatabaseEngine {
    readonly id = 'postgresql';
    readonly name = 'PostgreSQL';
    readonly volume = volumeName('appwrite-postgresql');
    readonly dataDir = '/var/lib/postgresql';
    override readonly dump = 'postgresql.dump';
    readonly method = 'dump';

    /** Appwrite 1.9 mounts the volume next to the folder the image uses, so its data isn't in the volume. */
    override keepsDataInVolume({ mountPoint, env }: LiveDatabase): boolean {
        const data = env.PGDATA ?? mountPoint;
        return !path.posix.relative(mountPoint, data).startsWith('..');
    }

    protected async take(
        live: LiveDatabase,
        options: CopyOptions,
    ): Promise<Snapshot> {
        const env = {
            PGHOST: '127.0.0.1',
            PGUSER: live.env.POSTGRES_USER || 'postgres',
            PGPASSWORD: live.env.POSTGRES_PASSWORD ?? '',
            PGDATABASE: 'postgres',
        };
        const progress = new DumpProgress(
            await tableSizes(live, env).catch(() => new Map()),
            options.onProgress,
        );

        return this.copyWithTools(live, options, {
            env,
            script: `dump=/snapshot/${this.dump}
mkdir "$dump"
cd "$PGDATA"
cp ${settingFiles} "$dump/"
# users & their passwords.
pg_dumpall --globals-only > "$dump/globals.sql"
psql -At -c "SELECT oid ${ownDatabases}" > "$dump/databases"
while read -r id; do
  export PGDATABASE=$(PGDATABASE=postgres psql -At -c "SELECT datname FROM pg_database WHERE oid = $id")
  # how far large tables are.
  while sleep 1; do psql -AtF ' ' -c "SELECT '@' || bytes_processed, nspname || '.' || relname FROM pg_stat_progress_copy JOIN pg_class c ON c.oid = relid JOIN pg_namespace n ON n.oid = relnamespace WHERE command = 'COPY TO'" >&2 || true; done &
  pg_dump --verbose --format=custom --compress=zstd:3 --file="$dump/$id.pgdump"
  kill $!
done < "$dump/databases"`,
            // by their number in the database, names can be anything.
            tables: `ids=$(psql -At -c "SELECT oid ${ownDatabases}")
for id in $ids; do
  PGDATABASE=$(psql -At -c "SELECT datname FROM pg_database WHERE oid = $id") psql -At -c "SELECT '$id ' || c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = relnamespace WHERE relkind = 'r' AND relpersistence <> 't' AND nspname NOT IN ('pg_catalog', 'information_schema') AND NOT EXISTS (SELECT FROM pg_depend WHERE classid = 'pg_class'::regclass AND objid = c.oid AND deptype = 'e')"
done`,
            copied: `grep -q '^-- PostgreSQL database cluster dump complete' "$dump/globals.sql" || { echo 'the dump of the users has no end.' >&2; exit 1; }
for id in $(cat "$dump/databases"); do
  # reads all of it, the list alone is fine with a file that ends early.
  pg_restore --file=/dev/null "$dump/$id.pgdump"
  pg_restore --list "$dump/$id.pgdump" | awk -v id=$id '$4 == "TABLE" && $5 == "DATA" { print id, $3 }'
done`,
            onNote(line) {
                const [, bytes, copied] = /^@(\d+) (.+)$/.exec(line) ?? [];
                if (copied) progress.at(copied, Number(bytes));
                const started =
                    /^pg_dump: dumping contents of table "(.+)"$/.exec(
                        line,
                    )?.[1];
                if (started) progress.at(started, 0);
                return (
                    Boolean(copied) ||
                    (line.startsWith('pg_dump: ') && !/error:/.test(line))
                );
            },
        });
    }

    /**
     * Loads it with a temporary server that never waits for the disk. If that fails, the restore is run again.
     * None of its settings stay, Appwrite's own server starts after it was shut down cleanly.
     */
    override async loadDump(
        { service, mountPoint }: InstalledDatabase,
        options: CopyOptions,
    ): Promise<void> {
        let entries = 0;
        let loaded = 0;
        await this.runInstead(
            service,
            `fail() { tail -n 20 "$1" >&2; exit 1; }
target=$PGDATA
export dump=${mountPoint}/${this.dump} new=${mountPoint}/abr-new
export PGUSER="\${POSTGRES_USER:-postgres}" PGDATABASE=postgres PGHOST=/tmp
mkdir -p "$new" "$target"
chown -R postgres:postgres "$dump" "$new"
password=$(mktemp)
printf '%s\\n' "$POSTGRES_PASSWORD" > "$password"
chown postgres "$password"
run() { gosu postgres "$@"; }
run initdb --pgdata="$new" --username="$PGUSER" --pwfile="$password" --auth=trust $POSTGRES_INITDB_ARGS > /tmp/init.log 2>&1 || fail /tmp/init.log
rm "$password"
run pg_ctl --pgdata="$new" --log=/tmp/server.log --wait --timeout=300 --options="-c listen_addresses= -c unix_socket_directories=/tmp -c fsync=off -c full_page_writes=off -c synchronous_commit=off -c wal_level=minimal -c max_wal_senders=0 -c max_wal_size=2GB -c maintenance_work_mem=256MB -c max_parallel_maintenance_workers=0 -c autovacuum=off" start > /dev/null || fail /tmp/server.log
# initdb made the first user already.
own=$(psql -At -c "SELECT format('CREATE ROLE %I;', current_user)")
grep -vxF "$own" "$dump/globals.sql" | psql --quiet --set=ON_ERROR_STOP=1 > /dev/null
echo "@$(while read -r id; do pg_restore --list "$dump/$id.pgdump"; done < "$dump/databases" | grep -vc '^;')" >&2
while read -r id; do
  pg_restore --verbose --clean --if-exists --create --exit-on-error --jobs="$(nproc)" --dbname=template1 "$dump/$id.pgdump"
done < "$dump/databases"
# without statistics, the first queries would be slow.
vacuumdb --all --analyze-only --quiet --jobs="$(nproc)"
run pg_ctl --pgdata="$new" --mode=fast --wait --timeout=300 stop > /dev/null || fail /tmp/server.log
run cp ${settingFiles
                .split(' ')
                .map((file) => `"$dump/${file}"`)
                .join(' ')} "$new/"
rm -r "$dump"
find "$new" -mindepth 1 -maxdepth 1 -exec mv -t "$target" {} +
rmdir "$new"
chown postgres:postgres "$target"
chmod 700 "$target"
sync -f "$target"`,
            options,
            (line) => {
                entries = Number(/^@(\d+)$/.exec(line)?.[1] ?? entries);
                if (/^pg_restore: finished item/.test(line)) {
                    options.onProgress(Math.min(1, ++loaded / entries));
                }
                return (
                    /^@\d+$/.test(line) ||
                    (line.startsWith('pg_restore: ') && !/error:/.test(line))
                );
            },
        );
    }
}

/** The bytes of each table without its indexes, in all databases. */
async function tableSizes(
    { container }: LiveDatabase,
    env: Record<string, string>,
): Promise<Map<string, number>> {
    const query = (database: string, sql: string) =>
        dockerList(
            [
                'exec',
                ...Object.keys(env).flatMap((name) => ['--env', name]),
                container,
                'psql',
                '-At',
                `--dbname=${database}`,
                '-c',
                sql,
            ],
            { env },
        );
    const databases = await query('postgres', `SELECT datname ${ownDatabases}`);
    const lines = await Promise.all(
        databases.map((database) =>
            query(
                database,
                "SELECT pg_table_size(c.oid) || ' ' || nspname || '.' || relname FROM pg_class c JOIN pg_namespace n ON n.oid = relnamespace WHERE relkind IN ('r', 'm') AND nspname NOT IN ('pg_catalog', 'information_schema')",
            ),
        ),
    );
    return parseSizes(lines.flat());
}
