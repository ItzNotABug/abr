/** The default Compose project, the only one ABR works with: it's in the names of the volumes. */
export const project = 'appwrite';

/** Appwrite's own volumes under it. */
const projectVolume = /^appwrite_appwrite-[a-z0-9-]+$/;

/** Compiled functions & sites. Since Appwrite 2.0 this volume has a fixed name, without the project in front. */
export const buildsVolume = 'appwrite-builds';

/**
 * Whether a volume is Appwrite's own. The only ones ABR backs up, restores or removes:
 * names in a backup become `docker run -v` sources, so nothing else may pass.
 */
export function isAppwriteVolume(name: string): boolean {
    return name === buildsVolume || projectVolume.test(name);
}

/** A volume's name for its Compose key, e.g. `appwrite_appwrite-uploads` for `appwrite-uploads`. */
export function volumeName(key: string): string {
    return `appwrite_${key}`;
}

/** {@link volumeName} the other way around. */
export function composeKey(name: string): string {
    return name === buildsVolume ? name : name.replace(/^appwrite_/, '');
}

/** Whether there are compiled functions & sites among these volumes, under the name of any version. */
export function hasBuilds(volumes: ReadonlyMap<string, unknown>): boolean {
    return volumes.has(buildsVolume) || volumes.has(volumeName(buildsVolume));
}

/** The volume with previews of files. Each is made again when an app asks for it. */
export const cacheVolume = volumeName('appwrite-cache');

/** The volume with queued jobs, among others. */
export const redisVolume = volumeName('appwrite-redis');

/** Compose keys of volumes that aren't backed up, with what's in them. */
export const skippedVolumes: Record<string, string> = {
    'appwrite-cache': 'previews of files, made again when needed',
    'appwrite-models': 'AI models, downloaded again when needed',
    'appwrite-videos-tmp': 'scratch space for running video jobs',
    'openruntimes-node-modules-cache': 'a package cache',
};

/** Every volume Appwrite had since 1.8, to also find the ones a restore has to replace without their Compose labels. */
export const knownVolumes = [
    ...[
        'builds',
        'cache',
        'certificates',
        'clickhouse',
        'config',
        'executor',
        'functions',
        'imports',
        'mariadb',
        'mongodb',
        'mongodb-keyfile',
        'postgresql',
        'redis',
        'sites',
        'uploads',
        'videos',
    ].map((name) => volumeName(`appwrite-${name}`)),
    buildsVolume,
];
