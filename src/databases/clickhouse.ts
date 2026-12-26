import * as path from 'node:path';
import { volumeName } from '../appwrite/volumes';
import { docker, dockerList } from '../docker/docker';
import type { Temporary } from '../docker/temporary';
import {
    checkedCopy,
    DatabaseEngine,
    type CopyOptions,
    type LiveDatabase,
    type Target,
} from './engine';

/**
 * Frozen in place: ClickHouse hard-links the current data of each table into its `shadow` folder.
 * That's instant, takes no disk, and later merges can't touch it. Copying the live volume would fail, as merges delete
 * files meanwhile.
 *
 * Freezing leaves out the table definitions, a few small files that are copied next to the links.
 */
export class ClickHouse extends DatabaseEngine {
    readonly id = 'clickhouse';
    readonly name = 'ClickHouse';
    readonly volume = volumeName('appwrite-clickhouse');
    readonly dataDir = '/var/lib/clickhouse';
    readonly method = 'snapshot';
    // usage, logs and analytics.
    override readonly holdsProjects = false;

    /** The data of its logs about itself, often a fifth of the volume. Their empty tables stay. */
    override async disposable({ container }: LiveDatabase): Promise<string[]> {
        const folders = await dockerList([
            'exec',
            container,
            'clickhouse-client',
            '--query',
            `SELECT arrayJoin(data_paths) FROM system.tables WHERE ${isLog}`,
        ]);
        // each part of a table is a folder like `202612_1_5_1`.
        return folders.map(
            (folder) => `${path.posix.relative(this.dataDir, folder)}/*_*_*_*`,
        );
    }

    override async target({ id }: Temporary): Promise<Target> {
        // only letters, digits and underscores: ClickHouse escapes anything else in the folder's name.
        return { volume: this.volume, folder: `shadow/abr_${id}` };
    }

    protected async take(
        live: LiveDatabase,
        { temporary, signal, folder }: CopyOptions,
    ): Promise<undefined> {
        const name = path.posix.basename(folder);
        const inContainer = (script: string) => [
            'exec',
            live.container,
            'sh',
            '-c',
            `set -e\ncd ${this.dataDir}\n${script}`,
        ];

        temporary.undoWith(
            // Ctrl+C ends `docker exec`, but not the script, its client or the table that's being frozen, which would
            // all put files back.
            inContainer(`if [ -f /tmp/${name}.pid ]; then
  kill -TERM "-$(cat /tmp/${name}.pid)" 2>/dev/null || true
  clickhouse-client --query "KILL QUERY WHERE query LIKE '%FREEZE%${name}%' SYNC" > /dev/null || true
fi
rm -rf ${folder} /tmp/${name}.*`),
        );
        await docker(
            inContainer(
                `echo $$ > /tmp/${name}.pid\n${checkedCopy({
                    // by the names of their folders.
                    tables: `clickhouse-client --query "SELECT uuid FROM system.tables WHERE engine LIKE '%MergeTree' AND total_rows > 0 AND NOT (${isLog})"`,
                    copied: `for part in ${folder}/store/*/*/*_*_*/; do
  [ ! -d "$part" ] || basename "$(dirname "$part")"
done`,
                    script: `# left by killed runs, they keep deleted data on the disk.
rm -rf shadow/abr*
# the client takes the user and password from the container's variables.
clickhouse-client --format TSVRaw --query "
  SELECT 'ALTER TABLE \\\`' || database || '\\\`.\\\`' || name || '\\\` FREEZE WITH NAME ''${name}'';'
  FROM system.tables WHERE engine LIKE '%MergeTree' AND NOT (${isLog})" > /tmp/${name}.sql
# prints a line per frozen part.
clickhouse-client --multiquery --queries-file /tmp/${name}.sql > /tmp/${name}.log
mkdir -p ${folder}
# definitions, users and settings.
for entry in *; do
  case "$entry" in
    store|shadow|tmp|cores|status|preprocessed_configs|metadata_dropped) ;;
    *) cp -a "$entry" ${folder}/ ;;
  esac
done
# everything of a table but its data, which are the folders on this level. Some files vanish while it runs.
find store -mindepth 3 -maxdepth 3 ! -type d | while read -r file; do
  cp -a --parents "$file" ${folder}/ 2>/dev/null || [ ! -e "$file" ]
done`,
                })}\nrm /tmp/${name}.pid`,
            ),
            { signal, untimed: true },
        );
    }
}

/** SQL for the tables with ClickHouse's logs about itself. */
const isLog = "database = 'system' AND engine LIKE '%MergeTree'";
