import * as fs from 'node:fs';
import * as path from 'node:path';
import { readInstall } from '../appwrite/install';
import { listBackups } from '../archive/library';
import {
    cronFile,
    logFile,
    passphraseFile,
    readSchedule,
    removeSchedule,
    runTimes,
    suggested,
    writeSchedule,
    type DailyBackup,
} from '../backup/schedule';
import { checkSpace } from '../backup/space';
import { backupTypes } from '../backup/types';
import { requireDocker } from '../docker/docker';
import { AbrError } from '../errors';
import { formatSize } from '../format';
import { timeZone, until } from '../ui/text';
import type { Overview, Report } from '../ui/ui';
import { passphraseVariable, type Context } from './context';
import { measureInstall, readOverview, whileMeasuring } from './overview';

export interface ScheduleCommand extends Partial<DailyBackup> {
    off?: boolean;
}

/** `abr schedule`: a backup every day, or not anymore. Cron runs it, so nothing of ABR stays in the background. */
export async function schedule(
    options: ScheduleCommand,
    context: Context,
    known?: Overview,
): Promise<Report> {
    const { ui } = context;
    const program = path.resolve(process.env.ABR_PROGRAM ?? process.execPath);
    requireRoot(program);
    const current = readSchedule(listBackups());
    if (current?.state === 'elsewhere') {
        throw new AbrError(
            `This server’s daily backup belongs to ${current.folder}.`,
            'There can only be one. Run "abr schedule" in that folder to change it or turn it off.',
        );
    }
    if (options.off) return turnOff(context);
    if (current?.state === 'edited') {
        throw new AbrError(
            `Someone edited ${cronFile}, so ABR can’t tell what it does.`,
            'Change it there. Or run "abr schedule --off", which deletes it, and set it up again.',
        );
    }

    requireCron();
    await requireDocker();
    const install = await readInstall();
    const overview = known ?? (await readOverview());
    const before = current ?? suggested;
    const wanted: DailyBackup = {
        daily: options.daily ?? before.daily,
        type: options.type ?? before.type,
        encrypt: options.encrypt ?? before.encrypt,
        keep: options.keep ?? before.keep,
    };
    // with a time, the command line says enough.
    const plan = options.daily
        ? wanted
        : await whileMeasuring(overview, context, () =>
              ui.chooseSchedule(wanted, overview),
          );
    if (plan === 'off') return turnOff(context);

    const isSaved = current?.encrypt && fs.existsSync(passphraseFile);
    const passphrase = plan.encrypt
        ? (passphraseVariable() ??
          (isSaved ? null : await ui.askPassphrase('schedule')))
        : null;
    ui.begin('schedule');
    const measured =
        overview.measure ??
        (await measureInstall(install, context.interrupt.signal));
    const type = backupTypes.find(({ id }) => id === plan.type);
    const shortage = type && checkSpace(measured, install.databases, type);
    const lost = plan.encrypt ? [] : passphraseNote();
    writeSchedule(plan, passphrase, program, Bun.which('docker') ?? '');
    return {
        title: `The daily backup is on, the next one runs ${until(runTimes(plan.daily).next)}`,
        facts: [
            ['Time', `${plan.daily}, ${timeZone}`],
            ['Type', `${plan.type}, ${plan.encrypt ? '' : 'not '}encrypted`],
            ['Kept', `${plan.keep}, older scheduled ones get deleted`],
            ['Log', logFile],
        ],
        notes: [
            ...(shortage
                ? [
                      `Free some space first: a backup may need ${formatSize(shortage.need)}, but only ${formatSize(shortage.free)} are free. Until then none is made.`,
                  ]
                : []),
            plan.encrypt
                ? `Cron reads the passphrase from ${passphraseFile}. Keep a copy of it on another computer, and of some backups too.`
                : 'Keep some backups on another computer, too.',
            ...lost,
        ],
    };
}

/** What a person has to know before the saved passphrase is deleted. */
function passphraseNote(): string[] {
    return fs.existsSync(passphraseFile)
        ? [
              `${passphraseFile} is deleted, but your encrypted backups still need that passphrase.`,
          ]
        : [];
}

function turnOff({ ui }: Context): Report {
    ui.begin('schedule');
    const notes = ['Your backups stay.', ...passphraseNote()];
    removeSchedule();
    return { title: 'The daily backup is off', facts: [], notes };
}

function requireRoot(program: string): void {
    if (process.platform !== 'linux') {
        throw new AbrError(
            'ABR can’t schedule backups on a Mac, only on Linux.',
            'Use "abr backup" whenever you need one.',
        );
    }
    if (process.getuid?.() !== 0) {
        throw new AbrError(
            'Only root can schedule backups.',
            `Run "sudo ${program} schedule".`,
        );
    }
}

/** Its folder says nothing, other packages create that too. This file is there while it runs. */
function requireCron(): void {
    try {
        process.kill(Number(fs.readFileSync('/var/run/crond.pid', 'utf8')), 0);
    } catch {
        throw new AbrError(
            'Cron doesn’t run on this server, and it’s what starts the backups.',
            'Install it with "apt install cron", or with "dnf install cronie" and "systemctl enable --now crond" on Fedora and Rocky. Then try again.',
        );
    }
}
