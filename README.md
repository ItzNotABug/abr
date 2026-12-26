# ABR - Appwrite Backup Restore

![GitHub Release](https://img.shields.io/github/v/release/ItzNotABug/abr)
![NPM Downloads](https://img.shields.io/npm/dm/@itznotabug/abr)
![Source CI](https://img.shields.io/github/actions/workflow/status/ItzNotABug/abr/source-ci.yaml?label=source-build)
![GitHub license](https://img.shields.io/github/license/ItzNotABug/abr)

A CLI to back up, restore and share your self-hosted Appwrite instance.

Works with Appwrite 1.8 and later, on MariaDB, MongoDB or PostgreSQL, with or without ClickHouse.

## Installation

You'll need Docker with Compose, on 64-bit Linux (not Alpine) or a Mac with Apple silicon. This README is for the beta:

```shell
bun install -g @itznotabug/abr@beta
```

npm works too. Neither is needed afterwards, ABR is one program that runs on its own.

## Usage

Run `abr` from the folder that contains `appwrite`. Backups are saved in a `backups` folder next to it.

```text
parent_directory <= run abr here
├── appwrite
│   ├── docker-compose.yml
│   └── .env
└── backups
```

| Command        | What it does                                                         |
|----------------|----------------------------------------------------------------------|
| `abr`          | Shows what's installed, your backups, and what you can do.           |
| `abr backup`   | Creates a backup. You pick the type and whether it's encrypted.      |
| `abr schedule` | Makes a backup every day, and deletes old ones.                      |
| `abr restore`  | Replaces the current install with a backup.                          |
| `abr share`    | Shares an encrypted backup through a temporary link.                 |

Every question has an option for scripts, see `abr --help`. ABR exits with 0 only if everything worked.

## Backup Types

| Type       | Appwrite meanwhile | Good to know                                                              |
|------------|--------------------|---------------------------------------------------------------------------|
| `hot`      | Keeps running      | Each database as of one moment. Files added or deleted meanwhile may be missing. |
| `semi-hot` | Is paused          | Files and databases match exactly. Requests wait until it's done.         |
| `cold`     | Is stopped         | Like semi-hot, and databases are closed cleanly. Best before an upgrade.  |

- A hot backup copies the databases while they run, and fails if a copy isn't complete. Until it's done, Docker's disk
  needs free space for a whole copy of MariaDB or PostgreSQL, or about half of MongoDB.
- If the install is already stopped and should stay that way, use semi-hot.

What's in a backup:

- Appwrite's volumes, and every file directly in the `appwrite` folder up to 10 MB. That includes `.env`, all Compose
  files there, and whatever they load.
- Not in it: caches, downloaded AI models and ClickHouse's own logs. Appwrite makes or downloads them again.
- Also not in it: folders inside of `appwrite`, and volumes you added yourself. ABR names them before and after a backup.

## Scheduled Backups

`abr schedule` makes a backup every day. It asks when, which type, and how many to keep. Or say it right away:

```shell
abr schedule --daily 03:00 --type hot --encrypt --keep 7 # asks for the passphrase only
abr schedule --off
```

It needs root and `cron`, and one server can have one schedule. `abr` shows when the next backup is due and whether the
last one worked. The log is `/var/log/abr.log`.

Only scheduled backups get deleted, the oldest ones first, and only after a new one worked. The passphrase is saved in
`/etc/abr-passphrase` for root. Keep a copy of it and of some backups on another computer.

## Restoring

`abr restore` reads the whole backup first, and checks that Appwrite can start with it. Then it shows what it's going to
replace, and asks for the server's name. Nothing changes before that.

Appwrite is off until the restore is done. Its volumes are replaced, and the `appwrite` folder is kept as
`appwrite-old-<time>`. If a restore is interrupted, run it again.

Backups made by older versions of ABR still restore. They hold less, and ABR says what's missing.

Moved to a new domain? Update `.env`, then run `docker compose up -d` in `appwrite`.

## Encryption

ABR asks for a passphrase. If you lose it, the backup can't be recovered.

Scripts set it in `ABR_GPG_PASSPHRASE`. Backups made without a terminal are then encrypted, unless you add
`--no-encrypt`.

To open a backup without ABR:

```shell
gpg -d backup.tar.zst.gpg | zstd -d | tar -x
```

## Sharing

`abr share` serves an encrypted backup through a [Cloudflare Quick Tunnel](https://try.cloudflare.com). No account,
domain or open port needed.

```shell
abr share --expires 1h # 15m by default, up to 24h
```

You get a link and a password. The link opens a page with a download button, and with commands for downloading and
restoring in a terminal. When the time is up, no new download starts, but running ones finish. Press `Ctrl+C` to stop
sharing at once.

Only encrypted backups can be shared, because Cloudflare can read traffic through its tunnel. Send the password and the
passphrase another way than the link.

On a Mac, install `cloudflared` first: `brew install cloudflared`. On Linux, ABR downloads it if it isn't installed.

## Limitations

- Only the default `appwrite` Compose project works.
- Appwrite 1.9 keeps PostgreSQL's data outside of its volume, so ABR can't back that up. Upgrade Appwrite first.
- ABR is tested on standard Docker setups. Portainer, Coolify and similar tools may behave differently.

## Contributing

See [CONTRIBUTING.md](https://github.com/ItzNotABug/abr/blob/main/CONTRIBUTING.md). Give the project a ⭐️ to show your
support!
