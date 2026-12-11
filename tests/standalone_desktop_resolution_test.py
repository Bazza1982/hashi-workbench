import pytest

from standalone_desktop.capture import fit_size
from standalone_desktop.contract import DesktopError, view_options


def test_a_2k_preset_is_inside_the_native_ceiling():
    chosen = view_options({"display_id": "d1", "max_width": 2560, "max_height": 1440})
    assert (chosen["max_width"], chosen["max_height"]) == (2560, 1440)
    with pytest.raises(DesktopError):
        view_options({"display_id": "d1", "max_width": 4000, "max_height": 2160})


def test_a_size_preset_caps_the_picture_and_requires_both_bounds():
    chosen = view_options({"display_id": "d1", "max_width": 1280, "max_height": 720})
    assert (chosen["max_width"], chosen["max_height"]) == (1280, 720)
    # No preset means the capture keeps its own default ceiling.
    assert "max_width" not in view_options({"display_id": "d1"})
    for bad in (
        {"display_id": "d1", "max_width": 1280},
        {"display_id": "d1", "max_height": 720},
        {"display_id": "d1", "max_width": 100, "max_height": 720},
        {"display_id": "d1", "max_width": 1280, "max_height": 5000},
        {"display_id": "d1", "max_width": "1280", "max_height": 720},
    ):
        with pytest.raises(DesktopError):
            view_options(bad)


def test_fit_size_honours_the_ceiling_and_stays_inside_the_native_limit():
    assert fit_size(1920, 1080, maximum=(1600, 900)) == (1600, 900)
    assert fit_size(800, 600, maximum=(1600, 900)) == (800, 600)
    # A caller cannot ask for more pixels than the adapter can capture.
    assert fit_size(1920, 1080, maximum=(9999, 9999)) == (1920, 1080)
    # The native adapter now answers a 4K desktop; nothing may ask for more.
    assert fit_size(3840, 2160, maximum=(9999, 9999)) == (3840, 2160)
    wide = fit_size(6000, 4000, maximum=(9999, 9999))
    assert wide[0] <= 3840 and wide[1] <= 2160, wide
    assert wide[1] == 2160, wide
    assert fit_size(1920, 1080, True) == (1280, 720)


def test_the_frame_path_uses_the_shared_bounds_helper():
    """The frame handler must import the bounds helper, not re-declare a ceiling.

    A missing import turned every sized frame request into a NameError instead
    of a picture, and the old 1600x900 ceiling refused a real 1080p capture.
    """
    import standalone_desktop.session as session

    assert callable(session.integer)
    assert session.integer(1920, 320, 3840) == 1920
    assert session.integer(1080, 240, 2160) == 1080
    with pytest.raises(DesktopError):
        session.integer(4000, 320, 3840)
    with pytest.raises(DesktopError):
        session.integer("1920", 320, 3840)
