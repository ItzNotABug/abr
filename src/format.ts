/** Sizes and times as text, the same on every screen. */

export function formatSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = bytes;
    let unit = 0;
    // `1.0 GB` and not `1017 MB`, four digits are hard to compare.
    while (size >= 999.5 && unit < units.length - 1) {
        size /= 1024;
        unit++;
    }
    return `${size.toFixed(unit < 2 || size >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** e.g. `48 s`, `3 min 12 s` or `1 h 4 min`. */
export function formatDuration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    if (minutes < 1) return `${seconds} s`;
    if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** For times that go on, e.g. `14:59` or `1:04:59`. */
export function formatClock(ms: number): string {
    const total = Math.max(0, Math.round(ms / 1000));
    const pad = (value: number) => String(value).padStart(2, '0');
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    return hours
        ? `${hours}:${pad(minutes)}:${pad(total % 60)}`
        : `${minutes}:${pad(total % 60)}`;
}

/** In the server's time zone, e.g. `25 Dec 2026, 15:04`. */
export function formatTime(date: Date): string {
    const day = date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
    });
    const time = date.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
    });
    return `${day}, ${time}`;
}

/** The same for lists, always 13 columns, e.g. ` 2 Dec, 06:25`. The year only shows for other years. */
export function formatShortTime(date: Date): string {
    const day = String(date.getDate()).padStart(2);
    const month = date
        .toLocaleDateString('en-GB', { month: 'short' })
        .slice(0, 3);
    const isThisYear = date.getFullYear() === new Date().getFullYear();
    const time = date.toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
    });
    return `${day} ${month}, ${isThisYear ? time : ` ${date.getFullYear()}`}`;
}

export function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** A time in its largest unit, e.g. `3 hours`. */
function inWords(ms: number): string {
    if (ms < hour) return plural(Math.floor(ms / minute), 'minute');
    if (ms < day) return plural(Math.floor(ms / hour), 'hour');
    return plural(Math.floor(ms / day), 'day');
}

/** How long ago, in words, e.g. `3 hours ago`. */
export function ago(date: Date): string {
    const passed = Date.now() - date.getTime();
    return passed < minute ? 'just now' : `${inWords(passed)} ago`;
}

/** How long until then, in words, e.g. `in 3 hours`. */
export function until(date: Date): string {
    return `in ${inWords(Math.max(minute, date.getTime() - Date.now()))}`;
}

/** The server's, e.g. `Europe/Berlin`. */
export const { timeZone } = Intl.DateTimeFormat().resolvedOptions();

/** How much time lies between a backup and now, e.g. `1 day 9 hours`. */
export function timeSince(date: Date): string {
    const passed = Math.max(minute, Date.now() - date.getTime());
    const hours = passed % day;
    // the hours matter in the first week.
    const isExact = passed > day && passed < 7 * day && hours >= hour;
    return inWords(passed) + (isExact ? ` ${inWords(hours)}` : '');
}

/** The time left, going by the time so far. Empty in the first seconds, when it would only be a guess. */
export function timeLeft(elapsed: number, fraction: number): string {
    if (elapsed < 5000 || fraction < 0.03 || fraction >= 1) return '';
    const seconds = (elapsed / fraction - elapsed) / 1000;
    if (seconds < 10) return 'A few seconds left';
    if (seconds < 55)
        return `About ${Math.ceil(seconds / 10) * 10} seconds left`;
    return `About ${plural(Math.round(seconds / 60), 'minute')} left`;
}
