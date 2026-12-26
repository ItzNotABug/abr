/** An error that the user can act on: what went wrong and what to do next. */
export class AbrError extends Error {
    constructor(
        message: string,
        readonly nextStep?: string,
        options?: ErrorOptions,
    ) {
        super(message, options);
        this.name = new.target.name;
    }
}

/** The command line asks for something ABR can't do, or leaves out what ABR can't ask without a terminal. */
export class UsageError extends AbrError {}

/** Docker refused or failed, `message` is in its own words. */
export class DockerError extends AbrError {
    constructor(
        message: string,
        readonly output: string,
    ) {
        super(message);
    }
}

/** The passphrase doesn't open the backup. */
export class WrongPassphrase extends AbrError {}

/** Stopped by Ctrl+C or a signal, after everything was cleaned up. */
export class Interrupted extends Error {
    constructor() {
        super('Stopped.');
        this.name = 'Interrupted';
    }
}

/** An unknown error as something to show, with its next step if it has one. */
export function describe(error: unknown): {
    message: string;
    nextStep?: string;
} {
    if (error instanceof AbrError) {
        return { message: error.message, nextStep: error.nextStep };
    }
    return { message: error instanceof Error ? error.message : String(error) };
}

/** The user went back or declined. Nothing was changed. */
export class Cancelled extends Error {}
