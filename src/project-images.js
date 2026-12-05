import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InputError } from './markdown.js';
import { LINKED_PNG_LIMIT, validatePng } from './png.js';

export function copyLinkedPng(directory, data) {
  const bytes = validatePng(data, LINKED_PNG_LIMIT);
  const hash = createHash('sha256').update(bytes).digest('hex');
  mkdirSync(directory, { recursive: true });
  const destination = join(directory, hash + '.png');
  if (!existsSync(destination)) {
    const temporary = join(directory, randomUUID() + '.tmp');
    try {
      writeFileSync(temporary, bytes, { flag: 'wx' });
      renameSync(temporary, destination);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return { hash, bytes };
}

export function linkedPngFile(directory, hash) {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new InputError('Invalid PNG reference.');
  try {
    const file = join(directory, hash + '.png');
    const info = statSync(file);
    if (!info.isFile() || info.size > LINKED_PNG_LIMIT) throw new InputError('Invalid PNG reference.');
    return file;
  } catch (error) {
    if (error.code === 'ENOENT') throw new InputError('The linked PNG was not uploaded.');
    throw error;
  }
}
