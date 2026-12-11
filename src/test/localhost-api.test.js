import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../storage.js';
import { createLocalhostApi } from '../localhost-api.js';

test('dedicated exports preserve snapshots, invalidate hashes, filter and archive independently', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'atool-api-'));
  const options = { database: join(directory, 'db.sqlite'), exportRoot: join(directory, 'exports'),
    archiveRoot: join(directory, 'archived-exports'), logFile: join(directory, 'requests.jsonl') };
  const store = openStore(options.database);
  t.after(() => store.close());
  const first = store.saveCard({ type: 'Article', title: 'Alpha & beta', text: 'running delta </pre><script>bad</script>' });
  const second = store.saveCard({ type: 'Issue', title: 'Gamma', text: 'delta' });
  const stage = store.addToStage(null, [first, second]).id;
  // This storage helper accepts already-validated bytes and lets the test assert exact byte preservation.
  const bytes = Buffer.from('snapshot image bytes');
  store.backfillLinkedImage(first, 'test.png', bytes);
  let server;
  async function start() {
    server = createLocalhostApi(options);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return 'http://127.0.0.1:' + server.address().port;
  }
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(async () => { if (server.listening) await stop(); });
  let origin = await start();
  assert.equal((await fetch(origin + '/exports')).status, 400);
  assert.equal((await fetch(origin + '/exports?stageId=999')).status, 404);
  const a = await fetch(origin + '/exports?stageId=' + stage);
  assert.equal(a.status, 201);
  const id = a.headers.get('x-export-id'), hash = a.headers.get('x-content-hash');
  const html = await a.text();
  assert.equal((html.match(/<pre>/g) ?? []).length, 2);
  assert.ok(html.includes('&lt;/pre&gt;&lt;script&gt;'));
  const imagePath = html.match(/http:\/\/[^)]+\/images\?[^)]+/)[0].replaceAll('&amp;', '&');
  assert.deepEqual(Buffer.from(await (await fetch(imagePath)).arrayBuffer()), bytes);
  const b = await fetch(origin + '/exports?stageId=' + stage);
  assert.notEqual(b.headers.get('x-export-id'), id);
  assert.equal(b.headers.get('x-content-hash'), hash);
  const search = data => fetch(origin + '/exports/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stageId: stage, ...data }) });
  const filtered = await search({ search: 'ALP del', anySearch: 'missing RUN', filter: { cardType: ['Article'] } });
  assert.equal((await filtered.text()).match(/<pre>/g).length, 1);
  const empty = await search({ search: 'missing' });
  assert.ok(!(await empty.text()).includes('<pre>'));
  for (const [input, pointer] of [
    [{ filter: null }, '#/filter'],
    [{ filter: { cardType: 'Article' } }, '#/filter/cardType'],
    [{ filter: { cardType: ['unknown'] } }, '#/filter/cardType/0'],
    [{ search: 3 }, '#/search'],
    [{ anySearch: [] }, '#/anySearch'],
  ]) {
    const response = await search(input);
    assert.equal(response.status, 422);
    assert.equal(response.headers.get('content-type'), 'application/problem+json');
    const problem = await response.json();
    assert.equal(problem.status, 422);
    assert.ok(problem.errors.some(error => error.pointer === pointer));
  }
  store.renameCard(first, 'Changed');
  const changed = await fetch(origin + '/exports?stageId=' + stage);
  assert.notEqual(changed.headers.get('x-content-hash'), hash);
  assert.equal((await fetch(imagePath)).status, 200);
  await stop();
  origin = await start();
  const oldImage = origin + new URL(imagePath).pathname + new URL(imagePath).search;
  assert.equal((await fetch(oldImage)).status, 200);
  assert.equal((await fetch(origin + '/exports/' + id, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(oldImage)).status, 404);
  assert.ok(existsSync(join(options.archiveRoot, id + '.json')));
  assert.ok(existsSync(join(options.exportRoot, b.headers.get('x-export-id') + '.json')));
  const log = readFileSync(options.logFile, 'utf8');
  assert.ok(log.includes('anySearch'));
  assert.ok(!log.includes('snapshot image bytes'));
  assert.ok(!log.includes(hash));
  assert.equal((await fetch(origin + '/api/state')).status, 404);
  assert.equal((await fetch(origin + '/openapi.json')).status, 200);
});

test('reports accept text and JSON, validate targets, and create cards atomically', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'atool-reports-'));
  const options = { database: join(directory, 'db.sqlite'), exportRoot: join(directory, 'exports'),
    archiveRoot: join(directory, 'archive'), logFile: join(directory, 'requests.jsonl') };
  const store = openStore(options.database);
  const seed = store.saveCard({ type: 'Plan', title: 'Release', text: 'Original' });
  const stageId = store.addToStage(null, [seed]).id;
  const otherStage = store.addToStage(null, [seed]).id;
  const server = createLocalhostApi(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, type = 'application/json') => fetch(origin + path, { method: 'POST', headers: { 'Content-Type': type }, body: type === 'application/json' && typeof body !== 'string' ? JSON.stringify(body) : body });
  const staging = await post('/reports', 'First report', 'text/plain');
  assert.equal(staging.status, 201);
  const staged = await staging.json();
  assert.equal(staged.title, 'Summary: # Work report');
  assert.equal(staged.type, 'Article');
  assert.equal(staged.stageId, null);
  const duplicate = await (await post('/reports', { description: 'Second report' })).json();
  assert.equal(duplicate.title, 'Summary: # Work report (2)');
  const stageReport = await (await post('/stages/' + stageId + '/reports', '# Notes\n\nDone', 'text/plain')).json();
  assert.equal(stageReport.stageId, stageId);
  const exported = await fetch(origin + '/exports?stageId=' + stageId);
  const exportId = exported.headers.get('x-export-id');
  // Simulate an export saved before the stage rename.
  const legacyFile = join(options.exportRoot, exportId + '.json');
  const legacyExport = JSON.parse(readFileSync(legacyFile, 'utf8'));
  legacyExport.chunkId = legacyExport.stageId;
  delete legacyExport.stageId;
  writeFileSync(legacyFile, JSON.stringify(legacyExport));
  const snapshotBefore = readFileSync(join(options.exportRoot, exportId + '.json'), 'utf8');
  const exportReport = await (await post('/stages/export/' + exportId + '/reports', { description: 'Finished', title: 'My report' })).json();
  assert.equal(exportReport.stageId, stageId);
  assert.equal(exportReport.exportId, exportId);
  assert.equal(exportReport.title, 'My report');
  const routedByBody = await post('/reports', { description: 'Body target', exportId, stagedId: stageId });
  assert.equal(routedByBody.status, 201);
  const snapshot = store.snapshot();
  const card = snapshot.cards.find(card => card.id === exportReport.id);
  assert.equal(card.text, 'Finished\n\n---\nStage ID: ' + stageId + '\nExport ID: ' + exportId);
  assert.equal(card.cell, null);
  assert.ok(snapshot.stages.find(stage => stage.id === stageId).cardIds.includes(card.id));
  assert.ok(!snapshot.stages.some(stage => stage.cardIds.includes(staged.id)));
  assert.equal(readFileSync(join(options.exportRoot, exportId + '.json'), 'utf8'), snapshotBefore);
  const count = snapshot.cards.length;
  assert.equal((await post('/exports/' + exportId + '/reports', 'Old route', 'text/plain')).status, 404);
  for (const [path, body, status, pointer, type = 'application/json'] of [
    ['/reports', {}, 422, '#/description'],
    ['/reports', { description: '' }, 422, '#/description'],
    ['/reports', { description: 5 }, 422, '#/description'],
    ['/reports', { description: 'ok', title: ' bad ' }, 422, '#/title'],
    ['/reports', { description: 'ok', exportId: 7 }, 422, '#/exportId'],
    ['/reports', { description: 'ok', stageId: '1' }, 422, '#/stageId'],
    ['/reports', { description: 'ok', stageId: 9999 }, 404, '#/stageId'],
    ['/reports', { description: 'ok', unexpected: true }, 422, '#/unexpected'],
    ['/reports', { description: 'x'.repeat(200001) }, 422, '#/description'],
    ['/reports', '{', 400, '#'],
    ['/reports', '', 400, '#'],
    ['/reports', '  ', 422, '#/description', 'text/plain'],
    ['/reports', 'hello', 415, '#', 'text/html'],
    ['/stages/export/123/reports', { description: 'ok' }, 422, '#/exportId'],
    ['/stages/export/' + exportId + '/reports', { description: 'ok', stageId: otherStage }, 422, '#/stageId'],
    ['/stages/' + stageId + '/reports', { description: 'ok', stageId: otherStage }, 422, '#/stageId'],
    ['/reports', { description: 'ok', exportId, stageId: otherStage }, 422, '#/stageId'],
  ]) {
    const response = await post(path, body, type);
    assert.equal(response.status, status, JSON.stringify(body).slice(0, 100));
    assert.equal(response.headers.get('content-type'), 'application/problem+json');
    const problem = await response.json();
    assert.equal(problem.status, status);
    assert.ok(problem.errors.some(error => error.pointer === pointer));
    assert.ok(problem.detail);
  }
  assert.equal(store.snapshot().cards.length, count);
  await fetch(origin + '/exports/' + exportId, { method: 'DELETE' });
  assert.equal((await post('/stages/export/' + exportId + '/reports', 'Deleted target', 'text/plain')).status, 404);
  assert.equal(store.snapshot().cards.length, count);
});
