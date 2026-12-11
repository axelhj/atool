import { createServer, STATUS_CODES } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './storage.js';
import { CARD_TYPES, InputError, validateCard, writeMarkdown } from './markdown.js';
import { linkedPngPaths, rewritePngLinks } from './png-links.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function stageNumber(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new InputError('A positive stageId is required.');
  return Number(value);
}
function tokens(value, field) {
  if (value === undefined) return [];
  if (typeof value !== 'string') invalid([{ pointer: '#/' + field, detail: field + ' must be a string.' }]);
  return value.toLowerCase().split(/\s+/u).filter(Boolean);
}

function invalid(errors, status = 422) {
  const error = new InputError(errors.map(item => item.detail).join(' '), status);
  error.errors = errors;
  throw error;
}
function parseJson(body) {
  if (!body?.trim()) invalid([{ pointer: '#', detail: 'Request body must not be empty.' }], 400);
  let value;
  try { value = JSON.parse(body); } catch { invalid([{ pointer: '#', detail: 'Request body must contain valid JSON.' }], 400); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid([{ pointer: '#', detail: 'Expected a JSON object.' }]);
  return value;
}

export function createLocalhostApi({ database = join(root, 'data/atool.sqlite'), exportRoot = join(root, 'exports/localhost'),
  archiveRoot = join(root, 'archived-exports'), logFile = join(root, 'data/localhost-api.jsonl') } = {}) {
  if (database !== ':memory:') mkdirSync(dirname(database), { recursive: true });
  mkdirSync(exportRoot, { recursive: true });
  mkdirSync(dirname(logFile), { recursive: true });
  const store = openStore(database);
  function load(id) {
    if (!uuid.test(id)) throw new InputError('Invalid export ID.');
    const file = join(exportRoot, id + '.json');
    if (!existsSync(file)) throw new InputError('Export not found.', 404);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    // Older exports keep their immutable content and hash; normalize only the target.
    if (saved.stageId === undefined && saved.chunkId !== undefined) {
      saved.stageId = saved.chunkId;
      delete saved.chunkId;
    }
    return saved;
  }
  function cardsFor(stageId) {
    const source = store.exportSource();
    const stage = source.stages.find(stage => stage.id === stageId);
    if (!stage) throw new InputError('Stage not found.', 404);
    return { source, cards: stage.cardIds.map(id => source.cards.find(card => card.id === id)).filter(card => card && !card.archived) };
  }
  function report(body, mediaType, target) {
    let data;
    if (mediaType === 'application/json') data = parseJson(body);
    else if (mediaType === 'text/plain') data = { description: body };
    else invalid([{ pointer: '#', detail: 'Use Content-Type text/plain or application/json with UTF-8 text.' }], 415);
    const errors = [];
    const issue = (field, detail) => errors.push({ pointer: '#/' + field, detail });
    for (const key of Object.keys(data)) {
      if (!['description', 'title', 'exportId', 'stageId', 'stagedId'].includes(key)) issue(key, 'Unknown field: ' + key + '.');
    }
    if (!Object.hasOwn(data, 'description')) issue('description', 'description is required.');
    else if (typeof data.description !== 'string') issue('description', 'description must be a string.');
    else if (!data.description.trim()) issue('description', 'description must not be empty or whitespace.');
    if (data.stagedId !== undefined) {
      if (data.stageId !== undefined && data.stageId !== data.stagedId) issue('stagedId', 'stagedId and stageId must agree.');
      else data.stageId = data.stagedId;
    }
    if (data.stageId !== undefined && (!Number.isSafeInteger(data.stageId) || data.stageId < 1)) issue('stageId', 'stageId must be a positive safe integer.');
    if (data.exportId !== undefined && (typeof data.exportId !== 'string' || !uuid.test(data.exportId))) issue('exportId', 'exportId must be an export UUID string.');
    const title = data.title === undefined ? 'Summary: # Work report' : data.title;
    try { validateCard({ type: 'Article', title, text: '' }); } catch (error) { issue('title', error.message); }
    if (errors.length) invalid(errors);
    let stageId = data.stageId ?? null;
    let exportId = data.exportId ?? null;
    if (target?.kind === 'stages') {
      const pathStage = stageNumber(target.id);
      if (stageId !== null && stageId !== pathStage) issue('stageId', 'stageId conflicts with the route stage ID.');
      stageId = pathStage;
    }
    if (target?.kind === 'exports') {
      if (!uuid.test(target.id)) issue('exportId', 'Route exportId must be an export UUID.');
      if (exportId !== null && exportId !== target.id) issue('exportId', 'exportId conflicts with the route export ID.');
      exportId = target.id;
    }
    if (errors.length) invalid(errors);
    if (exportId !== null) {
      let exported;
      try { exported = load(exportId); } catch (error) { invalid([{ pointer: '#/exportId', detail: error.message }], error.status); }
      if (stageId !== null && stageId !== exported.stageId) issue('stageId', 'stageId does not match the export’s original stage.');
      stageId = exported.stageId;
    }
    if (stageId !== null && !store.exportSource().stages.some(stage => stage.id === stageId)) {
      invalid([{ pointer: '#/stageId', detail: 'Stage not found; supply an existing stage ID.' }], 404);
    }
    if (errors.length) invalid(errors);
    let text = data.description.replace(/\r\n?/g, '\n');
    if (stageId !== null) text += '\n\n---\nStage ID: ' + stageId + (exportId ? '\nExport ID: ' + exportId : '');
    try { validateCard({ type: 'Article', title, text }); } catch (error) { invalid([{ pointer: '#/description', detail: error.message + ' The limit includes appended context.' }]); }
    return { ...store.createReport({ title, text, stageId }), exportId };
  }
  function exportCards(stageId, options) {
    let { source, cards } = cardsFor(stageId);
    const all = tokens(options.search, 'search'), any = tokens(options.anySearch, 'anySearch');
    if (options.filter !== undefined && (!options.filter || typeof options.filter !== 'object' || Array.isArray(options.filter))) {
      invalid([{ pointer: '#/filter', detail: 'filter must be an object.' }]);
    }
    const types = options.filter?.cardType;
    if (types !== undefined && !Array.isArray(types)) invalid([{ pointer: '#/filter/cardType', detail: 'cardType must be an array of card type strings.' }]);
    const typeErrors = types?.flatMap((type, index) => CARD_TYPES.includes(type) ? [] : [{
      pointer: '#/filter/cardType/' + index, detail: 'Invalid card type. Expected one of: ' + CARD_TYPES.join(', ') + '.',
    }]);
    if (typeErrors?.length) invalid(typeErrors);
    cards = cards.filter(card => {
      const text = (card.title + '\n' + card.text).toLowerCase();
      return all.every(token => text.includes(token)) && (!any.length || any.some(token => text.includes(token))) && (!types?.length || types.includes(card.type));
    });
    const content = cards.map(card => ({
      title: card.title,
      markdown: writeMarkdown(card, source.relations.filter(edge => edge.superior === card.id || edge.subordinate === card.id).map(edge => ({
        title: source.cards.find(other => other.id === (edge.superior === card.id ? edge.subordinate : edge.superior)).title,
        direction: edge.superior === card.id ? 'subordinate' : 'superior', label: edge.label,
      }))),
      images: source.images.filter(image => image.card_id === card.id).map(image => ({ id: image.id, name: image.name, bytes: source.imageBytes.get(image.id).toString('base64') })),
    }));
    // Hash only in-memory content, before writing any export files. IDs never affect the hash.
    const contentHash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    const result = { exportId: randomUUID(), contentHash, stageId, createdAt: new Date().toISOString(), cards: content };
    writeFileSync(join(exportRoot, result.exportId + '.json'), JSON.stringify(result), { flag: 'wx' });
    return result;
  }
  function html(result, origin) {
    return '<!doctype html><html><head><meta charset="utf-8"><title>Stage export</title></head><body>\n' +
      `<p>Export: ${result.exportId}<br>SHA-256: ${result.contentHash}</p>\n` + result.cards.map(card => {
        const url = image => `${origin}/exports/${result.exportId}/images?cardTitle=${encodeURIComponent(card.title)}&image=${image.id}`;
        const destinations = new Map();
        for (const path of linkedPngPaths(card.markdown)) {
          const image = card.images.find(image => image.name === posix.basename(path));
          if (image) destinations.set(path, url(image));
        }
        const markdown = rewritePngLinks(card.markdown, path => destinations.get(path));
        const extra = card.images.filter(image => ![...destinations.values()].includes(url(image)))
          .map(image => `![${image.name.replace(/[\[\]\\]/g, '\\$&')}](${url(image)})`).join('\n');
        return '<pre>' + escape(markdown + (extra ? '\n\n' + extra : '')) + '</pre>';
      }).join('\n') + '\n</body></html>';
  }
  const server = createServer(async (req, res) => {
    let body;
    let logged = false;
    const logRequest = () => {
      appendFileSync(logFile, JSON.stringify({ timestamp: new Date().toISOString(), method: req.method, url: req.url, body }) + '\n');
      logged = true;
    };
    const send = (status, type, data, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", ...headers });
      res.end(data);
    };
    try {
      const origin = 'http://127.0.0.1:' + server.address().port;
      const url = new URL(req.url, origin);
      if (req.method === 'POST') {
        const parts = []; let size = 0;
        for await (const part of req.iterator({ destroyOnReturn: false })) {
          size += part.length;
          if (size > 1024 * 1024) { req.resume(); throw new InputError('Request exceeds 1 MiB.', 413); }
          parts.push(part);
        }
        const bytes = Buffer.concat(parts);
        body = bytes.toString('utf8');
        try { body = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { invalid([{ pointer: '#', detail: 'Request body must be valid UTF-8.' }], 400); }
      }
      // Log inputs only, including rejected requests; never log response data.
      logRequest();
      if (!['127.0.0.1:' + server.address().port, 'localhost:' + server.address().port].includes(req.headers.host) ||
          (req.headers.origin && req.headers.origin !== origin && req.headers.origin !== 'http://localhost:' + server.address().port)) throw new InputError('Localhost requests only.', 403);
      if (req.method === 'GET' && url.pathname === '/openapi.json') return send(200, 'application/json', readFileSync(join(root, 'openapi.json')));
      const reportRoute = /^\/stages\/(export\/)?([^/]+)\/reports$/.exec(url.pathname);
      if (req.method === 'POST' && (url.pathname === '/reports' || reportRoute)) {
        const result = report(body, req.headers['content-type']?.split(';')[0].trim().toLowerCase(),
          reportRoute ? { kind: reportRoute[1] ? 'exports' : 'stages', id: reportRoute[2] } : null);
        return send(201, 'application/json', JSON.stringify(result));
      }
      if ((req.method === 'GET' && url.pathname === '/exports') || (req.method === 'POST' && url.pathname === '/exports/search')) {
        let options = {};
        if (req.method === 'POST') {
          if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') throw new InputError('Expected application/json.', 415);
          options = parseJson(body);
        }
        const result = exportCards(stageNumber(req.method === 'GET' ? url.searchParams.get('stageId') : options.stageId), options);
        return send(201, 'text/html; charset=utf-8', html(result, origin), { 'X-Export-Id': result.exportId, 'X-Content-Hash': result.contentHash });
      }
      const imageRoute = /^\/(stages|exports)\/([^/]+)\/images$/.exec(url.pathname);
      if (req.method === 'GET' && imageRoute) {
        const [, kind, id] = imageRoute;
        const title = url.searchParams.get('cardTitle'), discriminator = url.searchParams.get('image');
        if (!title || !/^[1-9]\d*$/.test(discriminator ?? '')) throw new InputError('cardTitle and numeric image discriminator are required.');
        let image;
        if (kind === 'exports') image = load(id).cards.find(card => card.title === title)?.images.find(image => String(image.id) === discriminator);
        else {
          const { source, cards } = cardsFor(stageNumber(id));
          const card = cards.find(card => card.title === title);
          const metadata = source.images.find(image => image.card_id === card?.id && String(image.id) === discriminator);
          if (metadata) image = { bytes: source.imageBytes.get(metadata.id).toString('base64') };
        }
        if (!image) throw new InputError('Image not found.', 404);
        return send(200, 'image/png', Buffer.from(image.bytes, 'base64'));
      }
      const deletion = /^\/exports\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && deletion) {
        load(deletion[1]);
        mkdirSync(archiveRoot, { recursive: true });
        renameSync(join(exportRoot, deletion[1] + '.json'), join(archiveRoot, deletion[1] + '.json'));
        return send(204, 'application/json', '');
      }
      throw new InputError('Route not found.', 404);
    } catch (error) {
      if (!logged) {
        try { logRequest(); } catch (logError) { console.error(logError); }
      }
      if (!(error instanceof InputError)) console.error(error);
      const status = error instanceof InputError ? error.status : 500;
      const detail = error instanceof InputError ? error.message : 'Request failed.';
      send(status, 'application/problem+json', JSON.stringify({ type: 'about:blank', title: STATUS_CODES[status], status, detail,
        instance: req.url, errors: error.errors ?? [{ pointer: '#', detail }] }));
    }
  });
  server.once('close', () => store.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createLocalhostApi();
  server.listen(Number(process.env.LOCALHOST_API_PORT ?? 3211), '127.0.0.1', () => console.log('Localhost API: http://127.0.0.1:' + server.address().port));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
}
