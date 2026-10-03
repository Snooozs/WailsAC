"""Support-reviews short: real reviews of another FiveM anticheat, then what Wails does instead.

Content rules (VIDEO-SCHNITT.md section 3, owner discussion 2026-10-03):
- The competitor is never named, not in voice, not on screen. Reviewer names, avatars, badges and
  @staff mentions are hidden; the review text is quoted exactly as written.
- The mixed review is shown in full, including its positive lines, not only the 1/10.
- The "fraud / refund" review is deliberately left out (repeats a fraud accusation; and Wails has a
  no-refund policy itself).
- The competitor's Discord banner is shown only so blurred that neither name nor logo is readable
  (the screenshot lives in Videos\Wails\_input, never in the repo). No "better detections than X":
  an unprovable comparison (VIDEO-SCHNITT.md). Wails claims are absolute, never comparative.
- Every Wails claim is covered by discord-bot/src/support-knowledge.js: crypto is instant (PayPal and
  gift cards are manual, said on screen), AI answers tickets right away, a human takes over on request.
  No promise how fast a human answers.
"""
import math

from PIL import Image, ImageDraw, ImageFilter

from scenes import (BOX_H, BOX_W, GREEN, GREY, RED, WHITE, CollageScene, DiscordCard, ReviewScene,
                    check_mark, down_arrow, ease_out, fade, font, label, panel_bg, text_center)

SCRIPT = (
    "Three weeks waiting for a premium verify. Tickets closed again and again. Days without an answer. "
    "These are real reviews of a FiveM anticheat. And even the happy customer gives support a one out of ten. "
    "Good detections don't help you when the support doesn't. "
    "That's why Wails gives you both. Strong detections, and real support. "
    "With Wails, you pay with crypto and your license is active instantly. "
    "Add three lines to your server cfg, enter your server IP in the dashboard, and you're set up. "
    "Got a question? Open a ticket and our AI answers right away. "
    "Need a human? One click and the team takes over. "
    "Every plan comes with all detections, Multistream and the full dashboard. "
    "Fifteen euros a month, or lifetime for eighty. "
    "Wails A C dot E U. Link in bio."
)

MERGE = [
    (["SERVER", "CFG"], "SERVER.CFG"),
    (["WAILS", "A", "C", "DOT", "E", "U"], "WAILSAC.EU"),
    (["ONE", "OUT", "OF", "TEN"], "1/10"),
    (["FIFTEEN", "EUROS"], "€15"),
    (["EIGHTY"], "€80"),
]

GOOD_WORDS = ["WAILS", "CRYPTO", "ACTIVE", "INSTANTLY", "SET", "UP", "AI", "RIGHT", "AWAY", "HUMAN",
              "TEAM", "TAKES", "OVER", "ALL", "MULTISTREAM", "DASHBOARD", "€15", "€80", "LIFETIME",
              "WAILSAC.EU", "BIO", "BOTH", "STRONG", "DETECTIONS#2", "DETECTIONS#3",
              "REAL#2", "SUPPORT#3"]

SLAMS = [
    ("BOTH", 1, "BOTH", GREEN, True),
    ("INSTANTLY", 1, "INSTANTLY", GREEN, True),
    ("CLICK", 1, "ONE CLICK", WHITE, True),
]
PUNCH = [("1/10", 1), ("INSTANTLY", 1), ("AI", 1), ("€15", 1), ("WAILSAC.EU", 1)]
SFX = [("ding", "ACTIVE", 1, -12), ("click", "CLICK", 1, -4)]
STYLE = {"music_file": "ICH VERACHTE (Instrumental).mp3", "music_start": 8.0, "key": 0, "grade": "red", "border": (255, 38, 38), "music_lufs": -19, "duck_db": 10}
HOOK_SECONDS = 1.5

REVIEW_LABEL = "REAL REVIEW  ·  ANOTHER FIVEM ANTICHEAT"
NAMES_HIDDEN = "names hidden  ·  quoted as written"

# ------------------------------------------------------------------ the reviews (verbatim)

NADAV = DiscordCard(
    101, "8/12/2026 2:09 PM",
    '1/10 Support. I wasted 21 full days waiting for "premium verify." After waiting that long for {M} '
    "to confirm that I paid 100 euros for 1 month and premium installation, I then waited 2 more days "
    "for {M}. He helped me with the installation quickly, but the next day he went on vacation. After "
    "that, I started having issues with the anti-cheat system. I waited an additional 4 days for a "
    "response and, by that time, I only had 1 day left of my 1-month subscription.",
    highlights=[("1/10 Support.", RED, 0.25, 0.3),
                ('I wasted 21 full days waiting for "premium verify."', RED, 0.55, 0.9)],
    name_width=120, name_color=(170, 140, 220))

VANITA = DiscordCard(
    102, "9/28/2026 11:36 PM",
    "-1000/10 Closed my ticket a thousand times. Staff extremely unprofessional. Dont answer properly "
    "customer questions. Im tired of seeking any help from someone here. A shame a bought this for a lifetime.",
    highlights=[("Closed my ticket a thousand times.", RED, 0.25, 0.6)],
    name_width=110, name_color=(220, 130, 150))

LURIAAX = DiscordCard(
    103, "9/26/2026 6:56 PM",
    "0/10 waiting since 15 sept my premium and they still close my tickets",
    highlights=[("they still close my tickets", RED, 0.25, 0.5)],
    name_width=110, name_color=(200, 200, 200))

YD = DiscordCard(
    104, "9/30/2026 5:18 PM",
    "Support needs work\nIt's a bad experience having to wait days for a response\nThis is FiveM",
    highlights=[("having to wait days for a response", RED, 0.2, 0.55)],
    name_width=60, name_color=(200, 200, 210))

GODSADAM = DiscordCard(
    105, "9/5/2026 5:18 PM",
    "10/10 about troll, spawn cars, free cam, atc\n8/10 Administration site abilities\n"
    "3/10 about aim bot - silent aim\n1/10 technical support\n\nIn general the best one currently on the market.",
    highlights=[("In general the best one currently on the market.", GREEN, 0.35, 0.6),
                ("1/10 technical support", RED, ("1/10", 1), 0.45)],
    name_width=150, name_color=(230, 160, 90))


# ------------------------------------------------------------------ Wails scenes

def _local(tl, entry, word, n=1):
    return tl.at(word, n) - entry["start"]


def _cross(d, cx, cy, size, progress, color, width=12):
    h = size * 0.42 * progress
    if progress > 0:
        d.line((cx - h, cy - h, cx + h, cy + h), fill=color, width=width)
        d.line((cx - h, cy + h, cx + h, cy - h), fill=color, width=width)


def _row(d, y, text, ok, a, mark_progress):
    color = GREEN if ok else RED
    fill = (10, 40, 24, int(235 * a)) if ok else (45, 10, 12, int(235 * a))
    d.rectangle((90, y, 910, y + 130), fill=fill, outline=color + (int(255 * a),), width=4)
    size = 92
    while d.textlength(text, font=font("impact.ttf", size)) > 660:
        size -= 4
    d.text((220, y + 65 - size * 0.6), text, font=font("impact.ttf", size), fill=WHITE + (int(255 * a),))
    (check_mark if ok else _cross)(d, 155, y + 65, 80, mark_progress, color, 14)


class BannerScene:
    """The other anticheat's Discord header, blurred until neither name nor logo is readable."""

    def __init__(self):
        from build import VIDEOS_ROOT
        src = Image.open(VIDEOS_ROOT / "_input" / "server_banner.png").convert("RGB")
        src = src.crop((0, 34, src.width, src.height))  # drop the server-name line entirely
        height = 400
        width = int(src.width * height / src.height)
        src = src.resize((width, height), Image.LANCZOS)
        left = (width - BOX_W) // 2
        src = src.crop((left, 0, left + BOX_W, height))
        self.banner = src.filter(ImageFilter.GaussianBlur(30)).convert("RGBA")

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        img.alpha_composite(fade(self.banner, ease_out(local / 0.3)), (0, 40))
        label(img, "ANOTHER FIVEM ANTICHEAT", y=60, color=WHITE)
        d = ImageDraw.Draw(img)
        y0 = 80 + self.banner.height
        for i, (text, ok, word) in enumerate((("DETECTIONS", True, ("DETECTIONS", 1)),
                                              ("SUPPORT", False, ("SUPPORT", 2)))):
            t = _local(tl, entry, *word) - 0.1
            a = ease_out((local - t) / 0.2)
            if a > 0:
                _row(d, y0 + i * 160, text, ok, a, ease_out((local - t - 0.15) / 0.25))
        return img


class BothScene:
    def __init__(self):
        from build import REPO
        logo = Image.open(REPO / "Logos/wails_logo_transparent_weie_schrift.png").convert("RGBA")
        logo = logo.crop(logo.getbbox())
        logo.thumbnail((300, 220), Image.LANCZOS)
        self.logo = logo

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        img.alpha_composite(fade(self.logo, ease_out(local / 0.3)), ((BOX_W - self.logo.width) // 2, 40))
        d = ImageDraw.Draw(img)
        text_center(d, 500, 290, "WAILS HAS BOTH", font("impact.ttf", 104), WHITE, 6)
        for i, (text, word) in enumerate((("STRONG DETECTIONS", ("STRONG", 1)), ("REAL SUPPORT", ("SUPPORT", 3)))):
            t = _local(tl, entry, *word) - 0.1
            a = ease_out((local - t) / 0.2)
            if a > 0:
                _row(d, 470 + i * 170, text, True, a, ease_out((local - t - 0.15) / 0.25))
        return img


class CryptoScene:
    def render(self, local, tl, entry):
        img = panel_bg().copy()
        label(img, "LICENSE")
        d = ImageDraw.Draw(img)
        a = ease_out(local / 0.3)
        d.rectangle((90, 110, 910, 300), fill=(30, 12, 14, int(255 * a)), outline=RED + (int(255 * a),), width=4)
        text_center(d, 500, 150, "PAY WITH CRYPTO", font("impact.ttf", 96), WHITE + (int(255 * a),))
        if local > 0.3:
            down_arrow(d, 500, 330, 110, RED)
        t2 = _local(tl, entry, "LICENSE")
        b = ease_out((local - t2) / 0.3)
        if b > 0:
            d.rectangle((90, 480, 910, 690), fill=(10, 40, 24, int(255 * b)), outline=GREEN + (int(255 * b),), width=4)
            text_center(d, 560, 528, "LICENSE ACTIVE", font("impact.ttf", 100), WHITE + (int(255 * b),))
            check_mark(d, 175, 585, 90, ease_out((local - _local(tl, entry, "INSTANTLY")) / 0.25), GREEN, 16)
        text_center(d, 500, 770, "crypto checkout is automatic  ·  PayPal and gift cards", font("segoeui.ttf", 27), GREY)
        text_center(d, 500, 808, "are handled manually by the team", font("segoeui.ttf", 27), GREY)
        return img


CFG_LINES = [
    [("add_ace", (86, 156, 214)), (" resource.Wails command allow", (220, 220, 220))],
    [("add_unsafe_child_process_permission", (86, 156, 214)), (' "Wails"', (206, 145, 120))],
    [("add_unsafe_worker_permission", (86, 156, 214)), (' "Wails"', (206, 145, 120))],
    [("ensure", (86, 156, 214)), (" Wails", (220, 220, 220))],
]


class CfgScene:
    def render(self, local, tl, entry):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        text_center(d, 500, 60, "3 LINES", font("impact.ttf", 120), WHITE, 6)
        x0, y0, x1, y1 = 40, 250, 960, 700
        d.rectangle((x0, y0, x1, y1), fill=(30, 30, 30))
        d.rectangle((x0, y0, x1, y0 + 56), fill=(45, 45, 48))
        for i, c in enumerate(((255, 95, 86), (255, 189, 46), (39, 201, 63))):
            d.ellipse((x0 + 22 + i * 32, y0 + 18, x0 + 42 + i * 32, y0 + 38), fill=c)
        d.text((x0 + 140, y0 + 12), "server.cfg", font=font("segoeui.ttf", 28), fill=(200, 200, 200))
        f = font("consola.ttf", 31)
        chars = int((local - 0.2) * 70)
        y = y0 + 90
        for n, line in enumerate(CFG_LINES):
            d.text((x0 + 20, y), str(n + 1), font=f, fill=(110, 110, 110))
            x = x0 + 70
            for text, col in line:
                show = text[: max(0, chars)]
                chars -= len(text)
                d.text((x, y), show, font=f, fill=col)
                x += d.textlength(text, font=f)
            if n < 3 and local > 0.2 + sum(len(t) for l in CFG_LINES[: n + 1] for t, _ in l) / 70:
                d.rectangle((x0 + 4, y + 4, x0 + 9, y + 34), fill=RED)
            y += 58
        text_center(d, 500, 760, "before ensure Wails  ·  then one full restart", font("segoeui.ttf", 30), GREY)
        return img


class IpScene:
    IP = "203.0.113.24"  # documentation range, not a real server

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        label(img, "WAILS DASHBOARD")
        d = ImageDraw.Draw(img)
        d.rectangle((70, 110, 930, 560), fill=(14, 14, 16), outline=(60, 60, 66), width=2)
        d.text((110, 140), "Server Details", font=font("segoeuib.ttf", 46), fill=WHITE)
        d.text((110, 240), "Server IP", font=font("segoeui.ttf", 32), fill=GREY)
        d.rectangle((110, 290, 890, 370), fill=(24, 24, 28), outline=RED, width=2)
        n = int(max(0, local - 0.25) * 16)
        typed = self.IP[:n]
        f = font("consola.ttf", 40)
        d.text((134, 310), typed, font=f, fill=WHITE)
        if int(local * 2.5) % 2 == 0:
            cx = 134 + d.textlength(typed, font=f) + 2
            d.rectangle((cx, 312, cx + 3, 352), fill=WHITE)
        saved = n >= len(self.IP) + 4
        d.rectangle((110, 420, 330, 500), fill=GREEN if saved else RED)
        text_center(d, 220, 436, "Saved" if saved else "Save", font("segoeuib.ttf", 34), WHITE)
        t = _local(tl, entry, "SET")
        a = ease_out((local - t) / 0.25)
        if a > 0:
            check_mark(d, 330, 700, 110, a, GREEN, 18)
            d.text((420, 640), "SET UP", font=font("impact.ttf", 110), fill=WHITE + (int(255 * a),),
                   stroke_width=5, stroke_fill=(0, 0, 0))
        return img


def _bubble(img, d, y, name, name_color, tag, text, avatar):
    img.alpha_composite(avatar, (40, y))
    d.text((122, y), name, font=font("segoeuib.ttf", 34), fill=name_color)
    x = 122 + d.textlength(name, font=font("segoeuib.ttf", 34)) + 12
    if tag:
        d.rectangle((x, y + 6, x + 52, y + 36), fill=RED)
        text_center(d, x + 26, y + 6, tag, font("segoeuib.ttf", 22), WHITE)
    f = font("segoeui.ttf", 35)
    lines, cur = [], ""
    for word in text.split(" "):
        test = (cur + " " + word).strip()
        if d.textlength(test, font=f) > 840:
            lines.append(cur)
            cur = word
        else:
            cur = test
    lines.append(cur)
    for i, line in enumerate(lines):
        d.text((122, y + 46 + i * 46), line, font=f, fill=(219, 222, 225))
    return y + 46 + len(lines) * 46 + 30


def _avatar(kind):
    av = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    ad = ImageDraw.Draw(av)
    if kind == "you":
        ad.ellipse((0, 0, 63, 63), fill=(88, 101, 242))
        text_center(ad, 32, 12, "YOU", font("segoeuib.ttf", 20), WHITE)
    else:
        ad.ellipse((0, 0, 63, 63), fill=(20, 8, 10), outline=RED, width=3)
        text_center(ad, 32, 8, "W", font("impact.ttf", 40), RED)
    return av


QUESTION = "How do I install Wails on my server?"
ANSWER = ("Add the three lines from the docs to your server.cfg, enter your server IP in the dashboard "
          "and restart FXServer once. Want me to walk you through it?")


class ChatScene:
    def __init__(self, human=False):
        self.human = human

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        d.rectangle((0, 0, BOX_W, 70), fill=(30, 31, 34))
        d.text((30, 14), "# your-ticket", font=font("segoeuib.ttf", 32), fill=(200, 200, 205))
        d.text((BOX_W - 250, 22), "illustration", font=font("segoeui.ttf", 24), fill=GREY)
        y = 110
        if not self.human:
            if local > 0.1:
                y = _bubble(img, d, y, "You", (220, 220, 225), None, QUESTION, _avatar("you"))
            t_ans = _local(tl, entry, "ANSWERS") - 0.1
            if 0.5 < local < t_ans:
                d.text((122, y), "Wails Support is typing" + "." * (1 + int(local * 4) % 3),
                       font=font("segoeui.ttf", 26), fill=GREY)
            elif local >= t_ans:
                _bubble(img, d, y, "Wails Support", RED, "AI", ANSWER, _avatar("w"))
            return img
        y = _bubble(img, d, y, "You", (220, 220, 225), None, "I need a human for my payment.", _avatar("you"))
        t_click = _local(tl, entry, "CLICK")
        clicked = local >= t_click
        bx0, by0, bx1, by1 = 122, y + 10, 520, y + 90
        d.rectangle((bx0, by0, bx1, by1), fill=(150, 20, 20) if clicked else RED)
        text_center(d, (bx0 + bx1) / 2, by0 + 18, "Talk to a human", font("segoeuib.ttf", 34), WHITE)
        # cursor glides onto the button, then clicks
        p = ease_out((local - 0.1) / max(0.2, t_click - 0.2))
        cx = 900 + (bx0 + 230 - 900) * p
        cy = 820 + (by0 + 50 - 820) * p
        d.polygon([(cx, cy), (cx, cy + 46), (cx + 12, cy + 35), (cx + 22, cy + 56), (cx + 30, cy + 52),
                   (cx + 20, cy + 32), (cx + 36, cy + 32)], fill=WHITE, outline=(0, 0, 0))
        if clicked:
            a = ease_out((local - t_click - 0.15) / 0.3)
            check_mark(d, 165, by1 + 100, 60, a, GREEN, 10)
            d.text((215, by1 + 70), "Human support requested", font=font("segoeuib.ttf", 34),
                   fill=GREEN + (int(255 * a),))
            d.text((215, by1 + 118), "a team member takes over this ticket", font=font("segoeui.ttf", 28),
                   fill=GREY + (int(255 * a),))
        return img


class FeaturesScene:
    def __init__(self):
        from build import REPO
        src = Image.open(REPO / "Panel/apps/web/public/showcase/multistream-live-hq.png").convert("RGBA")
        # crop away the bottom-left nickname label and the minimap (VIDEO-SCHNITT.md: never show that label)
        src = src.crop((0, 0, 1686, 730))
        self.shot = src.resize((1000, int(730 * 1000 / 1686)), Image.LANCZOS)

    def render(self, local, tl, entry):
        img = panel_bg().copy()
        img.alpha_composite(fade(self.shot, ease_out(local / 0.3)), (0, 40))
        d = ImageDraw.Draw(img)
        d.rectangle((0, 40, BOX_W - 1, 40 + self.shot.height), outline=RED, width=3)
        chips = [("ALL DETECTIONS", ("ALL", 1)), ("MULTISTREAM", ("MULTISTREAM", 1)), ("FULL DASHBOARD", ("DASHBOARD", 2))]
        y = 40 + self.shot.height + 40
        for text, (w, n) in chips:
            a = ease_out((local - _local(tl, entry, w, n) + 0.05) / 0.2)
            if a > 0:
                f = font("impact.ttf", 72)
                tw = d.textlength(text, font=f)
                x = 500 - (tw + 110) / 2 + (1 - a) * 120
                d.rectangle((x, y, x + tw + 110, y + 92), fill=(10, 40, 24, int(240 * a)), outline=GREEN + (int(255 * a),), width=3)
                check_mark(d, x + 46, y + 46, 44, a, GREEN, 8)
                d.text((x + 86, y + 6), text, font=f, fill=WHITE + (int(255 * a),))
            y += 112
        return img


class PriceScene:
    def render(self, local, tl, entry, dim=False):
        img = panel_bg().copy()
        d = ImageDraw.Draw(img)
        label(img, "PRICING")
        tiles = [("1 MONTH", "€15", ("€15", 1), 70), ("LIFETIME", "€80", ("€80", 1), 520)]
        for title, price, (w, n), x in tiles:
            a = ease_out((local - _local(tl, entry, w, n) + 0.1) / 0.25)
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


def hook(t):
    from build import BOX, H, W
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    a = 1.0 if t < 1.3 else max(0.0, 1 - (t - 1.3) / 0.2)
    panel = Image.new("RGBA", (W, BOX[3] - BOX[1] + 40), (8, 4, 5, int(250 * a)))
    d = ImageDraw.Draw(panel)
    s = 1.35 - 0.35 * ease_out(t / 0.15)
    f = font("impact.ttf", int(380 * s))
    text_center(d, W / 2, 120 - (s - 1) * 200, "1/10", f, RED + (int(255 * a),), 10, (0, 0, 0))
    text_center(d, W / 2, 560, "SUPPORT", font("impact.ttf", 170), WHITE + (int(255 * a),), 8, (0, 0, 0))
    text_center(d, W / 2, 790, "real reviews  ·  names hidden", font("segoeuib.ttf", 40), GREY + (int(255 * a),))
    layer.alpha_composite(panel, (0, BOX[1] - 20))
    return layer


_price = PriceScene()
SCENES = [
    (None, 0, ReviewScene([(NADAV, 1.35)], REVIEW_LABEL, NAMES_HIDDEN)),
    ("TICKETS", 1, ReviewScene([(VANITA, 0.0), (LURIAAX, 0.7)], REVIEW_LABEL, NAMES_HIDDEN)),
    ("DAYS", 1, ReviewScene([(YD, 0.0)], REVIEW_LABEL, NAMES_HIDDEN)),
    ("THESE", 1, CollageScene([(NADAV, 280, 250, -6, 0.52), (VANITA, 730, 190, 5, 0.55),
                               (LURIAAX, 300, 700, 4, 0.6), (YD, 720, 690, -5, 0.6)],
                              "REAL REVIEWS", "another FiveM anticheat  ·  names hidden")),
    ("EVEN", 1, ReviewScene([(GODSADAM, 0.0)], "EVEN THE HAPPY ONES", NAMES_HIDDEN)),
    ("GOOD", 1, BannerScene()),
    ("THAT’S", 1, BothScene()),
    ("WITH", 1, CryptoScene()),
    ("ADD", 1, CfgScene()),
    ("ENTER", 1, IpScene()),
    ("GOT", 1, ChatScene()),
    ("NEED", 1, ChatScene(human=True)),
    ("EVERY", 1, FeaturesScene()),
    ("€15", 1, _price),
    ("WAILSAC.EU", 1, CtaScene()),
]
