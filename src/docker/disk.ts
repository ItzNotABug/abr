import { AbrError } from '../errors';
import { helperImage } from './helper';
import { Temporary } from './temporary';

/** A disk and its free bytes. Its size identifies it: Docker's layers and volumes report other ids for the same disk. */
export interface Disk {
    size: number;
    free: number;
}

export interface DiskUsage {
    /** The bytes in each volume. */
    sizes: Map<string, number>;
    /** Patterns of what wasn't counted, as `<volume>/<path>`. */
    leftOut: string[];
    /** Where Docker keeps volumes. */
    docker: Disk;
    /** Where the measured folder is. */
    folder: Disk;
}

/**
 * Measures volumes and the free space next to them.
 *
 * @param volumes existing ones, `docker run` would create the others.
 * @param folder a folder on the server, measured as {@link DiskUsage.folder}.
 * @param leftOut see {@link DiskUsage.leftOut}.
 */
export async function measure(
    volumes: string[],
    folder: string,
    leftOut: string[] = [],
    signal?: AbortSignal,
): Promise<DiskUsage> {
    const output = await new Temporary().run(
        {
            image: helperImage,
            role: 'measure',
            mounts: [
                ...volumes.map((name) => `${name}:/volumes/${name}:ro`),
                `${folder}:/folder:ro`,
                // a new volume, removed with the container.
                '/docker',
            ],
            flags: ['-w', '/volumes'],
            command: [
                'sh',
                '-c',
                // du fails on files that vanish meanwhile, its sizes are still right.
                `stat -f -c '%b %a %S' /docker /folder
[ $# = 0 ] || du -sb "$@" 2>/dev/null || true`,
                'sh',
                ...leftOut.map((pattern) => `--exclude=${pattern}`),
                ...volumes,
            ],
        },
        { signal },
    );

    const [dockerDisk, folderDisk, ...lines] = output.split('\n');
    const sizes = new Map(
        lines.map((line) => {
            const [bytes, name = ''] = line.split('\t');
            return [name, Number(bytes)];
        }),
    );
    if (
        !dockerDisk ||
        !folderDisk ||
        volumes.some((name) => !sizes.has(name))
    ) {
        throw new AbrError('Could not measure Appwrite’s volumes.');
    }
    return {
        sizes,
        leftOut,
        docker: parseDisk(dockerDisk),
        folder: parseDisk(folderDisk),
    };
}

function parseDisk(line: string): Disk {
    const [total = 0, free = 0, block = 0] = line.split(' ').map(Number);
    return { size: total * block, free: free * block };
}

/** What doesn't fit where. */
export interface Shortage {
    need: number;
    free: number;
}

/**
 * Whether the needs fit with a tenth to spare, `null` if they do.
 *
 * @param needs bytes per disk. Those on the same disk add up.
 */
export function findShortage(needs: [Disk, number][]): Shortage | null {
    const disks = new Map<number, Shortage>();
    for (const [{ size, free }, bytes] of needs) {
        const disk = disks.get(size) ?? { need: 0, free };
        disks.set(size, {
            need: disk.need + bytes * 1.1,
            free: Math.min(disk.free, free),
        });
    }
    return [...disks.values()].find(({ need, free }) => need > free) ?? null;
}
