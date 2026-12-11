"""Exercise the shipped desktop controller without capturing or operating a real desktop."""
from __future__ import annotations
import base64
import io
from pathlib import Path
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
from PIL import Image
from standalone_desktop.contract import DesktopError
from standalone_desktop.session import DesktopController
from standalone_desktop.worker import input_desktop_is_default, is_control, _execute_with_slot, _bounded_slot_or_reply
from standalone_desktop.secure import error_from_host_response

class Native:
    def __init__(self):
        self.calls=[];self.resets=0;self.revision='rev-1'
    def available(self): pass
    def displays(self):
        return ([{'id':'one','x':-1920,'y':0,'width':1920,'height':1080,'primary':True},
                 {'id':'two','x':0,'y':0,'width':1920,'height':1080,'primary':False}],self.revision)
    def cursor(self): return {'visible':True,'x':-100,'y':100}
    def capture(self,rect,size): return Image.new('RGB',size,'white')
    def inject(self,event): self.calls.append(dict(event))
    def reset(self): self.resets+=1

class DesktopSafety(unittest.TestCase):
    def setUp(self):
        self.now=[100.0];self.native=Native()
        self.controller=DesktopController(self.native,clock=lambda:self.now[0],watchdog=False)
    def tearDown(self):self.controller.close()
    def take(self, actor='user-a', session='session-a', lease='lease-a'):
        return self.controller.handle('desktop_control',{'mode':'acquire','lease_id':lease},actor,session)
    def test_fresh_frame_sequence_and_expiration_bound_input(self):
        c=self.controller
        c.handle('desktop_view',{'display_id':'one','crop':{'x':.5,'y':0,'width':.5,'height':1}},'user-a','session-a')
        frame=c.frame('','session-a')
        with Image.open(io.BytesIO(base64.b64decode(frame['jpeg']))) as image:
            # The native adapter answers up to 4K; the frame never exceeds it.
            self.assertLessEqual(image.width,3840)
            self.assertLessEqual(image.height,2160)
        self.take()
        event={'seq':1,'kind':'down','button':'left','x':.5,'y':.5,
               'frame_id':frame['meta']['frame_id'],'view_revision':frame['meta']['view_revision']}
        c.input(event,'user-a','session-a','lease-a')
        c.input(event,'user-a','session-a','lease-a')
        self.assertEqual(len(self.native.calls),1,'replayed input is not reinjected')
        with self.assertRaisesRegex(DesktopError,'conflict'):
            c.input({**event,'x':.3},'user-a','session-a','lease-a')
        with self.assertRaisesRegex(DesktopError,'out_of_order'):
            c.input({**event,'seq':3},'user-a','session-a','lease-a')
        self.now[0]+=6.1
        c.input({**event,'seq':2},'user-a','session-a','lease-a')
        self.assertEqual(len(self.native.calls),2,'older frame with matching view_revision still accepts input')
        with self.assertRaisesRegex(DesktopError,'stale_frame'):
            c.input({**event,'seq':3,'view_revision':'wrong-rev'},'user-a','session-a','lease-a')
        c.input({'seq':3,'kind':'up','button':'left'},'user-a','session-a','lease-a')
        self.now[0]+=17
        c.expire()
        self.assertGreaterEqual(self.native.resets,1)
    def test_turbo_session_returns_a_jpeg_baseline_and_then_tiles(self):
        controller = self.controller
        info = controller.handle("desktop_info", {}, "user-a", "session-a")
        self.assertEqual(info["engine_modes"][:2], ["classic", "turbo_tiles"])
        args = {"engine_mode": "turbo_tiles", "patches": True, "max_width": 640, "max_height": 360}
        first = controller.handle("desktop_frame", args, "user-a", "session-a")
        self.assertEqual(first["meta"]["encoding"], "keyframe")
        self.assertTrue(base64.b64decode(first["jpeg"]).startswith(b"\xff\xd8"))

        def changed_capture(rect, size):
            image = Native.capture(self.native, rect, size)
            image.paste("red", (5, 5, 32, 32))
            return image

        self.native.capture = changed_capture
        self.now[0] += 0.6
        next_frame = controller.handle(
            "desktop_frame", {**args, "after_frame": first["meta"]["frame_id"]},
            "user-a", "session-a",
        )
        self.assertEqual(next_frame["meta"]["view_revision"], first["meta"]["view_revision"])
        self.assertEqual(next_frame["meta"]["encoding"], "tiles")
        self.assertEqual(len(base64.b64decode(next_frame["payload"])), next_frame["meta"]["payload_length"])

    def test_gpu_mode_requires_a_real_encoder_and_a_matching_decoder(self):
        image_sizes = []

        def encode(image):
            image_sizes.append(image.size)
            return b"frame", "avc1.4d4020", image.size

        controller = self.controller
        controller.video = SimpleNamespace(available=lambda: True, encode=encode)
        self.assertIn("gpu_video", controller.handle("desktop_info", {}, "user-a", "session-a")["engine_modes"])
        args = {"engine_mode": "gpu_video", "patches": True, "max_width": 640, "max_height": 360}
        no_decoder = controller.handle("desktop_frame", args, "user-a", "session-a")
        self.assertEqual(no_decoder["meta"]["engine"]["fallback_reason"], "client_cannot_decode")
        self.assertIn("jpeg", no_decoder)
        self.assertEqual(image_sizes, [])

        avc = {**args, "video": {"decoders": ["avc1.42E01E"]}}
        first = controller.handle("desktop_frame", avc, "user-a", "session-a")
        self.assertEqual(first["meta"]["codec_string"], "avc1.4d4020")
        self.assertTrue(first["meta"]["keyframe"])
        self.assertEqual(base64.b64decode(first["video"]), b"frame")
        resized = controller.handle(
            "desktop_frame", {**avc, "max_width": 960, "max_height": 540,
                              "after_frame": first["meta"]["frame_id"]}, "user-a", "session-a",
        )
        self.assertEqual(resized["meta"]["width"], 960)
        self.assertEqual(image_sizes, [(640, 360), (960, 540)])

        controller.video = SimpleNamespace(available=lambda: False, encode=lambda _image: None)
        self.assertNotIn("gpu_video", controller.handle("desktop_info", {}, "user-a", "session-a")["engine_modes"])
        self.now[0] += 0.6
        fallback = controller.handle(
            "desktop_frame", {**avc, "after_frame": resized["meta"]["frame_id"]}, "user-a", "session-a",
        )
        self.assertEqual(fallback["meta"]["engine"], {
            "requested": "gpu_video", "engine": "turbo_tiles", "fallback_reason": "encoder_side_not_ready",
        })
        self.assertIn("jpeg", fallback)

    def test_other_client_cannot_take_control_and_display_change_releases(self):
        c=self.controller;c.frame('','session-a');self.take()
        with self.assertRaisesRegex(DesktopError,'busy'):
            self.take('user-b','session-b','lease-b')
        original=self.native.displays
        self.native.displays=lambda: ([{**row,'width':row['width']-1} for row in original()[0]],'rev-2')
        self.now[0]+=.6
        c.frame('','session-a')
        self.assertGreaterEqual(self.native.resets,1)

class InputDesktopSafety(unittest.TestCase):
    @unittest.skipUnless(sys.platform == 'win32','Windows desktop query')
    def test_nondefault_or_unreadable_input_desktop_fails_closed(self):
        class Call:
            def __init__(self,callback):self.callback=callback
            def __call__(self,*args):return self.callback(*args)
        class User32:
            def __init__(self,name,available=True):
                self.OpenInputDesktop=Call(lambda *_: 1 if available else 0)
                def describe(_handle,_kind,buffer,_size,_needed):
                    buffer.value=name
                    return True
                self.GetUserObjectInformationW=Call(describe)
                self.CloseDesktop=Call(lambda *_:True)
        with patch('ctypes.WinDLL',return_value=User32('Default')):
            self.assertTrue(input_desktop_is_default())
        with patch('ctypes.WinDLL',return_value=User32('Winlogon')):
            self.assertFalse(input_desktop_is_default())
        with patch('ctypes.WinDLL',return_value=User32('',False)):
            self.assertFalse(input_desktop_is_default())

class IndependentWorkbenchControl(unittest.TestCase):
    def test_two_independent_workbenches_can_control_without_global_mutex(self):
        left = DesktopController(Native(), clock=lambda:100.0, watchdog=False)
        right = DesktopController(Native(), clock=lambda:100.0, watchdog=False)
        try:
            left.frame('', 'session-a')
            right.frame('', 'session-b')
            a = left.handle('desktop_control',
                            {'mode':'acquire','lease_id':'lease-a'},'user-a','session-a')
            b = right.handle('desktop_control',
                             {'mode':'acquire','lease_id':'lease-b'},'user-b','session-b')
            self.assertTrue(a['controlling'])
            self.assertTrue(b['controlling'])
            left.close()
            self.assertEqual(right.owner, ('user-b','session-b','lease-b'))
        finally:
            left.close()
            right.close()

class WorkerDispatch(unittest.TestCase):
    def test_control_routing_includes_close_and_acquire_release(self):
        self.assertTrue(is_control({'operation': 'desktop_control'}))
        self.assertTrue(is_control({'operation': 'desktop_close'}))
        self.assertFalse(is_control({'operation': 'desktop_input'}))
        self.assertFalse(is_control({'operation': 'desktop_capture'}))
        self.assertFalse(is_control({'operation': 'desktop_frame'}))

    def test_execute_with_slot_releases_on_error(self):
        slots = threading.BoundedSemaphore(1)
        def boom(_request):
            raise RuntimeError('boom')
        self.assertTrue(slots.acquire(blocking=False))
        with self.assertRaises(RuntimeError):
            _execute_with_slot(boom, {}, slots)
        # The slot is released in finally even when the task raises.
        self.assertTrue(slots.acquire(blocking=False))
        slots.release()

    def test_regular_backlog_is_bounded_with_busy_receipt(self):
        slots = threading.BoundedSemaphore(2)
        replies = []
        def reply(value):
            replies.append(value)
        self.assertTrue(_bounded_slot_or_reply({'id': 'a', 'operation': 'desktop_input'}, slots, reply))
        self.assertTrue(_bounded_slot_or_reply({'id': 'b', 'operation': 'desktop_input'}, slots, reply))
        self.assertFalse(_bounded_slot_or_reply({'id': 'c', 'operation': 'desktop_input'}, slots, reply))
        self.assertEqual(replies, [{'id': 'c', 'ok': False, 'error_code': 'desktop_worker_busy', 'status': 429}])


class HostErrorMapping(unittest.TestCase):
    def test_locked_desktop_maps_to_distinct_code(self):
        err = error_from_host_response({'ok': False, 'error_code': 'desktop_locked', 'status': 423})
        self.assertEqual(err.code, 'desktop_locked')
        self.assertEqual(err.status, 423)

    def test_unrecognized_host_failure_falls_back(self):
        for response in (
            {'ok': False},
            {'ok': False, 'error_code': 'desktop_secure_host_unavailable'},
            {'ok': False, 'error_code': 'desktop_locked'},
            {'ok': False, 'error_code': 'desktop_locked', 'status': '423'},
            {'ok': False, 'error_code': 'desktop_locked', 'status': 200},
        ):
            err = error_from_host_response(response)
            self.assertEqual(err.code, 'desktop_secure_host_unavailable')
            self.assertEqual(err.status, 503)


if __name__=='__main__':unittest.main()
# HASHI-Fingerprint: hfp_abc069499bf94b0f95735714f7c36745


class CaptureTierContract(unittest.TestCase):
    """A tier request is accepted; the frame it gets back is Classic."""

    def setUp(self):
        self.native = Native()
        self.controller = DesktopController(self.native, clock=lambda: 100.0, watchdog=False)

    def tearDown(self):
        self.controller.close()

    def test_a_capture_tier_is_accepted_and_answered_with_a_classic_frame(self):
        c = self.controller
        c.handle('desktop_view', {'display_id': 'one', 'crop': {'x': 0, 'y': 0, 'width': 1, 'height': 1}}, 'user-a', 'session-a')
        turbo = c.handle('desktop_frame', {'engine_mode': 'turbo_tiles'}, 'user-a', 'session-a')
        self.assertTrue(turbo.get('jpeg'), 'the operation still answers with a frame')
        self.assertNotEqual((turbo.get('meta') or {}).get('encoding'), 'tiles',
                            'this Worker captures whole JPEGs, so it can only answer Classic')
        with self.assertRaises(DesktopError) as refused:
            c.handle('desktop_frame', {'engine_mode': 'turbo_magic'}, 'user-a', 'session-a')
        self.assertEqual(refused.exception.code, 'desktop_invalid_fields')


if __name__ == '__main__':
    unittest.main()
