"""Download every model once into MODEL_DIR (run with ML_OFFLINE=0); the service then runs offline."""

from __future__ import annotations

import os

os.environ["ML_OFFLINE"] = "0"

from . import runtime  # noqa: E402,F401  (telemetry off before anything loads)
from .junk import JunkClassifier  # noqa: E402
from .models import buffalo  # noqa: E402

if __name__ == "__main__":
    model_dir = os.environ.get("MODEL_DIR", "/models")
    JunkClassifier(
        os.environ.get("CLIP_REPO", "Xenova/clip-vit-base-patch32"),
        os.environ.get("CLIP_REVISION", "6b7c523703ae26e39be4b03774966f8571c7f523"),
        model_dir,
    )
    print("CLIP ready")
    print("face models ready:", *buffalo(model_dir, allow_download=True))
