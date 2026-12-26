import { volumeName } from '../appwrite/volumes';
import { AbrError } from '../errors';
import {
    checkedCopy,
    DatabaseEngine,
    type InstalledDatabase,
    type LiveDatabase,
    type Snapshot,
    type CopyOptions,
} from './engine';

/** Prints the ID of each collection. */
const listCollections = `
const admin = new Mongo("mongodb://127.0.0.1/?directConnection=true").getDB("admin");
admin.auth(process.env.ABR_USER, process.env.ABR_PASSWORD);
for (const { name } of admin.adminCommand({ listDatabases: 1, nameOnly: true }).databases) {
  if (["admin", "config", "local"].includes(name)) continue;
  for (const { name: collection, type, info } of admin.getSiblingDB(name).getCollectionInfos()) {
    if (type === "collection" && !collection.startsWith("system.")) print(info.uuid.toString("hex"));
  }
}`;

/**
 * Dumped by `mongodump` as of the dump's end. Its data files can't be copied while it runs.
 *
 * A file per collection, not one archive: only these load side by side, in less than half of the time. Compressed, as
 * they would take more room than the database otherwise.
 */
export class MongoDB extends DatabaseEngine {
    readonly id = 'mongodb';
    readonly name = 'MongoDB';
    readonly volume = volumeName('appwrite-mongodb');
    readonly dataDir = '/data/db';
    override readonly dump = 'mongodb.dump';
    readonly method = 'dump';
    override readonly oldDump = 'mongodb.archive.gz';
    // its data files are compressed too.
    override readonly copyShare = 0.5;

    protected take(
        live: LiveDatabase,
        options: CopyOptions,
    ): Promise<Snapshot> {
        const user = live.env.MONGO_INITDB_ROOT_USERNAME;
        const password = live.env.MONGO_INITDB_ROOT_PASSWORD;
        if (!user || !password) {
            throw new AbrError('its container has no root user or password.');
        }

        return this.copyWithTools(live, options, {
            env: { ABR_USER: user, ABR_PASSWORD: password },
            isHarmless: (line) =>
                line.endsWith('reading password from standard input') ||
                line.trim() === 'Enter password for mongo user:',
            // asked for on stdin, mongodump has no variable for it.
            script: checkedCopy({
                script: `printf '%s\\n' "$ABR_PASSWORD" | mongodump --quiet --host=127.0.0.1 --username="$ABR_USER" --authenticationDatabase=admin --oplog --gzip --out=/snapshot/${this.dump}`,
                tables: `mongosh --quiet --nodb --eval '${listCollections}'`,
                // the changes during the dump are written last.
                copied: `[ -f /snapshot/${this.dump}/oplog.bson ] || { echo 'the dump has no end.' >&2; exit 1; }
cd /snapshot/${this.dump}
find . -name '*.metadata.json.gz' | while IFS= read -r file; do
  [ ! -f "\${file%.metadata.json.gz}.bson.gz" ] || printf '%s\\0' "$file"
done | xargs -0r zcat | grep -oE '"uuid":"[0-9a-f]+"' | cut -d'"' -f4`,
            }),
        });
    }

    /**
     * Loads the dump with a temporary server without passwords, as the dump brings the users back
     * & restoring them would end mongorestore's own login.
     */
    override async loadDump(
        { service }: InstalledDatabase,
        options: CopyOptions,
    ): Promise<void> {
        let files = 0;
        let loaded = 0;
        await this.runInstead(
            service,
            `# it needs about an open file per collection, Docker often starts containers with 1024. Capped, as tools can allocate memory for each.
hard=$(ulimit -Hn)
if [ "$hard" = unlimited ] || [ "$hard" -gt 1048576 ]; then hard=1048576; fi
ulimit -n "$hard" || true
fail() { tail -n 20 "$1" >&2; exit 1; }
cd ${this.dataDir}
mongod --dbpath ${this.dataDir} --bind_ip 127.0.0.1 --fork --logpath /tmp/mongod.log --quiet >/dev/null || fail /tmp/mongod.log
# \`--stopOnError\`, it otherwise skips documents it can't insert & still exits 0.
if [ -d ${this.dump} ]; then
  echo "@$(find ${this.dump} -name '*.bson.gz' | wc -l)" >&2
  # it waits more than it computes, so more at once than there are CPUs.
  mongorestore --stopOnError --gzip --numParallelCollections=8 --numInsertionWorkersPerCollection=4 --oplogReplay ${this.dump}
else
  mongorestore --stopOnError --archive=${this.oldDump} --gzip --oplogReplay
fi
mongod --dbpath ${this.dataDir} --shutdown >/dev/null
rm -rf ${this.dump} ${this.oldDump}
# the image's own user, in case the service starts mongod as it.
chown -R mongodb:mongodb ${this.dataDir}`,
            options,
            (line) => {
                const isCount = line.startsWith('@');
                if (isCount) files = Number(line.slice(1));
                const isDone = line.includes('\tfinished restoring ');
                // the dump of an old backup is one file, so nothing is counted.
                if (isDone && files) options.onProgress(++loaded / files);
                return isCount || isDone;
            },
        );
    }
}
