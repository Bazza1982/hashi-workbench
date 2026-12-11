"""Manual desktop endpoint inside the existing device worker.

Each Workbench owns its desktop preview and input session. The controller
serialises only its own actions and never competes with another independent
Workbench via a Windows-global mutex. Native imports stay in the Windows worker.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import threading
import time
from collections import OrderedDict

from .contract import CONTROL_TTL, REFUSED_INPUT_CODES, SESSION_TTL, integer, MAX_FRAME_BYTES, ULTRA_BYTES_PER_SECOND, ULTRA_FRAME_BYTES, DesktopError, fields, frame_interval_seconds, identifier, validate_input, view_options, preview_options, PREVIEW_MAX_BYTES, PREVIEW_INTERVAL, PREVIEW_TTL_MS
from PIL import Image

from .capture import fit_size, jpeg_bytes
from .singlepass import FrameDiffuser, FramePacket
from .video import GpuDesktopVideo, accepts_h264


class SessionState:
    def __init__(self, last_contact, clock=time.time):
        self.last_contact = last_contact
        self.view = None
        self.view_revision = ""
        self.view_sequence = 0
        self.display_revision = ""
        self.frame_cache = None
        self.frame_history = OrderedDict()
        self.last_capture = -100.0
        self.last_changed = -100.0
        self.frames = 0
        self.last_profile = None
        self.last_frame_bytes = 0
        self.last_preview = -100.0
        self.last_work_seconds = 0.0
        # Source-side dirty diff and single-pass encoder for this session. Its
        # refresh timer runs on the session clock, not wall time: otherwise
        # "five seconds since the last keyframe" and the idle poll interval are
        # measured on two different clocks.
        self.diffuser = FrameDiffuser(now=clock)


class DesktopController:
    def __init__(self, native, *, clock=time.monotonic, watchdog=True, video=None):
        self.native, self.clock = native, clock
        self.video = video if video is not None else GpuDesktopVideo()
        self.guard = threading.RLock()
        self.capture_guard = threading.Lock()
        self.last_preview = -100.0
        self.owner = None
        self.deadline = 0.0
        self.last_contact = 0.0
        self.sessions = {}
        self.last_input = self.clock()
        self.last_seq = 0
        self.results = OrderedDict()
        self.rate_start, self.rate_count = self.clock(), 0
        self.stop_event = threading.Event()
        if watchdog:
            threading.Thread(target=self._watch, name="desktop-input-watchdog", daemon=True).start()

    def _get_session(self, session_id):
        sid = identifier(session_id, "session")
        now = self.clock()
        if sid not in self.sessions:
            self.sessions[sid] = SessionState(now, self.clock)
        session = self.sessions[sid]
        session.last_contact = now
        return session

    def _watch(self):
        while not self.stop_event.wait(.5):
            self.expire()

    def expire(self):
        with self.guard:
            now = self.clock()
            if self.owner and now >= self.deadline:
                self._release()
            elif self.owner and now - self.last_contact > 6:
                try: self.native.reset()
                except Exception: pass
            for sid, session in list(self.sessions.items()):
                if now - session.last_contact >= SESSION_TTL:
                    if self.owner and self.owner[1] == sid:
                        self._release()
                    self.sessions.pop(sid, None)

    def close(self):
        self.stop_event.set()
        with self.guard:
            self._release()
            self.sessions.clear()

    def _release(self):
        try:
            if self.owner: self.native.reset()
        except Exception:
            # Windows may have switched to the secure desktop. No escalation.
            pass
        finally:
            self.owner = None
            self.deadline = 0
            self.last_seq = 0
            self.results.clear()

    def protects_input(self):
        self.expire()
        return self.owner is not None

    def _own(self, actor, session_id, lease_id):
        self.expire()
        if self.owner != (actor, session_id, lease_id):
            raise DesktopError("desktop_control_expired", 409)

    def _set_view(self, value, actor, session_id):
        with self.guard:
            self.expire()
            view = view_options(value)
            sequence = view.pop("sequence", None)
            rows, _ = self.native.displays()
            if not set(self._view_display_ids(view)).issubset({r["id"] for r in rows}):
                raise DesktopError("desktop_display_changed", 409)
            rev = self._display_revision(rows, view)
            sess = self._get_session(session_id)
            if sequence is None and sess.view_sequence or sequence is not None and sequence < sess.view_sequence:
                raise DesktopError("desktop_view_superseded", 409)
            if sequence is not None:
                if sequence == sess.view_sequence and view != sess.view:
                    raise DesktopError("desktop_view_conflict", 409)
                sess.view_sequence = sequence
            if view == sess.view and rev == sess.display_revision:
                return {"view_revision": sess.view_revision}
            if self.owner and self.owner[:2] == (actor, session_id):
                self.native.reset()
            sess.view = view
            sess.display_revision = rev
            sess.view_revision = self._view_id(session_id, view, rev)
            sess.frame_cache = None
            sess.frame_history.clear()
            sess.diffuser.reset()
            sess.last_capture = -100.0
            return {"view_revision": sess.view_revision}

    def _view_id(self, session_id, view, revision):
        return hashlib.sha256(json.dumps([session_id, view, revision], sort_keys=True).encode()).hexdigest()[:24]

    @staticmethod
    def _view_display_ids(view):
        return list(view.get("display_ids") or [view["display_id"]])

    @classmethod
    def _selected_displays(cls, rows, view):
        by_id = {row["id"]: row for row in rows}
        return [by_id[display_id] for display_id in cls._view_display_ids(view) if display_id in by_id]

    @classmethod
    def _display_revision(cls, rows, view):
        # Input coordinates depend only on selected monitors. An unselected
        # monitor waking or sleeping must not revoke the current control lease.
        selected = cls._selected_displays(rows, view)
        return hashlib.sha256(json.dumps(selected, sort_keys=True).encode()).hexdigest()[:24]

    @classmethod
    def _surviving_view(cls, view, rows):
        available = {row["id"] for row in rows}
        selected = [display_id for display_id in cls._view_display_ids(view) if display_id in available]
        if not selected:
            selected = [rows[0]["id"]]
        value = {
            "small": view["small"],
            "crop": view["crop"],
            **({"display_id": selected[0]} if len(selected) == 1 else {"display_ids": selected}),
        }
        return view_options(value)

    @staticmethod
    def _view_geometry(selected, crop):
        left = min(display["x"] for display in selected)
        top = min(display["y"] for display in selected)
        right = max(display["x"] + display["width"] for display in selected)
        bottom = max(display["y"] + display["height"] for display in selected)
        width, height = right - left, bottom - top
        x, y = round(crop["x"] * width), round(crop["y"] * height)
        rect = {
            "x": left + x,
            "y": top + y,
            "width": max(1, min(width - x, round(crop["width"] * width))),
            "height": max(1, min(height - y, round(crop["height"] * height))),
        }
        regions = []
        for display in selected:
            region_left = max(rect["x"], display["x"])
            region_top = max(rect["y"], display["y"])
            region_right = min(rect["x"] + rect["width"], display["x"] + display["width"])
            region_bottom = min(rect["y"] + rect["height"], display["y"] + display["height"])
            if region_right > region_left and region_bottom > region_top:
                regions.append({"id": display["id"], "x": region_left, "y": region_top,
                                "width": region_right - region_left, "height": region_bottom - region_top})
        return rect, regions

    def handle(self, operation, args, actor, session_id):
        if not isinstance(actor, str) or not 1 <= len(actor) <= 256:
            raise DesktopError("desktop_actor_invalid", 403)
        identifier(session_id, "session")
        self.expire()
        if operation == "desktop_info":
            fields(args, set())
            rows, rev = self.native.displays()
            with self.guard:
                self._get_session(session_id)
            return {"displays": rows, "display_revision": rev, "protocol_version": 1,
                    "preview_supported": True, "view_sequence_supported": True,
                    "engine_modes": ["classic", "turbo_tiles"] + (["gpu_video"] if self.video.available() else [])}
        if operation == "desktop_view":
            return self._set_view(args, actor, session_id)
        if operation == "desktop_previews":
            return self.previews(args, session_id)
        if operation == "desktop_frame":
            fields(args, {"after_frame", "refresh_profile", "patches", "engine_mode", "max_width", "max_height", "video"})
            size = None
            if "max_width" in args or "max_height" in args:
                if "max_width" not in args or "max_height" not in args:
                    raise DesktopError("desktop_invalid_size")
                size = (integer(args["max_width"], 320, 3840), integer(args["max_height"], 240, 2160))
            engine = args.get("engine_mode") or "classic"
            if engine not in ("classic", "turbo_tiles", "gpu_video"):
                raise DesktopError("desktop_invalid_fields")
            video = args.get("video", {})
            decoders = video.get("decoders", []) if isinstance(video, dict) else None
            if "video" in args and (engine != "gpu_video" or not isinstance(decoders, list) or
                    len(decoders) > 8 or any(not isinstance(codec, str) or len(codec) > 40 for codec in decoders)):
                raise DesktopError("desktop_invalid_fields")
            patches = args.get("patches", True)
            # Default True keeps older callers (and older Workbench builds that
            # never send the flag) on deltas exactly as before.
            if not isinstance(patches, bool):
                raise DesktopError("desktop_invalid_fields")
            return self.frame(str(args.get("after_frame", "")), session_id,
                              args.get("refresh_profile", "standard"), patches, size,
                              engine=engine, h264=accepts_h264(decoders))
        if operation == "desktop_close":
            fields(args, set())
            with self.guard:
                if self.owner and self.owner[:2] == (actor, session_id): self._release()
                self.sessions.pop(session_id or "", None)
            return {"closed": True}
        if operation == "desktop_control":
            fields(args, {"mode", "lease_id", "ttl"}, {"mode", "lease_id"})
            lease_id = identifier(args["lease_id"], "lease")
            key = (actor, session_id, lease_id)
            with self.guard:
                if args["mode"] == "release":
                    if self.owner == key: self._release()
                    return {"controlling": False}
                if args["mode"] not in {"acquire", "heartbeat"}:
                    raise DesktopError("desktop_invalid_control")
                self.native.available()
                self._get_session(session_id)
                if self.owner is None:
                    if args["mode"] != "acquire": raise DesktopError("desktop_control_expired", 409)
                    self.owner = key
                    self.last_seq = 0; self.results.clear()
                if self.owner != key: raise DesktopError("desktop_control_busy", 409)
                ttl = args.get("ttl", CONTROL_TTL)
                if isinstance(ttl, bool) or not isinstance(ttl, (float, int)) or not 0 < ttl <= CONTROL_TTL:
                    raise DesktopError("desktop_invalid_lease")
                self.last_contact = self.clock()
                self.deadline = self.last_contact + ttl
                return {"controlling": True, "lease_id": lease_id, "ttl_ms": round(ttl * 1000)}
        if operation == "desktop_input":
            fields(args, {"lease_id", "event"}, {"lease_id", "event"})
            return self.input(args["event"], actor, session_id, args["lease_id"])
        raise DesktopError("desktop_invalid_operation")

    def _preview_available(self):
        # Native availability and actual capture errors are authoritative.
        # A locked/secure label alone cannot veto a picture the adapter can read.
        self.native.available()

    def previews(self, value, session_id):
        options = preview_options(value)
        if not self.capture_guard.acquire(blocking=False):
            raise DesktopError("desktop_capture_busy", 429)
        try:
            self._preview_available()
            rows, revision = self.native.displays()
            by_id = {row["id"]: row for row in rows}
            if revision != options["display_revision"] or not set(options["display_ids"]).issubset(by_id):
                raise DesktopError("desktop_display_changed", 409)
            with self.guard:
                sess = self.sessions.get(session_id)
                if sess is None:
                    raise DesktopError("desktop_session_expired", 410)
                now = self.clock()
                sess.last_contact = now
                if now - max(sess.last_preview, self.last_preview) < PREVIEW_INTERVAL:
                    raise DesktopError("desktop_preview_busy", 429)
                sess.last_preview = self.last_preview = now
            result = []
            for display_id in options["display_ids"]:
                row = by_id[display_id]
                rect = {key: row[key] for key in ("x", "y", "width", "height")}
                scale = min(1, 320 / rect["width"], 180 / rect["height"])
                size = (max(1, round(rect["width"] * scale)), max(1, round(rect["height"] * scale)))
                self._preview_available()
                with self.guard:
                    if self.sessions.get(session_id) is not sess:
                        raise DesktopError("desktop_session_expired", 410)
                image = self.native.capture(rect, size)
                try:
                    data = jpeg_bytes(image, max_bytes=PREVIEW_MAX_BYTES)
                finally:
                    image.close()
                from PIL import Image
                with Image.open(io.BytesIO(data)) as encoded:
                    width, height = encoded.size
                result.append({"display_id": display_id, "width": width, "height": height,
                               "jpeg": base64.b64encode(data).decode("ascii")})
            # A close or hot-plug during capture discards all prepared content.
            self._preview_available()
            if self.native.displays()[1] != revision:
                raise DesktopError("desktop_display_changed", 409)
            with self.guard:
                if self.sessions.get(session_id) is not sess:
                    raise DesktopError("desktop_session_expired", 410)
            return {"display_revision": revision, "ttl_ms": PREVIEW_TTL_MS, "previews": result}
        finally:
            self.capture_guard.release()

    def frame(self, after, session_id, refresh_profile="standard", patches=True, size=None, *,
              engine="classic", h264=False):
        """Return a frame for a caller at cursor ``after``.

        ``patches=False`` is the plain HTTP fallback: it has no decoder for
        deltas, so it keeps its cursor (an unchanged screen answers unchanged)
        but every change is delivered as one whole keyframe.
        """
        frame_interval_seconds(refresh_profile, idle=False)
        if not self.capture_guard.acquire(blocking=False):
            raise DesktopError("desktop_capture_busy", 429)
        try:
            self.native.available()
            with self.guard:
                now = self.clock()
                sess = self._get_session(session_id)
                interval = self._frame_interval(sess, refresh_profile, now)
                cached = sess.frame_cache
                size_profile_changed = (sess.last_profile == "ultra_smooth") != (refresh_profile == "ultra_smooth")
                if (cached and cached["request"] == (engine, h264, size)
                        and not size_profile_changed and now-sess.last_capture < interval):
                    if refresh_profile == "ultra_smooth" and after != cached["meta"]["frame_id"]:
                        raise DesktopError("desktop_capture_busy", 429)
                    projected = self._project(cached, after, sess, refresh_profile, patches, size)
                    if projected is not None:
                        return projected
                    # The cached packet belongs to another cursor, so capture
                    # again: a foreign cursor is always served a keyframe.
                rows, revision = self.native.displays()
                if sess.view is None:
                    sess.view = view_options({"display_id": rows[0]["id"]})
                selected_revision = self._display_revision(rows, sess.view)
                if selected_revision != sess.display_revision:
                    if self.owner and self.owner[1] == (session_id or ""):
                        self._release()
                    sess.view = self._surviving_view(sess.view, rows)
                    sess.display_revision = self._display_revision(rows, sess.view)
                    sess.view_revision = self._view_id(session_id, sess.view, sess.display_revision)
                    sess.frame_cache = None; sess.frame_history.clear(); sess.diffuser.reset()
                view = dict(sess.view)
                view_revision = sess.view_revision
                selected = self._selected_displays(rows, view)
                display_ids = self._view_display_ids(view)
                rect, display_regions = self._view_geometry(selected, view["crop"])
            # Encoding never holds the input lock. Sessions have independent views.
            capture_at = self.clock()
            ceiling = size or ((view["max_width"], view["max_height"]) if "max_width" in view else None)
            raw, raw_width, raw_height, _stride, raw_format = self._capture(
                rect, fit_size(rect["width"], rect["height"],
                               view["small"] or refresh_profile == "ultra_smooth", ceiling),
                fast=refresh_profile == "ultra_smooth")
            image = Image.frombytes("RGB", (raw_width, raw_height), raw, "raw", raw_format)
            if len(selected) > 1:
                image = self._mask_unselected(image, rect, display_regions)
            # The capture source diffs the pixels and encodes each changed
            # region once; nothing downstream decodes the frame again.
            video_frame = self.video.encode(image) if engine == "gpu_video" and h264 else None
            if video_frame:
                payload, codec_string, dimensions = video_frame
                report = {"requested": engine, "engine": engine, "codec": "h264"}
                packet = FramePacket({"encoding": "video", "patches": [], "payload_length": len(payload),
                                      "changed": True}, payload, dimensions)
            else:
                packet = sess.diffuser.encode(
                    image, profile=refresh_profile, after=after,
                    frame_id=f"frame-{view_revision}-{sess.frames + 1}",
                    max_bytes=ULTRA_FRAME_BYTES if refresh_profile == "ultra_smooth" else MAX_FRAME_BYTES,
                    patches=patches)
                if engine == "gpu_video":
                    report = {"requested": engine, "engine": "turbo_tiles" if patches else "classic",
                              "fallback_reason": "encoder_side_not_ready" if h264 else "client_cannot_decode"}
            # The cursor advances whenever a new baseline is handed out -- a
            # keyframe resent to a stale caller included. The idle clock only
            # advances when the pixels actually moved.
            advanced = packet.header["encoding"] != "unchanged"
            data = packet.payload or b""
            work_seconds = max(0.0, self.clock() - capture_at)
            with self.guard:
                if self.sessions.get(session_id) is not sess:
                    raise DesktopError("desktop_session_expired", 410)
                if view_revision != sess.view_revision:
                    raise DesktopError("desktop_view_changed", 409)
                sess.last_capture = capture_at
                sess.last_profile = refresh_profile
                sess.last_work_seconds = work_seconds
                if advanced:
                    sess.frames += 1
                    if packet.header.get("changed"):
                        sess.last_changed = capture_at
                frame_id = f"frame-{view_revision}-{sess.frames}"
                sess.last_frame_bytes = len(data) if after != frame_id else 0
                meta = {"frame_id": frame_id, "view_revision": view_revision,
                        "display_revision": revision, "display_ids": display_ids,
                        "width": packet.size[0], "height": packet.size[1], "rect": rect,
                        "encoding": packet.header["encoding"], "patches": packet.header["patches"],
                        "payload_length": packet.header["payload_length"],
                        "selected_displays": selected, "display_regions": display_regions,
                        "displays": rows, "checked_at": time.time(), "cursor": self.native.cursor()}
                if engine == "gpu_video":
                    meta["engine"] = report
                if video_frame:
                    meta.update(codec="h264", codec_string=codec_string, keyframe=True)
                if len(selected) == 1:
                    meta["display_id"] = display_ids[0]
                    meta["display"] = selected[0]
                if callable(getattr(self.native, 'desktop_state', None)):
                    status = self.native.desktop_state()
                    meta['windows_locked'] = bool(status.get('locked'))
                    meta['secure_desktop'] = bool(status.get('secure_desktop'))
                sess.frame_history[frame_id] = (sess.last_capture, rect, view_revision, display_regions)
                sess.frame_history.move_to_end(frame_id)
                while len(sess.frame_history) > 8: sess.frame_history.popitem(last=False)
                # The cursor this packet was diffed against travels with it, so
                # a later request with a different cursor is never handed a
                # delta that does not apply to its own baseline.
                sess.frame_cache = {"meta": meta, "packet": packet, "profile": refresh_profile,
                                    "after": after, "patches": patches, "request": (engine, h264, size)}
                projected = self._project(sess.frame_cache, after, sess, refresh_profile, patches, size)
                if projected is None:
                    raise DesktopError("desktop_frame_unavailable", 409)
                return projected
        finally:
            self.capture_guard.release()

    @staticmethod
    def _mask_unselected(image, rect, display_regions):
        """Keep physical layout while blanking gaps and unselected monitors."""
        from PIL import Image
        masked = Image.new("RGB", image.size, (8, 13, 18))
        scale_x, scale_y = image.width / rect["width"], image.height / rect["height"]
        for region in display_regions:
            left = max(0, math.floor((region["x"] - rect["x"]) * scale_x))
            top = max(0, math.floor((region["y"] - rect["y"]) * scale_y))
            right = min(image.width, math.ceil((region["x"] + region["width"] - rect["x"]) * scale_x))
            bottom = min(image.height, math.ceil((region["y"] + region["height"] - rect["y"]) * scale_y))
            if right > left and bottom > top:
                masked.paste(image.crop((left, top, right, bottom)), (left, top))
        return masked

    def _capture(self, rect, size, fast=False):
        """Raw pixels straight from the capture backend when it can supply them."""
        capture_raw = getattr(self.native, "capture_raw", None)
        if callable(capture_raw):
            return capture_raw(rect, size, fast=fast)
        image = self.native.capture(rect, size)
        return image.tobytes(), image.width, image.height, image.width * 3, "RGB"


    def _project(self, cached, after, sess, refresh_profile, patches=True, size=None):
        meta = dict(cached["meta"])
        now = self.clock()
        elapsed = max(0.0, now - sess.last_capture)
        meta["age_ms"] = round(elapsed * 1000)
        meta["cursor"] = self.native.cursor()
        meta["control_active"] = self.owner is not None
        interval = self._frame_interval(sess, refresh_profile, now)
        if refresh_profile == "ultra_smooth":
            # The interval is measured between capture starts. The completed
            # capture has already used part of that budget.
            interval = max(0.0, interval - elapsed)
        meta["next_poll_ms"] = round(interval * 1000)
        packet = cached["packet"]
        if after == meta["frame_id"]:
            return {"meta": meta, "payload": None}
        if after != cached.get("after", ""):
            # These patches were encoded against a different baseline. Sending
            # them to a caller that never saw that baseline paints changes onto
            # the wrong pixels, and an empty "unchanged" reply would hide a
            # genuinely different screen. Report back that a capture is needed.
            return None
        if packet.header["encoding"] == "video":
            return {"meta": meta, "video": base64.b64encode(packet.payload).decode("ascii")}
        if packet.header["encoding"] != "keyframe" and not patches:
            # A cached delta cannot be decoded by this caller. Capture again:
            # with no patch decoder the same change comes back as a keyframe.
            return None
        encoded = base64.b64encode(packet.payload or b"").decode("ascii")
        if packet.header["encoding"] == "keyframe":
            # Keyframes stay image/jpeg so older Workbench peers keep working.
            return {"meta": meta, "jpeg": encoded}
        return {"meta": meta, "payload": encoded}

    def _frame_interval(self, sess, profile, now):
        inactive = now - max(sess.last_changed, self.last_input)
        if profile == "ultra_smooth":
            if inactive > 2:
                return 0.5
            if inactive > 0.5:
                return 0.1
            return max(frame_interval_seconds(profile, idle=False), sess.last_frame_bytes / ULTRA_BYTES_PER_SECOND, sess.last_work_seconds * 2)
        return frame_interval_seconds(profile, idle=inactive > 10)

    def input(self, value, actor, session_id, lease_id):
        input_received = self.clock()
        event = validate_input(value)
        digest = hashlib.sha256(json.dumps(event, sort_keys=True).encode()).hexdigest()
        with self.guard:
            self._own(actor, session_id, lease_id)
            sess = self._get_session(session_id)
            seq = event["seq"]
            if seq in self.results:
                old_digest, receipt = self.results[seq]
                if old_digest != digest: raise DesktopError("desktop_input_conflict", 409)
                return receipt
            if seq != self.last_seq+1: raise DesktopError("desktop_input_out_of_order", 409)
            release = event["kind"] in {"reset", "up", "key_up"}
            ignored = False
            if not release:
                record = sess.frame_history.get(event["frame_id"])
                if not record or event["view_revision"] != sess.view_revision or record[2] != sess.view_revision:
                    error = DesktopError("desktop_stale_frame", 409)
                    error.desktop_diagnostics = {
                        "frame_age_ms": round((self.clock()-record[0])*1000) if record else -1,
                        "input_wait_ms": round((self.clock()-input_received)*1000),
                    }
                    raise error
                # Close the display-change race before mapping input coordinates.
                rows, _ = self.native.displays()
                if self._display_revision(rows, sess.view) != sess.display_revision:
                    self._release()
                    raise DesktopError("desktop_display_changed", 409)
                if self.clock()-self.rate_start >= 1: self.rate_start, self.rate_count = self.clock(), 0
                self.rate_count += 1
                if self.rate_count > 60: raise DesktopError("desktop_input_rate", 429)
                if "x" in event:
                    r = record[1]
                    event["px"] = r["x"] + round(event["x"]*(r["width"]-1))
                    event["py"] = r["y"] + round(event["y"]*(r["height"]-1))
                    regions = record[3] if len(record) > 3 else [r]
                    ignored = not any(region["x"] <= event["px"] < region["x"] + region["width"]
                                      and region["y"] <= event["py"] < region["y"] + region["height"]
                                      for region in regions)
            if not ignored:
                try:
                    self.native.inject(event)
                except DesktopError as refusal:
                    if refusal.code in REFUSED_INPUT_CODES and refusal.status == 422:
                        # The target answered before taking anything, so this
                        # segment never executed: the lease and the sequence stay
                        # exactly as they were. Releasing here dropped control
                        # mid-draft while the panel - which treats a refusal as
                        # "nothing left, send again" - kept using the lease, and
                        # the next single-line send came back 409.
                        self.last_contact = self.clock()
                        raise
                    self._release()
                    raise
                except Exception as exc:
                    self._release()
                    raise DesktopError("desktop_input_failed", 503) from exc
            self.last_seq = seq
            self.last_contact = self.last_input = self.clock()
            receipt = {"seq": seq, "injected": not ignored, **({"ignored": True} if ignored else {})}
            self.results[seq] = (digest, receipt)
            while len(self.results) > 64: self.results.popitem(last=False)
            return receipt
# HASHI-Fingerprint: hfp_1e33a35d40aa47da90c2073e1eaebbdd
