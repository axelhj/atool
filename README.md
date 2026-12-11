# Atool

A local card board and relationship graph. Requires Node.js 22.13 or later with the built-in SQLite module.

Existing databases migrate automatically on startup to `stages`, `stage_cards`, and `stage_id`, preserving IDs, card order, and selections. Saved exports remain readable without rewriting their contents or hashes. API callers must use the renamed `/stages` routes and `stageId` fields and query parameters.

```sh
node --test
node src/server.js --examples
```

Open [the board](http://127.0.0.1:3210/) or [the graph](http://127.0.0.1:3210/graph). The `--examples` flag loads the five root-level example cards when the database is empty. Run `node src/server.js` to skip this step. Set the `PORT` environment variable to use a different port.

## Board

**+ New card** adds a blank Plan card to **Staging**. Imported and restored cards also appear there. Drag a card into one of the 30 cells in the 5-column by 6-row grid, or drop it over another card to change their order. Cells grow as cards are added. Use the pencil to open the editor and change the title, text, or relations. Click **more...** at the end of a shortened preview to expand it. Click the expanded text to collapse it. Each card lists its relations below its text. To add one, drag a card into **Related cards** or find it by title, set its direction and label, then save. PNG files can be attached after a card has been created. **Actions → Archive** lists archived cards and lets you restore them.

Use **Filter** next to **Hide relationships** to choose which card types appear on the board and in Staging. All types are checked by default. Uncheck a type to hide it.

To reorder cards in Staging, drop on the left or right half of another staged card. You can also drag a card from the grid back into Staging while it is visible.

Click a relation to jump to the related card and briefly highlight it. Relations to archived cards open the archive at that entry.

Double-click a card's title or background to open a read-only view with the full description and larger thumbnails. Click a thumbnail to open the image viewer. Use the Left and Right keys or the on-screen arrows to browse the card's images.

Drop structured Markdown files on the board or use **Actions → Import Markdown**. Import files that refer to each other together. For relative PNG links, select the Markdown and PNG files together if they share a folder, or use **Import folder** or drop their common parent folder to preserve subfolders. The importer copies linked PNGs into `images/` and attaches them to their cards. A missing PNG rejects its Markdown file. After a drop, the dismissible **Import results** drawer lists accepted and rejected files. Download `RECEIPT.md` from the drawer or from **Actions**.

Use the checkbox in the lower-right corner to select a card. **Actions → Export selected** writes selected cards into a new folder under `exports/`. Its `INDEX.md` lists the Markdown files and their PNG attachments. Exported Markdown preserves names of related cards outside the selection. Import those related cards in the same batch or use a database that already contains them.

**Actions** also shows database totals by card type and by relationship label. The totals include staged and archived cards and their relationships.

## Markdown format

Board boxes are numbered 1 to 30, left to right. **Move all selected items to stage** saves selected cards in a numbered box beneath the board. Leave the number blank to create a stage, or enter an existing stage number. The card context menu also offers **Move item to stage**. Drag cards into existing stages to add them. Each stage holds references to the original cards: board positions stay unchanged, edits are shared, and the same card can appear in several stages. Selection is saved independently for each (stage ID, card ID) pair and for the board. Rectangle selection affects only the board or stage where the drag starts. Bulk actions use the cards selected anywhere, handling each underlying card once. Membership and selection persist across restarts. Archived cards are hidden in stages until restored; archiving clears their selections everywhere.

The read-only card modal formats Markdown and shows 20 mm square image previews; collapsed card thumbnails are 8 mm square.

```markdown
# Plan Release checklist
- Related item: verify-import subordinate includes
---
Verify the Markdown drop and the relationship graph.
```

The heading starts with `Plan`, `Plan step`, `Policy`, `Issue`, or `Article`. Each optional related-item line specifies an exact title, a direction, and a label. The direction describes the related card relative to the card being imported. In the example, `verify-import` is subordinate to `Release checklist`. Titles are unique across the board and archive. Spaces surrounding the words `subordinate` and `superior` are reserved as direction delimiters. A Plan title cannot begin with `step `.

## Graph and storage

Arrows point from superior cards to subordinate cards. Use **Only checked** to show the cards you checked on the board. With that filter on, **Extend graphs** includes all active cards connected to a checked card through any number of relationships in either direction. Drag with the primary mouse button to pan and use the scroll wheel to zoom around the pointer. Select **Back to board** to return.

The application stores state in `data/atool.sqlite`. It serves assets locally and uses a bundled SVG graph module.

Run `node src/backfill-images.js` to attach existing relative PNG links using `../claudium/docs`. The script can be rerun and accepts optional source folder, database, and image folder arguments in that order.
# Dedicated localhost export API

Run `npm run start:api` alongside the frontend. The separate process listens only
on `127.0.0.1:3211`; set `LOCALHOST_API_PORT` to change its port. It shares the
application database but exposes no frontend routes. The complete contract is in
[openapi.json](openapi.json), also available at `GET /openapi.json` on this listener.

`GET /exports?stageId=1` creates an export and returns unstyled HTML with one
escaped Markdown `<pre>` per active card in stage order. Missing stage IDs are
errors. `X-Export-Id` and `X-Content-Hash` identify the snapshot. Every invocation
creates a fresh UUID even when the content hash matches a previous export.
Markdown image links use `/exports/{exportId}/images?cardTitle=...&image=...`.
The corresponding `/stages/{stageId}/images` route serves current attachments.
Both image routes require the exact title and numeric attachment ID and return
`image/png`, the application's currently supported image format.

`POST /exports/search` accepts JSON such as:

```json
{"stageId":1,"search":"release checklist","anySearch":"linux windows","filter":{"cardType":["Plan","Article"]}}
```

Whitespace splits search tokens; matching uses case-insensitive substrings of
title and body without stemming. All `search` tokens and at least one
`anySearch` token must match when supplied. An absent or empty token list adds no
constraint. An absent or empty card type list allows every type. Empty results
still produce a new export.

Snapshots persist in `exports/localhost/{exportId}.json`, including the ID/hash
mapping, Markdown and image bytes. SQLite revision triggers invalidate cached
source data after writes, including writes from the frontend process. Hashes
are computed from in-memory export content before writing files and exclude IDs,
timestamps and request filters. `DELETE /exports/{exportId}` moves just that
snapshot to `./archived-exports`, regardless of matching hashes; its image URLs
then return 404. Exports remain available across restarts until deleted.

Requests, URL parameters and JSON bodies are recorded as JSON Lines in
`data/localhost-api.jsonl`; response content is never logged. Browser requests
must have the same origin as the listener. JSON requests are limited to 1 MiB;
rejected oversized bodies are not retained in the log.

## Posting work reports

The dedicated API accepts `POST /reports` for staging,
`POST /stages/{stageId}/reports` for a stage, and
`POST /stages/export/{exportId}/reports` for the export's original live stage.
Send UTF-8 `text/plain` or `application/json`:

```json
{"description":"Completed the checks.","exportId":"<export UUID>","title":"Release report"}
```

JSON requires a nonempty `description`. Optional `stageId` targets a stage;
`stagedId` is accepted as a compatibility alias. Export IDs are the UUID strings
returned by exports. Route and body targets must agree, including the stage
resolved from an export. Without a target, the card belongs only to staging.

Reports use the existing Article type. The default title is
`Summary: # Work report`; duplicate titles receive ` (2)`, ` (3)`, etc.
Resolved stage and export IDs are appended to the description as text. Saved
exports are unchanged. Card creation and stage membership are atomic.

Errors from this listener use RFC 9457 `application/problem+json`, including
`type`, `title`, `status`, `detail`, `instance`, and an `errors` extension with
`pointer` and `detail` for individual problems. Malformed or empty JSON returns
400, invalid fields return 422, missing targets return 404, unsupported media
types return 415, and bodies above 1 MiB return 413. Descriptions plus appended
context must fit the existing 200,000-character card limit. JSON rejects unknown
fields; titles follow the existing card title rules.
Search and filter validation also returns Problem Details with field pointers,
including `#/filter/cardType/0` for an invalid card type and `#/search` or
`#/anySearch` for a non-string search value.
