import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../storage.js';

test('renames legacy tables preserving IDs, order, selections, triggers and sequence across restarts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'atool-migration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'db.sqlite');
  let store = openStore(filename);
  const a = store.saveCard({ type: 'Article', title: 'First', text: '' });
  const b = store.saveCard({ type: 'Article', title: 'Second', text: '' });
  store.addToStage(null, [b, a]);
  store.selectCards([a], 'replace', 1);
  const expected = store.snapshot().stages;
  store.close();
  const db = new DatabaseSync(filename);
  db.exec(`ALTER TABLE stages RENAME TO chunks;
    ALTER TABLE stage_cards RENAME TO chunk_cards;
    ALTER TABLE chunk_cards RENAME COLUMN stage_id TO chunk_id;`);
  for (const table of ['stages', 'stage_cards']) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`DROP TRIGGER export_${table}_${event}`);
    }
  }
  db.exec(`CREATE TRIGGER export_chunks_INSERT AFTER INSERT ON chunks
    BEGIN UPDATE export_revision SET version = version + 1 WHERE id = 1; END;
    INSERT INTO chunks (id) VALUES (10); DELETE FROM chunks WHERE id = 10;`);
  db.close();
  store = openStore(filename);
  try {
    assert.deepEqual(store.snapshot().stages, expected);
    const before = store.exportSource().version;
    assert.equal(store.addToStage(null, [a]).id, 11);
    assert.ok(store.exportSource().version > before);
  } finally { store.close(); }
  store = openStore(filename);
  try { assert.deepEqual(store.snapshot().stages[0], expected[0]); }
  finally { store.close(); }
  const migrated = new DatabaseSync(filename);
  try {
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(migrated.prepare("SELECT name FROM sqlite_schema WHERE name LIKE '%chunk%'").all(), []);
  } finally { migrated.close(); }
});
