# Comi Read Desktop Client (`comiread-cli` & `comiread-gui`)

> **Version:** `0.4.2` (`onedir` Windows x64 package — both executables share one Qt 6 / MinGW / ICU runtime).
> **Audience:** Human users **and** AI coding agents. Read this file once to operate `comiread-cli.exe` reliably without guessing flags, exit codes, or JSON contracts.

---

## 1. Installed Layout & Important Rules

Keep all files in this directory together — **do not** move `comiread-cli.exe` or `comiread-gui.exe` away from the adjacent `.dll` files and plugin folders (`platforms/`, `tls/`, `imageformats/`, `styles/`, `networkinformation/`, `generic/`).

- `comiread-cli.exe` — Console uploader, CBZ packer, auth & config CLI (scripts, CI, AI agents).
- `comiread-gui.exe` — Desktop GUI with login gate, drag-and-drop queue, live library selector, optional folder auto-watch (5s debounce), and system tray.
- `README.md` — This reference.
- `LICENSE-comi-read.txt`, `LICENSE-miniz.txt` — Legal notices (GPL-3.0 / vendored `miniz` MIT).

**PATH & terminal restart:**
- If installed via `ComiRead-Setup-0.4.2.exe` with the default **Add install folder to PATH** option checked, both `comiread-cli` and `comiread-gui` are available globally in any **newly opened** terminal or AI coding agent session.
- Processes started *before* installation keep their previous `PATH` snapshot and must be restarted to resolve `comiread-cli` without a full path.
- Default per-user install location: `%LOCALAPPDATA%\Programs\Comi Read`.

**Security invariants (mandatory):**
- Non-loopback servers **must use `https://`**. Plain `http://` is permitted only for `localhost`, `127.0.0.1`, and `::1`.
- OIDC browser login (`auth login`) requires an account with the effective **`Upload`** role on the server. Tokens are stored in **Windows Credential Manager** under `ComiRead/Client/<profile>` (never written to plaintext INI).
- Non-secret metadata lives in Qt `QSettings` INI (`ComiRead/ComiReadClient` — path returned by `config show --json` under `configFile`).
- **Never** read, print, log, or embed `COMI_INGEST_KEY`, passwords, or tokens in prompts or outputs.

---

## 2. Quick Agent Playbook (Copy-Paste Workflow)

When asked to upload manga/comic/EPUB/PDF content to Comi Read, follow this exact sequence and **always pass `--json`**:

```powershell
# 1. Verify binary & existing session (never ask user for passwords)
comiread-cli --version
comiread-cli auth status --json
# If exit code == 3: STOP and ask the user to run:
#   comiread-cli auth login --server https://<server-url>
# (or run with --no-browser and relay the printed URL from stderr; 180s timeout)

# 2. Discover server limits & target Library ID
comiread-cli capabilities --json
comiread-cli libraries --json

# 3. Dry-run first (validates input layout; still requires --server or saved profile)
comiread-cli upload --input "<path>" --mode auto --dry-run --json

# 4. Upload and wait for server scan job to finish (180s poll timeout)
comiread-cli upload --library <id> --input "<path>" --mode auto --wait-scan --json

# 5. If an archive upload fails mid-way and JSON includes "uploadId", resume it
comiread-cli resume --session <uploadId> --input "<archive-path>" --library <id> --wait-scan --json
```

**PowerShell quoting:** Always wrap paths containing spaces in double quotes, and use `& "C:\full\path\comiread-cli.exe" ...` when calling by absolute path.

**Stream separation:** With `--json`, machine-readable JSON goes strictly to **stdout**; progress lines and browser auth URLs go to **stderr**.

---

## 3. Authentication Modes

### Mode A — Interactive Browser Login (Recommended for humans + local AI agents)
Uses **RFC 8252 + OIDC + PKCE (`S256`)** with a loopback callback on `127.0.0.1:<ephemeral>`.

```powershell
comiread-cli auth login --server https://<server-url>
comiread-cli auth login --server https://<server-url> --no-browser   # prints URL to stderr
comiread-cli auth status --json
comiread-cli auth logout --json
```
- The user runs `auth login` once; subsequent AI agent sessions reuse the Credential Manager tokens automatically (including automatic refresh token rotation).
- Timeout waiting for browser approval: **180 seconds**.

### Mode B — Headless / CI (`COMI_INGEST_KEY`)
Set environment variable `COMI_INGEST_KEY` to match the server's `INGEST_API_KEY`:
- Takes **highest priority** at runtime and sends header `X-Ingest-Key` (valid solely on `/api/ingest/*`).
- Running `comiread-cli config set ...` while `COMI_INGEST_KEY` is set also saves that key into Windows Credential Manager (`authMode: "key"`).
- Always pass `--server https://<server-url>` (or save it via `config set --server ...`).

---

## 4. Command Reference

Syntax: `comiread-cli <command> [action] [options]`

| Command | Action | Requires `--server` | Requires Auth | Purpose |
| :--- | :--- | :---: | :---: | :--- |
| `auth` | `login` | Yes | No | Browser OIDC/PKCE login; saves tokens in Credential Manager |
| `auth` | `status` *(default)* | Yes | Yes | Verify active session via `/api/ingest/auth/whoami` |
| `auth` | `logout` | Optional | Optional | Calls server logout (if possible) and clears profile secrets |
| `config` | `show` *(default)* | No | No | Display non-secret profile metadata + `hasCredentials` |
| `config` | `set` | Optional | No | Persist `--server`, `--library`, `--chunk-mb` (and `COMI_INGEST_KEY` if set) |
| `config` | `clear` | No | No | Delete profile INI group and Credential Manager secret |
| `capabilities` | — | Yes | Yes | Return server version, allowed extensions, size/disk limits |
| `libraries` | — | Yes | Yes | List accessible libraries (`id`, `name`, `type`, `defaultFolder`) |
| `pack` | — | **No (offline)** | **No** | Pack `images` or `kannimy` folder into `.cbz` with `ComicInfo.xml` |
| `upload` | — | Yes | Yes *(skipped if `--dry-run`)* | Inspect, optionally pack, chunk-upload, and trigger scan |
| `resume` | — | Yes | Yes | Resume an incomplete chunked session by `--session <uuid>` |
| `update` | — | **No** | **No** | Check, download, verify SHA-256, and launch Inno Setup upgrade from GitHub Releases (`codevcn/comi-read`) |

### Options

| Flag | Default | Description |
| :--- | :--- | :--- |
| `-h`, `--help` | — | Show full CLI help (options, env var, formats, exit codes) |
| `-v`, `--version` | — | Print `comiread-cli 0.4.2` |
| `--profile <name>` | `default` | Profile name for config & Credential Manager key |
| `--server <url>` | profile | Comi Read server URL (`https://` required outside loopback) |
| `--library <id>` | profile | Target Library ID (from `comiread-cli libraries`) |
| `--input <path>` | — | Input file or folder path |
| `--out <dir>` | — | Output directory (required for `pack`) |
| `--mode <mode>` | `auto` | Input parser mode: `auto` \| `cbz` \| `images` \| `kannimy` |
| `--series <name>` | auto | Override inferred series name |
| `--chapter <num>` | auto | Override chapter number label (does not filter folders) |
| `--chapter-dir <name>` | all | Filter a single chapter directory under `output/` (`kannimy` mode only; fail-closed on invalid/missing paths or non-`kannimy` modes) |
| `--variant <name>` | auto | Variant subfolder name for `kannimy` mode |
| `--session <uuid>` | — | Upload session ID (`uploadId`) for `resume` |
| `--chunk-mb <1..25>` | `16` | Chunk size in MiB (clamped to server `maxChunkBytes`) |
| `--overwrite` | off | Replace the existing server file or matching managed CBZ chapter when the SHA-256 differs. Use `--wait-scan` to wait for the replacement to reach the catalog. |
| `--wait-scan` | off | Poll scan job until completion (up to 180s) |
| `--no-browser` | off | Do not launch OS browser during `auth login`; print URL to stderr |
| `--dry-run` | off | Plan chapters (`upload`) or inspect upgrade plan (`update`) without side effects |
| `--json` | off | Emit compact single-line JSON on stdout |
| `--check` | off | Check latest GitHub release without downloading (`update`) |
| `-y`, `--yes` | off | Skip confirmation prompt when installing updates (required in non-TTY scripts/agents) |
| `--download-only` | off | Download & verify SHA-256 of the installer without running it (`update`; uses `--out` if set) |
| `--to <ver>` | latest | Install/download a specific release version or tag, e.g. `0.3.2` or `v0.3.2` (`update`) |
| `--include-prerelease` | off | Include prerelease versions when checking updates |
| `--no-cache` | off | Bypass local `6h`/`24h` update check cache and ETag |
| `--interactive` | off | Show Inno Setup wizard UI instead of silent upgrade (`update`) |
| `--close-gui` | off | Allow closing a running `comiread-gui.exe` during CLI update |
| `--keep-installer` | off | Keep previously downloaded setup files in the update cache directory |
| `--exit-code` | off | With `update --check`, exit `10` when an update is available |

**Quick self-update workflow (no login required):**
```powershell
comiread-cli update --check --json
comiread-cli update --yes --close-gui --json
```
*(In-place upgrade works only on Inno Setup installs containing `unins000.exe`; `portable`/`dev` builds support `--check` and `--download-only`. The CLI exits `0` immediately after spawning the detached updater to avoid file-lock deadlocks with Inno Setup `CloseApplications`.)*

---

## 5. Input Modes & Folder Conventions

Supported archive extensions: **`.cbz`, `.zip`, `.epub`, `.pdf`**.
Supported image extensions (packed into `.cbz`): **`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.bmp`, `.tif`, `.tiff`** (ignores `._*`, `.DS_Store`, `Thumbs.db`).

- **`auto` (default):** File → archive upload; directory with valid `kannimy-series/` `series.json` → `kannimy`; otherwise → `images`.
- **`cbz`:** Single archive file (`.cbz`, `.zip`, `.epub`, `.pdf`). Series name is inferred from filename before `Vol`/`Ch`/`Ep`/`Issue`/`v`/`c` markers unless `--series` is supplied. Not accepted by `pack`.
- **`images`:**
  - *Chapter folder* (images directly inside): packs 1 `.cbz`; series defaults to parent folder name, chapter defaults to folder name.
  - *Series folder* (subfolders containing images): packs 1 `.cbz` per subfolder (natural-sorted); series defaults to root folder name.
  - Auto-generates `ComicInfo.xml` inside each packed `.cbz`.
- **`kannimy`:** Requires `series.json` with `schema_version` starting with `kannimy-series/`. Optional fields consumed for `ComicInfo.xml`: `title`, `cover_filename` (relative path strictly contained inside the series folder; traversal/absolute/escaping symlinks fail with exit `2`; missing valid filenames are skipped; inserted as `000_cover.*` with `FrontCover`), `original_title`, `slug`, `description`, `authors`, `artists`, `tags`, `target_language`, `reading_direction` (`rtl` → `YesAndRightToLeft`), `status`, `series_url`.
  - Expected layout: `output/<chapter>/translated/` **or** `output/<chapter>/<variant>/translated/` (picks newest variant unless `--variant <name>` is given; pass `--chapter-dir <name>` to process only one chapter directory).
  - Chapter number resolution order: `--chapter` override → `chapter_number` inside `chapters/<chapter>/chapter.json` (when valid and contained within `chapters/`) → normalized folder name (supports underscore decimals like `chapter_12_5` → `12.5` without colliding with `chapter_12`).

> **Tip for huge image/kannimy folders:** `upload` packs folders into a temporary `.cbz` and deletes it when exiting. If you want guaranteed `resume` across retries on unstable links, run `pack --input "<folder>" --out "<dir>"` first, then `upload` the generated `.cbz` files.

---

## 6. JSON Output Shapes (`--json`)

### Error (any command)
```json
{"ok":false,"exitCode":3,"error":"Not logged in. Run: comiread-cli auth login --server https://your-server.example"}
```

### `auth status`
```json
{"ok":true,"authenticated":true,"serverUrl":"https://...","username":"alice","email":"...","authType":"oidc","credentialStore":"Windows Credential Manager","isAdmin":false,"keyName":"comiread-cli","expiresAtUtc":"..."}
```

### `config show` / `config set`
```json
{"ok":true,"profile":"default","configFile":"...","credentialStore":"Windows Credential Manager","serverUrl":"https://...","username":"alice","authMode":"oidc","defaultLibraryId":1,"chunkSizeMb":16,"hasCredentials":true}
```

### `capabilities`
```json
{"ok":true,"version":"0.9.2.2","supportedExtensions":[".cbz",".zip",".epub",".pdf"],"maxChunkBytes":26214400,"maxFileBytes":536870912,"minFreeBytes":3221225472,"diskFreeBytes":123456789,"librariesRoot":"..."}
```

### `libraries`
```json
{"ok":true,"libraries":[{"id":1,"name":"Manga","type":0,"defaultFolder":"...","folderCount":1}]}
```

### `pack`
```json
{"ok":true,"packed":[{"mode":"images","series":"My Series","chapter":"01","outputPath":"...","pages":24,"hasCover":false,"bytes":10485760,"sha256":"..."}]}
```

### `upload --dry-run`
```json
{"ok":true,"dryRun":true,"chapters":[{"mode":"kannimy","series":"My Series","chapter":"01","outputFileName":"My Series Ch.01.cbz","needsPacking":true,"pages":25,"hasCover":true}]}
```

### `upload` / `resume` (single item)
```json
{"ok":true,"duplicate":false,"exitCode":0,"status":"accepted","uploadId":"...","finalPath":"...","sha256":"...","libraryId":1,"jobId":42,"jobStatus":"completed"}
```
*(When duplicate SHA-256 exists on server: `ok: true`, `duplicate: true`, `exitCode: 5`, `status: "duplicate"`, `finalPath: "..."`.)*

### `upload` (multiple chapters in one folder)
```json
{"ok":true,"exitCode":0,"results":[{...},{...}]}
```
- Stops at the first chapter with `ok: false` and sets top-level `exitCode` to that item's error code.
- If a chapter inside a multi-chapter batch is a duplicate, its element has `duplicate: true, exitCode: 5`, while top-level `exitCode` remains `0` (inspect each entry in `results`).

---

## 7. Exit Codes & Server Limits

| Exit Code | Meaning | Agent Action |
| :---: | :--- | :--- |
| `0` | Success | Proceed |
| `1` | Runtime, network, packing, server `5xx`, or scan failure | Inspect `error`; if `uploadId` is present, retry with `resume` |
| `2` | Bad arguments, missing flags, URL policy error (`http://` on non-localhost), or unsupported/missing input | Fix arguments/input and retry |
| `3` | Auth or permission error (`401`, `403`, not logged in, missing `Upload` role) | Stop and ask user to run `auth login` (or check `Upload` role / `COMI_INGEST_KEY`) |
| `4` | Rejected or conflict (`400`, `409`, `413`, `422`, `503`, `507`, `maxFileBytes`) | On `409 conflict`, confirm before retrying with `--overwrite` |
| `5` | Duplicate SHA-256 already exists on server (`ok: true, duplicate: true`) | Treat as idempotent success — **do not** fail or retry |
| `10` | Update available *(only with `update --check --exit-code`)* | Run `comiread-cli update --yes` (or download manually) |

**Default server ingest limits** (always prefer live values from `comiread-cli capabilities --json`):
- Extensions: `.cbz`, `.zip`, `.epub`, `.pdf`
- Session TTL: `24h` · Max chunk: `25 MiB` · Max file: `512 MiB` · Min free disk floor: `3 GiB`
- Archive safety caps: `10,000` entries, `2 GiB` total uncompressed, `128 MiB` single entry
- Per-chunk integrity: `X-Chunk-Sha256` with up to 3 retries and exponential backoff (no retry on `400/401/403/404/413`).

---

## 8. GUI Quick Notes & Uninstall

- Launch `comiread-gui` (or via Start Menu → **Comi Read**). The current version (`v0.4.2`) is displayed in the bottom-right status bar alongside **Kiểm tra cập nhật** (silent background check every `24h`, manual button always bypasses cache). When a new release is detected, an update banner and **Cập nhật ngay** button appear right on the login screen (no sign-in required) and inside the workspace. Closing the window hides it to the **system tray**; use the tray menu → **Thoát hẳn** to exit completely.
- Uninstalling via Windows *Installed apps* removes the install directory, shortcuts, and the exact `PATH` entry while **preserving** saved credentials in Windows Credential Manager and INI config so upgrades never force re-login.
- Upgrading runs seamlessly in-place; if `comiread-gui.exe` is running in the tray, Setup prompts to close it cleanly.

## 9. Common Troubleshooting

- **`'comiread-cli' is not recognized`:** Open a *new* terminal / restart the AI agent after Setup finishes, or verify `{installDir}` is listed in `$env:PATH`.
- **`HTTPS is required for non-localhost server URLs`:** Use `https://` for remote servers; `http://` only works for `localhost`, `127.0.0.1`, or `::1`.
- **`upload --dry-run` complains about missing `--server`:** Pass `--server https://<server-url>` or configure it once with `config set --server ...` (no login needed for `--dry-run`).
- **Missing DLL error:** Never copy `comiread-cli.exe` out of this folder alone; run it from the full `onedir` directory.
