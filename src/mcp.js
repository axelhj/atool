// Local stdio bridge. Only operations in the bundled /ext contract can be called.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.argv.slice(2).some(arg => arg === '--help' || arg === '-h')) {
  console.log(`Atool MCP server (stdio)

  npm run --silent mcp:launch    Start the server
  npm run mcp:launch -- --help   Show this help and exit
  node src/mcp.js [-h | --help]  Run directly with Node

Start the board with npm start in another terminal. If you change the
default port (3210), set PORT to the same value for both processes.

The server waits for JSON-RPC messages on stdin. Use --silent with npm
so only MCP responses reach stdout. Press Ctrl+C to stop a manual run.

To let an MCP client launch the server, use this Codex configuration

[mcp_servers.atool]
command = "node"
args = [${JSON.stringify(process.argv[1])}]`);
  process.exit(0);
}

const port = Number(process.env.PORT ?? 3210);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Atool PORT.');
const origin = 'http://127.0.0.1:' + port;
const contract = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'));
const operations = new Map();
for (const [path, methods] of Object.entries(contract.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    const { operationId: name, description, parameters = [] } = operation;
    const body = operation.requestBody?.content['application/json'].schema;
    const properties = { ...body?.properties };
    const required = new Set(body?.required);
    for (const param of parameters) {
      properties[param.name] = { ...param.schema, description: param.description };
      if (param.required) required.add(param.name);
    }
    const inputSchema = { type: 'object', properties, required: [...required], additionalProperties: false };
    const annotations = {
      readOnlyHint: ['stageImage', 'exportImage', 'openapi'].includes(name),
      destructiveHint: method === 'delete', openWorldHint: false,
    };
    operations.set(name, { path, method: method.toUpperCase(), parameters, tool: { name, description, inputSchema, annotations } });
  }
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text }], isError };
}

async function callTool({ name, arguments: args = {} }) {
  const operation = operations.get(name);
  if (!operation) throw new Error('Unknown Atool tool.');
  const { method, parameters, tool: { inputSchema } } = operation;
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected object arguments.');
  for (const key of inputSchema.required) if (!Object.hasOwn(args, key)) throw new Error('Missing ' + key);
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(inputSchema.properties, key)) throw new Error('Unknown argument ' + key);
    if (['image', 'stageId', 'stagedId'].includes(key) && (!Number.isSafeInteger(args[key]) || args[key] < 1)) {
      throw new Error(key + ' must be a positive integer.');
    }
    if (key === 'exportId' && (typeof args[key] !== 'string' || !/^[a-f0-9-]{36}$/.test(args[key]))) {
      throw new Error('Expected an export UUID.');
    }
  }
  let path = operation.path;
  const query = new URLSearchParams();
  const body = { ...args };
  for (const param of parameters) {
    if (param.in === 'path') path = path.replace('{' + param.name + '}', encodeURIComponent(args[param.name]));
    else query.set(param.name, args[param.name]);
    delete body[param.name];
  }
  const url = new URL(path, origin);
  url.search = query.toString();
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(60000),
    ...(method === 'POST' && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) return textResult(await response.text(), true);
  if (response.status === 204) return textResult('Archived export ' + args.exportId);
  if (response.headers.get('content-type') === 'image/png') {
    const data = Buffer.from(await response.arrayBuffer()).toString('base64');
    return { content: [{ type: 'image', data, mimeType: 'image/png' }] };
  }
  const exportId = response.headers.get('x-export-id');
  const content = await response.text();
  if (!exportId) return textResult(content);
  const metadata = { exportId, contentHash: response.headers.get('x-content-hash') };
  return { content: [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'text', text: content }] };
}

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
async function handle(request) {
  const { id, method, params = {} } = request ?? {};
  if (request?.jsonrpc !== '2.0' || typeof method !== 'string') {
    return { id: null, error: { code: -32600, message: 'Invalid request' } };
  }
  if (id === undefined) return;
  switch (method) {
    case 'initialize':
      return { id, result: {
        protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: { tools: {} }, serverInfo: { name: 'atool', version: contract.info.version },
      } };
    case 'ping': return { id, result: {} };
    case 'tools/list': return { id, result: { tools: Array.from(operations.values(), op => op.tool) } };
    case 'tools/call':
      try {
        return { id, result: await callTool(params) };
      } catch (error) {
        const message = error.cause?.code === 'ECONNREFUSED' ? 'Start Atool on ' + origin : error.message;
        return { id, result: textResult(message, true) };
      }
    default: return { id, error: { code: -32601, message: 'Unknown method' } };
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let response;
  try {
    response = await handle(JSON.parse(line));
  } catch {
    response = { id: null, error: { code: -32700, message: 'Parse error' } };
  }
  if (response) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...response }) + '\n');
}
