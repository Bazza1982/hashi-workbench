"""Route A: the capture source diffs the pixels and encodes each change once."""
from __future__ import annotations

import base64
import io
import random
import sys
import unittest
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from standalone_desktop.session import DesktopController  # noqa: E402
from standalone_desktop.singlepass import MAX_PATCHES, FrameDiffuser, dirty_tiles  # noqa: E402

WIDTH, HEIGHT = 400, 300


def scene(shift=0):
    """A screen-like image: gradients plus solid blocks, not random noise."""
    image = Image.new("RGB", (WIDTH, HEIGHT))
    pixels = image.load()
    for y in range(0, HEIGHT, 2):
        for x in range(0, WIDTH, 2):
            colour = ((x * 50 // WIDTH + 40) & 255, (y * 60 // HEIGHT + 30) & 255,
                      ((x + y) * 40 // (WIDTH + HEIGHT) + 60 + shift) & 255)
            for dy in range(2):
                for dx in range(2):
                    if y + dy < HEIGHT and x + dx < WIDTH:
                        pixels[x + dx, y + dy] = colour
    for box in ((20, 60, 130, 140), (200, 180, 320, 250)):
        image.paste((30, 120, 200), box)
    return image


def detail(width, height, seed=7):
    """A high-entropy picture, deterministic: the byte budget has to shrink it.

    The shrink branch is what drops the diff baseline in the bug this guards:
    a 1280x720 desktop of real detail is over the 256 KiB motion budget even at
    the lowest quality, so the encoder serves 3/4-size frames.
    """
    rng = random.Random(seed)
    tile = Image.new("RGB", (32, 32))
    tile.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(32 * 32)])
    image = Image.new("RGB", (width, height))
    for top in range(0, height, 32):
        for left in range(0, width, 32):
            image.paste(tile, (left, top))
    return image


def paste_patches(baseline, packet):
    """Rebuild what the browser draws from a tiles packet."""
    with Image.open(io.BytesIO(baseline)) as image:
        canvas = image.convert("RGB")
    payload = packet.payload
    for patch in packet.header["patches"]:
        chunk = payload[patch["offset"]:patch["offset"] + patch["length"]]
        with Image.open(io.BytesIO(chunk)) as part:
            if part.size != (patch["width"], patch["height"]):
                raise AssertionError("patch size disagrees with its header")
            canvas.paste(part.convert("RGB"), (patch["x"], patch["y"]))
    return canvas


def mean_difference(a, b):
    return max(ImageStat.Stat(ImageChops.difference(a.convert("RGB"), b.convert("RGB"))).mean)


class SourceSideDiff(unittest.TestCase):
    def test_first_frame_is_a_keyframe_then_only_changes_are_patched(self):
        diffuser = FrameDiffuser()
        base = scene()
        first = diffuser.encode(base, after="", frame_id="frame-a-1")
        self.assertEqual(first.header["encoding"], "keyframe")
        self.assertEqual(len(first.header["patches"]), 1)
        self.assertEqual(first.header["patches"][0]["width"], WIDTH)
        self.assertEqual(first.size, (WIDTH, HEIGHT))

        changed = base.copy()
        changed.paste((250, 250, 250), (60, 40, 140, 100))
        second = diffuser.encode(changed, after="frame-a-1", frame_id="frame-a-2")
        self.assertEqual(second.header["encoding"], "tiles")
        self.assertGreater(len(second.header["patches"]), 0)
        self.assertFalse(any(p["width"] == WIDTH for p in second.header["patches"]),
                         "a small change must not resend the whole frame")
        self.assertLess(second.header["payload_length"], first.header["payload_length"])

        third = diffuser.encode(changed, after="frame-a-2", frame_id="frame-a-3")
        self.assertEqual(third.header["encoding"], "unchanged")
        self.assertIsNone(third.payload)

    def test_patches_rebuild_the_frame_the_client_should_see(self):
        diffuser = FrameDiffuser()
        base = scene()
        keyframe = diffuser.encode(base, after="", frame_id="v-1")
        target = base.copy()
        target.paste((0, 0, 0), (10, 150, 90, 220))
        target.paste((255, 255, 255), (250, 20, 380, 120))
        packet = diffuser.encode(target, after="v-1", frame_id="v-2")
        self.assertEqual(packet.header["encoding"], "tiles")

        rebuilt = paste_patches(keyframe.payload, packet)
        # JPEG is lossy; the drawn frame must still match the screen closely.
        self.assertLess(mean_difference(rebuilt, target), 8.0)
        self.assertEqual(packet.header["payload_length"], len(packet.payload))

    def test_a_client_that_lost_the_baseline_gets_a_keyframe(self):
        diffuser = FrameDiffuser()
        base = scene()
        diffuser.encode(base, after="", frame_id="v-1")
        other = diffuser.encode(base, after="v-somewhere-else", frame_id="v-2")
        self.assertEqual(other.header["encoding"], "keyframe")

    def test_scattered_change_past_the_patch_budget_falls_back_to_a_keyframe(self):
        diffuser = FrameDiffuser()
        wide = Image.new("RGB", (1600, 900), (0, 0, 0))
        diffuser.encode(wide, after="", frame_id="w-1")
        scattered = wide.copy()
        for row in range(0, 8, 2):
            for column in range(0, 13, 2):
                scattered.paste((200, 200, 200), (column * 128, row * 128, column * 128 + 128, row * 128 + 128))
        packet = diffuser.encode(scattered, after="w-1", frame_id="w-2")
        self.assertEqual(packet.header["encoding"], "keyframe")
        self.assertLessEqual(len(packet.header["patches"]), MAX_PATCHES)

    def test_patch_geometry_stays_inside_the_frame(self):
        diffuser = FrameDiffuser()
        base = Image.new("RGB", (200, 120), (0, 0, 0))
        diffuser.encode(base, after="", frame_id="g-1")
        changed = base.copy()
        changed.paste((255, 255, 255), (170, 90, 200, 120))
        packet = diffuser.encode(changed, after="g-1", frame_id="g-2")
        self.assertEqual(packet.header["encoding"], "tiles")
        for patch in packet.header["patches"]:
            self.assertLessEqual(patch["x"] + patch["width"], 200)
            self.assertLessEqual(patch["y"] + patch["height"], 120)


    def test_an_unchanged_frame_keeps_the_delta_cursor(self):
        diffuser = FrameDiffuser()
        base = scene()
        diffuser.encode(base, after="", frame_id="u-1")
        same = diffuser.encode(base, after="u-1", frame_id="u-2")
        self.assertEqual(same.header["encoding"], "unchanged")
        changed = base.copy()
        changed.paste((255, 0, 0), (0, 0, 200, 120))
        following = diffuser.encode(changed, after="u-1", frame_id="u-2")
        self.assertEqual(following.header["encoding"], "tiles",
                         "a frame that changed nothing must not force the next frame back to a keyframe")


class SmallChanges(unittest.TestCase):
    """A change the sampled grid rounds away must still reach the browser.

    An idle screen no longer pays for a periodic keyframe, so a change that is
    detected by nobody is never sent: the baseline moves on and the client keeps
    stale pixels until something else forces a keyframe.
    """

    def test_a_16px_icon_is_not_mistaken_for_an_identical_screen(self):
        base = Image.new("RGB", (1600, 900), (0, 0, 0))
        icon = base.copy()
        icon.paste((255, 255, 255), (400, 300, 416, 316))
        diffuser = FrameDiffuser()
        keyframe = diffuser.encode(base, after="", frame_id="i-1")
        packet = diffuser.encode(icon, after="i-1", frame_id="i-2")
        self.assertEqual(packet.header["encoding"], "tiles",
                         "a 16x16 icon is 1.5% of a tile: it must not read as an identical screen")
        covered = [(p["x"], p["y"], p["x"] + p["width"], p["y"] + p["height"]) for p in packet.header["patches"]]
        self.assertTrue(any(left <= 400 and right >= 416 and top <= 300 and bottom >= 316
                            for left, top, right, bottom in covered),
                        "the patch must contain the icon, got %r" % (covered,))
        rebuilt = paste_patches(keyframe.payload, packet)
        self.assertLess(mean_difference(rebuilt, icon), 8.0)

    def test_a_small_change_beside_a_large_one_is_not_lost(self):
        base = Image.new("RGB", (1600, 900), (0, 0, 0))
        target = base.copy()
        target.paste((200, 0, 0), (0, 0, 200, 200))
        target.paste((255, 255, 255), (1200, 700, 1216, 716))
        diffuser = FrameDiffuser()
        diffuser.encode(base, after="", frame_id="m-1")
        packet = diffuser.encode(target, after="m-1", frame_id="m-2")
        self.assertEqual(packet.header["encoding"], "tiles")
        covered = [(p["x"], p["y"], p["x"] + p["width"], p["y"] + p["height"]) for p in packet.header["patches"]]
        self.assertTrue(any(left <= 1200 and right >= 1216 and top <= 700 and bottom >= 716
                            for left, top, right, bottom in covered),
                        "the far icon changed too; it cannot be dropped because a big change came with it")

    def test_an_imperceptible_difference_does_not_wake_the_stream(self):
        base = Image.new("RGB", (400, 300), (0, 0, 0))
        faint = base.copy()
        faint.paste(base.crop((10, 10, 200, 200)).point(lambda value: min(255, value + 1)), (10, 10))
        diffuser = FrameDiffuser()
        diffuser.encode(base, after="", frame_id="n-1")
        packet = diffuser.encode(faint, after="n-1", frame_id="n-2")
        self.assertEqual(packet.header["encoding"], "unchanged",
                         "one level per channel is below the visible delta; re-encoding it every poll is the churn we removed")

    def test_a_screen_that_really_is_identical_is_still_unchanged(self):
        base = Image.new("RGB", (1600, 900), (0, 0, 0))
        base.paste((40, 90, 140), (0, 0, 800, 900))
        diffuser = FrameDiffuser()
        diffuser.encode(base, after="", frame_id="s-1")
        for _ in range(4):
            packet = diffuser.encode(base.copy(), after="s-1", frame_id="s-2")
            self.assertEqual(packet.header["encoding"], "unchanged",
                             "the exact check must not turn a static screen into per-poll churn")
            self.assertIsNone(packet.payload)


class TileGridAlignment(unittest.TestCase):
    """The dirty grid must line up with the 128 px patch grid, edge tiles included."""

    def test_dirty_tiles_marks_the_row_that_actually_changed(self):
        # 1600x900 leaves a 64 px column and a 4 px row of partial tiles; an
        # evenly-resampled coverage map slides those partial tiles' content.
        base = Image.new("RGB", (1600, 900), (0, 0, 0))
        changed = base.copy()
        changed.paste((255, 255, 255), (0, 810, 200, 850))
        flags = dirty_tiles(base, changed)
        self.assertEqual(len(flags), 8)
        self.assertEqual(len(flags[0]), 13)
        self.assertTrue(flags[6][0], "the change at y=810-849 belongs to the tile starting at y=768")
        self.assertFalse(flags[7][0], "the 4 px bottom row holds no change and must not be reported")

    def test_a_change_near_the_bottom_edge_is_patched_where_it_happened(self):
        diffuser = FrameDiffuser()
        base = Image.new("RGB", (1600, 900), (0, 0, 0))
        diffuser.encode(base, after="", frame_id="g-1")
        changed = base.copy()
        changed.paste((255, 255, 255), (0, 810, 200, 850))
        packet = diffuser.encode(changed, after="g-1", frame_id="g-2")
        self.assertEqual(packet.header["encoding"], "tiles")
        covered = [(p["x"], p["y"], p["x"] + p["width"], p["y"] + p["height"]) for p in packet.header["patches"]]
        self.assertTrue(any(left <= 0 and right >= 200 and top <= 810 and bottom >= 850 for left, top, right, bottom in covered),
                        "the patch must contain y=810-849, got %r" % (covered,))

    def test_a_change_in_the_partial_bottom_row_is_still_sent(self):
        diffuser = FrameDiffuser()
        base = Image.new("RGB", (1600, 900), (0, 0, 0))
        diffuser.encode(base, after="", frame_id="b-1")
        changed = base.copy()
        changed.paste((255, 255, 255), (0, 896, 300, 900))
        packet = diffuser.encode(changed, after="b-1", frame_id="b-2")
        self.assertEqual(packet.header["encoding"], "tiles")
        covered = [(p["x"], p["y"], p["x"] + p["width"], p["y"] + p["height"]) for p in packet.header["patches"]]
        self.assertTrue(any(top <= 896 and bottom >= 900 and left <= 0 and right >= 300 for left, top, right, bottom in covered),
                        "the 4 px bottom row must be patched, got %r" % (covered,))


class IdleAndWholeFrameCallers(unittest.TestCase):
    def test_an_identical_frame_reports_no_activity_even_when_a_keyframe_is_resent(self):
        diffuser = FrameDiffuser()
        base = scene()
        diffuser.encode(base, after="", frame_id="frame-a-1")
        # A caller whose cursor does not match this baseline gets a keyframe,
        # but nothing on screen moved: the idle clock must keep running.
        resent = diffuser.encode(base, after="frame-other", frame_id="frame-a-1")
        self.assertEqual(resent.header["encoding"], "keyframe")
        self.assertFalse(resent.header["changed"], "a resent keyframe is not a screen change")
        moved = scene(shift=40)
        changed = diffuser.encode(moved, after="frame-a-1", frame_id="frame-a-2")
        self.assertTrue(changed.header["changed"])

    def test_a_caller_without_a_patch_decoder_gets_keyframes_and_unchanged_replies(self):
        diffuser = FrameDiffuser()
        base = scene()
        first = diffuser.encode(base, after="", frame_id="frame-a-1", patches=False)
        self.assertEqual(first.header["encoding"], "keyframe")
        same = diffuser.encode(base, after="frame-a-1", frame_id="frame-a-2", patches=False)
        self.assertEqual(same.header["encoding"], "unchanged")
        moved = scene()
        moved.paste((250, 250, 0), (200, 180, 320, 250))
        changed = diffuser.encode(moved, after="frame-a-1", frame_id="frame-a-3", patches=False)
        self.assertEqual(changed.header["encoding"], "keyframe")
        self.assertTrue(changed.header["changed"])
        # With patches allowed the same change is a delta, so the flag is what
        # decides the shape of the reply, not the pixels.
        allowed = FrameDiffuser()
        allowed.encode(base, after="", frame_id="frame-a-1")
        delta = allowed.encode(moved, after="frame-a-1", frame_id="frame-a-2")
        self.assertEqual(delta.header["encoding"], "tiles")

    def test_a_shrunk_keyframe_keeps_the_baseline_so_a_static_screen_stays_quiet(self):
        diffuser = FrameDiffuser()
        screen = detail(WIDTH, HEIGHT)
        budget = 30000                       # below every unshrunk encode of this picture
        first = diffuser.encode(screen, after="", frame_id="s-1", max_bytes=budget)
        self.assertEqual(first.header["encoding"], "keyframe")
        self.assertLess(first.size[0], WIDTH, "the budget must still shrink an oversized frame")
        shrunk = first.size
        same = diffuser.encode(screen, after="s-1", frame_id="s-2", max_bytes=budget)
        self.assertEqual(same.header["encoding"], "unchanged",
                         "the pixels did not move; a shrunk keyframe must not restart the baseline")
        self.assertFalse(same.header["changed"])
        self.assertEqual(same.size, shrunk, "an unchanged reply must describe the canvas the client holds")
        # The client's canvas is the shrunk one, so a patch in capture pixels
        # would land on the wrong place: a real change has to be a whole frame.
        moved = screen.copy()
        moved.paste((255, 255, 255), (8, 8, 24, 24))
        packet = diffuser.encode(moved, after="s-2", frame_id="s-3", max_bytes=budget)
        self.assertEqual(packet.header["encoding"], "keyframe")
        self.assertTrue(packet.header["changed"], "a real change still counts as activity")
        self.assertEqual(packet.size, shrunk)


class FakeNative:
    def __init__(self):
        self.pixels = Image.new("RGB", (WIDTH, HEIGHT), (0, 0, 0))

    def available(self):
        return None

    def displays(self):
        return ([{"id": "screen-1", "x": 0, "y": 0, "width": WIDTH, "height": HEIGHT, "primary": True}], "rev-1")

    def cursor(self):
        return {"visible": True, "x": 1, "y": 1}

    def capture_raw(self, rect, size, fast=False):
        raw = self.pixels.convert("RGB").tobytes()
        return raw, WIDTH, HEIGHT, WIDTH * 3, "RGB"

    def capture(self, rect, size):
        return self.pixels.copy()

    def inject(self, event):
        return None

    def reset(self):
        return None


class SessionWiring(unittest.TestCase):
    def setUp(self):
        self.clock = [100.0]
        self.native = FakeNative()
        self.controller = DesktopController(self.native, clock=lambda: self.clock[0], watchdog=False)

    def tearDown(self):
        self.controller.close()

    def test_frames_expose_source_patches_and_stop_when_the_client_is_current(self):
        self.native.pixels.paste((200, 0, 0), (0, 0, 40, 40))
        first = self.controller.frame("", "session-a", "smooth")
        self.assertEqual(first["meta"]["encoding"], "keyframe")
        self.assertEqual(first["meta"]["patches"][0]["width"], WIDTH)
        self.assertIsNotNone(first["jpeg"])

        self.clock[0] += 1
        self.native.pixels.paste((0, 250, 0), (100, 100, 160, 160))
        second = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(second["meta"]["encoding"], "tiles")
        self.assertNotIn("jpeg", second)
        self.assertEqual(len(base64.b64decode(second["payload"])), second["meta"]["payload_length"])
        for patch in second["meta"]["patches"]:
            self.assertLessEqual(patch["x"] + patch["width"], WIDTH)
            self.assertLessEqual(patch["y"] + patch["height"], HEIGHT)

        self.clock[0] += 1
        third = self.controller.frame(second["meta"]["frame_id"], "session-a", "smooth")
        self.assertIsNone(third.get("payload"))
        self.assertIsNone(third.get("jpeg"))

    def test_a_reconnect_cannot_receive_the_cached_delta_of_another_cursor(self):
        self.native.pixels.paste((200, 0, 0), (0, 0, 40, 40))
        first = self.controller.frame("", "session-a", "smooth")
        self.clock[0] += 1
        self.native.pixels.paste((0, 250, 0), (100, 100, 160, 160))
        second = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(second["meta"]["encoding"], "tiles")
        # Within the same poll interval a reconnecting client asks with an
        # empty cursor. The cached packet was diffed against another cursor,
        # so handing it over would paint patches onto pixels it does not have.
        third = self.controller.frame("", "session-a", "smooth")
        self.assertEqual(third["meta"]["encoding"], "keyframe")
        self.assertIsNotNone(third.get("jpeg"))

    def test_a_stale_cursor_never_receives_an_empty_unchanged_reply(self):
        self.native.pixels.paste((200, 0, 0), (0, 0, 40, 40))
        first = self.controller.frame("", "session-a", "smooth")
        self.clock[0] += 1
        same = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(same["meta"]["encoding"], "unchanged")
        stale = self.controller.frame("frame-from-another-client", "session-a", "smooth")
        self.assertEqual(stale["meta"]["encoding"], "keyframe")
        self.assertIsNotNone(stale.get("jpeg"))

    def test_a_view_change_drops_the_delta_baseline(self):
        self.native.pixels.paste((180, 180, 0), (0, 0, 60, 60))
        first = self.controller.frame("", "session-a", "smooth")
        self.controller.handle("desktop_view", {"display_id": "screen-1", "crop": {"x": 0, "y": 0, "width": 0.5, "height": 1}},
                               "user-a", "session-a")
        self.clock[0] += 1
        after = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(after["meta"]["encoding"], "keyframe")


    def test_an_idle_screen_keeps_quiet_and_backs_the_poll_interval_off(self):
        self.native.pixels.paste((200, 0, 0), (0, 0, 40, 40))
        first = self.controller.frame("", "session-a", "smooth")
        self.assertIsNotNone(first.get("jpeg"))
        cursor = first["meta"]["frame_id"]
        encoded = 0
        reply = first
        for _ in range(16):
            self.clock[0] += 1.0
            reply = self.controller.frame(cursor, "session-a", "smooth")
            if reply.get("jpeg") or reply.get("payload"):
                encoded += 1
            cursor = reply["meta"]["frame_id"]
        self.assertEqual(encoded, 0, "an unchanged screen must answer unchanged, never re-encode")
        self.assertEqual(reply["meta"]["next_poll_ms"], 500, "idle polling must back off, not stay at 50 ms")

    def test_an_icon_that_appears_on_an_idle_screen_reaches_a_patch_client(self):
        self.native.pixels.paste((60, 60, 60), (0, 0, WIDTH, HEIGHT))
        first = self.controller.frame("", "session-a", "smooth")
        self.assertEqual(first["meta"]["encoding"], "keyframe")
        self.clock[0] += 1
        idle = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(idle["meta"]["encoding"], "unchanged")
        self.clock[0] += 1
        # 16x16 is 1.5% of a 128 px tile, below the coverage threshold, and an
        # idle screen no longer resends a keyframe that would have rescued it.
        self.native.pixels.paste((255, 255, 255), (200, 150, 216, 166))
        packet = self.controller.frame(idle["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(packet["meta"]["encoding"], "tiles",
                         "a small change on an idle screen must still be sent")
        covered = [(p["x"], p["y"], p["x"] + p["width"], p["y"] + p["height"]) for p in packet["meta"]["patches"]]
        self.assertTrue(any(left <= 200 and right >= 216 and top <= 150 and bottom >= 166
                            for left, top, right, bottom in covered), covered)

    def test_an_icon_that_appears_on_an_idle_screen_reaches_a_whole_frame_client(self):
        self.native.pixels.paste((60, 60, 60), (0, 0, WIDTH, HEIGHT))
        first = self.controller.frame("", "session-b", "smooth", patches=False)
        self.clock[0] += 1
        idle = self.controller.frame(first["meta"]["frame_id"], "session-b", "smooth", patches=False)
        self.assertEqual(idle["meta"]["encoding"], "unchanged")
        self.clock[0] += 1
        self.native.pixels.paste((255, 255, 255), (200, 150, 216, 166))
        whole = self.controller.frame(idle["meta"]["frame_id"], "session-b", "smooth", patches=False)
        self.assertEqual(whole["meta"]["encoding"], "keyframe",
                         "the HTTP fallback has no decoder, so it needs the frame, not an unchanged reply")
        self.assertIsNotNone(whole.get("jpeg"))

    def test_a_whole_frame_caller_keeps_its_cursor_and_is_answered_unchanged(self):
        self.native.pixels.paste((200, 0, 0), (0, 0, 40, 40))
        first = self.controller.frame("", "session-a", "smooth", patches=False)
        self.assertEqual(first["meta"]["encoding"], "keyframe")
        self.assertIsNotNone(first.get("jpeg"))
        self.clock[0] += 0.2
        same = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth", patches=False)
        self.assertEqual(same["meta"]["encoding"], "unchanged")
        self.assertIsNone(same.get("payload"))
        self.assertIsNone(same.get("jpeg"))
        self.clock[0] += 0.2
        self.native.pixels.paste((0, 250, 0), (100, 100, 160, 160))
        changed = self.controller.frame(same["meta"]["frame_id"], "session-a", "smooth", patches=False)
        self.assertEqual(changed["meta"]["encoding"], "keyframe", "no decoder, so a change must be a whole frame")
        self.assertIsNotNone(changed.get("jpeg"))
        self.assertNotIn("payload", changed)

    def test_a_delta_cached_for_a_patch_decoder_is_never_handed_to_a_whole_frame_caller(self):
        self.native.pixels.paste((200, 0, 0), (0, 0, 40, 40))
        first = self.controller.frame("", "session-a", "smooth")
        self.clock[0] += 0.2
        self.native.pixels.paste((0, 250, 0), (100, 100, 160, 160))
        delta = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth")
        self.assertEqual(delta["meta"]["encoding"], "tiles")
        # Same session, same baseline, but this caller cannot apply patches.
        whole = self.controller.frame(first["meta"]["frame_id"], "session-a", "smooth", patches=False)
        self.assertEqual(whole["meta"]["encoding"], "keyframe")
        self.assertIsNotNone(whole.get("jpeg"))


class BigNative(FakeNative):
    """A full-size desktop: a detailed 1280x720 frame is over the motion budget."""

    def __init__(self, pixels):
        self.pixels = pixels

    def displays(self):
        return ([{"id": "screen-1", "x": 0, "y": 0, "width": 1280, "height": 720, "primary": True}], "rev-1")

    def capture_raw(self, rect, size, fast=False):
        return self.pixels.convert("RGB").tobytes(), 1280, 720, 1280 * 3, "RGB"


class ShrunkKeyframeIdle(unittest.TestCase):
    def setUp(self):
        self.clock = [100.0]
        self.native = BigNative(detail(1280, 720))
        self.controller = DesktopController(self.native, clock=lambda: self.clock[0], watchdog=False)

    def tearDown(self):
        self.controller.close()

    def test_a_high_detail_static_screen_shrinks_once_then_stays_quiet(self):
        first = self.controller.frame("", "session-ultra", "ultra_smooth")
        self.assertEqual(first["meta"]["encoding"], "keyframe")
        self.assertEqual((first["meta"]["width"], first["meta"]["height"]), (960, 540),
                         "the 256 KiB motion budget must still shrink a detailed 1280x720 screen")
        cursor = first["meta"]["frame_id"]
        shots = 0
        reply = first
        for _ in range(16):
            self.clock[0] += 1.0
            reply = self.controller.frame(cursor, "session-ultra", "ultra_smooth")
            if reply.get("jpeg") or reply.get("payload"):
                shots += 1
            cursor = reply["meta"]["frame_id"]
        self.assertEqual(shots, 0,
                         "a shrunk frame must not turn a static screen into 16 more keyframes")
        self.assertEqual((reply["meta"]["width"], reply["meta"]["height"]), (960, 540),
                         "the idle reply must describe the canvas the client actually holds")
        self.assertEqual(reply["meta"]["next_poll_ms"], 500, "idle polling must still back off to 500 ms")
        # Staying quiet must not mean losing the picture: a real change on the
        # shrunk frame still arrives as a whole frame the client can draw.
        self.clock[0] += 1.0
        self.native.pixels.paste((255, 255, 255), (100, 100, 132, 132))
        moved = self.controller.frame(reply["meta"]["frame_id"], "session-ultra", "ultra_smooth")
        self.assertEqual(moved["meta"]["encoding"], "keyframe",
                         "a shrunk canvas cannot take a patch, so the change must arrive whole")
        self.assertIsNotNone(moved.get("jpeg"))
        self.assertEqual((moved["meta"]["width"], moved["meta"]["height"]), (960, 540))
        self.assertLessEqual(moved["meta"]["next_poll_ms"], 100,
                             "a real change is activity again, so the interval speeds back up")

    def test_a_high_detail_static_screen_stays_quiet_for_a_whole_frame_caller(self):
        first = self.controller.frame("", "session-http", "ultra_smooth", patches=False)
        self.assertEqual((first["meta"]["width"], first["meta"]["height"]), (960, 540))
        cursor = first["meta"]["frame_id"]
        shots = 0
        reply = first
        for _ in range(16):
            self.clock[0] += 1.0
            reply = self.controller.frame(cursor, "session-http", "ultra_smooth", patches=False)
            if reply.get("jpeg") or reply.get("payload"):
                shots += 1
            cursor = reply["meta"]["frame_id"]
        self.assertEqual(shots, 0, "the HTTP fallback must not resend a shrunk static frame either")
        self.assertEqual(reply["meta"]["next_poll_ms"], 500)


if __name__ == "__main__":
    unittest.main()
# HASHI-Fingerprint: hfp_b5c8c89d53fc4085bddb20a12eb91b9a
