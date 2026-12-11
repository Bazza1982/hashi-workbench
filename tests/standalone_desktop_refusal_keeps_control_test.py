"""A named refusal must not cost the caller its control.

The target answering "I cannot hold this draft" is a definite answer that never
executed anything. Releasing the lease on it dropped control mid-draft while the
panel - which treats a refusal as "nothing left, send again" - kept using the
lease it still believed in, and the next single-line send came back
`desktop_control_expired`. The lease and the input sequence now survive a named
refusal; every other failure keeps releasing as before.
"""
from __future__ import annotations
import base64
import io
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from PIL import Image
from standalone_desktop.contract import DesktopError
from standalone_desktop.session import DesktopController

REFUSAL = ("desktop_text_multiline_unsupported", 422)


class Native:
    """A desktop whose target refuses the draft, and takes anything else."""

    def __init__(self):
        self.injected = []
        self.refuse = True

    def available(self):
        pass

    def displays(self):
        return ([{"id": "one", "x": 0, "y": 0, "width": 1920, "height": 1080, "primary": True}], "rev-1")

    def cursor(self):
        return {"visible": True, "x": 10, "y": 10}

    def capture(self, rect, size):
        return Image.new("RGB", size, "white")

    def inject(self, event):
        if event.get("kind") == "text" and self.refuse:
            raise DesktopError(*REFUSAL)
        self.injected.append(dict(event))

    def reset(self):
        pass


class RefusalKeepsControl(unittest.TestCase):
    def setUp(self):
        self.now = [100.0]
        self.native = Native()
        self.controller = DesktopController(self.native, clock=lambda: self.now[0], watchdog=False)
        self.controller.handle("desktop_view", {"display_id": "one"}, "user-a", "session-a")
        self.frame = self.controller.frame("", "session-a")
        self.controller.handle("desktop_control", {"mode": "acquire", "lease_id": "lease-a"}, "user-a", "session-a")

    def tearDown(self):
        self.controller.close()

    def _event(self, seq, text, **extra):
        return {"seq": seq, "kind": "text", "text": text,
                "frame_id": self.frame["meta"]["frame_id"],
                "view_revision": self.frame["meta"]["view_revision"], **extra}

    def _heartbeat(self):
        return self.controller.handle("desktop_control", {"mode": "heartbeat", "lease_id": "lease-a"},
                                      "user-a", "session-a")

    def test_a_refusal_keeps_the_lease(self):
        with self.assertRaises(DesktopError) as caught:
            self.controller.input(self._event(1, "a\nb"), "user-a", "session-a", "lease-a")
        self.assertEqual((caught.exception.code, caught.exception.status), REFUSAL)
        self.assertTrue(self._heartbeat()["controlling"],
                        "control may not be dropped because a target said no")
        self.assertEqual(self.native.injected, [], "a refusal injects nothing")

    def test_a_refusal_does_not_burn_the_sequence_number(self):
        with self.assertRaises(DesktopError):
            self.controller.input(self._event(1, "a\nb"), "user-a", "session-a", "lease-a")
        self.native.refuse = False
        receipt = self.controller.input(self._event(1, "one line"), "user-a", "session-a", "lease-a")
        self.assertEqual(receipt, {"seq": 1, "injected": True},
                         "the refused segment never took a sequence number")
        self.assertEqual([event["text"] for event in self.native.injected], ["one line"])

    def test_a_refusal_leaves_no_receipt_behind(self):
        # Nothing executed, so nothing is remembered for that sequence number:
        # the same event may carry the corrected text at the same seq.
        with self.assertRaises(DesktopError):
            self.controller.input(self._event(1, "a\nb"), "user-a", "session-a", "lease-a")
        self.native.refuse = False
        receipt = self.controller.input(self._event(1, "a\nb"), "user-a", "session-a", "lease-a")
        self.assertEqual(receipt, {"seq": 1, "injected": True},
                         "a refused sequence number is free to carry the draft again")
        self.assertEqual([event["text"] for event in self.native.injected], ["a\nb"])

    def test_other_failures_still_release_control(self):
        class Broken(Native):
            def inject(self, event):
                raise DesktopError("desktop_input_failed", 503)

        self.native = Broken()
        self.controller = DesktopController(self.native, clock=lambda: self.now[0], watchdog=False)
        self.controller.handle("desktop_view", {"display_id": "one"}, "user-a", "session-a")
        self.frame = self.controller.frame("", "session-a")
        self.controller.handle("desktop_control", {"mode": "acquire", "lease_id": "lease-a"}, "user-a", "session-a")
        with self.assertRaises(DesktopError):
            self.controller.input(self._event(1, "a\nb"), "user-a", "session-a", "lease-a")
        with self.assertRaises(DesktopError) as caught:
            self._heartbeat()
        self.assertEqual(caught.exception.code, "desktop_control_expired",
                         "an unconfirmed failure still costs control")


if __name__ == "__main__":
    unittest.main()
# HASHI-Fingerprint: hfp_29d8165b77794355af401525e7d2d8e6
