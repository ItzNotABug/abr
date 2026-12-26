/** Quotes for POSIX shells. */
export function quote(text: string): string {
    return `'${text.replaceAll("'", `'\\''`)}'`;
}
