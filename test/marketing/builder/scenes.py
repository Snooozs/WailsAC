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
LOOK = "classic"  # set per video from STYLE["look"]; "minimal" = no panel, no grid, grey labels
FONTS = Path("C:/Windows/Fonts")
RED = (255, 38, 38)
GREEN = (53, 224, 122)
WHITE = (255, 255, 255)
GREY = (148, 155, 164)


@lru_cache(maxsize=None)
def _font(name, size):
    return ImageFont.truetype(str(FONTS / name), size)


def font(name, size):
    if LOOK == "minimal" and name == "impact.ttf":
        return _font("seguibl.ttf", int(size * 0.86))
    return _font(name, size)


def ease_out(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def snap(x):
    """Ease-out with a small overshoot: lands on its target with a bit of bite. May exceed 1."""
    x = min(1.0, max(0.0, x))
    c1 = 1.9
    return 1 + (c1 + 1) * (x - 1) ** 3 + c1 * (x - 1) ** 2


def ease_in_out(x):
    x = min(1.0, max(0.0, x))
    return 3 * x * x - 2 * x * x * x


def panel_bg():
    if LOOK == "minimal":
        return _clear_panel()
    return _grid_panel()


@lru_cache(maxsize=1)
def _clear_panel():
    return Image.new("RGBA", (BOX_W, BOX_H), (0, 0, 0, 0))


@lru_cache(maxsize=1)
def _grid_panel():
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
    if LOOK == "minimal":
        stroke = 0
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
    if LOOK == "minimal" and color == RED:
        color = GREY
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


def at_local(tl, entry, word, n=1):
    return tl.at(word, n) - entry["start"]


# ------------------------------------------------------------------ pricing and call to action

class PriceScene:
    def render(self, local, tl, entry):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        label(img, "PRICING")
        tiles = [("1 MONTH", "€15", ("€15", 1), 70), ("LIFETIME", "€80", ("€80", 1), 520)]
        for title, price, (w, n), x in tiles:
            a = ease_out((local - at_local(tl, entry, w, n) + 0.1) / 0.25)
            if a <= 0:
                continue
            y = 130 + (1 - a) * 80
            d.rectangle((x, y, x + 410, y + 470), fill=(28, 10, 12, int(245 * a)), outline=RED + (int(255 * a),), width=4)
            text_center(d, x + 205, y + 40, title, font("impact.ttf", 74), WHITE + (int(255 * a),))
            text_center(d, x + 205, y + 170, price, font("impact.ttf", 210), RED + (int(255 * a),), 6)
        text_center(d, 500, 680, "ALL DETECTIONS IN EVERY PLAN", font("impact.ttf", 64), WHITE)
        text_center(d, 500, 770, "3 months for €30 also available", font("segoeui.ttf", 30), GREY)
        return img


class CtaScene:
    def __init__(self):
        from build import REPO
        logo = Image.open(REPO / "Logos/wails_logo_transparent_weie_schrift.png").convert("RGBA")
        logo = logo.crop(logo.getbbox())
        logo.thumbnail((760, 760), Image.LANCZOS)
        self.logo = fade(logo, 0.13)

    def render(self, local, tl, entry):
        back = panel_bg().copy()
        back.alpha_composite(self.logo, ((BOX_W - self.logo.width) // 2, (BOX_H - self.logo.height) // 2))
        d = ImageDraw.Draw(back)
        pulse = 1 + 0.03 * math.sin(local * 2 * math.pi * 128 / 60)
        bw, bh = 760 * pulse, 190 * pulse
        d.rectangle((500 - bw / 2, 250 - bh / 2, 500 + bw / 2, 250 + bh / 2), fill=RED)
        text_center(d, 500, 250 - 74 * pulse, "WAILSAC.EU", font("impact.ttf", int(130 * pulse)), WHITE)
        text_center(d, 500, 410, "LINK IN BIO", font("impact.ttf", 96), WHITE, 5)
        text_center(d, 500, 600, "WHICH FEATURE NEXT?", font("impact.ttf", 70), WHITE, 4)
        text_center(d, 500, 690, "COMMENT", font("impact.ttf", 70), RED, 4)
        down_arrow(d, 500, 790, 80 + 10 * math.sin(local * 6), WHITE)
        return back


# ------------------------------------------------------------------ gameplay footage

def _pill(d, x, y, text, fill, size=46, anchor_right=False):
    f = font("impact.ttf", size)
    w = d.textlength(text, font=f)
    if anchor_right:
        x -= w + 36
    d.rectangle((x, y, x + w + 36, y + size + 22), fill=fill)
    d.text((x + 18, y + 8), text, font=f, fill=WHITE)


class ClipScene:
    """A recording that plays in real time and ends on the kick.

    The scene can be any length: playback is aligned to the scene's end, so the kick frame always lands
    `tail` seconds before the next scene, and a longer voice line just shows more of what came before.
    Timers show source seconds, so they are a measurement of the recording, never sped up.
    mode "countdown": time left until the kick, from `countdown` seconds; "stopwatch": time since the
    cheat was switched on, frozen at the kick.
    """

    def __init__(self, footage, toggle, kick, cheat, mode="stopwatch", countdown=4.0, tail=0.18,
                 note="real footage  ·  cheat menu name hidden", teaser=None, on_text=None):
        self.on_text = on_text if on_text is not None else f"{cheat}: ON"  # "" = no pill
        self.teaser = teaser  # countdown mode: headline shown until the countdown starts
        self.footage = footage
        self.toggle = toggle
        self.kick = kick
        self.cheat = cheat
        self.mode = mode
        self.countdown = countdown
        self.tail = tail
        self.note = note

    def prepare(self):
        self.footage.prepare()

    def src_time(self, local, entry):
        length = entry["end"] - entry["start"]
        return self.kick + self.tail - length + local

    def render(self, local, tl, entry):
        src = self.src_time(local, entry)
        # RGB + an RGBA draw context: overlays blend into the frame instead of punching holes in it
        img = self.footage.frame(src).convert("RGB")
        d = ImageDraw.Draw(img, "RGBA")
        if self.mode == "countdown":
            left = self.kick - src
            if left > self.countdown and self.teaser:
                img.paste((0, 0, 0), (0, 0), _top_shade())
                text_center(d, BOX_W / 2, 60, self.teaser, font("impact.ttf", 130), WHITE, 7)
            elif left <= self.countdown:
                left = max(0.0, left)
                img.paste((0, 0, 0), (0, 0), _top_shade())
                f = font("impact.ttf", 190)
                text_center(d, BOX_W / 2, 92, f"{left:0.2f}", f, RED if left < 1.0 else WHITE, 8)
                text_center(d, BOX_W / 2, 40, "SECONDS LEFT ON THIS SERVER", font("segoeuib.ttf", 34), WHITE, 3)
        if self.toggle is not None and self.on_text and src >= self.toggle:
            a = ease_out((src - self.toggle) / 0.15)
            y = 330 if self.mode == "countdown" else 24
            _pill(d, 24 - (1 - a) * 300, y, self.on_text, RED + (int(235 * a),))
        if self.mode == "stopwatch" and self.toggle is not None and src >= self.toggle:
            elapsed = min(src, self.kick) - self.toggle
            col = RED if src >= self.kick else WHITE
            f = font("impact.ttf", 84)
            text = f"{elapsed:0.2f} S"
            w = d.textlength(text, font=f)
            d.rectangle((BOX_W - w - 60, 20, BOX_W - 20, 132), fill=(0, 0, 0, 170))
            d.text((BOX_W - w - 40, 26), text, font=f, fill=col)
        if src >= self.kick:
            d.rectangle((0, 0, BOX_W, BOX_H), fill=(0, 0, 0, 120))
            text_center(d, BOX_W / 2, BOX_H / 2 - 90, "KICKED", font("impact.ttf", 170), RED, 8)
        if self.note:
            text_center(d, BOX_W / 2, BOX_H - 44, self.note, font("segoeuib.ttf", 24), (210, 210, 215), 3)
        return img.convert("RGBA")


@lru_cache(maxsize=1)
def _top_shade():
    mask = Image.new("L", (BOX_W, 330), 0)
    md = ImageDraw.Draw(mask)
    for i in range(330):
        md.line((0, i, BOX_W, i), fill=int(170 * (1 - i / 330) ** 1.3))
    return mask


class BanCardScene:
    """The real ban dialog from the recording, slammed in, with the measured time to the kick."""

    def __init__(self, dialog, cheat, seconds):
        self.dialog = dialog  # callable returning the RGBA dialog crop (loaded lazily, cached on disk)
        self.cheat = cheat
        self.seconds = seconds
        self._img = None

    def prepare(self):
        # cut and cache the dialog still once in the main process; the render workers must not race on the file
        self._dialog()

    def _dialog(self):
        if self._img is None:
            im = self.dialog()
            self._img = im.resize((930, int(im.height * 930 / im.width)), Image.LANCZOS)
        return self._img

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        dlg = self._dialog()
        s = 1.25 - 0.25 * ease_out(local / 0.14)
        im = dlg if abs(s - 1) < 0.005 else dlg.resize((int(dlg.width * s), int(dlg.height * s)), Image.BICUBIC)
        y = 300 - im.height // 2 + 40
        img.alpha_composite(fade(im, min(1.0, local / 0.08)), ((BOX_W - im.width) // 2, y))
        d = ImageDraw.Draw(img)
        label(img, "AUTOMATIC BAN" if LOOK == "minimal" else "AUTOMATIC BAN  ·  REAL CLIENT SCREEN", y=36, color=GREY)
        a = ease_out((local - (0.08 if LOOK == "minimal" else 0.25)) / (0.14 if LOOK == "minimal" else 0.2))
        if a > 0:
            dy = (1 - a) * 40
            alpha = int(255 * a)
            text_center(d, BOX_W / 2, 580 + dy, f"{self.cheat}  →", font("impact.ttf", 88), WHITE + (alpha,), 5,
                        (0, 0, 0, alpha))
            size = 104
            parts = [("BANNED IN ", WHITE), (f"{self.seconds:.1f} SECONDS", RED)] if self.seconds is not None \
                else [("BANNED", RED)]
            f = font("impact.ttf", size)
            total = sum(d.textlength(t, font=f) for t, _ in parts)
            while total > 940 and size > 40:
                size -= 4
                f = font("impact.ttf", size)
                total = sum(d.textlength(t, font=f) for t, _ in parts)
            x = (BOX_W - total) / 2
            for t, c in parts:
                d.text((x, 685 + dy), t, font=f, fill=c + (alpha,), stroke_width=5, stroke_fill=(0, 0, 0, alpha))
                x += d.textlength(t, font=f)
            if LOOK != "minimal":
                text_center(d, BOX_W / 2, 830, "measured on the recording, from switching the cheat on to the kick",
                            font("segoeui.ttf", 26), GREY + (alpha,))
        return img


class BanWallScene:
    """All ban dialogs at once, popping in one after another."""

    def __init__(self, dialogs, title, footer, words=()):
        self.dialogs = dialogs  # callables, as in BanCardScene
        self.title = title
        self.footer = footer
        self.words = words  # optional (word, n) per dialog for its entrance
        self._imgs = None

    def render(self, local, tl, entry):
        if self._imgs is None:
            self._imgs = [im.resize((470, int(im.height * 470 / im.width)), Image.LANCZOS)
                          for im in (f() for f in self.dialogs)]
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        text_center(d, BOX_W / 2, 26, self.title, font("impact.ttf", 96), WHITE, 6)
        for i, im in enumerate(self._imgs):
            start = at_local(tl, entry, *self.words[i]) if i < len(self.words) else 0.12 * i
            a = ease_out((local - start) / 0.18)
            if a <= 0:
                continue
            s = 1.3 - 0.3 * a
            pic = im.resize((int(im.width * s), int(im.height * s)), Image.BICUBIC) if s > 1.005 else im
            # two per row; an odd last one sits centred
            alone = i == len(self._imgs) - 1 and i % 2 == 0
            cx = 500 if alone else 265 + (i % 2) * 490
            cy = 300 + (i // 2) * 280
            img.alpha_composite(fade(pic, a), (int(cx - pic.width / 2), int(cy - pic.height / 2)))
        size = 66
        while d.textlength(self.footer, font=font("impact.ttf", size)) > 900:
            size -= 4
        text_center(d, BOX_W / 2, 800, self.footer, font("impact.ttf", size), GREEN, 5)
        return img


class ChipsScene:
    """Chips that pop in on spoken words, then a closing line."""

    def __init__(self, chips, final, final_word, top_label):
        self.chips = chips  # list of (text, (word, n))
        self.final = final
        self.final_word = final_word
        self.top_label = top_label

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        label(img, self.top_label)
        y = 90
        for i, (text, word) in enumerate(self.chips):
            a = ease_out((local - at_local(tl, entry, *word) + 0.05) / 0.18)
            col, row = i % 2, i // 2
            if a > 0:
                x = 40 + col * 470 + (1 - a) * 80
                yy = y + row * 150
                d.rectangle((x, yy, x + 450, yy + 120), fill=(28, 10, 12, int(240 * a)), outline=RED + (int(255 * a),), width=3)
                check_mark(d, x + 52, yy + 60, 52, a, GREEN, 9)
                size = 76
                while d.textlength(text, font=font("impact.ttf", size)) > 330:
                    size -= 4
                d.text((x + 100, yy + 60 - size * 0.62), text, font=font("impact.ttf", size), fill=WHITE + (int(255 * a),))
        a = ease_out((local - at_local(tl, entry, *self.final_word)) / 0.25)
        if a > 0:
            d.rectangle((40, 590, 960, 760), fill=(10, 40, 24, int(240 * a)), outline=GREEN + (int(255 * a),), width=4)
            size = 84
            while d.textlength(self.final, font=font("impact.ttf", size)) > 860:
                size -= 4
            text_center(d, BOX_W / 2, 675 - size * 0.62, self.final, font("impact.ttf", size), WHITE + (int(255 * a),), 4)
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


# ------------------------------------------------------------------ server console rows (tester story)

class TitleScene:
    """Big claim or statement. lines: list of (text, color, size, (word, n) or None)."""

    def __init__(self, top_label, lines):
        self.top_label = top_label
        self.lines = lines

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        label(img, self.top_label)
        total = sum(size * 1.15 for _, _, size, _ in self.lines)
        y = (BOX_H - total) / 2 + 10
        for text, color, size, word in self.lines:
            start = at_local(tl, entry, *word) if word else 0.0
            a = ease_out((local - start) / 0.2)
            f = font("impact.ttf", size)
            while d.textlength(text, font=f) > 930 and size > 40:
                size -= 4
                f = font("impact.ttf", size)
            if a > 0:
                s = 1.0 + 0.18 * (1 - a)
                text_center(d, BOX_W / 2, y + (1 - a) * 30, text, f, color + (int(255 * a),), 6, (0, 0, 0, int(255 * a)))
            y += size * 1.15
        return img


class LogScene:
    """Console lines re-typeset from the server screenshots: time, tag, hidden handle, detection type.

    Only the detection type is shown, never the reason (VIDEO-SCHNITT.md section 3). rows: list of
    (time, tag, handle_chars, detection_type, (word, n)); the row slides in on that spoken word.
    """

    ROW_H = 118

    def __init__(self, top_label, rows, footer, tag_color=RED, big=None):
        self.top_label = top_label
        self.rows = rows
        self.footer = footer
        self.tag_color = tag_color
        self.big = big  # optional (text, color, (word, n)) shown under the rows

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        label(img, self.top_label + ("  ·  " + self.footer.upper() if LOOK == "minimal" and self.footer else ""))
        mono = font("consola.ttf", 31)
        monob = font("consolab.ttf", 31)
        y0 = 120
        for i, (clock, tag, handle_chars, dtype, word) in enumerate(self.rows):
            k = (local - (at_local(tl, entry, *word) - 0.05)) / (0.14 if LOOK == "minimal" else 0.18)
            a = ease_out(k)
            if a <= 0:
                continue
            slide = 1 - (snap(k) if LOOK == "minimal" else a)
            y = y0 + i * self.ROW_H
            row = Image.new("RGBA", (BOX_W - 40, 96), (0, 0, 0, 0))
            rd = ImageDraw.Draw(row)
            if LOOK == "minimal":
                rd.rectangle((0, 8, 5, row.height - 9), fill=self.tag_color + (255,))
            else:
                rd.rectangle((0, 0, row.width - 1, row.height - 1), fill=(10, 8, 10, 235), outline=(70, 24, 28, 255), width=2)
                rd.rectangle((0, 0, 8, row.height - 1), fill=self.tag_color + (255,))
            x = 26
            rd.text((x, 14), clock, font=mono, fill=GREY + (255,))
            x += rd.textlength(clock + "  ", font=mono)
            rd.text((x, 14), tag, font=monob, fill=self.tag_color + (255,))
            x += rd.textlength(tag + " ", font=monob)
            w = int(handle_chars * 19)
            row.alpha_composite(redaction(w, 32, i * 11 + handle_chars), (int(x), 18))
            x += w + 14
            rd.text((26, 50), dtype, font=font("consolab.ttf", 38), fill=WHITE + (255,))
            img.alpha_composite(fade(row, a), (int(20 + slide * 320), y))
        yb = y0 + len(self.rows) * self.ROW_H + 10
        if self.big:
            text, color, word = self.big
            a = ease_out((local - at_local(tl, entry, *word)) / 0.22)
            if a > 0:
                size = 96
                while d.textlength(text, font=font("impact.ttf", size)) > 930:
                    size -= 4
                text_center(d, BOX_W / 2, yb + 40 + (1 - a) * 30, text, font("impact.ttf", size), color + (int(255 * a),), 6,
                            (0, 0, 0, int(255 * a)))
        if LOOK != "minimal" and self.footer:
            text_center(d, BOX_W / 2, BOX_H - 56, self.footer, font("segoeui.ttf", 26), GREY + (255,))
        return img


# ------------------------------------------------------------------ real screenshots (profiles, chat)

def pixelate(im, boxes, cell=9):
    """Heavy mosaic over the given boxes: cheat product names, links and community tags never stay readable."""
    im = im.convert("RGBA")
    for x0, y0, x1, y1 in boxes:
        part = im.crop((x0, y0, x1, y1))
        small = part.resize((max(1, (x1 - x0) // cell), max(1, (y1 - y0) // cell)), Image.BILINEAR)
        im.paste(small.resize(part.size, Image.NEAREST), (x0, y0))
    return im


class ProfilesScene:
    """Real Discord profile screenshots, each popping in on a spoken word."""

    def __init__(self, top_label, shots, noses=None, sticker=None, sticker_r=64):
        self.top_label = top_label
        self.shots = shots  # list of (path, blur boxes, (word, n))
        # optional clown stickers: one ((x, y) in screenshot pixels, (word, n), delay s) per shot, popping on that
        # word; `sticker` is the image, `sticker_r` its half size in screenshot pixels
        self.noses = noses
        self.sticker = sticker
        self.sticker_r = sticker_r
        self._imgs = None
        self._k = []

    def _load(self):
        if self._imgs is None:
            self._imgs = []
            for path, boxes, _ in self.shots:
                im = pixelate(Image.open(path), boxes)
                h = 780
                self._k.append(h / im.height)
                self._imgs.append(im.resize((int(im.width * h / im.height), h), Image.LANCZOS))
        return self._imgs

    def _with_nose(self, pic, k, xy, r):
        """The clown sticker: the emoji at the avatar, `r` is its half size in output pixels (0 = not yet)."""
        out = pic.copy()
        size = max(2, int(2 * r))
        sticker = Image.open(self.sticker).convert("RGBA").resize((size, size), Image.LANCZOS)
        out.alpha_composite(sticker, (int(xy[0] * k - size / 2), int(xy[1] * k - size / 2)))
        return out

    def render(self, local, tl, entry):
        imgs = self._load()
        img = panel_bg().copy()
        label(img, self.top_label)
        total = sum(i.width for i in imgs) + 24 * (len(imgs) - 1)
        x = (BOX_W - total) / 2
        for idx, (pic, (_, _, word)) in enumerate(zip(imgs, self.shots)):
            a = ease_out((local - at_local(tl, entry, *word) + 0.04) / 0.16)
            if a > 0:
                if self.noses:
                    xy, nose_word, *delay = self.noses[idx]
                    n = snap((local - at_local(tl, entry, *nose_word) - (delay[0] if delay else 0.0)) / 0.16)
                    if n > 0:
                        pic = self._with_nose(pic, self._k[idx], xy, self.sticker_r * self._k[idx] * n)
                s = 1.12 - 0.12 * a
                p = pic.resize((int(pic.width * s), int(pic.height * s)), Image.BICUBIC) if s > 1.005 else pic
                cx = x + pic.width / 2
                img.alpha_composite(fade(p, a), (int(cx - p.width / 2), int(BOX_H / 2 + 24 - p.height / 2)))
            x += pic.width + 24
        return img


class ChatScene:
    """One real chat screenshot, with an optional big line landing on a spoken word."""

    def __init__(self, top_label, path, boxes, big=None, top=100, marks=()):
        self.top = top
        self.top_label = top_label
        self.path = path
        self.boxes = boxes
        self.big = big  # (text, color, (word, n))
        self.marks = marks  # ((x0, y0, x1, y1) in screenshot pixels, (word, n)): red frame drawn on that word
        self._img = None
        self._src_w = None

    def _load(self):
        if self._img is None:
            im = pixelate(Image.open(self.path), self.boxes)
            w = 930
            self._src_w = im.width
            self._img = im.resize((w, int(im.height * w / im.width)), Image.LANCZOS)
        return self._img

    def render(self, local, tl, entry):
        pic = self._load()
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        label(img, self.top_label)
        a = ease_out(local / 0.16)
        s = 1.1 - 0.1 * a
        p = pic.resize((int(pic.width * s), int(pic.height * s)), Image.BICUBIC) if s > 1.005 else pic
        cy = self.top + pic.height / 2
        img.alpha_composite(fade(p, a), (int(BOX_W / 2 - p.width / 2), int(cy - p.height / 2)))
        scale = pic.width / self._src_w
        for (x0, y0, x1, y1), word in self.marks:
            m = ease_out((local - at_local(tl, entry, *word)) / 0.12)
            if m > 0:
                ox, oy = BOX_W / 2 - pic.width / 2, self.top
                pad = 6 * (2 - m)
                d.rectangle((ox + x0 * scale - pad, oy + y0 * scale - pad, ox + x1 * scale + pad, oy + y1 * scale + pad),
                            outline=RED + (int(255 * m),), width=5)
        if self.big:
            text, color, word = self.big
            b = ease_out((local - at_local(tl, entry, *word)) / 0.2)
            if b > 0:
                size = 110
                while d.textlength(text, font=font("impact.ttf", size)) > 930:
                    size -= 4
                text_center(d, BOX_W / 2, self.top + pic.height + 34 + (1 - b) * 30, text, font("impact.ttf", size),
                            color + (int(255 * b),), 6, (0, 0, 0, int(255 * b)))
        return img
