"""Face models: InsightFace buffalo_l (SCRFD 10G detection, ArcFace R50 recognition).

Licensed by InsightFace for non-commercial research use only: replace or license before any paid
launch. Downloaded once from InsightFace's GitHub release and checked against a pinned SHA-256.
"""

from __future__ import annotations

import hashlib
import tempfile
import urllib.request
import zipfile
from pathlib import Path

BUFFALO_URL = "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip"
BUFFALO_SHA256 = "80ffe37d8a5940d59a7384c201a2a38d4741f2f3c51eef46ebb28218a7b0ca2f"
DETECTOR = "det_10g.onnx"
RECOGNISER = "w600k_r50.onnx"


class ModelsMissing(RuntimeError):
    pass


def buffalo(model_dir: str, allow_download: bool) -> tuple[str, str]:
    """Paths of the detector and recogniser, downloading them first if allowed and missing."""
    folder = Path(model_dir) / "buffalo_l"
    detector, recogniser = folder / DETECTOR, folder / RECOGNISER
    if detector.is_file() and recogniser.is_file():
        return str(detector), str(recogniser)
    if not allow_download:
        raise ModelsMissing(
            "Face models are missing: run `docker compose run --rm -e ML_OFFLINE=0 ml python -m face_worker.fetch`"
        )
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, suffix=".zip") as download:
        digest = hashlib.sha256()
        with urllib.request.urlopen(BUFFALO_URL, timeout=60) as response:  # noqa: S310 (fixed https URL)
            while chunk := response.read(1 << 20):
                digest.update(chunk)
                download.write(chunk)
        download.flush()
        if digest.hexdigest() != BUFFALO_SHA256:
            raise RuntimeError(f"buffalo_l.zip has SHA-256 {digest.hexdigest()}, expected {BUFFALO_SHA256}")
        with zipfile.ZipFile(download.name) as archive:
            for name in (DETECTOR, RECOGNISER):
                member = next(item for item in archive.namelist() if item.split("/")[-1] == name)
                target = folder / f".{name}.part"
                target.write_bytes(archive.read(member))
                target.rename(folder / name)
    return str(detector), str(recogniser)
