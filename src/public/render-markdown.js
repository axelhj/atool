// Build DOM nodes instead of accepting HTML from card descriptions.
export function renderMarkdown(container, markdown, images = []) {
  const document = container.ownerDocument;
  const make = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const definitions = new Map();
  const key = text => text.trim().replace(/\s+/g, ' ').toLowerCase();
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let fence;
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
    }
    if (fence) continue;
    const definition = /^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/.exec(line);
    if (definition && !definitions.has(key(definition[1]))) definitions.set(key(definition[1]), definition[2] ?? definition[3]);
  }
  function imageFor(path) {
    try {
      return images.find(image => image.name === decodeURIComponent(path.split(/[?#]/)[0]).split('/').pop());
    } catch { return undefined; }
  }
  function inline(parent, text, depth = 0) {
    if (depth > 12) { parent.append(document.createTextNode(text)); return; }
    const token = /\\([\\`*{}\[\]()#+.!_>~-])|(`+)(.+?)\2|(!?)\[([^\]]*)\](?:\(\s*(?:<([^>]+)>|((?:\\.|\([^()]*\)|[^\s()])+))(?:\s+"[^"]*")?\s*\)|\[([^\]]*)\])|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\*([^*]+)\*|_([^_]+)_/g;
    let offset = 0;
    for (const match of text.matchAll(token)) {
      parent.append(document.createTextNode(text.slice(offset, match.index)));
      offset = match.index + match[0].length;
      if (match[1]) parent.append(document.createTextNode(match[1]));
      else if (match[2]) parent.append(make('code', match[3]));
      else if (match[4] !== undefined) {
        const path = match[6] ?? match[7] ?? definitions.get(key(match[8] || match[5]));
        if (!path) { parent.append(document.createTextNode(match[0])); continue; }
        const image = imageFor(path);
        const href = image ? '/api/images/' + image.id : path;
        if (match[4] && image) {
          const preview = make('img');
          preview.src = href;
          preview.alt = match[5];
          preview.className = 'markdown-image';
          parent.append(preview);
        } else if (!match[4] && /^(?:https?:|mailto:|\/api\/images\/|#)/i.test(href)) {
          const link = make('a');
          link.setAttribute('href', href);
          inline(link, match[5], depth + 1);
          parent.append(link);
        } else parent.append(document.createTextNode(match[5]));
      } else {
        const content = match[9] ?? match[10] ?? match[11] ?? match[12] ?? match[13];
        const node = make(match[9] || match[10] ? 'strong' : match[11] ? 'del' : 'em');
        inline(node, content, depth + 1);
        parent.append(node);
      }
    }
    parent.append(document.createTextNode(text.slice(offset)));
  }
  function blocks(parent, rows) {
    for (let i = 0; i < rows.length;) {
      const line = rows[i++];
      if (!line.trim() || /^ {0,3}\[[^\]]+\]:/.test(line)) continue;
      const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        const body = [];
        while (i < rows.length && !new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$').test(rows[i])) body.push(rows[i++]);
        i++;
        const pre = make('pre');
        pre.append(make('code', body.join('\n')));
        parent.append(pre);
        continue;
      }
      const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) {
        const node = make('h' + heading[1].length);
        inline(node, heading[2]);
        parent.append(node);
        continue;
      }
      if (/^\s*(?:---+|\*\s*\*\s*\*[-*\s]*|___+)\s*$/.test(line)) { parent.append(make('hr')); continue; }
      if (/^\s*>/.test(line)) {
        const quote = [line.replace(/^\s*> ?/, '')];
        while (i < rows.length && /^\s*>/.test(rows[i])) quote.push(rows[i++].replace(/^\s*> ?/, ''));
        const node = make('blockquote');
        blocks(node, quote);
        parent.append(node);
        continue;
      }
      const list = /^\s*(?:([-+*])|(\d+)[.)])\s+(.+)$/.exec(line);
      if (list) {
        const node = make(list[2] ? 'ol' : 'ul');
        if (list[2]) node.start = Number(list[2]);
        const add = text => { const li = make('li'); inline(li, text); node.append(li); };
        add(list[3]);
        while (i < rows.length) {
          const next = /^\s*(?:([-+*])|(\d+)[.)])\s+(.+)$/.exec(rows[i]);
          if (!next || Boolean(next[2]) !== Boolean(list[2])) break;
          i++;
          add(next[3]);
        }
        parent.append(node);
        continue;
      }
      const paragraph = [line];
      while (i < rows.length && rows[i].trim() && !/^\s*(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|`{3,}|~{3,}|\[[^\]]+\]:)/.test(rows[i])) paragraph.push(rows[i++]);
      const node = make('p');
      inline(node, paragraph.join('\n'));
      parent.append(node);
    }
  }
  container.replaceChildren();
  blocks(container, lines);
}
