const fs = require('fs');
const path = require('path');

function loadEnvFile(filePath) {
  const env = {};
  if (!fs.existsSync(filePath)) return env;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
}

const envFromDisk = loadEnvFile('/srv/comi-read/config/.env');

module.exports = {
  apps: [
    {
      name: 'comi-read',
      cwd: path.resolve('/srv/comi-read/current/server-nest'),
      script: 'dist/main.js',
      interpreter: '/opt/node22/bin/node',
      exec_mode: 'fork',
      instances: 1,
      max_memory_restart: '512M',
      autorestart: true,
      out_file: '/srv/comi-read/config/logs/pm2-out.log',
      error_file: '/srv/comi-read/config/logs/pm2-error.log',
      merge_logs: true,
      time: true,
      env: {
        ...envFromDisk,
        NODE_ENV: envFromDisk.NODE_ENV || 'production',
      },
    },
  ],
};
