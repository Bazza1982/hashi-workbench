"""Single source of truth for remote-desktop key codes.

The browser sends KeyboardEvent.code values; contract.py validates them and
capture.py maps them to Windows virtual-key codes. Both read THIS table so the
client and the worker cannot drift apart: a code the browser sends but the
worker rejects fails the input queue and drops the control lease.
"""

# code -> (virtual-key, extended)
KEY_CODES = {
    **{f"Key{c}": (ord(c), False) for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"},
    **{f"Digit{d}": (ord(d), False) for d in "0123456789"},
    **{f"F{n}": (111 + n, False) for n in range(1, 13)},
    **{f"Numpad{d}": (96 + d, False) for d in range(10)},
    "Enter": (13, False),
    "Tab": (9, False),
    "Escape": (27, False),
    "Backspace": (8, False),
    "Delete": (46, True),
    "Space": (32, False),
    "ArrowUp": (38, True),
    "ArrowDown": (40, True),
    "ArrowLeft": (37, True),
    "ArrowRight": (39, True),
    "Home": (36, True),
    "End": (35, True),
    "PageUp": (33, True),
    "PageDown": (34, True),
    "Insert": (45, True),
    "ShiftLeft": (160, False),
    "ShiftRight": (161, False),
    "ControlLeft": (162, False),
    "ControlRight": (163, True),
    "AltLeft": (164, False),
    "AltRight": (165, True),
    "MetaLeft": (91, True),
    "MetaRight": (92, True),
    "Minus": (189, False),
    "Equal": (187, False),
    "BracketLeft": (219, False),
    "BracketRight": (221, False),
    "Backslash": (220, False),
    "Semicolon": (186, False),
    "Quote": (222, False),
    "Comma": (188, False),
    "Period": (190, False),
    "Slash": (191, False),
    "Backquote": (192, False),
    "NumpadAdd": (107, False),
    "NumpadSubtract": (109, False),
    "NumpadMultiply": (106, False),
    "NumpadDivide": (111, True),
    "NumpadDecimal": (110, False),
    "NumpadEnter": (13, True),
}


def is_desktop_key(code):
    return isinstance(code, str) and code in KEY_CODES


def vk_for(code):
    return KEY_CODES[code]