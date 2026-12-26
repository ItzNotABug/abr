import * as crypto from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { startsEncrypted, type BackupFile } from '../archive/backups';
import { AbrError, describe, Interrupted } from '../errors';
import type { SharedFile } from './link';
import { startServer, type Download } from './server';
import { openTunnel, requireCloudflared, type Tunnel } from './tunnel';

/** The longest a link may live, quick tunnels are meant to be temporary. */
const maxLifetime = 24 * 60 * 60 * 1000;

/** Cloudflare's API times out at times, a new tunnel usually works. */
const attempts = 5;

/** A running share. Screens read its state, which changes by itself. */
export interface Share {
    file: SharedFile;
    downloads: Download[];
    /** Resolves when the link ended and the last download with it. */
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
    onDownload: (download: Download) => void,
): Promise<Share> {
    if (!backup.encrypted || !startsEncrypted(backup.path)) {
        throw new AbrError(
            `${backup.name} isn’t encrypted, and Cloudflare could read it.`,
            'Make one with "abr backup --encrypt" and share that.',
        );
    }

    const cloudflared = await requireCloudflared(signal);
    const file: SharedFile = {
        path: backup.path,
        name: backup.name,
        size: backup.size,
        password: crypto.randomBytes(18).toString('base64url'),
        url: '',
        deadline: 0,
        expired: false,
    };
    const downloads: Download[] = [];
    let tunnel: Tunnel;
    const finishOnceIdle = () => {
        const isBusy = downloads.some(({ state }) => state === 'running');
        if (file.expired && !isBusy) tunnel.finish();
    };
    const server = await startServer(file, (download) => {
        if (!downloads.includes(download)) downloads.push(download);
        onDownload(download);
        finishOnceIdle();
    });
    try {
        tunnel = await connect(cloudflared, server.port, signal);
    } catch (error) {
        server.stop();
        throw error;
    }
    file.url = tunnel.url;
    file.deadline = Date.now() + lifetime;

    const timer = setTimeout(() => {
        file.expired = true;
        finishOnceIdle();
    }, lifetime);
    const ended = tunnel.ended.then(() => {
        clearTimeout(timer);
        server.stop();
        if (signal.aborted) return 'stopped';
        if (file.expired) return 'expired';
        throw new AbrError(
            'The connection to Cloudflare ended, so the link no longer works.',
            'Share the backup again for a new link.',
        );
    });
    return { file, downloads, ended };
}

async function connect(
    program: string,
    port: number,
    signal: AbortSignal,
): Promise<Tunnel> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await openTunnel(program, port, signal);
        } catch (error) {
            if (signal.aborted) throw new Interrupted();
            if (attempt === attempts) {
                throw new AbrError(
                    `Could not connect to Cloudflare. ${describe(error).message}`,
                    'Try again in a few minutes.',
                );
            }
            await wait(2000 * attempt, null, { signal }).catch(() => {});
        }
    }
}
