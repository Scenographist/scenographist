"""SAM 3 process boundary. Uses explicit local checkpoints, never Hub login."""

from __future__ import annotations
import os
import sys
import numpy as np
from PIL import Image


def segment(image, processor, prompts, maximum=12):
    """Matches the pinned official Sam3Processor API; testable without Torch."""
    state = processor.set_image(image)
    labels, scores, masks = [], [], []
    for prompt in prompts:
        processor.reset_all_prompts(state)
        out = processor.set_text_prompt(state=state, prompt=prompt)
        if len(out["masks"]) != len(out["scores"]):
            raise ValueError("SAM 3 mask and score counts do not match")
        for mask, score in zip(out["masks"], out["scores"]):
            m = mask.detach().cpu().numpy() if hasattr(mask, "detach") else np.asarray(mask)
            # Remove the model channel only, preserving one-pixel image axes.
            if m.ndim == 3 and m.shape[0] == 1:
                m = m[0]
            if m.shape != (image.height, image.width) or m.dtype != np.bool_:
                raise ValueError("SAM 3 must return a binary mask matching the image")
            labels.append(prompt)
            scores.append(float(score))
            masks.append(m)
            # Retain only the best distinct masks, rather than all prompts'
            # full-resolution outputs. Bounds CPU memory across concept prompts.
            from handler import validate_masks

            found = validate_masks(zip(labels, scores, masks), (image.height, image.width), maximum)
            labels = [f[0] for f in found]
            scores = [f[1] for f in found]
            masks = [f[2] for f in found]
    return labels, scores, masks


def main():
    import torch
    from sam3.model_builder import build_sam3_image_model
    from sam3.model.sam3_image_processor import Sam3Processor

    checkpoint = os.environ.get("SAM3_CHECKPOINT", "/models/sam3/sam3.pt")
    model = build_sam3_image_model(
        checkpoint_path=checkpoint, load_from_HF=False, device="cuda", eval_mode=True
    )
    if sys.argv[1] == "--check-model":
        return
    image = Image.open(sys.argv[1]).convert("RGB")
    processor = Sam3Processor(
        model, confidence_threshold=float(os.environ.get("SAM3_MIN_SCORE", "0.5"))
    )
    from handler import PROMPTS, validate_masks

    with torch.inference_mode():
        labels, scores, masks = segment(image, processor, PROMPTS, int(sys.argv[3]))
    found = validate_masks(
        zip(labels, scores, masks), (image.height, image.width), int(sys.argv[3])
    )
    np.savez_compressed(
        sys.argv[2],
        labels=np.asarray([f[0] for f in found], dtype=str),
        scores=np.asarray([f[1] for f in found]),
        masks=np.asarray([f[2] for f in found], dtype=bool),
    )


if __name__ == "__main__":
    main()
