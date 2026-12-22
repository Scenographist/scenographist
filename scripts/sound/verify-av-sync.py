"""Independent 20-second reference decode for #567. FFmpeg 7.1 or compatible.

    python3 -I scripts/sound/verify-av-sync.py --ffmpeg /path/to/ffmpeg --out /new/directory
"""
import argparse
import array
import hashlib
import json
import subprocess
import sys
import wave
from pathlib import Path

RATE, FPS, SECONDS, EDGE = 48000, 24, 20, 32
FRAME_IDS = [24, 72, 120, 168, 216, 264, 312, 360, 408, 456]
SAMPLE_IDS = [48000, 144000, 240000, 336000, 432000, 528000, 624000, 720000, 816000, 912000]


def call(executable, *args, data=None):
    return subprocess.run([executable, *args], input=data, check=True, stdout=subprocess.PIPE).stdout


def wav(path, delay):
    frames = array.array("h", [0, 0]) * (RATE * SECONDS)
    for start in SAMPLE_IDS:
        frames[2 * (start + delay)] = 18000
        frames[2 * (start + delay) + 1] = -11000
    if sys.byteorder != "little":
        frames.byteswap()
    with wave.open(str(path), "wb") as stream:
        stream.setparams((2, 2, RATE, 0, "NONE", "not compressed"))
        stream.writeframes(frames.tobytes())


def decoded_markers(executable, path):
    with wave.open(str(path)) as stream:
        assert (stream.getnchannels(), stream.getframerate(), stream.getnframes()) == (2, RATE, RATE * SECONDS)
    raw = call(executable, "-v", "error", "-i", str(path), "-f", "s16le", "pipe:1")
    samples = array.array("h")
    samples.frombytes(raw)
    if sys.byteorder != "little":
        samples.byteswap()
    assert len(samples) == RATE * SECONDS * 2
    hits = [(i, left, right) for i, (left, right) in enumerate(zip(samples[::2], samples[1::2])) if left or right]
    assert all(left == 18000 and right == -11000 for _, left, right in hits)
    return [i for i, _, _ in hits]


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--ffmpeg", required=True)
    args.add_argument("--out", type=Path, required=True)
    parsed = args.parse_args()
    parsed.out.mkdir(parents=True, exist_ok=False)
    picture = parsed.out / "reference.mp4"
    tracks = [parsed.out / "aligned.wav", parsed.out / "delayed-4000.wav"]
    frames = b"".join(bytes([235 if f in FRAME_IDS else 16]) * EDGE**2 for f in range(FPS * SECONDS))
    call(parsed.ffmpeg, "-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{EDGE}x{EDGE}", "-framerate", str(FPS),
         "-i", "pipe:0", "-an", "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", str(picture), data=frames)
    decoded = call(parsed.ffmpeg, "-v", "error", "-i", str(picture), "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1")
    stride = EDGE**2
    assert len(decoded) == FPS * SECONDS * stride
    actual_frames = [i // stride for i in range(0, len(decoded), stride) if decoded[i] > 200]
    assert actual_frames == FRAME_IDS
    offsets = []
    for path, delay in zip(tracks, [0, 4000]):
        wav(path, delay)
        markers = decoded_markers(parsed.ffmpeg, path)
        assert len(markers) == len(actual_frames)
        deltas = [sample - frame * 2000 for frame, sample in zip(actual_frames, markers)]
        assert deltas == [delay] * len(FRAME_IDS)
        assert RATE * SECONDS + markers[0] - markers[-1] == 2 * RATE
        offsets.append({"file": path.name, "offsetSamples": deltas, "offsetMs": delay * 1000 / RATE})
    record = {
        "fixture": "20s-24fps-stereo-ten-markers",
        "tool": call(parsed.ffmpeg, "-version").decode().splitlines()[0],
        "frames": actual_frames, "sampleRate": RATE, "sampleTolerance": 0,
        "channelOrder": ["left-positive", "right-negative"], "loopSeamSamples": 2 * RATE,
        "passes": offsets, "scope": "synthetic software decode",
        "sha256": {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in [picture] + tracks},
    }
    (parsed.out / "record.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(record))


if __name__ == "__main__":
    main()
