import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApp } from '../server.js';
import { CARD_TYPES, parseMarkdown } from '../markdown.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQCJj2HwADgAH+wUW+mwAAAABJRU5ErkJggg==';

async function fixture(t, prepare, picker) {
  const folder = await mkdtemp(join(tmpdir(), 'atool-test-'));
  const config = {
    picker,
    database: join(folder, 'cards.sqlite'),
    exportRoot: join(folder, 'exports'),
    imageDirectory: join(folder, 'images'),
    archiveRoot: join(folder, 'archived-exports'),
    logFile: join(folder, 'requests.jsonl'),
  };
  let server;
  let base;
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  async function start() {
    server = createApp(config);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  t.after(async () => {
    await stop();
    await rm(folder, { recursive: true, force: true });
  });
  await prepare?.(config.database);
  await start();
  async function raw(path, options) {
    return fetch(base + path, options);
  }
  async function request(path, { method = 'GET', body, expected = 200 } = {}) {
    const response = await raw('/api/' + path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  return { request, raw, folder, database: config.database, imageDirectory: config.imageDirectory, restart: async () => { await stop(); await start(); } };
}

const seedNames = ['Plan', 'Plan Step', 'Policy', 'Issue', 'Article'].map(type => 'Example ' + type + '.md');

test('serves a separate board API contract with only frontend endpoints', async t => {
  const { raw } = await fixture(t);
  const response = await raw('/api/openapi.json');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/json/);
  const contract = await response.json();
  assert.equal(contract.openapi, '3.1.0');
  assert.equal(Object.keys(contract.paths).length, 22);
  assert.ok(Object.keys(contract.paths).every(path => path.startsWith('/api/')));
  assert.ok(contract.paths['/api/cards/{id}'].patch);
  assert.ok(contract.paths['/api/stages'].post);
  assert.ok(contract.paths['/api/export-folder'].post);
  assert.ok(!contract.paths['/exports']);
});

test('serves app assets, imports examples and records a mixed batch receipt', async t => {
  const { request, raw, restart } = await fixture(t);
  for (const [path, content] of [
    ['/', '5-column by 6-row card board'], ['/graph', '<svg id="graph"'], ['/vendor/svg-graph.js', 'layoutGraph'],
    ['/styles.css', 'grid-template-rows: repeat(var(--board-rows), minmax(var(--cell-height), auto))'],
    ['/board.js', 'renderBoard'], ['/graph.js', 'mountViewport'],
  ]) {
    const response = await raw(path);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).includes(content));
  }

  const examples = await Promise.all(seedNames.map(async name => ({ name,
    text: await readFile(new URL('../../' + name, import.meta.url), 'utf8') })));
  const files = examples.concat([
    { name: 'bad.md', text: '# Something Else\n---\n' },
    { name: 'missing.md', text: '# Plan Missing\n- Related item: Absent subordinate has\n---\n' },
    { name: 'chain.md', text: '# Plan Chain\n- Related item: Missing subordinate has\n---\n' },
    { name: 'not-markdown.txt', text: examples[0].text },
    { name: 'unreadable.md', error: 'decode' },
  ]);
  const receipt = await request('import', { method: 'POST', body: { files } });
  assert.equal(receipt.entries.filter(row => row.cardId).length, 5);
  assert.equal(receipt.entries.filter(row => row.error).length, 5);
  assert.match(receipt.entries[7].error, /Missing.*missing or rejected/);
  await restart();
  const state = await request('state');
  assert.deepEqual(state.receipt, receipt);
  assert.deepEqual(state.cards.map(card => card.type), CARD_TYPES);
  assert.ok(state.cards.every(card => card.cell === null && card.position === null));
  assert.equal(state.relations.length, 5);
  const download = await raw('/api/receipt');
  assert.equal(download.headers.get('content-disposition'), 'attachment; filename="RECEIPT.md"');
  assert.match(await download.text(), /## Accepted \(5\)[\s\S]+## Rejected \(5\)/);
});

test('copies and attaches relative PNG links during Markdown import', async t => {
  const { request, raw, imageDirectory } = await fixture(t);
  const upload = data => request('import-image', { method: 'POST', body: { data }, expected: 201 });
  const { hash } = await upload(png);
  assert.equal((await upload(png)).hash, hash);
  await assert.rejects(readdir(imageDirectory), { code: 'ENOENT' });
  const link = '../pictures/sample image.PNG';
  const text = '# Plan Image card\n---\n![Preview](<../pictures/sample image.PNG>)\n[Same](../pictures/sample%20image.PNG)\n![Reference][preview]\n\n[preview]: ../pictures/sample%20image.PNG';
  const { entries } = await request('import', { method: 'POST', body: { files: [
    { name: 'image.md', text, images: { [link]: hash } },
    { name: 'missing.md', text: '# Plan Missing PNG\n---\n[Missing](missing.png)' },
  ] } });
  assert.ok(entries[0].cardId);
  assert.match(entries[1].error, /Linked PNG.*missing/);
  const { cards, images } = await request('state');
  assert.equal(cards.length, 1);
  assert.equal(images.length, 1);
  assert.equal(images[0].card_id, entries[0].cardId);
  assert.equal(images[0].name, 'sample image.PNG');
  const bytes = Buffer.from(png, 'base64');
  assert.deepEqual(await readFile(join(imageDirectory, hash + '.png')), bytes);
  assert.deepEqual(Buffer.from(await (await raw('/api/images/' + images[0].id)).arrayBuffer()), bytes);
  await request('cards/' + cards[0].id + '/selection', { method: 'POST', body: { selected: true } });
  const { folder } = await request('export', { method: 'POST', body: {}, expected: 201 });
  const names = await readdir(folder);
  const asset = names.find(name => name.endsWith('.png'));
  assert.deepEqual(names.sort(), ['INDEX.md', 'image-card.md', 'image-card.png']);
  const markdown = parseMarkdown(await readFile(join(folder, 'image-card.md'), 'utf8'));
  assert.equal(markdown.text, '![Preview](<./' + asset + '>)\n[Same](./' + asset +
    ')\n![Reference][preview]\n\n[preview]: ./' + asset);
  assert.deepEqual(await readFile(join(folder, asset)), bytes);
});

test('exports colliding titles and multiple attachments without overwriting files or the index', async t => {
  const { request } = await fixture(t);
  await request('import', { method: 'POST', body: { files: ['Index', 'Same name', 'Same-name'].map(title => ({
    name: title + '.md', text: '# Article ' + title + '\n---\nContent',
  })) } });
  const { cards } = await request('state');
  for (const card of cards) {
    await request('cards/' + card.id + '/selection', { method: 'POST', body: { selected: true } });
    await request('cards/' + card.id + '/images', { method: 'POST', body: { name: 'picture.png', data: png }, expected: 201 });
  }
  await request('cards/' + cards[1].id + '/images', {
    method: 'POST', body: { name: 'another.png', data: png }, expected: 201,
  });
  const { folder } = await request('export', { method: 'POST', body: {}, expected: 201 });
  const names = await readdir(folder);
  assert.equal(names.length, 8);
  assert.ok(names.includes('index-2.md'));
  assert.ok(names.includes('same-name.md'));
  assert.ok(names.includes('same-name-2.md'));
  assert.ok(names.includes('same-name-3.png'));
  for (const filename of names.filter(name => name !== 'INDEX.md' && name.endsWith('.md'))) {
    const card = parseMarkdown(await readFile(join(folder, filename), 'utf8'));
    const paths = [...card.text.matchAll(/\]\(\.\/([^)]+)\)/g)].map(match => match[1]);
    assert.equal(paths.length, card.title === cards[1].title ? 2 : 1);
    for (const path of paths) assert.deepEqual(await readFile(join(folder, path)), Buffer.from(png, 'base64'));
  }
});

test('persists shared stage membership without moving or copying cards and validates changes atomically', async t => {
  const { request, restart, raw } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const a = (await post('cards/quick-add', {}, 201)).id;
  const b = (await post('cards/quick-add', {}, 201)).id;
  await post('cards/' + a + '/move', { cell: 8 });
  await post('cards/selection', { ids: [a, b], mode: 'replace' });
  assert.deepEqual(await post('stages', { stageId: null }, 201), { id: 1, count: 2 });
  assert.deepEqual(await post('stages', { stageId: null, ids: [a] }, 201), { id: 2, count: 1 });
  assert.deepEqual(await post('stages', { stageId: 2, ids: [b, a, b] }), { id: 2, count: 1 });
  await request('cards/' + a + '/title', { method: 'PATCH', body: { title: 'Shared card' } });
  await restart();
  let state = await request('state');
  assert.deepEqual(state.stages, [{ id: 1, cardIds: [b, a], selectedCardIds: [] }, { id: 2, cardIds: [a, b], selectedCardIds: [] }]);
  assert.equal(state.cards.length, 2);
  assert.equal(state.cards.find(card => card.id === a).cell, 8);
  assert.equal(state.cards.find(card => card.id === a).title, 'Shared card');
  await post('stages', { stageId: null, ids: [a, 99999] }, 404);
  assert.deepEqual(await post('stages', { stageId: 4, ids: [a] }), { id: 4, count: 1 });
  await post('stages', { stageId: '1', ids: [a] }, 400);
  await post('stages', { ids: [a] }, 400);
  await post('stages', { stageId: null, ids: [] }, 400);
  await post('cards/' + a + '/archive', { archived: true });
  await post('stages', { stageId: 1, ids: [a] }, 404);
  await post('cards/' + a + '/archive', { archived: false });
  state = await request('state');
  assert.deepEqual(state.stages, [{ id: 1, cardIds: [b, a], selectedCardIds: [] }, { id: 2, cardIds: [a, b], selectedCardIds: [] },
    { id: 4, cardIds: [a], selectedCardIds: [] }]);
  assert.equal((await raw('/render-markdown.js')).status, 200);
});

test('upgrades stage storage and persists independent selections with bulk actions deduplicated', async t => {
  const { request, restart } = await fixture(t, database => {
    const db = new DatabaseSync(database);
    db.exec(`CREATE TABLE stages (id INTEGER PRIMARY KEY AUTOINCREMENT) STRICT;
      CREATE TABLE stage_cards (
        stage_id INTEGER NOT NULL REFERENCES stages(id),
        card_id INTEGER NOT NULL REFERENCES cards(id),
        position INTEGER NOT NULL,
        PRIMARY KEY (stage_id, card_id)
      ) STRICT;
      INSERT INTO stages DEFAULT VALUES;`);
    db.close();
  });
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const a = (await post('cards/quick-add', {}, 201)).id;
  const b = (await post('cards/quick-add', {}, 201)).id;
  await post('stages', { stageId: 1, ids: [a, b] });
  await post('stages', { stageId: null, ids: [a] }, 201);
  const select = (stageId, ids, mode = 'replace', expected = 200) => post('cards/selection', { stageId, ids, mode }, expected);
  await select(null, [a]);
  let state = await request('state');
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[], []]);
  await select(1, [a]);
  await select(null, []);
  await restart();
  state = await request('state');
  assert.ok(state.cards.every(card => !card.selected));
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[a], []]);
  await select(2, [a]);
  await select(1, [b], 'add');
  await select(1, [a], 'remove');
  state = await request('state');
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[b], [a]]);
  await select(2, [b], 'replace', 404);
  await select(999, [], 'replace', 404);
  await select('1', [], 'replace', 400);
  assert.deepEqual((await request('state')).stages, state.stages);
  await select(1, [a]);
  const exported = await post('export', {}, 201);
  assert.equal(exported.count, 1);
  assert.deepEqual(await post('cards/move-selected', { cell: 4 }), { count: 1 });
  assert.equal((await request('state')).cards.find(card => card.id === a).cell, 4);
  assert.deepEqual(await post('stages', { stageId: null }, 201), { id: 3, count: 1 });
  assert.deepEqual(await post('archive-checked'), { count: 1 });
  state = await request('state');
  assert.ok(state.stages.every(stage => !stage.selectedCardIds.length));
  assert.equal(state.cards.find(card => card.id === a).archived, 1);
});

test('rectangle replacement resets all contexts atomically while additive selections stay independent', async t => {
  const { request, restart } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const a = (await post('cards/quick-add', {}, 201)).id;
  const b = (await post('cards/quick-add', {}, 201)).id;
  await post('stages', { stageId: null, ids: [a, b] }, 201);
  await post('stages', { stageId: null, ids: [a] }, 201);
  const select = (stageId, ids, mode = 'add', resetAll = false, expected = 200) =>
    post('cards/selection', { stageId, ids, mode, resetAll }, expected);
  await select(null, [a]);
  await select(1, [a]);
  await select(2, [a]);
  await select(1, [b], 'replace', true);
  let state = await request('state');
  assert.ok(state.cards.every(card => !card.selected));
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[b], []]);
  await select(null, [a]);
  await select(2, [a]);
  await select(1, [a], 'remove');
  state = await request('state');
  assert.equal(state.cards.find(card => card.id === a).selected, 1);
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[b], [a]]);
  await select(2, [b], 'replace', true, 404);
  await select(999, [], 'replace', true, 404);
  await select(null, [999], 'replace', true, 404);
  await select(null, [], 'add', true, 400);
  assert.deepEqual(await request('state'), state);
  await select(null, [b], 'replace', true);
  state = await request('state');
  assert.deepEqual(state.cards.filter(card => card.selected).map(card => card.id), [b]);
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[], []]);
  await select(1, [a]);
  await select(2, [], 'replace', true);
  await restart();
  state = await request('state');
  assert.ok(state.cards.every(card => !card.selected));
  assert.deepEqual(state.stages.map(stage => stage.selectedCardIds), [[], []]);
  await post('export', {}, 400);
});

test('links the Help page and shows a valid annotated Markdown example in the results drawer', async t => {
  const { raw } = await fixture(t);
  const board = await (await raw('/')).text();
  assert.match(board, /href="\/graph">Relationship graph<\/a>\s*<a href="\/help">Help<\/a>/);
  const example = /<code id="format-example">([\s\S]+?)<\/code>/.exec(board)[1];
  assert.equal(parseMarkdown(example).relations[0].direction, 'subordinate');
  const help = await raw('/help');
  assert.equal(help.status, 200);
  const guide = [...(await help.text()).matchAll(/<p>(.*?)<\/p>/g)].map(match => match[1]).join(' ');
  assert.match(guide, /Move all selected items to stage/);
  assert.match(guide, /Archived cards disappear from stages until restored/);
});

test('quick-add assigns unique staged titles and inline rename persists without changing card content', async t => {
  const { request, restart } = await fixture(t);
  const create = () => request('cards/quick-add', { method: 'POST', body: {}, expected: 201 });
  await Promise.all([create(), create()]);
  const { cards } = await request('state');
  assert.deepEqual(cards.map(({ title, type, text, cell }) => ({ title, type, text, cell })), [
    { title: 'New card', type: 'Plan', text: '', cell: null },
    { title: 'New card 2', type: 'Plan', text: '', cell: null },
  ]);
  const path = 'cards/' + cards[0].id + '/title';
  await request(path, { method: 'PATCH', body: { title: 'New card 2' }, expected: 409 });
  await request(path, { method: 'PATCH', body: { title: '' }, expected: 400 });
  await request(path, { method: 'PATCH', body: { title: 'Release checklist' } });
  await restart();
  assert.deepEqual((await request('state')).cards[0], { ...cards[0], title: 'Release checklist' });
});

test('persists editing, selection, movement, relationships and images and exports matching files', async t => {
  const { request, raw, restart } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const a = (await post('cards', { type: 'Plan', title: 'Release café', text: 'Plan body.' }, 201)).id;
  const b = (await post('cards', {
    type: 'Plan step', title: 'check-export', text: 'First\nSecond',
    relations: [{ targetId: a, direction: 'superior', label: 'included in' }],
  }, 201)).id;
  await post('cards', { type: 'Issue', title: 'Release café', text: '' }, 409);
  await post('cards', {
    type: 'Policy', title: 'Rolled back', text: '',
    relations: [{ targetId: 300, direction: 'superior', label: 'missing' }],
  }, 404);
  await request('cards/' + a, {
    method: 'PATCH', body: { type: 'Plan', title: 'Release café v2', text: 'Keep \u2603 and 中文.' },
  });
  await request('cards/' + b, {
    method: 'PATCH', expected: 400, body: {
      type: 'Plan step', title: 'should-rollback', text: '',
      relations: [{ targetId: b, direction: 'subordinate', label: 'invalid' }],
    },
  });
  assert.deepEqual(await post('cards/' + b + '/move', { cell: 13 }), {
    ok: true, from: null, cells: [{ cell: 13, ids: [b] }],
  });
  assert.deepEqual(await post('cards/' + b + '/move', { cell: 14 }), {
    ok: true, from: 13, cells: [{ cell: 14, ids: [b] }, { cell: 13, ids: [] }],
  });
  await post('cards/' + a + '/move', { cell: 14, beforeId: b });
  assert.deepEqual(await post('cards/' + b + '/move', { cell: 14, beforeId: a }), {
    ok: true, from: 14, cells: [{ cell: 14, ids: [b, a] }],
  });
  assert.deepEqual(await post('cards/' + a + '/move', { cell: 14, beforeId: a }), {
    ok: true, from: 14, cells: [{ cell: 14, ids: [b, a] }],
  });
  await post('cards/' + a + '/move', { cell: 50 }, 400);
  await post('cards/' + a + '/selection', { selected: 'yes' }, 400);
  await post('cards/' + a + '/selection', { selected: true });
  await post('cards/' + a + '/images', { name: 'fake.png', data: 'invalid' }, 400);
  const image = (await post('cards/' + a + '/images', { name: 'test.png', data: png }, 201)).id;
  await request('cards/' + b + '/images/' + image, { method: 'DELETE', expected: 404 });

  await post('cards/' + b + '/archive', { archived: true });
  await restart();
  let state = await request('state');
  assert.equal(state.cards.length, 2);
  assert.deepEqual(state.cards[0], {
    id: a, type: 'Plan', title: 'Release café v2', text: 'Keep \u2603 and 中文.', cell: 14,
    position: 0, selected: 1, archived: 0,
  });
  assert.equal(state.cards[1].title, 'check-export');
  assert.equal(state.cards[1].archived, 1);
  assert.equal(state.cards[1].cell, null);
  assert.deepEqual(state.relations, [{ superior: a, subordinate: b, label: 'included in' }]);
  assert.deepEqual(state.images, [{ id: image, card_id: a, name: 'test.png' }]);
  const response = await raw('/api/images/' + image);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(png, 'base64'));

  const exported = await post('export', {}, 201);
  assert.equal(exported.count, 1);
  const names = await readdir(exported.folder);
  assert.equal(names.length, 3);
  const index = await readFile(join(exported.folder, 'INDEX.md'), 'utf8');
  assert.match(index, /\[Release café v2\]\(release-caf-v2\.md\)\n  - \[test\.png\]\(\.\/release-caf-v2\.png\)/);
  const markdown = parseMarkdown(await readFile(join(exported.folder, 'release-caf-v2.md'), 'utf8'));
  assert.deepEqual(markdown, {
    type: 'Plan', title: 'Release café v2', text: 'Keep \u2603 and 中文.\n\n[test.png](./release-caf-v2.png)',
    relations: [{ title: 'check-export', direction: 'subordinate', label: 'included in' }],
  });
  assert.deepEqual(await readFile(join(exported.folder, names.find(name => name.endsWith('.png')))), Buffer.from(png, 'base64'));
  await post('cards/' + b + '/archive', { archived: false });
  state = await request('state');
  assert.equal(state.cards.find(card => card.id === b).cell, null);
  assert.equal(state.relations.length, 1);
  await request('cards/' + a + '/images/' + image, { method: 'DELETE' });
  assert.equal((await raw('/api/images/' + image)).status, 404);
  await request('cards/' + a, {
    method: 'PATCH', body: { type: 'Plan', title: 'Release café v2', text: 'Plan body.', relations: [] },
  });
  assert.equal((await request('state')).relations.length, 0);
});

test('stages new cards and permits more than seven cards in a grid cell', async t => {
  const { request } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const files = Array.from({ length: 211 }, (_, index) => ({
    name: 'card-' + index + '.md', text: '# Article Card ' + index + '\n---\nContent',
  }));
  const { entries } = await post('import', { files });
  assert.equal(entries.filter(entry => entry.cardId).length, 211);
  assert.ok((await request('state')).cards.every(card => card.cell === null));
  for (const [index, entry] of entries.slice(0, 210).entries()) {
    await post('cards/' + entry.cardId + '/move', { cell: Math.floor(index / 7) });
  }
  const stagedId = entries.at(-1).cardId;
  await post('cards/' + stagedId + '/move', { cell: 29 });
  await post('cards/' + stagedId + '/move', { cell: 30 }, 400);
  const created = await post('cards', { type: 'Plan', title: 'Another staged card', text: '' }, 201);
  const latest = (await request('state')).cards;
  assert.deepEqual(latest.filter(card => card.cell === 29).map(card => card.position), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(latest.filter(card => card.cell === null).map(card => card.id), [created.id]);
});

test('archives checked cards in the grid and Staging and compacts affected cells', async t => {
  const { request } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const create = async () => (await post('cards/quick-add', {}, 201)).id;
  const gridChecked = await create();
  const gridUnchecked = await create();
  const stagedChecked = await create();
  const stagedUnchecked = await create();
  await post(`cards/${gridChecked}/move`, { cell: 0 });
  await post(`cards/${gridUnchecked}/move`, { cell: 0 });
  assert.deepEqual(await post('archive-checked'), { count: 0 });
  await post(`cards/${gridChecked}/selection`, { selected: true });
  await post(`cards/${stagedChecked}/selection`, { selected: true });

  assert.deepEqual(await post('archive-checked'), { count: 2 });
  const { cards } = await request('state');
  assert.deepEqual(cards.filter(card => card.archived).map(card => card.id), [gridChecked, stagedChecked]);
  assert.ok(cards.every(card => !card.selected));
  assert.equal(cards.find(card => card.id === gridUnchecked).position, 0);
  assert.equal(cards.find(card => card.id === stagedUnchecked).cell, null);
  assert.deepEqual(await post('archive-checked'), { count: 0 });
});

test('applies batch selection and moves selected cards from staging and other boxes together', async t => {
  const { request, restart } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const [staged, source, remaining, destination] = await Promise.all(
    Array.from({ length: 4 }, () => post('cards/quick-add', {}, 201).then(({ id }) => id)),
  );
  await post('cards/' + source + '/move', { cell: 0 });
  await post('cards/' + remaining + '/move', { cell: 0 });
  await post('cards/' + destination + '/move', { cell: 29 });
  await post('cards/selection', { ids: [source, remaining], mode: 'replace' });
  await post('cards/selection', { ids: [remaining], mode: 'remove' });
  await post('cards/selection', { ids: [staged, destination], mode: 'add' });
  await post('cards/selection', { ids: [999], mode: 'replace' }, 404);
  await post('cards/move-selected', { cell: 30 }, 400);
  assert.deepEqual(await post('cards/move-selected', { cell: 29 }), { count: 2 });
  await restart();
  const { cards } = await request('state');
  assert.deepEqual(cards.map(({ id, cell, position, selected }) => [id, cell, position, selected]), [
    [remaining, 0, 0, 0],
    [destination, 29, 0, 1],
    [staged, 29, 1, 1],
    [source, 29, 2, 1],
  ]);
});

test('persists staging order across reloads, moves, and archival', async t => {
  const { request, restart } = await fixture(t);
  const post = (path, body, expected) => request(path, { method: 'POST', body, expected });
  const create = async () => (await post('cards/quick-add', {}, 201)).id;
  const [first, second, third] = [await create(), await create(), await create()];
  const stagedIds = async () => (await request('state')).cards.filter(card => !card.archived && card.cell === null).map(card => card.id);
  const move = (id, cell, beforeId) => post('cards/' + id + '/move', { cell, beforeId });
  assert.deepEqual(await move(third, null, first), {
    ok: true, from: null, cells: [{ cell: null, ids: [third, first, second] }],
  });
  assert.deepEqual(await move(first, null, first), {
    ok: true, from: null, cells: [{ cell: null, ids: [third, first, second] }],
  });
  await restart();
  const fourth = await create();
  assert.deepEqual(await stagedIds(), [third, first, second, fourth]);
  await move(first, 0);
  assert.deepEqual(await stagedIds(), [third, second, fourth]);
  await move(first, null, fourth);
  assert.deepEqual(await stagedIds(), [third, second, first, fourth]);
  await post('cards/' + third + '/archive', { archived: true });
  await post('cards/' + third + '/archive', { archived: false });
  assert.deepEqual(await stagedIds(), [second, first, fourth, third]);
});

test('migrates existing board positions, selections, relationships and images without losing overflowing cards', async t => {
  const { request, raw, restart } = await fixture(t, database => {
    const db = new DatabaseSync(database);
    db.exec(`
      CREATE TABLE cards (
        id INTEGER PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL UNIQUE,
        text TEXT NOT NULL, cell INTEGER CHECK (cell BETWEEN 0 AND 49), position INTEGER,
        selected INTEGER NOT NULL, archived INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX board_order ON cards (cell, position);
      CREATE TABLE relations (superior INTEGER REFERENCES cards(id), subordinate INTEGER REFERENCES cards(id),
        label TEXT, PRIMARY KEY (superior, subordinate, label)) STRICT;
      CREATE TABLE images (id INTEGER PRIMARY KEY, card_id INTEGER REFERENCES cards(id), name TEXT, bytes BLOB) STRICT;
    `);
    const insert = db.prepare("INSERT INTO cards VALUES (?, 'Plan', ?, '', ?, ?, ?, ?)");
    for (let id = 1; id <= 7; id++) insert.run(id, 'Legacy ' + id, 48, id - 1, 0, 0);
    insert.run(8, 'Overflow', 49, 0, 1, 0);
    insert.run(9, 'Archived', null, null, 0, 1);
    db.exec("INSERT INTO relations VALUES (1, 8, 'includes')");
    db.prepare("INSERT INTO images VALUES (1, 8, 'example.png', ?)").run(Buffer.from(png, 'base64'));
    db.close();
  });
  const state = await request('state');
  assert.equal(state.cards.length, 9);
  assert.deepEqual(state.cards.filter(card => card.cell === 24).map(card => card.position), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(state.cards.find(card => card.id === 8).cell, 24);
  assert.equal(state.cards.find(card => card.id === 8).selected, 1);
  assert.equal(state.cards.find(card => card.id === 9).archived, 1);
  assert.deepEqual(state.relations, [{ superior: 1, subordinate: 8, label: 'includes' }]);
  assert.deepEqual(Buffer.from(await (await raw('/api/images/1')).arrayBuffer()), Buffer.from(png, 'base64'));
  await restart();
  assert.deepEqual(await request('state'), state);
});

test('removes the position limit from an existing grid without changing its staging order', async t => {
  const { request } = await fixture(t, database => {
    const db = new DatabaseSync(database);
    db.exec(`
      PRAGMA user_version = 1;
      CREATE TABLE cards (
        id INTEGER PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL UNIQUE,
        text TEXT NOT NULL, cell INTEGER, position INTEGER CHECK (position BETWEEN 0 AND 6),
        selected INTEGER NOT NULL, archived INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE staging_order (
        card_id INTEGER PRIMARY KEY REFERENCES cards(id), position INTEGER NOT NULL
      ) STRICT;
    `);
    const insert = db.prepare("INSERT INTO cards VALUES (?, 'Plan', ?, '', ?, ?, 0, 0)");
    for (let id = 1; id <= 7; id++) insert.run(id, 'In cell ' + id, 4, id - 1);
    insert.run(8, 'Staged first', null, null);
    insert.run(9, 'Staged second', null, null);
    db.exec('INSERT INTO staging_order VALUES (9, 0), (8, 1);');
    db.close();
  });
  const state = await request('state');
  assert.deepEqual(state.cards.filter(card => card.cell === null).map(card => card.id), [9, 8]);
  await request('cards/8/move', { method: 'POST', body: { cell: 4 } });
  assert.equal((await request('state')).cards.find(card => card.id === 8).position, 7);
});

test('only accepted PNGs reach permanent storage and shared files survive until the last detach', async t => {
  const { request, imageDirectory, database, restart } = await fixture(t);
  const post = (path, body, expected = 201) => request(path, { method: 'POST', body, expected });
  await post('import-image', { data: 'invalid' }, 400);
  const { hash } = await post('import-image', { data: png });
  const image = { name: 'image.md', text: '# Plan Broken\n- Related item: Absent subordinate has\n---\n![image](a.png)', images: { 'a.png': hash } };
  const rejected = await post('import', { files: [image] }, 200);
  assert.match(rejected.entries[0].error, /missing or rejected/);
  await assert.rejects(readdir(imageDirectory), { code: 'ENOENT' });
  const { id } = await post('cards/quick-add', {});
  await post('cards/' + id + '/images', { name: 'bad.png', data: 'invalid' }, 400);
  const a = await post('cards/' + id + '/images', { name: 'a.png', data: png });
  const b = await post('cards/' + id + '/images', { name: 'b.png', data: png });
  await restart();
  const db = new DatabaseSync(database, { readOnly: true });
  assert.deepEqual(db.prepare('PRAGMA table_info(images)').all().map(row => row.name), ['id', 'card_id', 'name', 'path']);
  assert.deepEqual(db.prepare('SELECT path FROM images').all().map(row => row.path), Array(2).fill('images/' + hash + '.png'));
  db.close();
  await request('cards/' + id + '/images/' + a.id, { method: 'DELETE' });
  assert.deepEqual(await readdir(imageDirectory), [hash + '.png']);
  await request('cards/' + id + '/images/' + b.id, { method: 'DELETE' });
  assert.deepEqual(await readdir(imageDirectory), []);
});

test('native export destinations require a picker, preserve conflicts and keep a recoverable backup when clearing', async t => {
  let selected = null;
  const { request, folder, imageDirectory } = await fixture(t, undefined, async () => selected);
  const post = (path, body = {}, expected = 200) => request(path, { method: 'POST', body, expected });
  const pick = () => post('export-folder');
  assert.equal((await pick()).folder, null);
  const { id } = await post('cards/quick-add', {}, 201);
  await post('cards/' + id + '/selection', { selected: true });
  await post('cards/' + id + '/images', { name: 'example.png', data: png }, 201);
  const automatic = await post('export', {}, 201);
  assert.match(automatic.relativeFolder, /exports\/cards-/);
  selected = imageDirectory;
  await post('export', { token: (await pick()).token, clear: true }, 400);
  selected = join(folder, 'My destination');
  await mkdir(selected);
  await writeFile(join(selected, 'existing'), 'keep me');
  await post('export', { folder: selected, clear: true }, 400);
  await post('export', { clear: true }, 400);
  await post('export', { token: 'forged' }, 400);
  const first = await pick();
  assert.equal(first.folder, await realpath(selected));
  const result = await post('export', { token: first.token }, 201);
  assert.equal(result.folder, first.folder);
  assert.equal(await readFile(join(selected, 'existing'), 'utf8'), 'keep me');
  assert.deepEqual(await readFile(join(selected, 'new-card.png')), Buffer.from(png, 'base64'));
  await post('export', { token: first.token, clear: true }, 400);
  const { token } = await pick();
  await post('export', { token }, 409);
  const { backup } = await post('export', { token, clear: true }, 201);
  assert.equal(await readFile(join(backup, 'existing'), 'utf8'), 'keep me');
  assert.deepEqual((await readdir(selected)).sort(), ['INDEX.md', 'new-card.md', 'new-card.png']);
  const replaced = await pick();
  await rename(selected, selected + '-old');
  await mkdir(selected);
  await post('export', { token: replaced.token, clear: true }, 409);
});

test('image migration rolls back on a damaged PNG without dropping any legacy bytes', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'atool-bad-png-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const database = join(folder, 'cards.sqlite');
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE images (id INTEGER PRIMARY KEY, card_id INTEGER, name TEXT, bytes BLOB) STRICT;
    CREATE TABLE cards (id INTEGER PRIMARY KEY, type TEXT, title TEXT, text TEXT, cell INTEGER, position INTEGER, selected INTEGER, archived INTEGER) STRICT;
    INSERT INTO cards VALUES (1, 'Article', 'Preserve me', '', NULL, NULL, 0, 0);`);
  const insert = db.prepare("INSERT INTO images VALUES (?, 1, 'example.png', ?)");
  insert.run(1, Buffer.from(png, 'base64'));
  insert.run(2, Buffer.from('broken'));
  db.close();
  assert.throws(() => createApp({ database }), /valid PNG/);
  const reopened = new DatabaseSync(database, { readOnly: true });
  assert.deepEqual(reopened.prepare('SELECT bytes FROM images ORDER BY id').all().map(row => Buffer.from(row.bytes)),
    [Buffer.from(png, 'base64'), Buffer.from('broken')]);
  reopened.close();
  assert.deepEqual(await readdir(join(folder, 'images')), []);
});
