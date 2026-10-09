"""Voice-over with per-word timings.

Two backends, same output: an audio file plus, for every word of the script, its start time.

- elevenlabs: the real voice ("Marcus", eleven_multilingual_v2). One generation per script text; the
  result is cached under the work dir and never regenerated while the text is unchanged, because
  every call costs credits. The key comes from ELEVENLABS_API_KEY (process env, or the user env in
  HKCU\\Environment so a `setx` works without restarting anything). It is never printed.
- zira: Windows' built-in voice, offline. Only for previews of timing and layout.
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import urllib.request
from pathlib import Path

ELEVEN_VOICE = "y0s2ExEMuum3muUnA6Zd"
ELEVEN_MODEL = "eleven_multilingual_v2"


def script_words(text):
    return [(m.group(0), m.start(), m.end()) for m in re.finditer(r"\S+", text)]


def _api_key():
    key = os.environ.get("ELEVENLABS_API_KEY")
    if key:
        return key.strip()
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
            return str(winreg.QueryValueEx(k, "ELEVENLABS_API_KEY")[0]).strip()
    except OSError:
        return None


def _cache_name(backend, text):
    return f"{backend}-{hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]}"


def _elevenlabs(text, out_dir):
    key = _api_key()
    if not key:
        raise SystemExit("ELEVENLABS_API_KEY is not set (process env or user env).")
    url = (f"https://api.elevenlabs.io/v1/text-to-speech/{ELEVEN_VOICE}/with-timestamps"
           "?output_format=mp3_44100_128")
    body = json.dumps({"text": text, "model_id": ELEVEN_MODEL}).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "xi-api-key": key, "Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read())
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:300]
        raise SystemExit(f"ElevenLabs HTTP {err.code}: {detail}")
    audio = out_dir / "voice.mp3"
    audio.write_bytes(base64.b64decode(data["audio_base64"]))
    al = data["alignment"]
    chars = al["characters"]
    if "".join(chars) != text:
        raise SystemExit("ElevenLabs alignment does not match the script text")
    starts = {}
    for word, s, e in script_words(text):
        starts[s] = (al["character_start_times_seconds"][s], al["character_end_times_seconds"][e - 1])
    return audio, starts


ZIRA_PS = r"""
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Zira Desktop')
$s.Rate = 1
$events = New-Object System.Collections.ArrayList
$s.add_SpeakProgress({ param($sender, $e) [void]$events.Add(@{ c = $e.CharacterPosition; ms = $e.AudioPosition.TotalMilliseconds }) })
$s.SetOutputToWaveFile($env:WAILS_ZIRA_OUT)
$s.Speak([IO.File]::ReadAllText($env:WAILS_ZIRA_TEXT))
$s.Dispose()
$events | ConvertTo-Json -Compress | Set-Content -Encoding utf8 $env:WAILS_ZIRA_JSON
"""


def _zira(text, out_dir):
    audio = out_dir / "voice.wav"
    (out_dir / "text.txt").write_text(text, encoding="utf-8")
    env = dict(os.environ, WAILS_ZIRA_OUT=str(audio), WAILS_ZIRA_TEXT=str(out_dir / "text.txt"),
               WAILS_ZIRA_JSON=str(out_dir / "events.json"))
    subprocess.run(["powershell", "-NoProfile", "-Command", ZIRA_PS], env=env, check=True)
    events = json.loads((out_dir / "events.json").read_text(encoding="utf-8-sig"))
    by_char = {int(ev["c"]): ev["ms"] / 1000.0 for ev in events}
    words = script_words(text)
    starts = {}
    last = 0.0
    for i, (word, s, e) in enumerate(words):
        # SAPI reports some tokens merged; fall back to the last known time for those
        t = by_char.get(s)
        if t is None:
            t = last + 0.05
        starts[s] = [t, None]
        last = t
    keys = sorted(starts)
    for a, b in zip(keys, keys[1:]):
        starts[a][1] = starts[b][0] - 0.02
    starts[keys[-1]][1] = starts[keys[-1]][0] + 0.5
    return audio, {k: tuple(v) for k, v in starts.items()}


# ------------------------------------------------------------------ external voice file (connector)

SPELLED = {"a": 1, "c": 1, "e": 1, "u": 1, "ip": 2, "ai": 2, "cfg": 3, "fivem": 2, "euros": 2,
           "multistream": 3, "anticheat": 3, "lifetime": 2}


def _weight(word):
    w = re.sub(r"[^a-z']", "", word.lower())
    if w in SPELLED:
        syl = SPELLED[w]
    else:
        syl = max(1, len(re.findall(r"[aeiouy]+", w)) - (1 if w.endswith("e") and len(w) > 3 else 0))
    return syl + 0.35


def _speech_segments(audio_path, min_gap=0.13):
    import numpy as np
    import imageio_ffmpeg
    raw = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", str(audio_path), "-ac", "1",
                          "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(raw, dtype=np.float32)
    hop = 160
    rms = np.sqrt(np.convolve(a ** 2, np.ones(hop * 2) / (hop * 2), mode="same")[::hop])
    thr = rms.max() * 10 ** (-35 / 20)
    on = rms > thr
    segs, start = [], None
    for i, v in enumerate(on):
        t = i * hop / 16000
        if v and start is None:
            start = t
        elif not v and start is not None:
            segs.append([start, t])
            start = None
    if start is not None:
        segs.append([start, len(a) / 16000])
    merged = [segs[0]]
    for s, e in segs[1:]:
        if s - merged[-1][1] < min_gap:
            merged[-1][1] = e
        else:
            merged.append([s, e])
    return [s for s in merged if s[1] - s[0] > 0.05]


def align_to_audio(text, audio_path):
    """Word start/end times for a known script on a clean TTS take, without an ASR model.

    Pauses in the audio give the phrase boundaries; phrases from the script (split at . , ?) are
    matched to runs of speech segments by dynamic programming, then words are spread over their run
    by syllable weight. Accurate at phrase level, roughly +-0.1 s inside a phrase.
    """
    import math
    words = script_words(text)
    weights = [_weight(w) for w, _, _ in words]
    segs = _speech_segments(audio_path, min_gap=0.08)
    sd = [e - s for s, e in segs]
    rate = sum(sd) / sum(weights)
    N, S = len(words), len(segs)
    INF = float("inf")
    # cost[i][j]: first i words placed on the first j speech segments (each used segment gets >= 1 word,
    # a short segment may stay empty: breath or click)
    cost = [[INF] * (S + 1) for _ in range(N + 1)]
    back = [[None] * (S + 1) for _ in range(N + 1)]
    cost[0][0] = 0.0
    for j in range(S):
        for i in range(N + 1):
            c0 = cost[i][j]
            if c0 == INF:
                continue
            if sd[j] < 0.25 and c0 + 1.0 < cost[i][j + 1]:
                cost[i][j + 1] = c0 + 1.0
                back[i][j + 1] = (i, j)
            w = 0.0
            for ni in range(i + 1, min(N, i + 14) + 1):
                w += weights[ni - 1]
                c = c0 + math.log(sd[j] / (w * rate)) ** 2
                if not words[ni - 1][0][-1] in ".,?!" and ni < N:
                    c += 0.25
                if c < cost[ni][j + 1]:
                    cost[ni][j + 1] = c
                    back[ni][j + 1] = (i, j)
    if cost[N][S] == INF:
        raise SystemExit("could not align script to audio")
    plan, i, j = [], N, S
    while (i, j) != (0, 0):
        pi, pj = back[i][j]
        if i > pi:
            plan.append((pi, i, pj))
        i, j = pi, pj
    starts = {}
    for a, b, seg in reversed(plan):
        s, e = segs[seg]
        scale = (e - s) / sum(weights[a:b])
        t = s
        for k in range(a, b):
            starts[words[k][1]] = (t, t + weights[k] * scale)
            t += weights[k] * scale
    return starts


def respace(src, out, speed, plan, pad=(0.04, 0.07)):
    """Re-time a finished take without a new generation: speed it up (pitch kept), keep only the
    listed pieces and put new silences between them.

    plan: list of (start, end, gap) in seconds of the *source* take. gap is the silence after the piece
    in output seconds, or ("after", i, seconds): the next piece starts `seconds` after piece i started
    (used where a clip needs a fixed amount of screen time). Pieces should start and end in silence.
    """
    import numpy as np
    import imageio_ffmpeg
    sr = 44100
    raw = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", str(src), "-af", f"atempo={speed}",
                          "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(raw, dtype=np.float32)
    out_parts, starts, t = [], [], 0.0
    for i, (s, e, gap) in enumerate(plan):
        lo = max(0, int((s / speed - pad[0]) * sr))
        hi = min(len(a), int((e / speed + pad[1]) * sr))
        piece = a[lo:hi].copy()
        fade = int(0.004 * sr)
        piece[:fade] *= np.linspace(0, 1, fade, dtype=np.float32)
        piece[-fade:] *= np.linspace(1, 0, fade, dtype=np.float32)
        starts.append(t)
        out_parts.append(piece)
        t += len(piece) / sr
        if isinstance(gap, tuple):
            _, ref, seconds = gap
            gap = max(0.1, starts[ref] + seconds - t)
        out_parts.append(np.zeros(int(gap * sr), dtype=np.float32))
        t += gap
    data = np.concatenate(out_parts)
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y", "-f", "f32le", "-ar", str(sr), "-ac", "1",
                    "-i", "-", str(out)], input=data.tobytes(), check=True)
    return starts


def whisper_align(text, audio_path, model_name="small.en"):
    """Word start/end times of a known script, measured by a speech recogniser (faster-whisper).

    The recogniser hears the take and returns real word times; its words are matched to the script words
    (normalised, difflib). A stretch where the two disagree (Wails/whales, NoClip/no clip, "A C dot E U")
    spreads the script words over the heard span by syllable weight; script words the recogniser skipped sit
    between their neighbours. This replaced align_to_audio as the default: that DP matches pauses to phrases
    and put whole sentences 1-2 s off once a script had many short phrases (tester_story, 2026-10-09).
    """
    import difflib
    import subprocess
    import imageio_ffmpeg
    import numpy as np
    from faster_whisper import WhisperModel
    raw = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-i", str(audio_path), "-ac", "1",
                          "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout
    audio = np.frombuffer(raw, np.float32)
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segments, _ = model.transcribe(audio, word_timestamps=True, language="en", beam_size=5)
    heard = [(w.word.strip(), float(w.start), float(w.end)) for s in segments for w in s.words]
    words = script_words(text)
    norm = lambda w: re.sub(r"[^a-z0-9]", "", w.lower())
    a = [norm(w) for w, _, _ in words]
    b = [norm(h[0]) for h in heard]
    times = [None] * len(words)
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                times[i1 + k] = (heard[j1 + k][1], heard[j1 + k][2])
        elif tag == "replace":
            t0, t1 = heard[j1][1], heard[j2 - 1][2]
            weights = [_weight(w) for w, _, _ in words[i1:i2]]
            t = t0
            for k, wgt in enumerate(weights):
                d = (t1 - t0) * wgt / sum(weights)
                times[i1 + k] = (t, t + d)
                t += d
    # words nobody heard: spread between the nearest placed neighbours
    i = 0
    while i < len(times):
        if times[i] is None:
            j = i
            while j < len(times) and times[j] is None:
                j += 1
            lo = times[i - 1][1] if i > 0 else 0.0
            hi = times[j][0] if j < len(times) else lo + 0.3 * (j - i)
            for k in range(i, j):
                times[k] = (lo + (hi - lo) * (k - i) / (j - i), lo + (hi - lo) * (k - i + 1) / (j - i))
            i = j
        else:
            i += 1
    starts, last = {}, 0.0
    for (w, s, e), (t0, t1) in zip(words, times):
        t0 = max(t0, last)
        starts[s] = (t0, max(t1, t0 + 0.04))
        last = t0
    return starts


def from_file(text, audio_path, work_dir):
    out_dir = Path(work_dir) / "voice" / _cache_name("file", text)
    out_dir.mkdir(parents=True, exist_ok=True)
    # a spliced take (new sentence cut into an existing one) brings its own composed timings; the measured ones
    # from whisper_align are cached the same way (marked "auto", recomputed when the script text changes)
    manual = Path(str(audio_path) + ".timings.json")
    if manual.exists():
        data = json.loads(manual.read_text(encoding="utf-8"))
        if data["text"] == text:
            return Path(audio_path), {int(k): tuple(v) for k, v in data["starts"].items()}
        if not data.get("auto"):
            raise SystemExit(f"{manual.name} was made for a different script text")
    try:
        starts = whisper_align(text, audio_path)
    except ImportError:
        starts = align_to_audio(text, audio_path)
    else:
        manual.write_text(json.dumps({"text": text, "auto": True, "starts": starts}), encoding="utf-8")
    (out_dir / "timings.json").write_text(json.dumps({"audio": str(audio_path), "starts": starts}), encoding="utf-8")
    return Path(audio_path), starts


def generate(text, work_dir, backend):
    out_dir = Path(work_dir) / "voice" / _cache_name(backend, text)
    meta = out_dir / "timings.json"
    if meta.exists():
        cached = json.loads(meta.read_text(encoding="utf-8"))
        return out_dir / cached["audio"], {int(k): tuple(v) for k, v in cached["starts"].items()}
    out_dir.mkdir(parents=True, exist_ok=True)
    audio, starts = (_elevenlabs if backend == "elevenlabs" else _zira)(text, out_dir)
    meta.write_text(json.dumps({"audio": audio.name, "starts": starts}), encoding="utf-8")
    return audio, starts
