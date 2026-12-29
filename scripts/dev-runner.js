'use strict';

const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');

const rootDir = path.resolve(__dirname, '..');
const serverDir = path.join(rootDir, 'server-nest');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const READY_MESSAGE = '>>> server is running on http://localhost:5000';
const READY_PATTERN = /listening on http:\/\//i;

let child = null;
let readyPrinted = false;
let outputTail = '';
let isRestarting = false;
let isStopping = false;

function killTree(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null || !proc.pid) {
      resolve();
      return;
    }

    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    proc.once('exit', done);
    proc.once('close', done);

    if (isWin) {
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('exit', () => setTimeout(done, 150));
      killer.on('error', () => {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
        setTimeout(done, 150);
      });
    } else {
      try {
        process.kill(-proc.pid, 'SIGTERM');
      } catch {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      setTimeout(done, 300);
    }
  });
}

function handleOutput(stream, chunk) {
  stream.write(chunk);
  if (!readyPrinted) {
    outputTail = (outputTail + chunk.toString('utf8')).slice(-1024);
    if (READY_PATTERN.test(outputTail)) {
      readyPrinted = true;
      console.log('');
      console.log(READY_MESSAGE);
      console.log('[dev] Controls: press "r" to restart, "q" or Ctrl+C to stop.');
      console.log('');
    }
  }
}

function startServer() {
  if (isStopping) return;
  readyPrinted = false;
  outputTail = '';

  console.log('[dev] Starting Comi Read with "npm run dev" in server-nest...');
  if (isWin) {
    child = spawn('cmd.exe', ['/d', '/s', '/c', 'npm run dev'], {
      cwd: serverDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
  } else {
    child = spawn(npmCmd, ['run', 'dev'], {
      cwd: serverDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: { ...process.env },
    });
  }

  const current = child;
  current.stdout.on('data', (chunk) => handleOutput(process.stdout, chunk));
  current.stderr.on('data', (chunk) => handleOutput(process.stderr, chunk));

  current.on('error', (err) => {
    console.error('[dev] Failed to start server:', err.message);
  });

  current.on('exit', (code) => {
    if (current === child) {
      child = null;
    }
    if (isRestarting || isStopping) return;
    console.log(`[dev] Server exited with code ${code ?? 0}. Press "r" to restart or "q" to quit.`);
  });
}

async function restartServer() {
  if (isRestarting || isStopping) return;
  isRestarting = true;
  console.log('\n[dev] Restarting server...');
  if (child) {
    await killTree(child);
    child = null;
  }
  isRestarting = false;
  startServer();
}

async function stopAndExit(exitCode = 0) {
  if (isStopping) return;
  isStopping = true;
  console.log('\n[dev] Stopping server...');
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
    try {
      process.stdin.setRawMode(false);
    } catch {
      // ignore
    }
  }
  process.stdin.pause();
  if (child) {
    await killTree(child);
    child = null;
  }
  console.log('[dev] Server stopped.');
  process.exit(exitCode);
}

// Keyboard controls
if (process.stdin.isTTY) {
  readline.emitKeypressEvents(process.stdin);
  if (typeof process.stdin.setRawMode === 'function') {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.on('keypress', (_str, key) => {
    if (!key) return;
    if (key.ctrl && key.name === 'c') {
      void stopAndExit(0);
      return;
    }
    if (key.name === 'q') {
      void stopAndExit(0);
      return;
    }
    if (key.name === 'r') {
      void restartServer();
    }
  });
} else {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const cmd = line.trim().toLowerCase();
    if (cmd === 'q') void stopAndExit(0);
    else if (cmd === 'r') void restartServer();
  });
}

process.on('SIGINT', () => void stopAndExit(0));
process.on('SIGTERM', () => void stopAndExit(0));

startServer();
