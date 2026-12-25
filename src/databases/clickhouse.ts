import { volumeName } from '../appwrite/volumes';
import { docker } from '../docker/docker';
import type { Temporary } from '../docker/temporary';
import { DatabaseEngine, type LiveDatabase, type Snapshot } from './engine';

/**
 * Frozen in place: ClickHouse hard-links the current data of each table into its `shadow` folder.
 * That's instant & takes no disk, & later merges can't touch it. Copying the live volume fails, as merges delete files meanwhile.
 *
 * Freezing leaves out the table definitions, a few small files that are copied next to the links.
 */
export class ClickHouse extends DatabaseEngine {
    readonly id = 'clickhouse';
    readonly name = 'ClickHouse';
    readonly volume = volumeName('appwrite-clickhouse');
    readonly dataDir = '/var/lib/clickhouse';
    // usage, logs & analytics.
    override readonly holdsProjects = false;
    override readonly copiesData = false;

    protected async take(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
    ): Promise<Snapshot> {
        const name = `abr-${temporary.id}`;
        const folder = `shadow/${name}`;
        const inContainer = (script: string) => [
            'exec',
            live.container,
            'sh',
            '-c',
            `set -e\ncd ${this.dataDir}\n${script}`,
        ];

        temporary.undoWith(inContainer(`rm -rf ${folder}`));
        await docker(
            inContainer(`# left by killed runs, they keep deleted data on the disk.
rm -rf shadow/abr-*
# the user & password come from the container's own variables.
query() { clickhouse-client --user "\${CLICKHOUSE_USER:-default}" --password "$CLICKHOUSE_PASSWORD" "$@"; }
query --format TSVRaw --query "
  SELECT 'ALTER TABLE \\\`' || database || '\\\`.\\\`' || name || '\\\` FREEZE WITH NAME ''${name}'';'
  FROM system.tables WHERE engine LIKE '%MergeTree'" > /tmp/${name}.sql
query --multiquery --queries-file /tmp/${name}.sql > /dev/null
rm /tmp/${name}.sql
mkdir -p ${folder}
# definitions, users & settings.
for entry in *; do
  case "$entry" in
    store|shadow|tmp|cores|status|preprocessed_configs|metadata_dropped) ;;
    *) cp -a "$entry" ${folder}/ ;;
  esac
done
# everything of a table but its data, which are the folders on this level. Some files vanish while it runs.
find store -mindepth 3 -maxdepth 3 ! -type d | while read -r file; do
  cp -a --parents "$file" ${folder}/ 2>/dev/null || [ ! -e "$file" ]
done`),
            { signal, untimed: true },
        );
        return { volume: this.volume, folder };
    }
}
