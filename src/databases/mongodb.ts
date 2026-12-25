import { compose } from '../appwrite/compose';
import { volumeName } from '../appwrite/volumes';
import type { Temporary } from '../docker/temporary';
import { AbrError } from '../errors';
import {
    DatabaseEngine,
    raiseOpenFiles,
    type LiveDatabase,
    type Snapshot,
} from './engine';

/** Dumped by `mongodump` as of the dump's end. Its data files can't be copied while it runs. */
export class MongoDB extends DatabaseEngine {
    readonly id = 'mongodb';
    readonly name = 'MongoDB';
    readonly volume = volumeName('appwrite-mongodb');
    readonly dataDir = '/data/db';
    override readonly dumpFile = 'mongodb.archive.gz';

    protected take(
        live: LiveDatabase,
        temporary: Temporary,
        signal: AbortSignal,
    ): Promise<Snapshot> {
        const user = live.env.MONGO_INITDB_ROOT_USERNAME;
        const password = live.env.MONGO_INITDB_ROOT_PASSWORD;
        if (!user || !password) {
            throw new AbrError('its container has no root user or password.');
        }

        return this.copyWithTools(live, temporary, signal, {
            env: { ABR_USER: user },
            // asked for on stdin, mongodump has no variable for it.
            input: `${password}\n`,
            script: `mongodump --quiet --host=127.0.0.1 --username="$ABR_USER" --authenticationDatabase=admin --archive=/snapshot/${this.dumpFile} --gzip --oplog`,
        });
    }

    /**
     * Loads the dump with a temporary server without passwords, as the dump brings the users back
     * & restoring them would end mongorestore's own login.
     */
    override async loadDump(service: string): Promise<void> {
        // `--stopOnError`, mongorestore otherwise skips documents it can't insert & still exits 0.
        const script = `set -e
${raiseOpenFiles}
fail() { tail -n 20 "$1" >&2; exit 1; }
mongod --dbpath ${this.dataDir} --bind_ip 127.0.0.1 --fork --logpath /tmp/mongod.log --quiet >/dev/null || fail /tmp/mongod.log
mongorestore --stopOnError --archive=${this.dataDir}/${this.dumpFile} --gzip --oplogReplay 2>/tmp/mongorestore.log || fail /tmp/mongorestore.log
mongod --dbpath ${this.dataDir} --shutdown
rm ${this.dataDir}/${this.dumpFile}
# the image's own user, in case the service starts mongod as it.
chown -R mongodb:mongodb ${this.dataDir}`;
        await compose([
            'run',
            '--rm',
            '--no-deps',
            '-T',
            '--entrypoint',
            'sh',
            service,
            '-c',
            script,
        ]);
    }
}
