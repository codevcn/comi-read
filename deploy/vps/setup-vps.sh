#!/usr/bin/env bash
set -euo pipefail

# One-time idempotent setup for Comi Read on Ubuntu 24.04 x86_64 VPS
# - Installs Node.js 22 LTS side-by-side at /opt/node22 (leaves system Node 20 untouched)
# - Creates persistent directories under /srv/comi-read
# - Creates /srv/comi-read/config/.env (0600) with scoped INGEST_API_KEY if missing
# - Installs cloudflared binary for Quick Tunnel testing

NODE_VERSION="${NODE_VERSION:-22.14.0}"
INSTALL_DIR="/srv/comi-read"
NODE_DIR="/opt/node22"
ENV_FILE="${INSTALL_DIR}/config/.env"

echo "[setup] Checking architecture..."
ARCH="$(uname -m)"
if [[ "$ARCH" != "x86_64" ]]; then
  echo "[setup] Unsupported arch: $ARCH (expected x86_64)" >&2
  exit 1
fi

echo "[setup] Installing Node.js v${NODE_VERSION} side-by-side at ${NODE_DIR}..."
if [[ ! -x "${NODE_DIR}/bin/node" ]] || [[ "$("${NODE_DIR}/bin/node" -v)" != "v${NODE_VERSION}" ]]; then
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  TARBALL="node-v${NODE_VERSION}-linux-x64.tar.xz"
  BASE_URL="https://nodejs.org/dist/v${NODE_VERSION}"
  curl -fsSL "${BASE_URL}/${TARBALL}" -o "${TMP_DIR}/${TARBALL}"
  curl -fsSL "${BASE_URL}/SHASUMS256.txt" -o "${TMP_DIR}/SHASUMS256.txt"
  (cd "$TMP_DIR" && grep " ${TARBALL}$" SHASUMS256.txt | sha256sum -c -)
  sudo rm -rf "${NODE_DIR}.tmp"
  sudo mkdir -p "${NODE_DIR}.tmp"
  sudo tar -xJf "${TMP_DIR}/${TARBALL}" -C "${NODE_DIR}.tmp" --strip-components=1
  sudo rm -rf "${NODE_DIR}"
  sudo mv "${NODE_DIR}.tmp" "${NODE_DIR}"
fi
echo "[setup] Side-by-side Node version: $("${NODE_DIR}/bin/node" -v)"
echo "[setup] System Node remains: $(node -v)"

echo "[setup] Preparing persistent directories under ${INSTALL_DIR}..."
sudo mkdir -p \
  "${INSTALL_DIR}/config/covers" \
  "${INSTALL_DIR}/config/bookmarks" \
  "${INSTALL_DIR}/config/cache" \
  "${INSTALL_DIR}/config/backups" \
  "${INSTALL_DIR}/config/temp" \
  "${INSTALL_DIR}/config/logs" \
  "${INSTALL_DIR}/config/themes" \
  "${INSTALL_DIR}/config/fonts" \
  "${INSTALL_DIR}/libraries/manga" \
  "${INSTALL_DIR}/staging" \
  "${INSTALL_DIR}/releases"
sudo chown -R "$(id -un):$(id -gn)" "${INSTALL_DIR}"

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "[setup] Creating ${ENV_FILE} (mode 0600)..."
  INGEST_KEY="$(openssl rand -hex 24)"
  JWT_SEC="$(openssl rand -base64 48 | tr -d '\n')"
  cat > "${ENV_FILE}" <<EOF
NODE_ENV=production
PORT=5000
IP_ADDRESSES=127.0.0.1
ENABLE_SWAGGER=false
COMI_CONFIG_DIR=${INSTALL_DIR}/config
COMI_WWWROOT_DIR=${INSTALL_DIR}/current/UI/Web/dist/browser
COMI_LIBRARIES_ROOT=${INSTALL_DIR}/libraries
COMI_INGEST_STAGING_DIR=${INSTALL_DIR}/staging
JWT_SECRET=${JWT_SEC}
INGEST_API_KEY=${INGEST_KEY}
INGEST_MIN_FREE_BYTES=3221225472
INGEST_MAX_CHUNK_BYTES=26214400
INGEST_MAX_FILE_BYTES=536870912
EOF
  chmod 600 "${ENV_FILE}"
  echo "[setup] Generated new INGEST_API_KEY inside ${ENV_FILE} (not printed for security)."
else
  chmod 600 "${ENV_FILE}"
  echo "[setup] Keeping existing ${ENV_FILE}."
fi

echo "[setup] Installing cloudflared if missing..."
if ! command -v cloudflared >/dev/null 2>&1; then
  TMP_CF="$(mktemp -d)"
  curl -fsSL "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64.deb" -o "${TMP_CF}/cloudflared.deb"
  sudo dpkg -i "${TMP_CF}/cloudflared.deb"
  rm -rf "${TMP_CF}"
fi
echo "[setup] cloudflared version: $(cloudflared --version)"

echo "[setup] Writing tunnel helper ${INSTALL_DIR}/start-tunnel.sh..."
cat > "${INSTALL_DIR}/start-tunnel.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
mkdir -p /srv/comi-read/config/logs
exec cloudflared tunnel --no-autoupdate --url http://127.0.0.1:5000
EOF
chmod +x "${INSTALL_DIR}/start-tunnel.sh"

echo "[setup] Complete!"
