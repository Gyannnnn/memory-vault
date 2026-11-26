import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from face_worker.faces import ARCFACE_112, nms, sharpness, similarity_transform


def test_nms_keeps_the_best_of_overlapping_boxes():
    boxes = np.array([[0, 0, 100, 100], [5, 5, 105, 105], [200, 200, 260, 260]], dtype=np.float32)
    scores = np.array([0.8, 0.95, 0.7], dtype=np.float32)
    assert nms(boxes, scores, 0.4) == [1, 2]


def test_similarity_transform_recovers_rotation_scale_and_shift():
    angle, scale, shift = np.deg2rad(20), 1.7, np.array([12.0, -5.0])
    rotation = np.array([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    src = ARCFACE_112 / 3 + 10
    dst = (scale * rotation @ src.T).T + shift
    matrix = similarity_transform(src, dst)
    assert np.allclose(matrix[:, :2], scale * rotation, atol=1e-6)
    assert np.allclose(matrix[:, 2], shift, atol=1e-6)


def test_sharpness_is_lower_when_blurred():
    image = Image.new("RGB", (112, 112), "white")
    ImageDraw.Draw(image).rectangle((30, 30, 80, 80), outline="black", width=3)
    assert sharpness(image) > 4 * sharpness(image.filter(ImageFilter.GaussianBlur(4)))
