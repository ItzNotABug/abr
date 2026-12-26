import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { version } from '../../package.json';
import { AbrError, describe, Interrupted } from '../errors';

const releases =
    'https://github.com/cloudflare/cloudflared/releases/latest/download';

/** How long Cloudflare may take to connect. */
const startLimit = 60_000;

/** A Cloudflare Quick Tunnel to a local port, which needs no account or domain. */
export interface Tunnel {
    url: string;
    /** Resolves once cloudflared is gone. */
    ended: Promise<void>;
    /** Ends the tunnel, once everything that ABR has sent arrived. */
    finish: () => void;
}

/**
 * Finds cloudflared: installed on the server, or fetched by an earlier share. Fetches the official release otherwise.
 *
 * @returns the program's path.
 */
export async function requireCloudflared(signal: AbortSignal): Promise<string> {
    const installed = Bun.which('cloudflared');
    if (installed) return installed;
    if (process.platform === 'darwin') {
        throw new AbrError(
            'Sharing needs cloudflared.',
            'Install it with "brew install cloudflared", then try again.',
        );
    }

    // named after ABR's version, so an update of ABR also fetches a new one: Cloudflare drops old releases.
    const folder = path.join(os.homedir(), '.cache/abr');
    const program = path.join(folder, `cloudflared-${version}`);
    if (fs.existsSync(program)) return program;

    // under another name first, a download that's cut off must not stay as the program.
    const partial = `${program}.partial`;
    const arch = process.arch === 'x64' ? 'amd64' : process.arch;
    try {
        const response = await fetch(`${releases}/cloudflared-linux-${arch}`, {
            signal,
        });
        if (!response.ok) throw new Error(`GitHub says ${response.status}`);
        await Bun.write(partial, response);
    } catch (error) {
        if (signal.aborted) throw new Interrupted();
        throw new AbrError(
            `Could not download cloudflared: ${describe(error).message}.`,
            'Check the server’s connection, or install cloudflared yourself.',
        );
    }
    fs.chmodSync(partial, 0o755);
    fs.renameSync(partial, program);
    return program;
}

/** Opens a tunnel to `http://127.0.0.1:<port>`, which ends at once with the signal. */
export async function openTunnel(
    program: string,
    port: number,
    signal: AbortSignal,
): Promise<Tunnel> {
    const child = spawn(
        program,
        [
            'tunnel',
            '--no-autoupdate',
            // the rules of the server's own tunnel would go before `--url`.
            '--config',
            '/dev/null',
            // over TCP, firewalls often block QUIC's UDP.
            '--protocol',
            'http2',
            // how long the last bytes of a download may take after ABR sent them. cloudflared allows no more than 3m.
            '--grace-period',
            '3m',
            '--url',
            `http://127.0.0.1:${port}`,
        ],
        {
            stdio: ['ignore', 'ignore', 'pipe'],
            // it talks to the internet and doesn't need the passphrase.
            env: { ...process.env, ABR_GPG_PASSPHRASE: undefined },
            signal,
            killSignal: 'SIGKILL',
        },
    );
    // the link would outlive ABR otherwise.
    process.once('exit', () => child.kill('SIGKILL'));
    const ended = new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.once('error', () => resolve());
    });
    const url = await connectedUrl(child, ended);
    return { url, ended, finish: () => child.kill('SIGTERM') };
}

/** The address from cloudflared's log, once it says it's connected. The two can come in any order. */
async function connectedUrl(
    child: ChildProcess,
    ended: Promise<void>,
): Promise<string> {
    let log = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), startLimit);
    const url = await new Promise<string | undefined>((resolve) => {
        child.stderr?.setEncoding('utf8').on('data', (text: string) => {
            // cloudflared goes on logging, which isn't needed anymore.
            if (log.includes('Registered tunnel connection')) return;
            log += text;
            const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
            if (url && log.includes('Registered tunnel connection')) {
                resolve(url[0]);
            }
        });
        // it can't even start, e.g. because it's for another processor.
        child.once('error', ({ message }) => (log += message));
        ended.then(() => resolve(undefined));
    });
    clearTimeout(timer);
    if (url) return url;
    throw new AbrError(log.trim().split('\n').slice(-5).join('\n'));
}
