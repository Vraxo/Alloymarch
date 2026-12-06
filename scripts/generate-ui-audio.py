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

# Soft cursor tick: a small glassy blip, not an annoying beep.
buf = empty(0.075)
add_tone(buf, 0.0, 0.055, 1760, 1560, 0.22, 'triangle', attack=0.0015, release=0.03, overtone=0.12)
add_noise(buf, 0.0, 0.018, 0.05, lowpass=0.55, decay=12)
write('ui-hover.wav', normalize(buf, 0.55))

# Chunky tactile click: transient, low thock, tiny metal tick.
buf = empty(0.16)
add_noise(buf, 0.0, 0.028, 0.34, lowpass=0.5, decay=18, attack=0.0005)
add_tone(buf, 0.004, 0.105, 185, 108, 0.48, 'sine', attack=0.001, release=0.045, overtone=0.16)
add_tone(buf, 0.0, 0.026, 2550, 2250, 0.15, 'triangle', attack=0.0005, release=0.012)
write('ui-click.wav', normalize(buf, 0.72))

# Warm two-note confirmation bell.
buf = empty(0.52)
add_tone(buf, 0.0, 0.32, 523.25, 523.25, 0.24, 'sine', attack=0.002, release=0.26, overtone=0.22)
add_tone(buf, 0.085, 0.4, 783.99, 783.99, 0.23, 'sine', attack=0.003, release=0.34, overtone=0.18)
add_noise(buf, 0.0, 0.02, 0.08, lowpass=0.7, decay=16)
write('ui-confirm.wav', normalize(buf, 0.66))

# Quick low whoosh for back / cancel.
buf = empty(0.3)
add_noise(buf, 0.0, 0.25, 0.24, lowpass=0.12, decay=4.6, attack=0.01)
add_tone(buf, 0.02, 0.2, 430, 170, 0.22, 'sine', attack=0.008, release=0.12)
write('ui-back.wav', normalize(buf, 0.6))

# Dull double pulse for a rejected action.
buf = empty(0.42)
add_tone(buf, 0.0, 0.15, 220, 180, 0.25, 'square', attack=0.002, release=0.08, overtone=0.1)
add_tone(buf, 0.17, 0.16, 190, 150, 0.22, 'square', attack=0.002, release=0.08, overtone=0.1)
add_noise(buf, 0.0, 0.03, 0.04, lowpass=0.25, decay=10)
write('ui-error.wav', normalize(buf, 0.5))
