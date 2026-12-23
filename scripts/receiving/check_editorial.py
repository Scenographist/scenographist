"""Independently read OTIO, handle ranges, frame bytes and WAV offsets after relocation."""
import json
import struct
import subprocess
import sys
import wave
from pathlib import Path

import opentimelineio as otio


def inspect(path, ffmpeg):
    edit = otio.adapters.read_from_file(str(path))
    received = otio.adapters.read_from_string(otio.adapters.write_to_string(edit, "otio_json"), "otio_json")
    root = path.parent
    rate = received.metadata["rate"]
    video, audio = received.tracks
    assert len(video) == len(audio) == 2
    assert video.duration().value == 96
    assert edit.metadata["rate"] == rate
    boundaries, samples, required = [], [], []

    for i, (clip, sound) in enumerate(zip(video, audio)):
        assert clip.metadata["sourceRate"] == rate
        assert clip.metadata["shotId"] == sound.metadata["shotId"]
        assert clip.source_range.duration.value == 48
        first = int(clip.source_range.start_time.value)
        ref = clip.media_reference
        assert first == (1005, 2005)[i]
        before, after = (clip.metadata["handles"][key] for key in ("before", "after"))
        available = ref.available_range
        available_start = int(available.start_time.value)
        available_end = available_start + int(available.duration.value)
        assert available_start <= first - before and first + 48 + after <= available_end, "declared handle range"
        for n in range(first - before, first + 48 + after):
            frame_path = (root / ref.target_url_for_image_number(n - ref.start_frame)).resolve()
            assert frame_path.is_relative_to(root) and frame_path.is_file(), f"missing requested frame {n}"
            required.append(frame_path)
        for n in (first, first + 47):
            frame = root / ref.target_url_for_image_number(n - ref.start_frame)
            pixels = subprocess.check_output([ffmpeg, "-v", "error", "-i", str(frame),
                                              "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
            assert len(pixels) == 48 and pixels[:3] == bytes((n >> 8, n & 255, 127))
            boundaries.append(n)

        source_start = int(sound.source_range.start_time.value)
        assert sound.source_range.start_time.rate == 48000
        assert sound.metadata["sourceSampleOffset"] == (11, 17)[i]
        assert source_start == (111, 117)[i]
        audio_path = (root / sound.media_reference.target_url).resolve()
        assert audio_path.is_relative_to(root)
        with wave.open(str(audio_path)) as stream:
            assert stream.getframerate() == 48000 and stream.getnchannels() == 1
            assert source_start + int(sound.source_range.duration.value) <= stream.getnframes()
            stream.setpos(source_start)
            amplitude = struct.unpack("<h", stream.readframes(1))[0]
            assert abs(amplitude - (16384, 24576)[i]) <= 1
        samples.append([source_start, amplitude, int(sound.source_range.duration.value)])
    return {"reader": otio.__version__, "rate": dict(rate), "cutFrames": 96, "requiredPictureFrames": len(required),
            "decodedBoundaries": boundaries, "sourceSamples": samples, "take": received.metadata["takeId"],
            "revision": received.metadata["revision"], "planDigest": received.metadata["planDigest"]}


if __name__ == "__main__":
    print(json.dumps(inspect(Path(sys.argv[1]).resolve(), sys.argv[2]), indent=2))
