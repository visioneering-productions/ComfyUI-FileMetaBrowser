# ComfyUI-FileMetaBrowser

**Work on your original workflows, not copies.**

A file browser and metadata preview panel that lives inside ComfyUI. Browse any folder on your machine, see what's inside your renders, workflows and models, and jump from a render straight back to the **saved workflow file that made it**, opened as the real file so Ctrl+S saves back to it.

It's built for people who iterate heavily: lots of renders, lots of "v2 / v3 / v3.1" workflow saves, and too much time spent hunting through folders.

<!-- Screenshots: add images to docs/ and uncomment
![File browser and preview](docs/browser.png)
![Source workflow box](docs/source-workflow.png)
![Compare view](docs/compare.png)
-->

---

## Features

### Browse and preview
- Explorer-style browser for **any drive or folder**, not just ComfyUI's input/output. Single click selects and previews; double-click opens a folder.
- Preview pane with formatted metadata for:
  - **Workflows (.json)**, both UI and API format: node list and a summary.
  - **Images (PNG/JPG/WebP)** with embedded ComfyUI workflow and prompt.
  - **Video (MP4/MOV/WebM…)** with embedded metadata. Plays in the pane, loops by default, and can be popped out larger.
  - **Audio**, which plays in the pane.
  - **3D models (STL, OBJ, GLB/GLTF, PLY, 3MF)** in an interactive viewer.
- Double-click an image for a full-size view with wheel zoom and drag pan.
- Open the containing folder in Explorer, copy the full path, filename or folder path, and a right-click menu on every row.

### Source workflow: back to the original
For any image or video, a **Source workflow** box shows which saved workflow produced it:
- **↗ Open original** opens the saved workflow file itself as its own tab, the same way the Workflows sidebar does. You're editing the original, not an "Unsaved Workflow" copy.
- **📁 Show in list** jumps the browser to that workflow; click the render's name at the top of the preview to jump back.
- Warnings when they matter: **"edited since this render"**, and **"rendered with unsaved changes"** (you queued before saving, so the saved file may not match).

How it knows:
- **New renders:** every run you queue is stamped with the path of the saved workflow it came from (`extra.filemeta_source` in the embedded metadata). Your live graph and your saved files are never modified. Runs from unsaved/temporary tabs aren't stamped, since there's no original to point to.
- **Older renders:** matched by the workflow's internal ID against your saved workflows. Save As copies can share an ID, so candidates are ranked by how closely their nodes and settings match the render, with an **exact match** label when identical.

### Compare view
Compare two images, two videos, or one of each, without adding a node or running anything:
- Select a file, then **Ctrl+click** a second one, or right-click → **Compare with selected** / **Mark as compare A** → **Compare with marked A**. This works across folders.
- Side by side or **swipe**, with linked zoom and pan, a pixelated toggle for judging upscales, and brightness/contrast/saturation sliders per side.
- Videos play, pause, scrub and **frame-step together** (`,` and `.`), with a frame counter and audio from A or B.
- Keys: `S` toggles mode, `0` fits, `Space` plays, `Esc` closes.

### Drag and drop
- Drag an image, video or audio file from the list **onto a node**: it's copied into ComfyUI's `input` folder (renamed on collision) and set in that node's file picker.
- Drag a render **onto empty canvas** to import its embedded workflow.
- Drag a **.json** onto the canvas to open it. Workflows from your Workflows folder open as the original file.

---

## Install

**ComfyUI-Manager:** search for `FileMetaBrowser` and install. *(once published)*

**Manual:**
```
cd ComfyUI/custom_nodes
git clone https://github.com/visioneering-productions/ComfyUI-FileMetaBrowser
```
Restart ComfyUI, refresh the browser, and click **📁 File Meta**.

No Python packages beyond what ComfyUI already has. `ffprobe` on your PATH is used for video metadata if available.

---

## Security and network use

This extension can read files anywhere on the disk, so **by default it only works for the computer ComfyUI runs on**:

- Requests from the local machine get full access.
- Requests from other devices, and anything arriving through a reverse proxy or tunnel, are **refused**.
- Requests triggered by other websites in your browser (cross-site) are always refused.
- "Open folder" only ever works locally.

If you run ComfyUI with `--listen` and want to use the browser from another device, create `filemeta_config.json` in the extension folder:

```json
{
  "allow_remote": true,
  "remote_roots": [
    "D:/ComfyUI/output",
    "D:/ComfyUI/input"
  ]
}
```

Network clients can then only see the folders in `remote_roots`. Leave `remote_roots` out to default to ComfyUI's input, output, temp and saved-workflows folders. Only enable this on a network you trust: anyone who can reach your ComfyUI page can read those folders. A copy of this example ships as `filemeta_config.example.json`.

---

## Notes and limits

- **3D viewer** loads three.js from esm.sh the first time it's used, so it needs an internet connection.
- **Video playback** depends on the browser's codecs: H.264 MP4 and WebM are fine; ProRes or some HEVC files won't play (metadata still shows).
- **Open original** and the source stamp use ComfyUI frontend internals that can change between versions. If they stop working, they fail with a message instead of breaking anything, and you can still open the workflow from the Workflows sidebar. Tested on frontend 1.57.
- Browser frame-stepping is close but not always exactly frame-accurate, depending on how a video was encoded.

---

## License

MIT. See [LICENSE](LICENSE).

Made by [Visioneering Productions](https://visioneeringproductions.com). Maintained as time allows; bug reports welcome.
