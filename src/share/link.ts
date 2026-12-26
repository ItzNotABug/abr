/** The user of every link, only the password is secret. */
export const shareUser = 'abr';

/** A file behind a link. */
export interface SharedFile {
    path: string;
    name: string;
    size: number;
    password: string;
    /** Where the page is, empty until the tunnel is up. */
    url: string;
    /** When the link ends. */
    deadline: number;
}

/** A download that resumes. curl asks for the password. */
export function curlCommand({ name, url }: SharedFile): string {
    return `curl -fL -C - -u ${shareUser} -o ${quote(name)} ${quote(`${url}/${encodeURIComponent(name)}`)}`;
}

/** Quotes for POSIX shells. */
export function quote(text: string): string {
    return `'${text.replaceAll("'", `'\\''`)}'`;
}
