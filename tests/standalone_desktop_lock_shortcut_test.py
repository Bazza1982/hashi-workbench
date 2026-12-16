"""Win + L locks through LockWorkStation() instead of a synthesized Win+L."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from standalone_desktop import win32
from standalone_desktop.capture import NativeDesktop
from standalone_desktop.contract import DesktopError, validate_input


def lock_event():
    return {"seq": 1, "kind": "lock", "frame_id": "frame-1", "view_revision": "rev-1"}


class FakeUser:
    def SetThreadDpiAwarenessContext(self, context):
        return 1


class FakeWin32:
    def __init__(self, locked=True):
        self.locked = locked
        self.lock_calls = 0

    def lock_workstation(self):
        self.lock_calls += 1
        return self.locked


def fake_desktop(win):
    desktop = object.__new__(NativeDesktop)
    desktop.win32 = win
    desktop.u = FakeUser()
    return desktop


class LockShortcutContract(unittest.TestCase):
    def test_a_lock_event_is_a_valid_input(self):
        event = validate_input(lock_event())
        self.assertEqual(event["kind"], "lock")

    def test_a_lock_event_still_needs_a_frame(self):
        with self.assertRaises(DesktopError) as caught:
            validate_input({"seq": 1, "kind": "lock"})
        self.assertEqual(caught.exception.code, "desktop_invalid_frame")

    def test_injection_locks_the_workstation(self):
        win = FakeWin32()
        fake_desktop(win).inject({"kind": "lock"})
        self.assertEqual(win.lock_calls, 1)

    def test_a_refused_lock_is_a_named_failure(self):
        win = FakeWin32(locked=False)
        with self.assertRaises(DesktopError) as caught:
            fake_desktop(win).inject({"kind": "lock"})
        self.assertEqual(caught.exception.code, "desktop_lock_failed")
        self.assertEqual(caught.exception.status, 503)


class KeyboardScanCode(unittest.TestCase):
    def test_a_virtual_key_carries_its_hardware_scan_code(self):
        with patch.object(win32, "AVAILABLE", True), patch.object(win32, "user32") as user32:
            user32.MapVirtualKeyW.return_value = 0x1E
            keyboard = win32._keyboard_input(vk=0x41)
        self.assertEqual(keyboard.ki.wScan, 0x1E)
        user32.MapVirtualKeyW.assert_called_once_with(0x41, win32.MAPVK_VK_TO_VSC)

    def test_an_explicit_scan_code_is_kept(self):
        with patch.object(win32, "AVAILABLE", True), patch.object(win32, "user32") as user32:
            keyboard = win32._keyboard_input(vk=0x41, scan=0x1E)
        self.assertEqual(keyboard.ki.wScan, 0x1E)
        user32.MapVirtualKeyW.assert_not_called()

    def test_unicode_units_keep_their_code_unit(self):
        with patch.object(win32, "AVAILABLE", True), patch.object(win32, "user32") as user32:
            keyboard = win32._keyboard_input(scan=0x41, flags=win32.KEYEVENTF_UNICODE)
        self.assertEqual(keyboard.ki.wScan, 0x41)
        self.assertEqual(keyboard.ki.wVk, 0)
        user32.MapVirtualKeyW.assert_not_called()


if __name__ == "__main__":
    unittest.main()
