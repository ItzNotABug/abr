import { volumeName } from '../appwrite/volumes';
import type { Temporary } from '../docker/temporary';
import { AbrError } from '../errors';
import {
    DatabaseEngine,
    raiseOpenFiles,
    type LiveDatabase,
    type Snapshot,
} from './engine';

/** Copied by `mariadb-backup` & prepared, so it starts like a cleanly stopped server. */
export class MariaDB extends DatabaseEngine {
    readonly id = 'mariadb';
    readonly name = 'MariaDB';
    readonly volume = volumeName('appwrite-mariadb');
    readonly dataDir = '/var/lib/mysql';

    protected take(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
    ): Promise<Snapshot> {
        // like the image's entrypoint: `MARIADB_*` goes over `MYSQL_*`.
        const password =
            live.env.MARIADB_ROOT_PASSWORD || live.env.MYSQL_ROOT_PASSWORD;
        if (!password) {
            throw new AbrError('its container has no root password.');
        }

        return this.copyWithTools(live, temporary, signal, {
            env: { MYSQL_PWD: password },
            script: `${raiseOpenFiles}
# the logs have a line per table, only their end explains a failure.
run() { "$@" > /tmp/abr.log 2>&1 || { tail -n 20 /tmp/abr.log >&2; exit 1; }; }
# only waits on explicit LOCK TABLES. Fails after a minute, instead of hanging on them.
run mariadb-backup --backup --ftwrl-wait-timeout=60 --target-dir=/snapshot --host=127.0.0.1 --port=3306 --user=root
run mariadb-backup --prepare --target-dir=/snapshot
# left out by mariadb-backup, but needed by the image's healthcheck & upgrades.
for file in .my-healthcheck.cnf mysql_upgrade_info mariadb_upgrade_info multi-master.info; do
  [ ! -f "${this.dataDir}/$file" ] || cp -p "${this.dataDir}/$file" /snapshot/
done
chown -R mysql:mysql /snapshot`,
        });
    }
}
