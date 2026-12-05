import { layoutGraph, mountViewport, svgNode } from './vendor/svg-graph.js';

const svg = document.getElementById('graph');
const status = document.getElementById('graph-status');

function text(tag, value, className) {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = className;
  return node;
}

function excerpt(markdown) {
  const words = markdown.replace(/!?(?:\[([^\]]*)\]\([^)]+\))/g, '$1')
    .replace(/[#*_`~>]/g, ' ').trim().split(/\s+/);
  const preview = words.slice(0, 9).join(' ');
  return preview.slice(0, 88) + (words.length > 9 || preview.length > 88 ? '…' : '');
}

async function render() {
  const response = await fetch('/api/state');
  if (!response.ok) throw new Error('Unable to load cards.');
  const { cards, relations, images } = await response.json();
  const active = cards.filter(card => !card.archived);
  if (!active.length) {
    status.textContent = 'There are no active cards to display.';
    return;
  }
  const counts = new Map();
  for (const image of images) counts.set(image.card_id, (counts.get(image.card_id) ?? 0) + 1);
  const graph = layoutGraph(active.map(card => card.id),
    relations.map(edge => ({ source: edge.superior, target: edge.subordinate, label: edge.label })),
    { width: 228, height: 122 });

  const defs = svgNode('defs');
  const arrow = svgNode('marker', {
    id: 'arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto',
  });
  arrow.append(svgNode('path', { d: 'M 0 0 L 10 5 L 0 10 Z', class: 'arrow-tip' }));
  defs.append(arrow);
  const viewport = svgNode('g', { class: 'graph-viewport' });
  for (const edge of graph.paths) {
    viewport.append(svgNode('path', { d: edge.d, class: 'graph-edge', 'marker-end': 'url(#arrow)' }));
  }
  for (const card of active) {
    const { x, y, width, height } = graph.nodes.get(card.id);
    const node = svgNode('foreignObject', { x, y, width, height });
    const details = document.createElement('div');
    details.className = 'graph-card';
    const count = counts.get(card.id) ?? 0;
    details.append(text('h2', card.title, 'graph-title'), text('p', excerpt(card.text), 'graph-excerpt'),
      text('p', count + (count === 1 ? ' image' : ' images'), 'graph-image-count'));
    node.append(details);
    viewport.append(node);
  }
  svg.append(defs, viewport);
  mountViewport(svg, viewport, graph.width, graph.height);
  status.hidden = true;
}

render().catch(error => { status.textContent = error.message; });
