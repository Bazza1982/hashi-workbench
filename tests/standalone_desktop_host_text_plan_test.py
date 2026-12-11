"""Control-level proof that a draft newline reaches a real Windows text target.

The previous round only checked the injection parameters; the reviewer tested the
receiver and saw the newline vanish. This suite compiles the shipped
`standalone_desktop/host.cs` together with `tests/host_text_plan_probe.cs` and
asserts what the plan produces *and* what real controls do with it:

  * a real multiline EDIT control receives the whole draft, with one break;
  * a real single-line EDIT control drops any character break - and its
    SetWindowText("a\\r\\nb") round-trip still reads back two lines, so that
    round-trip alone does not prove a control is multiline (the ES_MULTILINE
    style bit does);
  * the RichEdit family drops character breaks altogether, which is why the
    product documents that limitation instead of claiming delivery;
  * the login desktop refuses a multiline draft by name and never resolves a
    draft newline through the keyboard layout.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOST = ROOT / "standalone_desktop" / "host.cs"
PROBE = ROOT / "tests" / "host_text_plan_probe.cs"


def compiler():
    windir = os.environ.get("WINDIR", r"C:\Windows")
    path = Path(windir) / "Microsoft.NET" / "Framework64" / "v4.0.30319" / "csc.exe"
    return path if path.is_file() else None


def build_and_run():
    csc = compiler()
    if csc is None or os.name != "nt":
        raise unittest.SkipTest("the Windows C# compiler is not available here")
    work = Path(tempfile.mkdtemp(prefix="hashi-host-plan-"))
    try:
        exe = work / "host_plan_probe.exe"
        result = subprocess.run(
            [str(csc), "/nologo", "/target:exe", "/main:HashiDesktop.ProbeEntry",
             "/r:System.Drawing.dll", "/r:System.Web.Extensions.dll", "/r:System.Windows.Forms.dll",
             f"/out:{exe}", str(HOST), str(PROBE)],
            capture_output=True, text=True, timeout=180,
        )
        if result.returncode != 0:
            raise AssertionError(f"host.cs did not compile: {result.stdout}{result.stderr}")
        run = subprocess.run([str(exe)], capture_output=True, text=True, timeout=120)
        if run.returncode != 0:
            raise AssertionError(f"probe failed: {run.stderr}")
        return json.loads(run.stdout)
    finally:
        shutil.rmtree(work, ignore_errors=True)


class HostTextPlan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = build_and_run()

    def test_a_draft_newline_is_one_line_break_character_and_no_key(self):
        self.assertEqual(self.report["unit_newline"], [["char", 97], ["char", 13], ["char", 98]],
                         "the draft newline travels as CR, never as a key press")
        self.assertEqual(self.report["unit_crlf"], [["char", 97], ["char", 13], ["char", 98]],
                         "CRLF in the draft is one break, not two")

    def test_tab_keeps_its_established_key_press(self):
        self.assertEqual(self.report["unit_tab"], [["char", 97], ["key", 9], ["char", 98]])

    def test_a_real_multiline_text_box_receives_both_lines(self):
        self.assertEqual(self.report["multiline_style"], "ES_MULTILINE")
        self.assertEqual(self.report["multiline_type"], "0061 000D 000A 0062",
                         "the target reads back 'a', one line break, 'b'")

    def test_a_single_line_control_drops_the_break_and_proves_why_that_test_lies(self):
        self.assertEqual(self.report["single_style"], "single-line")
        self.assertEqual(self.report["single_type"], "0061 0062",
                         "a single-line control drops the break instead of failing loudly")
        self.assertEqual(self.report["single_seed"], "0061 000D 000A 0062",
                         "SetWindowText round-trips CRLF even on a single-line control, so that "
                         "round-trip does not prove the control is multiline")

    def test_the_richedit_family_is_recorded_as_undeliverable(self):
        self.assertEqual(self.report["richedit_type"], "0061 0062",
                         "RichEdit drops character breaks; the product documents this instead of "
                         "claiming the line arrived")

    def test_the_login_desktop_refuses_a_multiline_draft_instead_of_typing_part_of_it(self):
        self.assertTrue(self.report["refuse_secure_multiline"])
        self.assertTrue(self.report["refuse_secure_crlf"])
        self.assertFalse(self.report["refuse_secure_single_line"])
        self.assertFalse(self.report["refuse_plain_multiline"])

    def test_a_draft_newline_never_resolves_to_a_physical_enter(self):
        self.assertFalse(self.report["layout_maps_cr"])
        self.assertFalse(self.report["layout_maps_lf"])
        self.assertTrue(self.report["layout_maps_a"])
        # The old guard would have mapped CR to VK_RETURN (13) and pressed it.
        self.assertEqual(self.report["vk_key_scan_cr"], 13)

    def test_the_login_desktop_layout_branch_asks_the_plan_first(self):
        # The secure-desktop branch itself cannot be entered from a test session,
        # so the gate is pinned at the call site: the layout mapping must never
        # run for a character the plan excludes (a draft newline).
        lines = HOST.read_text(encoding="utf-8").splitlines()
        index = next(i for i, line in enumerate(lines) if "VkKeyScanEx(" in line)
        gate = next(line for line in reversed(lines[:index]) if line.strip().startswith("if(N.Secure()"))
        self.assertIn("TextPlan.MapsWithKeyboardLayout", gate, gate)


class HostTextTarget(unittest.TestCase):
    """The shipped C# host classifies the focus control the way Python does."""

    @classmethod
    def setUpClass(cls):
        cls.report = build_and_run()

    def test_a_host_wrapped_richedit_is_undeliverable(self):
        self.assertEqual(self.report["winforms_richedit"], "control_drops_line_breaks",
                         "a WinForms RichTextBox carries its own class name; a prefix test missed it")

    def test_a_host_wrapped_edit_follows_its_multiline_style(self):
        self.assertEqual(self.report["winforms_single_edit"], "single_line_control")
        self.assertIsNone(self.report["winforms_multiline_edit"],
                          "a host wrapper that can hold the break stays deliverable")

    def test_the_plain_families_are_classified_as_before(self):
        self.assertIsNone(self.report["plain_multiline_edit"])
        self.assertEqual(self.report["plain_single_edit"], "single_line_control")
        self.assertEqual(self.report["console_target"], "console_line_input")
        self.assertEqual(self.report["terminal_target"], "console_line_input")
        self.assertEqual(self.report["richedit_narrow"], "control_drops_line_breaks")

    def test_an_unknown_target_stays_deliverable(self):
        self.assertIsNone(self.report["unknown_target"],
                          "only a known refusal may refuse a draft")

    def test_the_text_branch_asks_the_target_on_the_ordinary_desktop_too(self):
        # The focus control of a test session cannot be forced, so the gate is
        # pinned where it is called: a draft with a break must consult the
        # target on the ordinary desktop as well, not only on the login desktop.
        source = HOST.read_text(encoding="utf-8")
        branch = source[source.index('else if(kind=="text")'):]
        branch = branch[:branch.index("foreach(")]
        self.assertIn("draft_line_break", branch, "a split segment has to say what its draft holds")
        self.assertIn("TextTarget.TryRead", branch)
        self.assertIn("TextTarget.Undeliverable", branch)
        self.assertIn("desktop_text_multiline_unsupported", branch)


if __name__ == "__main__":
    unittest.main()
# HASHI-Fingerprint: hfp_3520e00716e14dc58860432bea493bfa
