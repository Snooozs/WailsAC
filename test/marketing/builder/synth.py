"""Music and sound effects, generated from scratch (no third-party audio, no licence questions).

Everything is mono or stereo float32 at SR. Every sound starts with a 3 ms fade-in, because a hard
start at t = 0 slips past the limiter (VIDEO-SCHNITT.md, section 8).
"""
import numpy as np

SR = 48000
FADE_IN = int(0.003 * SR)


def _fade_in(x):
    n = min(FADE_IN, len(x))
    x[:n] *= np.linspace(0.0, 1.0, n, dtype=np.float32)
    return x


def _t(seconds):
    return np.arange(int(seconds * SR), dtype=np.float32) / SR


def _env(n, decay):
    return np.exp(-np.arange(n, dtype=np.float32) / (decay * SR))


def _lowpass_fast(x, cutoff, passes=2):
    # Repeated moving average instead of a real IIR: close enough for pads and noise colouring.
    width = max(1, int(SR / cutoff / 2))
    kernel = np.ones(width, dtype=np.float32) / width
    for _ in range(passes):
        x = np.convolve(x, kernel, mode="same")
    return x.astype(np.float32)


def _noise(n, seed):
    return np.random.default_rng(abs(seed)).standard_normal(n).astype(np.float32)


# ---------------------------------------------------------------- drums and instruments

def kick():
    t = _t(0.42)
    freq = 45 + 85 * np.exp(-t / 0.045)
    phase = 2 * np.pi * np.cumsum(freq) / SR
    body = np.sin(phase) * _env(len(t), 0.16)
    click = _noise(len(t), 1) * _env(len(t), 0.002) * 0.3
    return _fade_in(np.tanh(1.8 * (body + click)).astype(np.float32) * 0.9)


def hat(seed, open_=False):
    n = int((0.18 if open_ else 0.05) * SR)
    x = np.diff(_noise(n + 1, seed))
    return _fade_in(x * _env(n, 0.05 if open_ else 0.012) * 0.18)


def clap(seed):
    n = int(0.3 * SR)
    noise = _lowpass_fast(np.diff(_noise(n + 1, seed)), 3000, 1)
    env = _env(n, 0.07)
    for k in (0.0, 0.011, 0.022):
        s = int(k * SR)
        env[s:s + 200] += 0.6
    tone = np.sin(2 * np.pi * 185 * _t(0.3)) * _env(n, 0.04) * 0.3
    return _fade_in((noise * env * 0.45 + tone).astype(np.float32))


def cowbell(freq, seed):
    t = _t(0.28)
    x = np.sign(np.sin(2 * np.pi * freq * t)) + np.sign(np.sin(2 * np.pi * freq * 1.48 * t))
    x = _lowpass_fast(x.astype(np.float32), 2600, 1)
    return _fade_in(x * _env(len(t), 0.07) * 0.09)


def sub(freq, seconds):
    t = _t(seconds)
    x = np.sin(2 * np.pi * freq * t) + 0.25 * np.sin(4 * np.pi * freq * t)
    env = np.minimum(1.0, t / 0.01) * np.minimum(1.0, (seconds - t) / 0.05)
    return _fade_in(np.tanh(1.4 * x).astype(np.float32) * env.astype(np.float32) * 0.42)


def pad(freqs, seconds, seed):
    t = _t(seconds)
    x = np.zeros_like(t)
    rng = np.random.default_rng(abs(seed))
    for f in freqs:
        for detune in (-0.12, 0.0, 0.12):
            ph = rng.uniform(0, 1)
            x += 2 * (((f * (1 + detune / 100)) * t + ph) % 1.0) - 1
    x = _lowpass_fast(x / (len(freqs) * 3), 900, 3)
    env = np.minimum(1.0, t / 0.4) * np.minimum(1.0, (seconds - t) / 0.4)
    return _fade_in((x * env * 0.16).astype(np.float32))


def _place(buf, sound, at, gain=1.0, pan=0.0):
    s = int(at * SR)
    if s >= buf.shape[0] or s < 0:
        return
    e = min(buf.shape[0], s + len(sound))
    part = sound[: e - s] * gain
    left = np.cos((pan + 1) * np.pi / 4)
    right = np.sin((pan + 1) * np.pi / 4)
    buf[s:e, 0] += part * left * 1.414
    buf[s:e, 1] += part * right * 1.414


NOTE = {"A1": 55.0, "F1": 43.65, "C2": 65.41, "G1": 49.0, "E2": 82.41, "D2": 73.42,
        "A4": 440.0, "C5": 523.25, "D5": 587.33, "E5": 659.25, "G5": 783.99, "A5": 880.0}


def music(seconds, style="phonk", bpm=128, key=0, seed=7):
    """Returns stereo music plus the kick times (used for the background pulse and ducking)."""
    beat = 60.0 / bpm
    bar = 4 * beat
    shift = 2 ** (key / 12)
    buf = np.zeros((int(seconds * SR) + SR, 2), dtype=np.float32)
    progression = [("A1", (220.0, 261.63, 329.63)), ("F1", (174.61, 220.0, 261.63)),
                   ("C2", (196.0, 261.63, 329.63)), ("G1", (196.0, 246.94, 293.66))]
    riff = ["A5", None, "E5", "G5", None, "E5", "D5", None, "C5", None, "D5", "E5", None, "C5", "A4", None]
    k = kick()
    kicks = []
    bars = int(seconds / bar) + 1
    for b in range(bars):
        t0 = b * bar
        root, chord = progression[b % 4]
        _place(buf, pad([f * shift for f in chord], bar + 0.4, seed + b), t0, 1.0)
        intro = b == 0
        for i in range(4):
            bt = t0 + i * beat
            if not intro or i >= 2:
                _place(buf, k, bt, 1.0)
                kicks.append(bt)
            if i in (1, 3) and not intro:
                _place(buf, clap(seed + b * 4 + i), bt, 0.8)
            # sub on every beat, short gap for the kick
            _place(buf, sub(NOTE[root] * shift, beat * 0.9), bt + 0.02, 0.9 if not intro else 0.5)
        for s in range(8):
            _place(buf, hat(seed + b * 8 + s, open_=(s % 4 == 2)), t0 + s * beat / 2,
                   0.9 if s % 2 else 0.5, pan=0.35 if s % 2 else -0.35)
        if style == "phonk" and b >= 1:
            for s, note in enumerate(riff):
                if note:
                    _place(buf, cowbell(NOTE[note] * shift, seed + b * 16 + s), t0 + s * beat / 4,
                           1.0, pan=-0.15)
    buf = buf[: int(seconds * SR)]
    # sidechain pump from the kick
    pump = np.ones(len(buf), dtype=np.float32)
    shape = 1 - 0.55 * _env(int(beat * SR), 0.09)
    for kt in kicks:
        s = int(kt * SR)
        e = min(len(pump), s + len(shape))
        if s < len(pump):
            pump[s:e] = np.minimum(pump[s:e], shape[: e - s])
    # the kick itself should not pump, so re-add a clean kick layer
    music_bus = buf * pump[:, None]
    return music_bus, kicks


# ---------------------------------------------------------------- effects

def impact(seed=11):
    t = _t(1.2)
    freq = 38 + 60 * np.exp(-t / 0.08)
    body = np.sin(2 * np.pi * np.cumsum(freq) / SR) * _env(len(t), 0.35)
    crack = _lowpass_fast(_noise(len(t), seed), 1800, 1) * _env(len(t), 0.06) * 0.6
    return _fade_in(np.tanh(1.6 * (body + crack)).astype(np.float32) * 0.8)


def boom(seed=12):
    t = _t(1.6)
    freq = 30 + 45 * np.exp(-t / 0.12)
    body = np.sin(2 * np.pi * np.cumsum(freq) / SR) * _env(len(t), 0.5)
    rumble = _lowpass_fast(_noise(len(t), seed), 300, 2) * _env(len(t), 0.4) * 1.5
    return _fade_in(np.tanh(2.0 * (body + rumble)).astype(np.float32) * 0.8)


def whoosh(seconds=0.45, rising=True, seed=13):
    n = int(seconds * SR)
    x = _noise(n, seed)
    out = np.zeros(n, dtype=np.float32)
    steps = 12
    for i in range(steps):
        frac = i / (steps - 1)
        cut = 400 + 5000 * (frac if rising else 1 - frac)
        s, e = i * n // steps, (i + 1) * n // steps
        seg = _lowpass_fast(x[max(0, s - 400):e], cut, 1)[-(e - s):]
        out[s:e] = seg
    env = np.sin(np.linspace(0, np.pi, n)) ** 1.5
    return _fade_in((out * env * 0.5).astype(np.float32))


def glitch(seed=14):
    rng = np.random.default_rng(abs(seed))
    n = int(0.22 * SR)
    out = np.zeros(n, dtype=np.float32)
    pos = 0
    while pos < n:
        length = int(rng.uniform(0.008, 0.03) * SR)
        f = rng.choice([180, 420, 900, 1600, 2400])
        t = np.arange(length) / SR
        seg = np.sign(np.sin(2 * np.pi * f * t)) * rng.uniform(0.1, 0.3)
        out[pos:pos + length] = seg[: max(0, min(length, n - pos))]
        pos += length + int(rng.uniform(0, 0.01) * SR)
    out = np.round(out * 8) / 8
    return _fade_in(out.astype(np.float32) * 0.6)


def riser(seconds=1.6, seed=15):
    t = _t(seconds)
    freq = 200 + 1600 * (t / seconds) ** 2
    tone = np.sin(2 * np.pi * np.cumsum(freq) / SR) * 0.25
    noise = np.diff(_noise(len(t) + 1, seed)) * 0.3
    env = (t / seconds) ** 2
    return _fade_in(((tone + noise) * env * 0.45).astype(np.float32))


def ding():
    t = _t(1.0)
    x = (np.sin(2 * np.pi * 1318.5 * t) + 0.5 * np.sin(2 * np.pi * 2637 * t)) * _env(len(t), 0.25)
    return _fade_in(x.astype(np.float32) * 0.22)


def click():
    t = _t(0.06)
    x = np.sin(2 * np.pi * 2200 * t) * _env(len(t), 0.006) + _noise(len(t), 3) * _env(len(t), 0.003) * 0.3
    return _fade_in(x.astype(np.float32) * 0.35)


def tick():
    t = _t(0.09)
    x = (np.sin(2 * np.pi * 3100 * t) * _env(len(t), 0.004) + np.sin(2 * np.pi * 1450 * t) * _env(len(t), 0.012)
         + _noise(len(t), 4) * _env(len(t), 0.002) * 0.4)
    return _fade_in(x.astype(np.float32) * 0.45)


def honk():
    """A clown horn: two short, buzzy, nasal squeezes with a falling pitch."""
    def blast(f0, f1, seconds):
        t = _t(seconds)
        freq = np.linspace(f0, f1, len(t), dtype=np.float32)
        phase = 2 * np.pi * np.cumsum(freq) / SR
        wave = 0.45 * np.sign(np.sin(phase)) + 0.3 * np.sin(phase) + 0.25 * np.sin(2 * phase)
        return (wave * np.minimum(1.0, t / 0.012) * np.exp(-t / 0.14)).astype(np.float32)
    a, b = blast(390, 300, 0.24), blast(480, 360, 0.34)
    out = np.zeros(int(0.7 * SR), dtype=np.float32)
    out[:len(a)] += a
    start = int(0.18 * SR)
    out[start:start + len(b)] += b
    return _fade_in(out * 0.5)


SFX = {"impact": impact, "boom": boom, "whoosh": whoosh, "glitch": glitch, "riser": riser,
       "ding": ding, "click": click, "tick": tick, "honk": honk}
