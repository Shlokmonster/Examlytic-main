"""Configuration settings for the Examlytic Face Recognition microservice."""

from functools import lru_cache
from typing import List
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    service_name: str = "examlytic-face-service"
    environment: str = "development"
    port: int = 8001

    # Supabase backend credentials (service role stays server-side only)
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    face_storage_bucket: str = "face-references"

    # Symmetric secret (hex/base64 or passphrase) used to derive AES-256-GCM key for embeddings
    face_embedding_secret: str = ""

    # Optional shared key for server-to-server / Edge Function calls
    face_service_api_key: str = ""

    # Matching & quality thresholds
    yunet_score_threshold: float = 0.75
    min_face_size_px: int = 48
    min_sharpness: float = 18.0
    require_multi_frame_liveness: bool = False
    verify_threshold: float = 0.40
    identify_threshold: float = 0.42
    ambiguity_margin: float = 0.05
    verification_ttl_minutes: int = 120

    # Allowed CORS origins (comma-separated)
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    def parsed_cors_origins(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

