"""Real models on public-domain NASA portraits and on rendered text. Needs the models volume
(run `python -m face_worker.fetch` once); skipped without it."""

import io
import os
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw, ImageFont, ImageOps

from face_worker.analyze import Analyzer
from face_worker.faces import FaceAnalyzer
from face_worker.junk import JunkClassifier
from face_worker.models import ModelsMissing, buffalo
from face_worker.text import TextReader

FIXTURES = Path(__file__).parent / "fixtures"
MODEL_DIR = os.environ.get("MODEL_DIR", "/models")


@pytest.fixture(scope="module")
def analyzer() -> Analyzer:
    try:
        faces = FaceAnalyzer(*buffalo(MODEL_DIR, allow_download=False))
        clip = JunkClassifier(
            "Xenova/clip-vit-base-patch32", "6b7c523703ae26e39be4b03774966f8571c7f523", MODEL_DIR
        )
    except (ModelsMissing, OSError) as missing:
        pytest.skip(f"models not available: {missing}")
    return Analyzer(faces, TextReader(clip))


def jpeg(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=90)
    return buffer.getvalue()


def faces_in(analyzer: Analyzer, name: str, mirror: bool = False) -> list[dict]:
    image = Image.open(FIXTURES / name).convert("RGB")
    if mirror:
        image = ImageOps.mirror(image)
    return analyzer.analyze(jpeg(image))["faces"]


def similarity(a: dict, b: dict) -> float:
    return float(np.dot(np.array(a["embedding"]), np.array(b["embedding"])))


def test_one_face_per_portrait_with_sensible_boxes(analyzer: Analyzer):
    for name in ("koch-2020.jpg", "koch-2018.jpg", "williams-2004.jpg"):
        faces = faces_in(analyzer, name)
        assert len(faces) == 1, name
        x, y, w, h = faces[0]["box"]
        assert 0 <= x < 1 and 0 <= y < 1 and 0.03 < w < 0.6 and 0.03 < h < 0.6, name
        assert abs(np.linalg.norm(faces[0]["embedding"]) - 1) < 1e-3


def test_the_same_person_matches_and_someone_else_does_not(analyzer: Analyzer):
    koch_2020 = faces_in(analyzer, "koch-2020.jpg")[0]
    koch_2018 = faces_in(analyzer, "koch-2018.jpg")[0]
    williams = faces_in(analyzer, "williams-2004.jpg")[0]
    assert similarity(koch_2020, koch_2018) >= 0.5
    assert similarity(koch_2020, williams) < 0.3
    assert similarity(koch_2018, williams) < 0.3
    # The same photo mirrored is the same face.
    assert similarity(koch_2018, faces_in(analyzer, "koch-2018.jpg", mirror=True)[0]) > 0.8


def test_reads_text_only_from_text_like_photos(analyzer: Analyzer):
    page = Image.new("RGB", (1200, 800), "white")
    draw = ImageDraw.Draw(page)
    font = ImageFont.load_default(size=56)
    for row, line in enumerate(["TAX INVOICE", "Order 48213", "Total Rs 1250.00", "Paid by UPI"]):
        draw.text((80, 80 + row * 130), line, fill="black", font=font)
    result = analyzer.analyze(jpeg(page))
    assert result["textScore"] >= 0.5
    assert "INVOICE" in result["text"] and "48213" in result["text"]
    assert result["faces"] == []

    portrait = analyzer.analyze(jpeg(Image.open(FIXTURES / "koch-2018.jpg").convert("RGB")))
    assert portrait["textScore"] < 0.5
    assert portrait["text"] is None


def test_a_thin_strip_is_read_without_running_out_of_memory(analyzer: Analyzer):
    # 130 x 2,048 once grew to ~736 x 11,600 inside OCR and was killed at the 1.5 GB limit.
    assert analyzer.analyze(jpeg(Image.new("RGB", (130, 2048), (220, 220, 220))))["width"] == 130
    strip = Image.new("RGB", (260, 2048), "white")
    draw = ImageDraw.Draw(strip)
    font = ImageFont.load_default(size=40)
    for row, line in enumerate(["PNR", "4821305", "SEAT", "B2 41", "TOTAL", "Rs 655"]):
        draw.text((20, 60 + row * 320), line, fill="black", font=font)
    text = analyzer.text.read(strip)
    assert "4821305" in text and "655" in text
