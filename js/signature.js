// Signature pad: canvas + pointer events (mouse, pen, touch), smoothed strokes,
// HiDPI aware, undo/clear, exports a trimmed transparent PNG data URL.

export class SignaturePad extends EventTarget {
  constructor(canvas) {
    super();
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.strokes = []; // [{ points: [{x,y,p}] }] in CSS pixels
    this.current = null;
    this.color = '#111827';
    this.#resize();
    this.ro = new ResizeObserver(() => { this.#resize(); this.#redraw(); });
    this.ro.observe(canvas);

    canvas.addEventListener('pointerdown', (e) => this.#down(e));
    canvas.addEventListener('pointermove', (e) => this.#move(e));
    canvas.addEventListener('pointerup', (e) => this.#up(e));
    canvas.addEventListener('pointercancel', (e) => this.#up(e));
    canvas.addEventListener('lostpointercapture', (e) => this.#up(e));
  }

  isEmpty() { return this.strokes.length === 0; }

  clear() {
    this.strokes = [];
    this.current = null;
    this.#redraw();
    this.dispatchEvent(new Event('change'));
  }

  undo() {
    this.strokes.pop();
    this.#redraw();
    this.dispatchEvent(new Event('change'));
  }

  #resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.cssW = r.width;
    this.cssH = r.height;
  }

  #pos(e) {
    const r = this.canvas.getBoundingClientRect();
    const p = e.pressure && e.pointerType === 'pen' ? e.pressure : 0.5;
    return { x: e.clientX - r.left, y: e.clientY - r.top, p };
  }

  #down(e) {
    if (e.button !== undefined && e.button > 0) return;
    e.preventDefault();
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    this.current = { points: [this.#pos(e)], id: e.pointerId };
    this.strokes.push(this.current);
    this.#redraw();
  }

  #move(e) {
    if (!this.current || e.pointerId !== this.current.id) return;
    e.preventDefault();
    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) {
      const pt = this.#pos(ev);
      const last = this.current.points[this.current.points.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.75) this.current.points.push(pt);
    }
    if (this.current.points.length > 5000) this.#up(e);
    this.#redraw();
  }

  #up(e) {
    if (!this.current || (e.pointerId !== undefined && e.pointerId !== this.current.id)) return;
    this.current = null;
    if (this.strokes.length > 300) this.strokes.shift();
    this.dispatchEvent(new Event('change'));
  }

  #drawStrokes(ctx, scale, offX = 0, offY = 0) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = this.color;
    ctx.fillStyle = this.color;
    for (const s of this.strokes) {
      const pts = s.points;
      const width = (1.4 + (pts[0]?.p ?? 0.5) * 2.2) * scale;
      ctx.lineWidth = width;
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc((pts[0].x - offX) * scale, (pts[0].y - offY) * scale, width / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo((pts[0].x - offX) * scale, (pts[0].y - offY) * scale);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2;
        const my = (pts[i].y + pts[i + 1].y) / 2;
        ctx.quadraticCurveTo((pts[i].x - offX) * scale, (pts[i].y - offY) * scale, (mx - offX) * scale, (my - offY) * scale);
      }
      const lp = pts[pts.length - 1];
      ctx.lineTo((lp.x - offX) * scale, (lp.y - offY) * scale);
      ctx.stroke();
    }
  }

  #redraw() {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.#drawStrokes(ctx, this.dpr);
  }

  /** Trimmed transparent PNG data URL, or '' when empty. Max ~600px wide. */
  toDataURL() {
    if (this.isEmpty()) return '';
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of this.strokes) for (const p of s.points) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
    const pad = 6;
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    const scale = Math.min(2, 600 / w, 240 / h);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    this.#drawStrokes(c.getContext('2d'), scale, x0, y0);
    return c.toDataURL('image/png');
  }

  /** Draw an existing PNG data URL into the pad as a static image (used when loading drafts). */
  async showImage(dataUrl) {
    this.strokes = [];
    this.#redraw();
    if (!dataUrl) return;
    const img = new Image();
    img.src = dataUrl;
    try { await img.decode(); } catch { return; }
    const { ctx } = this;
    const maxW = this.cssW * 0.9;
    const maxH = this.cssH * 0.8;
    const s = Math.min(maxW / img.width, maxH / img.height, 1);
    const w = img.width * s;
    const h = img.height * s;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.drawImage(img, (this.cssW - w) / 2, (this.cssH - h) / 2, w, h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  destroy() { this.ro.disconnect(); }
}
