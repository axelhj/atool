export const CARD_TYPES = ['Plan', 'Plan step', 'Policy', 'Issue', 'Article'];
export const DIRECTIONS = ['subordinate', 'superior'];
export const COLUMNS = 5;
export const ROWS = 6;
export const CELL_LIMIT = 7;

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function inline(value, field, limit = 160) {
  if (typeof value !== 'string' || !value || value !== value.trim() ||
      value.length > limit || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value)) {
    throw new InputError(field + ' must be a single line of 1–' + limit + ' characters without surrounding whitespace.');
  }
  return value;
}

function titleText(value) {
  const title = inline(value, 'Title');
  if (/ (?:subordinate|superior) /.test(title)) {
    throw new InputError('Titles cannot contain a space-delimited direction keyword.');
  }
  return title;
}

export function validateCard(card) {
  if (!card || !CARD_TYPES.includes(card.type)) throw new InputError('Unknown card type.');
  const title = titleText(card.title);
  if (card.type === 'Plan' && title.startsWith('step ')) {
    throw new InputError('A Plan title cannot start with “step ” because that prefix identifies Plan step cards.');
  }
  if (typeof card.text !== 'string' || card.text.length > 200_000 || /[\u0000\p{Cs}]/u.test(card.text)) {
    throw new InputError('Markdown text must be valid Unicode and at most 200,000 characters.');
  }
  return { type: card.type, title, text: card.text.replace(/\r\n?/g, '\n') };
}

export function validateRelation(relation) {
  if (!relation || !DIRECTIONS.includes(relation.direction)) {
    throw new InputError('Relation direction must be subordinate or superior.');
  }
  return { direction: relation.direction, label: inline(relation.label, 'Relation label') };
}

export function parseMarkdown(value) {
  if (typeof value !== 'string') throw new InputError('Expected Markdown text.');
  const lines = value.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const heading = /^# (Plan step|Plan|Policy|Issue|Article) (.+)$/.exec(lines[0]);
  if (!heading) throw new InputError('Expected a heading such as “# Plan Release checklist”.');
  const divider = lines.indexOf('---', 1);
  if (divider === -1) throw new InputError('Expected a line containing exactly “---” after the header.');
  const card = validateCard({ type: heading[1], title: heading[2], text: lines.slice(divider + 1).join('\n') });
  const relations = lines.slice(1, divider).map(line => {
    const match = /^- Related item: (.+?) (subordinate|superior) (.+)$/.exec(line);
    if (!match) throw new InputError('Expected “- Related item: <title> <subordinate|superior> <label>”.');
    return { title: titleText(match[1]), ...validateRelation({ direction: match[2], label: match[3] }) };
  });
  return { ...card, relations };
}

export function writeMarkdown(card, relations = []) {
  const { type, title, text } = validateCard(card);
  const header = relations.map(relation => {
    const { direction, label } = validateRelation(relation);
    return '- Related item: ' + titleText(relation.title) + ' ' + direction + ' ' + label;
  });
  return ['# ' + type + ' ' + title, ...header, '---', text].join('\n');
}

export function relationEdge(cardId, targetId, { direction, label }) {
  if (cardId === targetId) throw new InputError('A card cannot be related to itself.');
  return direction === 'subordinate'
    ? { superior: cardId, subordinate: targetId, label }
    : { superior: targetId, subordinate: cardId, label };
}
