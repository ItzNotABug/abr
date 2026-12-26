import { volumeName } from '../appwrite/volumes';
import { AbrError } from '../errors';
import {
    DatabaseEngine,
    type InstalledDatabase,
    type LiveDatabase,
    type Snapshot,
    type CopyOptions,
} from './engine';

/** Files next to the data that its image needs, for its healthcheck & upgrades. */
const extraFiles =
    '.my-healthcheck.cnf mysql_upgrade_info mariadb_upgrade_info multi-master.info';

/**
 * Copied as files by `mariadb-backup`, with the indexes, so a restore only unpacks it like any other volume.
 * About twice as large as a dump in the backup.
 */
export class MariaDB extends DatabaseEngine {
    readonly id = 'mariadb';
    readonly name = 'MariaDB';
    readonly volume = volumeName('appwrite-mariadb');
    readonly dataDir = '/var/lib/mysql';
    readonly method = 'copy';
    /** From ABR 0.2.0-beta.1, which had to insert every row again. */
    override readonly dump = 'mariadb.dump';
    // a whole copy, compressed only in the backup.
    override readonly dumpShare = 1;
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
        // each table's definition & data. Those of a change that's under way don't count.
        const tables =
            "find . \\( -name '*.frm' -o -name '*.ibd' \\) ! -name '#sql*'";
        let copied = 0;
        return this.copyWithTools(live, options, {
            env: { MYSQL_PWD: password },
            script: `ulimit -n "$(ulimit -Hn)"
# tables come & go meanwhile, then du fails, but what it counted is right.
total=$(du -sb ${this.dataDir} 2>/dev/null | cut -f1 || true)
while sleep 1; do echo "@$(du -sb /snapshot 2>/dev/null | cut -f1) \${total:-0}" >&2; done &
# half of the cores, the others are for Appwrite.
threads=$((($(nproc) + 1) / 2))
# checks every page on the way. Reads the server's log often, as the server's last writes wait for that.
copy() {
  find /snapshot -mindepth 1 -delete
  mariadb-backup --backup --parallel=$threads --log-copy-interval=100 --target-dir=/snapshot --host=127.0.0.1 --port=3306 --user=root > /tmp/log 2>&1
}
fail() { tail -n 20 /tmp/log >&2; exit 1; }
# fails if the server writes more in a moment than its log holds, so all of it again.
copy || copy || copy || fail
kill $!
# applies what was written meanwhile. A copy that can't be repaired like this fails now, not in a restore.
mariadb-backup --prepare --target-dir=/snapshot > /tmp/log 2>&1 || fail
cd ${this.dataDir}
for file in ${extraFiles}; do
  [ ! -f "$file" ] || cp -p "$file" /snapshot/
done
chown -R mysql:mysql /snapshot`,
            tables: `cd ${this.dataDir} && ${tables}`,
            copied: `cd /snapshot && ${tables}`,
            onNote(line) {
                const [, bytes, total] = /^@(\d+) (\d+)$/.exec(line) ?? [];
                // another try starts at 0 again.
                if (Number(total))
                    copied = Math.max(copied, Number(bytes) / Number(total));
                if (total) options.onProgress(Math.min(1, copied));
                return Boolean(total);
            },
        });
    }

    /**
     * Loads an old dump with a temporary server that never waits for the disk. If that fails, the restore is run again.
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
