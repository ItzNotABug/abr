import * as net from 'node:net';
import { AbrError } from '../errors';

/**
 * Held as a listening socket on this port: the kernel frees it when ABR ends, however it ends.
 * Below the ephemeral ranges, so random published & outgoing ports never take it.
 */
const port = 31991;

let held = false;

/** Makes sure only one backup or restore runs on this server, until ABR exits. */
export function acquireLock(): Promise<void> {
    if (held) return Promise.resolve();
    return new Promise((resolve, reject) => {
        // connections are closed right away, they would keep ABR from exiting.
        const server = net.createServer((socket) => socket.destroy());
        server.once('error', (error: NodeJS.ErrnoException) => {
            reject(
                error.code === 'EADDRINUSE'
                    ? new AbrError(
                          'Another backup or restore is running on this server.',
                          `Wait until it’s done. ABR knows by port ${port} on 127.0.0.1 being in use.`,
                      )
                    : new AbrError(
                          `Could not take ABR’s lock on port ${port}: ${error.message}`,
                      ),
            );
        });
        // `unref`: doesn't keep ABR running.
        server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
            server.unref();
            held = true;
            resolve();
        });
    });
}
