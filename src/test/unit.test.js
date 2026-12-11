import assert from 'node:assert/strict';
import test from 'node:test';
import { CARD_TYPES, parseMarkdown, relationEdge, writeMarkdown } from '../markdown.js';
import { validatePng } from '../png.js';
import { linkedPngPaths, relativeImportPath } from '../png-links.js';
import { searchCards } from '../public/search.js';
import { layoutGraph } from '../public/vendor/svg-graph.js';

test('finds local inline and reference PNG links and resolves paths within an import', () => {
  const body = [
    '[local](../assets/image.png "Title")', '![Other][picture]',
    '[picture]: <assets/spaced name.PNG>', '[Encoded](assets/another%20name.PNG)',
    '[remote](https://example.test/remote.png)', '[absolute](/abs.png)', '`[code](inline.png)`',
    '```md', '[code](fenced.png)', '```',
  ].join('\n');
  assert.deepEqual(linkedPngPaths(body), ['../assets/image.png', 'assets/another name.PNG', 'assets/spaced name.PNG']);
  assert.equal(relativeImportPath('docs/cards/note.md', '../assets/image.png'), 'docs/assets/image.png');
  assert.equal(relativeImportPath('note.md', '../assets/image.png'), null);
});

test('strict Markdown round-trips all five card types, relationships, and Unicode text', () => {
  for (const type of CARD_TYPES) {
    const card = { type, title: 'Räksmörgås 🦐', text: 'First line\n---\n\nLast line\n' };
    const relations = [
      { title: 'Verify import', direction: 'subordinate', label: 'depends on' },
      { title: 'Release checklist', direction: 'superior', label: 'belongs to' },
    ];
    const markdown = writeMarkdown(card, relations);
    assert.deepEqual(parseMarkdown('\uFEFF' + markdown.replaceAll('\n', '\r\n')), { ...card, relations });
  }
  assert.deepEqual(parseMarkdown('# Plan Empty\n---'), { type: 'Plan', title: 'Empty', text: '', relations: [] });
});

test('structured Markdown always includes the mandatory separator without relations', () => {
  for (const type of CARD_TYPES) {
    for (const text of ['', 'Body text', '---\nBody divider']) {
      const card = { type, title: 'Standalone card', text };
      const expected = '# ' + type + ' Standalone card\n---\n' + text;
      assert.equal(writeMarkdown(card), expected);
      assert.equal(writeMarkdown(card, []), expected);
      assert.deepEqual(parseMarkdown(expected), { ...card, relations: [] });
      assert.throws(() => parseMarkdown('# ' + type + ' Standalone card\nBody without separator'), /---/);
    }
  }
});

test('invalid headers, titles and relation lines are rejected', () => {
  for (const input of [
    '# Task Title\n---\nText',
    '# Plan  Extra space\n---\n',
    '# Plan Title \n---\n',
    '# Plan Title\n\n---\n',
    '# Plan Title\n--- \n',
    '# Plan Title\n- Related item: Other sibling label\n---\n',
    '# Plan Title\n- Related item: Other subordinate\n---\n',
    '# Plan Title\n- Related item: Other superior Label \n---\n',
    '# Plan Ambiguous superior title\n---\n',
    '# Plan Title\n---\nBroken \uD800 Unicode',
  ]) assert.throws(() => parseMarkdown(input), { name: 'Error', status: 400 }, input);
  assert.throws(() => writeMarkdown({ type: 'Plan', title: 'step One', text: '' }), /Plan step/);
});

test('a related-item direction describes the target card', () => {
  assert.deepEqual(relationEdge(1, 2, { direction: 'subordinate', label: 'includes' }),
    { superior: 1, subordinate: 2, label: 'includes' });
  assert.deepEqual(relationEdge(1, 2, { direction: 'superior', label: 'belongs to' }),
    { superior: 2, subordinate: 1, label: 'belongs to' });
  assert.throws(() => relationEdge(2, 2, { direction: 'superior', label: 'loop' }), /itself/);
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQCJj2HwADgAH+wUW+mwAAAABJRU5ErkJggg==';
test('PNG validation accepts well-formed bytes and rejects bad checksums, truncation and invalid encoding', () => {
  const valid = Buffer.from(png, 'base64');
  assert.deepEqual(validatePng(png), valid);
  const corrupted = Buffer.from(valid);
  corrupted[48] ^= 0xff;
  for (const invalid of ['abc!', png.slice(0, -2), corrupted.toString('base64'), valid.subarray(0, 25).toString('base64')]) {
    assert.throws(() => validatePng(invalid), /valid PNG/);
  }
});

test('fuzzy search ranks exact and prefix matches and finds accented and mistyped titles', () => {
  const cards = ['Policy notes', 'Policy', 'Räkplan', 'Release visualizer', 'Issue log'].map(title => ({ title }));
  const titles = query => searchCards(cards, query).map(card => card.title);
  assert.deepEqual(titles('policy'), ['Policy', 'Policy notes']);
  assert.deepEqual(titles('polciy'), ['Policy', 'Policy notes']);
  assert.deepEqual(titles('rakplan'), ['Räkplan']);
  assert.deepEqual(titles('rlsv'), ['Release visualizer']);
  assert.deepEqual(titles('zzy'), []);
});

test('SVG layout handles disconnected nodes, cycles, parallel edges, and multi-parent ranks', () => {
  const edges = [
    { source: 1, target: 2 }, { source: 2, target: 1 }, { source: 2, target: 3 },
    { source: 4, target: 3 }, { source: 3, target: 5 }, { source: 2, target: 5 },
    { source: 2, target: 5 }, { source: 2, target: 99 },
  ];
  const { nodes, paths } = layoutGraph([1, 2, 3, 4, 5, 6], edges, { width: 220, height: 110 });
  assert.equal(nodes.size, 6);
  assert.equal(new Set([...nodes.values()].map(node => node.x + ',' + node.y)).size, 6);
  assert.equal(nodes.get(1).rank, nodes.get(2).rank);
  assert.ok(nodes.get(3).rank > Math.max(nodes.get(2).rank, nodes.get(4).rank));
  assert.ok(nodes.get(5).rank > nodes.get(3).rank);
  assert.equal(paths.length, 7);
  for (const path of paths) assert.match(path.d, /^M .+ C /);
  assert.notEqual(paths[5].d, paths[6].d);
});
