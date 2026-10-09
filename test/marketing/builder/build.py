"""Wails Shorts builder (1080x1920, 30 fps), no mascot, no CapCut.

    py build.py support_reviews --preview      Windows voice, fast encode, for checking layout/timing
    py build.py support_reviews --dry          print caption blocks + scene timing, write stills
    py build.py support_reviews                ElevenLabs voice (one cached generation), final render

Rules this follows are in ../VIDEO-SCHNITT.md. Video content lives in videos/<name>.py.
"""
import argparse
import importlib
import math
import multiprocessing as mp
import re
import subprocess
import sys
import time
from pathlib import Path

import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

import synth
import voice

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
VIDEOS_ROOT = Path.home() / "Videos" / "Wails"
WORK = VIDEOS_ROOT / "_builder"
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

W, H, FPS = 1080, 1920, 30
BOX = (40, 250, 1040, 1150)
BOX_W, BOX_H = BOX[2] - BOX[0], BOX[3] - BOX[1]
CAPTION_Y = 1390
SLAM_Y = 1170
VOICE_DELAY = 0.35
TAIL = 2.4
XF = 0.35

RED = (255, 38, 38)
GREEN = (53, 224, 122)
WHITE = (255, 255, 255)
FONTS = Path("C:/Windows/Fonts")
_font_cache = {}


def font(name, size):
    key = (name, size)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(str(FONTS / name), size)
    return _font_cache[key]


def ease_out(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


# ------------------------------------------------------------------ tokens and captions

FUNCTION_WORDS = {"A", "AN", "THE", "AND", "OR", "OF", "TO", "FOR", "WITH", "IN", "ON", "YOUR",
                  "OUR", "IS", "AT", "BY", "BUT", "WHEN", "ARE", "YOU"}


def clean(word):
    return re.sub(r"[.,!?;:\"]", "", word).replace("'", "\u2019").upper()


def build_tokens(spec, starts):
    words = voice.script_words(spec.SCRIPT)
    raw = []
    for w, s, e in words:
        st, en = starts[s]
        raw.append({"spoken": w, "text": clean(w), "start": st + VOICE_DELAY, "end": en + VOICE_DELAY,
                    "punct": w[-1] if w[-1] in ".,!?" else ""})
    tokens = []
    i = 0
    while i < len(raw):
        for seq, display in spec.MERGE:
            n = len(seq)
            if [t["text"] for t in raw[i:i + n]] == [x.upper() for x in seq]:
                tokens.append({"text": display, "start": raw[i]["start"], "end": raw[i + n - 1]["end"],
                               "punct": raw[i + n - 1]["punct"]})
                i += n
                break
        else:
            tokens.append(dict(raw[i]))
            i += 1
    for a, b in zip(tokens, tokens[1:]):
        a["gap"] = b["start"] - a["end"]
    tokens[-1]["gap"] = 1.0
    return tokens


def _fits(part):
    return len(part) <= 3 and len(" ".join(t["text"] for t in part)) <= 18


def _split(part):
    if _fits(part):
        return [part]
    best, best_score = 1, -1e9
    for i in range(1, len(part)):
        left, right = part[:i], part[i:]
        score = part[i - 1]["gap"] + (0.6 if part[i - 1]["punct"] == "," else 0.0)
        if left[-1]["text"] in FUNCTION_WORDS:
            score -= 1.0
        for side in (left, right):
            if len(side) == 1 and len(side[0]["text"]) <= 3:
                score -= 0.4
        score -= 0.02 * abs(len(left) - len(right))
        if score > best_score:
            best, best_score = i, score
    return _split(part[:best]) + _split(part[best:])


def caption_blocks(tokens):
    blocks, current = [], []
    for t in tokens:
        current.append(t)
        if t["punct"] and t["punct"] in ".!?":
            blocks += _split(current)
            current = []
    if current:
        blocks += _split(current)
    out = []
    for i, b in enumerate(blocks):
        end = blocks[i + 1][0]["start"] if i + 1 < len(blocks) else b[-1]["end"] + TAIL
        if i + 1 < len(blocks) and end - b[-1]["end"] > 0.6:
            end = b[-1]["end"] + 0.35
        out.append({"tokens": b, "start": b[0]["start"], "end": end})
    return out


def anchor_time(tokens, word, n=1):
    seen = 0
    for t in tokens:
        if t["text"] == word:
            seen += 1
            if seen == n:
                return t["start"]
    raise SystemExit(f"anchor {word!r} #{n} not found in script")


# ------------------------------------------------------------------ static layers

def load_background():
    # flipped so the logo lettering sits behind the B-roll box instead of peeking out under it
    src = Image.open(REPO / "Logos" / "wails_logo_v1.png").convert("RGB").transpose(Image.FLIP_TOP_BOTTOM)
    src = src.resize((2150, 2150), Image.LANCZOS)
    # softened first: the thin grid lines shimmer under sub-pixel movement otherwise
    src = src.filter(ImageFilter.GaussianBlur(3))
    arr = np.asarray(src).astype(np.float32)
    return Image.fromarray(np.clip(arr * 0.30, 0, 255).astype(np.uint8))


def header_layer():
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    logo = Image.open(REPO / "Logos" / "wails_logo_transparent_weie_schrift.png").convert("RGBA")
    logo = logo.crop(logo.getbbox())
    logo.thumbnail((150, 110), Image.LANCZOS)
    f = font("impact.ttf", 76)
    d = ImageDraw.Draw(layer)
    w1 = d.textlength("WAILS ", font=f)
    w2 = d.textlength("ANTICHEAT", font=f)
    total = logo.width + 18 + w1 + w2
    x = (W - total) / 2
    layer.alpha_composite(logo, (int(x), 150 - logo.height // 2 - 20))
    tx = x + logo.width + 18
    d.text((tx, 92), "WAILS ", font=f, fill=WHITE, stroke_width=4, stroke_fill=(0, 0, 0))
    d.text((tx + w1, 92), "ANTICHEAT", font=f, fill=RED, stroke_width=4, stroke_fill=(0, 0, 0))
    return layer


def box_frame_layer(border):
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x0, y0, x1, y1 = BOX
    for i, a in enumerate((50, 90, 140)):
        d.rectangle((x0 - 6 + 2 * i, y0 - 6 + 2 * i, x1 + 6 - 2 * i, y1 + 6 - 2 * i), outline=border + (a,), width=2)
    d.rectangle((x0 - 1, y0 - 1, x1, y1), outline=border + (255,), width=4)
    return layer


# ------------------------------------------------------------------ captions and slams

def render_caption(block, t):
    toks = block["tokens"]
    size = 124
    f = font("impact.ttf", size)
    words = [tk["text"] for tk in toks]
    d0 = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    space = d0.textlength(" ", font=f)
    widths = [d0.textlength(w, font=f) for w in words]
    total = sum(widths) + space * (len(words) - 1)
    while total > 1000 and size > 70:
        size -= 6
        f = font("impact.ttf", size)
        space = d0.textlength(" ", font=f)
        widths = [d0.textlength(w, font=f) for w in words]
        total = sum(widths) + space * (len(words) - 1)
    layer = Image.new("RGBA", (W, 260), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    appear = ease_out((t - block["start"]) / 0.08)
    alpha = int(255 * appear)
    x = (W - total) / 2
    y = 130 - size * 0.6
    for i, (w, tk) in enumerate(zip(words, toks)):
        nxt = toks[i + 1]["start"] if i + 1 < len(toks) else block["end"]
        fade_in = min(1.0, max(0.0, (t - tk["start"]) / 0.07))
        fade_out = min(1.0, max(0.0, (t - nxt) / 0.07)) if i + 1 < len(toks) else 0.0
        a = fade_in * (1 - fade_out)
        target = GREEN if tk.get("good") else RED
        col = tuple(int(WHITE[c] + (target[c] - WHITE[c]) * a) for c in range(3))
        d.text((x + 6, y + 8), w, font=f, fill=(0, 0, 0, int(alpha * 0.55)))
        d.text((x, y), w, font=f, fill=col + (alpha,), stroke_width=8, stroke_fill=(0, 0, 0, alpha))
        x += widths[i] + space
    return layer


def render_slam(text, color, age):
    f = font("impact.ttf", 168)
    d0 = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    tw = d0.textlength(text, font=f)
    img = Image.new("RGBA", (int(tw) + 80, 260), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.text((48, 40), text, font=f, fill=(0, 0, 0, 160))
    d.text((40, 30), text, font=f, fill=color + (255,), stroke_width=10, stroke_fill=(0, 0, 0, 255))
    img = img.rotate(7, resample=Image.BICUBIC, expand=True)
    scale = 1.6 - 0.6 * ease_out(age / 0.12)
    if abs(scale - 1) > 0.01:
        img = img.resize((int(img.width * scale), int(img.height * scale)), Image.BICUBIC)
    fade = 1.0 if age < 0.9 else max(0.0, 1 - (age - 0.9) / 0.2)
    if fade < 1:
        alpha = img.getchannel("A").point(lambda v: int(v * fade))
        img.putalpha(alpha)
    return img


# ------------------------------------------------------------------ minimal look (STYLE["look"] = "minimal")

def minimal_background():
    """Near-black with a faint red glow low in the frame; static, so nothing can shimmer."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    glow = np.exp(-(((xx - W / 2) / 760) ** 2 + ((yy - 1500) / 620) ** 2))
    base = np.array([5, 5, 7], dtype=np.float32)
    arr = base[None, None, :] + glow[..., None] * np.array([34, 3, 5], dtype=np.float32)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).convert("RGBA")


def minimal_header():
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    logo = Image.open(REPO / "Logos" / "wails_logo_transparent_weie_schrift.png").convert("RGBA")
    logo = logo.crop(logo.getbbox())
    logo.thumbnail((70, 54), Image.LANCZOS)
    f = font("seguibl.ttf", 34)
    d = ImageDraw.Draw(layer)
    w1 = d.textlength("WAILS ", font=f)
    w2 = d.textlength("ANTICHEAT", font=f)
    total = logo.width + 14 + w1 + w2
    x = (W - total) / 2
    layer.alpha_composite(logo, (int(x), 96))
    d.text((x + logo.width + 14, 96), "WAILS ", font=f, fill=WHITE)
    d.text((x + logo.width + 14 + w1, 96), "ANTICHEAT", font=f, fill=RED)
    return layer


def render_caption_minimal(block, t):
    toks = block["tokens"]
    size = 104
    f = font("seguibl.ttf", size)
    words = [tk["text"] for tk in toks]
    d0 = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    space = d0.textlength(" ", font=f)
    widths = [d0.textlength(w, font=f) for w in words]
    total = sum(widths) + space * (len(words) - 1)
    while total > 960 and size > 60:
        size -= 6
        f = font("seguibl.ttf", size)
        space = d0.textlength(" ", font=f)
        widths = [d0.textlength(w, font=f) for w in words]
        total = sum(widths) + space * (len(words) - 1)
    layer = Image.new("RGBA", (W, 260), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rise = ease_out((t - block["start"]) / 0.09)
    alpha = int(255 * min(1.0, rise * 1.6))
    x = (W - total) / 2
    y = 130 - size * 0.62 + (1 - rise) * 22
    for i, (w, tk) in enumerate(zip(words, toks)):
        nxt = toks[i + 1]["start"] if i + 1 < len(toks) else block["end"]
        active = tk["start"] <= t and (i + 1 == len(toks) or t < nxt)
        spoken = tk["start"] <= t
        if active:
            col = GREEN if tk.get("good") else RED
        else:
            col = WHITE if spoken else (110, 112, 118)
        d.text((x + 3, y + 5), w, font=f, fill=(0, 0, 0, int(alpha * 0.6)))
        d.text((x, y), w, font=f, fill=col + (alpha,))
        x += widths[i] + space
    return layer


def scale_about_center(img, s):
    """Zoom with bilinear sampling instead of integer resize+crop: no whole-pixel stepping on slow pushes."""
    if abs(s - 1) < 0.0004:
        return img
    w, h = img.size
    cx, cy = w / 2, h / 2
    coeffs = (1 / s, 0, cx - cx / s, 0, 1 / s, cy - cy / s)
    return img.convert("RGBa").transform((w, h), Image.AFFINE, coeffs, Image.BILINEAR).convert("RGBA")


def render_slam_minimal(text, color, age):
    f = font("seguibl.ttf", 190)
    d0 = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    tw = d0.textlength(text, font=f)
    img = Image.new("RGBA", (int(tw) + 60, 280), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.text((34, 38), text, font=f, fill=(0, 0, 0, 150))
    d.text((30, 30), text, font=f, fill=color + (255,))
    scale = 1.3 - 0.3 * ease_out(age / 0.09)
    if abs(scale - 1) > 0.01:
        img = img.resize((int(img.width * scale), int(img.height * scale)), Image.BICUBIC)
    fade = 1.0 if age < 0.8 else max(0.0, 1 - (age - 0.8) / 0.2)
    if fade < 1:
        img.putalpha(img.getchannel("A").point(lambda v: int(v * fade)))
    return img


# ------------------------------------------------------------------ timeline

class Timeline:
    def __init__(self, spec, tokens, voice_end):
        self.spec = spec
        self.tokens = tokens
        # "WORD" colours every occurrence green, "WORD#2" only the second one
        good = {g.upper() for g in spec.GOOD_WORDS}
        seen = {}
        for tk in tokens:
            seen[tk["text"]] = seen.get(tk["text"], 0) + 1
            tk["good"] = tk["text"] in good or f"{tk['text']}#{seen[tk['text']]}" in good
        self.blocks = caption_blocks(tokens)
        self.duration = voice_end + VOICE_DELAY + TAIL
        self.scenes = []
        for i, (word, n, scene) in enumerate(spec.SCENES):
            start = 0.0 if i == 0 else anchor_time(tokens, word, n) - spec.STYLE.get("scene_lead", 0.12)
            self.scenes.append({"start": start, "scene": scene})
        for i, s in enumerate(self.scenes):
            s["end"] = self.scenes[i + 1]["start"] if i + 1 < len(self.scenes) else self.duration
        self.slams = [{"t": anchor_time(tokens, w, n), "text": txt, "color": col, "shake": shake}
                      for w, n, txt, col, shake in spec.SLAMS]
        self.punches = [anchor_time(tokens, w, n) for w, n in spec.PUNCH]

    def at(self, word, n=1):
        return anchor_time(self.tokens, word, n)


# ------------------------------------------------------------------ frame renderer (runs in workers)

_state = {}


def _init_worker(name, starts_items, voice_end):
    global FPS
    spec = importlib.import_module(f"videos.{name}")
    FPS = spec.STYLE.get("fps", 30)
    starts = dict(starts_items)
    tokens = build_tokens(spec, starts)
    tl = Timeline(spec, tokens, voice_end)
    import scenes
    scenes.LOOK = spec.STYLE.get("look", "classic")
    minimal = scenes.LOOK == "minimal"
    _state.update(spec=spec, tl=tl, minimal=minimal,
                  bg=minimal_background() if minimal else load_background(),
                  header=minimal_header() if minimal else header_layer(),
                  frame=box_frame_layer(tuple(spec.STYLE.get("border", RED))), scene_cache={})


def _scene_image(scene, local, tl):
    return scene.render(local, tl)


def _background(t):
    if _state["minimal"]:
        return _state["bg"].copy()
    # no beat pulse (owner: it flickered); only a very slow, smooth drift
    cx = 1075 + 25 * math.sin(t * 0.05)
    cy = 1075 + 15 * math.cos(t * 0.04)
    coeffs = (1, 0, cx - W / 2, 0, 1, cy - H / 2)
    return _state["bg"].transform((W, H), Image.AFFINE, coeffs, Image.BILINEAR).convert("RGBA")


def _glitch(arr, strength, seed):
    rng = np.random.default_rng(seed)
    out = arr.copy()
    shift = int(4 + 18 * strength)
    out[..., 0] = np.roll(arr[..., 0], -shift, axis=1)
    out[..., 2] = np.roll(arr[..., 2], shift, axis=1)
    for _ in range(int(3 + 6 * strength)):
        y = rng.integers(0, arr.shape[0] - 20)
        hgt = rng.integers(6, 40)
        out[y:y + hgt] = np.roll(out[y:y + hgt], rng.integers(-60, 60), axis=1)
    noise = rng.integers(-40, 40, size=arr.shape[:2] + (1,), dtype=np.int16)
    out = np.clip(out.astype(np.int16) + (noise * strength).astype(np.int16), 0, 255).astype(np.uint8)
    return out


def render_frame(fi):
    t = fi / FPS
    tl = _state["tl"]
    spec = _state["spec"]
    img = _background(t)
    img.alpha_composite(_state["header"])

    # B-roll box with scene, crossfade/glitch at scene boundaries
    idx = max(i for i, s in enumerate(tl.scenes) if s["start"] <= t or i == 0)
    sc = tl.scenes[idx]
    box = sc["scene"].render(t - sc["start"], tl, sc)
    glitch_amount = 0.0
    minimal = _state["minimal"]
    if idx > 0 and not minimal and t - sc["start"] < XF:
        prev = tl.scenes[idx - 1]
        a = (t - sc["start"]) / XF
        old = prev["scene"].render(t - prev["start"], tl, prev)
        box = Image.blend(old, box, ease_out(a))
        glitch_amount = 1 - abs(2 * a - 1)
    if minimal:
        local_t = max(0.0, t - sc["start"])
        box = scale_about_center(box, 1 + 0.06 * math.exp(-local_t / 0.06) + 0.006 * min(local_t, 6.0))
    punch = 0.0
    for p in tl.punches:
        if p - 0.06 <= t < p + 0.5:
            x = t - p
            punch = max(punch, (x + 0.06) / 0.06 if x < 0 else math.exp(-x / 0.16))
    if punch > 0.01 and minimal:
        box = scale_about_center(box, 1 + 0.08 * punch)
    elif punch > 0.01:
        s = 1 + 0.12 * punch
        big = box.resize((int(BOX_W * s), int(BOX_H * s)), Image.BICUBIC)
        ox, oy = (big.width - BOX_W) // 2, (big.height - BOX_H) // 2
        box = big.crop((ox, oy, ox + BOX_W, oy + BOX_H))
    # the box slides up at the start; behind a hook card it is already in place
    intro = 1.0 if minimal or hasattr(spec, "hook") or not spec.STYLE.get("box_intro", True) else ease_out(t / 0.5)
    by = BOX[1] + int((1 - intro) * 900)
    if glitch_amount > 0.05:
        arr = _glitch(np.asarray(box.convert("RGB")), glitch_amount, fi)
        box = Image.fromarray(arr).convert("RGBA")
    img.alpha_composite(box, (BOX[0], by))
    frame_layer = _state["frame"]
    if minimal:
        pass
    elif by != BOX[1]:
        img.alpha_composite(frame_layer, (0, by - BOX[1]))
    else:
        img.alpha_composite(frame_layer)

    # hook card
    if hasattr(spec, "hook") and t < spec.HOOK_SECONDS:
        img.alpha_composite(spec.hook(t), (0, 0))

    # captions
    for b in tl.blocks:
        if b["start"] <= t < b["end"]:
            cap = render_caption_minimal(b, t) if minimal else render_caption(b, t)
            img.alpha_composite(cap, (0, CAPTION_Y - 130))
            break

    # slams
    shake = 0.0
    for s in tl.slams:
        age = t - s["t"]
        if 0 <= age < 1.1:
            sl = (render_slam_minimal if minimal else render_slam)(s["text"], tuple(s["color"]), age)
            img.alpha_composite(sl, (int((W - sl.width) / 2), int(SLAM_Y - sl.height / 2)))
            if s["shake"] and age < 0.28:
                shake = max(shake, (0.5 if minimal else 1.0) * (1 - age / 0.28))

    arr = np.asarray(img.convert("RGB"))
    if minimal:
        # hard cuts: a 3-frame white flash on every scene change, a short red one on each slam
        flash = 0.0
        if idx > 0 and t - sc["start"] < 0.08:
            flash = 0.22 * (1 - (t - sc["start"]) / 0.08)
        arr = arr.astype(np.float32)
        if flash > 0:
            arr = arr + (255 - arr) * flash
        for sl_ in tl.slams:
            a = t - sl_["t"]
            if 0 <= a < 0.12 and sl_["shake"]:
                arr = arr + (np.array([255, 38, 38], dtype=np.float32) - arr) * 0.28 * (1 - a / 0.12)
        arr = np.clip(arr, 0, 255).astype(np.uint8)
    if shake > 0:
        rng = np.random.default_rng(fi * 7)
        dx, dy = (rng.integers(-16, 17, size=2) * shake).astype(int)
        arr = np.roll(np.roll(arr, dx, axis=1), dy, axis=0)
    grade = spec.STYLE.get("grade", "red")
    if grade == "red" and not minimal:
        arr = np.clip(arr.astype(np.float32) * (1.06, 0.96, 0.96), 0, 255).astype(np.uint8)
    return arr.tobytes()


# ------------------------------------------------------------------ audio

def ff_decode(path, channels):
    out = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-f", "f32le", "-ac", str(channels),
                          "-ar", str(synth.SR), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.float32).reshape(-1, channels).copy()


def ff_filter(arr, af):
    ch = arr.shape[1]
    out = subprocess.run([FFMPEG, "-v", "error", "-f", "f32le", "-ar", str(synth.SR), "-ac", str(ch),
                          "-i", "-", "-af", af, "-f", "f32le", "-"], input=arr.astype(np.float32).tobytes(),
                         capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.float32).reshape(-1, ch).copy()


def measure(arr=None, path=None):
    if path is not None:
        cmd = [FFMPEG, "-nostats", "-i", str(path)]
        data = None
    else:
        cmd = [FFMPEG, "-nostats", "-f", "f32le", "-ar", str(synth.SR), "-ac", str(arr.shape[1]), "-i", "-"]
        data = arr.astype(np.float32).tobytes()
    cmd += ["-af", "ebur128=peak=true", "-f", "null", "-"]
    err = subprocess.run(cmd, input=data, capture_output=True).stderr.decode("utf-8", "replace")
    summary = err[err.rfind("Summary:"):]
    i = float(re.search(r"I:\s+(-?[\d.]+|-inf) LUFS", summary).group(1))
    peak = float(re.search(r"Peak:\s+(-?[\d.]+|-inf) dBFS", summary).group(1))
    return i, peak


def db(x):
    return 10 ** (x / 20)


def build_audio(tl, voice_path, out_path):
    spec = tl.spec
    n = int(tl.duration * synth.SR)
    v = ff_decode(voice_path, 1)
    v = ff_filter(v, "highpass=f=90,acompressor=threshold=-20dB:ratio=3:attack=5:release=90,deesser")
    vi, _ = measure(v)
    v = v * db(-15 - vi)
    voice_bus = np.zeros((n, 2), dtype=np.float32)
    s = int(VOICE_DELAY * synth.SR)
    e = min(n, s + len(v))
    voice_bus[s:e] = v[: e - s]

    style = spec.STYLE
    if style.get("music_file"):
        # owner-supplied track from Videos\Wails\_input\music (never committed to the repo)
        music = ff_decode(VIDEOS_ROOT / "_input" / "music" / style["music_file"], 2)
        # music_start may be a function of the timeline, e.g. to land a drop on a given moment
        offset = style.get("music_start", 0.0)
        start = int((offset(tl) if callable(offset) else offset) * synth.SR)
        music = music[start:]
        while len(music) < n:
            music = np.concatenate([music, music])
        music = music[:n].copy()
        fade = int(0.003 * synth.SR)
        music[:fade] *= np.linspace(0, 1, fade, dtype=np.float32)[:, None]
    else:
        music, _ = synth.music(tl.duration, style.get("music", "phonk"), key=style.get("key", 0))
        music = music[:n]
    mi, _ = measure(music)
    music *= db(style.get("music_lufs", -19) - mi)
    # sidechain: duck music under the voice
    hop = synth.SR // 100
    env = np.sqrt(np.convolve(voice_bus[:, 0] ** 2, np.ones(hop) / hop, mode="same"))[::hop]
    active = (env > db(-38)).astype(np.float32)
    gain = np.ones_like(active)
    g = 1.0
    target_duck = db(-style.get("duck_db", 10))
    for i, a in enumerate(active):
        target = target_duck if a else 1.0
        coef = 0.35 if target < g else 0.04
        g += (target - g) * coef
        gain[i] = g
    gain = np.interp(np.arange(n) / hop, np.arange(len(gain)), gain).astype(np.float32)
    fade_start = n - int(1.5 * synth.SR)
    gain[fade_start:] *= np.linspace(1, 0, n - fade_start)
    music *= gain[:, None]

    sfx_bus = np.zeros((n, 2), dtype=np.float32)
    for name, when, level in sfx_cues(tl):
        snd = synth.SFX[name]()
        a = int(when * synth.SR)
        if a < 0 or a >= n:
            continue
        b = min(n, a + len(snd))
        sfx_bus[a:b] += (snd[: b - a] * db(level))[:, None]

    mix = voice_bus + music + sfx_bus
    limiter = "alimiter=limit=0.7079:level=0:attack=5:release=60"
    mi, _ = measure(mix)
    mix *= db(-14 - mi)
    limited = ff_filter(mix, limiter)
    # the limiter eats loudness on dense mixes; one fixed correction pass keeps I within -14 +- 0.5
    li, _ = measure(limited)
    if abs(li + 14) > 0.3:
        limited = ff_filter(mix * db(-14 - li), limiter)
    mix = limited
    subprocess.run([FFMPEG, "-v", "error", "-y", "-f", "f32le", "-ar", str(synth.SR), "-ac", "2", "-i", "-",
                    "-c:a", "aac", "-b:a", "192k", str(out_path)], input=mix.astype(np.float32).tobytes(), check=True)
    i, tp = measure(path=out_path)
    print(f"audio: I={i:.1f} LUFS, true peak={tp:.1f} dBFS")


def sfx_cues(tl):
    cues = [("impact", 0.03, -2)]
    clean_look = tl.spec.STYLE.get("look") == "minimal"
    for s in tl.scenes[1:]:
        if not clean_look:
            cues.append(("glitch", s["start"], -10))
        if clean_look:
            cues.append(("click", s["start"], -15))
        else:
            cues.append(("whoosh", s["start"] - 0.15, -8))
    for s in tl.slams:
        if s["shake"]:
            cues.append(("boom", s["t"], -4))
    for name, word, n, level in tl.spec.SFX:
        cues.append((name, tl.at(word, n), level))
    if hasattr(tl.spec, "extra_sfx"):
        cues += tl.spec.extra_sfx(tl)
    cta = tl.scenes[-1]["start"]
    cues.append(("riser", cta - 1.6, -10))
    cues.append(("impact", cta + 0.1, -5))
    return cues


# ------------------------------------------------------------------ main

def main():
    global FPS
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--preview", action="store_true", help="Windows voice, fast encode")
    ap.add_argument("--dry", action="store_true", help="timings + stills only")
    ap.add_argument("--voice-file", help="finished voice-over (e.g. from the ElevenLabs connector); timings are aligned locally")
    ap.add_argument("--stills", default="", help="comma separated seconds for --dry stills")
    ap.add_argument("--workers", type=int, default=max(1, mp.cpu_count() - 2))
    args = ap.parse_args()

    spec = importlib.import_module(f"videos.{args.video}")
    FPS = spec.STYLE.get("fps", 30)
    # footage is decoded and cleaned once here, before the workers only read the cached frames
    for _, _, scene in spec.SCENES:
        if hasattr(scene, "prepare"):
            scene.prepare()
    if args.voice_file:
        backend = "file"
        voice_path, starts = voice.from_file(spec.SCRIPT, Path(args.voice_file), WORK)
    else:
        backend = "zira" if args.preview else "elevenlabs"
        voice_path, starts = voice.generate(spec.SCRIPT, WORK, backend)
    voice_end = max(v[1] for v in starts.values())
    tokens = build_tokens(spec, starts)
    tl = Timeline(spec, tokens, voice_end)

    print(f"duration {tl.duration:.1f}s ({backend})")
    for b in tl.blocks:
        print(f"  {b['start']:6.2f}-{b['end']:6.2f}  {' '.join(t['text'] for t in b['tokens'])}")
    for s in tl.scenes:
        print(f"  scene {s['start']:6.2f}  {type(s['scene']).__name__}")

    out_dir = VIDEOS_ROOT / "en"
    out_dir.mkdir(parents=True, exist_ok=True)
    suffix = "-preview" if args.preview else ""
    audio_path = WORK / f"{args.video}{suffix}.m4a"
    WORK.mkdir(parents=True, exist_ok=True)

    if args.dry:
        _init_worker(args.video, list(starts.items()), voice_end)
        times = [float(x) for x in args.stills.split(",") if x] or [
            0.5, 1.2] + [s["start"] + 0.9 for s in tl.scenes] + [tl.duration - 0.5]
        stills = WORK / "stills"
        stills.mkdir(exist_ok=True)
        for t in times:
            fi = int(t * FPS)
            Image.frombytes("RGB", (W, H), render_frame(fi)).save(stills / f"{args.video}-{t:05.2f}.png")
        print(f"stills in {stills}")
        return

    build_audio(tl, voice_path, audio_path)
    out = out_dir / f"{args.video}{suffix}.mp4"
    frames = int(tl.duration * FPS)
    enc = subprocess.Popen([FFMPEG, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
                            "-r", str(FPS), "-i", "-", "-i", str(audio_path), "-map", "0:v", "-map", "1:a",
                            "-c:v", "libx264", "-preset", "veryfast" if args.preview else "slow",
                            "-crf", "23" if args.preview else "17", "-pix_fmt", "yuv420p", "-c:a", "copy",
                            "-shortest", "-movflags", "+faststart", str(out)], stdin=subprocess.PIPE)
    t0 = time.time()
    with mp.Pool(args.workers, initializer=_init_worker,
                 initargs=(args.video, list(starts.items()), voice_end)) as pool:
        for i, data in enumerate(pool.imap(render_frame, range(frames), chunksize=4)):
            enc.stdin.write(data)
            if i % 150 == 0:
                print(f"  frame {i}/{frames}  {time.time() - t0:.0f}s", flush=True)
    enc.stdin.close()
    enc.wait()
    print(f"done: {out}  ({time.time() - t0:.0f}s)")


if __name__ == "__main__":
    sys.path.insert(0, str(HERE))
    main()
