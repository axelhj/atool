# Atool

A local card board and relationship mapping graph tool. Requires Node.js 22.13 or later with the built-in SQLite module.

```sh
node --test
npm run start
npm run start:watch
npm run start:examples
```

Open [the board](http://127.0.0.1:3210/) or [the graph](http://127.0.0.1:3210/graph). The `--examples` flag loads the five root-level example cards when the database is empty. Run `npm start` to skip this step. Set the `PORT` environment variable to choose the port.

## Board

Cards on the board are checked (for archival, batch moves, export) using the checkbox or by dragging on the board. Shift-drag modifies a selection, plain drag resets the selection. Double-click a card to open the preview or pen-icon to edit. Image thumbnails are clickable. Card description supports markdown.

Structured Markdown files can be dropped on the board or use **Actions → Import Markdown**.

## Markdown format example

```markdown
# Plan Release checklist
- Related item: verify-import subordinate includes
---
Verify the Markdown drop and the relationship graph.
```

There are five different article types:
- `Plan`
- `Plan step`
- `Policy`
- `Issue`
- `Article`

## Attachments and backups

The default store consists of `data/atool.sqlite` and `data/images/`. Stop the server and back up both together. Opening an older database validates each embedded PNG, verifies its file on disk, replaces the bytes with an `images/<sha256>.png` path relative to the database, and compacts SQLite. A validation failure aborts the image migration. Keep a copy of the original before upgrading.

Pending Markdown uploads use a private temporary directory. Only accepted cards promote validated PNGs into permanent storage. Identical images share one file. Removing the last attachment removes that file. Archived cards keep their attachments. The server removes remaining temporary uploads on clean shutdown. The old project-level `images/` directory is no longer used.

## Stages and folder exports

Right-click a card to add it or the selection to a stage. Enter a positive number to create or reuse that stage, or leave the prompt blank for automatic numbering.

**Actions → Export selected** writes a new folder under `exports/` by default. On macOS, **Choose folder** opens the system picker on the computer running Node. The picker grants a one-use selection lasting ten minutes. The export writes directly into the selected folder and stops on filename conflicts. **Clear folder first** requires confirmation and write access to the parent folder. It moves the previous folder into a sibling `.atool-backup-*` directory after preparing the export. The result shows the output and backup paths. Atool protects its own storage and source folders and blocks clearing home, standard personal folders and repository roots.

## HTTP APIs

The frontend's separate API contract is available at `GET /api/openapi.json` on the board listener, sourced from `openapi-board.json`. It describes only `/api/` endpoints. The consumer export/report contract remains at `/ext/openapi.json` on the same server.

`POST /ext/exports/search` accepts JSON such as:

```json
{"stageId":1,"search":"release checklist","anySearch":"linux windows","filter":{"cardType":["Plan","Article"]}}
```

## MCP server

Start the board with `npm start`. Configure your MCP client to launch `node` with the absolute path to `src/mcp.js` as its argument. Use the same `PORT` environment variable as the board when overriding port 3210. For a Codex TOML configuration, replace the example path with this checkout's location.

```toml
[mcp_servers.atool]
command = "node"
args = ["/absolute/path/to/atool/src/mcp.js"]
```

Run `npm run mcp:launch -- --help` for usage and a Codex configuration with local paths. Start the server with `npm run --silent mcp:launch` (alias `npm run --silent mcp`). The server waits for an MCP client on stdin. The `--silent` flag keeps npm's banner off the protocol stream.

The stdio server uses only the loopback `/ext` endpoints. Tool arguments follow the bundled `openapi.json` contract.

| Tools | Result |
| --- | --- |
| `openapi` | Read the agent API contract. |
| `exportStage`, `searchExport` | Create a persistent snapshot and return the export ID, content hash and HTML. Search supports `search`, `anySearch` and `filter.cardType`. |
| `stageImage`, `exportImage` | Return an MCP PNG image using the exact card title and attachment ID. |
| `createReport`, `createStageReport`, `createExportReport` | Create an Article from `description` and an optional `title`. Use the stage or export ID to target a group. |
| `archiveExport` | Move the specified snapshot to `archived-exports/`. |

Persistent agent snapshots keep their own image bytes outside SQLite so later edits and detaches leave published snapshots intact. Requests to `/ext`, including report text, are logged locally in `data/localhost-api.jsonl`.
