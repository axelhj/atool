# Atool

A local card board and relationship graph. Requires Node.js 22.13 or later with the built-in SQLite module.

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

Board boxes are numbered 1 to 30, left to right. **Move all selected items to chunk** saves selected cards in a numbered box beneath the board. Leave the number blank to create a chunk, or enter an existing chunk number. The card context menu also offers **Move item to chunk**. Drag cards into existing chunks to add them. Each chunk holds references to the original cards: board positions stay unchanged, edits are shared, and the same card can appear in several chunks. Selection is saved independently for each (chunk ID, card ID) pair and for the board. Rectangle selection affects only the board or chunk where the drag starts. Bulk actions use the cards selected anywhere, handling each underlying card once. Membership and selection persist across restarts. Archived cards are hidden in chunks until restored; archiving clears their selections everywhere.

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
