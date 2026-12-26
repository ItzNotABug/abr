# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first.

## Setup

You need [Bun](https://bun.sh), in the version that `package.json` names. The tests don't need Docker.

```shell
bun install
bun run check  # format, types and tests, the same as on GitHub
bun run format # fixes the format
```

To run ABR from the source, go to a folder that contains `appwrite`:

```shell
bun /path/to/abr/src/main.ts
```

`bun run build` creates the npm packages in `dist`. It needs a Mac with Docker, and is only used for releases.

## Where things are

```text
src/
  main.ts        Starts ABR, picks the interface, sets the exit code
  arguments.ts   The command line and --help
  overview.ts    What's on this server: the install, backups, the schedule
  errors.ts, format.ts, interrupt.ts, passphrase.ts, progress.ts, shell.ts
                 Small things that every folder may use, one topic per file

  docker/        Running Docker, temporary containers, disks, files, the lock
  appwrite/      The install: its Compose files and volumes, pausing and stopping it
  databases/     One file per database: how it's found, copied and loaded
  archive/       The backup file: writing, reading, its details, the backups folder
  backup/        Making a backup, and the daily one
  restore/       Replacing Appwrite with a backup
                 plan.ts checks and changes nothing, restore.ts makes the changes
  share/         The temporary link
  ui/            What people see: plain.ts for scripts, terminal/ for the full screen
                 terminal/screens has one file per screen, terminal/parts what they share
  commands/      One file per command: asks what's open, then calls the folders above

test/            One file per topic, screens.test.ts draws every screen
scripts/         The build, and the script that starts the right program
```

Code only imports from what's higher in this list:

1. The small files, like `errors.ts`
2. `docker`
3. `appwrite` and `databases`, which need each other
4. `archive`
5. `backup`, `restore` and `share`, which don't import each other
6. `overview.ts`
7. `ui`
8. `commands`
9. `arguments.ts` and `main.ts`

## What matters most

- A backup is complete or it fails. What's missing is never left out silently.
- A restore checks everything before it deletes anything.
- Backups of older versions still restore.
- Whatever happens, Appwrite comes back and nothing temporary stays. If that fails, ABR says what to do.
- Passphrases never show up in process lists, logs or files that others can read.
- Comments say why, not what.

## Testing with a real Appwrite

The tests use a stand-in for Docker. If you change how something is copied, written or restored, also try it for real.
Use a computer or virtual machine without an Appwrite that you need: **a restore deletes the volumes of the one it
replaces.**

1. [Install Appwrite](https://appwrite.io/docs/advanced/self-hosting/installation) in an empty folder, with the
   database that you changed.
2. Create a project with a user, a few rows and a file.
3. Make a backup there with ABR from the source, one per type that your change affects.
4. Delete the user and a row, then restore the backup.
5. Sign in, and check that the user, the rows and the file are back.
6. Run `docker ps -a` and `docker volume ls`: nothing that starts with `abr-` should be left.
