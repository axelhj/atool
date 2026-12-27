import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError } from './markdown.js';
import { openStore } from './storage.js';
import { LINKED_PNG_LIMIT, validatePng } from './png.js';
import { saveImage } from './project-images.js';
import { chooseFolder, folderExports } from './export-folder.js';
import { createAgentApi } from './localhost-api.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const jsonType = 'application/json; charset=utf-8';
const markdownType = 'text/markdown; charset=utf-8';
const javascriptType = 'text/javascript; charset=utf-8';
const assets = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/graph', ['public/graph.html', 'text/html; charset=utf-8']],
  ['/help', ['public/help.html', 'text/html; charset=utf-8']],
  ['/api/openapi.json', ['openapi-board.json', jsonType]],
  ['/styles.css', ['public/styles.css', 'text/css; charset=utf-8']],
  ['/board.js', ['src/public/board.js', javascriptType]],
  ['/render-markdown.js', ['src/public/render-markdown.js', javascriptType]],
  ['/graph.js', ['src/public/graph.js', javascriptType]],
  ['/relationship-visibility.js', ['src/public/relationship-visibility.js', javascriptType]],
  ['/search.js', ['src/public/search.js', javascriptType]],
  ['/markdown.js', ['src/markdown.js', javascriptType]],
  ['/png-links.js', ['src/png-links.js', javascriptType]],
  ['/vendor/svg-graph.js', ['src/public/vendor/svg-graph.js', javascriptType]],
]);

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new InputError('Expected an application/json body.', 415);
  }
  const stages = [];
  let size = 0;
  for await (const stage of request.iterator({ destroyOnReturn: false })) {
    size += stage.length;
    if (size > 16 * 1024 * 1024) {
      request.resume();
      throw new InputError('Request exceeds 16 MiB.', 413);
    }
    stages.push(stage);
  }
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(stages)));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new InputError('Expected a valid UTF-8 JSON object.');
  }
}

export function createApp({
  database = join(root, 'data', 'atool.sqlite'),
  exportRoot = join(root, 'exports'),
  imageDirectory = join(dirname(database), 'images'),
  agentExportRoot = join(exportRoot, 'localhost'),
  archiveRoot = join(root, 'archived-exports'),
  logFile = join(root, 'data/localhost-api.jsonl'),
  examples = false,
  picker = chooseFolder,
} = {}) {
  if (database !== ':memory:') mkdirSync(dirname(database), { recursive: true });
  const store = openStore(database, imageDirectory);
  let scratch;
  if (examples && !store.snapshot().cards.length) {
    const exampleFiles = ['Plan', 'Plan Step', 'Policy', 'Issue', 'Article'].map(type => {
      const name = 'Example ' + type + '.md';
      return { name, text: readFileSync(join(root, name), 'utf8') };
    });
    const receipt = store.importCards(exampleFiles);
    if (receipt.entries.some(entry => entry.error)) {
      store.close();
      throw new Error('Example files failed to import: ' + JSON.stringify(receipt.entries));
    }
  }

  const folders = folderExports(picker, [join(root, 'src'), join(root, 'public'), join(root, '.git'),
    join(root, 'data'), imageDirectory, database, agentExportRoot, archiveRoot, logFile].map(path => resolve(path)));
  const agentApi = createAgentApi({ store, exportRoot: agentExportRoot, archiveRoot, logFile });
  const server = createServer(async (request, response) => {
    const requestPath = new URL(request.url, 'http://localhost').pathname;
    if (agentApi.handles(requestPath)) return agentApi.handle(request, response);
    function send(code, contentType, data, headers) {
      response.writeHead(code, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        ...headers,
      });
      response.end(data);
    }
    function json(data, code = 200) {
      send(code, jsonType, JSON.stringify(data));
    }

    try {
      const host = request.headers.host;
      const port = server.address().port;
      if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
        throw new InputError('Use the localhost address to open the app.', 403);
      }
      if (request.headers.origin && request.headers.origin !== 'http://' + host) {
        throw new InputError('Requests must come from the app.', 403);
      }
      const method = request.method;
      const path = new URL(request.url, 'http://' + host).pathname;
      if (method === 'GET') {
        if (assets.has(path)) {
          const [asset, type] = assets.get(path);
          return send(200, type, readFileSync(join(root, asset)));
        }
        if (path === '/api/state') return json(store.snapshot());
        if (path === '/api/receipt') {
          return send(200, markdownType, store.receiptMarkdown(), {
            'Content-Disposition': 'attachment; filename="RECEIPT.md"',
          });
        }
        const image = /^\/api\/images\/([1-9]\d*)$/.exec(path);
        if (image) return send(200, 'image/png', store.getImage(Number(image[1])).bytes);
      }
      if (method === 'POST' && path === '/api/cards') {
        return json({ id: store.saveCard(await readJson(request)) }, 201);
      }
      if (method === 'POST' && path === '/api/cards/quick-add') {
        await readJson(request);
        return json({ id: store.createBlankCard() }, 201);
      }
      if (method === 'POST' && path === '/api/cards/selection') {
        const { ids, mode, stageId, resetAll } = await readJson(request);
        store.selectCards(ids, mode, stageId, resetAll);
        return json({ ok: true });
      }
      if (method === 'POST' && path === '/api/cards/move-selected') {
        return json({ count: store.moveSelected((await readJson(request)).cell) });
      }
      if (method === 'POST' && path === '/api/stages') {
        const { stageId, ids } = await readJson(request);
        return json(store.addToStage(stageId, ids), stageId === null ? 201 : 200);
      }
      const stageCard = /^\/api\/stages\/([1-9]\d*)\/cards\/([1-9]\d*)$/.exec(path);
      if (method === 'DELETE' && stageCard) {
        return json(store.removeFromStage(Number(stageCard[1]), Number(stageCard[2])));
      }
      if (method === 'POST' && path === '/api/import') {
        return json(store.importCards((await readJson(request)).files, scratch));
      }
      if (method === 'POST' && path === '/api/import-image') {
        const { data } = await readJson(request);
        const bytes = validatePng(data, LINKED_PNG_LIMIT);
        scratch ??= mkdtempSync(join(tmpdir(), 'atool-uploads-'));
        const hash = saveImage(scratch, bytes).slice(7, -4);
        return json({ hash }, 201);
      }
      if (method === 'POST' && path === '/api/export-folder') {
        await readJson(request);
        return json(await folders.pick());
      }
      if (method === 'POST' && path === '/api/export') {
        const options = await readJson(request);
        const { token, clear = false } = options;
        if (typeof clear !== 'boolean' || (clear && !token) || Object.keys(options).some(key => !['token', 'clear'].includes(key))) {
          throw new InputError('Choose a destination before clearing an export folder.');
        }
        const result = token === undefined ? store.exportSelected(exportRoot) : folders.publish(store, token, clear);
        return json({ ...result, relativeFolder: relative(root, result.folder) }, 201);
      }
      if (method === 'POST' && path === '/api/archive-checked') {
        return json({ count: store.archiveChecked() });
      }
      const card = /^\/api\/cards\/([1-9]\d*)(?:\/(title|move|selection|archive|images)(?:\/([1-9]\d*))?)?$/.exec(path);
      if (card) {
        const [, number, action, image] = card;
        const id = Number(number);
        if (!action && method === 'PATCH') {
          return json({ id: store.saveCard(await readJson(request), id) });
        }
        if (action === 'title' && !image && method === 'PATCH') {
          store.renameCard(id, (await readJson(request)).title);
          return json({ ok: true });
        }
        if (action === 'images' && image && method === 'DELETE') {
          store.removeImage(id, Number(image));
          return json({ ok: true });
        }
        if (action && action !== 'title' && !image && method === 'POST') {
          const data = await readJson(request);
          if (action === 'images') return json({ id: store.addImage(id, data) }, 201);
          if (action === 'move') return json({ ok: true, ...store.moveCard(id, data.cell, data.beforeId) });
          if (action === 'selection') store.selectCard(id, data.selected);
          if (action === 'archive') {
            if (typeof data.archived !== 'boolean') throw new InputError('Archive state must be true or false.');
            store.setArchived(id, data.archived);
          }
          return json({ ok: true });
        }
      }
      throw new InputError('Page or API route not found.', 404);
    } catch (error) {
      if (!(error instanceof InputError)) console.error(error);
      json({ error: error instanceof InputError ? error.message : 'The app could not complete the request.' }, error.status ?? 500);
    }
  });
  server.once('close', () => {
    store.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3210);
  const server = createApp({ examples: process.argv.includes('--examples') });
  server.once('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `Cannot start Atool: port ${port} is already in use. Stop the existing instance first.`
      : `Cannot start Atool: ${error.message}`);
    process.exitCode = 1;
    server.close();
  });
  server.listen(port, '127.0.0.1', () => {
    console.log('Atool is running at http://127.0.0.1:' + server.address().port);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
}
