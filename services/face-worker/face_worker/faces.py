"""Faces in a photo: SCRFD finds them, ArcFace turns each into a 512-number fingerprint.

Both models are InsightFace's buffalo_l (non-commercial licence; see models.py), run on the CPU
with onnxruntime. The image only ever exists in memory here.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from PIL import Image

from .runtime import session

DET_SIZE = 640
DET_THRESHOLD = 0.6
NMS_THRESHOLD = 0.4
MIN_FACE_PX = 32
STRIDES = (8, 16, 32)
ANCHORS_PER_POINT = 2

# Where ArcFace expects the eyes, nose tip and mouth corners in its 112 × 112 input.
ARCFACE_112 = np.array(
    [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]],
    dtype=np.float64,
)


@dataclass(frozen=True)
class Face:
    """Box and landmarks are fractions of the image's width and height."""

    box: tuple[float, float, float, float]
    landmarks: list[tuple[float, float]]
    score: float
    quality: float
    embedding: np.ndarray


def nms(boxes: np.ndarray, scores: np.ndarray, threshold: float) -> list[int]:
    """Indices of the boxes to keep, best first, dropping any that overlap a kept one too much."""
    x1, y1, x2, y2 = boxes.T
    areas = (x2 - x1 + 1) * (y2 - y1 + 1)
    order = scores.argsort()[::-1]
    keep: list[int] = []
    while order.size:
        best, rest = order[0], order[1:]
        keep.append(int(best))
        width = np.maximum(0.0, np.minimum(x2[best], x2[rest]) - np.maximum(x1[best], x1[rest]) + 1)
        height = np.maximum(0.0, np.minimum(y2[best], y2[rest]) - np.maximum(y1[best], y1[rest]) + 1)
        overlap = width * height / (areas[best] + areas[rest] - width * height)
        order = rest[overlap <= threshold]
    return keep


def similarity_transform(src: np.ndarray, dst: np.ndarray) -> np.ndarray:
    """2 × 3 matrix (rotation, one scale, shift) that best maps src points onto dst (Umeyama)."""
    src_mean, dst_mean = src.mean(axis=0), dst.mean(axis=0)
    src_centred, dst_centred = src - src_mean, dst - dst_mean
    covariance = dst_centred.T @ src_centred / len(src)
    u, singular, vt = np.linalg.svd(covariance)
    signs = np.ones(2)
    if np.linalg.det(covariance) < 0:
        signs[1] = -1
    rotation = u @ np.diag(signs) @ vt
    scale = (singular * signs).sum() / ((src_centred**2).sum() / len(src))
    shift = dst_mean - scale * rotation @ src_mean
    return np.hstack([scale * rotation, shift[:, None]])


def align(image: Image.Image, landmarks: np.ndarray) -> Image.Image:
    """The face cut out and turned upright at 112 × 112, the way ArcFace was trained."""
    matrix = np.vstack([similarity_transform(landmarks, ARCFACE_112), [0, 0, 1]])
    inverse = np.linalg.inv(matrix)
    return image.transform((112, 112), Image.Transform.AFFINE, tuple(inverse[:2].ravel()), Image.Resampling.BILINEAR)


def sharpness(face: Image.Image) -> float:
    """Variance of the Laplacian: low for blurred faces."""
    grey = np.asarray(face.convert("L"), dtype=np.float32)
    laplacian = grey[1:-1, :-2] + grey[1:-1, 2:] + grey[:-2, 1:-1] + grey[2:, 1:-1] - 4 * grey[1:-1, 1:-1]
    return float(laplacian.var())


class FaceAnalyzer:
    def __init__(self, detector_path: str, recogniser_path: str) -> None:
        self.detector = session(detector_path)
        self.recogniser = session(recogniser_path)
        self.detector_input = self.detector.get_inputs()[0].name
        self.recogniser_input = self.recogniser.get_inputs()[0].name

    def detect(self, image: Image.Image) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Boxes (x1, y1, x2, y2), scores and 5 landmarks per face, in the image's pixels."""
        scale = DET_SIZE / max(image.size)
        width, height = max(1, round(image.width * scale)), max(1, round(image.height * scale))
        canvas = np.zeros((DET_SIZE, DET_SIZE, 3), dtype=np.float32)
        canvas[:height, :width] = np.asarray(image.resize((width, height), Image.Resampling.BILINEAR), np.float32)
        blob = ((canvas - 127.5) / 128.0).transpose(2, 0, 1)[None]
        outputs = self.detector.run(None, {self.detector_input: blob})

        boxes, scores, points = [], [], []
        for level, stride in enumerate(STRIDES):
            level_scores = outputs[level].reshape(-1)
            distances = outputs[level + len(STRIDES)].reshape(-1, 4) * stride
            offsets = outputs[level + 2 * len(STRIDES)].reshape(-1, 10) * stride
            cells = DET_SIZE // stride
            centres = np.stack(np.mgrid[:cells, :cells][::-1], axis=-1).reshape(-1, 2).astype(np.float32) * stride
            centres = np.repeat(centres, ANCHORS_PER_POINT, axis=0)
            keep = level_scores >= DET_THRESHOLD
            centres, distances, offsets = centres[keep], distances[keep], offsets[keep]
            boxes.append(np.hstack([centres - distances[:, :2], centres + distances[:, 2:]]))
            points.append(offsets.reshape(-1, 5, 2) + centres[:, None, :])
            scores.append(level_scores[keep])
        all_boxes = np.concatenate(boxes) / scale
        all_scores = np.concatenate(scores)
        all_points = np.concatenate(points) / scale
        keep = nms(all_boxes, all_scores, NMS_THRESHOLD) if len(all_scores) else []
        return all_boxes[keep], all_scores[keep], all_points[keep]

    def embed(self, face: Image.Image) -> np.ndarray:
        blob = ((np.asarray(face, dtype=np.float32) - 127.5) / 127.5).transpose(2, 0, 1)[None]
        vector = self.recogniser.run(None, {self.recogniser_input: blob})[0][0]
        return vector / np.linalg.norm(vector)

    def analyze(self, image: Image.Image) -> list[Face]:
        """Every face at least MIN_FACE_PX wide, with its fingerprint and a 0–1 quality."""
        faces: list[Face] = []
        boxes, scores, points = self.detect(image)
        for box, score, landmarks in zip(boxes, scores, points, strict=True):
            x1, y1, x2, y2 = (float(value) for value in box)
            size = min(x2 - x1, y2 - y1)
            if size < MIN_FACE_PX:
                continue
            aligned = align(image, landmarks.astype(np.float64))
            quality = float(score) * min(1.0, size / 100) * min(1.0, sharpness(aligned) / 150)
            faces.append(
                Face(
                    box=(
                        max(0.0, x1 / image.width),
                        max(0.0, y1 / image.height),
                        min(1.0, (x2 - x1) / image.width),
                        min(1.0, (y2 - y1) / image.height),
                    ),
                    landmarks=[(float(x / image.width), float(y / image.height)) for x, y in landmarks],
                    score=float(score),
                    quality=round(quality, 4),
                    embedding=self.embed(aligned),
                )
            )
        return faces
