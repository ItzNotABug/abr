import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseEnv } from 'node:util';
import { docker, type DockerOptions } from '../docker/docker';

/** The parts of `docker compose config --format json` that ABR reads. */
export interface ComposeConfig {
    name: string;
    services: Record<string, ComposeService>;
    volumes?: Record<string, { name?: string } | null>;
    configs?: Record<string, { file?: string }>;
    secrets?: Record<string, { file?: string }>;
}

export interface ComposeService {
    image?: string;
    build?: { context?: string };
    container_name?: string;
    environment?: Record<string, string | null>;
    volumes?: ComposeMount[];
}

export interface ComposeMount {
    type: string;
    source?: string;
    target: string;
}

/** The install's folder, `appwrite` in the current folder. */
export function appwriteDir(): string {
    return path.join(process.cwd(), 'appwrite');
}

/** The Compose config of an install, resolved by Compose itself: `.env`, overrides, profiles and quoting. */
export async function readCompose(
    cwd?: string,
    env?: Record<string, string>,
): Promise<ComposeConfig> {
    return JSON.parse(
        await compose(['config', '--format', 'json'], { cwd, env }),
    );
}

/** Runs `docker compose` on the install, or in another folder. */
export function compose(
    args: string[],
    options?: DockerOptions,
): Promise<string> {
    // not cancelled by Ctrl+C: a half stopped Appwrite is harder to bring back than a stopped one.
    return docker(['compose', ...args], {
        ...options,
        cwd: options?.cwd ?? appwriteDir(),
        untimed: true,
    });
}

/**
 * The Compose files that `COMPOSE_FILE` names, relative to the folder. Without it, Compose finds its files by name in
 * the folder itself.
 *
 * @param dir the install's folder.
 */
export function composeFiles(dir: string): string[] {
    // like Compose, the shell's value goes first.
    const env = { ...readEnv(dir), ...process.env };
    return (env.COMPOSE_FILE ?? '')
        .split(env.COMPOSE_PATH_SEPARATOR || ':')
        .filter(Boolean);
}

function readEnv(dir: string): NodeJS.Dict<string> {
    try {
        const text = fs.readFileSync(path.join(dir, '.env'), 'utf8');
        return parseEnv(text) as NodeJS.Dict<string>;
    } catch {
        // there may be no `.env`. Backups and restores check for it themselves.
        return {};
    }
}
