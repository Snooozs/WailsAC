"""Reusable B-roll pieces. Every scene renders an RGBA image of exactly BOX_W x BOX_H.

render(local, tl, entry): local = seconds since the scene started, tl = build.Timeline,
entry = the timeline's scene dict ({"start", "end", ...}). Use tl.at(word, n) - entry["start"]
to sync something to a spoken word.
"""
import math
import random
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

BOX_W, BOX_H = 1000, 900
FONTS = Path("C:/Windows/Fonts")
RED = (255, 38, 38)
GREEN = (53, 224, 122)
WHITE = (255, 255, 255)
GREY = (148, 155, 164)


@lru_cache(maxsize=None)
def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size)


def ease_out(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def ease_in_out(x):
    x = min(1.0, max(0.0, x))
    return 3 * x * x - 2 * x * x * x


@lru_cache(maxsize=1)
def panel_bg():
    img = Image.new("RGBA", (BOX_W, BOX_H), (0, 0, 0, 255))
    px = img.load()
    for y in range(BOX_H):
        f = y / BOX_H
        c = (int(20 - 10 * f), int(7 - 2 * f), int(9 - 2 * f), 236)
        for x in range(BOX_W):
            px[x, y] = c
    d = ImageDraw.Draw(img)
    for x in range(0, BOX_W, 50):
        d.line((x, 0, x, BOX_H), fill=(255, 40, 40, 14))
    for y in range(0, BOX_H, 50):
        d.line((0, y, BOX_W, y), fill=(255, 40, 40, 14))
    return img


def text_center(d, cx, y, text, f, fill, stroke=0, stroke_fill=(0, 0, 0)):
    w = d.textlength(text, font=f)
    d.text((cx - w / 2, y), text, font=f, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
    return w


def fade(img, alpha):
    if alpha >= 0.999:
        return img
    out = img.copy()
    out.putalpha(img.getchannel("A").point(lambda v: int(v * max(0.0, alpha))))
    return out


def label(img, text, y=22, color=RED):
    d = ImageDraw.Draw(img)
    f = font("segoeuib.ttf", 24)
    text_center(d, BOX_W / 2, y, text, f, color + (255,))


def mosaic(w, h, seed, base=(110, 110, 120), spread=60, cell=9):
    rng = random.Random(seed)
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(0, h, cell):
        for x in range(0, w, cell):
            v = rng.randint(-spread, spread)
            d.rectangle((x, y, x + cell, y + cell),
                        fill=tuple(max(0, min(255, c + v)) for c in base))
    return img.filter(ImageFilter.GaussianBlur(1.2))


def redaction(w, h, seed, base=(110, 110, 120), radius=6):
    img = mosaic(w, h, seed, base).convert("RGBA")
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, fill=255)
    img.putalpha(mask)
    return img


def check_mark(d, cx, cy, size, progress, color, width=12):
    pts = [(cx - size * 0.5, cy), (cx - size * 0.15, cy + size * 0.38), (cx + size * 0.55, cy - size * 0.42)]
    l1 = math.dist(pts[0], pts[1])
    l2 = math.dist(pts[1], pts[2])
    total = (l1 + l2) * progress
    if total <= 0:
        return
    if total <= l1:
        f = total / l1
        d.line((pts[0], (pts[0][0] + (pts[1][0] - pts[0][0]) * f, pts[0][1] + (pts[1][1] - pts[0][1]) * f)),
               fill=color, width=width)
        return
    d.line((pts[0], pts[1]), fill=color, width=width)
    f = (total - l1) / l2
    d.line((pts[1], (pts[1][0] + (pts[2][0] - pts[1][0]) * f, pts[1][1] + (pts[2][1] - pts[1][1]) * f)),
           fill=color, width=width, joint="curve")


def down_arrow(d, cx, y, size, color):
    d.rectangle((cx - size * 0.12, y, cx + size * 0.12, y + size * 0.55), fill=color)
    d.polygon([(cx - size * 0.38, y + size * 0.5), (cx + size * 0.38, y + size * 0.5), (cx, y + size)], fill=color)


# ------------------------------------------------------------------ Discord-style review card

MENTION = "{M}"


class DiscordCard:
    """A review re-typeset 1:1 from a screenshot, with name, avatar, badge and @mentions hidden.

    Text is quoted exactly as written (typos included). highlights: list of
    (substring, color, start_seconds, wipe_seconds) relative to the card's own appearance.
    """

    WIDTH = 920
    PAD = 26
    BODY_X = 112
    BODY_SIZE = 37
    LINE = 50

    def __init__(self, seed, date, text, highlights=(), name_width=170, name_color=(150, 120, 200)):
        self.seed = seed
        self.date = date
        self.text = text
        self.highlights = list(highlights)
        self.name_width = name_width
        self.name_color = name_color
        self._layout()
        self._static()

    def _layout(self):
        f = font("segoeui.ttf", self.BODY_SIZE)
        d = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        max_w = self.WIDTH - self.BODY_X - self.PAD
        space = d.textlength(" ", font=f)
        self.words = []
        x, line = 0.0, 0
        pos = 0
        for para_i, para in enumerate(self.text.split("\n")):
            if para_i:
                line += 1
                x = 0.0
            for word in para.split(" "):
                start = self.text.index(word, pos)
                pos = start + len(word)
                w = 132 if word.startswith(MENTION) else d.textlength(word, font=f)
                if x > 0 and x + w > max_w:
                    line += 1
                    x = 0.0
                self.words.append({"word": word, "x": x, "line": line, "w": w, "start": start, "end": pos})
                x += w + space
        self.lines = line + 1
        self.body_y = self.PAD + 44
        self.height = self.body_y + self.lines * self.LINE + self.PAD

    def _static(self):
        base = Image.new("RGBA", (self.WIDTH, self.height), (0, 0, 0, 0))
        d = ImageDraw.Draw(base)
        d.rounded_rectangle((0, 0, self.WIDTH - 1, self.height - 1), radius=14, fill=(49, 51, 56, 255),
                            outline=(70, 72, 80, 255), width=2)
        av = mosaic(64, 64, self.seed, base=(120, 90, 100), spread=70, cell=8).convert("RGBA")
        mask = Image.new("L", (64, 64), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, 63, 63), fill=255)
        av.putalpha(mask)
        base.alpha_composite(av, (self.PAD, self.PAD))
        base.alpha_composite(redaction(self.name_width, 28, self.seed + 1, self.name_color), (self.BODY_X, self.PAD + 4))
        base.alpha_composite(redaction(52, 22, self.seed + 2, (90, 90, 110), 5), (self.BODY_X + self.name_width + 10, self.PAD + 7))
        d.text((self.BODY_X + self.name_width + 74, self.PAD + 4), self.date, font=font("segoeui.ttf", 22), fill=GREY)
        self.base = base

        text = Image.new("RGBA", base.size, (0, 0, 0, 0))
        td = ImageDraw.Draw(text)
        f = font("segoeui.ttf", self.BODY_SIZE)
        for i, wd in enumerate(self.words):
            x = self.BODY_X + wd["x"]
            y = self.body_y + wd["line"] * self.LINE
            if wd["word"].startswith(MENTION):
                pill = redaction(122, 34, self.seed + 10 + i, (88, 101, 242), 7)
                text.alpha_composite(pill, (int(x), int(y + 2)))
                rest = wd["word"][len(MENTION):]
                if rest:
                    td.text((x + 124, y), rest, font=f, fill=(219, 222, 225))
                continue
            td.text((x, y), wd["word"], font=f, fill=(219, 222, 225))
        self.text_layer = text

    def _segments(self, substring):
        start = self.text.index(substring)
        end = start + len(substring)
        segs = []
        for wd in self.words:
            if wd["end"] <= start or wd["start"] >= end:
                continue
            x0 = wd["x"] + (0 if wd["start"] >= start else 0)
            x1 = wd["x"] + wd["w"]
            if segs and segs[-1][0] == wd["line"]:
                segs[-1][2] = x1
            else:
                segs.append([wd["line"], x0, x1])
        return segs

    def image(self, local, resolve=None):
        img = self.base.copy()
        d = ImageDraw.Draw(img)
        for substring, color, start, wipe in self.highlights:
            if isinstance(start, tuple):
                if resolve is None:
                    continue
                start = resolve(*start)
            p = ease_in_out((local - start) / wipe)
            if p <= 0:
                continue
            segs = self._segments(substring)
            total = sum(s[2] - s[1] for s in segs)
            left = total * p
            for line, x0, x1 in segs:
                if left <= 0:
                    break
                w = min(x1 - x0 + 8, left + 8)
                y = self.body_y + line * self.LINE
                d.rectangle((self.BODY_X + x0 - 4, y + 2, self.BODY_X + x0 - 4 + w, y + self.LINE - 2),
                            fill=color + (120,))
                left -= x1 - x0
        img.alpha_composite(self.text_layer)
        return img


class ReviewScene:
    """One or more review cards stacked vertically, each sliding in from the right."""

    def __init__(self, cards, top_label, bottom_label=None):
        self.cards = cards  # list of (DiscordCard, enter_seconds)
        self.top_label = top_label
        self.bottom_label = bottom_label

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        label(img, self.top_label)
        heights = [c.height for c, _ in self.cards]
        gap = 26
        total = sum(heights) + gap * (len(heights) - 1)
        y = (BOX_H - total) / 2 + 10
        for card, enter in self.cards:
            a = ease_out((local - enter) / 0.35)
            if a > 0:
                resolve = lambda w, n, e=enter: tl.at(w, n) - entry["start"] - e
                ci = fade(card.image(local - enter, resolve), a)
                img.alpha_composite(ci, (int(40 + (1 - a) * 500), int(y)))
            y += card.height + gap
        if self.bottom_label:
            label(img, self.bottom_label, y=BOX_H - 46, color=GREY)
        return img


class CollageScene:
    def __init__(self, cards, title, subtitle):
        self.cards = cards  # list of (DiscordCard, x, y, angle, scale)
        self.title = title
        self.subtitle = subtitle
        self._cache = {}

    def _card(self, i):
        if i not in self._cache:
            card, _, _, angle, scale = self.cards[i]
            im = card.image(99)
            im = im.resize((int(im.width * scale), int(im.height * scale)), Image.LANCZOS)
            self._cache[i] = im.rotate(angle, resample=Image.BICUBIC, expand=True)
        return self._cache[i]

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        for i, (_, x, y, _, _) in enumerate(self.cards):
            a = ease_out((local - 0.1 * i) / 0.3)
            if a > 0:
                im = self._card(i)
                img.alpha_composite(fade(im, a * 0.95), (int(x - im.width / 2), int(y - im.height / 2 + (1 - a) * 60)))
        d = ImageDraw.Draw(img)
        shade = Image.new("RGBA", (BOX_W, 210), (0, 0, 0, 170))
        img.alpha_composite(shade, (0, BOX_H // 2 - 105))
        text_center(d, BOX_W / 2, BOX_H / 2 - 92, self.title, font("impact.ttf", 120), WHITE, 6)
        text_center(d, BOX_W / 2, BOX_H / 2 + 42, self.subtitle, font("segoeuib.ttf", 34), RED)
        return img
