// FileMetaBrowser -- side-by-side / swipe compare view.
//
// Opened from the file list: select a file, then Ctrl+click a second one,
// or use the right-click menu ("Compare with selected" / "Mark as compare A").
// Works with two images, two videos, or one of each. Videos play, pause,
// scrub and frame-step together; zoom/pan is linked across both sides.
//
// This module only exports helpers -- it registers nothing on its own, so
// ComfyUI auto-loading it from WEB_DIRECTORY is harmless.

const VID_RE = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;
const IMG_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;
const FPS_KEY = "filemeta_compare.fps";

export function isComparable(p) {
  return !!p && (VID_RE.test(p) || IMG_RE.test(p));
}

let current = null;
export function openCompare(pathA, pathB) {
  if (current) current.close();
  current = new CompareView(pathA, pathB);
}

const CSS = `
.fmc-root{position:fixed;inset:0;z-index:10005;background:#1b1b1b;color:#ddd;font:12px sans-serif;display:flex;flex-direction:column}
.fmc-bar{display:flex;gap:6px;align-items:center;padding:6px 10px;background:#262626;flex-wrap:wrap;border-bottom:1px solid #333}
.fmc-bar button,.fmc-bar label,.fmc-bar select{background:#3a3a3a;color:#ddd;border:0;padding:4px 9px;border-radius:4px;cursor:pointer;font:inherit}
.fmc-bar button:hover{background:#4a4a4a}
.fmc-bar button.on{background:#2d6cdf}
.fmc-bar input[type=range]{width:90px;vertical-align:middle}
.fmc-bar input[type=number]{background:#222;color:#ddd;border:1px solid #444;border-radius:3px;width:46px}
.fmc-bar .fmc-scr{flex:1;min-width:200px;width:auto}
.fmc-tm{font-family:Consolas,monospace;min-width:190px}
.fmc-hint{color:#888}
.fmc-close{margin-left:auto}
.fmc-main{flex:1;display:flex;min-height:0}
.fmc-pane{flex:1;position:relative;overflow:hidden;cursor:grab;border-left:1px solid #333}
.fmc-pane:active{cursor:grabbing}
.fmc-pane .fmc-m{position:absolute;left:0;top:0;transform-origin:0 0;user-select:none;-webkit-user-drag:none;pointer-events:none;max-width:none;max-height:none}
.fmc-px .fmc-pane .fmc-m{image-rendering:pixelated}
.fmc-tag{position:absolute;top:6px;background:#000b;padding:2px 7px;border-radius:3px;z-index:5;pointer-events:none;max-width:48%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmc-bw{position:absolute;inset:0;pointer-events:none}
.fmc-line{position:absolute;top:0;bottom:0;width:2px;background:#fff8;z-index:4;pointer-events:none}
`;

let styled = false;
function injectStyle() {
  if (styled) return;
  styled = true;
  const s = document.createElement("style");
  s.textContent = CSS;
  document.head.appendChild(s);
}

function rawUrl(p) { return `/filemeta/raw?path=${encodeURIComponent(p)}`; }
function baseName(p) {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i >= 0 ? p.slice(i + 1) : p;
}
function mk(tag, cls, attrs) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (attrs) for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

class CompareView {
  constructor(pathA, pathB) {
    injectStyle();
    this.paths = { A: pathA, B: pathB };
    this.info = { A: null, B: null };
    this.st = { s: 1, x: 0, y: 0 };
    this.mode = "side";
    this.playing = false;
    this.scrubbing = false;
    this.adj = { A: { bri: 1, con: 1, sat: 1 }, B: { bri: 1, con: 1, sat: 1 } };
    this.els = { A: [], B: [] };
    this._build();
    this._load("A");
    this._load("B");
    this.onKey = (e) => this._key(e);
    window.addEventListener("keydown", this.onKey, true);
    this.onResize = () => this.fit();
    window.addEventListener("resize", this.onResize);
    const tick = () => { this._tick(); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }

  // ---------- DOM ----------
  _build() {
    const r = (this.root = mk("div", "fmc-root"));
    r.innerHTML = `
<div class="fmc-bar">
  <button data-k="side" class="on">Side by side</button>
  <button data-k="swipe">Swipe</button>
  <input type="range" data-k="sw" min="0" max="100" value="50" style="display:none">
  <button data-k="fit">Fit (0)</button>
  <button data-k="swap" title="Swap which file is A and which is B">⇄ Swap A/B</button>
  <label><input type="checkbox" data-k="px"> Pixelated</label>
  <select data-k="adjT"><option value="B">Adjust B</option><option value="A">Adjust A</option><option value="AB">Adjust both</option></select>
  <label>Bri <input type="range" data-k="bri" min="0" max="2" step="0.01" value="1"> <span data-k="vbri">1.00</span></label>
  <label>Con <input type="range" data-k="con" min="0" max="2" step="0.01" value="1"> <span data-k="vcon">1.00</span></label>
  <label>Sat <input type="range" data-k="sat" min="0" max="2" step="0.01" value="1"> <span data-k="vsat">1.00</span></label>
  <button data-k="adjR">Reset adj</button>
  <span class="fmc-hint">Wheel zoom · Drag pan · S mode · 0 fit · Space play · , . frame · Shift+move swipe · Dbl-click slider reset · Esc close</span>
  <button data-k="close" class="fmc-close">✕ Close</button>
</div>
<div class="fmc-bar" data-k="tb" style="display:none">
  <button data-k="pp">▶</button>
  <button data-k="fb">◀ frame</button><button data-k="ff">frame ▶</button>
  <input type="range" class="fmc-scr" data-k="scr" min="0" max="1000" value="0">
  <span class="fmc-tm" data-k="tm">0.00 / 0.00s</span>
  <label>fps <input type="number" data-k="fps" min="1" max="120"></label>
  <label><input type="checkbox" data-k="loop" checked> Loop</label>
  <select data-k="aud"><option value="none">Audio off</option><option value="A">Audio A</option><option value="B">Audio B</option></select>
</div>
<div class="fmc-main">
  <div class="fmc-pane" data-k="pA"><div class="fmc-tag" style="left:6px" data-k="tA"></div></div>
  <div class="fmc-pane" data-k="pB"><div class="fmc-tag" style="left:6px" data-k="tB"></div></div>
  <div class="fmc-pane" data-k="pS" style="display:none">
    <div class="fmc-bw" data-k="bw"></div><div class="fmc-line" data-k="line"></div>
    <div class="fmc-tag" style="left:6px" data-k="tSA"></div><div class="fmc-tag" style="right:6px" data-k="tSB"></div>
  </div>
</div>`;
    const k = (this.k = {});
    r.querySelectorAll("[data-k]").forEach((n) => { k[n.dataset.k] = n; });
    k.fps.value = localStorage.getItem(FPS_KEY) || "24";

    // Media elements: one per visible pane per side (side-by-side + swipe).
    for (const w of ["A", "B"]) {
      const isVid = VID_RE.test(this.paths[w]);
      const make = () => {
        const m = isVid
          ? mk("video", "fmc-m", { muted: "", playsinline: "", preload: "auto" })
          : mk("img", "fmc-m", { draggable: "false" });
        if (isVid) m.muted = true;
        m.style.visibility = "hidden";
        return m;
      };
      const side = make(), sw = make();
      k["p" + w].insertBefore(side, k["p" + w].firstChild);
      if (w === "A") k.pS.insertBefore(sw, k.pS.firstChild);
      else k.bw.appendChild(sw);
      this.els[w] = [side, sw];
    }

    // Zoom / pan, linked across panes.
    for (const p of [k.pA, k.pB, k.pS]) {
      p.addEventListener("wheel", (e) => {
        e.preventDefault();
        const b = p.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top;
        const f = e.deltaY < 0 ? 1.2 : 1 / 1.2;
        this.st.x = mx - (mx - this.st.x) * f;
        this.st.y = my - (my - this.st.y) * f;
        this.st.s *= f;
        this.render();
      }, { passive: false });
      p.addEventListener("pointerdown", (e) => {
        p.setPointerCapture(e.pointerId);
        let lx = e.clientX, ly = e.clientY;
        const mv = (ev) => {
          this.st.x += ev.clientX - lx; this.st.y += ev.clientY - ly;
          lx = ev.clientX; ly = ev.clientY;
          this.render();
        };
        const up = () => { p.removeEventListener("pointermove", mv); p.removeEventListener("pointerup", up); };
        p.addEventListener("pointermove", mv);
        p.addEventListener("pointerup", up);
      });
    }
    k.pS.addEventListener("mousemove", (e) => {
      if (!e.shiftKey) return;
      const b = k.pS.getBoundingClientRect();
      k.sw.value = Math.round(((e.clientX - b.left) / b.width) * 100);
      this.render();
    });

    // Toolbar.
    k.side.onclick = () => this.setMode("side");
    k.swipe.onclick = () => this.setMode("swipe");
    k.sw.oninput = () => this.render();
    k.fit.onclick = () => this.fit();
    k.swap.onclick = () => openCompare(this.paths.B, this.paths.A);
    k.close.onclick = () => this.close();
    k.px.onchange = (e) => r.classList.toggle("fmc-px", e.target.checked);

    for (const key of ["bri", "con", "sat"]) {
      k[key].oninput = (e) => this._setAdj(key, +e.target.value);
      k[key].ondblclick = () => this._setAdj(key, 1);
    }
    k.adjT.onchange = () => this._syncSliders();
    k.adjR.onclick = () => {
      for (const w of ["A", "B"]) this.adj[w] = { bri: 1, con: 1, sat: 1 };
      this._syncSliders();
      this._applyAdj();
    };

    // Transport.
    k.pp.onclick = () => this.playPause();
    k.fb.onclick = () => this.step(-1);
    k.ff.onclick = () => this.step(1);
    k.scr.oninput = (e) => {
      this.scrubbing = true;
      if (this.playing) this.playPause();
      const a = this._active();
      if (a.length && a[0].duration) this._seekAll((e.target.value / 1000) * a[0].duration);
    };
    k.scr.onchange = () => { this.scrubbing = false; };
    k.aud.onchange = () => this._applyAudio();
    k.fps.onchange = () => { try { localStorage.setItem(FPS_KEY, k.fps.value); } catch (e) { /* ignore */ } };

    document.body.appendChild(r);
  }

  // ---------- loading ----------
  _load(w) {
    const path = this.paths[w], isVid = VID_RE.test(path), url = rawUrl(path);
    const els = this.els[w];
    let n = 0;
    const done = (nw, nh) => {
      this.info[w] = { w: nw, h: nh, name: baseName(path), vid: isVid };
      els.forEach((m) => { m.style.visibility = ""; });
      this._tags();
      this.fit();
      this._applyAdj();
      this._updTransport();
    };
    els.forEach((m) => {
      if (isVid) m.onloadedmetadata = () => { if (++n === els.length) done(m.videoWidth, m.videoHeight); };
      else m.onload = () => { if (++n === els.length) done(m.naturalWidth, m.naturalHeight); };
      m.onerror = () => {
        const msg = `${w}: couldn't load ${baseName(path)}` + (isVid ? " (browser can't decode this video codec)" : "");
        this.k["t" + w].textContent = this.k["tS" + w].textContent = msg;
      };
      m.src = url;
    });
  }

  _tags() {
    for (const w of ["A", "B"]) {
      const i = this.info[w];
      if (!i) continue;
      const t = `${w}: ${i.name}  ${i.w}×${i.h}${i.vid ? "  (video)" : ""}`;
      for (const tag of [this.k["t" + w], this.k["tS" + w]]) {
        tag.textContent = t;
        tag.title = this.paths[w];
      }
    }
  }

  // ---------- view ----------
  _pane() { return this.mode === "side" ? this.k.pA : this.k.pS; }

  fit() {
    const r = this.info.A || this.info.B;
    if (!r) return;
    const pr = this._pane().getBoundingClientRect();
    const W = Math.min(pr.width, (pr.height * r.w) / r.h);
    this.root.querySelectorAll(".fmc-m").forEach((m) => { m.style.width = W + "px"; });
    this.st.s = 1;
    this.st.x = (pr.width - W) / 2;
    this.st.y = (pr.height - (W * r.h) / r.w) / 2;
    this.render();
  }

  render() {
    const t = `translate(${this.st.x}px,${this.st.y}px) scale(${this.st.s})`;
    this.root.querySelectorAll(".fmc-m").forEach((m) => { m.style.transform = t; });
    const v = this.k.sw.value;
    this.k.bw.style.clipPath = `inset(0 0 0 ${v}%)`;
    this.k.line.style.left = v + "%";
  }

  setMode(m) {
    const a = this._active(), t = a.length ? a[0].currentTime : 0;
    if (this.playing) this.playPause();
    this.root.querySelectorAll("video.fmc-m").forEach((v) => v.pause());
    this.mode = m;
    const k = this.k;
    k.pA.style.display = k.pB.style.display = m === "side" ? "" : "none";
    k.pS.style.display = m === "swipe" ? "block" : "none";
    k.sw.style.display = m === "swipe" ? "" : "none";
    k.side.classList.toggle("on", m === "side");
    k.swipe.classList.toggle("on", m === "swipe");
    this.fit();
    this._seekAll(t);
    this._applyAudio();
  }

  // ---------- color adjust ----------
  _applyAdj() {
    for (const w of ["A", "B"]) {
      const a = this.adj[w];
      const f = `brightness(${a.bri}) contrast(${a.con}) saturate(${a.sat})`;
      this.els[w].forEach((m) => { m.style.filter = f; });
    }
  }

  _syncSliders() {
    const a = this.adj[this.k.adjT.value === "B" ? "B" : "A"];
    for (const key of ["bri", "con", "sat"]) {
      this.k[key].value = a[key];
      this.k["v" + key].textContent = (+a[key]).toFixed(2);
    }
  }

  _setAdj(key, v) {
    const t = this.k.adjT.value;
    for (const w of t === "AB" ? ["A", "B"] : [t]) this.adj[w][key] = v;
    this.k[key].value = v;
    this.k["v" + key].textContent = v.toFixed(2);
    this._applyAdj();
  }

  // ---------- video transport ----------
  _active() {
    const panes = this.mode === "side" ? [this.k.pA, this.k.pB] : [this.k.pS];
    const out = [];
    for (const p of panes) p.querySelectorAll("video.fmc-m").forEach((v) => { if (v.currentSrc) out.push(v); });
    return out;
  }

  _updTransport() {
    const anyVid = (this.info.A && this.info.A.vid) || (this.info.B && this.info.B.vid);
    this.k.tb.style.display = anyVid ? "" : "none";
    this._applyAudio();
  }

  _seekAll(t) {
    this.root.querySelectorAll("video.fmc-m").forEach((v) => {
      if (v.currentSrc && v.duration) v.currentTime = Math.min(t, v.duration);
    });
  }

  playPause() {
    const a = this._active();
    if (!a.length) return;
    this.playing = !this.playing;
    const m = a[0];
    if (this.playing) {
      if (m.ended || m.currentTime >= m.duration - 0.01) this._seekAll(0);
      a.forEach((v) => v.play().catch(() => {}));
    } else {
      a.forEach((v) => v.pause());
      this._seekAll(m.currentTime);
    }
    this.k.pp.textContent = this.playing ? "❚❚" : "▶";
  }

  step(d) {
    const a = this._active();
    if (!a.length) return;
    if (this.playing) this.playPause();
    const fps = +this.k.fps.value || 24;
    this._seekAll(Math.max(0, a[0].currentTime + d / fps));
  }

  _applyAudio() {
    const s = this.k.aud.value;
    this.root.querySelectorAll("video.fmc-m").forEach((v) => { v.muted = true; });
    this._active().forEach((v) => { if (this.els[s] && this.els[s].includes(v)) v.muted = false; });
  }

  _tick() {
    const a = this._active();
    if (!a.length) return;
    const m = a[0], t = m.currentTime, fps = +this.k.fps.value || 24;
    if (this.playing) {
      a.slice(1).forEach((v) => {
        if (!v.ended && t < v.duration && Math.abs(v.currentTime - t) > 0.08) v.currentTime = t;
      });
      if (m.ended) {
        if (this.k.loop.checked) {
          this._seekAll(0);
          a.forEach((v) => v.play().catch(() => {}));
        } else {
          this.playing = false;
          this.k.pp.textContent = "▶";
        }
      }
    }
    if (!this.scrubbing) this.k.scr.value = m.duration ? (t / m.duration) * 1000 : 0;
    this.k.tm.textContent = `${t.toFixed(2)} / ${(m.duration || 0).toFixed(2)}s  f${Math.round(t * fps)}`;
  }

  // ---------- keys / close ----------
  _key(e) {
    const tgt = e.target;
    // Let typing into our own fps box / dropdowns work normally.
    if (tgt && this.root.contains(tgt) && (tgt.tagName === "SELECT" || (tgt.tagName === "INPUT" && tgt.type === "number"))) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.close(); }
      return;
    }
    let handled = true;
    if (e.key === "Escape") this.close();
    else if (e.key === "s" || e.key === "S") this.setMode(this.mode === "side" ? "swipe" : "side");
    else if (e.key === "0") this.fit();
    else if (e.key === " ") this.playPause();
    else if (e.key === "," || e.key === "ArrowLeft") this.step(-1);
    else if (e.key === "." || e.key === "ArrowRight") this.step(1);
    else handled = false;
    if (handled) e.preventDefault();
    // Swallow every key while the compare view is open, so nothing reaches
    // the graph behind it (e.g. Delete removing selected nodes).
    e.stopPropagation();
  }

  close() {
    cancelAnimationFrame(this.raf);
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("resize", this.onResize);
    this.root.querySelectorAll("video").forEach((v) => {
      v.pause();
      v.removeAttribute("src");
      v.load();
    });
    this.root.remove();
    if (current === this) current = null;
  }
}
