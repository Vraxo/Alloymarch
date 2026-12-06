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

# Mechanical latch click: low body thud with a short metallic tick. No clean
# musical pitch, so it sits under the industrial battlefield palette.
buf = empty(0.14)
add_noise(buf, 0.0, 0.03, 0.34, lowpass=0.22, decay=28, attack=0.0004)
add_tone(buf, 0.002, 0.1, 176, 94, 0.5, 'sine', attack=0.0008, release=0.04, overtone=0.1)
add_noise(buf, 0.0, 0.014, 0.14, lowpass=0.9, decay=36, attack=0.0003)
add_tone(buf, 0.0, 0.018, 2380, 2050, 0.1, 'triangle', attack=0.0004, release=0.01)
add_tone(buf, 0.004, 0.024, 1320, 1180, 0.055, 'triangle', attack=0.0004, release=0.012)
write('ui-click.wav', normalize(buf, 0.78))

# Heavy deployment clamp: two low mechanical hits and a short settling rumble.
buf = empty(0.46)
add_noise(buf, 0.0, 0.05, 0.3, lowpass=0.16, decay=17, attack=0.0005)
add_tone(buf, 0.0, 0.18, 124, 60, 0.56, 'sine', attack=0.001, release=0.09, overtone=0.12)
add_noise(buf, 0.085, 0.022, 0.18, lowpass=0.62, decay=26, attack=0.0004)
add_tone(buf, 0.09, 0.09, 186, 98, 0.28, 'sine', attack=0.001, release=0.05, overtone=0.08)
add_tone(buf, 0.0, 0.022, 1860, 1600, 0.09, 'triangle', attack=0.0004, release=0.01)
add_tone(buf, 0.09, 0.028, 2420, 1980, 0.07, 'triangle', attack=0.0004, release=0.012)
add_noise(buf, 0.2, 0.16, 0.12, lowpass=0.055, decay=6.5, attack=0.02)
write('ui-confirm.wav', normalize(buf, 0.72))

# Pneumatic latch release for back / cancel.
buf = empty(0.24)
add_noise(buf, 0.0, 0.16, 0.22, lowpass=0.1, decay=7, attack=0.004)
add_tone(buf, 0.008, 0.13, 214, 102, 0.3, 'sine', attack=0.002, release=0.06, overtone=0.08)
add_noise(buf, 0.055, 0.022, 0.12, lowpass=0.74, decay=27, attack=0.0004)
add_tone(buf, 0.055, 0.02, 1420, 1180, 0.065, 'triangle', attack=0.0004, release=0.01)
write('ui-back.wav', normalize(buf, 0.6))

# Low double buzz for a rejected order, matching the battlefield alarms rather
# than a bright error beep.
buf = empty(0.38)
add_tone(buf, 0.0, 0.12, 132, 108, 0.23, 'saw', attack=0.002, release=0.04, overtone=0.2)
add_tone(buf, 0.16, 0.13, 114, 92, 0.21, 'saw', attack=0.002, release=0.05, overtone=0.2)
add_noise(buf, 0.0, 0.025, 0.05, lowpass=0.3, decay=13, attack=0.0005)
add_noise(buf, 0.16, 0.025, 0.045, lowpass=0.3, decay=13, attack=0.0005)
write('ui-error.wav', normalize(buf, 0.56))
