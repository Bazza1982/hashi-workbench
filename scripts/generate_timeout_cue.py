#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Barry Li
# SPDX-License-Identifier: AGPL-3.0-only
'''Generate Workbench's timeout cue without external recordings.'''

import math
from pathlib import Path
import struct
import wave

RATE = 24000
DESTINATION = (
    Path(__file__).resolve().parents[1]
    / 'electron/desktop/browser/assets/voice/wake-timeout-cue.wav'
)


def main():
    samples = []
    for frequency, count in ((620, 3600), (0, 1200), (440, 4800)):
        for i in range(count):
            ramp = min(1, i / 240, (count - 1 - i) / 480)
            tone = math.sin(math.tau * frequency * i / RATE)
            samples.append(round(8500 * ramp * tone))
    DESTINATION.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(DESTINATION), 'wb') as audio:
        audio.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        audio.writeframes(struct.pack(f'<{len(samples)}h', *samples))


if __name__ == '__main__':
    main()
