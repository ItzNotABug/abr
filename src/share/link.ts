/** The user of every link, only the password is secret. */
export const shareUser = 'abr';

/** A file behind a link. */
export interface SharedFile {
    path: string;
    name: string;
    size: number;
    sha256: string;
    /** The link's secret path. */
    token: string;
    password: string;
    /** The link's address, empty until the tunnel is up. */
    url: string;
    /** When the link ends. */
    deadline: number;
    /** Set at the deadline: no new requests, running downloads may finish. */
    expired: boolean;
}

/** The link's address of the page, or of the file itself. */
export function linkTo(file: SharedFile, part: 'page' | 'file'): string {
    return `${file.url}/${file.token}/${part === 'file' ? encodeURIComponent(file.name) : ''}`;
}

/** A download that resumes. curl asks for the password. */
export function curlCommand(file: SharedFile): string {
    return `curl -fL -C - -u ${shareUser} -o ${quote(file.name)} ${quote(linkTo(file, 'file'))}`;
}

/** Quotes for POSIX shells. */
export function quote(text: string): string {
    return `'${text.replaceAll("'", `'\\''`)}'`;
}
