import { CARD_TYPES, COLUMNS, ROWS, CELL_LIMIT } from './markdown.js';
import { searchCards } from './search.js';

const byId = id => document.getElementById(id);
const board = byId('board');
const boardLayout = byId('board-layout');
const toolbar = document.querySelector('.board-page > .toolbar');
const staging = byId('staging');
const stagingCards = byId('staging-cards');
const actions = byId('actions');
const openActions = byId('open-actions');
const receiptPanel = byId('receipt');
const status = byId('status');
const editor = byId('editor');
const editorStatus = byId('editor-status');
const archive = byId('archive');
const archiveStatus = byId('archive-status');
const cardForm = byId('card-form');
const cardType = byId('card-type');
const cardTitle = byId('card-title');
const cardText = byId('card-text');
const relationSearch = byId('relation-search');
const relationOptions = byId('relation-options');
const relationLabel = byId('relation-label');
const cardDragType = 'application/x-atool-card';
let state = { cards: [], relations: [], images: [], receipt: null };
let cardsById = new Map();
let editingId = null;
let draftRelations = [];
let pickedRelation = null;
let draggedCard = null;
let highlightedCard;
let highlightTimer;
const expandedCards = new Set();
const fitPreviews = new WeakMap();
const previewObserver = new ResizeObserver(entries => {
  for (const { target } of entries) fitPreviews.get(target)();
});
let actionQueue = Promise.resolve();

boardLayout.style.setProperty('--board-columns', COLUMNS);
boardLayout.style.setProperty('--board-rows', ROWS);
boardLayout.style.setProperty('--cell-limit', CELL_LIMIT);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, onClick) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function report(target, message, error = false) {
  target.textContent = message;
  target.classList.toggle('error', error);
}

async function api(path, method = 'GET', data) {
  const init = { method };
  if (data !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(data);
  }
  const response = await fetch('/api/' + path, init);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload;
}

function run(task, target = status) {
  actionQueue = actionQueue.then(task).catch(error => report(target, error.message, true));
  return actionQueue;
}

async function refresh() {
  state = await api('state');
  cardsById = new Map(state.cards.map(card => [card.id, card]));
  renderBoard();
  renderReceipt();
  renderStats();
  if (editor.open) renderImages();
  if (archive.open) renderArchive();
}

function createCard(card, relations) {
  const node = element('article', undefined, 'card');
  node.id = 'card-' + card.id;
  node.tabIndex = -1;
  node.dataset.cardId = card.id;
  node.classList.toggle('selected', Boolean(card.selected));
  node.draggable = true;
  node.addEventListener('dragstart', event => {
    draggedCard = card.id;
    event.dataTransfer.setData(cardDragType, String(card.id));
    event.dataTransfer.effectAllowed = 'move';
  });
  node.addEventListener('dragend', () => {
    draggedCard = null;
    document.querySelectorAll('.drop-target').forEach(target => target.classList.remove('drop-target'));
  });

  const heading = element('div', undefined, 'card-heading');
  heading.append(element('p', card.type, 'card-type'), element('h3', card.title, 'card-title'));
  const edit = button('✎', () => openEditor(card, relations));
  edit.className = 'card-edit';
  edit.title = 'Edit card';
  edit.setAttribute('aria-label', 'Edit ' + card.title);
  const selection = element('input', undefined, 'card-selection');
  selection.type = 'checkbox';
  selection.checked = Boolean(card.selected);
  selection.setAttribute('aria-label', 'Select ' + card.title);
  selection.addEventListener('change', () => {
    const selected = selection.checked;
    run(async () => {
      try {
        await api('cards/' + card.id + '/selection', 'POST', { selected });
      } finally {
        await refresh();
      }
    });
  });
  const header = element('header', undefined, 'card-header');
  header.append(heading, edit);
  node.append(header);
  if (card.text.trim()) appendCardText(node, card);
  if (relations.length) {
    const list = element('ul', undefined, 'card-relations');
    list.setAttribute('aria-label', 'Related cards');
    list.append(...relations.map(createRelationItem));
    node.append(list);
  }
  node.append(selection);
  return node;
}

function createRelationItem(relation) {
  const card = cardsById.get(relation.targetId);
  const description = describeRelation(relation);
  const item = element('li');
  if (!card) {
    item.textContent = description;
    return item;
  }

  const link = element('a', description);
  link.href = '#card-' + card.id;
  link.draggable = false;
  link.addEventListener('click', event => {
    event.preventDefault();
    if (card.archived) openArchive();
    const target = byId('card-' + card.id);
    if (!target) return;

    document.documentElement.style.scrollPaddingTop = toolbar.offsetHeight + 'px';
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion ? 'instant' : 'smooth' });
    target.focus({ preventScroll: true });

    clearTimeout(highlightTimer);
    highlightedCard?.classList.remove('related-card-highlight');
    highlightedCard = target;
    target.classList.add('related-card-highlight');
    highlightTimer = setTimeout(() => {
      target.classList.remove('related-card-highlight');
      highlightedCard = undefined;
    }, 2000);
  });
  item.append(link);
  return item;
}

function appendCardText(node, card) {
  const text = card.text.trim().replace(/\s+/g, ' ');
  const preview = element('p', undefined, 'card-preview');
  const snippet = document.createTextNode(text);
  const more = button('more...', () => toggle(true));
  more.className = 'card-more';
  more.setAttribute('aria-expanded', 'false');
  more.hidden = true;
  const ending = element('span', undefined, 'card-preview-ending');
  const lastCharacter = document.createTextNode('');
  ending.append(lastCharacter, more);
  preview.append(snippet, ending);
  const expanded = button('', () => toggle(false));
  expanded.className = 'card-expanded-text';
  expanded.title = 'Collapse text';
  expanded.setAttribute('aria-expanded', 'true');
  let fittedWidth;

  function fit() {
    const width = preview.getBoundingClientRect().width;
    if (!width || width === fittedWidth) return;
    fittedWidth = width;
    snippet.data = text;
    lastCharacter.data = '';
    more.hidden = true;

    const maxHeight = 2 * parseFloat(getComputedStyle(preview).lineHeight);
    // Measure complete line boxes instead of comparing rounded scroll dimensions.
    const fits = () => preview.getBoundingClientRect().height <= maxHeight + .5;
    if (fits()) return;

    more.hidden = false;
    const characters = Array.from(text);
    function showPrefix(length) {
      while (characters[length - 1] === ' ') length--;
      const last = Math.max(0, length - 1);
      snippet.data = characters.slice(0, last).join('');
      // Keep at least the last preview character on the same line as the control.
      lastCharacter.data = length ? characters[last] + ' ' : '';
    }

    let low = 0;
    let high = characters.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      showPrefix(middle);
      if (fits()) low = middle;
      else high = middle - 1;
    }
    if (characters[low] !== ' ' && characters[low - 1] !== ' ') {
      const wordEnd = characters.lastIndexOf(' ', low - 1);
      if (wordEnd > 0) low = wordEnd;
    }
    showPrefix(low);
  }

  function show(open) {
    preview.hidden = open;
    expanded.hidden = !open;
    expanded.textContent = open ? card.text : '';
  }

  function toggle(open) {
    if (open) expandedCards.add(card.id);
    else expandedCards.delete(card.id);
    show(open);
    if (!open) fit();
    (open ? expanded : more).focus({ preventScroll: true });
  }

  show(expandedCards.has(card.id));
  fitPreviews.set(preview, fit);
  node.append(preview, expanded);
}

function renderBoard() {
  previewObserver.disconnect();
  const relationsByCard = new Map(state.cards.map(card => [card.id, []]));
  for (const { superior, subordinate, label } of state.relations) {
    relationsByCard.get(superior)?.push({ targetId: subordinate, direction: 'subordinate', label });
    relationsByCard.get(subordinate)?.push({ targetId: superior, direction: 'superior', label });
  }
  const cells = Array.from({ length: COLUMNS * ROWS }, () => []);
  const active = state.cards.filter(card => !card.archived);
  const staged = [];
  for (const card of active) {
    const destination = card.cell === null ? staged : cells[card.cell];
    destination.push(createCard(card, relationsByCard.get(card.id)));
  }
  stagingCards.replaceChildren(...staged);
  staging.hidden = staged.length === 0;
  board.replaceChildren(...cells.map((cards, index) => {
    const cell = element('div', undefined, 'cell');
    cell.dataset.cell = index;
    cell.setAttribute('aria-label', 'Row ' + (Math.floor(index / COLUMNS) + 1) + ', column ' + (index % COLUMNS + 1));
    cell.append(...cards);
    return cell;
  }));
  for (const preview of boardLayout.querySelectorAll('.card-preview')) previewObserver.observe(preview);
  const count = active.filter(card => card.selected).length;
  byId('export').disabled = count === 0;
  byId('export').textContent = count ? 'Export selected (' + count + ')' : 'Export selected';
}

function renderReceipt() {
  byId('action-receipt').hidden = !state.receipt;
  if (!state.receipt) return;
  const { entries } = state.receipt;
  const failures = entries.filter(entry => entry.error).length;
  byId('receipt-summary').textContent = (entries.length - failures) + ' accepted · ' + failures + ' rejected';
  byId('results').replaceChildren(...entries.map(entry => element('li',
    entry.error ? 'Rejected: ' + entry.name + ' — ' + entry.error : 'Accepted: ' + entry.name,
    entry.error ? 'error' : undefined)));
}

function renderStats() {
  const cardCounts = new Map(CARD_TYPES.map(type => [type, 0]));
  const relationCounts = new Map();
  for (const card of state.cards) cardCounts.set(card.type, cardCounts.get(card.type) + 1);
  for (const { label } of state.relations) relationCounts.set(label, (relationCounts.get(label) ?? 0) + 1);

  byId('card-total').textContent = 'Cards (including archived): ' + state.cards.length;
  byId('relation-total').textContent = 'Relationships: ' + state.relations.length + ' across ' +
    relationCounts.size + (relationCounts.size === 1 ? ' type' : ' types');
  byId('card-counts').replaceChildren(...countRows(cardCounts));
  byId('relation-counts').replaceChildren(...countRows([...relationCounts].sort(([a], [b]) => a.localeCompare(b))));
}

function countRows(counts) {
  return Array.from(counts, ([label, count]) => {
    const row = element('div');
    row.append(element('dt', label), element('dd', String(count)));
    return row;
  });
}

function highlightCell(event) {
  const cell = event.target.closest('.cell');
  if (!cell || !draggedCard) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  cell.classList.add('drop-target');
}
board.addEventListener('dragenter', highlightCell);
board.addEventListener('dragover', highlightCell);
board.addEventListener('dragleave', event => {
  const cell = event.target.closest('.cell');
  if (cell && !cell.contains(event.relatedTarget)) cell.classList.remove('drop-target');
});
board.addEventListener('drop', event => {
  const cell = event.target.closest('.cell');
  if (!cell || !draggedCard) return;
  event.preventDefault();
  cell.classList.remove('drop-target');
  const id = Number(event.dataTransfer.getData(cardDragType));
  const destination = Number(cell.dataset.cell);
  const before = event.target.closest('.card');
  run(async () => {
    await api('cards/' + id + '/move', 'POST', { cell: destination, beforeId: before ? Number(before.dataset.cardId) : null });
    await refresh();
    report(status, 'Card moved.');
  });
});

async function importFiles(files, fromDrop = false) {
  if (!files.length) return;
  await run(async () => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const batch = await Promise.all(files.map(async file => {
      try {
        return { name: file.name, text: decoder.decode(await file.arrayBuffer()) };
      } catch {
        return { name: file.name, error: 'decode' };
      }
    }));
    const { entries } = await api('import', 'POST', { files: batch });
    await refresh();
    const rejected = entries.filter(entry => entry.error);
    const summary = (entries.length - rejected.length) + ' accepted, ' + rejected.length + ' rejected.';
    if (fromDrop) receiptPanel.hidden = false;
    report(status, !fromDrop && rejected.length
      ? summary + ' ' + rejected.map(entry => entry.name + ': ' + entry.error).join(' ')
      : summary, !fromDrop && Boolean(rejected.length));
  });
}

document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  const files = [...event.dataTransfer.files];
  if (!files.length) return;
  event.preventDefault();
  if (event.target.closest('#image-zone')) attachFiles(files);
  else if (event.target.closest('#board-layout')) importFiles(files, true);
});
byId('import-files').addEventListener('change', event => {
  setActions(false);
  importFiles([...event.target.files]);
  event.target.value = '';
});

function setActions(open, returnFocus = false) {
  actions.hidden = !open;
  openActions.setAttribute('aria-expanded', String(open));
  if (open) byId('close-actions').focus();
  else if (returnFocus) openActions.focus();
}

openActions.addEventListener('click', () => setActions(actions.hidden, true));
byId('close-actions').addEventListener('click', () => setActions(false, true));
byId('close-receipt').addEventListener('click', () => { receiptPanel.hidden = true; });
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || archive.open || editor.contains(event.target)) return;
  if (!actions.hidden) setActions(false, true);
  else if (!receiptPanel.hidden) receiptPanel.hidden = true;
});

byId('export').addEventListener('click', () => {
  setActions(false);
  run(async () => {
    const { folder, count } = await api('export', 'POST', {});
    report(status, 'Exported ' + count + (count === 1 ? ' card' : ' cards') + ' to ' + folder);
  });
});

for (const type of CARD_TYPES) cardType.add(new Option(type, type));

function openEditor(card, relations) {
  editingId = card.id;
  cardForm.reset();
  cardType.value = card.type;
  cardTitle.value = card.title;
  cardText.value = card.text;
  report(editorStatus, '');
  pickedRelation = null;
  draftRelations = [...relations];
  renderRelations();
  renderSearch();
  renderImages();
  if (!editor.open) editor.show();
  document.body.classList.add('editor-open');
  cardTitle.focus({ preventScroll: true });
}

byId('new-card').addEventListener('click', () => {
  setActions(false);
  run(async () => {
    const { id } = await api('cards/quick-add', 'POST', {});
    await refresh();
    const edit = stagingCards.querySelector('[data-card-id="' + id + '"] .card-edit');
    edit?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    edit?.focus({ preventScroll: true });
  });
});
byId('close-editor').addEventListener('click', () => editor.close());
editor.addEventListener('close', () => document.body.classList.remove('editor-open'));
editor.addEventListener('keydown', event => {
  if (event.key === 'Escape') editor.close();
});

function describeRelation(relation) {
  const target = cardsById.get(relation.targetId);
  const title = (target?.title ?? 'Missing card') + (target?.archived ? ' (archived)' : '');
  return title + ' · ' + relation.direction + ' · ' + relation.label;
}

function renderRelations() {
  byId('relations').replaceChildren(...draftRelations.map((relation, index) => {
    const item = element('li');
    item.append(
      element('span', describeRelation(relation)),
      button('Remove', () => removeRelation(index)),
    );
    return item;
  }));
}

function removeRelation(index) {
  draftRelations.splice(index, 1);
  renderRelations();
  renderSearch();
}

function chooseRelation(card) {
  pickedRelation = card.id;
  relationSearch.value = card.title;
  renderSearch();
  relationLabel.focus();
}

function renderSearch() {
  const add = byId('add-relation');
  add.disabled = !pickedRelation;
  const query = relationSearch.value;
  const matches = pickedRelation ? [] : searchCards(state.cards.filter(card => !card.archived && card.id !== editingId), query);
  relationOptions.hidden = !query.trim() || Boolean(pickedRelation);
  const options = matches.map(card => {
    const option = element('div', undefined, 'relation-option');
    option.append(button(card.title, () => chooseRelation(card)));
    draftRelations.forEach((relation, index) => {
      if (relation.targetId === card.id) {
        option.append(button('Remove ' + relation.direction + ' · ' + relation.label, () => removeRelation(index)));
      }
    });
    return option;
  });
  relationOptions.replaceChildren(...(options.length ? options : [element('span', 'No matching cards.')]));
}

relationSearch.addEventListener('input', () => {
  pickedRelation = null;
  renderSearch();
});
relationSearch.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' && !relationOptions.hidden) {
    relationOptions.querySelector('button')?.focus();
    event.preventDefault();
  }
});
byId('add-relation').addEventListener('click', () => {
  const label = relationLabel.value.trim();
  if (!pickedRelation || !label) {
    report(editorStatus, 'Choose a related card and enter a label.', true);
    relationLabel.focus();
    return;
  }
  const direction = byId('relation-direction').value;
  if (draftRelations.some(relation => relation.targetId === pickedRelation &&
      relation.direction === direction && relation.label === label)) {
    report(editorStatus, 'This relation already exists.', true);
    return;
  }
  draftRelations.push({ targetId: pickedRelation, direction, label });
  pickedRelation = null;
  relationSearch.value = '';
  relationLabel.value = '';
  report(editorStatus, '');
  renderRelations();
  renderSearch();
  relationSearch.focus();
});

const relationZone = byId('relation-zone');
function highlightRelationZone(event) {
  if (draggedCard && draggedCard !== editingId) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    relationZone.classList.add('drop-target');
  }
}
relationZone.addEventListener('dragenter', highlightRelationZone);
relationZone.addEventListener('dragover', highlightRelationZone);
relationZone.addEventListener('dragleave', event => {
  if (!relationZone.contains(event.relatedTarget)) relationZone.classList.remove('drop-target');
});
relationZone.addEventListener('drop', event => {
  if (!draggedCard || draggedCard === editingId) return;
  event.preventDefault();
  relationZone.classList.remove('drop-target');
  const id = Number(event.dataTransfer.getData(cardDragType));
  const card = state.cards.find(item => item.id === id && !item.archived);
  if (card) chooseRelation(card);
});

function renderImages() {
  byId('images').replaceChildren(...state.images.filter(image => image.card_id === editingId).map(image => {
    const item = element('li');
    const link = element('a', image.name);
    link.href = '/api/images/' + image.id;
    link.target = '_blank';
    link.rel = 'noopener';
    const preview = element('img');
    preview.src = link.href;
    preview.alt = '';
    preview.loading = 'lazy';
    item.append(preview, link, button('Remove', () => run(async () => {
      await api('cards/' + image.card_id + '/images/' + image.id, 'DELETE');
      await refresh();
    }, editorStatus)));
    return item;
  }));
}

function fileData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result.split(',')[1]));
    reader.addEventListener('error', () => reject(new Error('Could not read the file.')));
    reader.readAsDataURL(file);
  });
}

function attachFiles(files) {
  const id = editingId;
  if (!id) return;
  run(async () => {
    const failed = [];
    for (const file of files) {
      try {
        if (file.size > 8 * 1024 * 1024) throw new Error('PNG exceeds 8 MiB.');
        await api('cards/' + id + '/images', 'POST', { name: file.name, data: await fileData(file) });
      } catch (error) {
        failed.push(file.name + ': ' + error.message);
      }
    }
    await refresh();
    report(editorStatus, failed.length ? failed.join(' ') : 'Attachments saved.', Boolean(failed.length));
  }, editorStatus);
}

byId('image-files').addEventListener('change', event => {
  attachFiles([...event.target.files]);
  event.target.value = '';
});

cardForm.addEventListener('submit', event => {
  event.preventDefault();
  const id = editingId;
  const data = { type: cardType.value, title: cardTitle.value, text: cardText.value, relations: [...draftRelations] };
  run(async () => {
    await api('cards/' + id, 'PATCH', data);
    if (editor.open && editingId === id) editor.close();
    await refresh();
    report(status, 'Saved ' + data.title + '.');
  }, editorStatus);
});

byId('archive-card').addEventListener('click', () => {
  const id = editingId;
  run(async () => {
    await api('cards/' + id + '/archive', 'POST', { archived: true });
    if (editor.open && editingId === id) editor.close();
    await refresh();
    report(status, 'Card moved to the archive.');
  }, editorStatus);
});

function renderArchive() {
  const archived = state.cards.filter(card => card.archived);
  byId('archive-list').replaceChildren(...archived.map(card => {
    const item = element('li');
    item.id = 'card-' + card.id;
    item.tabIndex = -1;
    item.append(element('span', card.type + ' · ' + card.title), button('Restore', () => run(async () => {
      await api('cards/' + card.id + '/archive', 'POST', { archived: false });
      await refresh();
      report(archiveStatus, 'Restored ' + card.title + '.');
    }, archiveStatus)));
    return item;
  }));
  if (!archived.length) byId('archive-list').append(element('li', 'No archived cards.'));
}

function openArchive() {
  setActions(false);
  renderArchive();
  report(archiveStatus, '');
  if (!archive.open) archive.showModal();
}

byId('show-archive').addEventListener('click', openArchive);

run(refresh);
