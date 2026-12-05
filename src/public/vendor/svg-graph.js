// SVG graph layout and viewport library. This local module has no runtime dependencies.
const svgNamespace = 'http://www.w3.org/2000/svg';
const margin = 30;
const rankGap = 118;
const nodeGap = 32;

export function svgNode(name, attributes = {}) {
  const node = document.createElementNS(svgNamespace, name);
  for (const [attribute, value] of Object.entries(attributes)) node.setAttribute(attribute, value);
  return node;
}

function stronglyConnected(ids, outgoing) {
  const components = [];
  const stack = [];
  const onStack = new Set();
  const index = new Map();
  const low = new Map();

  function visit(id) {
    index.set(id, index.size);
    low.set(id, index.get(id));
    stack.push(id);
    onStack.add(id);
    for (const target of outgoing.get(id)) {
      if (!index.has(target)) {
        visit(target);
        low.set(id, Math.min(low.get(id), low.get(target)));
      } else if (onStack.has(target)) {
        low.set(id, Math.min(low.get(id), index.get(target)));
      }
    }
    if (low.get(id) !== index.get(id)) return;
    const component = [];
    let item;
    do {
      item = stack.pop();
      onStack.delete(item);
      component.push(item);
    } while (item !== id);
    components.push(component);
  }
  for (const id of ids) if (!index.has(id)) visit(id);
  return components;
}

export function layoutGraph(ids, edges, { width, height }) {
  const outgoing = new Map(ids.map(id => [id, []]));
  const visible = edges.filter(edge => outgoing.has(edge.source) && outgoing.has(edge.target));
  for (const edge of visible) outgoing.get(edge.source).push(edge.target);

  // Collapse cycles. The component traversal returns targets before their sources.
  const components = stronglyConnected(ids, outgoing);
  const componentOf = new Map();
  components.forEach((items, i) => items.forEach(id => componentOf.set(id, i)));
  const ranks = components.map(() => 0);
  for (let i = components.length - 1; i >= 0; i--) {
    for (const id of components[i]) {
      for (const target of outgoing.get(id)) {
        const to = componentOf.get(target);
        if (to !== i) ranks[to] = Math.max(ranks[to], ranks[i] + 1);
      }
    }
  }

  const layers = Array.from({ length: Math.max(0, ...ranks) + 1 }, () => []);
  for (const id of ids) layers[ranks[componentOf.get(id)]].push(id);
  const maxRows = Math.max(1, ...layers.map(layer => layer.length));
  const bottom = margin + (maxRows - 1) * (height + nodeGap) + height;
  const nodes = new Map();
  layers.forEach((layer, rank) => layer.forEach((id, row) => {
    nodes.set(id, {
      x: margin + rank * (width + rankGap),
      y: margin + (row + (maxRows - layer.length) / 2) * (height + nodeGap),
      width, height, rank,
    });
  }));

  const ports = new Map();
  function port(id, side) {
    const key = id + ':' + side;
    if (!ports.has(key)) ports.set(key, { total: 0, used: 0 });
    return ports.get(key);
  }
  function offset(connection) {
    return (connection.used++ - (connection.total - 1) / 2) * Math.min(17, 64 / connection.total);
  }
  for (const edge of visible) {
    port(edge.source, 'right').total++;
    const sameRank = nodes.get(edge.source).rank === nodes.get(edge.target).rank;
    port(edge.target, sameRank ? 'right' : 'left').total++;
  }
  let longRoutes = 0;
  const paths = visible.map(edge => {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    const sourceOffset = offset(port(edge.source, 'right'));
    const targetOffset = offset(port(edge.target, source.rank === target.rank ? 'right' : 'left'));
    const rail = target.rank > source.rank + 1 ? bottom + 32 + 11 * longRoutes++ : null;
    return { ...edge, d: spline(source, target, sourceOffset, targetOffset, rail) };
  });
  return {
    nodes, paths,
    width: margin * 2 + layers.length * width + (layers.length - 1) * rankGap + 38,
    height: bottom + margin + (longRoutes ? 32 + 11 * longRoutes : 0),
  };
}

function spline(source, target, sourceOffset, targetOffset, rail) {
  const sx = source.x + source.width;
  const sy = source.y + source.height / 2 + sourceOffset;
  const tx = target.x;
  const ty = target.y + target.height / 2 + targetOffset;
  if (source.rank === target.rank) {
    const side = sx + (source.y < target.y ? 47 : 27) + sourceOffset / 2;
    return 'M ' + sx + ' ' + sy + ' C ' + side + ' ' + sy + ' ' + side + ' ' + ty + ' ' + sx + ' ' + ty;
  }
  if (rail !== null) {
    const out = sx + 44 + sourceOffset / 2;
    const into = tx - 44 + targetOffset / 2;
    return 'M ' + sx + ' ' + sy +
      ' C ' + out + ' ' + sy + ' ' + out + ' ' + sy + ' ' + out + ' ' + (sy + 26) +
      ' L ' + out + ' ' + (rail - 14) +
      ' Q ' + out + ' ' + rail + ' ' + (out + 14) + ' ' + rail +
      ' L ' + (into - 14) + ' ' + rail +
      ' Q ' + into + ' ' + rail + ' ' + into + ' ' + (rail - 14) +
      ' L ' + into + ' ' + (ty + 26) +
      ' C ' + into + ' ' + ty + ' ' + into + ' ' + ty + ' ' + tx + ' ' + ty;
  }
  const mid = (sx + tx) / 2;
  return 'M ' + sx + ' ' + sy + ' C ' + mid + ' ' + sy + ' ' + mid + ' ' + ty + ' ' + tx + ' ' + ty;
}

export function mountViewport(svg, layer, width, height) {
  const listeners = new AbortController();
  const { signal } = listeners;
  const bounds = svg.getBoundingClientRect();
  const fit = Math.min(1, bounds.width / width, bounds.height / height);
  const minScale = Math.min(0.025, fit / 2) || 0.025;
  let scale = fit || 1;
  let x = (bounds.width - width * scale) / 2;
  let y = (bounds.height - height * scale) / 2;
  let grab;

  function update() {
    layer.setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + scale + ')');
  }

  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0 || grab) return;
    grab = { pointer: event.pointerId, x: event.clientX - x, y: event.clientY - y };
    svg.setPointerCapture(event.pointerId);
    svg.classList.add('grabbing');
    event.preventDefault();
  }, { signal });
  svg.addEventListener('pointermove', event => {
    if (grab?.pointer !== event.pointerId) return;
    x = event.clientX - grab.x;
    y = event.clientY - grab.y;
    update();
  }, { signal });
  function stop(event) {
    if (grab?.pointer !== event.pointerId) return;
    grab = null;
    svg.classList.remove('grabbing');
  }
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) svg.addEventListener(event, stop, { signal });

  svg.addEventListener('wheel', event => {
    event.preventDefault();
    const box = svg.getBoundingClientRect();
    const px = event.clientX - box.left;
    const py = event.clientY - box.top;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? box.height : 1);
    const next = Math.min(4, Math.max(minScale, scale * Math.exp(-delta * 0.0015)));
    x = px - (px - x) * next / scale;
    y = py - (py - y) * next / scale;
    scale = next;
    if (grab) {
      grab.x = event.clientX - x;
      grab.y = event.clientY - y;
    }
    update();
  }, { passive: false, signal });
  update();

  return () => {
    listeners.abort();
    if (grab && svg.hasPointerCapture(grab.pointer)) svg.releasePointerCapture(grab.pointer);
    svg.classList.remove('grabbing');
  };
}
