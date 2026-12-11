"""Measure remote-desktop frame production on this machine, before/after route A.

Read-only: captures the screen and, with --animate, shows a small self-closing
window so the capture stream contains real change. Never injects input.

Usage:
  python tools/remote_desktop_frame_bench.py --engine legacy --frames 40 --out before
  python tools/remote_desktop_frame_bench.py --engine single-pass --frames 40 --out after
"""
from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from standalone_desktop.capture import NativeDesktop, fit_size, jpeg_bytes  # noqa: E402


def animated_window(stop: threading.Event):
    """A small window that changes colour so consecutive captures differ."""
    import tkinter as tk

    root = tk.Tk()
    root.overrideredirect(True)
    root.attributes("-topmost", True)
    root.geometry("420x280+120+120")
    canvas = tk.Canvas(root, width=420, height=280, highlightthickness=0)
    canvas.pack()
    colours = ["#101020", "#f0f0ff", "#204080", "#f0a020", "#20a060"]
    index = [0]

    def step():
        index[0] += 1
        canvas.configure(bg=colours[index[0] % len(colours)])
        canvas.create_rectangle(20 + (index[0] * 7) % 340, 20, 20 + (index[0] * 7) % 340 + 60, 240, fill=colours[(index[0] + 2) % len(colours)], outline="")
        if stop.is_set():
            root.destroy()
            return
        root.after(40, step)

    root.after(40, step)
    try:
        root.mainloop()
    except Exception:
        pass


def primary_rect(native):
    rows, revision = native.displays()
    display = rows[0]
    return rows, revision, {"x": display["x"], "y": display["y"], "width": display["width"], "height": display["height"]}


def measure_legacy(native, rect, frames, out_dir):
    """Current shipped path: GDI StretchBlt at final size + one full-frame JPEG."""
    captures, encodes, totals, sizes = [], [], [], []
    timestamp = time.time()
    for _ in range(frames):
        started = time.perf_counter()
        image = native.capture(rect, fit_size(rect["width"], rect["height"]))
        captured = time.perf_counter()
        digest = hashlib.blake2b(image.tobytes(), digest_size=16).hexdigest()
        data = jpeg_bytes(image, max_bytes=512 * 1024)
        finished = time.perf_counter()
        captures.append((captured - started) * 1000)
        encodes.append((finished - captured) * 1000)
        totals.append((finished - started) * 1000)
        sizes.append(len(data))
        if out_dir:
            path = Path(out_dir) / f"{int(timestamp * 1000)}-{len(totals):03d}.jpg"
            path.write_bytes(data)
    return captures, encodes, totals, sizes


def measure_single_pass(native, rect, frames, out_dir):
    """Route A: raw capture + source-side dirty diff + one encode per changed region."""
    from PIL import Image

    from standalone_desktop.singlepass import FrameDiffuser

    captures, encodes, totals, sizes = [], [], [], []
    diffuser = FrameDiffuser()
    timestamp = time.time()
    after = ""
    for index in range(frames):
        started = time.perf_counter()
        raw, width, height, _stride, fmt = native.capture_raw(rect, fit_size(rect["width"], rect["height"]))
        captured = time.perf_counter()
        image = Image.frombytes("RGB", (width, height), raw, "raw", fmt)
        result = diffuser.encode(image, profile="smooth", after=after, frame_id=f"bench-{index}")
        finished = time.perf_counter()
        after = f"bench-{index}"
        captures.append((captured - started) * 1000)
        encodes.append((finished - captured) * 1000)
        totals.append((finished - started) * 1000)
        sizes.append(result.payload_length)
        if out_dir:
            path = Path(out_dir) / f"{int(timestamp * 1000)}-{len(totals):03d}.json"
            path.write_text(json.dumps({"header": result.header}))
            (Path(out_dir) / f"{int(timestamp * 1000)}-{len(totals):03d}.bin").write_bytes(result.payload or b"")
    return captures, encodes, totals, sizes


def summarise(name, captures, encodes, totals, sizes):
    def stats(values):
        return {"mean": round(statistics.fmean(values), 2),
                "p50": round(statistics.median(values), 2),
                "p95": round(sorted(values)[max(0, int(len(values) * 0.95) - 1)], 2),
                "max": round(max(values), 2)}

    mean_total = statistics.fmean(totals)
    return {
        "engine": name,
        "frames": len(totals),
        "capture_ms": stats(captures),
        "encode_ms": stats(encodes),
        "total_ms": stats(totals),
        "max_fps": round(1000 / mean_total, 2) if mean_total else None,
        "bytes_mean": int(statistics.fmean(sizes)),
        "bytes_max": max(sizes),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["legacy", "single-pass"], default="legacy")
    parser.add_argument("--frames", type=int, default=40)
    parser.add_argument("--animate", action="store_true")
    parser.add_argument("--dump", default="")
    parser.add_argument("--json", default="")
    options = parser.parse_args()

    native = NativeDesktop()
    rows, revision, rect = primary_rect(native)
    out_dir = None
    if options.dump:
        out_dir = Path(options.dump)
        out_dir.mkdir(parents=True, exist_ok=True)

    stop = threading.Event()
    thread = None
    if options.animate:
        thread = threading.Thread(target=animated_window, args=(stop,), daemon=True)
        thread.start()
        time.sleep(0.6)

    try:
        measure = measure_single_pass if options.engine == "single-pass" else measure_legacy
        captures, encodes, totals, sizes = measure(native, rect, options.frames, out_dir)
    finally:
        stop.set()
        if thread:
            thread.join(timeout=3)

    report = summarise(options.engine, captures, encodes, totals, sizes)
    report.update({"display": rows[0]["id"], "native": [rows[0]["width"], rows[0]["height"]],
                   "encoded": list(fit_size(rect["width"], rect["height"])),
                   "display_revision": revision})
    text = json.dumps(report, indent=2)
    print(text)
    if options.json:
        Path(options.json).write_text(text)


if __name__ == "__main__":
    main()
# HASHI-Fingerprint: hfp_8b44fada3aac47cca29e463518d82c2d
