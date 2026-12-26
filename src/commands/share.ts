import { UsageError } from '../errors';
import { plural } from '../ui/text';
import type { Report } from '../ui/ui';
import { parseLifetime, startShare } from '../share/share';
import type { Context } from './context';
import { pickBackup } from './restore';

export interface ShareCommand {
    file?: string;
    /** How long the link works, e.g. `1h30m`. */
    expires?: string;
}

/** `abr share`: needs no Docker & no lock, as backups & restores never change finished backups. */
export async function share(
    { file, expires = '15m' }: ShareCommand,
    { ui, interrupt }: Context,
): Promise<Report> {
    const lifetime = parseLifetime(expires);
    if (!lifetime) {
        throw new UsageError(
            `"${expires}" isn’t a time for --expires.`,
            'Use e.g. 30m, 1h or 1h30m, up to 24h.',
        );
    }

    const backup = await pickBackup(file, 'share', ui);
    ui.begin('share');
    ui.plan(['Connect to Cloudflare']);
    ui.next();
    const running = await startShare(
        backup,
        lifetime,
        interrupt.signal,
        (download) => ui.downloadChanged(download),
    );
    ui.showShare(running);
    const reason = await running.ended;

    const finished = running.downloads.filter(
        ({ state }) => state === 'finished',
    );
    return {
        title:
            reason === 'expired'
                ? 'The link expired'
                : 'The link is switched off',
        facts: [
            ['File', backup.name],
            ['Downloads', plural(finished.length, 'finished download')],
        ],
        notes: [],
    };
}
