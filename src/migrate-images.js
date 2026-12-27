import { rmSync } from 'node:fs';
import { validatePngBytes, LINKED_PNG_LIMIT } from './png.js';
import { saveImage } from './project-images.js';

const imageTable = `CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id),
  name TEXT NOT NULL,
  path TEXT NOT NULL CHECK (length(path) = 75 AND path GLOB 'images/*.png'
    AND substr(path, 8, 64) NOT GLOB '*[^a-f0-9]*')
) STRICT;`;

export function migrateImages(db, directory) {
  const created = [];
  let legacy;
  db.exec('BEGIN IMMEDIATE');
  try {
    legacy = db.prepare("SELECT 1 FROM pragma_table_info('images') WHERE name = 'bytes'").get();
    if (legacy) db.exec('ALTER TABLE images RENAME TO legacy_images');
    db.exec(imageTable);
    if (legacy) {
      const insert = db.prepare('INSERT INTO images (id, card_id, name, path) VALUES (?, ?, ?, ?)');
      for (const row of db.prepare('SELECT * FROM legacy_images').iterate()) {
        const bytes = validatePngBytes(Buffer.from(row.bytes), LINKED_PNG_LIMIT);
        insert.run(row.id, row.card_id, row.name, saveImage(directory, bytes, created));
      }
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Image migration would break a reference.');
      db.exec('DROP TABLE legacy_images');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    for (const file of created) rmSync(file, { force: true });
    throw error;
  }
  if (legacy) db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
}
