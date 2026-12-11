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

THere are five different article types:
- `Plan`
- `Plan step`
- `Policy`
- `Issue`
- `Article`

## Graph and storage

The frontend's separate API contract is available at `GET /api/openapi.json` on the board listener, sourced from `openapi-board.json`. It describes only `/api/` endpoints. The consumer export/report contract remains at `/ext/openapi.json` on the same server.

`POST /ext/exports/search` accepts JSON such as:

```json
{"stageId":1,"search":"release checklist","anySearch":"linux windows","filter":{"cardType":["Plan","Article"]}}
```

## Posting work reports

There is an agents api described at `/api/openapi.json` on the running api. It uses problem-description for errors; it is learnable by an agent.
