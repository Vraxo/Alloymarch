"""Regenerate the CC0 UI cues in public/audio.

Usage: python3 scripts/generate-ui-audio.py

The cues are deterministic mono 16-bit 44.1 kHz WAV files. They are intentionally
small so they can ship in the repository; no external sample library is needed.
"""

import math, random, struct, wave
from pathlib import Path

SR = 44100
OUT = Path('public/audio')
rng = random.Random(0xA1107)

def empty(seconds):
    return [0.0] * int(SR * seconds)

def add_tone(buf, start, dur, f0, f1, amp, shape='sine', attack=0.003, release=0.08, overtone=0.0):
    n = int(SR * dur)
    i0 = int(start * SR)
    phase = 0.0
    for i in range(n):
        t = i / n
        f = f0 * ((f1 / f0) ** t) if f0 > 0 and f1 > 0 else f0
        phase += 2 * math.pi * f / SR
        if shape == 'sine':
            v = math.sin(phase)
        elif shape == 'triangle':
            v = 2 / math.pi * math.asin(math.sin(phase))
        elif shape == 'square':
            v = 1.0 if math.sin(phase) >= 0 else -1.0
        elif shape == 'saw':
            v = ((phase / (2 * math.pi)) % 1.0) * 2 - 1
        else:
            v = math.sin(phase)
        if overtone:
            v += overtone * math.sin(phase * 2.01) + overtone * 0.35 * math.sin(phase * 3.98)
        # Smooth attack/release envelope.
        a = max(1, int(attack * SR))
        r = max(1, int(release * SR))
        env = 1.0
        if i < a:
            env = i / a
        elif i > n - r:
            env = max(0.0, (n - i) / r)
        # Exponential body decay keeps hits tight.
        env *= math.exp(-3.1 * t)
        idx = i0 + i
        if 0 <= idx < len(buf):
            buf[idx] += v * amp * env

def add_noise(buf, start, dur, amp, lowpass=0.35, decay=4.0, attack=0.001):
    n = int(SR * dur)
    i0 = int(start * SR)
    lp = 0.0
    for i in range(n):
        t = i / n
        lp += (rng.uniform(-1, 1) - lp) * lowpass
        a = max(1, int(attack * SR))
        env = min(1.0, i / a) * math.exp(-decay * t)
        idx = i0 + i
        if 0 <= idx < len(buf):
            buf[idx] += lp * amp * env

def add_band_noise(buf, start, dur, amp, low=0.08, high=0.5, decay=10.0, attack=0.0005):
    """A narrow noise band: the short hiss of a field radio or a venting valve."""
    n = int(SR * dur)
    i0 = int(start * SR)
    lp = 0.0
    hp = 0.0
    for i in range(n):
        t = i / n
        white = rng.uniform(-1, 1)
        lp += (white - lp) * high
        hp += (lp - hp) * low
        a = max(1, int(attack * SR))
        env = min(1.0, i / a) * math.exp(-decay * t)
        idx = i0 + i
        if 0 <= idx < len(buf):
            buf[idx] += (lp - hp) * amp * env

def normalize(buf, peak=0.9):
    high = max(1e-9, max(abs(v) for v in buf))
    gain = peak / high
    return [v * gain for v in buf]

def write(name, buf):
    # 2 ms de-click at both ends.
    fade = int(0.002 * SR)
    for i in range(min(fade, len(buf))):
        buf[i] *= i / fade
        buf[-1 - i] *= i / fade
    data = b''.join(struct.pack('<h', int(max(-1, min(1, v)) * 32767)) for v in buf)
    with wave.open(str(OUT / name), 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data)
    print(name, len(buf) / SR, 's', (OUT / name).stat().st_size, 'bytes')

# Battlefield control click: a short rifle-bolt crack, a low chassis thud and
# a tiny radio squelch. The noise transient does the work; there is no musical
# pitch, so it sits under the industrial soundtrack.
buf = empty(0.16)
add_band_noise(buf, 0.0, 0.028, 0.12, low=0.09, high=0.72, decay=28, attack=0.0002)
add_noise(buf, 0.0, 0.032, 0.38, lowpass=0.18, decay=30, attack=0.0003)
add_tone(buf, 0.002, 0.11, 164, 86, 0.58, 'sine', attack=0.0008, release=0.04, overtone=0.12)
add_tone(buf, 0.0, 0.012, 64, 48, 0.32, 'sine', attack=0.0005, release=0.008)
add_noise(buf, 0.0, 0.012, 0.16, lowpass=0.92, decay=38, attack=0.0002)
add_tone(buf, 0.0, 0.018, 2380, 1980, 0.09, 'triangle', attack=0.0004, release=0.01)
add_band_noise(buf, 0.07, 0.04, 0.035, low=0.12, high=0.42, decay=12, attack=0.002)
write('ui-click.wav', normalize(buf, 0.8))

# Heavy deployment clamp: a radio acknowledgement, two low locking hits and a
# short servo settling whine. More weight, less toy-robot.
buf = empty(0.52)
add_band_noise(buf, 0.0, 0.035, 0.05, low=0.1, high=0.45, decay=16, attack=0.001)
add_noise(buf, 0.018, 0.06, 0.34, lowpass=0.14, decay=16, attack=0.0005)
add_tone(buf, 0.018, 0.22, 112, 48, 0.62, 'sine', attack=0.001, release=0.1, overtone=0.14)
add_tone(buf, 0.018, 0.12, 52, 36, 0.3, 'sine', attack=0.001, release=0.06)
add_noise(buf, 0.11, 0.025, 0.2, lowpass=0.58, decay=25, attack=0.0004)
add_tone(buf, 0.115, 0.1, 178, 88, 0.3, 'sine', attack=0.001, release=0.05, overtone=0.09)
add_tone(buf, 0.018, 0.02, 1720, 1420, 0.075, 'triangle', attack=0.0004, release=0.01)
add_tone(buf, 0.115, 0.026, 2240, 1760, 0.06, 'triangle', attack=0.0004, release=0.012)
add_tone(buf, 0.22, 0.24, 250, 118, 0.055, 'saw', attack=0.01, release=0.12)
add_noise(buf, 0.23, 0.19, 0.11, lowpass=0.045, decay=6.2, attack=0.02)
write('ui-confirm.wav', normalize(buf, 0.74))

# Pneumatic release: the pressure dumps before the latch knocks back.
buf = empty(0.28)
add_band_noise(buf, 0.0, 0.03, 0.045, low=0.12, high=0.5, decay=18, attack=0.001)
add_noise(buf, 0.008, 0.18, 0.24, lowpass=0.085, decay=6.8, attack=0.004)
add_tone(buf, 0.02, 0.15, 196, 92, 0.32, 'sine', attack=0.002, release=0.07, overtone=0.09)
add_tone(buf, 0.02, 0.08, 52, 38, 0.18, 'sine', attack=0.002, release=0.04)
add_noise(buf, 0.07, 0.024, 0.14, lowpass=0.7, decay=25, attack=0.0004)
add_tone(buf, 0.07, 0.02, 1380, 1120, 0.06, 'triangle', attack=0.0004, release=0.01)
add_band_noise(buf, 0.19, 0.06, 0.028, low=0.1, high=0.38, decay=8, attack=0.004)
write('ui-back.wav', normalize(buf, 0.62))

# Klaxon reject: three descending low pulses with a radio-static lead-in.
buf = empty(0.5)
add_band_noise(buf, 0.0, 0.028, 0.045, low=0.14, high=0.55, decay=20, attack=0.0005)
add_tone(buf, 0.015, 0.12, 142, 112, 0.25, 'saw', attack=0.002, release=0.04, overtone=0.22)
add_tone(buf, 0.015, 0.14, 58, 48, 0.16, 'sine', attack=0.002, release=0.05)
add_tone(buf, 0.17, 0.12, 126, 99, 0.23, 'saw', attack=0.002, release=0.04, overtone=0.22)
add_tone(buf, 0.325, 0.14, 110, 86, 0.2, 'saw', attack=0.002, release=0.05, overtone=0.22)
add_noise(buf, 0.0, 0.026, 0.05, lowpass=0.28, decay=13, attack=0.0005)
add_noise(buf, 0.17, 0.026, 0.045, lowpass=0.28, decay=13, attack=0.0005)
add_noise(buf, 0.325, 0.03, 0.04, lowpass=0.28, decay=12, attack=0.0005)
write('ui-error.wav', normalize(buf, 0.58))
