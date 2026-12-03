"""Unit & API tests for Phase 4 multi-frame PAD & liveness detection."""

import base64
from pathlib import Path
import sys
import cv2
from fastapi.testclient import TestClient
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.auth import AuthenticatedCaller, require_caller
from app.main import create_app, get_detector
from engine import BoundingBox, DetectedFace, evaluate_liveness


def _textured_frame(shift_x: int = 0) -> np.ndarray:
    rng = np.random.default_rng(123 + shift_x)
    img = rng.integers(40, 220, size=(200, 200, 3), dtype=np.uint8)
    cv2.rectangle(img, (40 + shift_x, 40), (140 + shift_x, 140), (255, 255, 255), 2)
    return img


def _flat_blurry_frame() -> np.ndarray:
    return np.full((200, 200, 3), 128, dtype=np.uint8)


class _SeqDetector:
    model_path = Path(__file__)

    def __init__(self, yaw_shifts=None) -> None:
        self.yaw_shifts = yaw_shifts or [0.0, 0.0, 0.0]
        self.idx = 0

    def detect_single_face(self, _img, min_face_size=48):
        shift = self.yaw_shifts[min(self.idx, len(self.yaw_shifts) - 1)]
        self.idx += 1
        return DetectedFace(
            bbox=BoundingBox(x=30, y=30, width=100, height=100),
            confidence=0.98,
            landmarks=(
                (60.0, 70.0),
                (100.0, 70.0),
                (80.0 + shift, 90.0),
                (65.0, 115.0),
                (95.0, 115.0),
            ),
            raw_detection=np.zeros(15, dtype=np.float32),
        )


def test_liveness_rejects_static_identical_frames():
    frame = _textured_frame(0)
    res = evaluate_liveness(
        [frame, frame.copy(), frame.copy()],
        detector=_SeqDetector([0.0, 0.0, 0.0]),
    )
    assert res.liveness_passed is False
    assert res.reason == "STATIC_IMAGE_SPOOF"


def test_liveness_rejects_flat_blurry_frame():
    res = evaluate_liveness(
        [_flat_blurry_frame()],
        detector=_SeqDetector([0.0]),
        min_sharpness=18.0,
    )
    assert res.liveness_passed is False
    assert res.reason == "BLURRY_OR_LOW_QUALITY"


def test_liveness_passes_live_motion_and_yaw_challenge():
    frames = [_textured_frame(0), _textured_frame(4), _textured_frame(8)]
    det = _SeqDetector(yaw_shifts=[-3.0, 0.0, 4.0])
    res = evaluate_liveness(frames, detector=det, challenge_type="turn_right")
    assert res.liveness_passed is True
    assert res.reason == "LIVENESS_PASSED"
    assert res.frames_analyzed == 3
    assert res.metrics["yaw_span"] >= 0.04


def test_liveness_rejects_uncompleted_yaw_challenge():
    frames = [_textured_frame(0), _textured_frame(5), _textured_frame(10)]
    det = _SeqDetector(yaw_shifts=[0.0, 0.1, 0.2])
    res = evaluate_liveness(frames, detector=det, challenge_type="turn_left")
    assert res.liveness_passed is False
    assert res.reason == "CHALLENGE_NOT_COMPLETED"


def test_liveness_endpoint_integration():
    app = create_app()
    app.dependency_overrides[get_detector] = lambda: _SeqDetector([0.0, 3.0, 6.0])
    app.dependency_overrides[require_caller] = lambda: AuthenticatedCaller(
        subject_id="student-1", role="student", auth_method="jwt"
    )
    client = TestClient(app)

    frames_b64 = []
    for i in (0, 4, 8):
        ok, buf = cv2.imencode(".jpg", _textured_frame(i))
        assert ok
        frames_b64.append(base64.b64encode(buf.tobytes()).decode("ascii"))

    res = client.post(
        "/v1/liveness",
        json={"frames_base64": frames_b64, "challenge_type": "turn_right"},
    )
    assert res.status_code == 200
    assert res.json()["liveness_passed"] is True
    assert res.json()["frames_analyzed"] == 3

