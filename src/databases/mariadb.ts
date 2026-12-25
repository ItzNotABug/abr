import { volumeName } from '../appwrite/volumes';
import { dockerList } from '../docker/docker';
import { AbrError } from '../errors';
import { DumpProgress, parseSizes } from './dump-progress';
import {
    DatabaseEngine,
    type InstalledDatabase,
    type LiveDatabase,
    type Snapshot,
    type CopyOptions,
} from './engine';
import splitDump from './split-dump.pl' with { type: 'text' };

/** Files next to the data that its image needs, for its healthcheck & upgrades. */
const extraFiles =
    '.my-healthcheck.cnf mysql_upgrade_info mariadb_upgrade_info multi-master.info';

/**
 * Dumped as SQL in one transaction, so all tables are as of one moment. About half as large as its files in the backup,
 * as the indexes are made again. Its tables come in parts that restores load side by side.
 */
export class MariaDB extends DatabaseEngine {
    readonly id = 'mariadb';
    readonly name = 'MariaDB';
    readonly volume = volumeName('appwrite-mariadb');
    readonly dataDir = '/var/lib/mysql';
    override readonly dump = 'mariadb.dump';
    // the log of the temporary server.
    override readonly loadSpace = 512 * 1024 * 1024;

    protected async take(
        live: LiveDatabase,
        options: CopyOptions,
    ): Promise<Snapshot> {
        // like the image's entrypoint: `MARIADB_*` goes over `MYSQL_*`.
        const password =
            live.env.MARIADB_ROOT_PASSWORD || live.env.MYSQL_ROOT_PASSWORD;
        if (!password) {
            throw new AbrError('its container has no root password.');
        }
        const env = { MYSQL_PWD: password };
        const progress = new DumpProgress(
            await tableSizes(live, env).catch(() => new Map()),
            options.onProgress,
        );

        return this.copyWithTools(live, options, {
            env,
            args: [splitDump],
            script: `dump() {
  rm -rf /snapshot/${this.dump}
  mkdir /snapshot/${this.dump}
  # exits with an error if anything can't be read.
  mariadb-dump --host=127.0.0.1 --port=3306 --user=root --default-character-set=utf8mb4 --all-databases --single-transaction --skip-lock-tables --quick --max-allowed-packet=1G --no-autocommit --hex-blob --routines --triggers --events --flush-privileges 2>/tmp/error | perl -e "$1" /snapshot/${this.dump}
}
# fails if a table is changed or deleted before it's dumped, so all of it again: only one transaction is one moment.
dump "$1" || dump "$1" || dump "$1" || { cat /tmp/error >&2; exit 1; }
cd ${this.dataDir}
for file in ${extraFiles}; do
  [ ! -f "$file" ] || cp -p "$file" /snapshot/${this.dump}/
done`,
            tables: `mariadb --host=127.0.0.1 --port=3306 --user=root --default-character-set=utf8mb4 -N -r -e "SELECT CONCAT('\\\`', REPLACE(table_schema, '\\\`', '\\\`\\\`'), '\\\`.\\\`', REPLACE(table_name, '\\\`', '\\\`\\\`'), '\\\`') FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('mysql', 'sys', 'information_schema', 'performance_schema')"`,
            copied: `cd /snapshot/${this.dump}
zstd -tq *.zst
zstd -dcq last.sql.zst | tail -n 1 | grep -q '^-- Dump completed' || { echo 'the dump has no end.' >&2; exit 1; }
cat tables`,
            onNote(line) {
                const [, bytes, table] = /^@(\d+) (.+)$/.exec(line) ?? [];
                if (table) progress.at(table, Number(bytes));
                return Boolean(table);
            },
        });
    }

    /**
     * Loads it with a temporary server that never waits for the disk. If that fails, the restore is run again.
     * None of its settings stay, Appwrite's own server starts after it was shut down cleanly.
     */
    override async loadDump(
        { service }: InstalledDatabase,
        options: CopyOptions,
    ): Promise<void> {
        let loaded = 0;
        await this.runInstead(
            service,
            `export socket=/tmp/abr.sock
fail() { tail -n 20 "$1" >&2; exit 1; }
cd ${this.dataDir}
chown mysql:mysql .
mariadb-install-db --user=mysql --datadir="$PWD" --skip-test-db > /tmp/install.log 2>&1 || fail /tmp/install.log
# The dump's users only count from the last part on, until then the new root needs no password.
# --skip-grant-tables would do too, but refuses events.
# Appwrite is off, so half of the free memory can speed this up.
memory=$(awk '/^MemAvailable/ { print int($2 / 2) }' /proc/meminfo)
# but not more than half of the service's own limit, if it has one.
limit=$(cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null | head -n 1 || true)
case "$limit" in ''|max) ;; *) [ $((limit / 2048)) -ge "$memory" ] || memory=$((limit / 2048)) ;; esac
mariadbd --user=mysql --datadir="$PWD" --socket=$socket --skip-networking --innodb-buffer-pool-size="\${memory}K" --max-allowed-packet=1G --innodb-log-file-size=512M --innodb-flush-log-at-trx-commit=0 --innodb-doublewrite=0 --innodb-flush-method=nosync > /tmp/server.log 2>&1 &
server=$!
until mariadb --socket=$socket -e 'SELECT 1' > /dev/null 2>&1; do
  kill -0 $server 2>/dev/null || fail /tmp/server.log
  sleep 0.2
done
cd ${this.dump}
export total=$(cat *.zst | wc -c)
load() { zstd -dcq "$1" | mariadb --socket=$socket --max-allowed-packet=1G && echo "@$(stat -c %s "$1") $total" >&2; }
export -f load
load first.sql.zst
# the largest first, so that none is left alone at the end. 255 stops the others.
find . -name 'tables-*.zst' -printf '%s %f\\n' | sort -rn | cut -d' ' -f2 | xargs -r -P "$(nproc)" -I{} bash -o pipefail -c 'load {} || exit 255'
load last.sql.zst
kill $server
wait $server || fail /tmp/server.log
for file in ${extraFiles}; do
  [ ! -f "$file" ] || mv "$file" ..
done
cd ..
rm -r ${this.dump}
sync -f .`,
            options,
            (line) => {
                const [, bytes, total] = /^@(\d+) (\d+)$/.exec(line) ?? [];
                loaded += Number(bytes ?? 0);
                if (total) options.onProgress(loaded / Number(total));
                return Boolean(total);
            },
        );
    }
}

/** The bytes of each table's rows, without its indexes. */
async function tableSizes(
    { container }: LiveDatabase,
    env: Record<string, string>,
): Promise<Map<string, number>> {
    return parseSizes(
        await dockerList(
            [
                'exec',
                '--env',
                'MYSQL_PWD',
                container,
                'mariadb',
                '--user=root',
                '--batch',
                '--skip-column-names',
                '--execute',
                "SELECT CONCAT(IFNULL(data_length, 0), ' ', table_name) FROM information_schema.tables WHERE table_schema NOT IN ('mysql', 'sys', 'information_schema', 'performance_schema')",
            ],
            { env },
        ),
    );
}
