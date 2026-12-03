"""Integration & security tests for Phase 2 FastAPI biometric microservice."""

import base64
from pathlib import Path
import sys
import cv2
from fastapi.testclient import TestClient
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.auth import AuthenticatedCaller, require_caller
from app.config import Settings, get_settings
from app.crypto import decrypt_embedding, encrypt_embedding
from app.main import create_app, get_detector, get_recognizer
from app.supabase_store import BiometricStore, get_biometric_store
from engine import BoundingBox, DetectedFace, l2_normalize


def _make_dummy_jpeg_b64() -> str:
    rng = np.random.default_rng(7)
    img = rng.integers(50, 210, size=(200, 200, 3), dtype=np.uint8)
    cv2.rectangle(img, (30, 30), (140, 140), (255, 255, 255), 2)
    ok, buf = cv2.imencode(".jpg", img)
    assert ok
    return base64.b64encode(buf.tobytes()).decode("ascii")


def _fake_vec(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return l2_normalize(rng.normal(size=128).astype(np.float32))


class _FakeDetector:
    model_path = Path(__file__)

    def detect_single_face(self, _img, min_face_size=48):
        return DetectedFace(
            bbox=BoundingBox(x=20, y=20, width=100, height=100),
            confidence=0.98,
            landmarks=((40, 50), (80, 50), (60, 70), (45, 90), (75, 90)),
            raw_detection=np.zeros(15, dtype=np.float32),
        )


class _FakeRecognizer:
    model_path = Path(__file__)

    def __init__(self, embedding: np.ndarray) -> None:
        self.embedding = embedding

    def extract_embedding(self, _img, _face) -> np.ndarray:
        return self.embedding


class _InMemoryStore(BiometricStore):
    def __init__(self, settings: Settings) -> None:
        super().__init__(settings)
        self.logs = []
        self.profiles = {}

    def save_enrollment(self, user_id: str, embedding: np.ndarray, image_bytes: bytes) -> str:
        storage_path = f"{user_id}/reference.jpg"
        self.profiles[user_id] = storage_path
        self._gallery_cache[user_id] = embedding.astype(np.float32)
        return storage_path

    def get_embedding(self, user_id: str):
        return self._gallery_cache.get(user_id)

    def load_gallery(self, refresh: bool = False):
        return self._gallery_cache

    def log_verification(
        self,
        user_id,
        verification_type,
        matched,
        similarity_score,
        liveness_passed,
        failure_reason=None,
    ):
        self.logs.append(
            {
                "user_id": user_id,
                "type": verification_type,
                "matched": matched,
                "score": similarity_score,
                "liveness": liveness_passed,
                "reason": failure_reason,
            }
        )
        return "audit-log-uuid-1"


def test_aes_gcm_embedding_roundtrip():
    secret = "super-secret-embedding-key-12345"
    original = _fake_vec(42)
    token = encrypt_embedding(original, secret)
    restored = decrypt_embedding(token, secret)
    assert restored.shape == (128,)
    assert np.allclose(original, restored, atol=1e-6)


def test_health_and_auth_enforcement():
    app = create_app()
    app.dependency_overrides[get_detector] = lambda: _FakeDetector()
    app.dependency_overrides[get_recognizer] = lambda: _FakeRecognizer(_fake_vec(1))
    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    # Unauthenticated request to /v1/verify must be rejected with 401
    unauth = client.post("/v1/verify", json={"image_base64": _make_dummy_jpeg_b64()})
    assert unauth.status_code == 401


def test_enroll_requires_admin_or_service_and_verify_1to1():
    cfg = Settings(
        face_embedding_secret="test-secret-key-at-least-16-chars",
        verify_threshold=0.40,
    )
    store = _InMemoryStore(cfg)
    student_vec = _fake_vec(10)
    impostor_vec = _fake_vec(999)
    recognizer = _FakeRecognizer(student_vec)

    app = create_app()
    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_biometric_store] = lambda: store
    app.dependency_overrides[get_detector] = lambda: _FakeDetector()
    app.dependency_overrides[get_recognizer] = lambda: recognizer

    # 1. Student caller cannot enroll another student (or self)
    app.dependency_overrides[require_caller] = lambda: AuthenticatedCaller(
        subject_id="student-1", role="student", auth_method="jwt"
    )
    client = TestClient(app)
    forbidden = client.post(
        "/v1/enroll",
        json={"user_id": "student-1", "image_base64": _make_dummy_jpeg_b64()},
    )
    assert forbidden.status_code == 403

    # 2. Unenrolled student fails /v1/verify with NOT_ENROLLED
    not_enrolled = client.post("/v1/verify", json={"image_base64": _make_dummy_jpeg_b64()})
    assert not_enrolled.status_code == 200
    assert not_enrolled.json()["verified"] is False
    assert not_enrolled.json()["reason"] == "NOT_ENROLLED"

    # 3. Admin enrolls student-1
    app.dependency_overrides[require_caller] = lambda: AuthenticatedCaller(
        subject_id="admin-1", role="admin", auth_method="jwt"
    )
    enrolled = client.post(
        "/v1/enroll",
        json={"user_id": "student-1", "image_base64": _make_dummy_jpeg_b64()},
    )
    assert enrolled.status_code == 200
    assert enrolled.json()["success"] is True
    assert enrolled.json()["embedding_dim"] == 128

    # 4. Student-1 logs in & passes 1:1 verify
    app.dependency_overrides[require_caller] = lambda: AuthenticatedCaller(
        subject_id="student-1", role="student", auth_method="jwt"
    )
    ok_res = client.post("/v1/verify", json={"image_base64": _make_dummy_jpeg_b64()})
    assert ok_res.status_code == 200
    body = ok_res.json()
    assert body["verified"] is True
    assert body["similarity"] > 0.99
    assert body["verification_token"] == "audit-log-uuid-1"

    # 5. Impostor fails 1:1 verify
    recognizer.embedding = impostor_vec
    bad_res = client.post("/v1/verify", json={"image_base64": _make_dummy_jpeg_b64()})
    assert bad_res.status_code == 200
    assert bad_res.json()["verified"] is False
    assert bad_res.json()["reason"] == "FACE_MISMATCH"


def test_identify_1toN_endpoint():
    cfg = Settings(
        face_embedding_secret="test-secret-key-at-least-16-chars",
        identify_threshold=0.42,
        ambiguity_margin=0.05,
    )
    store = _InMemoryStore(cfg)
    for i in range(25):
        store._gallery_cache[f"student-{i:03d}"] = _fake_vec(i + 1)

    target_probe = store._gallery_cache["student-014"]
    app = create_app()
    app.dependency_overrides[get_settings] = lambda: cfg
    app.dependency_overrides[get_biometric_store] = lambda: store
    app.dependency_overrides[get_detector] = lambda: _FakeDetector()
    app.dependency_overrides[get_recognizer] = lambda: _FakeRecognizer(target_probe)
    app.dependency_overrides[require_caller] = lambda: AuthenticatedCaller(
        subject_id="admin-1", role="admin", auth_method="jwt"
    )

    client = TestClient(app)
    res = client.post("/v1/identify", json={"image_base64": _make_dummy_jpeg_b64(), "top_k": 3})
    assert res.status_code == 200
    data = res.json()
    assert data["matched"] is True
    assert data["student_id"] == "student-014"
    assert len(data["top_candidates"]) == 3

