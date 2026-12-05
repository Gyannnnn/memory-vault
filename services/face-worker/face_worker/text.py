"""Text in photos: CLIP says how much a photo looks like a document, receipt, ticket, screenshot
or sign; only those are read with RapidOCR (PP-OCR models bundled in the package, Apache-2.0)."""

from __future__ import annotations

import numpy as np
from PIL import Image
from rapidocr_onnxruntime import RapidOCR

from .junk import JunkClassifier
from .runtime import THREADS

# Worded so portraits don't read as documents (measured: portraits 0.1–0.25, pages of text 0.98+).
TEXT_PROMPTS = [
    "a scanned document or a page of printed text",
    "a printed shop receipt with prices",
    "a ticket, boarding pass or invoice",
    "a screenshot of a phone screen with text",
    "a sign or notice board with writing",
    "handwritten notes or a whiteboard",
]
OTHER_PROMPTS = [
    "a portrait photo of a person",
    "a photo of people",
    "a selfie",
    "a landscape or travel photo",
    "a photo of food",
    "a photo of an animal",
    "a photo of a building or a street",
    "a photo of a celebration or event",
    "a photo of objects at home",
]
TEXT_LIKE = 0.5
MIN_CONFIDENCE = 0.5
MAX_CHARS = 20_000

# RapidOCR scales a photo's short side up to 736 px before it looks for text, so a thin strip
# (130 x 2,048) became about 736 x 11,600 and ran the service out of memory. Long images are
# read in overlapping pieces at most MAX_ASPECT times longer than wide; ones thinner than
# MIN_SIDE hold nothing readable.
MAX_ASPECT = 3.0
OVERLAP = 0.15
MIN_SIDE = 16


def pieces(image: Image.Image) -> list[Image.Image]:
    """The image, or overlapping pieces of it along its long side, each at most MAX_ASPECT:1."""
    width, height = image.size
    short, long = min(width, height), max(width, height)
    if short < MIN_SIDE:
        return []
    if long <= short * MAX_ASPECT:
        return [image]
    size = int(short * MAX_ASPECT)
    step = max(1, int(size * (1 - OVERLAP)))
    starts = list(range(0, long - size, step)) + [long - size]
    return [
        image.crop((0, start, width, start + size) if height > width else (start, 0, start + size, height))
        for start in starts
    ]


class TextReader:
    def __init__(self, clip: JunkClassifier) -> None:
        self.clip = clip
        self.prompts = clip.encode(TEXT_PROMPTS + OTHER_PROMPTS)
        self.ocr = RapidOCR(intra_op_num_threads=THREADS, inter_op_num_threads=1)

    def text_score(self, image: Image.Image) -> float:
        """0–1: how much the photo looks like something with text to read."""
        logits = 100.0 * self.clip.embed(image) @ self.prompts.T
        weights = np.exp(logits - logits.max())
        weights /= weights.sum()
        return float(weights[: len(TEXT_PROMPTS)].sum())

    def read(self, image: Image.Image) -> str:
        """The lines read with reasonable confidence, top to bottom (piece by piece when long)."""
        lines: list[str] = []
        for piece in pieces(image.convert("RGB")):
            bgr = np.ascontiguousarray(np.asarray(piece)[:, :, ::-1])
            result, _ = self.ocr(bgr)
            for _box, text, confidence in result or []:
                line = str(text).strip()
                # Pieces overlap, so a line at a seam can be read twice in a row.
                if line and float(confidence) >= MIN_CONFIDENCE and (not lines or lines[-1] != line):
                    lines.append(line)
        return "\n".join(lines)[:MAX_CHARS]
