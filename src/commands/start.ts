import { requireDocker } from '../docker/docker';
import { Cancelled, type Report } from '../ui/ui';
import { backup } from './backup';
import type { Context } from './context';
import { readOverview } from './overview';
import { restore } from './restore';
import { share } from './share';

/** `abr` on its own: shows what's here & lets a person choose. Going back in a command leads here again. */
export async function start(context: Context): Promise<Report> {
    await requireDocker();
    const overview = await readOverview(context);
    for (;;) {
        const command = await context.ui.chooseCommand(overview);
        try {
            return await { backup, restore, share }[command](
                {},
                context,
                overview,
            );
        } catch (error) {
            if (!(error instanceof Cancelled)) throw error;
        }
    }
}
