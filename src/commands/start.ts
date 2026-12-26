import { requireDocker } from '../docker/docker';
import { releaseLock } from '../docker/lock';
import { Cancelled } from '../errors';
import { type Report } from '../ui/ui';
import { backup } from './backup';
import type { Context } from './context';
import { readOverview, whileMeasuring } from '../overview';
import { restore } from './restore';
import { schedule } from './schedule';
import { share } from './share';

/** `abr` on its own: shows what's here & lets a person choose. Going back in a command leads here again. */
export async function start(context: Context): Promise<Report> {
    await requireDocker();
    const overview = await readOverview();
    for (;;) {
        const command = await whileMeasuring(
            overview,
            context.interrupt.signal,
            () => context.ui.chooseCommand(overview),
        );
        try {
            return await { backup, schedule, restore, share }[command](
                {},
                context,
                overview,
            );
        } catch (error) {
            if (!(error instanceof Cancelled)) throw error;
            // a scheduled backup may be due while this screen stays open.
            releaseLock();
        }
    }
}
