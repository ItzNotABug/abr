import { version } from '../package.json';
import { help, parseCommand, type Command } from './arguments';
import { backup } from './commands/backup';
import { restore } from './commands/restore';
import { schedule } from './commands/schedule';
import { share } from './commands/share';
import { start } from './commands/start';
import type { Context } from './commands/context';
import { releaseLock } from './docker/lock';
import { Interrupted } from './errors';
import { Interrupt } from './interrupt';
import { PlainUi } from './ui/plain';
import { Cancelled } from './errors';
import { type Report, type Ui } from './ui/ui';

/** Runs the command line & returns the exit code: 0 only if everything worked. */
async function main(args: string[]): Promise<number> {
    const interrupt = new Interrupt();
    interrupt.listen();

    let ui: Ui = new PlainUi();
    try {
        const command = parseCommand(args);
        if (command.name === 'help' || command.name === 'version') {
            console.log(command.name === 'help' ? help : version);
            return 0;
        }

        ui = await openUi(interrupt);
        // forced exits & crashes have to give the terminal back too.
        interrupt.onForce(() => ui.close());
        process.on('uncaughtExceptionMonitor', () => ui.close());

        const report = await run(command, { ui, interrupt });
        releaseLock();
        await ui.showReport(report);
        return report.failed ? 1 : 0;
    } catch (error) {
        if (error instanceof Interrupted) return interrupt.exitCode ?? 1;
        if (error instanceof Cancelled) return 1;
        releaseLock();
        await ui.showError(error);
        return 1;
    } finally {
        ui.close();
    }
}

function run(
    command: Exclude<Command, { name: 'help' | 'version' }>,
    context: Context,
): Promise<Report> {
    switch (command.name) {
        case 'start':
            return start(context);
        case 'backup':
            return backup(command.options, context);
        case 'schedule':
            return schedule(command.options, context);
        case 'restore':
            return restore(command.options, context);
        case 'share':
            return share(command.options, context);
    }
}

/** The full screen in a terminal, plain text everywhere else. */
async function openUi(interrupt: Interrupt): Promise<Ui> {
    const isTerminal =
        process.stdin.isTTY &&
        process.stdout.isTTY &&
        process.env.TERM !== 'dumb';
    if (!isTerminal) return new PlainUi();
    // only loaded when it's needed.
    const { TerminalUi } = await import('./ui/terminal/terminal');
    return TerminalUi.open(interrupt);
}

process.exitCode = await main(process.argv.slice(2));
