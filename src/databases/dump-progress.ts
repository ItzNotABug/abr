/** Turns "so many bytes of this table" into the share of a whole dump. */
export class DumpProgress {
    readonly #total: number;
    #table = '';
    #finished = 0;

    /**
     * @param sizes the bytes of each table, as the server says.
     * @param report gets the share, from 0 to 1.
     */
    constructor(
        private readonly sizes: Map<string, number>,
        private readonly report: (share: number) => void,
    ) {
        this.#total = [...sizes.values()].reduce((a, b) => a + b, 0) || 1;
    }

    /** The dump is at this table, the ones before are finished. */
    at(table: string, bytes: number): void {
        if (table !== this.#table) {
            this.#finished += this.sizes.get(this.#table) ?? 0;
            this.#table = table;
        }
        const current = Math.min(bytes, this.sizes.get(table) ?? 0);
        this.report(Math.min(1, (this.#finished + current) / this.#total));
    }
}

/** Reads lines of `<bytes> <table>`. */
export function parseSizes(lines: string[]): Map<string, number> {
    return new Map(
        lines.map((line) => {
            const at = line.indexOf(' ');
            return [line.slice(at + 1), Number(line.slice(0, at))];
        }),
    );
}
