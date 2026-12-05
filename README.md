# Atool

A local card board and relationship graph. Requires Node.js 22.13 or later with the built-in SQLite module.

```sh
node --test
node src/server.js --examples
```

Open [the board](http://127.0.0.1:3210/) or [the graph](http://127.0.0.1:3210/graph). The `--examples` flag loads the five root-level example cards when the database is empty. Run `node src/server.js` to skip this step. Set the `PORT` environment variable to use a different port.

## Board

**+ New card** adds a blank Plan card to **Staging**. Imported and restored cards also appear there. Drag a card into one of the 30 cells in the 5-column by 6-row grid, or drop it over another card to change their order. Each cell has room for seven cards. Click a card to open its editor, or use its pencil button to rename it inline. Click **more** at the end of a shortened card preview to expand it. Click the expanded text to collapse it. Drag a card into **Related cards** or find it by title, set its direction and label, then save. PNG files can be attached after a card has been created. **Actions → Archive** lists archived cards and lets you restore them.

Drop structured Markdown files on the board or use **Actions → Import Markdown**. Import files that refer to each other together. After a drop, the dismissible **Import results** drawer lists accepted and rejected files. Download `RECEIPT.md` from the drawer or from **Actions**.

Select cards and use **Actions → Export selected** to write them into a new folder under `exports/`. Its `INDEX.md` lists the Markdown files and their PNG attachments. Exported Markdown preserves names of related cards outside the selection. Import those related cards in the same batch or use a database that already contains them.

**Actions** also shows database totals by card type and by relationship label. The totals include staged and archived cards and their relationships.

## Markdown format

```markdown
# Plan Release checklist
- Related item: verify-import subordinate includes
---
Verify the Markdown drop and the relationship graph.
```

The heading starts with `Plan`, `Plan step`, `Policy`, `Issue`, or `Article`. Each optional related-item line specifies an exact title, a direction, and a label. The direction describes the related card relative to the card being imported. In the example, `verify-import` is subordinate to `Release checklist`. Titles are unique across the board and archive. Spaces surrounding the words `subordinate` and `superior` are reserved as direction delimiters. A Plan title cannot begin with `step `.

## Graph and storage

Arrows point from superior cards to subordinate cards. Drag with the primary mouse button to pan and use the scroll wheel to zoom around the pointer.

The application stores state in `data/atool.sqlite`. It serves assets locally and uses a bundled SVG graph module.
