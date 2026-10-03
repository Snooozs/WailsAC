"""Last-seconds short: three real cheat sessions on the test server, each ending in an automatic ban.

Hook idea from the owner (2026-10-03): "this cheater doesn't know it yet, but these are his last
four seconds on the server". The godmode clip runs 3.8 s from switching the cheat on to the kick, so
the countdown runs from 4.00 and hits zero on the kick frame. The owner's track "Angeklagt" has a
1.45 s silence right before its drop at 63.47 s; the music is placed so that silence is the last
second of the countdown and the drop lands on the kick.

v2 after owner feedback (voice too slow, video too long): voice 1.22x, pauses cut tight, the
fast-run session dropped (longest clip, 5.8 s, and banned under the type "NoClip", which would have
read like a wrong detection).

Content rules (VIDEO-SCHNITT.md section 3):
- The cheat menu's name is pixelated in every frame (footage.NameHider, checked frame by frame).
- Every timer and every "banned in X s" is measured from the recording itself: the first frame the
  menu toggle turns red, to the last game frame before the kick. Footage plays in real time.
- The ban dialogs are the real client screens. The mouse cursor is retouched out; on the freecam
  dialog that means its button is replaced by the identical, untouched button of the godmode dialog.
  The ban text itself is never edited. Only detection types are visible, never reasons.
- Claims: automatic bans, all detections in every plan, prices from plans.ts. Nothing comparative,
  nothing like "undetectable" or "never bypassed".

Recordings live in Videos\\Wails\\_input\\footage, the track in Videos\\Wails\\_input\\music (never in
the repo).

Voice: one ElevenLabs take of SPEECH (Marcus, last_seconds.mp3), re-timed without a new generation
by VOICE_PLAN, then rendered:
    py -m videos.last_seconds
    py build.py last_seconds --voice-file "%USERPROFILE%\\Videos\\Wails\\_builder\\voice\\last_seconds_v3.wav"
"""
from PIL import ImageDraw

from build import VIDEOS_ROOT, WORK
from footage import Footage, NameHider, still
from scenes import GREEN, RED, BanCardScene, BanWallScene, ChipsScene, ClipScene, CtaScene, PriceScene

# the text that was generated; kept for reference, the video uses the re-timed SCRIPT below
SPEECH = (
    "This cheater doesn't know it yet, but these are his last four seconds on this server. "
    '<break time="0.8s" /> God mode. Banned. <break time="0.6s" /> '
    "This one goes NoClip, thinking nobody's watching. "
    '<break time="2.5s" /> NoClip. Banned. <break time="0.6s" /> '
    "This one turns on fast run, so nobody can catch him. "
    '<break time="3.0s" /> Fast run. Banned. <break time="0.6s" /> '
    "And this one opens a freecam, to spy on everyone. "
    '<break time="3.0s" /> Freecam. Banned. <break time="0.8s" /> '
    "No admin online? Doesn't matter. Wails detects it and bans on its own, in seconds. "
    "God mode, NoClip, speed hacks, freecam, aimbot, spawners. Every plan comes with all detections. "
    "Fifteen euros a month, or lifetime for eighty. "
    "Wails A C dot E U. Link in bio."
)
SCRIPT = (
    "This cheater doesn't know it yet, but these are his last four seconds on this server. "
    "God mode. Banned. "
    "This one goes NoClip, thinking nobody's watching. NoClip. Banned. "
    "And this one opens a freecam, to spy on everyone. Freecam. Banned. "
    "No admin online? Doesn't matter. Wails detects it and bans on its own, in seconds. "
    "God mode, NoClip, speed hacks, freecam, aimbot, spawners. Every plan comes with all detections. "
    "Fifteen euros a month, or lifetime for eighty. "
    "Wails A C dot E U. Link in bio."
)

VOICE_SPEED = 1.22
# (start, end, gap after) in seconds of the generated take; ("after", i, s) = next piece starts s after
# piece i. Those three gaps give each clip exactly the screen time it needs to show the cheat going on
# (clip length = kick - toggle + 0.3 s lead + 0.18 s tail, plus 0.12 s anchor offsets).
VOICE_PLAN = [
    (0.10, 3.51, ("after", 0, 4.33)),   # hook          -> hook clip 4.6 s, countdown visible from 0.4 s
    (4.51, 5.00, 0.12),                 # God mode.
    (5.63, 6.03, 0.35),                 # Banned.
    (6.84, 7.97, 0.15),                 # This one goes NoClip,
    (8.32, 9.40, ("after", 3, 4.45)),   # thinking nobody's watching.
    (12.00, 12.37, 0.12),               # NoClip.
    (12.74, 13.08, 0.35),               # Banned.
    # 13.89-20.62: the fast-run lines, cut
    (21.46, 23.38, ("after", 7, 4.45)),  # And this one opens a freecam, to spy on everyone.
    (26.35, 26.79, 0.12),               # Freecam.
    (27.11, 27.44, 0.4),                # Banned.
    (28.35, 29.21, 0.18),               # No admin online?
    (29.96, 30.42, 0.15),               # Doesn't matter.
    (30.73, 32.54, 0.15),               # Wails detects it and bans on its own,
    (33.16, 36.84, 0.2),                # in seconds. God mode, ... spawners.
    (37.10, 38.57, 0.3),                # Every plan comes with all detections.
    (39.28, 40.15, 0.12),               # Fifteen euros a month,
    (40.73, 41.09, 0.1),                # or
    (41.55, 42.37, 0.3),                # lifetime for eighty.
    (42.98, 44.91, 0.25),               # Wails A C dot E U.
    (46.06, 46.75, 0.0),                # Link in bio.
]


def build_voice():
    import voice
    src = WORK / "voice" / "last_seconds.mp3"
    out = WORK / "voice" / "last_seconds_v3.wav"
    voice.respace(src, out, VOICE_SPEED, VOICE_PLAN)
    print(out)

MERGE = [
    (["GOD", "MODE"], "GODMODE"),
    (["WAILS", "A", "C", "DOT", "E", "U"], "WAILSAC.EU"),
    (["FIFTEEN", "EUROS"], "€15"),
    (["EIGHTY"], "€80"),
]

GOOD_WORDS = ["WAILS", "DETECTS", "OWN", "SECONDS#2", "ALL", "DETECTIONS", "€15", "€80", "LIFETIME",
              "WAILSAC.EU", "BIO"]

SLAMS = [
    ("BANNED", 1, "BANNED", RED, True),
    ("BANNED", 2, "BANNED", RED, True),
    ("BANNED", 3, "BANNED", RED, True),
    ("SECONDS", 2, "IN SECONDS", GREEN, False),
]
PUNCH = [("FOUR", 1), ("WAILS", 1), ("€15", 1), ("WAILSAC.EU", 1)]
SFX = []
DROP_AT = 63.47  # first frame of the drop in "Angeklagt (Instrumental).mp3", measured


def _music_start(tl):
    hook = tl.scenes[0]
    kick_t = hook["end"] - hook["scene"].tail
    return DROP_AT - kick_t


STYLE = {"music_file": "Angeklagt (Instrumental).mp3", "music_start": _music_start, "grade": "red",
         "border": (255, 38, 38), "music_lufs": -19, "duck_db": 10, "box_intro": False}

# ------------------------------------------------------------------ footage

INPUT = VIDEOS_ROOT / "_input" / "footage"
HIDER = NameHider((INPUT / "godmode.mp4", 4.0, (595, 125, 712, 178)))
CROP = (300, 0, 1040, 936)

# toggle = first frame the menu switch turns red, kick = last game frame; both measured at 60 fps.
# Freecam is the exception: its menu switch only arms a hotkey, so "on" is the first freecam frame
# (the camera leaves the ped at 3.50 s).
GODMODE = Footage("godmode", INPUT / "godmode.mp4", 0.3, 7.2, CROP, HIDER, lift=1.35)
NOCLIP = Footage("noclip", INPUT / "noclip.mp4", 5.0, 13.2, CROP, HIDER, lift=1.25)
FREECAM = Footage("freecam", INPUT / "freecam.mp4", 0.3, 7.8, (260, 0, 1040, 936), HIDER)
# fastrun.mp4 (toggle 6.583, kick 12.417, banned as type "NoClip") is measured but not used in v2
TIMES = {"godmode": (2.967, 6.733), "noclip": (8.917, 12.85), "freecam": (3.5, 7.433)}

DIALOG_BOX = (660, 378, 1262, 702)
DIALOG_AT = {"godmode": 11.6, "noclip": 16.9, "freecam": 12.0}


def _dialog(name):
    def load():
        im = still(INPUT / f"{name}.mp4", DIALOG_AT[name], DIALOG_BOX)
        d = ImageDraw.Draw(im)
        if name == "noclip":
            # cursor resting in the empty body area: paint it over with the body colour next to it
            d.rectangle((424, 158, 454, 194), fill=im.getpixel((485, 176)))
        if name == "freecam":
            # cursor hovering the close button: use the identical, untouched button of another dialog
            clean = still(INPUT / "godmode.mp4", DIALOG_AT["godmode"], DIALOG_BOX)
            box = (16, 230, 588, 286)
            im.paste(clean.crop(box), box[:2])
        return im
    return load


def _clip(footage, cheat, mode="stopwatch", teaser=None):
    toggle, kick = TIMES[footage.key]
    return ClipScene(footage, toggle, kick, cheat, mode=mode, teaser=teaser)


def _card(name, cheat):
    toggle, kick = TIMES[name]
    return BanCardScene(_dialog(name), cheat, kick - toggle)


_hook = _clip(GODMODE, "GODMODE", mode="countdown", teaser="HE HAS NO IDEA")

SCENES = [
    (None, 0, _hook),
    ("GODMODE", 1, _card("godmode", "GODMODE")),
    ("THIS", 3, _clip(NOCLIP, "NOCLIP")),
    ("NOCLIP", 2, _card("noclip", "NOCLIP")),
    ("AND", 1, _clip(FREECAM, "FREECAM")),
    ("FREECAM", 2, _card("freecam", "FREECAM")),
    ("NO", 1, BanWallScene([_dialog(n) for n in ("godmode", "noclip", "freecam")],
                           "NO ADMIN NEEDED", "DETECTED AND BANNED AUTOMATICALLY")),
    ("GODMODE", 2, ChipsScene([("GODMODE", ("GODMODE", 2)), ("NOCLIP", ("NOCLIP", 3)),
                               ("SPEED HACKS", ("SPEED", 1)), ("FREECAM", ("FREECAM", 3)),
                               ("AIMBOT", ("AIMBOT", 1)), ("SPAWNERS", ("SPAWNERS", 1))],
                              "ALL DETECTIONS  ·  EVERY PLAN", ("EVERY", 1), "INCLUDED IN EVERY PLAN")),
    ("€15", 1, PriceScene()),
    ("WAILSAC.EU", 1, CtaScene()),
]


def extra_sfx(tl):
    """Clock ticks for the countdown and a click whenever a cheat gets switched on."""
    cues = []
    for entry in tl.scenes:
        scene = entry["scene"]
        if not isinstance(scene, ClipScene):
            continue
        src0 = scene.src_time(0.0, entry)
        kick_t = entry["start"] + scene.kick - src0
        cues.append(("click", entry["start"] + scene.toggle - src0, -6))
        if scene.mode == "countdown":
            # one tick per second, twice per second in the last two: the music is silent there
            for k in (4.0, 3.0, 2.0, 1.5, 1.0, 0.5):
                cues.append(("tick", kick_t - k, -8))
    return cues


if __name__ == "__main__":
    build_voice()
