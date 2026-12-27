import { createHash, randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InputError } from './markdown.js';
import { LINKED_PNG_LIMIT } from './png.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function imageFile(directory, path) {
  if (!/^images\/[a-f0-9]{64}\.png$/.test(path)) throw new InputError('Invalid PNG reference.');
  return join(directory, path.slice('images/'.length));
}

export function readImage(directory, path) {
  const file = imageFile(directory, path);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) throw new InputError('The referenced PNG is missing. Upload it again.', 404);
  if (!info.isFile() || info.size > LINKED_PNG_LIMIT) throw new InputError('Invalid PNG file.');
  const bytes = readFileSync(file);
  if (path !== 'images/' + digest(bytes) + '.png') throw new InputError('PNG contents have changed.');
  return bytes;
}

// Publish a complete file without replacing an existing attachment, even on a race.
export function saveImage(directory, bytes, created) {
  const path = 'images/' + digest(bytes) + '.png';
  const file = imageFile(directory, path);
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    const temporary = join(directory, randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', flush: true });
      linkSync(temporary, file);
      created?.push(file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  if (!readImage(directory, path).equals(bytes)) throw new Error('PNG verification failed.');
  return path;
}

export function readUpload(scratch, directory, hash) {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new InputError('Invalid PNG reference.');
  const path = 'images/' + hash + '.png';
  const source = scratch && lstatSync(imageFile(scratch, path), { throwIfNoEntry: false }) ? scratch : directory;
  // Both sources hold validated bytes. Verify their digest again before use.
  return readImage(source, path);
}

export function discardImage(directory, path) {
  rmSync(imageFile(directory, path), { force: true });
}
