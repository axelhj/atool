// Use the same relative link names in the browser, the importer, and the backfill.
export function linkedPngPaths(markdown) {
  const text = markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ 	]*$/gm, '')
    .replace(/(`+)[^\n]*?\1/g, '');
  const paths = new Set();
  function add(destination) {
    try {
      const path = decodeURIComponent(destination.split(/[?#]/, 1)[0].replace(/\\([()])/g, '$1'));
      if (/\.png$/i.test(path) && !/^(?:[/\\]|[a-z][a-z0-9+.-]*:)/i.test(path) &&
          !/[\u0000-\u001f\\:]/.test(path)) paths.add(path);
    } catch {
      // Malformed URL escapes cannot identify a local file.
    }
  }
  const definitions = new Map();
  const referenceKey = value => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const body = text.replace(/^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|([^\s]+)).*$/gm,
    (_, label, angled, bare) => {
      const key = referenceKey(label);
      if (!definitions.has(key)) definitions.set(key, angled ?? bare);
      return '';
    });
  const inline = /\[(?:\\.|[^\]\\\n])*\]\(\s*(?:<([^>\n]+)>|((?:\\.|\([^()\n]*\)|[^\s()\\])+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/g;
  const withoutInline = body.replace(inline, (_, angled, bare) => {
    add(angled ?? bare);
    return '';
  });
  for (const [, label, reference] of withoutInline.matchAll(/\[([^\]\n]+)\](?:\[([^\]\n]*)\])?/g)) {
    const destination = definitions.get(referenceKey(reference || label));
    if (destination) add(destination);
  }
  return [...paths];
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
