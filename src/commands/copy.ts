import * as os from 'node:os';
import type { BackupFile } from '../archive/backups';
import { quote } from '../shell';
import type { Report } from '../ui/ui';

/** Addresses that only work inside of a network. A server behind NAT knows itself by one of these. */
const privateAddress =
    /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|f[cd]|fe80|::1)/i;

/** The command that copies a backup to the user's computer. Only over SSH, which tells the server's address. */
export function copyCommand({ path }: BackupFile): Report['command'] {
    // the client's address and port, then the server's.
    const [, , host, port] = process.env.SSH_CONNECTION?.split(' ') ?? [];
    if (!host || privateAddress.test(host)) return undefined;
    const user = os.userInfo().username;
    const address = host.includes(':') ? `[${host}]` : host;
    return {
        purpose: 'Keep a copy somewhere else. Run this on your computer:',
        line: `scp ${port === '22' ? '' : `-P ${port} `}${user}@${address}:${quote(path)} .`,
    };
}
