"""Gameplay recordings for the B-roll box.

Footage.prepare() runs once in the main process (build.py calls it before the worker pool starts):
it decodes the clip at 30 fps, hides the cheat menu's name in every frame (VIDEO-SCHNITT.md: menu
names are never shown), crops away overlays and caches the result as JPEGs under
Videos\\Wails\\_builder\\footage\\<key>. Workers only read those JPEGs. Recordings stay outside the repo.

The menu name is found per frame by normalized cross-correlation against a template cut from one
known frame, because the menu gets dragged around while recording. prepare() prints every frame where
the match is unsure, and writes a contact sheet of all hidden frames for a manual check.
"""
import json
import subprocess
from functools import lru_cache
from pathlib import Path

import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageFilter

FF = imageio_ffmpeg.get_ffmpeg_exe()
SRC_W, SRC_H = 1920, 1080
FPS = 60  # 60 fps footage for the 60 fps look; older 30 fps videos just pick the nearest frame
CHUNK_S = 1.0  # decode in one-second pieces: a 1080p frame is 6 MB raw, minutes of it would not fit
OUT_W, OUT_H = 1000, 900


def _work():
    from build import WORK
    return WORK


def _decode(path, start, duration, fps=FPS):
    raw = subprocess.run([FF, "-v", "error", "-ss", f"{start:.3f}", "-t", f"{duration:.3f}", "-i", str(path),
                          "-r", str(fps), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, SRC_H, SRC_W, 3)


def _frames(path, start, end):
    t = start
    while t < end - 1e-6:
        part = _decode(path, t, min(CHUNK_S, end - t))
        yield from part
        t += CHUNK_S


def _gray_half(rgb):
    g = rgb[::2, ::2].astype(np.float64) @ np.array([0.299, 0.587, 0.114])
    return g


def _ncc(img, tpl):
    th, tw = tpl.shape
    t = tpl - tpl.mean()
    tn = np.sqrt((t ** 2).sum())
    h, w = img.shape
    corr = np.fft.irfft2(np.fft.rfft2(img) * np.fft.rfft2(t[::-1, ::-1], s=(h, w)), s=(h, w))[th - 1:, tw - 1:]
    s1 = np.pad(img.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    s2 = np.pad((img ** 2).cumsum(0).cumsum(1), ((1, 0), (1, 0)))

    def box(s):
        return s[th:, tw:] - s[:-th, tw:] - s[th:, :-tw] + s[:-th, :-tw]

    var = box(s2) - box(s1) ** 2 / (th * tw)
    res = np.where(var > 25.0 * th * tw, corr / (np.sqrt(np.maximum(var, 1e-6)) * tn), 0.0)
    i = int(np.argmax(res))
    y, x = divmod(i, res.shape[1])
    return float(res[y, x]), 2 * x, 2 * y


class NameHider:
    """Hides a menu's name. template = (video, seconds, (x0, y0, x1, y1)) in full-res pixels; pad grows
    the hidden box around the template (left, top, right, bottom)."""

    # a real match scores 0.66-1.0 (a menu that is still sliding open scores ~0.66); plain gameplay reaches ~0.52
    SURE, UNSURE = 0.62, 0.56

    def __init__(self, template, pad=(14, 14, 34, 16)):
        self.template = template
        self.pad = pad
        self._tpl = None

    def _load(self):
        if self._tpl is None:
            video, sec, (x0, y0, x1, y1) = self.template
            frame = _decode(video, sec, 0.05)[0]
            self._tpl = _gray_half(frame[y0:y1, x0:x1])
            self.size = (x1 - x0, y1 - y0)
        return self._tpl

    def find(self, rgb):
        return _ncc(_gray_half(rgb), self._load())

    def hide(self, img, x, y):
        w, h = self.size
        l, t, r, b = self.pad
        box = (max(0, x - l), max(0, y - t), min(SRC_W, x + w + r), min(SRC_H, y + h + b))
        region = img.crop(box)
        small = region.resize((max(1, region.width // 14), max(1, region.height // 14)), Image.BILINEAR)
        region = small.resize(region.size, Image.NEAREST).filter(ImageFilter.GaussianBlur(3))
        img.paste(region, box[:2])
        return box


class Footage:
    def __init__(self, key, video, start, end, crop, hider=None, lift=1.0):
        self.lift = lift  # brightness factor for night recordings, applied after hiding
        self.key = key
        self.video = Path(video)
        self.start = start
        self.end = end
        self.crop = crop  # (x, y, w, h) in source pixels, any size; scaled to OUT_W x OUT_H
        self.hider = hider

    @property
    def dir(self):
        return _work() / "footage" / self.key

    def _params(self):
        return {"video": str(self.video), "start": self.start, "end": self.end, "crop": list(self.crop),
                "template": [str(self.hider.template[0]), self.hider.template[1], list(self.hider.template[2])]
                if self.hider else None, "pad": list(self.hider.pad) if self.hider else None,
                "lift": self.lift, "v": 5, "fps": FPS}

    def prepare(self):
        meta = self.dir / "meta.json"
        if meta.exists() and json.loads(meta.read_text())["params"] == self._params():
            return
        self.dir.mkdir(parents=True, exist_ok=True)
        frames = _frames(self.video, self.start, self.end)
        x, y, w, h = self.crop
        log, sheet, last = [], [], None
        n_frames = 0
        for i, rgb in enumerate(frames):
            n_frames += 1
            img = Image.fromarray(rgb)
            entry = {"i": i, "t": round(self.start + i / FPS, 3)}
            if self.hider:
                score, mx, my = self.hider.find(rgb)
                entry["score"] = round(score, 3)
                near = last is not None and abs(mx - last[0]) < 60 and abs(my - last[1]) < 60
                if score >= NameHider.SURE or (score >= NameHider.UNSURE and near):
                    entry["hidden"] = self.hider.hide(img, mx, my)
                    last = (mx, my)
                elif last is not None:
                    # one extra frame on the old spot: covers a menu that closes or moves mid-frame
                    entry["hidden"] = self.hider.hide(img, *last)
                    entry["carried"] = True
                    last = None
                else:
                    last = None
                if NameHider.UNSURE <= score < NameHider.SURE:
                    entry["unsure"] = True
            out = img.crop((x, y, x + w, y + h)).resize((OUT_W, OUT_H), Image.LANCZOS)
            if self.lift != 1.0:
                # gamma rather than plain gain: lifts the dark grass without blowing out the menu text
                out = out.point(lambda v: int(255 * (v / 255) ** (1 / self.lift)))
            out.save(self.dir / f"{i:05d}.jpg", quality=93)
            if "hidden" in entry:
                sheet.append(out.resize((250, 225)))
            log.append(entry)
        meta.write_text(json.dumps({"params": self._params(), "frames": log}))
        unsure = [e for e in log if e.get("unsure")]
        hidden = sum(1 for e in log if "hidden" in e)
        print(f"footage {self.key}: {len(log)} frames, name hidden in {hidden}, unsure {len(unsure)}")
        for e in unsure:
            print(f"    unsure t={e['t']:.3f} score={e['score']} hidden={'hidden' in e}")
        if sheet:
            cols = 8
            rows = (len(sheet) + cols - 1) // cols
            cs = Image.new("RGB", (cols * 250, rows * 225))
            for k, im in enumerate(sheet):
                cs.paste(im, ((k % cols) * 250, (k // cols) * 225))
            cs.save(self.dir.parent / f"{self.key}-hidden.jpg", quality=85)

    def frame(self, src_t):
        if not hasattr(self, "_count"):
            self._count = len(json.loads((self.dir / "meta.json").read_text())["frames"])
        i = max(0, min(self._count - 1, int(round((src_t - self.start) * FPS))))
        return _load_frame(str(self.dir), i)


@lru_cache(maxsize=48)
def _load_frame(directory, i):
    return Image.open(Path(directory) / f"{i:05d}.jpg").convert("RGBA")


def still(video, sec, box):
    """One cropped still from a recording (e.g. the ban dialog), as RGBA, cached on disk."""
    import hashlib
    key = hashlib.sha256(f"{video}|{sec}|{box}".encode()).hexdigest()[:16]
    path = _work() / "footage" / "stills" / f"{key}.png"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(_decode(video, sec, 0.05)[0]).crop(box).save(path)
    return Image.open(path).convert("RGBA")
