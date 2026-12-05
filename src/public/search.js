const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();

function score(title, query) {
  if (title === query) return 0;
  if (title.startsWith(query)) return 1;
  if (title.includes(query)) return 2;

  let position = 0;
  for (const letter of title) if (letter === query[position]) position++;
  if (position === query.length) return 3;

  // Allow a single substitution, omission, insertion, or adjacent transposition.
  if (query.length < 3) return Infinity;
  for (const word of title.split(/[\s\p{P}]+/u)) {
    if (Math.abs(word.length - query.length) > 1) continue;
    let i = 0;
    while (i < word.length && word[i] === query[i]) i++;
    if (word.slice(i + 1) === query.slice(i + 1) ||
        (word.length !== query.length && (word.slice(i + 1) === query.slice(i) || word.slice(i) === query.slice(i + 1))) ||
        (word[i] === query[i + 1] && word[i + 1] === query[i] && word.slice(i + 2) === query.slice(i + 2))) return 4;
  }
  return Infinity;
}

export function searchCards(cards, input) {
  const query = normalize(input);
  if (!query) return [];
  return cards.map(card => ({ card, score: score(normalize(card.title), query) }))
    .filter(result => Number.isFinite(result.score))
    .sort((a, b) => a.score - b.score || a.card.title.localeCompare(b.card.title))
    .slice(0, 8)
    .map(result => result.card);
}
