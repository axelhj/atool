function mask(text) {
  return text.replace(/[^\n]/g, ' ');
}

function pngDestinations(markdown) {
  const text = markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, mask)
    .replace(/(`+)[^\n]*?\1/g, mask);
  const destinations = new Map();
  function add([start, end]) {
    const destination = markdown.slice(start, end).split(/[?#]/, 1)[0];
    try {
      const path = decodeURIComponent(destination.replace(/\\([()])/g, '$1'));
      if (/\.png$/i.test(path) && !/^(?:[/\\]|[a-z][a-z0-9+.-]*:)/i.test(path) &&
          !/[\u0000-\u001f\\:]/.test(path)) {
        destinations.set(start, { start, end: start + destination.length, path });
      }
    } catch {
      // Malformed URL escapes cannot identify a local file.
    }
  }

  const definitions = new Map();
  const referenceKey = value => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const definition = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|([^\s]+)).*$/dgm;
  for (const match of text.matchAll(definition)) {
    const key = referenceKey(match[1]);
    if (!definitions.has(key)) definitions.set(key, match.indices[2] ?? match.indices[3]);
  }
  const body = text.replace(definition, mask);
  const inline = /\[(?:\\.|[^\]\\\n])*\]\(\s*(?:<([^>\n]+)>|((?:\\.|\([^()\n]*\)|[^\s()\\])+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/dg;
  for (const { indices } of body.matchAll(inline)) add(indices[1] ?? indices[2]);
  const withoutInline = body.replace(inline, mask);
  for (const [, label, reference] of withoutInline.matchAll(/\[([^\]\n]+)\](?:\[([^\]\n]*)\])?/g)) {
    const destination = definitions.get(referenceKey(reference || label));
    if (destination) add(destination);
  }
  return [...destinations.values()];
}

export function linkedPngPaths(markdown) {
  return [...new Set(pngDestinations(markdown).map(({ path }) => path))];
}

export function rewritePngLinks(markdown, resolvePath) {
  for (const { start, end, path } of pngDestinations(markdown).sort((a, b) => b.start - a.start)) {
    const destination = resolvePath(path);
    if (destination) markdown = markdown.slice(0, start) + destination + markdown.slice(end);
  }
  return markdown;
}

export function relativeImportPath(filePath, link) {
  const parts = filePath.split('/').slice(0, -1);
  for (const part of link.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}
