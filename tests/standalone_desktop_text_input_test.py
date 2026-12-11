"""The Type text injector must deliver draft newlines as characters, not Enter.

The draft box is an editor: a newline is an editable character and must travel as
text. Playing it back as VK_RETURN executed the first line on the target and
turned the rest of the draft into stray input.

The break travels as CR (U+000D), the character Windows text targets insert as a
line break: tests/standalone_desktop_host_text_plan_test.py drives a real
multiline EDIT control with exactly these units and reads both lines back. LF
(U+000A) is what the draft stores, but targets that are not multiline drop it
without telling anyone, so it is normalised to CR at the input boundary.
"""
import unittest

from standalone_desktop.capture import LINE_BREAK, NativeDesktop, text_input_units


def characters(units):
    return "".join(chr(value) for kind, value in units if kind == "char")


class TextUnits(unittest.TestCase):
    def test_a_draft_newline_becomes_the_line_break_character_the_target_inserts(self):
        self.assertEqual(text_input_units("a\nb"), [("char", ord("a")), ("char", LINE_BREAK), ("char", ord("b"))])
        self.assertEqual(LINE_BREAK, 0x0D)

    def test_a_crlf_draft_is_one_break_not_two(self):
        self.assertEqual(text_input_units("a\r\nb"), [("char", ord("a")), ("char", LINE_BREAK), ("char", ord("b"))])
        self.assertEqual(text_input_units("a\rb"), [("char", ord("a")), ("char", LINE_BREAK), ("char", ord("b"))])

    def test_no_newline_ever_becomes_a_physical_enter(self):
        for text in ("a\nb", "a\n\nb", "\na", "a\n"):
            units = text_input_units(text)
            self.assertNotIn(("key", 13), units, "a draft newline must not become VK_RETURN")
            self.assertTrue(all(kind == "char" for kind, _ in units), f"only characters expected for {text!r}")

    def test_tab_keeps_its_established_key_press(self):
        self.assertEqual(text_input_units("a\tb"), [("char", ord("a")), ("key", 9), ("char", ord("b"))])

    def test_supplementary_characters_split_into_utf16_code_units(self):
        self.assertEqual(text_input_units("\U0001F600"), [("char", 0xD83D), ("char", 0xDE00)])


class FakeWin32:
    """Records the injection stream instead of touching a real desktop."""

    def __init__(self):
        self.sent = []

    def _keyboard_input(self, vk=0, scan=0, flags=0):
        return {"vk": vk, "scan": scan, "flags": flags}

    def _send_inputs(self, items):
        self.sent.extend(items)


class FakeUser32:
    def SetThreadDpiAwarenessContext(self, value):
        return 1


def injector():
    desktop = object.__new__(NativeDesktop)
    desktop.win32 = FakeWin32()
    desktop.u = FakeUser32()
    desktop.keys, desktop.buttons = set(), set()
    return desktop


class InjectText(unittest.TestCase):
    def test_two_line_draft_injects_one_line_break_and_no_enter(self):
        desktop = injector()
        desktop.inject({"kind": "text", "text": "first line\nsecond line"})
        sent = desktop.win32.sent
        self.assertEqual([item["vk"] for item in sent if item["vk"]], [],
                         "no key events at all: a draft newline is not a keystroke")
        down = [item for item in sent if item["flags"] == 4]
        self.assertEqual("".join(chr(item["scan"]) for item in down), "first line\rsecond line")
        self.assertNotIn(10, [item["scan"] for item in down], "LF is not what the target accepts")

    def test_a_trailing_newline_injects_no_enter_after_it(self):
        desktop = injector()
        desktop.inject({"kind": "text", "text": "one line\n"})
        self.assertEqual([item["vk"] for item in desktop.win32.sent if item["vk"]], [])

    def test_a_single_line_draft_is_unchanged(self):
        desktop = injector()
        desktop.inject({"kind": "text", "text": "hello"})
        down = [item for item in desktop.win32.sent if item["flags"] == 4]
        self.assertEqual([item["scan"] for item in down], [ord(ch) for ch in "hello"])

    def test_tab_still_presses_the_tab_key(self):
        desktop = injector()
        desktop.inject({"kind": "text", "text": "a\tb"})
        self.assertEqual([item["vk"] for item in desktop.win32.sent if item["flags"] in (0, 2)], [9, 9])

    def test_the_explicit_enter_shortcut_is_the_only_enter(self):
        desktop = injector()
        desktop.inject({"kind": "key_down", "key": "Enter"})
        desktop.inject({"kind": "key_up", "key": "Enter"})
        self.assertEqual([(item["vk"], item["flags"]) for item in desktop.win32.sent], [(13, 0), (13, 2)],
                         "one physical Enter, and only from the explicit shortcut")


if __name__ == "__main__":
    unittest.main()
# HASHI-Fingerprint: hfp_f603b9239796458caca5b1ed9b57261f
