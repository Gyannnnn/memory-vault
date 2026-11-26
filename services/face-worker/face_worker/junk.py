"""Zero-shot junk scoring with CLIP: how much an image looks like a forward, meme or greeting
versus a personal photograph. Scores only order the review; they never delete or skip anything."""

from __future__ import annotations

# First: switches onnxruntime telemetry off and Hugging Face offline before they load.
from .runtime import session  # isort: skip

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from huggingface_hub import hf_hub_download
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener
from tokenizers import Tokenizer

register_heif_opener()

JUNK_PROMPTS = {
    "meme": "a meme with a caption",
    "greeting": "a good morning greeting card with flowers and text",
    "quote": "a motivational or religious quote image",
    "forward": "a forwarded message image full of text",
    "festival": "a festival wishes graphic",
    "screenshot": "a screenshot of a phone screen",
    "sticker": "a cartoon sticker or emoji",
}
KEEP_PROMPTS = {
    "people": "a photo of people",
    "selfie": "a selfie taken with a phone",
    "group": "a group photo of friends or family",
    "place": "a travel or landscape photo",
    "food": "a photo of food",
    "document": "a photo of a document, ticket or receipt",
    "event": "a photo of an event or celebration",
}

MEAN = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
STD = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)
SIZE = 224


@dataclass(frozen=True)
class JunkScore:
    junk: float
    label: str


def _pixels(image: Image.Image) -> np.ndarray:
    """CLIP's input: the centre square at 224 px, normalised, channels first."""
    image = image.convert("RGB")
    scale = SIZE / min(image.size)
    image = image.resize(
        (max(SIZE, round(image.width * scale)), max(SIZE, round(image.height * scale))),
        Image.Resampling.BICUBIC,
    )
    left, top = (image.width - SIZE) // 2, (image.height - SIZE) // 2
    image = image.crop((left, top, left + SIZE, top + SIZE))
    pixels = (np.asarray(image, dtype=np.float32) / 255.0 - MEAN) / STD
    return pixels.transpose(2, 0, 1)


def _preprocess(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        return _pixels(ImageOps.exif_transpose(image))


def _normalise(vectors: np.ndarray) -> np.ndarray:
    return vectors / np.linalg.norm(vectors, axis=-1, keepdims=True)


class JunkClassifier:
    def __init__(self, repo: str, revision: str, model_dir: str) -> None:
        def fetch(name: str) -> str:
            return hf_hub_download(repo, name, revision=revision, cache_dir=model_dir)

        self.vision = session(fetch("onnx/vision_model_quantized.onnx"))
        self.text = session(fetch("onnx/text_model_quantized.onnx"))
        self.tokenizer = Tokenizer.from_file(fetch("tokenizer.json"))
        self.tokenizer.enable_padding(length=77, pad_id=49407)
        self.tokenizer.enable_truncation(max_length=77)

        self.labels = list(JUNK_PROMPTS) + list(KEEP_PROMPTS)
        self.junk_count = len(JUNK_PROMPTS)
        self.text_embeddings = self.encode(list(JUNK_PROMPTS.values()) + list(KEEP_PROMPTS.values()))

    def encode(self, prompts: list[str]) -> np.ndarray:
        """Normalised CLIP text embeddings, one row per prompt."""
        encoded = self.tokenizer.encode_batch(prompts)
        feeds = {"input_ids": np.array([item.ids for item in encoded], dtype=np.int64)}
        if "attention_mask" in {node.name for node in self.text.get_inputs()}:
            feeds["attention_mask"] = np.array([item.attention_mask for item in encoded], dtype=np.int64)
        return _normalise(self.text.run(["text_embeds"], feeds)[0])

    def embed(self, image: Image.Image) -> np.ndarray:
        """Normalised CLIP embedding of one image already in memory."""
        return _normalise(self.vision.run(["image_embeds"], {"pixel_values": _pixels(image)[None]})[0])[0]

    def score(self, paths: list[Path]) -> list[JunkScore | None]:
        results: list[JunkScore | None] = [None] * len(paths)
        batch, positions = [], []
        for index, path in enumerate(paths):
            try:
                batch.append(_preprocess(path))
                positions.append(index)
            except Exception:  # unreadable or not an image: left unscored, never dropped
                continue
        if not batch:
            return results
        image_embeddings = _normalise(self.vision.run(["image_embeds"], {"pixel_values": np.stack(batch)})[0])
        logits = 100.0 * image_embeddings @ self.text_embeddings.T
        probabilities = np.exp(logits - logits.max(axis=1, keepdims=True))
        probabilities /= probabilities.sum(axis=1, keepdims=True)
        for row, index in enumerate(positions):
            best = int(probabilities[row].argmax())
            results[index] = JunkScore(
                junk=float(probabilities[row, : self.junk_count].sum()), label=self.labels[best]
            )
        return results
