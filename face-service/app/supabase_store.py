"""Supabase Storage + PostgreSQL persistence and encrypted in-memory gallery cache."""

from datetime import datetime, timedelta, timezone
from functools import lru_cache
from typing import Dict, Optional
import numpy as np
from supabase import Client, create_client

from .config import Settings, get_settings
from .crypto import decrypt_embedding, encrypt_embedding

MODEL_VERSION = "sface_2021dec"


class BiometricStore:
    """Manages private face reference images, encrypted SFace templates, and audit logs."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._client: Optional[Client] = None
        # In-memory cache mapping user_id -> decrypted float32 embedding
        self._gallery_cache: Dict[str, np.ndarray] = {}

    @property
    def client(self) -> Client:
        if self._client is None:
            if not self.settings.supabase_url or not self.settings.supabase_service_role_key:
                raise RuntimeError(
                    "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured."
                )
            self._client = create_client(
                self.settings.supabase_url,
                self.settings.supabase_service_role_key,
            )
        return self._client

    def verify_supabase_jwt(self, jwt_token: str) -> Optional[Dict[str, str]]:
        """Validate a caller's Supabase access token and return user id + role."""
        try:
            resp = self.client.auth.get_user(jwt_token)
            user = getattr(resp, "user", None)
            if not user:
                return None
            role = "student"
            user_res = (
                self.client.table("users")
                .select("role")
                .eq("id", user.id)
                .maybe_single()
                .execute()
            )
            if user_res and getattr(user_res, "data", None):
                role = user_res.data.get("role") or "student"
            return {"id": user.id, "role": role}
        except Exception as exc:
            print(f"[face-service] verify_supabase_jwt error: {exc}")
            return None

    def upload_reference_image(self, user_id: str, image_bytes: bytes) -> str:
        """Upload original reference image to the private face-references bucket."""
        storage_path = f"{user_id}/reference.jpg"
        bucket = self.settings.face_storage_bucket
        self.client.storage.from_(bucket).upload(
            path=storage_path,
            file=image_bytes,
            file_options={"content-type": "image/jpeg", "upsert": "true"},
        )
        return storage_path

    def save_enrollment(
        self,
        user_id: str,
        embedding: np.ndarray,
        image_bytes: bytes,
    ) -> str:
        """Encrypt embedding, upload reference photo, and upsert profile + template."""
        storage_path = self.upload_reference_image(user_id, image_bytes)
        encrypted = encrypt_embedding(embedding, self.settings.face_embedding_secret)
        now_iso = datetime.now(timezone.utc).isoformat()

        self.client.table("face_profiles").upsert(
            {
                "user_id": user_id,
                "storage_path": storage_path,
                "enrollment_status": "enrolled",
                "enrolled_at": now_iso,
                "updated_at": now_iso,
            },
            on_conflict="user_id",
        ).execute()

        self.client.table("face_templates").upsert(
            {
                "user_id": user_id,
                "model_version": MODEL_VERSION,
                "encrypted_embedding": encrypted,
                "updated_at": now_iso,
            },
            on_conflict="user_id",
        ).execute()

        self._gallery_cache[user_id] = embedding.astype(np.float32)
        return storage_path

    def get_embedding(self, user_id: str) -> Optional[np.ndarray]:
        """Fetch & decrypt a student's enrolled embedding (checks memory cache first)."""
        if user_id in self._gallery_cache:
            return self._gallery_cache[user_id]

        res = (
            self.client.table("face_templates")
            .select("encrypted_embedding")
            .eq("user_id", user_id)
            .maybe_single()
            .execute()
        )
        data = getattr(res, "data", None)
        if not data or not data.get("encrypted_embedding"):
            return None

        vec = decrypt_embedding(
            data["encrypted_embedding"], self.settings.face_embedding_secret
        )
        self._gallery_cache[user_id] = vec
        return vec

    def load_gallery(self, refresh: bool = False) -> Dict[str, np.ndarray]:
        """Load all enrolled student embeddings into memory for fast 1:N NumPy search."""
        if self._gallery_cache and not refresh:
            return self._gallery_cache

        res = (
            self.client.table("face_templates")
            .select("user_id, encrypted_embedding")
            .execute()
        )
        rows = getattr(res, "data", None) or []
        gallery: Dict[str, np.ndarray] = {}
        for row in rows:
            uid = row.get("user_id")
            token = row.get("encrypted_embedding")
            if uid and token:
                gallery[uid] = decrypt_embedding(token, self.settings.face_embedding_secret)
        self._gallery_cache = gallery
        return self._gallery_cache

    def log_verification(
        self,
        user_id: Optional[str],
        verification_type: str,
        matched: bool,
        similarity_score: float,
        liveness_passed: bool,
        failure_reason: Optional[str] = None,
    ) -> Optional[str]:
        """Record biometric audit event and verified_until window in Supabase."""
        now = datetime.now(timezone.utc)
        verified_until = (
            (now + timedelta(minutes=self.settings.verification_ttl_minutes)).isoformat()
            if matched and liveness_passed
            else None
        )
        res = (
            self.client.table("face_verification_logs")
            .insert(
                {
                    "user_id": user_id,
                    "verification_type": verification_type,
                    "matched": matched,
                    "similarity_score": round(float(similarity_score), 6),
                    "liveness_passed": liveness_passed,
                    "failure_reason": failure_reason,
                    "verified_until": verified_until,
                }
            )
            .execute()
        )
        rows = getattr(res, "data", None) or []
        return rows[0].get("id") if rows else None

    @property
    def cached_count(self) -> int:
        return len(self._gallery_cache)


@lru_cache(maxsize=1)
def get_biometric_store() -> BiometricStore:
    return BiometricStore(get_settings())

