import { volumeName } from '../appwrite/volumes';
import { AbrError } from '../errors';
import {
    checkedCopy,
    DatabaseEngine,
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
        return this.copyWithTools(live, options, {
            env: { MYSQL_PWD: password },
            script: checkedCopy({
                script: `ulimit -n "$(ulimit -Hn)"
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
# applies what was written meanwhile. A copy that can't be repaired like this fails now, not in a restore.
mariadb-backup --prepare --target-dir=/snapshot > /tmp/log 2>&1 || fail
cd ${this.dataDir}
for file in ${extraFiles}; do
  [ ! -f "$file" ] || cp -p "$file" /snapshot/
done
chown -R mysql:mysql /snapshot`,
                tables: `cd ${this.dataDir} && ${tables}`,
                copied: `cd /snapshot && ${tables}`,
            }),
        });
    }
}
