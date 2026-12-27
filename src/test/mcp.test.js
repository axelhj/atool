import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server.js';
import { openStore } from '../storage.js';

const entry = fileURLToPath(new URL('../mcp.js', import.meta.url));

test('MCP help prints local launch instructions without starting the server', () => {
  for (const flag of ['--help', '-h']) {
    const help = execFileSync(process.execPath, [entry, flag], {
      encoding: 'utf8', env: { ...process.env, PORT: 'invalid' },
    });
    assert.match(help, /npm run --silent mcp:launch/);
    assert.match(help, /npm start/);
    assert.ok(help.includes(JSON.stringify(entry)));
  }
});

test('stdio MCP client can invoke every /ext operation against an isolated board', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'atool-mcp-'));
  const database = join(dir, 'board.sqlite');
  const store = openStore(database);
  const cardTitle = 'Fish & Chips #1';
  const id = store.saveCard({ title: cardTitle, text: 'test', type: 'Plan' });
  const stageId = store.addToStage(4, [id]).id;
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQCJj2HwADgAH+wUW+mwAAAABJRU5ErkJggg==';
  const image = store.addImage(id, { name: 'test.png', data });
  store.close();
  const server = createApp({ database, exportRoot: join(dir, 'exports'),
    archiveRoot: join(dir, 'archive'), logFile: join(dir, 'log') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(process.execPath, [entry],
    { env: { ...process.env, PORT: String(server.address().port) } });
  t.after(async () => {
    child.stdin.end();
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let nextId = 0;
  async function rpc(method, params) {
    const id = ++nextId;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const result = JSON.parse((await lines.next()).value);
    assert.equal(result.id, id);
    assert.ok(!result.error);
    return result.result;
  }
  const call = (name, args) => rpc('tools/call', { name, arguments: args });
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.protocolVersion, '2025-06-18');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const { tools } = await rpc('tools/list');
  const contract = JSON.parse((await call('openapi')).content[0].text);
  assert.deepEqual(tools.map(tool => tool.name), Object.values(contract.paths).flatMap(methods => Object.values(methods).map(op => op.operationId)));
  const result = await call('exportStage', { stageId });
  const { exportId, contentHash } = JSON.parse(result.content[0].text);
  assert.match(contentHash, /^[a-f0-9]{64}$/);
  assert.match(result.content[1].text, /Fish &amp; Chips/);
  const search = await call('searchExport', { stageId, search: 'fish', filter: { cardType: ['Article'] } });
  assert.doesNotMatch(search.content[1].text, /<pre>/);
  for (const [tool, target] of [['stageImage', { stageId }], ['exportImage', { exportId }]]) {
    assert.deepEqual((await call(tool, { ...target, cardTitle, image })).content, [{ type: 'image', data, mimeType: 'image/png' }]);
  }
  for (const [tool, args] of [['createReport', {}], ['createStageReport', { stageId }], ['createExportReport', { exportId }]]) {
    const report = await call(tool, { ...args, description: 'Done' });
    assert.equal(JSON.parse(report.content[0].text).stageId, tool === 'createReport' ? null : stageId);
  }
  assert.equal((await call('archiveExport', { exportId })).isError, false);
  assert.equal((await call('exportImage', { exportId, cardTitle, image })).isError, true);
  assert.equal((await call('archiveExport', { exportId: '../reports' })).isError, true);
});
