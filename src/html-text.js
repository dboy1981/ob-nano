// Where a page shows text, so that a still can tell which words burnt-in subtitles would cover.
// Reads both page text and text drawn on a 2D canvas. The scripts run inside the page.

// Before any page script: remember what is written on each canvas.
export const CANVAS_TEXT_WATCH = `(() => {
  const C = window.CanvasRenderingContext2D;
  if (!C) return;
  const state = { now: new Map(), last: new Map() };
  Object.defineProperty(window, '__obCanvasText', { value: state });
  const corners = (ctx, x0, y0, x1, y1) => {
    const m = ctx.getTransform();
    const p = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
    const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  for (const name of ['fillText', 'strokeText']) {
    const original = C.prototype[name];
    C.prototype[name] = function (text, x, y, ...rest) {
      try {
        if (this.globalAlpha > 0.15 && String(text).trim()) {
          const m = this.measureText(text);
          const box = corners(this, x - m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent, x + m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent);
          if (!state.now.has(this.canvas)) state.now.set(this.canvas, []);
          const list = state.now.get(this.canvas);
          if (list.length < 2000) list.push({ text: String(text), box });
        }
      } catch {}
      return original.call(this, text, x, y, ...rest);
    };
  }
  // A full repaint removes what was written before.
  for (const name of ['clearRect', 'fillRect']) {
    const original = C.prototype[name];
    C.prototype[name] = function (x, y, w, h) {
      try {
        const solid = name === 'clearRect' || (this.globalAlpha === 1 && /^#[0-9a-f]{6}$/i.test(String(this.fillStyle)));
        const b = corners(this, x, y, x + w, y + h);
        if (solid && b[0] <= 1 && b[1] <= 1 && b[2] >= this.canvas.width - 1 && b[3] >= this.canvas.height - 1) state.now.set(this.canvas, []);
      } catch {}
      return original.call(this, x, y, w, h);
    };
  }
})()`;

// Before each seek. A page that does not draw again keeps what it had.
export const CANVAS_TEXT_NEXT = `(() => {
  const s = window.__obCanvasText;
  if (!s) return;
  for (const [canvas, list] of s.now) s.last.set(canvas, list);
  s.now.clear();
})()`;

// After a seek: [{ text, box: [x0, y0, x1, y1] }] in page pixels.
export const READ_TEXT_BOXES = `(() => {
  const found = [];
  const alphaOf = el => {
    let a = 1;
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden') return 0;
      a *= Number(s.opacity);
    }
    return a;
  };
  const add = (text, x0, y0, x1, y1) => {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(innerWidth, x1); y1 = Math.min(innerHeight, y1);
    if (x1 - x0 > 1 && y1 - y0 > 1 && found.length < 2000) found.push({ text: text.replace(/\\s+/g, ' ').trim().slice(0, 40), box: [x0, y0, x1, y1] });
  };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!n.data.trim() || !el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/i.test(el.tagName) || el.closest('[data-ob-guide]') || alphaOf(el) <= 0.15) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) add(n.data, r.left, r.top, r.right, r.bottom);
  }
  const s = window.__obCanvasText;
  if (s) for (const canvas of new Set([...s.last.keys(), ...s.now.keys()])) {
    if (!canvas.isConnected || !canvas.width || alphaOf(canvas) <= 0.15) continue;
    const r = canvas.getBoundingClientRect(), kx = r.width / canvas.width, ky = r.height / canvas.height;
    for (const { text, box: b } of s.now.get(canvas) || s.last.get(canvas)) add(text, r.left + b[0] * kx, r.top + b[1] * ky, r.left + b[2] * kx, r.top + b[3] * ky);
  }
  return found;
})()`;

// Draws the place of the subtitles on the still.
export function subtitleGuide([x0, y0, x1, y1]) {
  const css = `position:fixed;z-index:2147483647;margin:0;box-sizing:border-box;pointer-events:none;left:${x0}px;top:${y0}px;width:${x1 - x0}px;height:${y1 - y0}px;`
    + `border:3px dashed #ff3b6b;background:rgba(255,59,107,.16);`;
  return `(() => {
    if (document.querySelector('[data-ob-guide]')) return;
    const el = document.createElement('div');
    el.dataset.obGuide = '1';
    el.style.cssText = ${JSON.stringify(css)};
    document.documentElement.append(el);
  })()`;
}
