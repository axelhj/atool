import { CARD_TYPES, COLUMNS, ROWS } from './markdown.js';
import { searchCards } from './search.js';
import { linkedPngPaths, relativeImportPath } from './png-links.js';
import { renderMarkdown } from './render-markdown.js';

const byId = id => document.getElementById(id);
const board = byId('board');
const boardLayout = byId('board-layout');
const toolbar = document.querySelector('.board-page > .toolbar');
const cardFilter = byId('card-filter');
const openCardFilter = byId('open-card-filter');
const staging = byId('staging');
const stagingCards = byId('staging-cards');
const actions = byId('actions');
const openActions = byId('open-actions');
const receiptPanel = byId('receipt');
const status = byId('status');
new ResizeObserver(() => {
  status.style.top = toolbar.offsetHeight + 'px';
}).observe(toolbar);
const editor = byId('editor');
const closeEditor = byId('close-editor');
const editorStatus = byId('editor-status');
const archive = byId('archive');
const cardViewer = byId('card-viewer');
const cardViewerEdit = byId('card-viewer-edit');
const imageViewer = byId('image-viewer');
const viewerImage = byId('viewer-image');
const imageCaption = byId('image-caption');
const previousImage = byId('previous-image');
const nextImage = byId('next-image');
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
let renderedCards = new Map();
const hiddenCardTypes = new Set();
let editingId = null;
let savedEditorContent;
let draftRelations = [];
let pickedRelation = null;
let draggedCard = null;
let dropTarget = null;
let insertionCard = null;
let insertionSide;
let highlightedCard;
let highlightTimer;
let gallery = [];
let galleryIndex = 0;
const expandedCards = new Set();
const fitPreviews = new WeakMap();
const previewObserver = new ResizeObserver(entries => {
  for (const { target } of entries) fitPreviews.get(target)();
});
let actionQueue = Promise.resolve();

boardLayout.style.setProperty('--board-columns', COLUMNS);
boardLayout.style.setProperty('--board-rows', ROWS);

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
  keepBoardScroll(() => {
    renderBoard();
    renderReceipt();
    renderStats();
    if (editor.open) renderImages();
    if (archive.open) renderArchive();
  });
}

function keepBoardScroll(update) {
  const { scrollX, scrollY } = window;
  const { scrollLeft, scrollTop } = boardLayout;
  const result = update();
  if (boardLayout.scrollLeft !== scrollLeft || boardLayout.scrollTop !== scrollTop) {
    boardLayout.scrollTo({ left: scrollLeft, top: scrollTop, behavior: 'instant' });
  }
  if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
    window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
  }
  return result;
}

function createCard(card, relations, images, stageId = null) {
  const node = element('article', undefined, 'card');
  node.id = 'card-' + card.id;
  node.tabIndex = -1;
  node.dataset.cardId = card.id;
  node.hidden = hiddenCardTypes.has(card.type);
  node.classList.toggle('selected', Boolean(card.selected));
  node.draggable = true;
  node.addEventListener('dragstart', event => {
    draggedCard = card.id;
    event.dataTransfer.setData(cardDragType, String(card.id));
    event.dataTransfer.effectAllowed = 'copyMove';
  });
  node.addEventListener('dragend', () => {
    draggedCard = null;
    setDropTarget(null);
  });
  node.addEventListener('dblclick', event => {
    if (event.target.closest('.card-preview, .card-expanded-text, a, button, input')) return;
    if (card.text.trim()) openCardViewer(card, relations, images);
    else openEditor(card, relations);
  });

  const heading = element('div', undefined, 'card-heading');
  heading.append(element('p', card.type, 'card-type'), element('h3', card.title, 'card-title'));
  const edit = button('✎', () => openEditor(card, relations));
  edit.className = 'card-edit';
  edit.title = 'Edit card';
  edit.setAttribute('aria-label', 'Edit ' + card.title);
  const removeFromStage = stageId === null ? null : button('×', () => run(async () => {
    await api('stages/' + stageId + '/cards/' + card.id, 'DELETE');
    await refresh();
  }));
  if (removeFromStage) {
    removeFromStage.innerHTML = '<svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true"><path d="M1 1L12 12M12 1L1 12" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
    removeFromStage.className = 'card-remove-stage';
    removeFromStage.title = 'Remove from stage';
    removeFromStage.setAttribute('aria-label', 'Remove ' + card.title + ' from stage ' + stageId);
  }
  const selection = element('input', undefined, 'card-selection');
  selection.type = 'checkbox';
  selection.checked = Boolean(card.selected);
  selection.setAttribute('aria-label', 'Select ' + card.title);
  selection.addEventListener('change', () => {
    const selected = selection.checked;
    run(async () => {
      try {
        await api('cards/selection', 'POST', { ids: [card.id], mode: selected ? 'add' : 'remove', stageId });
      } finally {
        await refresh();
      }
    });
  });
  const header = element('header', undefined, 'card-header');
  header.append(heading);
  const actions = element('div', undefined, 'card-actions');
  if (removeFromStage) actions.append(removeFromStage);
  actions.append(edit);
  header.append(actions);
  node.append(header);
  if (card.text.trim()) appendCardText(node, card);
  if (images.length) {
    const thumbnails = element('div', undefined, 'card-thumbnails');
    thumbnails.append(...imageThumbnails(images));
    node.append(thumbnails);
  }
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
  const item = element('li');
  if (!card) {
    item.append(relationDetails(relation));
    return item;
  }

  const link = element('a', card.title);
  link.href = '#card-' + card.id;
  link.draggable = false;
  link.addEventListener('click', event => {
    event.preventDefault();
    if (cardViewer.open) cardViewer.close();
    if (card.archived) openArchive();
    const target = byId('card-' + card.id);
    if (!target) return;
    if (target.hidden) {
      keepBoardScroll(() => report(status, card.title + ' is hidden by the card type filter.'));
      openCardFilter.focus({ preventScroll: true });
      return;
    }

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
  item.append(relationDetails(relation, card, link));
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
  const relationsByCard = new Map(state.cards.map(card => [card.id, []]));
  const imagesByCard = new Map();
  for (const image of state.images) {
    if (!imagesByCard.has(image.card_id)) imagesByCard.set(image.card_id, []);
    imagesByCard.get(image.card_id).push(image);
  }
  for (const { superior, subordinate, label } of state.relations) {
    relationsByCard.get(superior)?.push({ targetId: subordinate, direction: 'subordinate', label });
    relationsByCard.get(subordinate)?.push({ targetId: superior, direction: 'superior', label });
  }
  const cells = Array.from({ length: COLUMNS * ROWS }, () => []);
  const active = state.cards.filter(card => !card.archived);
  const staged = [];
  const nextRendered = new Map();
  const replaced = new Map(renderedCards);
  for (const card of active) {
    const relations = relationsByCard.get(card.id);
    const images = imagesByCard.get(card.id) ?? [];
    const imageKey = JSON.stringify(images);
    const relationKey = JSON.stringify(relations.map(relation => {
      const target = cardsById.get(relation.targetId);
      return [relation, target?.title, target?.archived];
    }));
    const previous = renderedCards.get(card.id);
    let node;
    if (previous && previous.card.title === card.title && previous.card.type === card.type &&
        previous.card.text === card.text && previous.relationKey === relationKey && previous.imageKey === imageKey) {
      node = previous.node;
      node.classList.toggle('selected', Boolean(card.selected));
      node.querySelector('.card-selection').checked = Boolean(card.selected);
      replaced.delete(card.id);
    } else {
      node = createCard(card, relations, images);
      const preview = node.querySelector('.card-preview');
      if (preview) previewObserver.observe(preview);
    }
    nextRendered.set(card.id, { card, node, relations, relationKey, imageKey });
    const destination = card.cell === null ? staged : cells[card.cell];
    destination.push(node);
  }
  for (const { node } of replaced.values()) {
    const preview = node.querySelector('.card-preview');
    if (preview) previewObserver.unobserve(preview);
    node.remove();
  }
  renderedCards = nextRendered;
  placeCardNodes(stagingCards, staged);
  updateStagingVisibility();
  cells.forEach((cards, index) => {
    let cell = board.children[index];
    if (!cell) {
      cell = element('div', undefined, 'cell');
      cell.dataset.cell = index;
      cell.dataset.label = index + 1;
      cell.setAttribute('aria-label', 'Box ' + (index + 1) + ', row ' + (Math.floor(index / COLUMNS) + 1) + ', column ' + (index % COLUMNS + 1));
      board.append(cell);
    }
    placeCardNodes(cell, cards);
  });
  const count = selectedIds().size;
  byId('move-selected-stage').disabled = count === 0;
  renderStages();
  byId('archive-checked').disabled = count === 0;
  byId('export').disabled = count === 0;
  byId('export').textContent = count ? 'Export selected (' + count + ')' : 'Export selected';
}

function selectedIds() {
  const ids = new Set(state.cards.filter(card => card.selected && !card.archived).map(card => card.id));
  for (const stage of state.stages ?? []) {
    for (const id of stage.selectedCardIds) if (!cardsById.get(id)?.archived) ids.add(id);
  }
  return ids;
}

function renderStages() {
  const container = byId('stages');
  for (const preview of container.querySelectorAll('.card-preview')) previewObserver.unobserve(preview);
  container.replaceChildren(...(state.stages ?? []).map(stage => {
    const box = element('section', undefined, 'stage');
    box.dataset.label = 'Stage ' + stage.id;
    box.dataset.stageId = stage.id;
    box.setAttribute('aria-label', 'Stage ' + stage.id);
    for (const id of stage.cardIds) {
      const entry = renderedCards.get(id);
      if (!entry) continue;
      const images = state.images.filter(image => image.card_id === id);
      const node = createCard({ ...entry.card, selected: stage.selectedCardIds.includes(id) }, entry.relations, images, stage.id);
      node.id = 'stage-' + stage.id + '-card-' + id;
      box.append(node);
      const preview = node.querySelector('.card-preview');
      if (preview) previewObserver.observe(preview);
    }
    box.addEventListener('dragover', event => {
      if (!draggedCard) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      box.classList.add('drop-target');
    });
    box.addEventListener('dragleave', event => {
      if (!box.contains(event.relatedTarget)) box.classList.remove('drop-target');
    });
    box.addEventListener('drop', event => {
      if (!draggedCard) return;
      event.preventDefault();
      event.stopPropagation();
      box.classList.remove('drop-target');
      const id = draggedCard;
      run(async () => {
        await api('stages', 'POST', { stageId: stage.id, ids: [id] });
        await refresh();
      });
    });
    return box;
  }));
}

function placeCardNodes(container, nodes) {
  nodes.forEach((node, position) => {
    const current = container.children[position];
    if (current !== node) container.insertBefore(node, current ?? null);
  });
}

function updateStagingVisibility() {
  staging.hidden = ![...stagingCards.children].some(node => !node.hidden);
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

function setDropTarget(target, card = null, side) {
  if (dropTarget !== target) {
    dropTarget?.classList.remove('drop-target');
    target?.classList.add('drop-target');
    dropTarget = target;
  }
  if (insertionCard !== card || insertionSide !== side) {
    if (insertionCard) insertionCard.classList.remove('drop-' + insertionSide);
    if (card) card.classList.add('drop-' + side);
    insertionCard = card;
    insertionSide = side;
  }
}

const selectionRectangle = element('div', undefined, 'selection-rectangle');
selectionRectangle.hidden = true;
selectionRectangle.setAttribute('aria-hidden', 'true');
document.body.append(selectionRectangle);
let marquee;

function boardOrigin() {
  const bounds = boardLayout.getBoundingClientRect();
  return { x: bounds.left - boardLayout.scrollLeft, y: bounds.top - boardLayout.scrollTop };
}

function previewSelection(node, selected) {
  node.classList.toggle('selected', selected);
  node.querySelector('.card-selection').checked = selected;
}

boardLayout.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || marquee ||
      !event.target.closest('.cell, #staging, #board, .stage') ||
      event.target.closest('.card, button, a, input')) return;
  const origin = boardOrigin();
  marquee = {
    pointerId: event.pointerId,
    stageId: event.target.closest('.stage') ? Number(event.target.closest('.stage').dataset.stageId) : null,
    startX: event.clientX - origin.x,
    startY: event.clientY - origin.y,
    x: event.clientX,
    y: event.clientY,
    mode: event.shiftKey ? null : 'replace',
    ids: [],
  };
  boardLayout.setPointerCapture(event.pointerId);
  event.preventDefault();
});

function selectionEntries(stageId) {
  if (stageId === null) return [...renderedCards.values()];
  const stage = state.stages.find(stage => stage.id === stageId);
  return [...byId('stages').querySelectorAll('[data-stage-id="' + stageId + '"] .card')].map(node => {
    const id = Number(node.dataset.cardId);
    return { node, card: { ...cardsById.get(id), selected: stage.selectedCardIds.includes(id) } };
  });
}

function allSelectionEntries() {
  return [null, ...(state.stages ?? []).map(stage => stage.id)].flatMap(selectionEntries);
}

function updateMarquee() {
  if (!marquee) return;
  const origin = boardOrigin();
  const startX = marquee.startX + origin.x;
  const startY = marquee.startY + origin.y;
  const dx = marquee.x - startX;
  const dy = marquee.y - startY;
  if (selectionRectangle.hidden && Math.hypot(dx, dy) < 4) return;
  const left = Math.min(startX, marquee.x);
  const top = Math.min(startY, marquee.y);
  const width = Math.max(1, Math.abs(dx));
  const height = Math.max(1, Math.abs(dy));
  Object.assign(selectionRectangle.style, {
    left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px',
  });
  selectionRectangle.hidden = false;

  const hits = new Set();
  let first;
  let firstEntry = Infinity;
  for (const { card, node } of selectionEntries(marquee.stageId)) {
    if (node.hidden) continue;
    const bounds = node.getBoundingClientRect();
    if (bounds.left >= left + width || bounds.right <= left ||
        bounds.top >= top + height || bounds.bottom <= top) continue;
    hits.add(card.id);
    if (marquee.mode === null) {
      // When one pointer event crosses several cards, find which the growing rectangle reached first.
      const entry = Math.max(
        dx ? (dx > 0 ? bounds.left - startX : startX - bounds.right) / Math.abs(dx) : 0,
        dy ? (dy > 0 ? bounds.top - startY : startY - bounds.bottom) / Math.abs(dy) : 0,
      );
      if (entry < firstEntry) {
        first = card;
        firstEntry = entry;
      }
    }
  }
  if (first) marquee.mode = first.selected ? 'remove' : 'add';
  marquee.ids = [...hits];
  if (marquee.mode === 'replace') {
    for (const { node } of allSelectionEntries()) previewSelection(node, false);
  }
  for (const { card, node } of selectionEntries(marquee.stageId)) {
    const selected = hits.has(card.id) ? marquee.mode !== 'remove' :
      marquee.mode !== 'replace' && Boolean(card.selected);
    previewSelection(node, selected);
  }
}

function trackMarquee(event) {
  if (event.pointerId !== marquee?.pointerId) return;
  marquee.x = event.clientX;
  marquee.y = event.clientY;
  updateMarquee();
}

function finishMarquee(event) {
  if (event.pointerId !== marquee?.pointerId) return;
  const { ids, mode, stageId } = marquee;
  const save = event.type === 'pointerup' && !selectionRectangle.hidden &&
    (mode === 'replace' || ids.length > 0);
  marquee = null;
  selectionRectangle.hidden = true;
  for (const { card, node } of allSelectionEntries()) previewSelection(node, Boolean(card.selected));
  if (save) run(async () => {
    try {
      await api('cards/selection', 'POST', { ids, mode, stageId, resetAll: mode === 'replace' });
    } finally {
      await refresh();
    }
  });
}

boardLayout.addEventListener('pointermove', trackMarquee);
boardLayout.addEventListener('pointerup', event => {
  trackMarquee(event);
  finishMarquee(event);
});
boardLayout.addEventListener('pointercancel', finishMarquee);
boardLayout.addEventListener('lostpointercapture', finishMarquee);
window.addEventListener('scroll', updateMarquee, true);

const cardMenu = element('div', undefined, 'card-context-menu');
// Some browsers dispatch contextmenu before pointerup. Auto dismissal can
// close the new menu on that same gesture. Dismiss on the next press instead.
cardMenu.popover = 'manual';
function closeCardMenu() {
  if (cardMenu.matches(':popover-open')) cardMenu.hidePopover();
}
document.addEventListener('pointerdown', event => {
  if (!cardMenu.contains(event.target)) closeCardMenu();
}, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && cardMenu.matches(':popover-open')) {
    closeCardMenu();
    event.preventDefault();
  }
});
cardMenu.addEventListener('focusout', event => {
  if (event.relatedTarget && !cardMenu.contains(event.relatedTarget)) closeCardMenu();
});
cardMenu.setAttribute('aria-label', 'Card actions');
let menuCardId;
const moveItem = button('Move item to box', () => moveToBox(menuCardId));
const moveSelectedItems = button('Move all selected items to box', () => moveToBox());
const stageSelectedItems = button('Move all selected items to stage', () => moveToStage());
const archiveSelectedItems = button('Archive selected', () => {
  closeCardMenu();
  archiveSelected();
});
cardMenu.append(moveItem, moveSelectedItems,
  button('Move item to stage', () => moveToStage(menuCardId)),
  stageSelectedItems, archiveSelectedItems);
document.body.append(cardMenu);

boardLayout.addEventListener('contextmenu', event => {
  const card = event.target.closest('.card');
  if (!card) return;
  event.preventDefault();
  menuCardId = Number(card.dataset.cardId);
  const hasSelection = selectedIds().size > 0;
  moveSelectedItems.disabled = !hasSelection;
  archiveSelectedItems.disabled = !hasSelection;
  stageSelectedItems.disabled = !hasSelection;
  if (!cardMenu.matches(':popover-open')) cardMenu.showPopover();
  const { width, height } = cardMenu.getBoundingClientRect();
  cardMenu.style.left = Math.max(0, Math.min(event.clientX, document.documentElement.clientWidth - width)) + 'px';
  cardMenu.style.top = Math.max(0, Math.min(event.clientY, document.documentElement.clientHeight - height)) + 'px';
  moveItem.focus({ preventScroll: true });
});

byId('move-selected-stage').addEventListener('click', () => moveToStage());

function moveToStage(id) {
  closeCardMenu();
  const numbers = (state.stages ?? []).map(stage => stage.id);
  const answer = window.prompt('Enter a positive stage number to create or reuse, or leave blank for the next number.' +
    (numbers.length ? '\nExisting stages — ' + numbers.join(', ') : ''));
  if (answer === null) return;
  const stageId = answer.trim() === '' ? null : Number(answer);
  if (stageId !== null && (!/^\d+$/.test(answer.trim()) || !Number.isSafeInteger(stageId) || stageId < 1)) {
    report(status, 'Enter a positive whole number or leave blank for a new stage.', true);
    return;
  }
  run(async () => {
    const result = await api('stages', 'POST', { stageId, ...(id === undefined ? {} : { ids: [id] }) });
    await refresh();
    report(status, result.count
      ? result.count + (result.count === 1 ? ' card added' : ' cards added') + ' to stage ' + result.id + '.'
      : 'Those cards are already in stage ' + result.id + '.');
  });
}

function moveToBox(id) {
  closeCardMenu();
  const limit = COLUMNS * ROWS;
  const answer = window.prompt('Enter a box number from 1 to ' + limit + ' (left to right, top to bottom).');
  if (answer === null) return;
  const number = Number(answer);
  if (!/^\d+$/.test(answer.trim()) || number < 1 || number > limit) {
    report(status, 'Enter a whole box number from 1 to ' + limit + '.', true);
    return;
  }
  const cell = number - 1;
  run(async () => {
    if (id === undefined) {
      const { count } = await api('cards/move-selected', 'POST', { cell });
      await refresh();
      report(status, count ? 'Selected cards moved to box ' + number + '.' :
        'The selected cards are already in box ' + number + '.');
      return;
    }
    const move = await api('cards/' + id + '/move', 'POST', { cell });
    if (!keepBoardScroll(() => applyCardMove(id, move))) await refresh();
    report(status, 'Card moved to box ' + number + '.');
  });
}

function applyCardMove(id, { from, cells }) {
  if (!cells || cardsById.get(id)?.cell !== from) return false;
  const changes = cells.map(({ cell, ids }) => ({
    cell, ids, container: cell === null ? stagingCards : board.children[cell],
  }));
  const expected = new Set([id]);
  for (const { container } of changes) {
    for (const node of container.children) expected.add(Number(node.dataset.cardId));
  }
  for (const { ids } of changes) {
    for (const cardId of ids) {
      if (!expected.delete(cardId)) return false;
    }
  }
  if (expected.size) return false;

  // Keep the existing card nodes and their fitted previews after a move.
  for (const { cell, ids, container } of changes) {
    placeCardNodes(container, ids.map(cardId => byId('card-' + cardId)));
    ids.forEach((cardId, position) => {
      Object.assign(cardsById.get(cardId), { cell, position: cell === null ? null : position });
    });
  }
  updateStagingVisibility();
  return true;
}

function insertionSideFor(event, card) {
  const bounds = card.getBoundingClientRect();
  if (card.parentElement === stagingCards) return event.clientX < bounds.left + bounds.width / 2 ? 'before' : 'after';
  return event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
}

function highlightCell(event) {
  const cell = event.target.closest('.cell, #staging');
  if (!cell || !draggedCard) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const card = event.target.closest('.card');
  setDropTarget(cell, card, card ? insertionSideFor(event, card) : undefined);
}
boardLayout.addEventListener('dragenter', highlightCell);
boardLayout.addEventListener('dragover', highlightCell);
boardLayout.addEventListener('dragleave', event => {
  const cell = event.target.closest('.cell, #staging');
  if (cell && cell === dropTarget && !cell.contains(event.relatedTarget)) setDropTarget(null);
});
boardLayout.addEventListener('drop', event => {
  const cell = event.target.closest('.cell, #staging');
  if (!cell || !draggedCard) return;
  event.preventDefault();
  setDropTarget(null);
  const id = Number(event.dataTransfer.getData(cardDragType));
  const destination = cell === staging ? null : Number(cell.dataset.cell);
  const target = event.target.closest('.card');
  const before = target && insertionSideFor(event, target) === 'after' ? target.nextElementSibling : target;
  run(async () => {
    const beforeId = before ? Number(before.dataset.cardId) : null;
    let move;
    try {
      move = await api('cards/' + id + '/move', 'POST', { cell: destination, beforeId });
    } catch (error) {
      await refresh();
      keepBoardScroll(() => report(status, error.message, true));
      return;
    }
    const applied = keepBoardScroll(() => {
      report(status, 'Card moved.');
      return applyCardMove(id, move);
    });
    if (!applied) await refresh();
  });
});

function importFiles(files, fromDrop = false) {
  if (!files.length) return;
  run(async () => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const uploads = new Map();
    const assets = new Map();
    for (const { file, path } of files) {
      if (/\.png$/i.test(path)) assets.set(path, assets.has(path) ? null : file);
    }
    const batch = [];
    for (const { file, path } of files) {
      if (/\.png$/i.test(path)) continue;
      const entry = { name: file.name };
      batch.push(entry);
      try {
        entry.text = decoder.decode(await file.arrayBuffer());
      } catch {
        entry.error = 'decode';
        continue;
      }
      const images = Object.create(null);
      for (const link of linkedPngPaths(entry.text)) {
        const asset = assets.get(relativeImportPath(path, link));
        if (!asset) continue;
        try {
          if (!uploads.has(asset)) {
            report(status, 'Copying linked PNGs…');
            uploads.set(asset, fileData(asset).then(data => api('import-image', 'POST', { data })));
          }
          images[link] = (await uploads.get(asset)).hash;
        } catch (error) {
          entry.imageError = link + ': ' + error.message;
          break;
        }
      }
      entry.images = images;
    }
    if (!batch.length) {
      report(status, 'Choose at least one Markdown file to import.', true);
      return;
    }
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

function importFile(file) {
  return { file, path: file.webkitRelativePath || file.name };
}

async function readDroppedEntry(entry, parent = '') {
  const path = parent + entry.name;
  if (entry.isFile) {
    if (!/\.(?:md|markdown|png)$/i.test(path)) return [];
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    return [{ file, path }];
  }
  const reader = entry.createReader();
  const files = [];
  let children;
  do {
    children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    for (const child of children) files.push(...await readDroppedEntry(child, path + '/'));
  } while (children.length);
  return files;
}

document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
document.addEventListener('drop', event => {
  const files = [...event.dataTransfer.files];
  const entries = event.target.closest('#board-layout')
    ? [...event.dataTransfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean)
    : [];
  if (!files.length && !entries.length) return;
  event.preventDefault();
  if (event.target.closest('#image-zone')) attachFiles(files);
  else if (event.target.closest('#board-layout')) {
    if (entries.some(entry => entry.isDirectory)) {
      Promise.all(entries.map(entry => readDroppedEntry(entry)))
        .then(groups => importFiles(groups.flat(), true))
        .catch(error => report(status, error.message, true));
    } else {
      importFiles(files.map(importFile), true);
    }
  }
});
for (const id of ['import-files', 'import-folder']) {
  byId(id).addEventListener('change', event => {
    setActions(false);
    importFiles([...event.target.files].map(importFile)
      .filter(({ path }) => id === 'import-files' || /\.(?:md|markdown|png)$/i.test(path)));
    event.target.value = '';
  });
}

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
  if (event.key !== 'Escape' || event.defaultPrevented || exportDialog.open || archive.open || cardViewer.open || imageViewer.open ||
      cardFilter.matches(':popover-open') || cardMenu.matches(':popover-open')) return;
  const inEditor = editor.contains(event.target);
  if (!inEditor && !actions.hidden) setActions(false, true);
  else if (!inEditor && !receiptPanel.hidden) receiptPanel.hidden = true;
  else if (editor.open) {
    if (!closeEditor.disabled) editor.close();
  } else return;
  event.preventDefault();
});

const exportDialog = byId('export-dialog');
const exportStatus = byId('export-status');
const exportStart = byId('export-start');
const exportChoose = byId('export-choose');
const clearFolder = byId('export-clear');
let destination;

function setDestination(selection) {
  destination = selection;
  byId('export-path').textContent = selection?.folder ?? 'New folder inside exports/';
  clearFolder.checked = false;
  byId('export-custom').hidden = !selection;
  report(exportStatus, '');
}

byId('export').addEventListener('click', () => {
  setActions(false);
  setDestination(null);
  byId('export-options').hidden = false;
  exportStart.hidden = false;
  exportDialog.showModal();
});
byId('export-default').addEventListener('click', () => setDestination(null));
byId('export-close').addEventListener('click', () => exportDialog.close());
exportDialog.addEventListener('cancel', event => {
  if (exportStart.disabled) event.preventDefault();
});

function exportAction(task) {
  const controls = exportDialog.querySelectorAll('button, input');
  for (const control of controls) control.disabled = true;
  run(task, exportStatus).finally(() => {
    for (const control of controls) control.disabled = false;
  });
}
exportChoose.addEventListener('click', () => exportAction(async () => {
  const selection = await api('export-folder', 'POST', {});
  if (selection.folder) setDestination(selection);
}));
exportStart.addEventListener('click', () => {
  const clear = clearFolder.checked && Boolean(destination);
  if (clear && !window.confirm('Move all contents of this folder to a sibling backup before exporting?\n\n' + destination.folder)) return;
  exportAction(async () => {
    report(exportStatus, 'Exporting…');
    const result = await api('export', 'POST', destination ? { token: destination.token, clear } : {});
    const message = 'Exported ' + result.count + (result.count === 1 ? ' card' : ' cards') + ' to ' + result.folder;
    report(status, message);
    report(exportStatus, message + (result.relativeFolder.startsWith('../') ? '' : '\nProject path — ' + result.relativeFolder)
      + (result.backup ? '\nPrevious contents — ' + result.backup : ''));
    byId('export-options').hidden = true;
    exportStart.hidden = true;
  });
});

function positionCardFilter() {
  const { left, bottom } = openCardFilter.getBoundingClientRect();
  cardFilter.style.setProperty('--card-filter-left', left + 'px');
  cardFilter.style.setProperty('--card-filter-top', bottom + 6 + 'px');
}

cardFilter.addEventListener('beforetoggle', event => {
  if (event.newState === 'open') positionCardFilter();
});
window.addEventListener('resize', () => {
  if (cardFilter.matches(':popover-open')) positionCardFilter();
});

for (const type of CARD_TYPES) {
  cardType.add(new Option(type, type));
  const label = element('label');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.checked = true;
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) hiddenCardTypes.delete(type);
    else hiddenCardTypes.add(type);
    keepBoardScroll(() => {
      for (const node of boardLayout.querySelectorAll('.card')) {
        if (cardsById.get(Number(node.dataset.cardId))?.type === type) node.hidden = !checkbox.checked;
      }
      updateStagingVisibility();
    });
  });
  label.append(checkbox, type);
  cardFilter.append(label);
}

function openEditor(card, relations) {
  if (editor.open && closeEditor.disabled) return;
  loadEditor(card, relations);
}

function editorContent() {
  return { type: cardType.value, title: cardTitle.value, text: cardText.value, relations: [...draftRelations] };
}

function editorContentKey({ type, title, text, relations }) {
  return JSON.stringify([type, title, text, relations.map(({ targetId, direction, label }) =>
    JSON.stringify([targetId, direction, label])).sort()]);
}

function updateEditorClose() {
  closeEditor.disabled = editorContentKey(editorContent()) !== editorContentKey(savedEditorContent);
}

function loadEditor(card, relations) {
  editingId = card.id;
  cardForm.reset();
  cardType.value = card.type;
  cardTitle.value = card.title;
  cardText.value = card.text;
  report(editorStatus, '');
  pickedRelation = null;
  draftRelations = [...relations];
  savedEditorContent = editorContent();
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
closeEditor.addEventListener('click', () => editor.close());
editor.addEventListener('cancel', event => {
  if (closeEditor.disabled) event.preventDefault();
});
editor.addEventListener('close', () => document.body.classList.remove('editor-open'));
for (const field of [cardType, cardTitle, cardText]) field.addEventListener('input', updateEditorClose);

byId('undo-editor').addEventListener('click', () => {
  const id = editingId;
  const savedContent = savedEditorContent;
  const draftKey = editorContentKey(editorContent());
  run(async () => {
    await refresh();
    if (!editor.open || savedEditorContent !== savedContent || editorContentKey(editorContent()) !== draftKey) return;
    const saved = renderedCards.get(id);
    if (!saved) throw new Error('The card is no longer available.');
    loadEditor(saved.card, saved.relations);
  }, editorStatus);
});

function relationArrow(direction) {
  const superior = direction === 'superior';
  const arrow = element('span', superior ? '↑' : '↓', superior ? 'relation-up' : 'relation-down');
  arrow.setAttribute('role', 'img');
  arrow.setAttribute('aria-label', superior ? 'Superior' : 'Subordinate');
  return arrow;
}

function relationDetails(relation, card, title = card?.title ?? 'Missing card') {
  const details = element('span');
  const archived = card?.archived ? ' (archived)' : '';
  details.append(relationArrow(relation.direction), ' ', title, archived + ' · ' + relation.label);
  return details;
}

function renderRelations() {
  updateEditorClose();
  byId('relations').replaceChildren(...draftRelations.map((relation, index) => {
    const item = element('li');
    item.append(
      relationDetails(relation, cardsById.get(relation.targetId)),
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
        const remove = button('Remove ', () => removeRelation(index));
        remove.append(relationArrow(relation.direction), ' ' + relation.label);
        option.append(remove);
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
  const direction = cardForm.elements.namedItem('relation-direction').value;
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
    setDropTarget(relationZone);
  }
}
relationZone.addEventListener('dragenter', highlightRelationZone);
relationZone.addEventListener('dragover', highlightRelationZone);
relationZone.addEventListener('dragleave', event => {
  if (dropTarget === relationZone && !relationZone.contains(event.relatedTarget)) setDropTarget(null);
});
relationZone.addEventListener('drop', event => {
  if (!draggedCard || draggedCard === editingId) return;
  event.preventDefault();
  setDropTarget(null);
  const id = Number(event.dataTransfer.getData(cardDragType));
  const card = state.cards.find(item => item.id === id && !item.archived);
  if (card) chooseRelation(card);
});

let viewedCard;
let viewedRelations;

cardViewerEdit.addEventListener('click', () => {
  if (!viewedCard) return;
  const card = viewedCard;
  const relations = viewedRelations;
  cardViewer.close();
  openEditor(card, relations);
});

function openCardViewer(card, relations, images) {
  viewedCard = card;
  viewedRelations = relations;
  byId('card-viewer-type').textContent = card.type;
  byId('card-viewer-title').textContent = card.title;
  const text = byId('card-viewer-text');
  renderMarkdown(text, card.text, images);
  text.hidden = !card.text.trim();

  const thumbnails = byId('card-viewer-images');
  thumbnails.replaceChildren(...imageThumbnails(images));
  thumbnails.hidden = !images.length;

  const related = byId('card-viewer-relations');
  related.replaceChildren(...relations.map(createRelationItem));
  related.hidden = !relations.length;
  cardViewer.showModal();
}

function imageThumbnails(images) {
  return images.map((image, index) => imageThumbnail(image, () => openImageViewer(images, index)));
}

function imageThumbnail(image, onClick) {
  const thumbnail = button('', onClick);
  thumbnail.className = 'image-thumbnail';
  thumbnail.setAttribute('aria-label', 'View ' + image.name);
  thumbnail.title = image.name;
  const preview = element('img');
  preview.alt = '';
  preview.loading = 'lazy';
  preview.decoding = 'async';
  preview.draggable = false;
  preview.src = '/api/images/' + image.id;
  thumbnail.append(preview);
  return thumbnail;
}

function openImageViewer(images, index) {
  gallery = images;
  galleryIndex = index;
  previousImage.hidden = nextImage.hidden = images.length < 2;
  showGalleryImage();
  imageViewer.showModal();
}

function showGalleryImage() {
  const image = gallery[galleryIndex];
  viewerImage.alt = image.name;
  viewerImage.src = '/api/images/' + image.id;
  imageCaption.textContent = gallery.length === 1
    ? image.name
    : image.name + ' (' + (galleryIndex + 1) + ' / ' + gallery.length + ')';
}

function stepGallery(offset) {
  if (gallery.length < 2) return;
  galleryIndex = (galleryIndex + offset + gallery.length) % gallery.length;
  showGalleryImage();
}

previousImage.addEventListener('click', () => stepGallery(-1));
nextImage.addEventListener('click', () => stepGallery(1));
imageViewer.addEventListener('keydown', event => {
  if (gallery.length < 2 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
  event.preventDefault();
  stepGallery(event.key === 'ArrowLeft' ? -1 : 1);
});
imageViewer.addEventListener('close', () => {
  if (imageViewer.open) return;
  gallery = [];
  viewerImage.removeAttribute('src');
});

function renderImages() {
  const images = state.images.filter(image => image.card_id === editingId);
  byId('images').replaceChildren(...images.map((image, index) => {
    const item = element('li');
    const link = element('a', image.name);
    link.href = '/api/images/' + image.id;
    link.target = '_blank';
    link.rel = 'noopener';
    const preview = imageThumbnail(image, () => openImageViewer(images, index));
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
  const data = editorContent();
  const savedContent = savedEditorContent;
  run(async () => {
    await api('cards/' + id, 'PATCH', data);
    await refresh();
    if (editor.open && savedEditorContent === savedContent) {
      if (editorContentKey(editorContent()) === editorContentKey(data)) editor.close();
      else {
        const saved = renderedCards.get(id);
        if (saved) {
          savedEditorContent = { ...saved.card, relations: saved.relations };
          updateEditorClose();
        }
      }
    }
    report(status, 'Saved ' + data.title + '.');
  }, editorStatus);
});

function archiveSelected() {
  return run(async () => {
    const { count } = await api('archive-checked', 'POST');
    await refresh();
    if (count) report(status, count === 1 ? 'Card moved to the archive.' : count + ' cards moved to the archive.');
  });
}

byId('archive-checked').addEventListener('click', archiveSelected);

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
