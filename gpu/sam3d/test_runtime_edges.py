"""CPU regressions for documented model-shaped data; no GPU inference."""
import struct
import unittest
import numpy as np
from PIL import Image
import handler as host
from segment import segment
from test_handler import INPUT, IMAGE, masks, fake_rebuild


class Processor:
    def __init__(self, masks, scores):
        self.masks, self.scores = masks, scores
    def set_image(self, image):
        return {}
    def reset_all_prompts(self, state):
        pass
    def set_text_prompt(self, *, state, prompt):
        return {"masks": self.masks, "scores": self.scores}


class RuntimeEdgesTest(unittest.TestCase):
    def test_single_pixel_axes_survive_channel_removal(self):
        for width, height in [(1, 3), (3, 1), (1, 1)]:
            with self.subTest(width=width, height=height):
                image = Image.new("RGB", (width, height))
                channel_mask = np.ones((1, height, width), bool)
                labels, scores, result = segment(image, Processor([channel_mask], [.9]), ["chair"])
                self.assertEqual(result[0].shape, (height, width))

    def test_processor_rejects_nonbinary_or_mismatched_mask_results(self):
        for entries, scores in [([np.full((1, 10, 10), np.nan)], [.9]),
                                ([np.full((1, 10, 10), .25)], [.9]),
                                ([np.ones((1, 10, 10), bool)], [.9, .8])]:
            with self.subTest(scores=scores), self.assertRaises(ValueError):
                segment(IMAGE, Processor(entries, scores), ["chair"])

    def test_final_upload_cannot_complete_after_cooperative_deadline(self):
        elapsed = [0]
        writes = []
        def upload(*args):
            writes.append(args[1])
            elapsed[0] = host.MAX_JOB_SECONDS + 1
        with self.assertRaises(TimeoutError):
            host.run({**INPUT, "formats": ["glb"]},
                     find=lambda *args: masks()[:1], rebuild=fake_rebuild,
                     put=upload, load=lambda url: IMAGE, clock=lambda: elapsed[0])
        self.assertEqual(writes, ["chair-1.glb"])

    def test_glb_json_chunk_cannot_extend_beyond_file(self):
        # Authored structural corruption, not a provider-produced model.
        doc = b'{"asset":{"version":"2.0"},"meshes":[{}]}'
        doc += b" " * (-len(doc) % 4)
        data = b"glTF" + struct.pack("<III", 2, 20 + len(doc), len(doc) + 128) + b"JSON" + doc
        with self.assertRaises(ValueError):
            host.validate_file(data, "glb")
