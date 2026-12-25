// Busca hojas de papel (rectángulos) en cada cuadro de la cámara. Corre en un Worker.
// Recibe {id, w, h, data: ArrayBuffer RGBA} y responde {id, quads: [[{x,y} x4], ...]}.
'use strict';
let ready = false;

function start() {
  ready = true;
  postMessage({ ready: true });
}
try {
  importScripts('https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js');
  if (self.cv && cv.Mat) start();
  else if (self.cv instanceof Promise) cv.then(m => { self.cv = m; start(); });
  else cv.onRuntimeInitialized = start;
} catch (e) {
  postMessage({ error: String(e) });
}

// Ajusta una recta (punto + dirección) por mínimos cuadrados, descartando puntos desviados
function fitLine(pts) {
  let line = null;
  for (let pass = 0; pass < 4; pass++) {
    if (pts.length < 6) return null;
    let mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
    for (const p of pts) { mx += p.x; my += p.y; }
    mx /= pts.length; my /= pts.length;
    for (const p of pts) { const a = p.x - mx, b = p.y - my; xx += a * a; xy += a * b; yy += b * b; }
    const t = Math.atan2(2 * xy, xx - yy) / 2;
    line = { x: mx, y: my, dx: Math.cos(t), dy: Math.sin(t) };
    const res = pts.map(p => Math.abs((p.x - mx) * line.dy - (p.y - my) * line.dx));
    const med = [...res].sort((a, b) => a - b)[res.length >> 1], lim = Math.max(.35, med * 2.5);
    const keep = pts.filter((_, i) => res[i] <= lim);
    if (keep.length === pts.length) break;
    pts = keep;
  }
  return line;
}

function meet(a, b) {
  const d = a.dx * b.dy - a.dy * b.dx;
  if (Math.abs(d) < 1e-3) return null;
  const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / d;
  return { x: a.x + t * a.dx, y: a.y + t * a.dy };
}

// Lleva cada lado al borde real con precisión menor a un píxel y cruza los lados.
// Así las esquinas redondeadas o dobladas no afectan.
function refine(q, g, w, h, reach) {
  const at = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || j < 0 || i >= w - 1 || j >= h - 1) return NaN;
    const a = x - i, b = y - j, k = j * w + i;
    return (g[k] * (1 - a) + g[k + 1] * a) * (1 - b) + (g[k + w] * (1 - a) + g[k + w + 1] * a) * b;
  };
  const lines = [];
  for (let s = 0; s < 4; s++) {
    const a = q[s], b = q[(s + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y);
    const nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
    const n = Math.min(80, Math.max(16, Math.round(L / 3))), prof = [];
    for (let i = 0; i < n; i++) {
      const t = .12 + .76 * i / (n - 1), x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, d = [];
      for (let r = -reach; r <= reach; r += .5) d.push(at(x + nx * (r + 1), y + ny * (r + 1)) - at(x + nx * (r - 1), y + ny * (r - 1)));
      prof.push({ x, y, d });
    }
    // Máximo del gradiente con un mismo sentido de contraste en todo el lado. Se prueban
    // los dos sentidos y gana el borde más fuerte: una sombra fina no lo desvía.
    let pts = [], best = 0;
    for (const S of [1, -1]) {
      const found = [];
      let force = 0;
      for (const { x, y, d } of prof) {
        let m = -1;
        for (let i = 1; i < d.length - 1; i++) if (d[i] * S > 8 && d[i - 1] * S <= d[i] * S && d[i + 1] * S <= d[i] * S && (m < 0 || d[i] * S > d[m] * S)) m = i;
        if (m < 0) continue;
        const l = d[m - 1] * S, c = d[m] * S, r = d[m + 1] * S, den = l - 2 * c + r;
        const o = -reach + .5 * (m + (den < 0 ? (l - r) / (2 * den) : 0));
        found.push({ x: x + nx * o, y: y + ny * o });
        force += c;
      }
      if (force > best) { best = force; pts = found; }
    }
    if (pts.length < n * .5) return null;
    const line = fitLine(pts);
    if (!line) return null;
    lines.push(line);
  }
  const out = [0, 1, 2, 3].map(i => meet(lines[(i + 3) % 4], lines[i]));
  return out.every((p, i) => p && Math.hypot(p.x - q[i].x, p.y - q[i].y) < reach * 4) ? out : null;
}

// Cruza los cuatro lados más largos del contorno: vale con esquinas redondeadas o dobladas
function fourSides(d, n, all, m) {
  const e = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, x = d[i * 2], y = d[i * 2 + 1], dx = d[j * 2] - x, dy = d[j * 2 + 1] - y, l = Math.hypot(dx, dy) || 1;
    e.push({ i, l, x, y, dx: dx / l, dy: dy / l });
  }
  const s = e.sort((a, b) => b.l - a.l).slice(0, 4).sort((a, b) => a.i - b.i);
  // Endereza cada lado con los puntos del contorno de su tramo central
  const near = s.map(() => []), step = Math.max(1, Math.floor(m / 1200));
  for (let k = 0; k < m; k += step) {
    const x = all[k * 2], y = all[k * 2 + 1];
    s.forEach((a, i) => {
      const t = ((x - a.x) * a.dx + (y - a.y) * a.dy) / a.l, o = Math.abs((x - a.x) * a.dy - (y - a.y) * a.dx);
      if (t > .15 && t < .85 && o < a.l * .04 + 3) near[i].push({ x, y });
    });
  }
  const lines = s.map((a, i) => fitLine(near[i]) || a);
  const q = lines.map((a, i) => meet(lines[(i + 3) % 4], a));
  return q.every(Boolean) ? q : null;
}
const size = q => Math.abs(q.reduce((t, a, i) => { const b = q[(i + 1) % 4]; return t + a.x * b.y - a.y * b.x; }, 0)) / 2;

function find(data, w, h) {
  const src = cv.matFromImageData({ data: new Uint8ClampedArray(data), width: w, height: h });
  const gray = new cv.Mat(), bin = new cv.Mat(), kernel = cv.Mat.ones(3, 3, cv.CV_8U), rough = [];
  const collect = () => {
    const cs = new cv.MatVector(), hi = new cv.Mat();
    cv.findContours(bin, cs, hi, cv.RETR_LIST, cv.CHAIN_APPROX_NONE);
    for (let i = 0; i < cs.size(); i++) {
      const c = cs.get(i);
      if (c.rows >= 4) {
        const box = cv.boundingRect(c);
        if (box.width * box.height > w * h * .004) {
          const hull = new cv.Mat(), ap = new cv.Mat();
          cv.convexHull(c, hull);
          cv.approxPolyDP(hull, ap, .008 * cv.arcLength(hull, true), true);
          const area = cv.contourArea(hull);
          // El contorno puede venir doble, pero no debe ser mucho menor que su envolvente
          if (ap.rows >= 4 && ap.rows <= 14 && area > w * h * .003 && area < w * h * .9 && Math.abs(cv.contourArea(c)) > area * .85) {
            const q = fourSides(ap.data32S, ap.rows, c.data32S, c.rows);
            if (q && Math.abs(size(q) / area - 1) < .1 && q.every(p => p.x > 2 && p.y > 2 && p.x < w - 3 && p.y < h - 3)) rough.push({ q, area });
          }
          hull.delete(); ap.delete();
        }
      }
      c.delete();
    }
    cs.delete(); hi.delete();
  };
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    cv.threshold(gray, bin, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU); collect();
    cv.Canny(gray, bin, 30, 90); cv.dilate(bin, bin, kernel); collect();
    const g = gray.data, out = [];
    rough.sort((a, b) => b.area - a.area);
    for (const { q } of rough) {
      if (out.length >= 8) break;
      const near = o => o.reduce((s, p) => s + Math.min(...q.map(r => Math.hypot(p.x - r.x, p.y - r.y))), 0) / 4;
      if (out.some(o => near(o) < 6)) continue;
      const r = refine(q, g, w, h, 8);
      const f = r && (refine(r, g, w, h, 3) || r); // segunda pasada, más cerca del borde
      if (f && !out.some(o => near(o) < 4)) out.push(f);
    }
    return out;
  } finally {
    src.delete(); gray.delete(); bin.delete(); kernel.delete();
  }
}

onmessage = e => {
  const { id, w, h, data } = e.data;
  let quads = [];
  if (ready) try { quads = find(data, w, h); } catch (err) { console.error('detector', err); }
  postMessage({ id, quads });
};
