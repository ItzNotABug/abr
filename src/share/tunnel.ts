import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { version } from '../../package.json';
import { AbrError, Interrupted } from '../errors';

const releases =
    'https://github.com/cloudflare/cloudflared/releases/latest/download';

/** How long Cloudflare may take to connect. */
const startLimit = 60_000;

/** A Cloudflare Quick Tunnel to a local port, which needs no account or domain. */
export interface Tunnel {
    /** Resolves once Cloudflare passes requests on, fails if the tunnel ends or takes too long. */
    url: Promise<string>;
    /** Resolves once cloudflared is gone. */
    ended: Promise<void>;
    stop(): Promise<void>;
}

/**
 * Finds cloudflared: installed on the server, or fetched by an earlier share. Fetches the official release otherwise.
 *
 * @returns the program's path.
 */
export async function requireCloudflared(signal: AbortSignal): Promise<string> {
    const installed = Bun.which('cloudflared');
    if (installed) return installed;

    // named after ABR's version, so an update of ABR also fetches a new one: Cloudflare drops old releases.
    const folder = path.join(
        process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
        'abr',
    );
    const program = path.join(folder, `cloudflared-${version}`);
    if (await works(program)) return program;

    fs.mkdirSync(folder, { recursive: true });
    await fetchCloudflared(program, signal);
    if (await works(program)) return program;
    throw new AbrError(
        'The downloaded cloudflared doesn’t run on this server.',
        'Install cloudflared yourself, then try again.',
    );
}

async function fetchCloudflared(
    program: string,
    signal: AbortSignal,
): Promise<void> {
    const arch = process.arch === 'x64' ? 'amd64' : process.arch;
    const isMac = process.platform === 'darwin';
    const url = `${releases}/cloudflared-${process.platform}-${arch}${isMac ? '.tgz' : ''}`;
    const response = await fetch(url, { signal }).catch(
        (error: Error) => error,
    );
    if (signal.aborted) throw new Interrupted();
    if (response instanceof Error || !response.ok) {
        throw new AbrError(
            `Could not download cloudflared: ${response instanceof Error ? response.message : `GitHub answered ${response.status}`}.`,
            'Check the server’s connection, or install cloudflared yourself.',
        );
    }

    // to a name of its own first, a download that's cut off must not stay as the program.
    const partial = `${program}.partial`;
    const data = await response.arrayBuffer().catch((error: Error) => {
        throw signal.aborted ? new Interrupted() : error;
    });
    if (isMac) {
        const [file] = (await new Bun.Archive(data).files()).values();
        await Bun.write(partial, file ?? '');
    } else {
        await Bun.write(partial, data);
    }
    fs.chmodSync(partial, 0o755);
    fs.renameSync(partial, program);
}

function works(program: string): Promise<boolean> {
    return new Promise((resolve) => {
        const child = spawn(program, ['--version'], { stdio: 'ignore' });
        child.once('error', () => resolve(false));
        child.once('exit', (code) => resolve(code === 0));
    });
}

/** Starts a tunnel to `http://127.0.0.1:<port>`. */
export function startTunnel(program: string, port: number): Tunnel {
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
            '--url',
            `http://127.0.0.1:${port}`,
        ],
        {
            stdio: ['ignore', 'ignore', 'pipe'],
            // it talks to the internet & doesn't need the passphrase.
            env: { ...process.env, ABR_GPG_PASSPHRASE: undefined },
        },
    );
    // the link would outlive ABR otherwise.
    const kill = () => child.kill('SIGKILL');
    process.once('exit', kill);
    const ended = new Promise<void>((resolve) => {
        const end = () => {
            process.off('exit', kill);
            resolve();
        };
        child.once('exit', end);
        child.once('error', end);
    });

    const url = connectedUrl(child, ended);
    // it may fail after nobody waits for it anymore, e.g. on Ctrl+C.
    url.catch(() => {});
    return {
        url,
        ended,
        async stop() {
            child.kill('SIGTERM');
            const timer = setTimeout(kill, 5000);
            await ended;
            clearTimeout(timer);
        },
    };
}

/** The address from cloudflared's log, once it says it's connected. The two can come in any order. */
function connectedUrl(
    child: ChildProcess,
    ended: Promise<void>,
): Promise<string> {
    return new Promise((resolve, reject) => {
        let log = '';
        const fail = (reason: string) => {
            clearTimeout(timer);
            const lastLines = log.trim().split('\n').slice(-5).join('\n');
            reject(new AbrError(`${reason}\n${lastLines}`.trim()));
        };
        const timer = setTimeout(
            () => fail('Cloudflare didn’t answer within a minute.'),
            startLimit,
        );
        child.stderr?.setEncoding('utf8').on('data', (text: string) => {
            log += text;
            const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(log);
            if (!url || !log.includes('Registered tunnel connection')) return;
            clearTimeout(timer);
            log = '';
            resolve(url[0]);
        });
        ended.then(() => fail('cloudflared ended.'));
    });
}
