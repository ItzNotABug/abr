/** The passphrase comes from file descriptor 3, as data flows through stdin. `docker inspect` would show variables. */
export const gpg =
    'gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3';

/** tar reads and writes records of 10 KiB, and reports its progress every `checkpoint` of them. */
export const record = 10 * 1024;
export const checkpoint = 1000;
