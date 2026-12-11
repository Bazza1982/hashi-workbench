"""Local H.264 hardware encoding for the desktop Worker."""

from fractions import Fraction
from threading import Lock

from PIL import Image

# No software encoder is included in negotiation. Turbo Tiles is the fallback.
_ENCODERS = (
    ("h264_nvenc", {"preset": "p1", "tune": "ull", "zerolatency": "1", "delay": "0"}),
    ("h264_amf", {"usage": "ultralowlatency"}),
    ("h264_qsv", {"preset": "veryfast", "async_depth": "1"}),
)
_RATE = Fraction(30)
# Keeps the base64 packet and frame metadata below the Worker line limit.
MAX_VIDEO_BYTES = 640 * 1024


def accepts_h264(decoders):
    return any(isinstance(decoder, str) and decoder.lower().split(".")[0] in
               {"avc1", "avc3", "h264"} for decoder in decoders)


class GpuDesktopVideo:
    """One reusable encoder for the controller's serialized capture calls."""

    def __init__(self):
        self._probe_lock = Lock()
        self._checked = False
        self._selection = None
        self._av = None
        self._context = None
        self._timestamp = 0

    def _open(self, selection, size):
        name, options = selection
        context = self._av.CodecContext.create(name, "w")
        context.width, context.height = size
        context.framerate = _RATE
        context.time_base = 1 / _RATE
        context.pix_fmt = "nv12"
        # Independent access units also work for HTTP readers that skip frames.
        context.gop_size = 1
        context.max_b_frames = 0
        context.bit_rate = 16_000_000
        context.options = options.copy()
        context.open()
        return context

    def _encode(self, context, image):
        frame = self._av.VideoFrame.from_image(image).reformat(format=context.pix_fmt)
        frame.pts = self._timestamp
        self._timestamp += 1
        packets = context.encode(frame)
        if len(packets) != 1 or not packets[0].is_keyframe:
            return None
        data = bytes(packets[0])
        # Read the advertised AVC profile and level from the keyframe SPS.
        _, marker, sps = data.partition(bytes((0, 0, 0, 1, 0x67)))
        if not marker or len(sps) < 3 or not 0 < len(data) <= MAX_VIDEO_BYTES:
            return None
        return data, "avc1." + sps[:3].hex()

    def available(self):
        with self._probe_lock:
            if self._checked:
                return self._selection is not None
            self._checked = True
            try:
                import av
            except (ImportError, OSError):
                return False
            self._av = av
            with Image.new("RGB", (640, 360)) as sample:
                for selection in _ENCODERS:
                    try:
                        context = self._open(selection, sample.size)
                        if self._encode(context, sample):
                            self._selection = selection
                            return True
                    except (av.FFmpegError, ValueError, OSError):
                        continue
            return False

    def encode(self, image):
        if not self.available() or min(image.size) < 2:
            return None
        size = (image.width & ~1, image.height & ~1)
        if image.size != size:
            image = image.crop((0, 0, *size))
        try:
            if self._context is None or (self._context.width, self._context.height) != size:
                self._context = None
                self._context = self._open(self._selection, size)
            result = self._encode(self._context, image)
            return (*result, size) if result else None
        except (self._av.FFmpegError, ValueError, OSError):
            self._context = None
            return None
