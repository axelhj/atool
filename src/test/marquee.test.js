import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

// Exercise the actual pointer handlers with a minimal DOM and saved selection state.
function fixture() {
  const source = readFileSync(new URL('../public/board.js', import.meta.url), 'utf8');
  const handlers = {};
  const calls = [];
  const pending = [];
  const makeNode = (id, left) => ({
    dataset: { cardId: String(id) }, hidden: false, selected: true,
    classList: { toggle(_name, selected) { this.owner.selected = selected; } },
    checkbox: { checked: true },
    querySelector() { return this.checkbox; },
    getBoundingClientRect: () => ({ left, right: left + 10, top: 10, bottom: 20 }),
  });
  const boardNode = makeNode(1, 10), stageNode = makeNode(1, 40);
  for (const node of [boardNode, stageNode]) node.classList.owner = node;
  const card = { id: 1, selected: 1 };
  const stage = { id: 1, selectedCardIds: [1] };
  const boardLayout = {
    scrollLeft: 0, scrollTop: 0,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener(name, callback) { handlers[name] = callback; },
    setPointerCapture() {},
  };
  runInNewContext(source.slice(source.indexOf('const selectionRectangle ='), source.indexOf('const cardMenu =')), {
    element: () => ({ hidden: true, style: {}, setAttribute() {} }),
    document: { body: { append() {} } }, window: { addEventListener() {} }, boardLayout,
    renderedCards: new Map([[1, { card, node: boardNode }]]),
    state: { stages: [stage] }, cardsById: new Map([[1, card]]),
    byId: () => ({ querySelectorAll: () => [stageNode] }),
    run: fn => pending.push(fn()), refresh: async () => {},
    api: async (path, method, data) => calls.push(JSON.parse(JSON.stringify({ path, method, data }))),
  });
  const event = (type, x, y, shiftKey = false, inStage = false) => ({
    type, clientX: x, clientY: y, shiftKey, isPrimary: true, button: 0, pointerId: 1,
    preventDefault() {},
    target: { closest(selector) {
      if (selector === '.card, button, a, input') return null;
      if (selector === '.stage') return inStage ? { dataset: { stageId: '1' } } : null;
      return {};
    } },
  });
  return { handlers, event, calls, pending, boardNode, stageNode };
}

test('plain rectangle replaces selections everywhere but selects only the starting context', async () => {
  for (const inStage of [false, true]) {
    const f = fixture();
    f.handlers.pointerdown(f.event('pointerdown', 0, 0, false, inStage));
    f.handlers.pointermove(f.event('pointermove', 60, 30));
    assert.equal(f.boardNode.selected, !inStage);
    assert.equal(f.stageNode.selected, inStage);
    f.handlers.pointerup(f.event('pointerup', 60, 30));
    await Promise.all(f.pending);
    assert.deepEqual(f.calls[0].data, { ids: [1], mode: 'replace', stageId: inStage ? 1 : null, resetAll: true });
  }
});

test('empty rectangle clears all selections; clicking or cancelling does not save changes', async () => {
  for (const action of ['empty', 'click', 'cancel']) {
    const f = fixture();
    f.handlers.pointerdown(f.event('pointerdown', 100, 100));
    if (action !== 'click') {
      f.handlers.pointermove(f.event('pointermove', 130, 130));
      assert.equal(f.boardNode.selected, false);
      assert.equal(f.stageNode.selected, false);
    }
    const type = action === 'cancel' ? 'pointercancel' : 'pointerup';
    const end = action === 'click' ? 100 : 130;
    f.handlers[type](f.event(type, end, end));
    await Promise.all(f.pending);
    if (action === 'empty') assert.deepEqual(f.calls[0].data, { ids: [], mode: 'replace', stageId: null, resetAll: true });
    else assert.equal(f.calls.length, 0);
    assert.equal(f.boardNode.selected, true);
    assert.equal(f.stageNode.selected, true);
  }
});

test('Shift rectangle preserves other contexts and retains removal behavior', async () => {
  const f = fixture();
  f.handlers.pointerdown(f.event('pointerdown', 0, 0, true));
  f.handlers.pointermove(f.event('pointermove', 60, 30));
  assert.equal(f.boardNode.selected, false);
  assert.equal(f.stageNode.selected, true);
  f.handlers.pointerup(f.event('pointerup', 60, 30));
  await Promise.all(f.pending);
  assert.deepEqual(f.calls[0].data, { ids: [1], mode: 'remove', stageId: null, resetAll: false });
});
