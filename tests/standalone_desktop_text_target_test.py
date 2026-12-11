"""A multi-line draft only goes where it can be edited as a draft.

The previous rounds proved *what was injected*: characters, CR, no synthetic
Enter. The reviewer tested the *receiver* and found the remaining hole - a
console reads CR as end-of-input (so the draft runs line by line) and a RichEdit
control drops the character break (so the lines run together while the sender
still reports success). Neither can be fixed by choosing a different character,
so the send has to be refused before anything reaches the target.

This suite therefore checks the decision against real controls:

* `line_break_delivery` decides from the window class and the ES_MULTILINE bit;
* a real hidden EDIT / RICHEDIT50W is driven with the product's own character
  stream and read back, so the decision is compared with what the control
  actually does (deliverable <=> the break really arrives);
* a real console window is asked for its class name, so the console branch is
  grounded in a real window rather than in a guessed string;
* the injector must refuse before sending a single input when the target cannot
  take the draft.
"""
import ctypes
import subprocess
import sys
import unittest
from ctypes import wintypes as W

from standalone_desktop import capture
from standalone_desktop.capture import DesktopError, NativeDesktop, line_break_delivery

WINDOWS = sys.platform == "win32"


class Decision(unittest.TestCase):
    def test_a_console_reads_the_break_as_end_of_input(self):
        for name in ("ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow",
                     "  consolewindowclass "):
            self.assertEqual(line_break_delivery(name, True), (False, "console_line_input"), name)

    def test_the_richedit_family_drops_the_character_break(self):
        for name in ("RICHEDIT", "RICHEDIT20A", "RICHEDIT20W", "RICHEDIT50W", "RichEditD2DPT"):
            self.assertEqual(line_break_delivery(name, True), (False, "control_drops_line_breaks"), name)

    def test_a_host_control_carries_the_name_of_what_it_wraps(self):
        # Windows lets a host control name its own window after the control it
        # wraps. A prefix test saw these as unknown, so a real WinForms
        # RichTextBox lost the break while the send was reported as delivered.
        self.assertEqual(line_break_delivery("WindowsForms10.RichEdit20W.app.0.2d5a2b1", True),
                         (False, "control_drops_line_breaks"))
        self.assertEqual(line_break_delivery("WindowsForms10.EDIT.app.0.2d5a2b1", False),
                         (False, "single_line_control"))
        self.assertEqual(line_break_delivery("WindowsForms10.EDIT.app.0.2d5a2b1", True), (True, "text"))

    def test_a_single_line_edit_has_nowhere_to_put_a_break(self):
        self.assertEqual(line_break_delivery("Edit", False), (False, "single_line_control"))
        self.assertEqual(line_break_delivery("Edit", None), (False, "single_line_control"))
        self.assertEqual(line_break_delivery("Edit", True), (True, "text"))

    def test_an_unknown_target_keeps_the_character_path(self):
        self.assertEqual(line_break_delivery("Chrome_WidgetWin_1", False), (True, "text"))
        self.assertEqual(line_break_delivery("", None), (True, "text"))

    def test_a_draft_without_a_break_never_consults_the_decision(self):
        self.assertTrue(capture.draft_has_line_break("a\nb"))
        self.assertTrue(capture.draft_has_line_break("a\r\nb"))
        self.assertTrue(capture.draft_has_line_break("a\rb"))
        self.assertFalse(capture.draft_has_line_break("one line"))


class FakeSent:
    def __init__(self):
        self.items = []

    def _keyboard_input(self, vk=0, scan=0, flags=0):
        return {"vk": vk, "scan": scan, "flags": flags}

    def _send_inputs(self, items):
        self.items.extend(items)


class FakeUser32:
    """Only what inject() touches before the text branch."""

    def SetThreadDpiAwarenessContext(self, value):
        return ctypes.c_void_p(1)  # a non-null previous context, as user32 returns


class RefusingDesktop(NativeDesktop):
    def __init__(self, target):
        self.win32 = FakeSent()
        self.u = FakeUser32()
        self.keys, self.buttons = set(), set()
        self._target = target

    def text_target(self):
        return self._target


class Refuse(unittest.TestCase):
    def test_a_console_target_is_refused_before_a_single_character_is_sent(self):
        desktop = RefusingDesktop(("ConsoleWindowClass", False))
        with self.assertRaises(DesktopError) as caught:
            desktop.inject({"kind": "text", "text": "first line\nsecond line"})
        self.assertEqual((caught.exception.code, caught.exception.status),
                         ("desktop_text_multiline_unsupported", 422))
        self.assertEqual(desktop.win32.items, [], "nothing at all may reach the target")

    def test_a_richedit_target_is_refused_before_a_single_character_is_sent(self):
        desktop = RefusingDesktop(("RICHEDIT50W", True))
        with self.assertRaises(DesktopError) as caught:
            desktop.inject({"kind": "text", "text": "a\nb"})
        self.assertEqual(caught.exception.code, "desktop_text_multiline_unsupported")
        self.assertEqual(desktop.win32.items, [])

    def test_a_single_line_control_is_refused(self):
        desktop = RefusingDesktop(("Edit", False))
        with self.assertRaises(DesktopError):
            desktop.inject({"kind": "text", "text": "a\nb"})
        self.assertEqual(desktop.win32.items, [])

    def test_a_multiline_edit_target_receives_the_draft(self):
        desktop = RefusingDesktop(("Edit", True))
        desktop.inject({"kind": "text", "text": "a\nb"})
        down = "".join(chr(item["scan"]) for item in desktop.win32.items if item["flags"] == 4)
        self.assertEqual(down, "a\rb")

    def test_a_single_line_draft_still_goes_to_a_console(self):
        desktop = RefusingDesktop(("ConsoleWindowClass", False))
        desktop.inject({"kind": "text", "text": "dir"})
        down = "".join(chr(item["scan"]) for item in desktop.win32.items if item["flags"] == 4)
        self.assertEqual(down, "dir", "a one-line command has no break to refuse")

    def test_a_failing_probe_keeps_the_established_character_path(self):
        desktop = RefusingDesktop(("", None))
        desktop.inject({"kind": "text", "text": "a\nb"})
        self.assertTrue(desktop.win32.items, "an unanswerable probe must not block typing")

    def test_a_host_wrapped_richedit_is_refused_before_a_character_is_sent(self):
        desktop = RefusingDesktop(("WindowsForms10.RichEdit20W.app.0.2d5a2b1", True))
        with self.assertRaises(DesktopError) as caught:
            desktop.inject({"kind": "text", "text": "a\nb"})
        self.assertEqual(caught.exception.code, "desktop_text_multiline_unsupported")
        self.assertEqual(desktop.win32.items, [], "a host-wrapped RichEdit keeps no character")

    def test_a_host_wrapped_single_line_edit_is_refused(self):
        desktop = RefusingDesktop(("WindowsForms10.EDIT.app.0.2d5a2b1", False))
        with self.assertRaises(DesktopError):
            desktop.inject({"kind": "text", "text": "a\nb"})
        self.assertEqual(desktop.win32.items, [])

    def test_a_host_wrapped_multiline_edit_receives_the_draft(self):
        desktop = RefusingDesktop(("WindowsForms10.EDIT.app.0.2d5a2b1", True))
        desktop.inject({"kind": "text", "text": "a\nb"})
        down = "".join(chr(item["scan"]) for item in desktop.win32.items if item["flags"] == 4)
        self.assertEqual(down, "a\rb", "a host wrapper that can hold the break is not refused")

    def test_a_segment_without_the_break_is_refused_when_its_draft_has_one(self):
        # A long draft is split before its break, so the first segment holds none
        # of its own. Without the draft fact it would be typed and only the
        # second segment refused - a half-send the panel would have to explain.
        desktop = RefusingDesktop(("ConsoleWindowClass", False))
        with self.assertRaises(DesktopError) as caught:
            desktop.inject({"kind": "text", "text": "x" * 4096, "draft_line_break": True})
        self.assertEqual(caught.exception.code, "desktop_text_multiline_unsupported")
        self.assertEqual(desktop.win32.items, [], "the draft is refused before its first segment")

    def test_the_draft_fact_does_not_block_a_target_that_can_hold_the_break(self):
        desktop = RefusingDesktop(("Edit", True))
        desktop.inject({"kind": "text", "text": "first", "draft_line_break": True})
        down = "".join(chr(item["scan"]) for item in desktop.win32.items if item["flags"] == 4)
        self.assertEqual(down, "first", "only a known refusal may refuse a draft")

    def test_the_probe_reads_the_focused_control_of_the_foreground_thread(self):
        class User32:
            def __init__(self):
                self.calls = []

            def GetForegroundWindow(self):
                return 11

            def GetGUIThreadInfo(self, thread, pointer):
                self.calls.append(("gui", thread))
                info = pointer._obj
                info.hwndFocus = 22
                return 1

            def GetClassNameW(self, handle, buffer, size):
                self.calls.append(("class", int(getattr(handle, "value", handle) or 0)))
                buffer.value = "RICHEDIT50W"
                return len("RICHEDIT50W")

            def GetWindowLongPtrW(self, handle, index):
                self.calls.append(("style", int(getattr(handle, "value", handle) or 0), index))
                return 0x10000044  # WS_VISIBLE | WS_VSCROLL | ES_MULTILINE
        user32 = User32()
        self.assertEqual(capture.focused_text_target(user32), ("RICHEDIT50W", True))
        self.assertEqual([call[0] for call in user32.calls], ["gui", "class", "style"])
        self.assertIn(("class", 22), user32.calls, "the focused control, not the frame, is the target")


CONSOLE_PROBE = (
    "import ctypes, ctypes.wintypes as W\n"
    "k = ctypes.windll.kernel32\n"
    "k.AllocConsole()\n"
    "hwnd = k.GetConsoleWindow()\n"
    "u = ctypes.windll.user32\n"
    "u.GetClassNameW.argtypes = [W.HWND, ctypes.c_wchar_p, ctypes.c_int]\n"
    "buf = ctypes.create_unicode_buffer(256)\n"
    "u.GetClassNameW(W.HWND(hwnd), buf, 256)\n"
    "print(buf.value)\n"
)


@unittest.skipUnless(WINDOWS, "real Windows controls are required")
class RealTargets(unittest.TestCase):
    """The decision, compared with what a real control does with the break."""

    @classmethod
    def setUpClass(cls):
        cls.u = ctypes.WinDLL("user32", use_last_error=True)
        cls.u.SendMessageW.restype = ctypes.c_ssize_t
        cls.u.SendMessageW.argtypes = [W.HWND, ctypes.c_uint, W.WPARAM, ctypes.c_void_p]
        cls.u.GetClassNameW.argtypes = [W.HWND, ctypes.c_wchar_p, ctypes.c_int]
        cls.u.GetWindowLongPtrW.restype = ctypes.c_ssize_t
        cls.u.GetWindowLongPtrW.argtypes = [W.HWND, ctypes.c_int]
        cls.u.CreateWindowExW.restype = W.HWND
        cls.u.CreateWindowExW.argtypes = [W.DWORD, ctypes.c_wchar_p, ctypes.c_wchar_p, W.DWORD,
                                          ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                          W.HWND, W.HMENU, W.HINSTANCE, W.LPVOID]
        cls.u.DestroyWindow.argtypes = [W.HWND]

    def control(self, klass, style):
        if klass.upper().startswith("RICHEDIT"):
            ctypes.WinDLL("Msftedit", use_last_error=True)  # RICHEDIT50W lives here
        hwnd = self.u.CreateWindowExW(0, klass, "", style, 0, 0, 320, 160, None, None, None, None)
        if not hwnd:
            self.skipTest(f"cannot create a {klass} control here")
        self.addCleanup(self.u.DestroyWindow, hwnd)
        return hwnd

    def class_and_style(self, hwnd):
        name = ctypes.create_unicode_buffer(256)
        self.u.GetClassNameW(hwnd, name, 256)
        return name.value, bool(int(self.u.GetWindowLongPtrW(hwnd, capture.GWL_STYLE)) & capture.ES_MULTILINE)

    def drive(self, hwnd, text):
        for ch in text:
            self.u.SendMessageW(hwnd, 0x0102, ord(ch), 1)  # WM_CHAR
        read = ctypes.create_unicode_buffer(64)
        self.u.SendMessageW(hwnd, 0x000D, 64, ctypes.cast(read, ctypes.c_void_p))  # WM_GETTEXT
        return read.value

    def check(self, klass, style, expected_text):
        hwnd = self.control(klass, style)
        name, multiline = self.class_and_style(hwnd)
        deliverable, reason = line_break_delivery(name, multiline)
        got = self.drive(hwnd, "a\rb")
        # The decision is only honest when it matches the receiver: a target that
        # reports deliverable must really carry the break, and one that is refused
        # must not (or must do something worse than a break).
        if deliverable:
            self.assertEqual(got, expected_text, f"{name} is deliverable, so both lines must arrive")
        else:
            self.assertNotEqual(got, expected_text, f"{name} is refused as {reason}, so it must not carry the draft")
        return name, reason, deliverable, got

    def test_a_multiline_edit_carries_the_break_and_is_deliverable(self):
        name, _reason, deliverable, got = self.check("Edit", 0x10000044, "a\r\nb")
        self.assertEqual(name.lower(), "edit")
        self.assertTrue(deliverable)
        self.assertEqual(got, "a\r\nb", "a 320x160 multiline EDIT inserts one break for CR")

    def test_a_single_line_edit_drops_the_break_and_is_refused(self):
        name, reason, deliverable, got = self.check("Edit", 0x10000080, "a\r\nb")
        self.assertEqual(reason, "single_line_control")
        self.assertFalse(deliverable)
        self.assertEqual(got, "ab", "the break is dropped, which is why the send is refused")

    def test_richedit_drops_the_break_and_is_refused(self):
        name, reason, deliverable, got = self.check("RICHEDIT50W", 0x10000444, "a\r\nb")
        self.assertIn("richedit", name.lower())
        self.assertEqual(reason, "control_drops_line_breaks")
        self.assertFalse(deliverable)
        self.assertEqual(got, "ab", "RichEdit takes a paragraph break from VK_RETURN only")

    def test_a_real_console_window_is_recognised_before_it_is_typed_into(self):
        result = subprocess.run([sys.executable, "-c", CONSOLE_PROBE], capture_output=True, text=True, timeout=60)
        name = (result.stdout or "").strip()
        if result.returncode != 0 or not name:
            self.skipTest("no console window could be created here: " + (result.stderr or "").strip()[:200])
        self.assertEqual(line_break_delivery(name, False), (False, "console_line_input"), name)
        self.assertIn(name.lower(), capture.CONSOLE_WINDOW_CLASSES)

    def test_the_live_probe_answers_on_this_desktop(self):
        # Never raises: a desktop with no focused control answers ("", None).
        class_name, multiline = capture.focused_text_target(ctypes.WinDLL("user32", use_last_error=True))
        self.assertIsInstance(class_name, str)
        self.assertIn(multiline, (True, False, None))


if __name__ == "__main__":
    unittest.main()
# HASHI-Fingerprint: hfp_c050c10a76eb46d7b20eb9a62a1cf3f4
