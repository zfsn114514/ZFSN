#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate extra intimate-suggestive NSFW ASMR MP3s (no speech, no explicit porn).

Outputs stereo 48 kHz mp3 under asmr/audio/nsfw/<id>/ .
Requires: numpy, ffmpeg/ffprobe on PATH.
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT_BASE = ROOT / "asmr" / "audio" / "nsfw"
TMP = ROOT / "tmp" / "asmr-nsfw-gen"
SR = 48000


def fade(n: int, fade_in: float = 0.02, fade_out: float = 0.08) -> np.ndarray:
    env = np.ones(n, dtype=np.float64)
    fi = min(n, int(SR * fade_in))
    fo = min(n, int(SR * fade_out))
    if fi > 0:
        env[:fi] *= np.linspace(0.0, 1.0, fi, endpoint=True)
    if fo > 0:
        env[-fo:] *= np.linspace(1.0, 0.0, fo, endpoint=True)
    return env


def soft_clip(x: np.ndarray, drive: float = 1.15) -> np.ndarray:
    return np.tanh(x * drive) / math.tanh(drive)


def band_noise(rng: np.random.Generator, n: int, low: float, high: float) -> np.ndarray:
    """FFT band-limited noise (fast, no scipy)."""
    x = rng.normal(0.0, 1.0, n).astype(np.float64)
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    mask = (freqs >= max(low, 0.0)) & (freqs <= max(high, low + 1.0))
    # smooth edges ~10% of band
    band = max(high - low, 1.0)
    ramp = max(band * 0.08, 20.0)
    gain = np.zeros_like(freqs)
    gain[mask] = 1.0
    # cosine ramps
    lo_r = (freqs >= low - ramp) & (freqs < low)
    hi_r = (freqs > high) & (freqs <= high + ramp)
    if np.any(lo_r):
        gain[lo_r] = 0.5 - 0.5 * np.cos(math.pi * (freqs[lo_r] - (low - ramp)) / ramp)
    if np.any(hi_r):
        gain[hi_r] = 0.5 + 0.5 * np.cos(math.pi * (freqs[hi_r] - high) / ramp)
    y = np.fft.irfft(spec * gain, n=n)
    # normalize rough energy
    rms = float(np.sqrt(np.mean(y * y)) + 1e-12)
    return y / rms


def smooth01(x: np.ndarray, cutoff_hz: float) -> np.ndarray:
    """Cheap spectral lowpass for envelopes/bursts."""
    x = np.asarray(x, dtype=np.float64)
    n = len(x)
    if n == 0:
        return x
    spec = np.fft.rfft(x)
    freqs = np.fft.rfftfreq(n, d=1.0 / SR)
    gain = 1.0 / (1.0 + (freqs / max(cutoff_hz, 1.0)) ** 2)
    return np.fft.irfft(spec * gain, n=n)

def to_stereo(mono: np.ndarray, rng: np.random.Generator, width: float = 0.18, delay_ms: float = 0.35) -> np.ndarray:
    mono = np.asarray(mono, dtype=np.float64)
    d = int(SR * delay_ms / 1000.0)
    left = mono.copy()
    right = mono.copy()
    if 0 < d < len(mono):
        right = np.concatenate([np.zeros(d), mono[:-d]])
    t = np.linspace(0, len(mono) / SR, len(mono), endpoint=False)
    pan = width * np.sin(2 * np.pi * (0.05 + 0.04 * float(rng.random())) * t + float(rng.random()) * 6)
    left *= 0.5 * (1.0 - pan) + 0.5
    right *= 0.5 * (1.0 + pan) + 0.5
    peak = max(float(np.max(np.abs(left))), float(np.max(np.abs(right))), 1e-9)
    g = 0.88 / peak
    return np.stack([left * g, right * g], axis=1)


def write_wav(path: Path, stereo: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm_i16 = (np.clip(stereo, -1.0, 1.0) * 32767.0).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm_i16.tobytes())


def wav_to_mp3(wav_path: Path, mp3_path: Path) -> dict:
    mp3_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(wav_path),
            "-codec:a", "libmp3lame", "-q:a", "4",
            str(mp3_path),
        ],
        check=True,
    )
    probe = subprocess.check_output(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration,size",
            "-of", "json", str(mp3_path),
        ],
        text=True,
    )
    meta = json.loads(probe)["format"]
    return {
        "path": str(mp3_path.relative_to(ROOT / "asmr" / "audio")).replace("\\", "/"),
        "bytes": int(float(meta.get("size") or mp3_path.stat().st_size)),
        "duration_sec": round(float(meta["duration"]), 2),
    }


def breath_burst(rng: np.random.Generator, dur: float, intensity: float = 0.55, airy: float = 0.7) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    base = band_noise(rng, n, 200, 3800) * intensity
    form = np.sin(math.pi * np.clip(t / max(dur, 1e-6), 0, 1)) ** 1.4
    am = 0.75 + 0.25 * np.sin(2 * math.pi * (1.2 + 0.4 * intensity) * t)
    husk = 0.04 * intensity * np.sin(2 * math.pi * (180 + 40 * airy) * t) * form
    y = (base * form * am * airy + husk) * fade(n, 0.04, 0.12)
    return soft_clip(y, 1.05)


def kiss_pop(rng: np.random.Generator, dur: float = 0.55) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    thump = np.sin(2 * math.pi * 95 * t) * np.exp(-t * 18)
    wet = band_noise(rng, n, 600, 5000) * np.exp(-t * 14) * 0.35
    click = band_noise(rng, n, 2000, 9000)
    click *= (t < 0.03).astype(np.float64) * np.exp(-t * 80) * 0.22
    y = (0.55 * thump + wet + click) * fade(n, 0.005, 0.08)
    return soft_clip(y * 1.4, 1.2)


def fabric_rustle(rng: np.random.Generator, dur: float = 6.5) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    layers = []
    for rate, amp, lo, hi in (
        (2.1, 0.22, 400, 2500),
        (3.4, 0.16, 900, 4500),
        (1.3, 0.12, 200, 1200),
    ):
        env = 0.35 + 0.65 * (0.5 + 0.5 * np.sin(2 * math.pi * rate * t + float(rng.random()) * 6))
        bursts = (rng.random(n) > 0.993).astype(np.float64)
        bursts = smooth01(bursts, 12) * 4.0
        layer = band_noise(rng, n, lo, hi) * env * (0.55 + bursts)
        layers.append(layer * amp)
    y = sum(layers)
    y *= fade(n, 0.15, 0.25)
    return soft_clip(y, 1.1)


def soft_moan_like(rng: np.random.Generator, dur: float = 2.4, pitch: float = 210.0) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    f = pitch * (1.0 - 0.08 * (t / max(dur, 1e-9)))
    phase = 2 * math.pi * np.cumsum(f) / SR
    tone = 0.55 * np.sin(phase) + 0.22 * np.sin(2 * phase) + 0.08 * np.sin(3 * phase)
    tone *= 0.10
    air = band_noise(rng, n, 500, 4500) * 0.18
    env = np.sin(math.pi * np.clip(t / dur, 0, 1)) ** 1.1
    env *= 0.7 + 0.3 * np.sin(2 * math.pi * 2.5 * t)
    vibr = 1.0 + 0.012 * np.sin(2 * math.pi * 5.5 * t)
    y = (tone * vibr + air) * env
    y *= fade(n, 0.08, 0.2)
    return soft_clip(y, 1.08)


def gasp(rng: np.random.Generator, dur: float = 0.9) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    sharp = band_noise(rng, n, 300, 5000) * np.exp(-t * 6.5)
    open_ = (t < 0.18).astype(np.float64) * np.sin(math.pi * t / 0.18)
    body = band_noise(rng, n, 150, 1800) * open_ * 0.55
    y = (sharp * 0.5 + body) * fade(n, 0.01, 0.15)
    return soft_clip(y * 1.1, 1.1)


def nuzzle(rng: np.random.Generator, dur: float = 5.0) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    brush = band_noise(rng, n, 180, 1600)
    brush *= 0.2 + 0.8 * (0.5 + 0.5 * np.sin(2 * math.pi * 1.6 * t))
    brush *= 0.45
    puffs = np.zeros(n)
    t0 = 0.4
    while t0 < dur - 0.5:
        length = 0.28 + float(rng.random()) * 0.25
        seg = breath_burst(rng, length, intensity=0.35 + 0.2 * float(rng.random()), airy=0.85)
        i0 = int(t0 * SR)
        i1 = min(n, i0 + len(seg))
        puffs[i0:i1] += seg[: i1 - i0] * 0.55
        t0 += 0.7 + float(rng.random()) * 0.9
    y = brush + puffs
    y *= fade(n, 0.1, 0.2)
    return soft_clip(y, 1.08)


def soft_hum(rng: np.random.Generator, dur: float = 6.0, pitch: float = 175.0) -> np.ndarray:
    n = int(SR * dur)
    t = np.linspace(0, dur, n, endpoint=False)
    f = pitch * (1.0 + 0.01 * np.sin(2 * math.pi * 0.15 * t))
    phase = 2 * math.pi * np.cumsum(f) / SR
    tone = 0.12 * np.sin(phase) + 0.04 * np.sin(2 * phase)
    air = band_noise(rng, n, 200, 2500) * 0.05
    env = 0.55 + 0.45 * np.sin(math.pi * np.clip(t / dur, 0, 1))
    y = (tone + air) * env * fade(n, 0.2, 0.35)
    return soft_clip(y, 1.05)


def place(mono: np.ndarray, seg: np.ndarray, t0: float) -> None:
    i0 = int(t0 * SR)
    i1 = min(len(mono), i0 + len(seg))
    if i1 > i0:
        mono[i0:i1] += seg[: i1 - i0]


def compose_variant(kind: str, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    if kind == "sigh":
        total = 6.2
        mono = np.zeros(int(SR * total))
        tcur = 0.15
        while tcur < total - 0.8:
            d = 0.9 + float(rng.random()) * 1.4
            seg = breath_burst(rng, d, intensity=0.4 + 0.25 * float(rng.random()), airy=0.75)
            if rng.random() > 0.45:
                m = soft_moan_like(rng, min(d, 1.6), pitch=195 + 40 * float(rng.random())) * 0.55
                if len(m) < len(seg):
                    m = np.pad(m, (0, len(seg) - len(m)))
                else:
                    m = m[: len(seg)]
                seg = seg + m
            place(mono, seg, tcur)
            tcur += d + 0.35 + float(rng.random()) * 0.7
        return mono * fade(len(mono), 0.1, 0.25)

    if kind == "moan":
        total = 7.0
        mono = np.zeros(int(SR * total))
        tcur = 0.3
        while tcur < total - 1.0:
            d = 1.4 + float(rng.random()) * 1.8
            pitch = 185 + float(rng.random()) * 70
            br = breath_burst(rng, 0.35 + 0.25 * float(rng.random()), intensity=0.35, airy=0.8)
            seg = soft_moan_like(rng, d, pitch=pitch)
            place(mono, br * 0.7, tcur)
            place(mono, seg, tcur + len(br) / SR)
            tcur += d + 0.55 + float(rng.random()) * 0.8
        return mono * fade(len(mono), 0.12, 0.3)

    if kind == "gasp":
        total = 5.5
        mono = np.zeros(int(SR * total))
        tcur = 0.2
        while tcur < total - 0.6:
            seg = gasp(rng, 0.55 + 0.5 * float(rng.random()))
            if rng.random() > 0.5:
                br = breath_burst(rng, 0.4, intensity=0.3, airy=0.7)
                m = min(len(seg), len(br))
                seg = seg.copy()
                seg[:m] += br[:m] * 0.4
            place(mono, seg, tcur)
            tcur += 0.7 + float(rng.random()) * 1.1
        return mono * fade(len(mono), 0.08, 0.2)

    if kind == "nuzzle":
        return nuzzle(rng, 5.8 + float(rng.random()) * 0.8)

    if kind == "fabric":
        return fabric_rustle(rng, 6.5 + float(rng.random()) * 1.0)

    if kind == "hum":
        return soft_hum(rng, 6.5, pitch=160 + 30 * float(rng.random()))

    if kind == "neck_kiss":
        total = 6.0
        mono = np.zeros(int(SR * total))
        tcur = 0.25
        while tcur < total - 0.5:
            k = kiss_pop(rng, 0.4 + 0.35 * float(rng.random()))
            br = breath_burst(rng, 0.45, intensity=0.28, airy=0.7)
            place(mono, k, tcur)
            place(mono, br * 0.6, tcur + len(k) / SR)
            tcur += 0.65 + float(rng.random()) * 0.85
        mono += fabric_rustle(rng, total) * 0.18
        return mono * fade(len(mono), 0.1, 0.22)

    raise ValueError(kind)


TOOLS = [
    {
        "id": "nsfw_sigh",
        "name_zh": "轻叹",
        "description": "贴近耳侧的柔软叹息与气声，词句不可辨，亲密暗示向",
        "kind": "sigh",
        "loop": True,
        "prompt": "Intimate binaural ASMR, close dry mic, no music, no intelligible speech. Soft breathy sighs and airy vocal husks near the ear, gentle inhale/exhale, calm bedroom ambience minimal, adult intimate-suggestive but not explicit.",
        "seeds": [101, 202],
    },
    {
        "id": "nsfw_moan",
        "name_zh": "轻吟",
        "description": "压抑而柔软的气声轻吟，无歌词无对白，双耳近场",
        "kind": "moan",
        "loop": True,
        "prompt": "Close binaural intimate ASMR, wordless soft breathy vocalizations and gentle moans, no words, no dirty talk, no music, dry quiet room, suggestive not graphic.",
        "seeds": [303, 404],
    },
    {
        "id": "nsfw_gasp",
        "name_zh": "轻喘",
        "description": "短促的轻喘与吸气，节奏不规则，近耳录音感",
        "kind": "gasp",
        "loop": False,
        "prompt": "Binaural ASMR close mic, soft sudden gasps and quick inhales, breath only, no speech, no music, intimate quiet room.",
        "seeds": [505, 606],
    },
    {
        "id": "nsfw_nuzzle",
        "name_zh": "贴耳轻蹭",
        "description": "脸颊/发丝贴耳轻蹭，夹杂极轻呼吸",
        "kind": "nuzzle",
        "loop": True,
        "prompt": "Binaural ASMR, soft cheek and hair nuzzling against ear cup, fabric and skin brush, faint breath puffs, no speech, no music.",
        "seeds": [707, 808],
    },
    {
        "id": "nsfw_fabric",
        "name_zh": "衣料摩挲",
        "description": "贴身衣料与床单细微摩挲，慢节奏亲密感",
        "kind": "fabric",
        "loop": True,
        "prompt": "Close mic ASMR clothing and bedsheet fabric rustle, slow intimate movement, dry recording, no speech, no music.",
        "seeds": [909, 1010],
    },
    {
        "id": "nsfw_hum",
        "name_zh": "低哼",
        "description": "贴近麦克风的低柔哼鸣，安抚式气声",
        "kind": "hum",
        "loop": True,
        "prompt": "Intimate binaural soft humming close to microphone, breathy quiet hum, no lyrics, no speech, calm ASMR, dry room.",
        "seeds": [1111, 1212],
    },
    {
        "id": "nsfw_neck_kiss",
        "name_zh": "颈侧轻吻",
        "description": "颈侧与耳下细碎轻吻，带短暂气声",
        "kind": "neck_kiss",
        "loop": False,
        "prompt": "Binaural ASMR soft kisses along neck and under ear, gentle lip sounds and short breaths, no speech, no music, intimate-suggestive.",
        "seeds": [1313, 1414],
    },
]


def main() -> int:
    TMP.mkdir(parents=True, exist_ok=True)
    results = []
    for tool in TOOLS:
        tid = tool["id"]
        files_meta = []
        for idx, seed in enumerate(tool["seeds"]):
            mono = compose_variant(tool["kind"], seed)
            rng = np.random.default_rng(seed + 99)
            stereo = to_stereo(mono, rng, width=0.22 if idx == 0 else 0.28, delay_ms=0.28 + 0.12 * idx)
            wav_path = TMP / f"{tid}-{idx + 1:02d}.wav"
            mp3_path = OUT_BASE / tid / f"{tid}-{idx + 1:02d}.mp3"
            write_wav(wav_path, stereo)
            meta = wav_to_mp3(wav_path, mp3_path)
            files_meta.append(meta)
            print(f"OK {meta['path']}  {meta['duration_sec']}s  {meta['bytes']} bytes")
        primary = files_meta[0]
        results.append(
            {
                "id": tid,
                "category": "nsfw",
                "name_zh": tool["name_zh"],
                "description": tool["description"],
                "primary": primary["path"],
                "files": files_meta,
                "loop": bool(tool["loop"]),
                "duration_sec": primary["duration_sec"],
                "size_bytes": primary["bytes"],
                "format": "mp3",
                "source": "procedural",
                "license": "AI-generated",
                "attribution": None,
                "source_url": None,
                "prompt": tool["prompt"],
            }
        )
    out_json = TMP / "nsfw_extra_manifest_tools.json"
    out_json.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print("WROTE", out_json)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except subprocess.CalledProcessError as e:
        print("ffmpeg/ffprobe failed:", e, file=sys.stderr)
        raise
