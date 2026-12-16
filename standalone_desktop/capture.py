"""Bounded GDI screen capture. No files, GPU encoder, subprocesses or audio."""
from __future__ import annotations

import ctypes
import hashlib
import io
import json
import os
import threading
from contextlib import contextmanager
from ctypes import wintypes as W

from standalone_desktop.keycodes import vk_for

from .contract import DesktopError, MAX_FRAME_BYTES


#: The character a Windows text target inserts as a line break.
#:
#: A multiline EDIT control (and the TextBox built on it) inserts a break for a
#: WM_CHAR carrying CR (U+000D). LF (U+000A) is what the draft stores, but a
#: target that is not multiline - or that is not a text editor at all - simply
#: drops it, and the sender still reports success. CR is also the character a
#: console treats as the end of the line, so it is the break that travels.
LINE_BREAK = 0x0D

#: Window classes whose line-input reader treats the break as "commit the line".
#: A console (conhost, Windows Terminal, a pseudo console host) reads the break
#: character as end of input, so a multi-line draft would execute line by line.
CONSOLE_WINDOW_CLASSES = frozenset({
    "consolewindowclass", "cascadia_hosting_window_class", "pseudoconsolewindow",
})
#: RichEdit family: RICHEDIT, RICHEDIT20A/W, RICHEDIT50W, RichEditD2DPT - and the
#: host window a WinForms RichTextBox creates, whose class name is
#: ``WindowsForms10.RichEdit20W.app.0.<id>``. They all take a paragraph break
#: from VK_RETURN only and drop the character one, so the name is matched as a
#: marker: a prefix test misses the WinForms wrapper, which is exactly how a real
#: control lost the break while the send was still reported as delivered.
RICHE_EDIT_CLASS_MARKER = "richedit"
#: EDIT-family controls: the plain class, and the WinForms TextBox that wraps it
#: (``WindowsForms10.EDIT.app.0.<id>``). Whether such a control can hold a line
#: break is the ES_MULTILINE style bit, never the name alone.
SINGLE_LINE_EDIT_CLASS = "edit"
WINDOWS_FORMS_EDIT_CLASS_PREFIX = "windowsforms10.edit."
ES_MULTILINE = 0x0004
GWL_STYLE = -16


def draft_has_line_break(text):
    """Whether the draft contains a line break at all."""
    return "\n" in text.replace("\r\n", "\n").replace("\r", "\n")


def line_break_delivery(window_class, multiline=None):
    """Whether a multi-line draft can reach the focused control as text.

    Returns ``(deliverable, reason)``. The probe answers "what is this target",
    and this decides what that means:

    * a console reads the break as the end of its input, so the draft would be
      executed line by line instead of being edited - undeliverable;
    * a RichEdit control drops the character break, so the lines would run
      together and the sender would still report success - undeliverable;
    * a single-line EDIT has nowhere to put a break - undeliverable.

    A class name is not always the plain one: Windows lets a host control carry
    its own class name (``WindowsForms10.RichEdit20W...``, ``WindowsForms10.EDIT...``),
    so the RichEdit family is matched as a marker and the EDIT family by either
    the plain class or the WinForms wrapper.

    An unknown class stays deliverable: the character path is the established
    one, and only a known refusal may turn a typing request into a refusal.
    """
    name = (window_class or "").strip().lower()
    if name in CONSOLE_WINDOW_CLASSES:
        return False, "console_line_input"
    if RICHE_EDIT_CLASS_MARKER in name:
        return False, "control_drops_line_breaks"
    if is_edit_family(name) and multiline is not True:
        return False, "single_line_control"
    return True, "text"


def is_edit_family(window_class):
    """Whether the class is an EDIT control, plain or hosted by WinForms."""
    name = (window_class or "").strip().lower()
    return name == SINGLE_LINE_EDIT_CLASS or name.startswith(WINDOWS_FORMS_EDIT_CLASS_PREFIX)


class _GuiThreadInfo(ctypes.Structure):
    _fields_ = [("cbSize", W.DWORD), ("flags", W.DWORD), ("hwndActive", W.HWND),
                ("hwndFocus", W.HWND), ("hwndCapture", W.HWND), ("hwndMenuOwner", W.HWND),
                ("hwndMoveSize", W.HWND), ("hwndCaret", W.HWND), ("rcCaret", W.RECT)]


def focused_text_target(user32):
    """``(window class, ES_MULTILINE)`` of the control the next character reaches.

    ``GetGUIThreadInfo(0, ...)`` describes the foreground thread, so ``hwndFocus``
    is the control SendInput would type into. Returns ``("", None)`` when there is
    nothing to ask. Import signatures live in `win32` so this stays a plain call.
    """
    window = int(user32.GetForegroundWindow() or 0)
    if not window:
        return "", None
    info = _GuiThreadInfo()
    info.cbSize = ctypes.sizeof(_GuiThreadInfo)
    handle = window
    if user32.GetGUIThreadInfo(0, ctypes.byref(info)) and info.hwndFocus:
        handle = int(info.hwndFocus)
    name = ctypes.create_unicode_buffer(256)
    if not user32.GetClassNameW(W.HWND(handle), name, len(name)):
        return "", None
    style = int(user32.GetWindowLongPtrW(W.HWND(handle), GWL_STYLE))
    return name.value, bool(style & ES_MULTILINE)


def text_input_units(text):
    """Units to inject for a `text` event: draft characters, never synthetic keystrokes.

    A newline in the draft box is an editable character, so it travels as the
    line-break character the target accepts (CR) instead of being played back as
    VK_RETURN. A real Enter only arrives through the explicit Enter shortcut,
    which sends `key_down` / `key_up`. Supplementary characters are split into
    UTF-16 code units, which is what KEYEVENTF_UNICODE carries. Tab keeps its
    established key press.
    """
    units = []
    for ch in text.replace("\r\n", "\n").replace("\r", "\n"):
        code = ord(ch)
        if code > 0xFFFF:
            code -= 0x10000
            units.append(("char", 0xD800 + (code >> 10)))
            units.append(("char", 0xDC00 + (code & 0x3FF)))
        elif code == 9:
            units.append(("key", 9))
        elif code == 10:
            units.append(("char", LINE_BREAK))
        else:
            units.append(("char", code))
    return units


def fit_size(width, height, small=False, maximum=None):
    # A caller may name the ceiling it wants (a resolution preset). It is
    # clamped by the native capture limit, so a bad value cannot ask for more
    # pixels than the adapter can produce.
    maximum = maximum or ((1280, 720) if small else (3840, 2160))
    maximum = (min(3840, max(320, maximum[0])), min(2160, max(240, maximum[1])))
    scale = min(1, maximum[0] / width, maximum[1] / height)
    return max(1, round(width * scale)), max(1, round(height * scale))


def jpeg_bytes(image, max_bytes=MAX_FRAME_BYTES):
    """Bounded work: at most four encodes, never loop until a byte target fits."""
    if isinstance(max_bytes, bool) or not isinstance(max_bytes, int) or not 0 < max_bytes <= MAX_FRAME_BYTES:
        raise DesktopError("desktop_invalid_size")
    if max_bytes < MAX_FRAME_BYTES:
        # Motion-first frames trade chroma detail for a smaller, predictable payload.
        for quality in (70, 55):
            out = io.BytesIO()
            image.save(out, format="JPEG", quality=quality, subsampling=2, optimize=False)
            if out.tell() <= max_bytes:
                return out.getvalue()
        for divisor, quality in ((4, 50), (2, 40)):
            scaled = image.resize((max(1, image.width * (divisor - 1) // divisor),
                                   max(1, image.height * (divisor - 1) // divisor)))
            out = io.BytesIO()
            scaled.save(out, format="JPEG", quality=quality, subsampling=2, optimize=False)
            if out.tell() <= max_bytes:
                return out.getvalue()
        raise DesktopError("desktop_frame_too_large", 413)
    # Screen text lives in the luma plane; the ladder starts high so a
    # desktop frame keeps its edges instead of turning into mush.
    for quality in (85, 72, 60):
        out = io.BytesIO()
        image.save(out, format="JPEG", quality=quality, subsampling=0, optimize=False)
        data = out.getvalue()
        if len(data) <= max_bytes:
            return data
    image = image.resize((max(1, image.width * 3 // 4), max(1, image.height * 3 // 4)))
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=55, optimize=False)
    if out.tell() > max_bytes:
        raise DesktopError("desktop_frame_too_large", 413)
    return out.getvalue()


class NativeDesktop:
    def __init__(self):
        if os.name != "nt":
            raise DesktopError("desktop_platform_unsupported", 501)
        from . import win32
        self.win32 = win32
        self.u = win32.user32
        self.g = ctypes.WinDLL("gdi32", use_last_error=True)
        # Explicit pointer-sized ABI on Win64. Never rely on ctypes int defaults.
        signatures = [
            (self.u, "GetDC", [W.HWND], W.HDC),
            (self.u, "ReleaseDC", [W.HWND, W.HDC], ctypes.c_int),
            (self.u, "SetThreadDpiAwarenessContext", [ctypes.c_void_p], ctypes.c_void_p),
            (self.g, "CreateCompatibleDC", [W.HDC], W.HDC),
            (self.g, "DeleteDC", [W.HDC], W.BOOL),
            (self.g, "DeleteObject", [W.HGDIOBJ], W.BOOL),
            (self.g, "SelectObject", [W.HDC, W.HGDIOBJ], W.HGDIOBJ),
            (self.g, "SetStretchBltMode", [W.HDC, ctypes.c_int], ctypes.c_int),
            (self.g, "SetBrushOrgEx", [W.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_void_p], W.BOOL),
            (self.g, "StretchBlt", [W.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, W.HDC, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, W.DWORD], W.BOOL),
            (self.g, "CreateDIBSection", [W.HDC, ctypes.c_void_p, W.UINT, ctypes.POINTER(ctypes.c_void_p), W.HANDLE, W.DWORD], W.HBITMAP),
            (self.g, "GdiFlush", [], W.BOOL),
        ]
        for lib, name, args, result in signatures:
            fn = getattr(lib, name)
            fn.argtypes, fn.restype = args, result
        self.keys, self.buttons = set(), set()
        self.metadata_lock = threading.RLock()
        # One reused device context + DIB section per frame size. Re-creating
        # them every frame cost roughly 30 ms of the old per-frame budget.
        self.scratch = None
        self.scratch_lock = threading.Lock()

    @contextmanager
    def dpi(self):
        previous = self.u.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
        if not previous:
            raise DesktopError("desktop_dpi_unavailable", 503)
        try:
            yield
        finally:
            self.u.SetThreadDpiAwarenessContext(previous)

    def available(self):
        # Desktop names/lock labels do not prove that capture is unavailable.
        # Let the actual Win32 operation report success or its native error.
        return None

    def displays(self):
        # ctypes callback signatures are installed for this call; serialize
        # metadata calls from frame and input HTTP threads.
        with self.metadata_lock:
            return self._displays()

    def _displays(self):
        self.available()
        class Info(ctypes.Structure):
            _fields_ = [("cbSize", W.DWORD), ("rcMonitor", W.RECT), ("rcWork", W.RECT), ("dwFlags", W.DWORD), ("szDevice", W.WCHAR * 32)]
        callback_type = ctypes.WINFUNCTYPE(W.BOOL, W.HANDLE, W.HDC, ctypes.POINTER(W.RECT), W.LPARAM)
        self.u.EnumDisplayMonitors.argtypes = [W.HDC, ctypes.POINTER(W.RECT), callback_type, W.LPARAM]
        self.u.EnumDisplayMonitors.restype = W.BOOL
        self.u.GetMonitorInfoW.argtypes = [W.HANDLE, ctypes.POINTER(Info)]
        self.u.GetMonitorInfoW.restype = W.BOOL
        rows, failed = [], []
        @callback_type
        def collect(handle, _dc, _rect, _param):
            info = Info(); info.cbSize = ctypes.sizeof(info)
            if not self.u.GetMonitorInfoW(handle, ctypes.byref(info)):
                failed.append(True); return False
            r = info.rcMonitor
            rows.append({"id": info.szDevice, "x": r.left, "y": r.top, "width": r.right-r.left, "height": r.bottom-r.top, "primary": bool(info.dwFlags & 1)})
            return True
        with self.dpi():
            if not self.u.EnumDisplayMonitors(None, None, collect, 0) or failed or not rows:
                raise DesktopError("desktop_displays_unavailable", 503)
        rows.sort(key=lambda d: (not d["primary"], d["id"]))
        revision = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()[:24]
        return rows, revision

    def cursor(self):
        with self.metadata_lock:
            return self._cursor()

    def _cursor(self):
        class Cursor(ctypes.Structure):
            _fields_ = [("cbSize", W.DWORD), ("flags", W.DWORD), ("hCursor", W.HANDLE), ("ptScreenPos", self.win32.POINT)]
        self.u.GetCursorInfo.argtypes = [ctypes.POINTER(Cursor)]
        self.u.GetCursorInfo.restype = W.BOOL
        value = Cursor(); value.cbSize = ctypes.sizeof(value)
        with self.dpi():
            if not self.u.GetCursorInfo(ctypes.byref(value)):
                return {"visible": False}
        return {"x": value.ptScreenPos.x, "y": value.ptScreenPos.y, "visible": bool(value.flags & 1)}

    def _drop_scratch(self):
        cached, self.scratch = self.scratch, None
        if not cached:
            return
        _, _, memory, bitmap, old, _ = cached
        try:
            if old and memory:
                self.g.SelectObject(memory, old)
        finally:
            if bitmap:
                self.g.DeleteObject(bitmap)
            if memory:
                self.g.DeleteDC(memory)

    def _scratch_bits(self, screen, width, height):
        cached = self.scratch
        if cached and cached[0] == width and cached[1] == height:
            return cached[2], cached[5]
        self._drop_scratch()
        class Header(ctypes.Structure):
            _fields_ = [("size", W.DWORD), ("width", W.LONG), ("height", W.LONG), ("planes", W.WORD), ("bits", W.WORD), ("compression", W.DWORD), ("image_size", W.DWORD), ("xp", W.LONG), ("yp", W.LONG), ("used", W.DWORD), ("important", W.DWORD)]
        header = Header(ctypes.sizeof(Header), width, -height, 1, 32, 0, 0, 0, 0, 0, 0)
        memory = self.g.CreateCompatibleDC(screen)
        if not memory:
            raise ctypes.WinError(ctypes.get_last_error())
        bits = ctypes.c_void_p()
        bitmap = self.g.CreateDIBSection(screen, ctypes.byref(header), 0, ctypes.byref(bits), None, 0)
        if not bitmap or not bits.value:
            self.g.DeleteDC(memory)
            raise ctypes.WinError(ctypes.get_last_error())
        old = self.g.SelectObject(memory, bitmap)
        if not old or old == ctypes.c_void_p(-1).value:
            self.g.DeleteObject(bitmap)
            self.g.DeleteDC(memory)
            raise ctypes.WinError(ctypes.get_last_error())
        self.g.SetStretchBltMode(memory, 4)  # HALFTONE; preserve small text.
        self.g.SetBrushOrgEx(memory, 0, 0, None)
        self.scratch = (width, height, memory, bitmap, old, bits)
        return memory, bits

    def capture_raw(self, rect, size, fast=False):
        """Screen rect as raw BGRX pixels at `size`; no PIL image is built.

        `fast` trades the HALFTONE resampling used for readable text for a
        straight stretch, which is measurably cheaper and is only chosen for
        the highest frame-rate profile.

        Returns (raw_bytes, width, height, stride, "BGRX") so the dirty-rect
        diff can run on the capture buffer itself.
        """
        width, height = size
        if not 0 < width <= 3840 or not 0 < height <= 2160:
            raise DesktopError("desktop_invalid_size")
        self.available()
        with self.scratch_lock:
            with self.dpi():
                screen = self.u.GetDC(None)
                if not screen:
                    raise ctypes.WinError(ctypes.get_last_error())
                try:
                    memory, bits = self._scratch_bits(screen, width, height)
                    self.g.SetStretchBltMode(memory, 1 if fast else 4)  # COLORONCOLOR / HALFTONE
                    if not self.g.StretchBlt(memory, 0, 0, width, height, screen,
                                             rect["x"], rect["y"], rect["width"], rect["height"],
                                             0x00CC0020 | 0x40000000):
                        raise ctypes.WinError(ctypes.get_last_error())
                    self.g.GdiFlush()
                    return ctypes.string_at(bits, width * height * 4), width, height, width * 4, "BGRX"
                finally:
                    self.u.ReleaseDC(None, screen)

    def capture(self, rect, size):
        from PIL import Image
        raw, width, height, _stride, _fmt = self.capture_raw(rect, size)
        return Image.frombytes("RGB", (width, height), raw, "raw", "BGRX")

    def close(self):
        with self.scratch_lock:
            self._drop_scratch()

    def inject(self, event):
        """Input is called under the controller lock; only its keys are released."""
        w, kind = self.win32, event["kind"]
        if kind == "reset":
            return self.reset()
        self.available()
        with self.dpi():
            if kind in {"move", "down", "wheel"}:
                # Desktop-name size queries deliberately leave error 122. Do not
                # report that stale error as the cause of a rejected input.
                ctypes.set_last_error(0)
                if not self.u.SetCursorPos(event["px"], event["py"]):
                    failure = ctypes.WinError(ctypes.get_last_error())
                    failure.desktop_diagnostics = self._input_desktop_diagnostics(event)
                    raise failure
            if kind in {"down", "up"}:
                button = event["button"]
                if kind == "up" and button not in self.buttons: return
                flag = {"left": (0x2, 0x4), "right": (0x8, 0x10), "middle": (0x20, 0x40)}[button][kind == "up"]
                if kind == "down": self.buttons.add(button)
                w._send_inputs([w.INPUT(type=w.INPUT_MOUSE, mi=w.MOUSEINPUT(0, 0, 0, flag, 0, 0))])
                if kind == "up": self.buttons.discard(button)
            elif kind == "wheel":
                flag = 0x1000 if event.get("horizontal") else 0x800
                w._send_inputs([w.INPUT(type=w.INPUT_MOUSE, mi=w.MOUSEINPUT(0, 0, event["delta"] & 0xFFFFFFFF, flag, 0, 0))])
            elif kind in {"key_down", "key_up"}:
                key = event["key"]
                if kind == "key_up" and key not in self.keys: return
                vk, extended = key_code(key)
                if kind == "key_down": self.keys.add(key)
                w._send_inputs([w._keyboard_input(vk=vk, flags=(1 if extended else 0) | (2 if kind == "key_up" else 0))])
                if kind == "key_up": self.keys.discard(key)
            elif kind == "lock":
                # Win + L is a secure attention sequence: Windows drops a
                # synthesized Win+L and the L lands in the focused window.
                # Lock through the supported API instead of the keys.
                if not w.lock_workstation():
                    raise DesktopError("desktop_lock_failed", 503)
            elif kind == "text":
                # A multi-line draft only goes where it can actually be edited.
                # Refusing before anything is sent is the difference between "your
                # draft is intact" and "your first line just ran somewhere else".
                # The draft is longer than one event, so the segment carries the
                # fact that its draft has a break: without it the first segment
                # (which has none) would be delivered and only the second refused,
                # and the panel would have to explain a half-send.
                if draft_has_line_break(event["text"]) or event.get("draft_line_break") is True:
                    deliverable, _reason = line_break_delivery(*self.text_target())
                    if not deliverable:
                        raise DesktopError("desktop_text_multiline_unsupported", 422)
                # Unicode code units support supplementary characters. No clipboard.
                items = []
                for unit_kind, value in text_input_units(event["text"]):
                    if unit_kind == "key":
                        items.extend([w._keyboard_input(vk=value), w._keyboard_input(vk=value, flags=2)])
                    else:
                        items.extend([w._keyboard_input(scan=value, flags=4), w._keyboard_input(scan=value, flags=6)])
                for i in range(0, len(items), 128): w._send_inputs(items[i:i+128])

    def text_target(self):
        """``(window class, ES_MULTILINE)`` of the control that would receive text.

        Best effort: when the probe cannot answer, the class is unknown and the
        character path stays available instead of turning every multi-line draft
        into a refusal.
        """
        try:
            return focused_text_target(self.u)
        except Exception:
            return "", None

    def _input_desktop_diagnostics(self, event):
        """Private bounded failure facts, never window titles or desktop names."""
        try:
            self.win32.kernel32.GetCurrentThreadId.argtypes = []
            self.win32.kernel32.GetCurrentThreadId.restype = W.DWORD
            self.u.GetThreadDesktop.argtypes = [W.DWORD]
            self.u.GetThreadDesktop.restype = W.HANDLE
            self.u.GetProcessWindowStation.argtypes = []
            self.u.GetProcessWindowStation.restype = W.HANDLE
            thread = self.u.GetThreadDesktop(self.win32.kernel32.GetCurrentThreadId())
            station = self.u.GetProcessWindowStation()
            required = W.DWORD()
            name = ctypes.create_unicode_buffer(256)
            thread_named = bool(self.u.GetUserObjectInformationW(
                thread, 2, name, ctypes.sizeof(name), ctypes.byref(required)))
            class Flags(ctypes.Structure):
                _fields_ = [("inherit", W.BOOL), ("reserved", W.BOOL), ("flags", W.DWORD)]
            flags = Flags()
            station_known = bool(self.u.GetUserObjectInformationW(
                station, 1, ctypes.byref(flags), ctypes.sizeof(flags), ctypes.byref(required)))
            state = self.win32.get_desktop_state()
            cursor = self.win32.get_cursor_position()
            return {"input_desktop_interactive": bool(state.get("interactive")),
                    "thread_on_input_desktop": thread_named and name.value == state.get("desktop_name"),
                    "window_station_visible": bool(flags.flags & 1) if station_known else None,
                    "cursor_at_requested_position": cursor["x"] == event["px"] and cursor["y"] == event["py"]}
        except Exception:
            return {}

    def reset(self):
        # Never call legacy reset_input_state(), which releases unowned input.
        for key in tuple(self.keys):
            vk, extended = key_code(key)
            self.win32._send_inputs([self.win32._keyboard_input(vk=vk, flags=2 | (1 if extended else 0))])
            self.keys.discard(key)
        for button in tuple(self.buttons):
            flag = {"left": 4, "right": 16, "middle": 64}[button]
            w = self.win32
            w._send_inputs([w.INPUT(type=w.INPUT_MOUSE, mi=w.MOUSEINPUT(0, 0, 0, flag, 0, 0))])
            self.buttons.discard(button)


def key_code(code):
    return vk_for(code)
# HASHI-Fingerprint: hfp_22903add4d6443ecb90dcc71d0d5eeef
