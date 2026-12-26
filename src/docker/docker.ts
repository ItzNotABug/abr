import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AbrError, DockerError, Interrupted } from '../errors';

export interface DockerOptions {
    cwd?: string;
    /** Added to ABR's own environment. */
    env?: Record<string, string>;
    /** Written to stdin, which is empty otherwise. It ends where an iterable fails. */
    input?: string | AsyncIterable<string>;
    signal?: AbortSignal;
    /** For commands that take as long as they take, such as pulls & archives. Others are stopped after a minute. */
    untimed?: boolean;
    /** Gets stdout line by line, instead of returning it. */
    onLine?: (line: string) => void;
    /** Gets stderr line by line, returns `true` for lines that aren't errors. */
    onNote?: (line: string) => boolean;
}

const patience = 60_000;

/** Enough of stderr to explain a failure, some tools print a line per table. */
const errorLines = 20;

/** Calls `use` for each line of the text pushed into it, `end` passes on an unfinished last one. */
function lineReader(use: (line: string) => void) {
    let rest = '';
    return {
        push(text: string) {
            const lines = (rest + text).split('\n');
            rest = lines.pop() ?? '';
            lines.forEach(use);
        },
        end() {
            if (rest) use(rest);
        },
    };
}

/**
 * Runs docker & returns its stdout.
 *
 * In a process group of its own, so Ctrl+C reaches only ABR, which then stops or finishes what runs.
 */
export function docker(
    args: string[],
    options: DockerOptions = {},
): Promise<string> {
    const { cwd, env, input, signal, untimed, onLine, onNote } = options;
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Interrupted());

        const child = spawn('docker', args, {
            cwd,
            env: { ...process.env, ...env },
            detached: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        const stop = () => child.kill('SIGTERM');
        signal?.addEventListener('abort', stop);
        let timedOut = false;
        const timer = untimed
            ? undefined
            : setTimeout(() => {
                  timedOut = true;
                  child.kill('SIGKILL');
              }, patience);

        let stdout = '';
        const errors: string[] = [];
        const lines = onLine && lineReader(onLine);
        const notes = lineReader((line) => {
            if (onNote?.(line)) return;
            errors.push(line);
            if (errors.length > errorLines) errors.shift();
        });
        child.stdout.setEncoding('utf8').on('data', (text: string) => {
            if (lines) lines.push(text);
            else stdout += text;
        });
        child.stderr.setEncoding('utf8').on('data', notes.push);
        // docker may exit before it reads its input, the exit code tells why.
        pipeline(Readable.from(input ?? ''), child.stdin).catch(() => {});

        const settle = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
        };
        child.once('error', (error: NodeJS.ErrnoException) => {
            settle();
            reject(
                error.code === 'ENOENT'
                    ? new AbrError(
                          'Docker isn’t installed.',
                          'Install Docker with Compose, then try again.',
                      )
                    : error,
            );
        });
        child.once('close', (code, killedBy) => {
            settle();
            lines?.end();
            notes.end();
            if (signal?.aborted) return reject(new Interrupted());
            if (code === 0) return resolve(stdout.trimEnd());

            const output = errors.join('\n').trim();
            const reason = timedOut
                ? `docker ${args[0]} didn’t answer within a minute.`
                : output ||
                  `docker ${args[0]} ended with ${killedBy ?? `exit code ${code}`}.`;
            reject(new DockerError(reason, output));
        });
    });
}

/** {@link docker} for commands that print one name per line. */
export async function dockerList(
    args: string[],
    options?: DockerOptions,
): Promise<string[]> {
    return (await docker(args, options)).split('\n').filter(Boolean);
}

/** {@link docker} for a forced exit: blocks, for up to 5 seconds. Tells whether it worked. */
export function dockerNow(args: string[]): boolean {
    const { status } = spawnSync('docker', args, {
        timeout: 5000,
        // a child ignoring the default SIGTERM would keep blocking the exit.
        killSignal: 'SIGKILL',
        stdio: 'ignore',
    });
    return status === 0;
}

/** Fails with the next step if docker can't be used. */
export async function requireDocker(): Promise<void> {
    try {
        await docker(['version', '--format', '{{.Server.Version}}']);
    } catch (error) {
        if (!(error instanceof DockerError)) throw error;
        const denied = error.output.includes('permission denied');
        throw new AbrError(
            denied
                ? 'This user isn’t allowed to use Docker.'
                : 'Docker isn’t running.',
            denied
                ? 'Run ABR with sudo, or as a user in the docker group.'
                : 'Start Docker, then try again.',
            { cause: error },
        );
    }
}

export async function hasImage(image: string): Promise<boolean> {
    return (await dockerList(['image', 'ls', '-q', image])).length > 0;
}

/** Pulls the image unless it's here already. */
export async function requireImage(
    image: string,
    signal?: AbortSignal,
): Promise<void> {
    if (await hasImage(image)) return;
    await docker(['pull', '--quiet', image], { signal, untimed: true });
}
