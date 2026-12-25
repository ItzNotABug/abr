import { isInstalled, readInstall } from '../appwrite/install';
import { isRunning } from '../appwrite/stack';
import { listBackups } from '../archive/library';
import { sum } from '../backup/backup';
import { requireDocker } from '../docker/docker';
import { describe } from '../errors';
import { Cancelled, type Overview, type Report } from '../ui/ui';
import { backup, measureInstall } from './backup';
import type { Context } from './context';
import { restore } from './restore';
import { share } from './share';

/** `abr` on its own: shows what's here & lets a person choose. Going back in a command leads here again. */
export async function start(context: Context): Promise<Report> {
    await requireDocker();
    const overview = await readOverview();
    for (;;) {
        const command = await context.ui.chooseCommand(overview);
        try {
            return await { backup, restore, share }[command]({}, context);
        } catch (error) {
            if (!(error instanceof Cancelled)) throw error;
        }
    }
}

async function readOverview(): Promise<Overview> {
    const nothing: Overview = {
        install: null,
        problem: null,
        isRunning: false,
        size: Promise.resolve(null),
        backups: listBackups(),
    };
    if (!isInstalled()) return nothing;
    try {
        const install = await readInstall();
        return {
            ...nothing,
            install,
            isRunning: await isRunning(),
            // only for show, a backup measures again.
            size: measureInstall(install)
                .then(({ sizes }) => sum(sizes.values()))
                .catch(() => null),
        };
    } catch (error) {
        return { ...nothing, problem: describe(error).message };
    }
}
