import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const serverFile = fileURLToPath(new URL('./server.js', import.meta.url));
const ignoredDirectories = new Set(['.git', 'node_modules', 'data', 'exports', 'images', 'archived-exports']);

export function shouldWatch(filename) {
  if (!filename) return false;
  const parts = String(filename).replaceAll('\\', '/').split('/');
  return !parts.some(part => ignoredDirectories.has(part)) &&
    !/\.(?:sqlite(?:3)?|db)(?:-(?:wal|shm|journal))?$/i.test(parts.at(-1)) &&
    !/\.(?:(?:log|jsonl)(?:\.\d+)?|tmp|swp)$/i.test(parts.at(-1));
}

export function createRestartScheduler(restart, {
  now = Date.now, schedule = setTimeout, cancel = clearTimeout,
  interval = 10_000, debounce = 500,
} = {}) {
  let lastRestart = now();
  let lastChange = lastRestart;
  let timer;
  let running = false;
  let pending = false;
  let closed = false;
  function arm() {
    if (closed || running || !pending) return;
    cancel(timer);
    timer = schedule(async () => {
      pending = false;
      running = true;
      try { await restart(); }
      finally {
        lastRestart = now();
        running = false;
        arm();
      }
    }, Math.max(0, lastChange + debounce - now(), lastRestart + interval - now()));
  }
  return {
    changed() { pending = true; lastChange = now(); arm(); },
    close() { closed = true; pending = false; cancel(timer); },
  };
}

export function watchServer(args = process.argv.slice(2)) {
  let child;
  let watcher;
  let shuttingDown = false;
  let restarting = false;
  let scheduler;

  function launch() {
    child = spawn(process.execPath, [serverFile, ...args], { cwd: root, stdio: 'inherit', windowsHide: true });
    child.once('error', error => {
      console.error('Cannot start Atool:', error.message);
      void shutdown(1);
    });
    child.once('exit', (code, signal) => {
      if (!shuttingDown && !restarting) {
        console.error(`Atool server stopped (${signal ?? code}); watcher exiting.`);
        void shutdown(code || 1);
      }
    });
  }
  async function stopChild() {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    const stoppingChild = child;
    await new Promise(resolve => {
      const force = setTimeout(() => stoppingChild.kill('SIGKILL'), 5000);
      stoppingChild.once('exit', () => { clearTimeout(force); resolve(); });
      stoppingChild.kill('SIGTERM');
    });
  }
  async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    scheduler?.close();
    watcher?.close();
    await stopChild();
    process.exitCode = code;
  }
  scheduler = createRestartScheduler(async () => {
    restarting = true;
    try {
      await stopChild();
      if (!shuttingDown) {
        console.log('Project files changed; restarting Atool.');
        launch();
      }
    } finally { restarting = false; }
  });
  try {
    watcher = watch(root, { recursive: true }, (_event, filename) => {
      if (shouldWatch(filename)) scheduler.changed();
    });
    watcher.on('error', error => {
      console.error('Atool watcher failed:', error.message);
      void shutdown(1);
    });
    launch();
  } catch (error) {
    console.error('Cannot watch Atool:', error.message);
    void shutdown(1);
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void shutdown(); });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) watchServer();
