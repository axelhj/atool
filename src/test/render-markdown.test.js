import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown } from '../public/render-markdown.js';

// Small DOM adapter lets the renderer run under Node without a browser dependency.
function fixture() {
  const document = {
    createElement: tag => new Node(tag),
    createTextNode: text => new Node('#text', text),
  };
  class Node {
    constructor(tag, text = '') { this.tag = tag; this.children = []; this.text = text; this.ownerDocument = document; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    setAttribute(name, value) { this[name] = value; }
  }
  const root = document.createElement('div');
  const all = (tag, node = root) => [node, ...node.children.flatMap(child => all(tag, child))].filter(node => node.tag === tag);
  return { root, all };
}

test('formats Markdown blocks, inline text and linked card attachments in the viewer', () => {
  const { root, all } = fixture();
  renderMarkdown(root, '# Heading\n\n**Bold** and *italic* with `code`.\n\n- One\n- Two\n\n> Quote\n\n```js\nconst x = 1;\n```\n\n[Site](https://example.com) ![Preview](<pictures/test image.png>)\n[Attachment][pic]\n\n[pic]: pictures/test%20image.png',
    [{ id: 7, name: 'test image.png' }]);
  assert.equal(all('h1')[0].textContent, 'Heading');
  assert.equal(all('strong')[0].textContent, 'Bold');
  assert.equal(all('em')[0].textContent, 'italic');
  assert.equal(all('li').length, 2);
  assert.equal(all('blockquote')[0].textContent, 'Quote');
  assert.equal(all('pre')[0].textContent, 'const x = 1;');
  assert.equal(all('img')[0].src, '/api/images/7');
  assert.equal(all('img')[0].alt, 'Preview');
  assert.deepEqual(all('a').map(node => node.href), ['https://example.com', '/api/images/7']);
  renderMarkdown(root, 'Replacement');
  assert.equal(root.textContent, 'Replacement');
  assert.equal(all('img').length, 0);
});

test('renders HTML as text and rejects script links and untrusted image sources', () => {
  const { root, all } = fixture();
  renderMarkdown(root, '<script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![tracking](https://example.com/pixel.png)\n\n```\n**literal**\n```');
  assert.equal(all('script').length, 0);
  assert.equal(all('a').length, 0);
  assert.equal(all('img').length, 0);
  assert.equal(all('strong').length, 0);
  assert.ok(root.textContent.includes('<script>alert(1)</script>'));
  assert.equal(all('pre')[0].textContent, '**literal**');
});
