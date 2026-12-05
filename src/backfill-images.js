import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError, inline, parseMarkdown } from './markdown.js';
import { linkedPngPaths } from './png-links.js';
import { LINKED_PNG_LIMIT } from './png.js';
import { copyLinkedPng } from './project-images.js';
import { openStore } from './storage.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const docs = realpathSync(process.argv[2] ?? join(root, '..', 'claudium', 'docs'));
const database = resolve(process.argv[3] ?? join(root, 'data', 'atool.sqlite'));
const imageDirectory = resolve(process.argv[4] ?? join(root, 'images'));
if (!existsSync(database)) throw new Error('Database does not exist: ' + database);

const sourceFolders = new Map();
for (const entry of readdirSync(docs, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(?:md|markdown)$/i.test(entry.name)) continue;
  const file = join(entry.parentPath, entry.name);
  try {
    const { title } = parseMarkdown(readFileSync(file, 'utf8'));
    if (!sourceFolders.has(title)) sourceFolders.set(title, new Set());
    sourceFolders.get(title).add(dirname(file));
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
  }
}

function findImage(title, path) {
  const folders = sourceFolders.get(title) ?? [join(docs, 'cards'), docs];
  const matches = new Set();
  for (const folder of folders) {
    const candidate = resolve(folder, path);
    if (!existsSync(candidate)) continue;
    const file = realpathSync(candidate);
    const location = relative(docs, file);
    if (!location || location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) continue;
    if (statSync(file).isFile()) matches.add(file);
  }
  if (matches.size !== 1) throw new Error(matches.size ? 'Ambiguous PNG' : 'Missing PNG');
  return [...matches][0];
}

const store = openStore(database);
let added = 0;
let existing = 0;
let failed = 0;
try {
  for (const card of store.snapshot().cards) {
    for (const path of linkedPngPaths(card.text)) {
      try {
        const file = findImage(card.title, path);
        if (statSync(file).size > LINKED_PNG_LIMIT) throw new Error('PNG exceeds 10 MiB');
        const name = inline(path.split('/').at(-1), 'PNG filename', 220);
        const { bytes } = copyLinkedPng(imageDirectory, readFileSync(file, 'base64'));
        if (store.backfillLinkedImage(card.id, name, bytes)) added++;
        else existing++;
      } catch (error) {
        failed++;
        console.error('Card ' + card.id + ' (' + card.title + '), ' + path + ': ' + error.message);
      }
    }
  }
} finally {
  store.close();
}
console.log('Added ' + added + ' attachments, found ' + existing + ' already attached, ' + failed + ' unresolved.');
if (failed) process.exitCode = 1;
