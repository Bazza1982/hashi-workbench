"""A long draft's first segment must be refused by the SYSTEM host too.

The reviewer drove the browser client and the real ``SecureDesktop`` adapter and
found that every split segment carried ``draft_line_break`` on the browser side
and lost it on the way to the host: ``SecureDesktop.inject`` rebuilt the argument
dict from a fixed key list. The host therefore saw an ordinary first segment,
typed it, and only refused the second one - the half-send the marker exists to
prevent.

These tests use the real adapter class. Only the pipe boundary is replaced: it
records every request that crosses into the host and answers the way the host
documents it (a target that cannot hold a break is refused by name before any
character is typed). The refusal is turned into an error by the product's own
``error_from_host_response``, not by hand, so the mapping is exercised too.
"""
import sys
import unittest

from standalone_desktop import secure
from standalone_desktop.capture import DesktopError, draft_has_line_break, line_break_delivery
from standalone_desktop.secure import SecureDesktop, error_from_host_response

WINDOWS = sys.platform == "win32"
DRAFT = "x" * 4096  # longer than one segment, so the client splits before the break


class HostBoundary:
    """The SYSTEM host pipe, answering the way the host documents its rules."""

    def __init__(self, target):
        self.target = target  # (window class, ES_MULTILINE) the host would probe
        self.requests = []
        self.typed = []

    def __call__(self, configuration, operation, args):
        self.requests.append({"operation": operation, "args": dict(args)})
        if operation != "input":
            return {}
        response = self._answer(args)
        if response.get("ok") is not True:
            raise error_from_host_response(response)
        return response["result"]

    def _answer(self, args):
        kind = args.get("kind")
        if kind == "text":
            text = args.get("text") or ""
            holds_break = draft_has_line_break(text) or args.get("draft_line_break") is True
            if holds_break and line_break_delivery(*self.target)[0] is False:
                return {"ok": False, "error_code": "desktop_text_multiline_unsupported", "status": 422}
            self.typed.append(text)
        return {"ok": True, "result": {"injected": True}}


@unittest.skipUnless(WINDOWS, "the SYSTEM adapter binds Windows APIs")
class DraftFactCrossesTheAdapter(unittest.TestCase):
    def adapter(self, target):
        boundary = HostBoundary(target)
        self.addCleanup(setattr, secure, "pipe_request", secure.pipe_request)
        secure.pipe_request = boundary
        desktop = SecureDesktop({"session_id": 1, "pipe_name": "lane2-test"})
        return desktop, boundary

    def test_the_first_segment_of_a_long_draft_is_refused_and_nothing_is_typed(self):
        desktop, boundary = self.adapter(("ConsoleWindowClass", True))
        with self.assertRaises(DesktopError) as caught:
            desktop.inject({"kind": "text", "text": DRAFT, "draft_line_break": True})
        self.assertEqual(caught.exception.code, "desktop_text_multiline_unsupported")
        self.assertEqual(len(boundary.requests), 1, "the refusal is the first and only request")
        sent = boundary.requests[0]["args"]
        self.assertIs(sent.get("draft_line_break"), True, "the draft fact has to reach the host")
        self.assertEqual(boundary.typed, [], "a refused draft types nothing at all")

    def test_a_target_that_holds_the_break_receives_the_same_segment(self):
        desktop, boundary = self.adapter(("Edit", True))
        desktop.inject({"kind": "text", "text": DRAFT, "draft_line_break": True})
        self.assertIs(boundary.requests[0]["args"].get("draft_line_break"), True)
        self.assertEqual(boundary.typed, [DRAFT], "only a target that cannot hold a break refuses")

    def test_a_single_line_draft_still_goes_through(self):
        desktop, boundary = self.adapter(("ConsoleWindowClass", False))
        desktop.inject({"kind": "text", "text": "dir"})
        self.assertNotIn("draft_line_break", boundary.requests[0]["args"],
                         "a one-line draft carries no draft fact to forward")
        self.assertEqual(boundary.typed, ["dir"])

    def test_a_segment_with_the_break_is_still_caught_without_the_marker(self):
        # The break itself remains the first witness; the marker only covers the
        # segment that holds none of it.
        desktop, boundary = self.adapter(("RICHEDIT50W", True))
        with self.assertRaises(DesktopError) as caught:
            desktop.inject({"kind": "text", "text": "first\rsecond"})
        self.assertEqual(caught.exception.code, "desktop_text_multiline_unsupported")
        self.assertEqual(boundary.typed, [])


if __name__ == "__main__":
    unittest.main()
# HASHI-Fingerprint: hfp_08200f6389844feaaf33d580f525a9f5
