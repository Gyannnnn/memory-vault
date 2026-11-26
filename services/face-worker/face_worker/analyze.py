"""One photo in, everything the library needs out: faces with fingerprints, and its text."""

from __future__ import annotations

import io

from PIL import Image, ImageOps

from .faces import FaceAnalyzer
from .text import TEXT_LIKE, TextReader

MAX_SIDE = 2048


def decode(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as opened:
        image = ImageOps.exif_transpose(opened).convert("RGB")
    if max(image.size) > MAX_SIDE:
        image.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
    return image


class Analyzer:
    def __init__(self, faces: FaceAnalyzer | None, text: TextReader) -> None:
        self.faces = faces
        self.text = text

    def analyze(self, data: bytes) -> dict:
        image = decode(data)
        faces = self.faces.analyze(image) if self.faces else None
        score = self.text.text_score(image)
        return {
            "width": image.width,
            "height": image.height,
            "faces": None
            if faces is None
            else [
                {
                    "box": [round(value, 5) for value in face.box],
                    "landmarks": [[round(x, 5), round(y, 5)] for x, y in face.landmarks],
                    "score": round(face.score, 4),
                    "quality": face.quality,
                    "embedding": [round(float(value), 6) for value in face.embedding],
                }
                for face in faces
            ],
            "textScore": round(score, 4),
            "text": self.text.read(image) if score >= TEXT_LIKE else None,
        }
