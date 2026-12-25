import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { startsEncrypted, type BackupFile } from '../archive/library';
import { AbrError, Interrupted } from '../errors';
import type { Progress } from '../progress';
import type { SharedFile } from './link';
import { startServer, type Download } from './server';
import { requireCloudflared, startTunnel, type Tunnel } from './tunnel';

/** The longest a link may live, quick tunnels are meant to be temporary. */
const maxLifetime = 24 * 60 * 60 * 1000;

/** How long downloads that run at the deadline may still take. */
const drainLimit = 60 * 60 * 1000;

/** How long Cloudflare may still send a finished download from its buffers. */
const flushTime = 60 * 1000;

/** Cloudflare's API times out at times, a new tunnel usually works. */
const attempts = 5;

/** A running share. Screens read its state, which changes by itself. */
export interface Share {
    file: SharedFile;
    downloads: Download[];
    /** Resolves when the link ended, after everything was stopped. */
    ended: Promise<'expired' | 'stopped'>;
}

/** Milliseconds of e.g. `90s`, `30m` or `1h30m`, `null` if that's not a time up to a day. */
export function parseLifetime(text: string): number | null {
    const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text);
    if (!match) return null;
    const [hours = 0, minutes = 0, seconds = 0] = match
        .slice(1)
        .map((value) => Number(value ?? 0));
    const ms = ((hours * 60 + minutes) * 60 + seconds) * 1000;
    return ms > 0 && ms <= maxLifetime ? ms : null;
}

/**
 * Shares an encrypted backup through a temporary link. Cloudflare can read what goes through its tunnel,
 * so nothing unencrypted leaves the server.
 *
 * @param lifetime of the link in milliseconds, from when it works.
 * @param onDownload called when a download starts or ends.
 */
export async function startShare(
    backup: BackupFile,
    lifetime: number,
    signal: AbortSignal,
    progress: Progress,
    onDownload: (download: Download) => void,
): Promise<Share> {
    if (!backup.encrypted || !startsEncrypted(backup.path)) {
        throw new AbrError(
            `${backup.name} isn’t encrypted, and Cloudflare could read it.`,
            'Make one with "abr backup --encrypt" and share that.',
        );
    }

    progress.plan(['Prepare the file', 'Connect to Cloudflare']);
    progress.next();
    const cloudflared = await requireCloudflared(signal);
    const file: SharedFile = {
        path: backup.path,
        name: backup.name,
        size: backup.size,
        sha256: await hashFile(backup, signal, progress),
        token: crypto.randomBytes(24).toString('base64url'),
        password: crypto.randomBytes(18).toString('base64url'),
        url: '',
        deadline: 0,
        expired: false,
    };

    progress.next();
    const downloads: Download[] = [];
    const server = await startServer(
        file,
        (download) => {
            if (!downloads.includes(download)) downloads.push(download);
            onDownload(download);
        },
        (message) => progress.warn(message),
    );
    let tunnel: Tunnel;
    try {
        tunnel = await connect(cloudflared, server.port, signal);
        file.url = await tunnel.url;
    } catch (error) {
        server.stop();
        throw error;
    }
    file.deadline = Date.now() + lifetime;

    const ended = untilEnd(file, downloads, tunnel, signal).finally(() => {
        // the server first, cloudflared waits for open requests otherwise.
        server.stop();
        return tunnel.stop();
    });
    return { file, downloads, ended };
}

async function hashFile(
    { path, size }: BackupFile,
    signal: AbortSignal,
    progress: Progress,
): Promise<string> {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(path, { highWaterMark: 1024 * 1024 });
    stream.on('data', () => progress.amount(stream.bytesRead, size));
    try {
        await pipeline(stream, hash, { signal });
    } catch (error) {
        if (signal.aborted) throw new Interrupted();
        throw error;
    }
    return hash.digest('hex');
}

/** Starts a tunnel that works, or fails with the last attempt's reason. */
async function connect(
    program: string,
    port: number,
    signal: AbortSignal,
): Promise<Tunnel> {
    const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Interrupted()));
    });
    // it may reject when nobody waits anymore.
    stopped.catch(() => {});

    for (let attempt = 1; ; attempt++) {
        const tunnel = startTunnel(program, port);
        try {
            await Promise.race([tunnel.url, stopped]);
            return tunnel;
        } catch (error) {
            await tunnel.stop();
            if (error instanceof Interrupted) throw error;
            if (attempt === attempts) {
                throw new AbrError(
                    `Could not connect to Cloudflare. ${error instanceof Error ? error.message : error}`,
                    'Try again in a few minutes.',
                );
            }
            await Promise.race([wait(2000 * attempt), stopped]);
        }
    }
}

/** Waits for the deadline & running downloads, Ctrl+C, or the tunnel's end. */
async function untilEnd(
    file: SharedFile,
    downloads: Download[],
    tunnel: Tunnel,
    signal: AbortSignal,
): Promise<'expired' | 'stopped'> {
    let tunnelEnded = false;
    tunnel.ended.then(() => (tunnelEnded = true));

    for (;;) {
        if (signal.aborted) return 'stopped';
        const now = Date.now();
        file.expired = now >= file.deadline;
        const busy = downloads.some(
            ({ state, endedAt }) =>
                state === 'running' || now < endedAt + flushTime,
        );
        if (file.expired && (!busy || now >= file.deadline + drainLimit)) {
            return 'expired';
        }
        if (tunnelEnded) {
            // Cloudflare may end it while the last downloads finish.
            if (file.expired) return 'expired';
            throw new AbrError(
                'The connection to Cloudflare ended, so the link no longer works.',
                'Share the backup again for a new link.',
            );
        }
        await wait(250);
    }
}
