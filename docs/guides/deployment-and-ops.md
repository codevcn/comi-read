# Deployment & Operations Runbook

> **Applies to:** VPS native deployment (PM2 + Nginx), Docker Compose, legacy Kavita migration, and backups

## 1. VPS Deployment (`scripts/deploy-vps.ps1`)

The VPS runtime uses Node.js 22, PM2 (`deploy/vps/ecosystem.config.cjs`), Nginx (`deploy/vps/nginx-comi-read.conf.template`), and versioned release directories with a `current` symlink.

1. **Initial VPS provisioning:** Run `deploy/vps/setup-vps.sh` on the target host and create the host-only env file (`<remoteBase>/config/.env`, permissions `0600`) with required overrides (e.g., `PUBLIC_URL`, `COMI_LIBRARIES_ROOT`, optional `INGEST_API_KEY`).
2. **Nginx & TLS:** Install `deploy/vps/nginx-comi-read.conf.template` into `/etc/nginx/sites-available/comi-read`, symlink to `sites-enabled/`, verify `Upgrade`/`Connection` on `/hubs/` and `proxy_request_buffering off` on `/api/ingest/`, and issue TLS certificates with Certbot.
3. **Deploy a release (from PowerShell on local machine):**

`scripts/deploy-vps.ps1` resolves connection settings in order: **CLI flags** (`-VpsHost`, `-VpsUser`, `-KeyPath`) → **process env** → **gitignored repo-root `.env`**. Leading `~/` in `COMI_VPS_KEY_PATH` expands to `$env:USERPROFILE`, and `IdentitiesOnly=yes` is always enabled.

Supported local `.env` keys (never commit `.env` or SSH keys):
- `COMI_VPS_HOST` *(required via CLI, env, or `.env`, including for `-DryRun`)*
- `COMI_VPS_USER` *(default: `ubuntu`)*
- `COMI_VPS_KEY_PATH` *(required via CLI, env, or `.env`, including for `-DryRun`)*
- `COMI_VPS_SERVER_ALIVE_INTERVAL` *(default: `30`)*
- `COMI_VPS_SERVER_ALIVE_COUNT_MAX` *(default: `3`)*

```powershell
# Full build (UI/Web + server-nest) and remote activation using .env / env vars
.\scripts\deploy-vps.ps1

# Package & deploy existing dist/ outputs without rebuilding
.\scripts\deploy-vps.ps1 -SkipBuild

# Stage locally without uploading (still validates host & key path)
.\scripts\deploy-vps.ps1 -DryRun

# Roll back symlink to the previous release
.\scripts\deploy-vps.ps1 -Rollback

# Override target explicitly via CLI flags
.\scripts\deploy-vps.ps1 -VpsHost <vps-host> -VpsUser <user> -KeyPath <path-to-ssh-key>
```

Deployment steps performed remotely:
- Extracts release tarball into `<remoteBase>/releases/<timestamp>`.
- Runs `npm ci --omit=dev` using Node 22.
- Switches `<remoteBase>/current` atomically and reloads PM2 (`comi-read`, memory restart cap `512M`).
- Waits for `GET http://127.0.0.1:5000/api/Health` to return `Ok` (auto-rolls back to the prior release on failure).
- Saves PM2 process list and prunes older releases (retaining `KeepReleases`, default `3`).

> **Note:** Open browser tabs referencing an old hashed Angular chunk should be reloaded (`F5` / `Ctrl+R`) after deployment.

## 2. Docker Compose Alternative

`compose.yaml` defines the `comi-read` API service (`127.0.0.1:5000`) and an optional `comi-read-worker` (`--profile worker`) backed by `server-nest/Dockerfile`.

```bash
# Build UI/Web static bundle first
cd UI/Web && npm ci && npm run cache-locale && npx ng build --configuration production
cd ..
docker compose up -d --build
```

*(Ensure Docker Engine is installed; local verification of container builds has not been executed on Docker-less dev hosts.)*

## 3. Migrating from a Legacy Kavita SQLite Database

Always operate on a **copy** of the Kavita database — never point at the live upstream file:

```bash
cd server-nest
npm run migrate:kavita -- --source ./kavita-copy.db --target ./config/comi-read.db --dry-run
npm run migrate:kavita -- --source ./kavita-copy.db --target ./config/comi-read.db --path-map /manga=<local-manga-path>
```

The CLI opens the source database read-only, verifies its SHA-256 checksum remains unchanged, and preserves numeric IDs and PBKDF2 password hashes.

## 4. Backups & Diagnostics

- **Online WAL-safe SQLite backups:** Trigger `POST /api/Server/backup-db` (Admin) or copy the database using SQLite's online backup API. Files are stored under `<configDir>/backups/`.
- **Health check:** `GET /api/Health` returns plain text `Ok`.
- **Logs:** Inspect `<configDir>/logs/pm2-out.log` and `<configDir>/logs/pm2-error.log` (or `pm2 logs comi-read`).
- **Pre-migration practice:** Always save a dated backup inside `<configDir>/backups/` before applying new TypeORM schema migrations in production.

### Repairing duplicate ingest chapters

Use an online SQLite backup and review the files before scheduling maintenance. A chapter may legitimately span several CBZ files. Confirm that the reported rows are complete versions of the same chapter, including the ComicInfo series, volume and exact chapter number, and identify the keeper by its full SHA-256 from the upload record.

```bash
sqlite3 -readonly -header -column "$SNAPSHOT" <<'SQL'
WITH duplicate_chapters AS (
  SELECT "chapterId" FROM "MangaFile"
  WHERE lower("extension") = '.cbz'
  GROUP BY "chapterId" HAVING count(*) > 1
)
SELECT s."libraryId", s.name AS series, v.name AS volume, c.range AS chapter,
       c.id AS chapterId, c.pages AS chapterPages, f.pages AS filePages, f."filePath"
FROM duplicate_chapters d
JOIN "Chapter" c ON c.id = d."chapterId"
JOIN "Volume" v ON v.id = c."volumeId"
JOIN "Series" s ON s.id = v."seriesId"
JOIN "MangaFile" f ON f."chapterId" = c.id
WHERE lower(f."extension") = '.cbz'
ORDER BY s."libraryId", s.name, v."minNumber", c."sortOrder", f."filePath";
SQL
```

1. Pause uploads and stop the API and any separate scan worker for the maintenance window. Compare the reported paths with the current disk and check all configured library roots for overlap. Review each keeper and old digest explicitly.
2. Move each confirmed old archive into a quarantine directory outside all library roots. The example uses Bash on Linux and takes one old digest at a time. Set `ROOT` and `QUARANTINE` to existing absolute directories, and set `KEEP_SHA` and `OLD_SHA` from the reviewed rows.

   ```bash
   (
     set -euo pipefail
     [[ "$KEEP_SHA" =~ ^[0-9a-f]{64}$ && "$OLD_SHA" =~ ^[0-9a-f]{64}$ && "$KEEP_SHA" != "$OLD_SHA" ]]
     [[ "$(realpath -e -- "$ROOT")" == "$ROOT" && "$(realpath -e -- "$QUARANTINE")" == "$QUARANTINE" ]]
     [[ "$QUARANTINE" != "$ROOT" && "$QUARANTINE" != "$ROOT/"* ]]
     keep="$ROOT/$KEEP_SHA/$KEEP_SHA.cbz"
     old="$ROOT/$OLD_SHA/$OLD_SHA.cbz"
     [[ -f "$keep" && -f "$old" && "$(realpath -e -- "$keep")" == "$keep" && "$(realpath -e -- "$old")" == "$old" ]]
     printf '%s  %s\n%s  %s\n' "$KEEP_SHA" "$keep" "$OLD_SHA" "$old" | sha256sum --check --strict
     [[ ! -e "$QUARANTINE/$OLD_SHA.cbz" && ! -L "$QUARANTINE/$OLD_SHA.cbz" ]]
     mv --no-clobber -- "$old" "$QUARANTINE/$OLD_SHA.cbz"
     [[ ! -e "$old" && -f "$QUARANTINE/$OLD_SHA.cbz" ]]
   )
   ```

3. Start the services and run a forced library scan. Verify the chapter page count, keeper filename, and current image bytes before removing any empty digest directories with `rmdir`. Retain the quarantined files and the backup until verification is complete. To roll back, pause scans again, restore the quarantined files to their original paths, and rescan.
4. If an ingest replacement job failed and left `chapter-replacement.json` in staging, retain the journal and its `.<uploadId>.bak` archives. The journal lists the original paths. Check job status and the live paths before restoring a backup, and use the same quarantine and rescan procedure if the new archive has to be moved aside.
