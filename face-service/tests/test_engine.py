"""Unit & integration tests for Phase 1 biometric engine (YuNet + SFace + NumPy matcher)."""

from pathlib import Path
import sys
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine import (
    MultipleFacesDetectedError,
    NoFaceDetectedError,
    SFaceRecognizer,
    YuNetDetector,
    compare_faces,
    cosine_similarity,
    identify_student,
    l2_normalize,
)


def _unit_vec(seed: int, dim: int = 128) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return l2_normalize(rng.normal(size=dim).astype(np.float32))


def test_models_present_and_loadable():
    detector = YuNetDetector()
    recognizer = SFaceRecognizer()
    assert detector.model_path.exists()
    assert recognizer.model_path.exists()


def test_detector_raises_no_face_on_blank_frame():
    detector = YuNetDetector()
    blank = np.zeros((240, 320, 3), dtype=np.uint8)
    with pytest.raises(NoFaceDetectedError) as exc_info:
        detector.detect_single_face(blank)
    assert exc_info.value.code == "NO_FACE_DETECTED"


def test_detector_raises_multiple_faces_when_two_present(monkeypatch):
    detector = YuNetDetector()
    dummy_row = np.array([10, 10, 80, 80, 30, 30, 60, 30, 45, 50, 35, 70, 55, 70, 0.95], dtype=np.float32)

    class _FakeFace:
        def __init__(self, x):
            self.raw_detection = dummy_row

    monkeypatch.setattr(detector, "detect_faces", lambda _img: [_FakeFace(1), _FakeFace(2)])
    with pytest.raises(MultipleFacesDetectedError) as exc_info:
        detector.detect_single_face(np.zeros((240, 320, 3), dtype=np.uint8))
    assert exc_info.value.count == 2


def test_cosine_similarity_and_1to1_compare():
    v1 = _unit_vec(1)
    v1_noisy = l2_normalize(v1 + 0.05 * _unit_vec(2))
    v2 = _unit_vec(99)

    same = compare_faces(v1, v1_noisy, threshold=0.40)
    diff = compare_faces(v1, v2, threshold=0.40)

    assert same.matched is True
    assert same.similarity > 0.95
    assert diff.matched is False
    assert diff.similarity < 0.40


def test_1toN_identification_across_500_students():
    gallery = {f"student-{i:03d}": _unit_vec(i + 10) for i in range(500)}
    target_id = "student-342"
    probe = l2_normalize(gallery[target_id] + 0.08 * _unit_vec(999))

    res = identify_student(probe, gallery, threshold=0.42, ambiguity_margin=0.05)
    assert res.matched is True
    assert res.student_id == target_id
    assert res.reason == "MATCHED"
    assert res.similarity > 0.90
    assert res.margin_from_second > 0.50
    assert len(res.top_candidates) == 5


def test_1toN_rejects_ambiguous_match():
    base = _unit_vec(7)
    gallery = {
        "student-a": l2_normalize(base + 0.01 * _unit_vec(8)),
        "student-b": l2_normalize(base + 0.01 * _unit_vec(9)),
    }
    res = identify_student(base, gallery, threshold=0.42, ambiguity_margin=0.05)
    assert res.matched is False
    assert res.student_id is None
    assert res.reason == "AMBIGUOUS_MATCH"


def test_1toN_rejects_below_threshold():
    gallery = {f"student-{i}": _unit_vec(i + 100) for i in range(10)}
    probe = _unit_vec(5555)
    res = identify_student(probe, gallery, threshold=0.80)
    assert res.matched is False
    assert res.reason == "BELOW_THRESHOLD"
    assert cosine_similarity(probe, probe) == pytest.approx(1.0, abs=1e-5)

