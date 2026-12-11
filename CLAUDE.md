# The agent plan and goals visualizer

The project makes a visualizer tool written in node.js that saves a database file (Sqlite)
with all pertinent data. The tool is opened in a web-browser on localhost. The tool can read
structured markdown files to add the following types of cards:
- Plans
- Plan step (under a plan)
- A project policy
- An outstanding issue
- A subject article (documentation file)

The structured markdown bears this format, where | is alternation and <x> is inline text
[] demarcates optional parts (the following 4 rows make the example).
# Plan|Plan step|Policy|Issue|Article <title or step id>
[- Related item: <tile or step id> subordinate|superior <relation>
---
<The text>

The frontend displays a fixed grid of 5 columns by 6 rows. Cards wrap within each cell, and a row grows when its cards need more room. Cards can be dragged between cells using the mouse. The Filter can temporarily hide checked card types.
The purpose of moving items between cells is to better read and overview the cards.
The cards can be toggled as selected. Selected cards can be written into a folder along with an INDEX.md that lists the currently written files. The current
frontend state along with all articles/cards are also persisted in the DB as UTF-8 data. Deleted items move to the archived state.
Along with any cards can be attached png images. Attatched images are associated to the text representation in the INDEX.md when exporting a plan.
The application has a menu where the archive (removed items) can be opened from. There is a markdown editor for adding/updating cards. The title is edited separately,
related cards (a relation always has the direction where one card is superiod and one card is subordinate) are added or removed by drag and drop or by a search widget
(input with dropdown). The search is fuzzy. New cards can be dropped in as markdown files. Wrong syntax is rejected; which files were accepted and which were rejected on
drop (after being validated by the backend side) is clearly indicated on the interface. RECEIPT.md can be written out using a button. New cards appear in Staging above the grid and can be dragged into any cell. Staging is hidden when empty.
Any data is validated on write to the DB. THe structured markdown format (the text representation) is parsed and written with a
strict syntax defined in the code.
The application is implemented as plain javascript with a separated stylesheet. The style is
not embellished; plain black and white boxes with blue design elements to delineate hierarchy is used.

Commit completed project changes after verifying them. Credit Codex contributions with the `Co-developed-by: Codex <codex@openai.com>` commit trailer.

On agent session resume or start, restart the api in the background. Leave it running after the agent session is closed.
