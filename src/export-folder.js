import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { InputError } from './markdown.js';

export async function chooseFolder() {
  if (process.platform !== 'darwin') throw new InputError('The native folder picker requires macOS.');
  const script = `try
    return POSIX path of (choose folder with prompt "Choose a destination for the selected Atool cards")
  on error number -128
    return ""
  end try`;
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-e', script]);
    return stdout.replace(/\n$/, '') || null;
  } catch {
    throw new InputError('Could not open the macOS folder picker. Check the server’s desktop access.');
  }
}

function contains(parent, child) {
  const part = relative(parent, child);
  return part !== '..' && !part.startsWith('..' + sep) && !part.startsWith(sep);
}

function checkDestination(target, clear, protectedPaths) {
  const { folder, dev, ino } = target;
  const info = lstatSync(folder, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.dev !== dev || info.ino !== ino || realpathSync(folder) !== folder) {
    throw new InputError('The destination changed. Choose the folder again.', 409);
  }
  if (protectedPaths.some(path => {
    const canonical = existsSync(path) ? realpathSync(path) : path;
    return contains(canonical, folder) || contains(folder, canonical);
  })) {
    throw new InputError('Choose a folder outside Atool’s data and source directories.');
  }
  const home = realpathSync(homedir());
  const personal = ['Desktop', 'Documents', 'Downloads', 'Library', 'Pictures', 'Movies', 'Music', 'Public'];
  if (clear && (contains(folder, home) || (dirname(folder) === home && personal.includes(basename(folder))) ||
      dirname(dirname(folder)) === sep || existsSync(join(folder, '.git')))) {
    throw new InputError('Choose a dedicated subfolder to clear. Home, top-level and repository folders are protected.');
  }
}

// The browser can only use a short-lived selection made through the native picker.
export function folderExports(picker, protectedPaths) {
  const selections = new Map();
  async function pick() {
    const selected = await picker();
    if (!selected) return { folder: null };
    const folder = realpathSync(selected);
    const { dev, ino } = lstatSync(folder);
    const token = randomUUID();
    for (const [key, value] of selections) if (value.expires < Date.now()) selections.delete(key);
    selections.set(token, { folder, dev, ino, expires: Date.now() + 10 * 60_000 });
    return { folder, token };
  }
  function publish(store, token, clear) {
    const target = selections.get(token);
    if (!target || target.expires < Date.now()) throw new InputError('Choose the export folder again.');
    checkDestination(target, clear, protectedPaths);
    const { folder } = target;
    // Finish rendering and reading attachments before touching any existing files.
    const staged = store.exportSelected(clear ? dirname(folder) : folder);
    let backup;
    let moved = false;
    try {
      checkDestination(target, clear, protectedPaths);
      if (clear) {
        const container = mkdtempSync(join(dirname(folder), '.atool-backup-'));
        backup = join(container, basename(folder));
        renameSync(folder, backup);
        try {
          renameSync(staged.folder, folder);
          moved = true;
        } catch (error) {
          renameSync(backup, folder);
          rmdirSync(container);
          throw error;
        }
      } else {
        const copied = [];
        try {
          for (const name of readdirSync(staged.folder)) {
            const file = join(folder, name);
            copyFileSync(join(staged.folder, name), file, constants.COPYFILE_EXCL);
            copied.push(file);
          }
        } catch (error) {
          for (const file of copied) unlinkSync(file);
          if (error.code === 'EEXIST') throw new InputError('A file with that name already exists. Choose another folder or enable clearing.', 409);
          throw error;
        }
      }
      selections.delete(token);
      return { folder, count: staged.count, backup };
    } finally {
      if (!moved) rmSync(staged.folder, { recursive: true, force: true });
    }
  }
  return { pick, publish };
}
