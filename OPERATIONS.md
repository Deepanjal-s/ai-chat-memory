# Operations

Extension install, server deployment and backups. Day-to-day use: [GUIDE.md](GUIDE.md). Overview: [README.md](README.md).

## Browser extension (live capture)

1. In Chrome or Edge open `chrome://extensions` (Edge: `edge://extensions`), turn on **Developer mode**, click **Load
   unpacked**, and choose the project's `extension` folder.
2. In the app, open **Settings**, read the note, and turn **live capture on**.
3. Under **Connected browsers**, create a pairing token. In the extension's settings page, enter the app address
   (`http://localhost:3000`) and the token, then click **Test connection**.
4. Use ChatGPT normally. The toolbar icon shows a count while captures are waiting and `!` when something needs
   attention. Captures are queued in the browser and retried every minute, so nothing is lost while the app is off.
   Status → Live capture shows what arrived.

For company-wide use, the extension can be force-installed through browser policy (Chrome
`ExtensionInstallForcelist`, from a packed `.crx` or a private Web Store listing). The app must then be reachable over
**https**.

## Server deployment (Docker)

`docker-compose.yml` runs PostgreSQL 17 with pgvector, plus the app.

1. Copy `.env.example` to `.env` and fill in `APP_PASSWORD_HASH`, `SESSION_SECRET` and `POSTGRES_PASSWORD`.
2. Run `docker compose up -d --build`.
3. Put an HTTPS reverse proxy (Caddy or nginx) in front.

On a server, exports are dropped into the `/data/inbox` volume rather than a Downloads folder. Back up PostgreSQL with
`pg_dump` and the `appdata` volume (original exports, documents) with your usual tooling.

## Finding out why a search or answer was slow or wrong

Set `TRACING=local`, restart, repeat the search or question, then open Status → **Recall traces**. Each entry shows the
time per step and the messages found. Traces are kept in memory only (the last 50) and are gone after a restart. To keep
them, use `TRACING=otlp` with an OpenTelemetry collector; they are sent in batches about every 5 seconds.

## Backups and recovery

- **Embedded database:** a snapshot is taken automatically every 24 hours into `BACKUP_DIR` (default
  `DATA_DIR/backups`), keeping the newest `BACKUP_KEEP`. Status → Backups has **Back up now**.
- **Restore:** stop the app, move `DATA_DIR/pglite` aside, then run:

  ```bash
  node -e "const {PGlite}=require('@electric-sql/pglite');const {vector}=require('@electric-sql/pglite-pgvector');const fs=require('fs');PGlite.create({dataDir:process.argv[2],loadDataDir:new Blob([fs.readFileSync(process.argv[1])]),extensions:{vector}}).then(p=>p.close())" "BACKUP.tar.gz" "DATA_DIR/pglite"
  ```

- **Original exports** in `DATA_DIR/raw` are read-only and never modified. Include that folder in your backups. With
  "Only the essential" (Settings) this folder is the only place that has the complete text.
- **First start after the update that adds this choice:** the messages table is written once more, because its search
  index gets a new column. This needs free space for a second copy of that table for a short time.
- **Restarts are safe:** imports and background jobs resume automatically, and failed jobs retry with backoff
  (Status lists failures with a Retry button).

