import { app } from "../../scripts/app.js";
import { openCompare, isComparable } from "./filemeta_compare.js";

const STORAGE_KEY = "filemeta_browser.lastPath";
const STORAGE_KEY_WIDTH = "filemeta_browser.listWidth";
const DND_MIME = "application/x-filemeta-path";
const DND_MIME_WORKFLOW = "application/x-filemeta-loadworkflow";
const DRAGGABLE_EXTS = /\.(png|jpe?g|webp|bmp|gif|mp4|mov|mkv|webm|m4v|avi|mp3|wav|flac|ogg)$/i;
// Rows that can be dragged: media (onto a node, or onto empty canvas to import
// its embedded workflow) plus .json workflows (onto the canvas to open).
const ROW_DRAG_EXTS = /\.(png|jpe?g|webp|bmp|gif|mp4|mov|mkv|webm|m4v|avi|mp3|wav|flac|ogg|json)$/i;
const MODEL_EXTS_RE = /\.(stl|obj|glb|gltf|ply|3mf)$/i;
// esm.sh resolves each addon module's internal bare "three" import back to
// this exact pinned build for us, so core and addons share one THREE
// instance without needing a browser-side <script type="importmap">.
// Pinned to 0.180.0 rather than latest: esm.sh's bundle of 3MFLoader.js is
// broken (500s) on newer 0.186.x builds -- verified 0.180.0 serves it fine,
// along with the other loaders and OrbitControls.
const THREE_VERSION = "0.180.0";
const THREE_ESM_BASE = `https://esm.sh/three@${THREE_VERSION}`;
const MODEL_LOADER_PATHS = {
  stl: "examples/jsm/loaders/STLLoader.js",
  ply: "examples/jsm/loaders/PLYLoader.js",
  obj: "examples/jsm/loaders/OBJLoader.js",
  glb: "examples/jsm/loaders/GLTFLoader.js",
  gltf: "examples/jsm/loaders/GLTFLoader.js",
  "3mf": "examples/jsm/loaders/3MFLoader.js",
};

function fmtBytes(n) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function guessMime(fileName) {
  const ext = (fileName.match(/\.[^.]+$/) || [""])[0].toLowerCase();
  const map = {
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".webm": "video/webm",
    ".m4v": "video/x-m4v",
    ".avi": "video/x-msvideo",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
  };
  return map[ext] || "application/octet-stream";
}

function fmtDate(t) {
  if (t == null) return "";
  const d = new Date(t * 1000);
  return d.toLocaleString();
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (k === "class") node.className = v;
      else node.setAttribute(k, v);
    }
  }
  for (const c of children) {
    if (c == null) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

const STYLE = `
#filemeta-toggle-btn {
  position: fixed; top: 8px; right: 8px; z-index: 9998;
  background: #2a2a2a; color: #ddd; border: 1px solid #555; border-radius: 6px;
  padding: 6px 10px; font-size: 12px; cursor: pointer; font-family: sans-serif;
}
#filemeta-toggle-btn:hover { background: #3a3a3a; }
#filemeta-panel {
  position: fixed; top: 0; right: 0; bottom: 0; width: 720px; max-width: 92vw;
  background: #1e1e1e; color: #ddd; z-index: 9999; display: none;
  border-left: 1px solid #444; font-family: sans-serif; font-size: 12px;
  flex-direction: column;
}
#filemeta-panel.open { display: flex; }
#filemeta-header {
  display: flex; align-items: center; gap: 6px; padding: 8px;
  border-bottom: 1px solid #444; background: #262626;
}
#filemeta-path { flex: 1; background: #111; border: 1px solid #444; color: #ccc;
  padding: 4px 6px; border-radius: 4px; font-family: monospace; font-size: 11px; }
#filemeta-body { flex: 1; display: flex; min-height: 0; }
#filemeta-listpane { flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; }
#filemeta-resize-handle { width: 8px; flex-shrink: 0; cursor: col-resize; background: #3a3a3a;
  display: flex; align-items: center; justify-content: center; color: #666; font-size: 10px;
  letter-spacing: -2px; user-select: none; }
#filemeta-resize-handle:hover, #filemeta-resize-handle:active { background: #5a8ac6; color: #eee; }
#filemeta-sortbar { display: grid; grid-template-columns: 1fr 48px 56px 96px; align-items: center;
  background: #262626; border-bottom: 1px solid #444; flex-shrink: 0; }
.filemeta-sortcol { padding: 4px 6px; font-size: 10px; color: #999; cursor: pointer;
  user-select: none; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.filemeta-sortcol:hover { color: #ccc; background: #2f2f2f; }
.filemeta-sortcol.active { color: #9cf; font-weight: bold; }
#filemeta-list { flex: 1; overflow-y: auto; }
#filemeta-preview { flex-shrink: 0; overflow-y: auto; padding: 10px; }
.filemeta-row { display: grid; grid-template-columns: 1fr 48px 56px 96px; align-items: center;
  padding: 4px 8px; cursor: pointer; border-bottom: 1px solid #262626; }
.filemeta-row:hover { background: #2a2a2a; }
.filemeta-row.selected { background: #37506b; }
.filemeta-row .fm-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 4px; }
.filemeta-row .fm-type, .filemeta-row .fm-size, .filemeta-row .fm-date { color: #888; font-size: 10px; }
.filemeta-btn { background: #333; color: #ddd; border: 1px solid #555; border-radius: 4px;
  padding: 4px 8px; cursor: pointer; font-size: 11px; }
.filemeta-btn:hover { background: #444; }
.filemeta-tabs { display: flex; gap: 4px; margin-bottom: 8px; }
.filemeta-tab { padding: 4px 10px; background: #2a2a2a; border: 1px solid #444;
  border-bottom: none; cursor: pointer; border-radius: 4px 4px 0 0; }
.filemeta-tab.active { background: #37506b; }
.filemeta-tab-content { display: none; border: 1px solid #444; padding: 8px; border-radius: 0 4px 4px 4px; }
.filemeta-tab-content.active { display: block; }
.filemeta-pre { white-space: pre-wrap; word-break: break-word; font-family: monospace;
  font-size: 11px; background: #141414; padding: 8px; border-radius: 4px; max-height: 60vh; overflow-y: auto; }
.filemeta-node-row { border-bottom: 1px solid #2a2a2a; padding: 3px 0; }
.filemeta-prompt-block { background: #141414; padding: 6px; border-radius: 4px; margin-bottom: 6px; }
.filemeta-section-title { font-weight: bold; margin: 10px 0 4px; color: #9cc; }
img.filemeta-preview-img { max-width: 100%; border-radius: 4px; border: 1px solid #333; }
.filemeta-preview-media { max-width: 100%; border-radius: 4px; border: 1px solid #333; background: #000; display: block; }
audio.filemeta-preview-media { width: 100%; height: 32px; }
.filemeta-enlarge-btn { margin: 6px 0; }
#filemeta-overlay {
  position: fixed; inset: 0; background: rgba(0,0,0,0.88); z-index: 10001;
  display: flex; align-items: center; justify-content: center;
}
#filemeta-overlay video { max-width: 92vw; max-height: 90vh; }
#filemeta-overlay img.filemeta-overlay-img { position: absolute; left: 0; top: 0; transform-origin: 0 0;
  max-width: none; max-height: none; cursor: grab; user-select: none; -webkit-user-drag: none; }
#filemeta-overlay img.filemeta-overlay-img.dragging { cursor: grabbing; }
#filemeta-zoom-label { position: fixed; top: 16px; left: 16px; z-index: 10002; background: rgba(0,0,0,0.6);
  color: #ddd; font: 12px sans-serif; padding: 4px 8px; border-radius: 4px; pointer-events: none; }
.filemeta-model-viewer { width: 100%; height: 360px; background: #141414; border-radius: 4px;
  border: 1px solid #333; position: relative; color: #888; display: flex; align-items: center;
  justify-content: center; overflow: hidden; }
.filemeta-model-viewer canvas { display: block; }
#filemeta-overlay-close {
  position: fixed; top: 16px; right: 16px; z-index: 10002;
}
#filemeta-ctxmenu {
  position: fixed; z-index: 10003; background: #262626; color: #ddd; border: 1px solid #666;
  border-radius: 6px; padding: 4px 0; min-width: 210px; font-family: sans-serif; font-size: 12px;
  box-shadow: 0 4px 14px rgba(0,0,0,0.55);
}
.filemeta-ctx-item { padding: 6px 14px; cursor: pointer; white-space: nowrap; }
.filemeta-ctx-item:hover { background: #37506b; }
.filemeta-ctx-sep { height: 1px; background: #444; margin: 4px 0; }
.filemeta-pathbtns { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.filemeta-srcwf { background: #182330; border: 1px solid #2d4a66; border-radius: 4px; padding: 8px; margin-bottom: 10px; }
.filemeta-srcwf-row { padding: 6px 0; border-top: 1px solid #2a3a4a; }
.filemeta-srcwf-row:first-of-type { border-top: none; }
.filemeta-srcwf-name { font-weight: bold; color: #cde; word-break: break-all; }
.filemeta-srcwf-note { color: #8a9aaa; font-size: 10px; margin-top: 2px; }
.filemeta-srcwf-warn { color: #e8b86a; font-size: 11px; margin: 4px 0; }
.filemeta-btn:disabled { opacity: 0.4; cursor: default; }
.filemeta-preview-name:hover { color: #9cf !important; text-decoration: underline; }
`;

// Clipboard helper: navigator.clipboard only exists in secure contexts
// (localhost is fine, a LAN IP is not), so fall back to a hidden textarea.
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* fall through to legacy path */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

function splitPath(p) {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return {
    name: i >= 0 ? p.slice(i + 1) : p,
    folder: i >= 0 ? p.slice(0, i) : "",
  };
}

class FileMetaBrowser {
  constructor() {
    this.currentPath = localStorage.getItem(STORAGE_KEY) || "";
    this.selectedFile = null;
    this.sortKey = "name";
    this.sortDir = "asc";
    this.currentEntries = [];
    this.currentIsRoot = false;
    this.HANDLE_WIDTH = 8;
    // Fixed width for the preview pane -- resizing the list pane grows the
    // panel itself (further to the left, since the panel is right-anchored)
    // rather than stealing space from the preview.
    this.previewWidth = 440;
    this._overlay = null;
    this._overlayReturn = null;
    this._injectStyle();
    this._buildDom();
    this._loadDir(this.currentPath);
    this._installCanvasDrop();
    this._installErrorCatcher();
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this._overlay) this._closeOverlay();
    });
  }

  // Pops the given <video> element out of the (small) preview pane into a
  // full-size overlay. Reparents the same DOM node rather than cloning it,
  // so playback position/state carries over seamlessly.
  _enlargeMedia(mediaEl) {
    if (this._overlay) this._closeOverlay();
    const overlay = el("div", {
      id: "filemeta-overlay",
      onclick: (e) => { if (e.target === overlay) this._closeOverlay(); },
    });
    const closeBtn = el("button", {
      id: "filemeta-overlay-close",
      class: "filemeta-btn",
      onclick: () => this._closeOverlay(),
    }, "✕ Close");

    this._overlayReturn = { parent: mediaEl.parentNode, next: mediaEl.nextSibling, el: mediaEl };
    overlay.appendChild(mediaEl);
    document.body.appendChild(overlay);
    document.body.appendChild(closeBtn);
    this._overlay = overlay;
    this._overlayCloseBtn = closeBtn;
  }

  // Double-click an image file in the list: show it full size in the
  // overlay, loaded from the original file (not the small preview copy).
  // Close with the button, a click on the dark backdrop, or Esc.
  _viewImage(fullPath) {
    if (this._overlay) this._closeOverlay();
    const overlay = el("div", {
      id: "filemeta-overlay",
      onclick: (e) => { if (e.target === overlay && !moved) this._closeOverlay(); },
    });
    const img = el("img", { class: "filemeta-overlay-img", draggable: "false" });
    const label = el("div", { id: "filemeta-zoom-label" }, "");
    overlay.appendChild(img);

    // View state: image drawn at scale s with its top-left at (x, y).
    let s = 1, x = 0, y = 0, fitScale = 1, moved = false;
    const apply = () => {
      img.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
      label.textContent = `${Math.round(s * 100)}%  ·  ${img.naturalWidth}×${img.naturalHeight}  ·  wheel = zoom, drag = pan, dbl-click = fit/100%`;
    };
    const fit = () => {
      const vw = window.innerWidth, vh = window.innerHeight;
      fitScale = Math.min(vw * 0.96 / img.naturalWidth, vh * 0.94 / img.naturalHeight, 1);
      s = fitScale;
      x = (vw - img.naturalWidth * s) / 2;
      y = (vh - img.naturalHeight * s) / 2;
      apply();
    };
    // Zoom around a screen point so the pixel under the cursor stays put.
    const zoomAt = (newS, cx, cy) => {
      newS = Math.max(0.05, Math.min(newS, 32));
      x = cx - (cx - x) * (newS / s);
      y = cy - (cy - y) * (newS / s);
      s = newS;
      apply();
    };
    img.onload = fit;
    img.src = `/filemeta/raw?path=${encodeURIComponent(fullPath)}`;

    overlay.addEventListener("wheel", (e) => {
      e.preventDefault();
      zoomAt(s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY);
    }, { passive: false });

    img.addEventListener("dblclick", (e) => {
      e.stopPropagation();
      if (Math.abs(s - 1) < 0.001) fit(); else zoomAt(1, e.clientX, e.clientY);
    });

    let startX = 0, startY = 0, origX = 0, origY = 0, down = false;
    img.addEventListener("pointerdown", (e) => {
      down = true; moved = false;
      startX = e.clientX; startY = e.clientY; origX = x; origY = y;
      img.setPointerCapture(e.pointerId);
      img.classList.add("dragging");
    });
    img.addEventListener("pointermove", (e) => {
      if (!down) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      x = origX + dx; y = origY + dy;
      apply();
    });
    const up = () => { down = false; img.classList.remove("dragging"); setTimeout(() => { moved = false; }, 0); };
    img.addEventListener("pointerup", up);
    img.addEventListener("pointercancel", up);

    const closeBtn = el("button", {
      id: "filemeta-overlay-close",
      class: "filemeta-btn",
      onclick: () => this._closeOverlay(),
    }, "✕ Close");
    this._overlayReturn = { parent: null, next: null, el: null };
    document.body.appendChild(overlay);
    document.body.appendChild(closeBtn);
    document.body.appendChild(label);
    this._overlay = overlay;
    this._overlayCloseBtn = closeBtn;
    this._overlayLabel = label;
  }

  // Video/audio default to looping (repeat playback helps when you need
  // several passes to catch everything in a clip) with a click-to-toggle
  // button in case a given file needs to just play once.
  _buildLoopToggle(mediaEl) {
    const btn = el("button", {
      class: "filemeta-btn",
      onclick: () => {
        mediaEl.loop = !mediaEl.loop;
        btn.textContent = mediaEl.loop ? "🔁 Loop: On" : "🔁 Loop: Off";
      },
    }, mediaEl.loop ? "🔁 Loop: On" : "🔁 Loop: Off");
    return btn;
  }

  _closeOverlay() {
    if (!this._overlay) return;
    const { parent, next, el: node, isModel } = this._overlayReturn;
    if (parent) parent.insertBefore(node, next || null);
    if (isModel && this._modelViewer) {
      // Shrink the renderer back down to the small preview-pane size --
      // the canvas itself doesn't auto-resize when its container does.
      const mv = this._modelViewer;
      node.style.width = "100%";
      node.style.height = "360px";
      const w = node.clientWidth || 400;
      const h = 360;
      mv.renderer.setSize(w, h);
      mv.camera.aspect = w / h;
      mv.camera.updateProjectionMatrix();
    }
    this._overlay.remove();
    if (this._overlayCloseBtn) this._overlayCloseBtn.remove();
    if (this._overlayLabel) { this._overlayLabel.remove(); this._overlayLabel = null; }
    this._overlay = null;
    this._overlayReturn = null;
    this._overlayCloseBtn = null;
  }

  // ---- 3D mesh preview (STL/OBJ/GLB/GLTF/PLY/3MF) via three.js, loaded
  // on demand from esm.sh so the extension itself ships no bundled library. ----

  async _ensureThree() {
    if (!this._threePromise) this._threePromise = import(THREE_ESM_BASE);
    return this._threePromise;
  }

  async _ensureOrbitControls() {
    if (!this._orbitPromise) {
      this._orbitPromise = import(`${THREE_ESM_BASE}/examples/jsm/controls/OrbitControls.js`);
    }
    return this._orbitPromise;
  }

  async _ensureModelLoader(ext) {
    const rel = MODEL_LOADER_PATHS[ext];
    if (!rel) return null;
    this._loaderCache = this._loaderCache || {};
    if (!this._loaderCache[ext]) this._loaderCache[ext] = import(`${THREE_ESM_BASE}/${rel}`);
    return this._loaderCache[ext];
  }

  _disposeModelViewer() {
    if (!this._modelViewer) return;
    try {
      cancelAnimationFrame(this._modelViewer.animId);
      this._modelViewer.controls.dispose();
      this._modelViewer.renderer.dispose();
      this._modelViewer.scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m.dispose && m.dispose());
        }
      });
    } catch (e) { /* best-effort cleanup */ }
    this._modelViewer = null;
  }

  async _renderModelPreview(container, data) {
    const ext = (data.ext || "").replace(".", "").toLowerCase();
    let THREE, OrbitControlsMod, LoaderMod;
    try {
      [THREE, OrbitControlsMod, LoaderMod] = await Promise.all([
        this._ensureThree(),
        this._ensureOrbitControls(),
        this._ensureModelLoader(ext),
      ]);
    } catch (err) {
      container.textContent = "";
      container.appendChild(el("div", { style: { color: "#e88", padding: "10px" } },
        "Couldn't load the 3D viewer library (needs internet access): " + err));
      return;
    }
    if (!LoaderMod) {
      container.textContent = "";
      container.appendChild(el("div", { style: { color: "#996" } }, `No loader available for .${ext} files.`));
      return;
    }

    // A newer selection may have already moved on while the modules above
    // were loading -- don't render into a container nobody's looking at.
    if (!container.isConnected) return;

    container.textContent = "";
    const width = container.clientWidth || 400;
    const height = 360;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.setClearColor(0x141414, 1);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 10000);

    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const dirLight = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight.position.set(3, 5, 4);
    scene.add(dirLight);
    const dirLight2 = new THREE.DirectionalLight(0xffffff, 0.4);
    dirLight2.position.set(-3, -2, -4);
    scene.add(dirLight2);

    const controls = new OrbitControlsMod.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    const material = new THREE.MeshStandardMaterial({ color: 0x9fb4c7, metalness: 0.05, roughness: 0.7 });

    const fitAndAdd = (object3d) => {
      object3d.traverse((child) => {
        // STL/PLY carry no material of their own; give bare geometry ours
        // so it's actually visible instead of invisible/default-black.
        if (child.isMesh && (!child.material || ext === "stl" || ext === "ply")) {
          child.material = material;
        }
      });
      scene.add(object3d);

      const box = new THREE.Box3().setFromObject(object3d);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      object3d.position.sub(center);

      const maxDim = Math.max(size.x, size.y, size.z) || 1;
      const dist = maxDim * 1.8;
      camera.position.set(dist, dist * 0.8, dist);
      camera.near = maxDim / 100;
      camera.far = maxDim * 100;
      camera.updateProjectionMatrix();
      controls.target.set(0, 0, 0);
      controls.update();
    };

    try {
      const url = `/filemeta/raw?path=${encodeURIComponent(data.path)}`;
      if (ext === "stl") {
        const geometry = await new LoaderMod.STLLoader().loadAsync(url);
        fitAndAdd(new THREE.Mesh(geometry, material));
      } else if (ext === "ply") {
        const geometry = await new LoaderMod.PLYLoader().loadAsync(url);
        geometry.computeVertexNormals();
        fitAndAdd(new THREE.Mesh(geometry, material));
      } else if (ext === "obj") {
        fitAndAdd(await new LoaderMod.OBJLoader().loadAsync(url));
      } else if (ext === "glb" || ext === "gltf") {
        const gltf = await new LoaderMod.GLTFLoader().loadAsync(url);
        fitAndAdd(gltf.scene);
      } else if (ext === "3mf") {
        fitAndAdd(await new LoaderMod.ThreeMFLoader().loadAsync(url));
      }
    } catch (err) {
      container.appendChild(el("div", {
        style: { position: "absolute", top: "8px", left: "8px", color: "#e88", background: "#1e1e1eee", padding: "4px 8px", borderRadius: "4px" },
      }, "Couldn't load model: " + err));
    }

    // Mutable holder so the animate() loop can keep updating .animId (the
    // most recently scheduled frame) on the same object _disposeModelViewer
    // reads from -- avoids the getter/plain-assignment trap of trying to
    // mix a computed property with a later direct write in strict mode.
    this._modelViewer = { renderer, scene, camera, controls, container, animId: null };
    const animate = () => {
      this._modelViewer.animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();
  }

  _enlargeModelViewer() {
    if (!this._modelViewer) return;
    if (this._overlay) this._closeOverlay();
    const mv = this._modelViewer;
    const overlay = el("div", {
      id: "filemeta-overlay",
      onclick: (e) => { if (e.target === overlay) this._closeOverlay(); },
    });
    const closeBtn = el("button", {
      id: "filemeta-overlay-close",
      class: "filemeta-btn",
      onclick: () => this._closeOverlay(),
    }, "✕ Close");

    this._overlayReturn = { parent: mv.container.parentNode, next: mv.container.nextSibling, el: mv.container, isModel: true };
    overlay.appendChild(mv.container);
    document.body.appendChild(overlay);
    document.body.appendChild(closeBtn);
    this._overlay = overlay;
    this._overlayCloseBtn = closeBtn;

    const newW = Math.round(window.innerWidth * 0.85);
    const newH = Math.round(window.innerHeight * 0.85);
    mv.container.style.width = newW + "px";
    mv.container.style.height = newH + "px";
    mv.renderer.setSize(newW, newH);
    mv.camera.aspect = newW / newH;
    mv.camera.updateProjectionMatrix();
  }

  _installErrorCatcher() {
    window.addEventListener("error", (e) => {
      this._toast("JS error: " + (e.message || e.error || e));
    });
    window.addEventListener("unhandledrejection", (e) => {
      this._toast("Promise rejection: " + (e.reason && e.reason.message ? e.reason.message : e.reason));
    });
  }

  _installCanvasDrop() {
    // Retry until the graph canvas element exists (extension setup() can
    // race the canvas being mounted).
    const tryInstall = () => {
      const canvasEl = app.canvas && app.canvas.canvas;
      if (!canvasEl) {
        setTimeout(tryInstall, 500);
        return;
      }

      canvasEl.addEventListener("dragover", (e) => {
        const types = (e.dataTransfer && e.dataTransfer.types) || [];
        if (Array.from(types).includes(DND_MIME) || Array.from(types).includes(DND_MIME_WORKFLOW)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      });

      canvasEl.addEventListener("drop", async (e) => {
        if (!e.dataTransfer) return;
        const workflowPath = e.dataTransfer.getData(DND_MIME_WORKFLOW);
        if (workflowPath) {
          e.preventDefault();
          e.stopPropagation();
          await this._handleWorkflowDrop(workflowPath);
          return;
        }
        const srcPath = e.dataTransfer.getData(DND_MIME);
        if (!srcPath) return; // not our drag, let ComfyUI's native handler deal with it
        e.preventDefault();
        e.stopPropagation();
        await this._handleNodeDrop(srcPath, e);
      });
    };
    tryInstall();
  }

  _findFileWidget(node, srcPath) {
    if (!node.widgets || !node.widgets.length) return null;
    const lowerExt = (srcPath.match(/\.[^.]+$/) || [""])[0].toLowerCase();
    const isImage = /\.(png|jpe?g|webp|bmp|gif)$/i.test(lowerExt);
    const isAudio = /\.(mp3|wav|flac|ogg)$/i.test(lowerExt);
    const nameHints = isImage ? ["image", "picture", "img"]
      : isAudio ? ["audio", "sound"]
      : ["video", "file", "filename"];

    const comboWidgets = node.widgets.filter((w) => {
      if (w.type !== "combo") return false;
      const values = (w.options && (w.options.values || w.options)) || [];
      const arr = Array.isArray(values) ? values : Object.values(values || {});
      return arr.length === 0 || arr.some((v) => typeof v === "string" && /\.[a-zA-Z0-9]{2,5}$/.test(v));
    });
    if (!comboWidgets.length) return null;

    const byName = comboWidgets.find((w) => nameHints.some((h) => (w.name || "").toLowerCase().includes(h)));
    return byName || comboWidgets[0];
  }

  async _handleNodeDrop(srcPath, event) {
    try {
      const canvasPos = app.canvas.convertEventToCanvasOffset
        ? app.canvas.convertEventToCanvasOffset(event)
        : [event.canvasX, event.canvasY];
      // A .json workflow always opens as a workflow, wherever it's dropped.
      if (/\.json$/i.test(srcPath)) {
        await this._handleWorkflowDrop(srcPath);
        return;
      }
      const node = app.graph.getNodeOnPos(canvasPos[0], canvasPos[1], app.canvas.visible_nodes || app.graph._nodes);
      if (!node) {
        // Dropped on empty canvas: import the file's embedded workflow instead
        // of complaining -- same as dragging the preview pane's file name.
        await this._handleWorkflowDrop(srcPath);
        return;
      }
      const widget = this._findFileWidget(node, srcPath);
      if (!widget) {
        this._toast(`No file-picker widget found on "${node.title || node.type}".`);
        return;
      }

      const resp = await fetch(`/filemeta/copy_to_input?path=${encodeURIComponent(srcPath)}`);
      const data = await resp.json();
      if (data.error) {
        this._toast("Copy failed: " + data.error);
        return;
      }

      const filename = data.filename;
      if (widget.options) {
        const values = widget.options.values;
        if (Array.isArray(values) && !values.includes(filename)) values.push(filename);
      }
      widget.value = filename;
      if (typeof widget.callback === "function") {
        widget.callback(filename, app.canvas, node);
      }
      node.setDirtyCanvas(true, true);
      this._toast(`Set "${widget.name}" on "${node.title || node.type}" → ${filename}` + (data.copied ? " (copied to input)" : ""));
    } catch (err) {
      this._toast("Drop failed: " + err);
    }
  }

  // "C:\\...\\user\\default\\workflows\\sub\\X.json" -> "workflows/sub/X.json", else null.
  _workflowRelFromPath(p) {
    const m = String(p).replace(/\//g, "\\").match(/\\user\\default\\(workflows\\.+\.json)$/i);
    return m ? m[1].replace(/\\/g, "/") : null;
  }

  async _handleWorkflowDrop(srcPath) {
    // A saved workflow from ComfyUI's own Workflows folder opens as the
    // original (its own tab, Ctrl+S saves back to it), not an imported copy.
    const rel = this._workflowRelFromPath(srcPath);
    if (rel) {
      await this._openOriginalWorkflow(rel);
      return;
    }
    try {
      const fileName = srcPath.split(/[\\/]/).pop();

      // Reuse the already-prefetched blob when it's for this same file;
      // otherwise fetch the raw bytes now.
      let blob = (this.currentFileBlob && this.currentFileBlobPath === srcPath) ? this.currentFileBlob : null;
      if (!blob) {
        const raw = await fetch(`/filemeta/raw?path=${encodeURIComponent(srcPath)}`);
        if (!raw.ok) {
          this._toast("Couldn't read file for import.");
          return;
        }
        blob = await raw.blob();
      }

      const file = new File([blob], fileName, { type: guessMime(fileName) });

      if (typeof app.handleFile === "function") {
        // This is ComfyUI's own real import entry point (same one a native
        // OS-level drag-and-drop onto the canvas uses) -- it already knows
        // how to import both a raw API-format prompt JSON and a PNG's
        // embedded workflow, so we hand it off rather than reimplementing
        // that logic ourselves.
        await app.handleFile(file);
        this._toast(`Imported ${fileName} into the graph.`);
        return;
      }

      // Fallback for older frontends without handleFile: only handles a
      // file that already carries a full UI-format workflow.
      const resp = await fetch(`/filemeta/preview?path=${encodeURIComponent(srcPath)}`);
      const data = await resp.json();
      const parsed = (data && data.metadata_parsed) || {};
      if (parsed.workflow && typeof parsed.workflow === "object") {
        await app.loadGraphData(parsed.workflow);
        this._toast(`Loaded workflow embedded in ${fileName}`);
      } else {
        this._toast("This ComfyUI version has no handleFile() import hook, and this file has no full UI workflow embedded.");
      }
    } catch (err) {
      this._toast("Workflow load failed: " + err);
    }
  }

  async _copy(text, label) {
    const ok = await copyText(text);
    this._toast(ok ? `Copied ${label}: ${text}` : `Couldn't copy ${label} (clipboard blocked).`);
  }

  async _reveal(path) {
    try {
      const resp = await fetch(`/filemeta/reveal?path=${encodeURIComponent(path)}`);
      const data = await resp.json();
      if (data.error) this._toast("Open folder failed: " + data.error);
    } catch (e) {
      this._toast("Open folder failed: " + e);
    }
  }

  _closeContextMenu() {
    if (this._ctxMenu) {
      this._ctxMenu.remove();
      this._ctxMenu = null;
    }
    if (this._ctxCleanup) {
      this._ctxCleanup();
      this._ctxCleanup = null;
    }
  }

  // items: [{label, onclick}] or the string "-" for a separator.
  _showContextMenu(event, items) {
    event.preventDefault();
    event.stopPropagation();
    this._closeContextMenu();

    const menu = el("div", { id: "filemeta-ctxmenu" });
    for (const it of items) {
      if (it === "-") {
        menu.appendChild(el("div", { class: "filemeta-ctx-sep" }));
        continue;
      }
      menu.appendChild(el("div", {
        class: "filemeta-ctx-item",
        onclick: (e) => {
          e.stopPropagation();
          this._closeContextMenu();
          it.onclick();
        },
      }, it.label));
    }
    document.body.appendChild(menu);

    // Keep the menu on-screen.
    const r = menu.getBoundingClientRect();
    const x = Math.min(event.clientX, window.innerWidth - r.width - 4);
    const y = Math.min(event.clientY, window.innerHeight - r.height - 4);
    menu.style.left = Math.max(0, x) + "px";
    menu.style.top = Math.max(0, y) + "px";
    this._ctxMenu = menu;

    const onAway = (e) => { if (!menu.contains(e.target)) this._closeContextMenu(); };
    const onKey = (e) => { if (e.key === "Escape") this._closeContextMenu(); };
    // Defer so the click/contextmenu that opened it doesn't instantly close it.
    setTimeout(() => {
      document.addEventListener("mousedown", onAway, true);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", () => this._closeContextMenu(), { once: true });
    }, 0);
    this._ctxCleanup = () => {
      document.removeEventListener("mousedown", onAway, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }

  _menuItemsFor(fullPath, isDir) {
    const { name, folder } = splitPath(fullPath);
    if (isDir) {
      return [
        { label: "📂 Open folder in Explorer", onclick: () => this._reveal(fullPath) },
        "-",
        { label: "📋 Copy folder path", onclick: () => this._copy(fullPath, "path") },
        { label: "📋 Copy folder name", onclick: () => this._copy(name, "name") },
      ];
    }
    const items = [
      { label: "📂 Open containing folder", onclick: () => this._reveal(fullPath) },
      "-",
      { label: "📋 Copy full path", onclick: () => this._copy(fullPath, "path") },
      { label: "📋 Copy filename", onclick: () => this._copy(name, "filename") },
      { label: "📋 Copy folder path", onclick: () => this._copy(folder, "folder path") },
    ];
    if (isComparable(fullPath)) {
      const short = (p) => {
        const n = splitPath(p).name;
        return n.length > 32 ? n.slice(0, 29) + "…" : n;
      };
      items.push("-");
      if (this.selectedFile && this.selectedFile !== fullPath && isComparable(this.selectedFile)) {
        items.push({
          label: `⚖ Compare with selected (${short(this.selectedFile)})`,
          onclick: () => openCompare(this.selectedFile, fullPath),
        });
      }
      if (this.compareA && this.compareA !== fullPath) {
        items.push({
          label: `⚖ Compare with marked A (${short(this.compareA)})`,
          onclick: () => openCompare(this.compareA, fullPath),
        });
      }
      items.push({
        label: "⚖ Mark as compare A",
        onclick: () => {
          this.compareA = fullPath;
          this._toast(`Marked as compare A: ${name} — right-click another image/video to compare against it.`);
        },
      });
    }
    return items;
  }

  // Ctrl+click handler: compare the selected file (A) against this one (B).
  // Returns true if it handled the click.
  _ctrlCompare(fullPath) {
    if (!isComparable(fullPath)) return false;
    if (!this.selectedFile || !isComparable(this.selectedFile)) {
      this._toast("Select an image or video first, then Ctrl+click a second one to compare.");
      return false;
    }
    if (this.selectedFile === fullPath) return true;
    openCompare(this.selectedFile, fullPath);
    return true;
  }

  _toast(msg) {
    const t = el("div", {
      style: {
        position: "fixed", bottom: "16px", left: "50%", transform: "translateX(-50%)",
        background: "#222", color: "#ddd", border: "1px solid #555", borderRadius: "6px",
        padding: "8px 14px", zIndex: 10000, fontFamily: "sans-serif", fontSize: "12px",
        boxShadow: "0 2px 8px rgba(0,0,0,0.4)",
      },
    }, msg);
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 3500);
  }

  _injectStyle() {
    const s = document.createElement("style");
    s.textContent = STYLE;
    document.head.appendChild(s);
  }

  _buildDom() {
    this.toggleBtn = el("button", { id: "filemeta-toggle-btn", onclick: () => this.toggle() }, "📁 File Meta");
    document.body.appendChild(this.toggleBtn);

    this.pathInput = el("input", {
      id: "filemeta-path",
      value: this.currentPath,
      onkeydown: (e) => { if (e.key === "Enter") this._loadDir(this.pathInput.value); },
    });

    this.header = el("div", { id: "filemeta-header" },
      el("button", { class: "filemeta-btn", onclick: () => this._goUp() }, "↑ Up"),
      this.pathInput,
      el("button", { class: "filemeta-btn", onclick: () => this._loadDir(this.currentPath) }, "↻"),
      el("button", {
        class: "filemeta-btn",
        title: "Open the current folder in Explorer",
        onclick: () => { if (this.currentPath) this._reveal(this.currentPath); },
      }, "📂"),
      el("button", {
        class: "filemeta-btn",
        title: "Copy the current folder path",
        onclick: () => { if (this.currentPath) this._copy(this.currentPath, "path"); },
      }, "📋"),
      el("button", { class: "filemeta-btn", onclick: () => this.toggle() }, "✕"),
    );

    this.sortBar = el("div", { id: "filemeta-sortbar" });
    this._buildSortBar();

    this.listEl = el("div", { id: "filemeta-list" });
    const savedWidth = parseInt(localStorage.getItem(STORAGE_KEY_WIDTH), 10);
    const initialListWidth = savedWidth && savedWidth > 100 ? savedWidth : 260;
    this.listPane = el("div", {
      id: "filemeta-listpane",
      style: { width: initialListWidth + "px" },
    }, this.sortBar, this.listEl);
    this.resizeHandle = el("div", { id: "filemeta-resize-handle", title: "Drag to resize" }, "⋮");
    this._installResizeHandle();
    this.previewEl = el("div", {
      id: "filemeta-preview",
      style: { width: this.previewWidth + "px" },
    }, "Select a file on the left.");

    // Handle sits on the panel's own left edge -- that's the only edge that
    // actually moves when resizing (list pane grows, preview pane is fixed),
    // so that's where a resize grip belongs, not between the two panes.
    this.body = el("div", { id: "filemeta-body" }, this.resizeHandle, this.listPane, this.previewEl);
    this.panel = el("div", {
      id: "filemeta-panel",
      style: { width: this._panelWidthFor(initialListWidth) + "px" },
    }, this.header, this.body);
    document.body.appendChild(this.panel);
  }

  // Panel is right-anchored (right: 0), so growing its width extends it
  // further to the left -- the list pane grows, the preview pane stays put.
  _panelWidthFor(listWidth) {
    return listWidth + this.HANDLE_WIDTH + this.previewWidth;
  }

  _maxListWidth() {
    // Leave a small margin so the panel never quite touches the left edge.
    return Math.max(140, window.innerWidth - this.previewWidth - this.HANDLE_WIDTH - 40);
  }

  _buildSortBar() {
    const cols = [
      { key: "name", label: "Name" },
      { key: "type", label: "Type" },
      { key: "size", label: "Size" },
      { key: "mtime", label: "Date" },
    ];
    this.sortBar.innerHTML = "";
    for (const col of cols) {
      const active = this.sortKey === col.key;
      const arrow = active ? (this.sortDir === "asc" ? " ▲" : " ▼") : "";
      const btn = el("div", {
        class: "filemeta-sortcol" + (active ? " active" : ""),
        onclick: () => {
          if (this.sortKey === col.key) {
            this.sortDir = this.sortDir === "asc" ? "desc" : "asc";
          } else {
            this.sortKey = col.key;
            this.sortDir = "asc";
          }
          this._buildSortBar();
          this._renderList();
        },
      }, col.label + arrow);
      this.sortBar.appendChild(btn);
    }
  }

  toggle() {
    this.panel.classList.toggle("open");
  }

  _installResizeHandle() {
    let startX = 0;
    let startWidth = 0;
    const onMouseMove = (e) => {
      // Handle is on the left edge now: dragging left (negative delta) grows
      // the list pane, dragging right shrinks it -- inverse of a handle that
      // sits to the pane's right.
      const newWidth = Math.min(Math.max(startWidth - (e.clientX - startX), 140), this._maxListWidth());
      this.listPane.style.width = newWidth + "px";
      // Growing the list pane grows the panel itself (right-anchored, so it
      // extends further left) -- the preview pane's own width never changes.
      this.panel.style.width = this._panelWidthFor(newWidth) + "px";
    };
    const onMouseUp = () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.userSelect = "";
      localStorage.setItem(STORAGE_KEY_WIDTH, String(this.listPane.getBoundingClientRect().width));
    };
    this.resizeHandle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      startX = e.clientX;
      startWidth = this.listPane.getBoundingClientRect().width;
      document.body.style.userSelect = "none";
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    });
  }

  _goUp() {
    // parent is fetched from the last /list response; stored on this.parentPath
    this._loadDir(this.parentPath || "");
  }

  async _loadDir(path) {
    try {
      const resp = await fetch(`/filemeta/list?path=${encodeURIComponent(path || "")}`);
      const data = await resp.json();
      if (data.error) {
        this.listEl.innerHTML = "";
        this.listEl.appendChild(el("div", { style: { padding: "8px", color: "#e88" } }, data.error));
        return;
      }
      this.currentPath = data.path || "";
      this.parentPath = data.parent || "";
      this.pathInput.value = this.currentPath;
      localStorage.setItem(STORAGE_KEY, this.currentPath);
      this.currentEntries = data.entries || [];
      this.currentIsRoot = !!data.is_root;
      this._renderList();
    } catch (e) {
      this.listEl.innerHTML = "";
      this.listEl.appendChild(el("div", { style: { padding: "8px", color: "#e88" } }, String(e)));
    }
  }

  _extOf(entry) {
    if (entry.is_dir) return "";
    const m = entry.name.match(/\.[^.]+$/);
    return m ? m[0].slice(1).toLowerCase() : "";
  }

  _renderList() {
    const dir = this.sortDir === "asc" ? 1 : -1;
    const key = this.sortKey;
    const extOf = (entry) => this._extOf(entry);
    const sorted = [...this.currentEntries].sort((a, b) => {
      // Directories always sort before files, regardless of chosen column.
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      let av, bv;
      if (key === "type") {
        av = extOf(a);
        bv = extOf(b);
      } else if (key === "name") {
        av = (a.name || "").toLowerCase();
        bv = (b.name || "").toLowerCase();
      } else {
        av = a[key];
        bv = b[key];
        av = av == null ? -1 : av;
        bv = bv == null ? -1 : bv;
      }
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      // Tie-break by name so same-type/same-date groups stay stable and readable.
      const an = (a.name || "").toLowerCase();
      const bn = (b.name || "").toLowerCase();
      if (an < bn) return -1;
      if (an > bn) return 1;
      return 0;
    });

    this.listEl.innerHTML = "";
    for (const entry of sorted) {
      const full = entry.is_dir
        ? (this.currentIsRoot ? entry.name : this.currentPath.replace(/[\\/]+$/, "") + "\\" + entry.name)
        : this.currentPath.replace(/[\\/]+$/, "") + "\\" + entry.name;

      const isDraggable = !entry.is_dir && ROW_DRAG_EXTS.test(entry.name);

      const typeLabel = entry.is_dir ? "Folder" : (this._extOf(entry) || "").toUpperCase();

      const row = el("div", {
        class: "filemeta-row",
        draggable: isDraggable ? "true" : "false",
        // Explorer-style: single click selects (files also load the preview);
        // folders open only on double click.
        // Ctrl+click a second image/video: open the compare view against the
        // currently selected file (works across folders -- the selection
        // stays put while you navigate).
        onclick: (e) => {
          if (e.ctrlKey && !entry.is_dir && this._ctrlCompare(full)) return;
          if (entry.is_dir) {
            this._highlightRow(row);
          } else {
            this._selectFile(full, row);
          }
        },
        ondblclick: () => {
          if (entry.is_dir) this._loadDir(full);
          else if (/\.(png|jpe?g|webp|bmp|gif)$/i.test(entry.name)) this._viewImage(full);
        },
        ondragstart: isDraggable ? (e) => {
          e.dataTransfer.setData(DND_MIME, full);
          e.dataTransfer.setData("text/plain", full);
          e.dataTransfer.effectAllowed = "copy";
        } : null,
        oncontextmenu: (e) => this._showContextMenu(e, this._menuItemsFor(full, entry.is_dir)),
      },
        el("span", { class: "fm-cell", title: entry.name },
          (entry.is_dir ? "📁 " : (isDraggable ? "⌖ " : "📄 ")) + entry.name),
        el("span", { class: "fm-cell fm-type" }, typeLabel),
        el("span", { class: "fm-cell fm-size" }, entry.is_dir ? "" : fmtBytes(entry.size)),
        el("span", { class: "fm-cell fm-date" }, fmtDate(entry.mtime)),
      );
      this.listEl.appendChild(row);
    }
  }

  _highlightRow(rowEl) {
    for (const r of this.listEl.querySelectorAll(".filemeta-row.selected")) r.classList.remove("selected");
    if (rowEl) rowEl.classList.add("selected");
  }

  async _selectFile(fullPath, rowEl) {
    // Selecting a different file replaces previewEl's contents -- if an
    // enlarged video is still parked in the overlay, close it first so it
    // doesn't get orphaned (playing, but no longer reachable from the panel).
    if (this._overlay) this._closeOverlay();
    // Release the previous WebGL context too -- browsers cap how many can
    // be live at once, so leaving stale ones around breaks the viewer after
    // enough file switches.
    this._disposeModelViewer();

    for (const r of this.listEl.querySelectorAll(".filemeta-row.selected")) r.classList.remove("selected");
    if (rowEl) rowEl.classList.add("selected");
    this.selectedFile = fullPath;

    // Prefetch the raw bytes in the background so a drag of this file's name
    // can carry a real File object (mirrors an OS-level file drag, which
    // ComfyUI's own canvas drop handler already knows how to import).
    this.currentFileBlob = null;
    this.currentFileBlobPath = null;
    fetch(`/filemeta/raw?path=${encodeURIComponent(fullPath)}`)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (blob) {
          this.currentFileBlob = blob;
          this.currentFileBlobPath = fullPath;
        }
      })
      .catch(() => {});

    this.previewEl.innerHTML = "Loading...";
    try {
      const resp = await fetch(`/filemeta/preview?path=${encodeURIComponent(fullPath)}`);
      const data = await resp.json();
      this._renderPreview(data);
    } catch (e) {
      this.previewEl.innerHTML = "";
      this.previewEl.appendChild(el("div", { style: { color: "#e88" } }, String(e)));
    }
  }

  _renderPreview(data) {
    this.previewEl.innerHTML = "";
    if (data.error) {
      this.previewEl.appendChild(el("div", { style: { color: "#e88" } }, data.error));
      return;
    }

    const sep = data.path.lastIndexOf("\\") >= 0 ? data.path.lastIndexOf("\\") : data.path.lastIndexOf("/");
    const fileName = sep >= 0 ? data.path.slice(sep + 1) : data.path;
    const folderPath = sep >= 0 ? data.path.slice(0, sep + 1) : "";

    const nameIsDraggable = ROW_DRAG_EXTS.test(fileName);
    const header = el("div", { style: { marginBottom: "10px" } },
      el("div", {
        class: "filemeta-preview-name",
        title: "Click: jump the file list back to this file" + (nameIsDraggable ? "  ·  Drag onto the canvas to import" : ""),
        // Jumps the list to this file's folder and highlights it (handy after
        // "Show in list" took you to its source workflow).
        onclick: () => this._showInList(data.path),
        draggable: nameIsDraggable ? "true" : "false",
        style: {
          color: "#ddd", fontWeight: "bold", fontSize: "13px", wordBreak: "break-all",
          borderBottom: "1px solid #444", paddingBottom: "4px", marginBottom: "6px",
          cursor: "pointer",
        },
        ondragstart: nameIsDraggable ? (e) => {
          e.dataTransfer.setData(DND_MIME_WORKFLOW, data.path);
          e.dataTransfer.setData("text/plain", data.path);
          e.dataTransfer.effectAllowed = "copy";
        } : null,
      }, fileName),
      el("div", { style: { color: "#fff" } }, fmtBytes(data.size)),
      el("div", { style: { color: "#fff" } }, fmtDate(data.mtime)),
      el("div", { style: { color: "#fff", wordBreak: "break-all", marginTop: "4px" } }, folderPath),
      el("div", { class: "filemeta-pathbtns" },
        el("button", {
          class: "filemeta-btn",
          title: "Open the containing folder in Explorer with this file selected",
          onclick: () => this._reveal(data.path),
        }, "📂 Open folder"),
        el("button", {
          class: "filemeta-btn",
          onclick: () => this._copy(data.path, "path"),
        }, "📋 Copy path"),
        el("button", {
          class: "filemeta-btn",
          onclick: () => this._copy(fileName, "filename"),
        }, "📋 Copy filename"),
      ),
    );
    this.previewEl.appendChild(header);

    if (data.type === "image" || data.type === "video") {
      this.previewEl.appendChild(this._renderSourceWorkflow(data));
    }

    if (data.type === "image" || data.type === "video" || data.type === "audio") {
      if (data.type === "image" && data.data_url) {
        this.previewEl.appendChild(el("img", { class: "filemeta-preview-img", src: data.data_url }));
      } else if (data.type === "video") {
        const videoSrc = `/filemeta/raw?path=${encodeURIComponent(data.path)}`;
        const video = el("video", {
          class: "filemeta-preview-media",
          src: videoSrc,
          controls: "true",
          loop: "true",
          preload: "metadata",
        });
        if (data.data_url) video.setAttribute("poster", data.data_url);
        this.previewEl.appendChild(video);
        const mediaBtns = el("div", { style: { display: "flex", gap: "6px", margin: "6px 0" } });
        mediaBtns.appendChild(el("button", {
          class: "filemeta-btn filemeta-enlarge-btn",
          onclick: () => this._enlargeMedia(video),
        }, "⛶ Enlarge"));
        mediaBtns.appendChild(this._buildLoopToggle(video));
        this.previewEl.appendChild(mediaBtns);
      } else if (data.type === "audio") {
        const audioSrc = `/filemeta/raw?path=${encodeURIComponent(data.path)}`;
        const audio = el("audio", {
          class: "filemeta-preview-media",
          src: audioSrc,
          controls: "true",
          loop: "true",
          preload: "metadata",
        });
        this.previewEl.appendChild(audio);
        this.previewEl.appendChild(el("div", { style: { margin: "6px 0" } }, this._buildLoopToggle(audio)));
      }
      if (data.width) {
        this.previewEl.appendChild(el("div", { style: { color: "#888", margin: "4px 0" } }, `${data.width} x ${data.height}`));
      }
      if (data.format && data.format.duration) {
        this.previewEl.appendChild(el("div", { style: { color: "#888", margin: "4px 0" } }, `Duration: ${parseFloat(data.format.duration).toFixed(2)}s`));
      }

      const hasMeta = data.metadata_parsed && (data.metadata_parsed.prompt || data.metadata_parsed.workflow);
      if (!hasMeta) {
        this.previewEl.appendChild(el("div", { style: { color: "#996", marginTop: "8px" } },
          "No embedded ComfyUI workflow/prompt metadata found in this file."));
        return;
      }
      this._renderTabs(data.summary, data.metadata_parsed.prompt || data.metadata_parsed.workflow);
      return;
    }

    if (data.type === "model") {
      const container = el("div", { class: "filemeta-model-viewer" }, "Loading 3D viewer…");
      this.previewEl.appendChild(container);
      const mediaBtns = el("div", { style: { display: "flex", gap: "6px", margin: "6px 0" } });
      mediaBtns.appendChild(el("button", {
        class: "filemeta-btn filemeta-enlarge-btn",
        onclick: () => this._enlargeModelViewer(),
      }, "⛶ Enlarge"));
      this.previewEl.appendChild(mediaBtns);
      this.previewEl.appendChild(el("div", { style: { color: "#666", fontSize: "10px" } },
        "Drag to orbit, scroll to zoom. Textures/materials referenced by a separate file (e.g. an OBJ's .mtl) won't load — only this one file is fetched."));
      this._renderModelPreview(container, data);
      return;
    }

    if (data.type === "json") {
      let parsed = null;
      try { parsed = JSON.parse(data.raw); } catch (e) { /* ignore */ }
      if (data.summary) {
        this._renderTabs(data.summary, parsed);
      } else {
        this.previewEl.appendChild(el("div", { class: "filemeta-pre" }, data.raw));
      }
      return;
    }

    this.previewEl.appendChild(el("div", { style: { color: "#888" } }, "No preview available for this file type."));
  }

  // "Source workflow" block for a render: which saved workflow file made it,
  // with buttons to open that ORIGINAL (not the embedded copy) as its own tab.
  _renderSourceWorkflow(data) {
    const sw = data.source_workflow;
    const box = el("div", { class: "filemeta-srcwf" });
    box.appendChild(el("div", { class: "filemeta-section-title", style: { marginTop: "0" } }, "Source workflow"));

    if (!sw || !sw.matches || !sw.matches.length) {
      const msg = !sw
        ? "Not recorded. This render predates source tracking, and it has no workflow ID to match."
        : "No saved workflow in your Workflows folder has this render's workflow ID (renamed, deleted, or never saved).";
      box.appendChild(el("div", { style: { color: "#996" } }, msg));
      return box;
    }

    if (!sw.stamped) {
      box.appendChild(el("div", { class: "filemeta-srcwf-note" },
        sw.matches.length > 1
          ? `Older render: matched by workflow ID. ${sw.matches.length} saved files share that ID (Save As copies), best match first.`
          : "Older render: matched by workflow ID."));
    }
    if (sw.rendered_with_unsaved_changes) {
      box.appendChild(el("div", { class: "filemeta-srcwf-warn" },
        "⚠ Rendered with unsaved changes. The saved file may not match what made this render."));
    }

    for (const m of sw.matches) {
      const name = m.rel.replace(/^workflows\//, "");
      const notes = [];
      if (m.score != null) notes.push(m.score >= 0.999 ? "exact match" : `${Math.round(m.score * 100)}% match`);
      if (!m.exists) notes.push("file not found (renamed or deleted?)");
      if (m.edited_since_render) notes.push("edited since this render");
      if (m.mtime) notes.push("saved " + fmtDate(m.mtime));

      const openBtn = el("button", {
        class: "filemeta-btn",
        title: "Open the saved workflow file itself as a tab, so Ctrl+S saves back to it",
        onclick: () => this._openOriginalWorkflow(m.rel),
      }, "↗ Open original");
      if (!m.exists) openBtn.disabled = true;

      box.appendChild(el("div", { class: "filemeta-srcwf-row" },
        el("div", { class: "filemeta-srcwf-name", title: m.path }, name),
        notes.length ? el("div", { class: "filemeta-srcwf-note" }, notes.join(" · ")) : null,
        el("div", { class: "filemeta-pathbtns" },
          openBtn,
          el("button", { class: "filemeta-btn", onclick: () => this._showInList(m.path) }, "📁 Show in list"),
          el("button", { class: "filemeta-btn", onclick: () => this._copy(m.path, "path") }, "📋 Copy path"),
        ),
      ));
    }
    return box;
  }

  // Open a saved workflow (path relative to the user dir, e.g.
  // "workflows/My Flow.json") as the real persisted workflow -- same thing the
  // Workflows sidebar does -- rather than importing a copy of it.
  async _openOriginalWorkflow(rel) {
    const name = rel.replace(/^workflows\//, "");
    try {
      const store = app.extensionManager && app.extensionManager.workflow;
      if (!store || typeof store.getWorkflowByPath !== "function") {
        this._toast("This ComfyUI version doesn't expose its workflow list. Open it from the Workflows sidebar instead.");
        return;
      }
      let wf = store.getWorkflowByPath(rel);
      if (!wf && typeof store.syncWorkflows === "function") {
        await store.syncWorkflows();
        wf = store.getWorkflowByPath(rel);
      }
      if (!wf) {
        this._toast(`Couldn't find "${name}" in the Workflows library.`);
        return;
      }
      if (typeof store.isActive === "function" && store.isActive(wf)) {
        this._toast(`"${name}" is already the open tab.`);
        return;
      }
      if (!wf.isLoaded) await wf.load();
      const state = JSON.parse(JSON.stringify(wf.activeState));
      await app.loadGraphData(state, true, true, wf);
      this._toast(`Opened original: ${name}`);
    } catch (e) {
      this._toast("Open original failed: " + (e && e.message ? e.message : e));
    }
  }

  // Jump the file list to a file's folder and highlight it (without
  // replacing the current preview).
  async _showInList(fullPath) {
    const { name, folder } = splitPath(fullPath);
    await this._loadDir(folder);
    for (const row of this.listEl.querySelectorAll(".filemeta-row")) {
      const cell = row.querySelector(".fm-cell");
      if (cell && cell.title === name) {
        this._highlightRow(row);
        row.scrollIntoView({ block: "center" });
        break;
      }
    }
  }

  _renderTabs(summary, rawObj) {
    const tabs = el("div", { class: "filemeta-tabs" });
    const summaryTab = el("div", { class: "filemeta-tab active" }, "Summary");
    const rawTab = el("div", { class: "filemeta-tab" }, "Raw JSON");
    tabs.appendChild(summaryTab);
    tabs.appendChild(rawTab);

    const summaryContent = el("div", { class: "filemeta-tab-content active" });
    const rawContent = el("div", { class: "filemeta-tab-content" });

    if (summary) {
      summaryContent.appendChild(el("div", { class: "filemeta-section-title" }, `Nodes (${summary.node_count})`));
      for (const n of summary.nodes) {
        summaryContent.appendChild(el("div", { class: "filemeta-node-row" },
          `#${n.id}  ${n.class_type}` + (n.title ? `  — "${n.title}"` : "")));
      }

      if (summary.prompts && summary.prompts.length) {
        summaryContent.appendChild(el("div", { class: "filemeta-section-title" }, "Prompt text"));
        for (const p of summary.prompts) {
          summaryContent.appendChild(el("div", { class: "filemeta-prompt-block" },
            el("div", { style: { color: "#8ac", marginBottom: "4px" } }, `Node #${p.node} — ${p.field}`),
            el("div", { class: "filemeta-pre", style: { maxHeight: "none" } }, p.text)));
        }
      }

      if (summary.referenced_files && summary.referenced_files.length) {
        summaryContent.appendChild(el("div", { class: "filemeta-section-title" }, "Referenced images/audio/video"));
        summaryContent.appendChild(el("div", { class: "filemeta-pre" }, summary.referenced_files.join("\n")));
      }

      if (summary.referenced_models && summary.referenced_models.length) {
        summaryContent.appendChild(el("div", { class: "filemeta-section-title" }, "Referenced models"));
        summaryContent.appendChild(el("div", { class: "filemeta-pre" }, summary.referenced_models.join("\n")));
      }
    } else {
      summaryContent.appendChild(el("div", { style: { color: "#996" } }, "Could not build a summary (not a node-graph JSON)."));
    }

    rawContent.appendChild(el("div", { class: "filemeta-pre" }, JSON.stringify(rawObj, null, 2)));

    summaryTab.onclick = () => {
      summaryTab.classList.add("active"); rawTab.classList.remove("active");
      summaryContent.classList.add("active"); rawContent.classList.remove("active");
    };
    rawTab.onclick = () => {
      rawTab.classList.add("active"); summaryTab.classList.remove("active");
      rawContent.classList.add("active"); summaryContent.classList.remove("active");
    };

    this.previewEl.appendChild(tabs);
    this.previewEl.appendChild(summaryContent);
    this.previewEl.appendChild(rawContent);
  }
}

// Stamp every queued run with the saved workflow file it came from, so each
// render's embedded workflow carries extra.filemeta_source = { path, modified }.
// Works on a shallow copy of the prompt's workflow object, so the live graph
// is never touched (no dirty flag, nothing written into the saved file).
// Unsaved/temporary workflows (e.g. one dragged in from a render) aren't stamped.
function installSourceStamp() {
  if (app.__filemetaSourceStamp) return;
  app.__filemetaSourceStamp = true;
  const orig = app.graphToPrompt;
  if (typeof orig !== "function") return;
  app.graphToPrompt = async function (...args) {
    const p = await orig.apply(this, args);
    try {
      const wf = app.extensionManager && app.extensionManager.workflow && app.extensionManager.workflow.activeWorkflow;
      if (p && p.workflow && wf && wf.path && !wf.isTemporary) {
        p.workflow = {
          ...p.workflow,
          extra: { ...(p.workflow.extra || {}), filemeta_source: { path: wf.path, modified: !!wf.isModified } },
        };
      }
    } catch (e) { /* never block a queue over this */ }
    return p;
  };
}

app.registerExtension({
  name: "visioneering.filemeta.browser",
  async setup() {
    installSourceStamp();
    new FileMetaBrowser();
  },
});
