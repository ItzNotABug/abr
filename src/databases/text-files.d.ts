/** Bun puts these files into the program as text. */
declare module '*.pl' {
    const text: string;
    export default text;
}
