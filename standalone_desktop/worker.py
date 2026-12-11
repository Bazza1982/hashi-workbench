"""Private child of the Workbench server; no network listener or HASHI runtime."""
from __future__ import annotations
import base64
import json
from pathlib import Path
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from standalone_desktop.contract import DesktopError
from standalone_desktop.session import DesktopController
from standalone_desktop.capture import NativeDesktop
from standalone_desktop.secure import SecureDesktop

MAX_REQUEST = 32768
MAX_RESPONSE = 1000000
MAX_OUTSTANDING = 64  # hard bound on queued + running regular work; control ops bypass this


def input_desktop_is_default():
    # Query only; never switch desktops. Failure is not permission to inject.
    import ctypes
    from ctypes import wintypes as W
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.OpenInputDesktop.argtypes = [W.DWORD, W.BOOL, W.DWORD]
    user.OpenInputDesktop.restype = W.HANDLE
    user.GetUserObjectInformationW.argtypes = [W.HANDLE, ctypes.c_int, ctypes.c_void_p, W.DWORD, ctypes.POINTER(W.DWORD)]
    user.GetUserObjectInformationW.restype = W.BOOL
    user.CloseDesktop.argtypes = [W.HANDLE]
    handle = user.OpenInputDesktop(0, False, 0x0001)
    if not handle:
        return False
    try:
        name = ctypes.create_unicode_buffer(256)
        needed = W.DWORD()
        return bool(user.GetUserObjectInformationW(handle, 2, name, ctypes.sizeof(name), ctypes.byref(needed))) and name.value.lower() == "default"
    finally:
        user.CloseDesktop(handle)


def is_control(request):
    # Control operations (acquire/release/heartbeat/close) must never queue
    # behind a backlog of input/capture work. They get a dedicated single
    # worker so heartbeats, releases and closes keep completing under load.
    return request.get("operation") in ("desktop_control", "desktop_close")


def _execute_with_slot(execute, request, slots):
    try:
        execute(request)
    finally:
        slots.release()


def _bounded_slot_or_reply(value, slots, reply):
    """Take a regular-work slot, or reject with a busy receipt. Control
    operations bypass this bound so they are never starved by a backlog."""
    if slots.acquire(blocking=False):
        return True
    reply({"id": value.get("id"), "ok": False, "error_code": "desktop_worker_busy", "status": 429})
    return False


def run(config):
    native = SecureDesktop(config) if config["secure"] else NativeDesktop()
    controller = DesktopController(native)
    output_guard = threading.Lock()

    def reply(value):
        encoded = json.dumps(value, ensure_ascii=True, separators=(",", ":"))
        if len(encoded) > MAX_RESPONSE:
            encoded = json.dumps({"id": value.get("id"), "ok": False, "error_code": "desktop_frame_too_large", "status": 413})
        with output_guard:
            sys.stdout.write(encoded + "\n")
            sys.stdout.flush()

    def execute(request):
        request_id = request.get("id")
        try:
            if set(request) != {"id", "operation", "args", "actor", "session_id"}:
                raise DesktopError("desktop_invalid_fields")
            # A process left behind after a Windows user switch must never
            # operate a different interactive session.
            import ctypes
            current = ctypes.windll.kernel32.WTSGetActiveConsoleSessionId()
            if current != config["session_id"]:
                raise DesktopError("desktop_target_changed", 409)
            operation = request["operation"]
            may_inject = operation == "desktop_input" or (operation == "desktop_control" and request["args"].get("mode") != "release")
            if may_inject and not config["secure"] and not input_desktop_is_default():
                raise DesktopError("desktop_locked", 423)
            result = controller.handle(operation, request["args"], request["actor"], request["session_id"])
            reply({"id": request_id, "ok": True, "result": result})
        except DesktopError as error:
            reply({"id": request_id, "ok": False, "error_code": error.code, "status": error.status})
        except Exception:
            reply({"id": request_id, "ok": False, "error_code": "desktop_worker_failed", "status": 503})

    try:
        with ThreadPoolExecutor(max_workers=8, thread_name_prefix="workbench-desktop") as pool, \
             ThreadPoolExecutor(max_workers=1, thread_name_prefix="workbench-desktop-ctrl") as control_pool:
            regular_slots = threading.BoundedSemaphore(MAX_OUTSTANDING)
            for line in sys.stdin:
                if len(line) > MAX_REQUEST:
                    break
                try:
                    value = json.loads(line)
                    if not isinstance(value, dict):
                        break
                except (ValueError, TypeError):
                    break
                if is_control(value):
                    control_pool.submit(execute, value)
                elif _bounded_slot_or_reply(value, regular_slots, reply):
                    pool.submit(_execute_with_slot, execute, value, regular_slots)
    finally:
        controller.close()


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            sys.exit(2)
        run(json.loads(base64.b64decode(sys.argv[1], validate=True)))
    except Exception:
        sys.exit(2)
# HASHI-Fingerprint: hfp_1e16a449fcde4f6bae0a99720518486e
