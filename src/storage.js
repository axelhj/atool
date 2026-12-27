import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import {
  CARD_TYPES, COLUMNS, ROWS, InputError, inline, parseMarkdown,
  relationEdge, validateCard, validateRelation, writeMarkdown,
} from './markdown.js';
import { LINKED_PNG_LIMIT, validatePng, validatePngBytes } from './png.js';
import { linkedPngPaths, rewritePngLinks } from './png-links.js';
import { discardImage, saveImage, readImage, readUpload } from './project-images.js';
import { migrateImages } from './migrate-images.js';

const CELL_COUNT = COLUMNS * ROWS;

const escapeMarkdown = value => String(value).replace(/[\`*_{}\[\]<>#!|]/g, '\$&');
const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

function cardTable(name) {
  return `CREATE TABLE IF NOT EXISTS ${name} (
      id INTEGER PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN (${CARD_TYPES.map(type => "'" + type + "'").join(', ')})),
      title TEXT NOT NULL UNIQUE CHECK (length(title) > 0),
      text TEXT NOT NULL,
      cell INTEGER CHECK (cell BETWEEN 0 AND ${CELL_COUNT - 1}),
      position INTEGER CHECK (position >= 0),
      selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      CHECK (
        (archived = 1 AND cell IS NULL AND position IS NULL AND selected = 0)
        OR (archived = 0 AND ((cell IS NULL) = (position IS NULL)))
      )
    ) STRICT;`;
}

function migrateBoard(db) {
  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version < 2) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'cards'").get()) {
        db.exec(cardTable('new_cards'));
        if (version === 0) db.exec(`
          WITH mapped AS (
            SELECT *, (cell / 10) * ${COLUMNS} + (cell % 10) / 2 AS new_cell
            FROM cards
          ), ordered AS (
            SELECT *, row_number() OVER (PARTITION BY new_cell ORDER BY cell, position, id) - 1 AS new_position
            FROM mapped
          )
          INSERT INTO new_cards (id, type, title, text, cell, position, selected, archived)
          SELECT id, type, title, text, new_cell,
            CASE WHEN new_cell IS NOT NULL THEN new_position END, selected, archived
          FROM ordered;
        `);
        else db.exec(`
          INSERT INTO new_cards (id, type, title, text, cell, position, selected, archived)
          SELECT id, type, title, text, cell, position, selected, archived FROM cards;
        `);
        db.exec(`
          DROP TABLE cards;
          ALTER TABLE new_cards RENAME TO cards;
        `);
        if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Card migration would break a relationship or attachment.');
      }
      db.exec('PRAGMA user_version = 2;');
    }
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function openStore(filename, imageDirectory = join(dirname(filename), 'images')) {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  migrateBoard(db);
  // Rename legacy tables in place so IDs, membership, selection and sequences survive.
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chunks'").get()) {
      for (const table of ['chunks', 'chunk_cards']) {
        for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
          db.exec(`DROP TRIGGER IF EXISTS export_${table}_${event}`);
        }
      }
      db.exec(`ALTER TABLE chunks RENAME TO stages;
        ALTER TABLE chunk_cards RENAME TO stage_cards;
        ALTER TABLE stage_cards RENAME COLUMN chunk_id TO stage_id;`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  db.exec(`
    ${cardTable('cards')}
    CREATE INDEX IF NOT EXISTS board_order ON cards (cell, position);
    CREATE TABLE IF NOT EXISTS staging_order (
      card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK (position >= 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS relations (
      superior INTEGER NOT NULL REFERENCES cards(id),
      subordinate INTEGER NOT NULL REFERENCES cards(id),
      label TEXT NOT NULL CHECK (length(label) > 0),
      PRIMARY KEY (superior, subordinate, label),
      CHECK (superior <> subordinate)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS stages (id INTEGER PRIMARY KEY AUTOINCREMENT) STRICT;
    CREATE TABLE IF NOT EXISTS stage_cards (
      stage_id INTEGER NOT NULL REFERENCES stages(id) ON DELETE CASCADE,
      card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK (position >= 0),
      selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
      PRIMARY KEY (stage_id, card_id)
    ) STRICT;
  `);
  if (!db.prepare('PRAGMA table_info(stage_cards)').all().some(column => column.name === 'selected')) {
    db.exec('ALTER TABLE stage_cards ADD COLUMN selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1))');
  }

  try {
    migrateImages(db, imageDirectory);
  } catch (error) {
    db.close();
    throw error;
  }

  function transaction(work) {
    const created = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work(created);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      for (const file of created) rmSync(file, { force: true });
      throw error;
    }
  }

  // Triggers invalidate exports after writes, including writes from other SQLite connections.
  db.exec(`CREATE TABLE IF NOT EXISTS export_revision (id INTEGER PRIMARY KEY, version INTEGER NOT NULL);
    INSERT OR IGNORE INTO export_revision VALUES (1, 0);`);
  for (const table of ['cards', 'relations', 'images', 'stages', 'stage_cards']) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TRIGGER IF NOT EXISTS export_${table}_${event} AFTER ${event} ON ${table}
        BEGIN UPDATE export_revision SET version = version + 1 WHERE id = 1; END;`);
    }
  }
  let exportCache;
  function exportSource() {
    return transaction(() => {
      const { version } = db.prepare('SELECT version FROM export_revision WHERE id = 1').get();
      if (exportCache?.version !== version) {
        exportCache = { version, ...snapshot() };
      }
      return exportCache;
    });
  }

  function getCard(id, active = false) {
    const card = db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
    if (!card || (active && card.archived)) throw new InputError('Card not found.', 404);
    return card;
  }

  function snapshot() {
    return {
      cards: db.prepare(`SELECT cards.* FROM cards LEFT JOIN staging_order ON staging_order.card_id = cards.id
        ORDER BY cards.archived, cards.cell, cards.position, staging_order.position IS NULL,
          staging_order.position, cards.id`).all(),
      relations: db.prepare('SELECT * FROM relations ORDER BY superior, subordinate, label').all(),
      images: db.prepare('SELECT id, card_id, name FROM images ORDER BY id').all(),
      stages: db.prepare('SELECT id FROM stages ORDER BY id').all().map(stage => ({
        ...stage, cardIds: db.prepare('SELECT card_id FROM stage_cards WHERE stage_id = ? ORDER BY position, card_id')
          .all(stage.id).map(row => row.card_id),
        selectedCardIds: db.prepare('SELECT card_id FROM stage_cards WHERE stage_id = ? AND selected = 1 ORDER BY position, card_id')
          .all(stage.id).map(row => row.card_id),
      })),
      receipt: JSON.parse(db.prepare("SELECT value FROM metadata WHERE key = 'receipt'").get()?.value ?? 'null'),
    };
  }

  function addToStage(stageId, ids) {
    if (stageId !== null && (!Number.isSafeInteger(stageId) || stageId < 1)) throw new InputError('Invalid stage number.');
    if (ids === undefined) {
      const selected = new Set(selectedCardIds());
      ids = snapshot().cards.filter(card => selected.has(card.id)).map(card => card.id);
    }
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
      throw new InputError('Select at least one active card.');
    }
    return transaction(() => {
      for (const id of ids) getCard(id, true);
      if (stageId === null) stageId = Number(db.prepare('INSERT INTO stages DEFAULT VALUES').run().lastInsertRowid);
      else if (!db.prepare('SELECT 1 FROM stages WHERE id = ?').get(stageId)) {
        db.prepare('INSERT INTO stages (id) VALUES (?)').run(stageId);
      }
      let position = db.prepare('SELECT coalesce(max(position), -1) + 1 AS next FROM stage_cards WHERE stage_id = ?').get(stageId).next;
      const insert = db.prepare('INSERT OR IGNORE INTO stage_cards (stage_id, card_id, position) VALUES (?, ?, ?)');
      let count = 0;
      for (const id of new Set(ids)) count += Number(insert.run(stageId, id, position++).changes);
      return { id: stageId, count };
    });
  }

  function selectedCardIds() {
    return db.prepare(`SELECT id FROM cards WHERE archived = 0 AND
      (selected = 1 OR id IN (SELECT card_id FROM stage_cards WHERE selected = 1)) ORDER BY id`).all().map(row => row.id);
  }

  function removeFromStage(stageId, cardId) {
    if (!Number.isSafeInteger(stageId) || stageId < 1 || !Number.isSafeInteger(cardId) || cardId < 1) {
      throw new InputError('Invalid stage or card number.');
    }
    return transaction(() => {
      if (!db.prepare('SELECT 1 FROM stage_cards WHERE stage_id = ? AND card_id = ?').get(stageId, cardId)) {
        throw new InputError('Card not found in stage.', 404);
      }
      db.prepare('DELETE FROM stage_cards WHERE stage_id = ? AND card_id = ?').run(stageId, cardId);
      const remaining = db.prepare('SELECT 1 FROM stage_cards WHERE stage_id = ?').get(stageId);
      if (!remaining) db.prepare('DELETE FROM stages WHERE id = ?').run(stageId);
      return { removed: true, stageDeleted: !remaining };
    });
  }

  function checkTitle(title, id = 0) {
    if (db.prepare('SELECT 1 FROM cards WHERE title = ? AND id <> ?').get(title, id)) {
      throw new InputError('A card with that title already exists.', 409);
    }
  }

  function insertCard({ type, title, text }) {
    return Number(db.prepare('INSERT INTO cards (type, title, text) VALUES (?, ?, ?)')
      .run(type, title, text).lastInsertRowid);
  }

  function createBlankCard() {
    return transaction(() => {
      const exists = db.prepare('SELECT 1 FROM cards WHERE title = ?');
      let title = 'New card';
      for (let suffix = 2; exists.get(title); suffix++) title = 'New card ' + suffix;
      return insertCard({ type: 'Plan', title, text: '' });
    });
  }

  function createReport({ title, text, stageId = null }) {
    return transaction(() => {
      if (stageId !== null && !db.prepare('SELECT 1 FROM stages WHERE id = ?').get(stageId)) {
        throw new InputError('Stage not found.', 404);
      }
      const base = validateCard({ type: 'Article', title, text }).title;
      const exists = db.prepare('SELECT 1 FROM cards WHERE title = ?');
      for (let suffix = 2; exists.get(title); suffix++) {
        const ending = ' (' + suffix + ')';
        title = base.slice(0, 160 - ending.length) + ending;
      }
      const id = insertCard({ type: 'Article', title, text });
      if (stageId !== null) {
        const { position } = db.prepare('SELECT coalesce(max(position), -1) + 1 AS position FROM stage_cards WHERE stage_id = ?').get(stageId);
        db.prepare('INSERT INTO stage_cards (stage_id, card_id, position) VALUES (?, ?, ?)').run(stageId, id, position);
      }
      return { id, title, type: 'Article', stageId };
    });
  }

  function renameCard(id, title) {
    transaction(() => {
      const updated = validateCard({ ...getCard(id, true), title });
      checkTitle(updated.title, id);
      db.prepare('UPDATE cards SET title = ? WHERE id = ?').run(updated.title, id);
    });
  }

  function insertEdge({ superior, subordinate, label }) {
    db.prepare('INSERT INTO relations VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(superior, subordinate, label);
  }

  function saveRelations(id, relations) {
    if (!Array.isArray(relations)) throw new InputError('Expected an array of relations.');
    const previous = db.prepare('SELECT * FROM relations WHERE superior = ? OR subordinate = ?').all(id, id);
    const edges = relations.map(relation => {
      const validated = validateRelation(relation);
      if (!Number.isSafeInteger(relation.targetId) || relation.targetId < 1) {
        throw new InputError('Each relation must reference a card ID.');
      }
      const target = getCard(relation.targetId);
      const edge = relationEdge(id, target.id, validated);
      if (target.archived && !previous.some(old => old.superior === edge.superior &&
          old.subordinate === edge.subordinate && old.label === edge.label)) {
        throw new InputError('New relations require an active card.');
      }
      return edge;
    });
    db.prepare('DELETE FROM relations WHERE superior = ? OR subordinate = ?').run(id, id);
    edges.forEach(insertEdge);
  }

  function saveCard(input, id) {
    const card = validateCard(input);
    return transaction(() => {
      if (id) getCard(id, true);
      checkTitle(card.title, id);
      if (id) {
        db.prepare('UPDATE cards SET type = ?, title = ?, text = ? WHERE id = ?')
          .run(card.type, card.title, card.text, id);
      } else {
        id = insertCard(card);
      }
      if (Object.hasOwn(input, 'relations')) saveRelations(id, input.relations);
      return id;
    });
  }

  function importCards(files, scratch) {
    if (!Array.isArray(files) || !files.length || files.length > 500) {
      throw new InputError('Provide a batch of 1–500 Markdown files.');
    }
    const promoted = new Set();
    const result = transaction(created => {
      const existing = new Map(db.prepare('SELECT id, title FROM cards').all().map(row => [row.title, row.id]));
      const seen = new Set();
      const candidates = new Map();
      const entries = files.map((file, index) => {
        const name = typeof file?.name === 'string' && file.name.trim()
          ? file.name.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 255)
          : 'File ' + (index + 1);
        const entry = { name };
        try {
          if (!/\.(?:md|markdown)$/i.test(name)) throw new InputError('Expected a Markdown file extension.');
          if (file.error) throw new InputError('The file could not be read as UTF-8 Markdown.');
          if (typeof file.imageError === 'string') throw new InputError('Linked PNG: ' + file.imageError.slice(0, 300));
          const card = parseMarkdown(file.text);
          if (existing.has(card.title) || seen.has(card.title)) throw new InputError('Duplicate title “' + card.title + '”.');
          seen.add(card.title);
          if (card.relations.some(relation => relation.title === card.title)) {
            throw new InputError('A card cannot be related to itself.');
          }
          const images = linkedPngPaths(card.text).map(path => {
            const hash = file.images && Object.hasOwn(file.images, path) ? file.images[path] : null;
            if (!hash) {
              throw new InputError('Linked PNG “' + path + '” is missing. Import the folder containing the Markdown and PNG files together.');
            }
            readUpload(scratch, imageDirectory, hash);
            return { name: inline(posix.basename(path), 'PNG filename', 220), hash };
          });
          candidates.set(card.title, { card, entry, images });
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          entry.error = error.message;
        }
        return entry;
      });

      // Removing an invalid candidate can invalidate cards that refer to it.
      let changed;
      do {
        changed = false;
        for (const [title, { card, entry }] of candidates) {
          const missing = card.relations.find(relation => !existing.has(relation.title) && !candidates.has(relation.title));
          if (!missing) continue;
          entry.error = 'Related card “' + missing.title + '” is missing or rejected.';
          candidates.delete(title);
          changed = true;
        }
      } while (changed);

      for (const [title, { card, entry }] of candidates) {
        entry.cardId = insertCard(card);
        existing.set(title, entry.cardId);
      }
      const insertImage = db.prepare('INSERT INTO images (card_id, name, path) VALUES (?, ?, ?)');
      for (const { card, entry, images } of candidates.values()) {
        for (const relation of card.relations) insertEdge(relationEdge(entry.cardId, existing.get(relation.title), relation));
        for (const image of images) {
          const bytes = readUpload(scratch, imageDirectory, image.hash);
          const path = saveImage(imageDirectory, validatePngBytes(bytes, LINKED_PNG_LIMIT), created);
          insertImage.run(entry.cardId, image.name, path);
          promoted.add(path);
        }
      }
      const receipt = { timestamp: new Date().toISOString(), entries };
      db.prepare(`INSERT INTO metadata VALUES ('receipt', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`)
        .run(JSON.stringify(receipt));
      return receipt;
    });
    if (scratch) {
      for (const path of promoted) discardImage(scratch, path);
    }
    return result;
  }

  function cellIds(cell, excluded = null) {
    if (cell === null) {
      return db.prepare(`SELECT cards.id FROM cards LEFT JOIN staging_order ON staging_order.card_id = cards.id
        WHERE cards.cell IS NULL AND cards.archived = 0 AND cards.id IS NOT ?
        ORDER BY staging_order.position IS NULL, staging_order.position, cards.id`)
        .all(excluded).map(row => row.id);
    }
    return db.prepare('SELECT id FROM cards WHERE cell = ? AND id IS NOT ? ORDER BY position').all(cell, excluded)
      .map(row => row.id);
  }

  function place(cell, ids) {
    const update = db.prepare('UPDATE cards SET cell = ?, position = ? WHERE id = ?');
    ids.forEach((id, position) => update.run(cell, position, id));
  }

  function moveCard(id, cell, beforeId) {
    if (cell !== null && (!Number.isInteger(cell) || cell < 0 || cell >= CELL_COUNT)) {
      throw new InputError('Invalid board cell.');
    }
    return transaction(() => {
      const card = getCard(id, true);
      const destination = cellIds(cell, id);
      const cells = [{ cell, ids: destination }];
      if (beforeId === id && cell === card.cell) {
        cells[0].ids = cellIds(cell, 0);
        return { from: card.cell, cells };
      }
      const index = beforeId == null ? destination.length : destination.indexOf(beforeId);
      if (index === -1) throw new InputError('The target card is no longer in that cell.', 409);
      destination.splice(index, 0, id);
      if (card.cell !== null && card.cell !== cell) {
        const remaining = cellIds(card.cell, id);
        place(card.cell, remaining);
        cells.push({ cell: card.cell, ids: remaining });
      }
      if (cell === null) {
        db.prepare('UPDATE cards SET cell = NULL, position = NULL WHERE id = ?').run(id);
        const order = db.prepare(`INSERT INTO staging_order (card_id, position) VALUES (?, ?)
          ON CONFLICT (card_id) DO UPDATE SET position = excluded.position`);
        destination.forEach((cardId, position) => order.run(cardId, position));
      } else {
        if (card.cell === null) db.prepare('DELETE FROM staging_order WHERE card_id = ?').run(id);
        place(cell, destination);
      }
      return { from: card.cell, cells };
    });
  }

  function selectCard(id, selected) {
    if (typeof selected !== 'boolean') throw new InputError('Selection must be true or false.');
    selectCards([id], selected ? 'add' : 'remove');
  }

  function selectCards(ids, mode, stageId = null, resetAll = false) {
    if (!Array.isArray(ids) || !ids.every(id => Number.isSafeInteger(id) && id > 0) ||
        !['replace', 'add', 'remove'].includes(mode)) throw new InputError('Invalid card selection.');
    if (typeof resetAll !== 'boolean' || (resetAll && mode !== 'replace')) throw new InputError('Invalid selection reset.');
    transaction(() => {
      if (resetAll) db.exec('UPDATE cards SET selected = 0 WHERE selected = 1; UPDATE stage_cards SET selected = 0 WHERE selected = 1;');
      if (stageId !== null) {
        if (!Number.isSafeInteger(stageId) || stageId < 1) throw new InputError('Invalid stage number.');
        if (!db.prepare('SELECT 1 FROM stages WHERE id = ?').get(stageId)) throw new InputError('Stage not found.', 404);
        for (const id of new Set(ids)) {
          getCard(id, true);
          if (!db.prepare('SELECT 1 FROM stage_cards WHERE stage_id = ? AND card_id = ?').get(stageId, id)) {
            throw new InputError('Card not found in stage.', 404);
          }
        }
        if (mode === 'replace') db.prepare('UPDATE stage_cards SET selected = 0 WHERE stage_id = ?').run(stageId);
        const update = db.prepare('UPDATE stage_cards SET selected = ? WHERE stage_id = ? AND card_id = ?');
        for (const id of new Set(ids)) update.run(Number(mode !== 'remove'), stageId, id);
        return;
      }
      if (mode === 'replace') db.exec('UPDATE cards SET selected = 0 WHERE selected = 1');
      const update = db.prepare('UPDATE cards SET selected = ? WHERE id = ?');
      for (const id of new Set(ids)) {
        getCard(id, true);
        update.run(Number(mode !== 'remove'), id);
      }
    });
  }

  function moveSelected(cell) {
    if (!Number.isInteger(cell) || cell < 0 || cell >= CELL_COUNT) throw new InputError('Invalid board cell.');
    return transaction(() => {
      const cards = db.prepare(`SELECT cards.id, cards.cell FROM cards
        LEFT JOIN staging_order ON staging_order.card_id = cards.id
        WHERE cards.archived = 0 AND (cards.selected = 1 OR cards.id IN (SELECT card_id FROM stage_cards WHERE selected = 1)) AND cards.cell IS NOT ?
        ORDER BY cards.cell, cards.position, staging_order.position IS NULL, staging_order.position, cards.id`
      ).all(cell);
      if (!cards.length) return 0;
      place(cell, [...cellIds(cell), ...cards.map(card => card.id)]);
      const removeStagingOrder = db.prepare('DELETE FROM staging_order WHERE card_id = ?');
      for (const card of cards) {
        if (card.cell === null) removeStagingOrder.run(card.id);
      }
      const sources = new Set(cards.map(card => card.cell));
      sources.delete(null);
      for (const source of sources) place(source, cellIds(source));
      return cards.length;
    });
  }

  function archiveCard(id) {
    db.prepare('UPDATE stage_cards SET selected = 0 WHERE card_id = ?').run(id);
    db.prepare('DELETE FROM staging_order WHERE card_id = ?').run(id);
    db.prepare('UPDATE cards SET archived = 1, selected = 0, cell = NULL, position = NULL WHERE id = ?').run(id);
  }

  function archiveChecked() {
    return transaction(() => {
      const selected = new Set(selectedCardIds());
      const cards = snapshot().cards.filter(card => selected.has(card.id));
      for (const { id } of cards) archiveCard(id);
      const cells = new Set(cards.map(card => card.cell));
      cells.delete(null);
      for (const cell of cells) place(cell, cellIds(cell));
      return cards.length;
    });
  }

  function setArchived(id, archived) {
    transaction(() => {
      const card = getCard(id);
      if (Boolean(card.archived) === archived) return;
      if (archived) {
        archiveCard(id);
        if (card.cell !== null) place(card.cell, cellIds(card.cell, id));
      } else {
        db.prepare('UPDATE cards SET archived = 0 WHERE id = ?').run(id);
      }
    });
  }

  function addImage(id, input) {
    const name = inline(input?.name, 'PNG filename', 220);
    if (!/\.png$/i.test(name) || /[/\\]/.test(name)) throw new InputError('Expected a PNG filename.');
    const bytes = validatePng(input.data);
    return transaction(created => {
      getCard(id, true);
      const path = saveImage(imageDirectory, bytes, created);
      return Number(db.prepare('INSERT INTO images (card_id, name, path) VALUES (?, ?, ?)').run(id, name, path).lastInsertRowid);
    });
  }

  function getImage(id) {
    const image = db.prepare('SELECT * FROM images WHERE id = ?').get(id);
    if (!image) throw new InputError('Image not found.', 404);
    return { ...image, bytes: readImage(imageDirectory, image.path) };
  }

  function backfillLinkedImage(cardId, name, bytes) {
    return transaction(created => {
      getCard(cardId);
      const path = saveImage(imageDirectory, validatePngBytes(bytes, LINKED_PNG_LIMIT), created);
      return Boolean(db.prepare(`INSERT INTO images (card_id, name, path)
        SELECT ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM images WHERE card_id = ? AND name = ? AND path = ?
        )`).run(cardId, name, path, cardId, name, path).changes);
    });
  }

  function removeImage(cardId, imageId) {
    const removed = transaction(() => {
      getCard(cardId, true);
      const row = db.prepare('DELETE FROM images WHERE id = ? AND card_id = ? RETURNING path').get(imageId, cardId);
      if (!row) throw new InputError('Image not found on this card.', 404);
      return row.path;
    });
    // Commit the detach first. Check again under a write lock in case another
    // card (including an archived one) still needs the file.
    transaction(() => {
      if (!db.prepare('SELECT 1 FROM images WHERE path = ?').get(removed)) discardImage(imageDirectory, removed);
    });
  }

  function receiptMarkdown() {
    const receipt = snapshot().receipt;
    if (!receipt) throw new InputError('Drop Markdown files to create a receipt.', 404);
    const accepted = receipt.entries.filter(entry => !entry.error);
    const rejected = receipt.entries.filter(entry => entry.error);
    return ['# Import receipt', '', receipt.timestamp, '',
      '## Accepted (' + accepted.length + ')', '',
      ...accepted.map(entry => '- ' + escapeMarkdown(entry.name)),
      '', '## Rejected (' + rejected.length + ')', '',
      ...rejected.map(entry => '- ' + escapeMarkdown(entry.name) + ' — ' + escapeMarkdown(entry.error)), ''].join('\n');
  }

  function exportSelected(root) {
    const { cards, relations, images } = snapshot();
    const selectedIds = new Set(selectedCardIds());
    const selected = cards.filter(card => selectedIds.has(card.id));
    if (!selected.length) throw new InputError('Select at least one card to export.');
    const titles = new Map(cards.map(card => [card.id, card.title]));
    mkdirSync(root, { recursive: true });
    const date = new Date().toISOString().slice(0, 10);
    const folder = mkdtempSync(join(root, 'cards-' + date + '-'));
    const index = ['# Exported cards', ''];
    const filenames = new Set(['index.md']);
    const uniqueFilename = (title, extension) => {
      const base = slug(title) || 'card';
      let name = base + extension;
      for (let suffix = 2; filenames.has(name); suffix++) name = base + '-' + suffix + extension;
      filenames.add(name);
      return name;
    };
    try {
      for (const card of selected) {
        const filename = uniqueFilename(card.title, '.md');
        const links = relations.filter(edge => edge.superior === card.id || edge.subordinate === card.id).map(edge => {
          const otherIsSubordinate = edge.superior === card.id;
          return {
            title: titles.get(otherIsSubordinate ? edge.subordinate : edge.superior),
            direction: otherIsSubordinate ? 'subordinate' : 'superior',
            label: edge.label,
          };
        });
        const imagePaths = new Map();
        const attachments = [];
        index.push('- [' + escapeMarkdown(card.title) + '](' + filename + ')');
        for (const image of images.filter(item => item.card_id === card.id)) {
          const asset = uniqueFilename(card.title, '.png');
          writeFileSync(join(folder, asset), getImage(image.id).bytes);
          const path = './' + asset;
          if (!imagePaths.has(image.name)) imagePaths.set(image.name, []);
          imagePaths.get(image.name).push(path);
          attachments.push({ path, name: image.name });
          index.push('  - [' + escapeMarkdown(image.name) + '](' + path + ')');
        }
        const destinations = new Map();
        for (const path of linkedPngPaths(card.text)) {
          const assets = imagePaths.get(posix.basename(path).trim());
          if (assets?.length) destinations.set(path, assets.length > 1 ? assets.shift() : assets[0]);
        }
        let text = rewritePngLinks(card.text, path => destinations.get(path));
        const represented = new Set(destinations.values());
        const missing = attachments.filter(image => !represented.has(image.path));
        if (missing.length) {
          text = text.trimEnd() + (text.trim() ? '\n\n' : '') +
            missing.map(image => '[' + escapeMarkdown(image.name) + '](' + image.path + ')').join('\n');
        }
        writeFileSync(join(folder, filename), writeMarkdown({ ...card, text }, links), 'utf8');
      }
      writeFileSync(join(folder, 'INDEX.md'), index.concat('').join('\n'), 'utf8');
    } catch (error) {
      // Only remove files in the newly created export folder.
      for (const entry of readdirSync(folder)) unlinkSync(join(folder, entry));
      rmdirSync(folder);
      throw error;
    }
    return { folder, count: selected.length };
  }

  return {
    snapshot, exportSource, addToStage, removeFromStage, createBlankCard, createReport, renameCard, saveCard, importCards, moveCard, moveSelected, selectCard, selectCards,
    setArchived, archiveChecked,
    addImage, getImage, backfillLinkedImage, removeImage, receiptMarkdown, exportSelected, close: () => db.close(),
  };
}
