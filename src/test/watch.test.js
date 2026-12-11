import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createRestartScheduler, shouldWatch } from '../watch.js';

function clock() {
  let time = 0;
  let sequence = 0;
  const timers = new Map();
  return {
    now: () => time,
    schedule(fn, delay) { const id = ++sequence; timers.set(id, { fn, at: time + delay }); return id; },
    cancel(id) { timers.delete(id); },
    async advance(to) {
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > to) break;
        timers.delete(next[0]);
        time = next[1].at;
        await next[1].fn();
      }
      time = Math.max(time, to);
    },
  };
}

test('debounces bursts and limits restarts to one every ten seconds', async () => {
  const timer = clock();
  const starts = [];
  const scheduler = createRestartScheduler(() => starts.push(timer.now()), timer);
  scheduler.changed();
  await timer.advance(9999);
  scheduler.changed();
  await timer.advance(10498);
  assert.deepEqual(starts, []);
  await timer.advance(10499);
  assert.deepEqual(starts, [10499]);
  await timer.advance(10500);
  scheduler.changed();
  await timer.advance(20498);
  assert.deepEqual(starts, [10499]);
  await timer.advance(20499);
  assert.deepEqual(starts, [10499, 20499]);
  await timer.advance(40000);
  scheduler.changed();
  await timer.advance(40499);
  assert.equal(starts.length, 2);
  await timer.advance(40500);
  assert.equal(starts.length, 3);
  scheduler.changed();
  scheduler.close();
  await timer.advance(60000);
  assert.equal(starts.length, 3);
});

test('queues changes during a restart without overlapping or losing the last change', async () => {
  const timer = clock();
  const starts = [];
  const scheduler = createRestartScheduler(async () => {
    starts.push(timer.now());
    if (starts.length === 1) {
      scheduler.changed();
      await timer.advance(15000);
      scheduler.changed();
    }
  }, timer);
  scheduler.changed();
  await timer.advance(10000);
  await timer.advance(24999);
  assert.deepEqual(starts, [10000]);
  await timer.advance(25000);
  assert.deepEqual(starts, [10000, 25000]);
  scheduler.close();
});

test('watches project files but ignores runtime output, databases and logs anywhere', () => {
  for (const path of ['src/server.js', 'src/watch.js', 'public/index.html', 'package.json', 'README.md', 'CLAUDE.md', 'openapi.json']) {
    assert.equal(shouldWatch(path), true, path);
  }
  for (const path of [null, '.git/index', 'node_modules/pkg/index.js', 'data', 'data/requests.jsonl',
    'exports/result/INDEX.md', 'archived-exports/snapshot.json', 'images/picture.png',
    'custom/board.sqlite', 'custom/board.sqlite-wal', 'custom/board.sqlite-shm', 'custom/board.db-journal',
    'custom/BOARD.SQLITE3', 'custom/server.log', 'custom/server.log.1', 'custom/requests.jsonl.2',
    'custom\\board.db-wal', 'editor.tmp', 'editor.swp']) {
    assert.equal(shouldWatch(path), false, String(path));
  }
});

test('watcher refuses an occupied port and exits with a clear stderr message', { timeout: 15000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'atool-watch-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const source = fileURLToPath(new URL('../', import.meta.url));
  await mkdir(join(folder, 'src'));
  await writeFile(join(folder, 'package.json'), '{"type":"module"}');
  for (const name of await readdir(source)) {
    if (name.endsWith('.js')) await copyFile(join(source, name), join(folder, 'src', name));
  }
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  t.after(() => new Promise(resolve => occupied.close(resolve)));
  const port = occupied.address().port;
  const child = spawn(process.execPath, [join(folder, 'src/watch.js')], {
    cwd: folder, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', data => { stderr += data; });
  child.stdout.on('data', data => { stdout += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 1);
  assert.ok(stderr.includes(`port ${port} is already in use`), stderr);
  assert.ok(!stdout.includes('Atool is running'), stdout);
  assert.equal(occupied.listening, true);
});
