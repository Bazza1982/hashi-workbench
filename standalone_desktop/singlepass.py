"""Single-pass desktop frames: dirty rectangles from the captured pixels, one JPEG per change.

The capture source owns the dirty-rectangle diff. A frame is captured once,
compared against the previous capture, and only the changed regions are
encoded -- once. The Workbench server forwards the patches without decoding
them, which removes the previous decode-then-re-encode round trip.

Only Pillow is used: the packaged desktop runtime ships the Windows embedded
interpreter with Pillow and nothing else, so a diff written against a heavier
library would not run where the worker actually lives.
"""
from __future__ import annotations

import io
import math
import time

from PIL import Image, ImageChops

from .contract import DesktopError, MAX_FRAME_BYTES

TILE = 128
SAMPLE = 4              # compare one pixel in every 4x4 block
PIXEL_DELTA = 36        # summed RGB distance that counts as a changed sample
TILE_COVERAGE = 0.02    # share of changed samples that makes a tile dirty
MAX_PATCHES = 24
FULL_FRAME_THRESHOLD = 0.65
KEYFRAME_INTERVAL = 30.0
QUALITY = {"economy": 52, "standard": 62, "smooth": 70, "ultra_smooth": 64}


class FramePacket:
    """Header plus payload exactly as the browser decoder expects them."""

    __slots__ = ("header", "payload", "size")

    def __init__(self, header, payload, size):
        self.header, self.payload, self.size = header, payload, size

    @property
    def payload_length(self):
        return len(self.payload) if self.payload else 0


def _encode(image, quality):
    out = io.BytesIO()
    image.save(out, format="JPEG", quality=quality, subsampling=2, optimize=False)
    return out.getvalue()


# ImageChops.add clips at 255, so the summed difference is an 8-bit image.
_THRESHOLD = [255 if value > PIXEL_DELTA else 0 for value in range(256)]


def dirty_tiles(previous, current, tile=TILE):
    """Bool grid of the tiles whose pixels changed; Pillow does the arithmetic.

    Each tile is measured over its own slice of the sample mask. Resampling the
    whole mask down to the tile grid would be wrong: the last column and row of
    a 1600x900 screen are partial tiles (64 px and 4 px wide), and an even
    resample smears their samples across neighbouring tiles, so a change at
    y=810..849 was reported as a patch at y=896..899 and then never resent.
    """
    width, height = current.size
    columns, rows = math.ceil(width / tile), math.ceil(height / tile)
    sample_width = max(1, math.ceil(width / SAMPLE))
    sample_height = max(1, math.ceil(height / SAMPLE))
    before = previous.convert("RGB").resize((sample_width, sample_height), Image.NEAREST)
    after = current.convert("RGB").resize((sample_width, sample_height), Image.NEAREST)
    red, green, blue = ImageChops.difference(before, after).split()
    # Summed channel distance clipped at 255; anything above the delta survives
    # clipping, so the clip never hides a real change.
    changed = ImageChops.add(ImageChops.add(red, green), blue).point(_THRESHOLD)
    limit = TILE_COVERAGE * 255
    scale_x, scale_y = sample_width / float(width), sample_height / float(height)
    flags = []
    for row in range(rows):
        top, bottom = row * tile, min(height, (row + 1) * tile)
        first_row = int(math.floor(top * scale_y))
        last_row = min(sample_height, max(first_row + 1, int(math.ceil(bottom * scale_y))))
        line = []
        for column in range(columns):
            left, right = column * tile, min(width, (column + 1) * tile)
            first_column = int(math.floor(left * scale_x))
            last_column = min(sample_width, max(first_column + 1, int(math.ceil(right * scale_x))))
            window = changed.crop((first_column, first_row, last_column, last_row))
            line.append(window.resize((1, 1), Image.BOX).getpixel((0, 0)) >= limit)
        flags.append(line)
    return flags


def _rgb(image):
    """Captures are RGB, but convert() copies, and this runs on every frame."""
    return image if image.mode == "RGB" else image.convert("RGB")


def change_tiles(previous, current, tile=TILE):
    """Which tiles really changed, or None when the pixels are identical.

    The sampled grid alone cannot answer that. It compares one pixel in every
    4x4 block and needs TILE_COVERAGE of a tile's samples to call it dirty, so
    a 16x16 icon is 1.5% of a tile and never qualifies. That used to be masked
    by the periodic keyframe; now that an idle screen stays quiet, a change the
    grid misses is never sent at all -- the baseline moves on and the browser
    keeps the stale pixels forever.

    So the cheap exact answer comes first: a pixel difference tells us truthfully
    whether anything moved, and "identical" now means identical bytes. Only when
    something did move does the sampled grid pick tiles, and the tiles inside
    the changed box are verified pixel by pixel so a small change is never
    rounded away by the coverage threshold.
    """
    width, height = current.size
    columns, rows = math.ceil(width / tile), math.ceil(height / tile)
    difference = ImageChops.difference(_rgb(previous), _rgb(current))
    box = difference.getbbox()
    if box is None:
        return None
    flags = dirty_tiles(previous, current, tile)
    # A change that already covers most of the screen is served as a keyframe
    # anyway, and a keyframe restates every pixel, so the extra pass would only
    # confirm what is about to be sent whole.
    covered = sum((right - left) * (bottom - top)
                  for left, top, right, bottom in merge_regions(flags, tile, width, height))
    if covered >= FULL_FRAME_THRESHOLD * width * height:
        return flags
    left, top, right, bottom = box
    red, green, blue = difference.crop(box).split()
    # Same visible-delta rule as the sampled grid, applied to real pixels.
    mask = ImageChops.add(ImageChops.add(red, green), blue).point(_THRESHOLD)
    seen = mask.getbbox()
    if seen is None:                      # differs by a level or two: not visible
        return flags
    first_column, last_column = (left + seen[0]) // tile, min(columns, ((left + seen[2]) - 1) // tile + 1)
    first_row, last_row = (top + seen[1]) // tile, min(rows, ((top + seen[3]) - 1) // tile + 1)
    for row in range(first_row, last_row):
        for column in range(first_column, last_column):
            window = (max(0, column * tile - left), max(0, row * tile - top),
                      min(right - left, (column + 1) * tile - left),
                      min(bottom - top, (row + 1) * tile - top))
            if window[2] > window[0] and window[3] > window[1] and mask.crop(window).getbbox() is not None:
                flags[row][column] = True
    return flags


def merge_regions(flags, tile, width, height):
    """Group touching dirty tiles into rectangular patches (4-connected)."""
    rows, columns = len(flags), len(flags[0]) if flags else 0
    pending = {(row, column) for row in range(rows) for column in range(columns) if flags[row][column]}
    regions = []
    while pending:
        start = pending.pop()
        queue = [start]
        min_row = max_row = start[0]
        min_column = max_column = start[1]
        while queue:
            row, column = queue.pop()
            for next_row, next_column in ((row - 1, column), (row + 1, column), (row, column - 1), (row, column + 1)):
                if (next_row, next_column) not in pending:
                    continue
                pending.discard((next_row, next_column))
                queue.append((next_row, next_column))
                min_row, max_row = min(min_row, next_row), max(max_row, next_row)
                min_column, max_column = min(min_column, next_column), max(max_column, next_column)
        left, top = min_column * tile, min_row * tile
        regions.append((left, top, min(width, (max_column + 1) * tile), min(height, (max_row + 1) * tile)))
    return regions


class FrameDiffuser:
    """Per-session dirty diff and single-pass encoder."""

    def __init__(self, tile=TILE, keyframe_interval=KEYFRAME_INTERVAL, now=time.time):
        self.tile = tile
        self.keyframe_interval = keyframe_interval
        self.now = now
        self.reset()

    def reset(self):
        self.previous = None          # last captured frame, kept for the diff
        self.sent_size = None         # size of the frame the client actually holds
        self.frame_id = ""
        self.keyframe_at = 0.0

    def _keyframe(self, image, profile, max_bytes):
        for quality in (QUALITY.get(profile, QUALITY["standard"]), 52, 44):
            data = _encode(image, quality)
            if len(data) <= max_bytes:
                return data, image, False
        # Bounded last resort, as the shipped encoder did: shrink once.
        small = image.resize((max(1, image.width * 3 // 4), max(1, image.height * 3 // 4)))
        data = _encode(small, 46)
        if len(data) > max_bytes:
            raise DesktopError("desktop_frame_too_large", 413)
        return data, small, True

    def keyframe(self, image, *, profile="standard", frame_id="", max_bytes=MAX_FRAME_BYTES):
        return self._store_keyframe(image, profile, max_bytes, frame_id, self.now(), changed=True)

    def encode(self, image, *, profile="standard", after="", frame_id="", max_bytes=MAX_FRAME_BYTES,
               patches=True):
        """Diff against the last encoded frame and encode each change exactly once.

        ``patches=False`` serves a caller with no patch decoder (the plain HTTP
        fallback): it still keeps its cursor, so an unchanged screen answers
        ``unchanged`` instead of re-encoding, but any change comes back as one
        whole keyframe. ``header["changed"]`` is the honest answer to "did the
        pixels move", which is what the session's idle clock is built on -- a
        keyframe resent for a stale cursor is not activity.
        """
        timestamp = self.now()
        width, height = image.size
        # A baseline of another size cannot diff, and the first frame has none.
        comparable = self.previous is not None and self.previous.size == image.size
        flags = change_tiles(self.previous, image, self.tile) if comparable else None
        regions = merge_regions(flags, self.tile, width, height) if flags else []
        changed = bool(regions) or not comparable
        # Patches are cut in capture pixels. If the last frame reached the
        # client shrunk to fit the byte budget, its canvas is another size and
        # a patch would land in the wrong place, so that caller needs whole
        # frames. Kept separate from the diff baseline on purpose: the baseline
        # stays the capture, so an unchanged screen still answers "unchanged".
        patchable = self.sent_size == image.size
        # A caller holding a different cursor never saw this baseline, so it
        # must be given a keyframe rather than a delta or an empty "unchanged".
        behind = not comparable or after != self.frame_id
        if behind:
            return self._store_keyframe(image, profile, max_bytes, frame_id, timestamp, changed=changed)
        if not regions:
            # Identical content: keep the baseline AND the cursor. The client
            # still holds the previous frame, so the next poll must remain a
            # delta instead of falling back to a keyframe -- and an idle screen
            # must not pay for a periodic keyframe it does not need. A shrunk
            # frame counts here too: "nothing moved" is true whatever size the
            # client was given, and the reply must name that size, not the
            # capture's.
            return FramePacket({"type": "frame", "protocol_version": 1, "encoding": "unchanged",
                                "changed": False, "patches": [], "payload_length": 0}, None,
                               self.sent_size or (width, height))

        dirty_area = sum((right - left) * (bottom - top) for left, top, right, bottom in regions)
        # A caller that cannot apply patches gets the change as one keyframe;
        # a big or very fragmented change is cheaper as a keyframe too, and the
        # periodic refresh keeps long-lived deltas from drifting.
        if (not patches or not patchable or len(regions) > MAX_PATCHES
                or dirty_area / float(width * height) >= FULL_FRAME_THRESHOLD
                or timestamp - self.keyframe_at >= self.keyframe_interval):
            return self._store_keyframe(image, profile, max_bytes, frame_id, timestamp, changed=True)

        quality = QUALITY.get(profile, QUALITY["standard"])
        parts, patches, offset = [], [], 0
        for left, top, right, bottom in regions:
            data = _encode(image.crop((left, top, right, bottom)), quality)
            parts.append(data)
            patches.append({"x": left, "y": top, "width": right - left, "height": bottom - top,
                            "offset": offset, "length": len(data), "mime": "image/jpeg"})
            offset += len(data)
        if offset > max_bytes:
            return self._store_keyframe(image, profile, max_bytes, frame_id, timestamp, changed=True)

        self.previous, self.frame_id = image, frame_id
        return FramePacket({"type": "frame", "protocol_version": 1, "encoding": "tiles",
                            "changed": True, "patches": patches, "payload_length": offset},
                           b"".join(parts), (width, height))

    def _store_keyframe(self, image, profile, max_bytes, frame_id, timestamp, *, changed):
        data, final, scaled = self._keyframe(image, profile, max_bytes)
        # The comparison baseline is always the capture, even when the frame was
        # shrunk to fit the byte budget. Dropping it made the next identical
        # capture look like a first frame, so a static detailed screen re-encoded
        # a whole keyframe on every poll and never went idle. What the shrink
        # must withhold is patches, not the knowledge that nothing moved --
        # ``sent_size`` records the canvas the client really holds.
        self.previous = image
        self.sent_size = final.size
        self.frame_id = frame_id
        self.keyframe_at = timestamp
        header = {"type": "frame", "protocol_version": 1, "encoding": "keyframe",
                  "changed": bool(changed),
                  "patches": [{"x": 0, "y": 0, "width": final.width, "height": final.height,
                               "offset": 0, "length": len(data), "mime": "image/jpeg"}],
                  "payload_length": len(data)}
        return FramePacket(header, data, (final.width, final.height))
# HASHI-Fingerprint: hfp_cd2c6d57dd66424aa54453a66fc6f6e7
