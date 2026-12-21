"""
ComfyUI-FileMetaBrowser

A small ComfyUI extension: a floating file browser + preview panel that lives
inside the ComfyUI web UI. Select a .json workflow, a PNG/JPG, or an MP4/MOV
and see its contents / embedded ComfyUI metadata (workflow + prompt tags)
formatted in a preview pane.

This node package adds no graph nodes -- it only registers a few backend
HTTP routes (used by its JS panel) and a JS file (auto-loaded by ComfyUI
via WEB_DIRECTORY).
"""

import os
import json
import base64
import subprocess
import string
import sys
import shutil
import functools

from aiohttp import web
from server import PromptServer

try:
    import folder_paths
except Exception:
    folder_paths = None

WEB_DIRECTORY = "./js"
NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

routes = PromptServer.instance.routes

IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
VIDEO_EXTS = (".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi")
AUDIO_EXTS = (".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac")
MODEL_FILE_EXTS = (".stl", ".obj", ".glb", ".gltf", ".ply", ".3mf")
MODEL_EXTS = (".safetensors", ".gguf", ".ckpt", ".pt", ".pth", ".bin")


def _json_safe(obj):
    """Recursively replace NaN/Infinity/-Infinity floats with None.

    Python's json.loads() happily accepts bare NaN/Infinity tokens (a
    non-standard extension), so a workflow/prompt blob embedded in a
    rendered file that picked up a NaN value somewhere (e.g. a sampler
    widget) parses fine server-side. But web.json_response() re-serializes
    with json.dumps(allow_nan=True) by default, which writes those same
    bare NaN/Infinity tokens back out -- and that's NOT valid JSON, so the
    browser's strict JSON.parse() chokes with "Unexpected token 'N' ...
    is not valid JSON". Scrubbing to None (-> JSON null) before the
    response goes out keeps the preview panel working instead of erroring.
    """
    if isinstance(obj, float):
        if obj != obj or obj in (float("inf"), float("-inf")):  # obj != obj catches NaN
            return None
        return obj
    if isinstance(obj, dict):
        return {k: _json_safe(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_json_safe(v) for v in obj]
    return obj


# ---------------------------------------------------------------------------
# Access control
#
# The browser can read any file on any drive, so by default it only answers
# requests from the machine ComfyUI runs on. People who run ComfyUI with
# --listen (other devices on the LAN, tunnels, cloud boxes) would otherwise
# expose their whole disk to anyone who can reach the page.
#
#   * Local requests (loopback, no proxy headers): full access, as before.
#   * Network requests: refused unless filemeta_config.json next to this file
#     says {"allow_remote": true}; then they are limited to "remote_roots"
#     (default: ComfyUI's input, output, temp and saved-workflows folders).
#   * Cross-site requests (another website poking at ComfyUI through your
#     browser) are always refused.
# ---------------------------------------------------------------------------
CONFIG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "filemeta_config.json")
_LOOPBACK = ("127.0.0.1", "::1", "localhost")
# A reverse proxy or tunnel on the same machine makes every visitor look like
# 127.0.0.1; these headers give that away, so treat such requests as remote.
_PROXY_HEADERS = ("X-Forwarded-For", "Forwarded", "X-Real-IP", "CF-Connecting-IP", "X-Forwarded-Host")


def _is_local(request):
    remote = request.remote or ""
    if not (remote in _LOOPBACK or remote.startswith("127.") or remote.startswith("::ffff:127.")):
        return False
    return not any(h in request.headers for h in _PROXY_HEADERS)


def _load_config():
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            cfg = json.load(f)
        return cfg if isinstance(cfg, dict) else {}
    except Exception:
        return {}


def _default_remote_roots():
    roots = []
    if folder_paths is not None:
        for getter in ("get_input_directory", "get_output_directory", "get_temp_directory"):
            try:
                roots.append(getattr(folder_paths, getter)())
            except Exception:
                pass
    roots.append(_workflows_dir())
    return roots


def _remote_roots(cfg):
    roots = cfg.get("remote_roots")
    if not isinstance(roots, list) or not roots:
        roots = _default_remote_roots()
    out = []
    for r in roots:
        if isinstance(r, str) and os.path.isdir(r):
            rp = os.path.realpath(r)
            if rp not in out:
                out.append(rp)
    return out


def _within(path, roots):
    rp = os.path.normcase(os.path.realpath(path))
    for r in roots:
        nr = os.path.normcase(r)
        try:
            if os.path.commonpath([rp, nr]) == nr:
                return True
        except ValueError:  # different drives on Windows
            continue
    return False


def _guarded(handler):
    """Wrap a /filemeta route with the access rules above. Sets
    request["filemeta_roots"]: None for local (unrestricted), else the list of
    folders a network client may use."""
    @functools.wraps(handler)
    async def wrapper(request):
        if request.headers.get("Sec-Fetch-Site", "") == "cross-site":
            return web.json_response({"error": "Cross-site requests are not allowed."}, status=403)
        if _is_local(request):
            request["filemeta_roots"] = None
            return await handler(request)
        cfg = _load_config()
        if not cfg.get("allow_remote"):
            return web.json_response({
                "error": "FileMetaBrowser only serves the computer ComfyUI runs on. "
                         "To use it from other devices, set \"allow_remote\": true in "
                         "filemeta_config.json in the extension folder (see README)."
            }, status=403)
        roots = _remote_roots(cfg)
        path = request.query.get("path", "") or ""
        if path and not _within(path, roots):
            return web.json_response({"error": "That path is outside the folders allowed for network access."}, status=403)
        request["filemeta_roots"] = roots
        return await handler(request)
    return wrapper


def _workflows_dir():
    """ComfyUI's saved-workflow library (user/default/workflows)."""
    if folder_paths is not None:
        try:
            return os.path.join(folder_paths.get_user_directory(), "default", "workflows")
        except Exception:
            pass
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.normpath(os.path.join(here, "..", "..", "user", "default", "workflows"))


def _wf_sig(data):
    """Rough fingerprint of a UI-format workflow: (node id, type, widget values)."""
    sig = set()
    for n in (data.get("nodes") or []):
        if isinstance(n, dict):
            sig.add((str(n.get("id")), str(n.get("type")),
                     json.dumps(n.get("widgets_values"), sort_keys=True, default=str)))
    return sig


# path -> (mtime, workflow id, fingerprint); re-read only when a file changes.
_WF_CACHE = {}


def _scan_workflows():
    root = _workflows_dir()
    out = []
    if not os.path.isdir(root):
        return out
    for dirpath, _dirs, files in os.walk(root):
        for f in files:
            if not f.lower().endswith(".json") or f.startswith("."):
                continue
            p = os.path.join(dirpath, f)
            try:
                m = os.path.getmtime(p)
            except Exception:
                continue
            c = _WF_CACHE.get(p)
            if not c or c[0] != m:
                wid, sig = None, set()
                try:
                    with open(p, "r", encoding="utf-8") as fh:
                        d = json.load(fh)
                    if isinstance(d, dict):
                        wid = d.get("id")
                        sig = _wf_sig(d)
                except Exception:
                    pass
                c = (m, wid, sig)
                _WF_CACHE[p] = c
            rel = "workflows/" + os.path.relpath(p, root).replace("\\", "/")
            out.append((p, rel, c))
    return out


def _source_workflow_info(wf, render_path):
    """Work out which saved workflow file produced a render.

    1. Renders made after the source stamp was added carry
       workflow.extra.filemeta_source.path (e.g. "workflows/My Flow.json").
    2. Older renders: match the embedded workflow's id against the saved
       workflows' ids, ranked by how closely their nodes/widgets match.
    """
    if not isinstance(wf, dict):
        return None
    root = os.path.normpath(_workflows_dir())
    try:
        render_mtime = os.path.getmtime(render_path)
    except Exception:
        render_mtime = None

    def entry(p, rel, score=None):
        e = {"rel": rel, "path": p, "exists": os.path.isfile(p)}
        if e["exists"]:
            m = os.path.getmtime(p)
            e["mtime"] = m
            if render_mtime is not None:
                e["edited_since_render"] = m > render_mtime + 2
        if score is not None:
            e["score"] = score
        return e

    src = (wf.get("extra") or {}).get("filemeta_source")
    if isinstance(src, dict) and isinstance(src.get("path"), str) and src["path"]:
        rel = src["path"]
        sub = rel[len("workflows/"):] if rel.startswith("workflows/") else rel
        p = os.path.normpath(os.path.join(root, sub))
        if not (p == root or p.startswith(root + os.sep)):
            return None  # don't follow a path that escapes the workflows folder
        return {
            "stamped": True,
            "rendered_with_unsaved_changes": bool(src.get("modified")),
            "matches": [entry(p, rel)],
        }

    wid = wf.get("id")
    if not wid:
        return None
    sig = _wf_sig(wf)
    matches = []
    for p, rel, (_m, cid, csig) in _scan_workflows():
        if cid == wid:
            union = sig | csig
            score = round(len(sig & csig) / len(union), 3) if union else 0.0
            matches.append(entry(p, rel, score))
    matches.sort(key=lambda e: (-(e.get("score") or 0), -(e.get("mtime") or 0)))
    return {"stamped": False, "matches": matches}


def _list_drives():
    drives = []
    if sys.platform == "win32":
        try:
            from ctypes import windll
            bitmask = windll.kernel32.GetLogicalDrives()
            for i, letter in enumerate(string.ascii_uppercase):
                if bitmask & (1 << i):
                    drives.append(letter + ":\\")
        except Exception:
            drives = ["C:\\"]
    else:
        drives = ["/"]
    return drives


def _summarize_workflow_json(data):
    """Build a friendly summary of an API-format ComfyUI workflow graph."""
    if not isinstance(data, dict):
        return {"note": "Not a node-graph JSON (no top-level node-id dict)."}

    nodes = []
    prompt_texts = []
    referenced_files = set()
    referenced_models = set()

    for node_id, node in data.items():
        if not isinstance(node, dict):
            continue
        class_type = node.get("class_type", "?")
        meta = node.get("_meta") or {}
        title = meta.get("title", "")
        nodes.append({"id": node_id, "class_type": class_type, "title": title})

        inputs = node.get("inputs", {})
        if not isinstance(inputs, dict):
            continue
        for field, value in inputs.items():
            if not isinstance(value, str):
                continue
            lower_field = field.lower()
            lower_value = value.lower()

            if "prompt" in lower_field and len(value) > 40:
                prompt_texts.append({"node": node_id, "field": field, "text": value})
            elif lower_value.endswith(IMAGE_EXTS + VIDEO_EXTS + (".mp3", ".wav")):
                referenced_files.add(value)
            elif lower_value.endswith(MODEL_EXTS):
                referenced_models.add(value)

    nodes.sort(key=lambda n: (len(n["id"]), n["id"]))

    return {
        "node_count": len(nodes),
        "nodes": nodes,
        "prompts": prompt_texts,
        "referenced_files": sorted(referenced_files),
        "referenced_models": sorted(referenced_models),
    }


@routes.get("/filemeta/list")
@_guarded
async def filemeta_list(request):
    path = request.query.get("path", "") or ""
    roots = request.get("filemeta_roots")

    if not path and roots is not None:
        # Network client: the "top level" is the allowed folders, not drives.
        entries = [{"name": r, "is_dir": True, "size": None, "mtime": None} for r in roots]
        return web.json_response({"path": "", "parent": None, "entries": entries, "is_root": True})

    if not path:
        drives = _list_drives()
        entries = [{"name": d, "is_dir": True, "size": None, "mtime": None} for d in drives]
        return web.json_response({"path": "", "parent": None, "entries": entries, "is_root": True})

    if not os.path.isdir(path):
        return web.json_response({"error": f"Not a directory: {path}"}, status=400)

    try:
        entries = []
        with os.scandir(path) as it:
            for entry in it:
                try:
                    is_dir = entry.is_dir()
                    stat = entry.stat()
                    entries.append({
                        "name": entry.name,
                        "is_dir": is_dir,
                        "size": None if is_dir else stat.st_size,
                        "mtime": stat.st_mtime,
                    })
                except Exception:
                    continue
        entries.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))

        normalized = path.rstrip("\\/")
        parent = os.path.dirname(normalized)
        is_drive_root = len(normalized) <= 3 and sys.platform == "win32"
        parent_value = "" if is_drive_root else (parent if parent and parent != normalized else "")
        if roots is not None and parent_value and not _within(parent_value, roots):
            parent_value = ""  # "Up" from an allowed folder goes back to the list of allowed folders

        return web.json_response({
            "path": path,
            "parent": parent_value,
            "entries": entries,
            "is_root": False,
        })
    except PermissionError:
        return web.json_response({"error": "Permission denied"}, status=403)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)


@routes.get("/filemeta/preview")
@_guarded
async def filemeta_preview(request):
    path = request.query.get("path", "") or ""
    if not path or not os.path.isfile(path):
        return web.json_response({"error": "File not found"}, status=404)

    ext = os.path.splitext(path)[1].lower()
    result = {"path": path, "ext": ext}

    try:
        stat = os.stat(path)
        result["size"] = stat.st_size
        result["mtime"] = stat.st_mtime

        if ext == ".json":
            with open(path, "r", encoding="utf-8") as f:
                raw = f.read()
            result["type"] = "json"
            result["raw"] = raw
            try:
                data = json.loads(raw)
                result["summary"] = _summarize_workflow_json(data)
            except Exception as e:
                result["parse_error"] = str(e)

        elif ext in IMAGE_EXTS:
            from PIL import Image
            img = Image.open(path)
            result["type"] = "image"
            result["width"] = img.width
            result["height"] = img.height

            meta_raw = {}
            for k, v in (img.info or {}).items():
                if isinstance(v, (str, int, float)):
                    meta_raw[k] = v
            result["metadata_raw"] = meta_raw

            meta_parsed = {}
            for key in ("workflow", "prompt"):
                if key in meta_raw:
                    try:
                        meta_parsed[key] = json.loads(meta_raw[key])
                    except Exception:
                        meta_parsed[key] = meta_raw[key]
            result["metadata_parsed"] = meta_parsed

            if isinstance(meta_parsed.get("prompt"), dict):
                result["summary"] = _summarize_workflow_json(meta_parsed["prompt"])
            try:
                result["source_workflow"] = _source_workflow_info(meta_parsed.get("workflow"), path)
            except Exception as e:
                result["source_workflow_error"] = str(e)

            mime = "jpeg" if ext in (".jpg", ".jpeg") else ext.lstrip(".")
            with open(path, "rb") as f:
                b64 = base64.b64encode(f.read()).decode()
            result["data_url"] = f"data:image/{mime};base64,{b64}"

        elif ext in VIDEO_EXTS:
            result["type"] = "video"
            tags = _probe_format_tags(path, result)

            result["metadata_raw"] = tags
            meta_parsed = {}
            for key in ("workflow", "prompt"):
                if key in tags:
                    try:
                        meta_parsed[key] = json.loads(tags[key])
                    except Exception:
                        meta_parsed[key] = tags[key]
            result["metadata_parsed"] = meta_parsed
            if isinstance(meta_parsed.get("prompt"), dict):
                result["summary"] = _summarize_workflow_json(meta_parsed["prompt"])
            try:
                result["source_workflow"] = _source_workflow_info(meta_parsed.get("workflow"), path)
            except Exception as e:
                result["source_workflow_error"] = str(e)

            thumb_path = path + ".__filemeta_thumb.jpg"
            try:
                subprocess.run(
                    ["ffmpeg", "-y", "-i", path, "-frames:v", "1", "-q:v", "3", thumb_path],
                    capture_output=True, timeout=25
                )
                if os.path.isfile(thumb_path):
                    with open(thumb_path, "rb") as f:
                        b64 = base64.b64encode(f.read()).decode()
                    result["data_url"] = f"data:image/jpeg;base64,{b64}"
            except FileNotFoundError:
                result["ffmpeg_error"] = "ffmpeg not found on PATH"
            except Exception as e:
                result["ffmpeg_error"] = str(e)
            finally:
                try:
                    if os.path.isfile(thumb_path):
                        os.remove(thumb_path)
                except Exception:
                    pass

        elif ext in AUDIO_EXTS:
            result["type"] = "audio"
            tags = _probe_format_tags(path, result)

            result["metadata_raw"] = tags
            meta_parsed = {}
            for key in ("workflow", "prompt"):
                if key in tags:
                    try:
                        meta_parsed[key] = json.loads(tags[key])
                    except Exception:
                        meta_parsed[key] = tags[key]
            result["metadata_parsed"] = meta_parsed
            if isinstance(meta_parsed.get("prompt"), dict):
                result["summary"] = _summarize_workflow_json(meta_parsed["prompt"])

        elif ext in MODEL_FILE_EXTS:
            # No server-side parsing here -- the frontend renders these
            # itself (three.js, client-side) via /filemeta/raw, the same way
            # video/audio stream from that endpoint. Nothing about a mesh's
            # geometry needs server involvement.
            result["type"] = "model"

        else:
            result["type"] = "other"

    except Exception as e:
        result["error"] = str(e)

    return web.json_response(_json_safe(result))


@routes.get("/filemeta/raw")
@_guarded
async def filemeta_raw(request):
    """Serve a file's raw bytes, so the frontend can attach it to a drag
    event as a real File object (making the drag behave like an OS-level
    file drag, which ComfyUI's own canvas drop handler already knows how
    to import -- both PNG-embedded workflows and raw API-format prompts)."""
    path = request.query.get("path", "") or ""
    if not path or not os.path.isfile(path):
        return web.json_response({"error": "File not found"}, status=404)
    try:
        return web.FileResponse(path)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)


@routes.get("/filemeta/reveal")
@_guarded
async def filemeta_reveal(request):
    """Open the OS file manager on the machine running ComfyUI.

    - a file  -> open its folder with the file highlighted (Explorer /select)
    - a folder -> open that folder

    Only honoured for loopback requests: this launches a program on the
    server's desktop, which is meaningless (and unwanted) from a remote client.
    """
    if not _is_local(request):
        return web.json_response({"error": "Reveal is only allowed from the local machine."}, status=403)

    path = request.query.get("path", "") or ""
    if not path or not os.path.exists(path):
        return web.json_response({"error": "Path not found"}, status=404)

    try:
        target = os.path.normpath(path)
        if sys.platform == "win32":
            if os.path.isdir(target):
                os.startfile(target)
            else:
                # explorer.exe returns exit code 1 even on success, so don't
                # check it. String form so /select,"path with spaces" is quoted
                # the way explorer expects.
                subprocess.Popen(f'explorer /select,"{target}"')
        elif sys.platform == "darwin":
            if os.path.isdir(target):
                subprocess.Popen(["open", target])
            else:
                subprocess.Popen(["open", "-R", target])
        else:
            folder = target if os.path.isdir(target) else os.path.dirname(target)
            subprocess.Popen(["xdg-open", folder])
        return web.json_response({"ok": True, "path": target})
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)


def _get_input_dir():
    if folder_paths is not None:
        try:
            return folder_paths.get_input_directory()
        except Exception:
            pass
    # fallback: ComfyUI root/input, relative to this file's custom_nodes/<pkg>/__init__.py
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.normpath(os.path.join(here, "..", "..", "input"))


def _probe_format_tags(path, result):
    """Run ffprobe on an audio/video file and return (tags, ffprobe_error)."""
    tags = {}
    try:
        probe = subprocess.run(
            ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_format", path],
            capture_output=True, text=True, timeout=25
        )
        if probe.returncode == 0 and probe.stdout:
            probe_data = json.loads(probe.stdout)
            tags = (probe_data.get("format") or {}).get("tags", {}) or {}
            result["format"] = {
                "duration": (probe_data.get("format") or {}).get("duration"),
            }
    except FileNotFoundError:
        result["ffprobe_error"] = "ffprobe not found on PATH"
    except Exception as e:
        result["ffprobe_error"] = str(e)
    return tags


def _unique_dest_name(input_dir, filename):
    base, ext = os.path.splitext(filename)
    candidate = filename
    n = 1
    while os.path.exists(os.path.join(input_dir, candidate)):
        candidate = f"{base}_{n}{ext}"
        n += 1
    return candidate


@routes.get("/filemeta/copy_to_input")
@_guarded
async def filemeta_copy_to_input(request):
    """Copy a source file (anywhere on disk) into ComfyUI's input/ folder,
    renaming on collision, and return the filename to use in a node widget."""
    src = request.query.get("path", "") or ""
    if not src or not os.path.isfile(src):
        return web.json_response({"error": "Source file not found"}, status=404)

    try:
        input_dir = _get_input_dir()
        os.makedirs(input_dir, exist_ok=True)

        src_name = os.path.basename(src)
        src_abspath = os.path.normpath(os.path.abspath(src))

        # If the file already IS in the input dir (or a subfolder of it), just
        # hand back its relative name instead of copying onto itself.
        input_abspath = os.path.normpath(os.path.abspath(input_dir))
        if src_abspath.startswith(input_abspath + os.sep):
            rel = os.path.relpath(src_abspath, input_abspath)
            return web.json_response({"filename": rel.replace("\\", "/"), "copied": False})

        dest_name = _unique_dest_name(input_dir, src_name)
        dest_path = os.path.join(input_dir, dest_name)
        shutil.copy2(src, dest_path)

        return web.json_response({"filename": dest_name, "copied": True})
    except Exception as e:
        return web.json_response({"error": str(e)}, status=400)
