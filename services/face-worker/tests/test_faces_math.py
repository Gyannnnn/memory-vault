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


def test_long_images_are_read_in_pieces_no_longer_than_three_to_one():
    from PIL import Image

    from face_worker.text import MAX_ASPECT, pieces

    assert [piece.size for piece in pieces(Image.new("RGB", (1536, 2048)))] == [(1536, 2048)]
    strip = pieces(Image.new("RGB", (130, 2048)))
    assert len(strip) > 1
    assert all(piece.size[0] == 130 and piece.size[1] <= 130 * MAX_ASPECT for piece in strip)
    wide = pieces(Image.new("RGB", (2048, 300)))
    assert all(piece.size[1] == 300 and piece.size[0] <= 300 * MAX_ASPECT for piece in wide)
    # Together the pieces cover the whole image.
    assert sum(piece.size[1] for piece in strip) >= 2048
    assert pieces(Image.new("RGB", (8, 2048))) == []
