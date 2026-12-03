"""Authentication dependencies for FastAPI routes (Supabase JWT & internal API key)."""

from dataclasses import dataclass
import hmac
from typing import Optional
from fastapi import Depends, Header, HTTPException, status

from .config import Settings, get_settings
from .supabase_store import BiometricStore, get_biometric_store


@dataclass(frozen=True)
class AuthenticatedCaller:
    subject_id: Optional[str]
    role: str
    auth_method: str  # "jwt" | "api_key"


def require_caller(
    authorization: Optional[str] = Header(default=None),
    x_api_key: Optional[str] = Header(default=None),
    settings: Settings = Depends(get_settings),
    store: BiometricStore = Depends(get_biometric_store),
) -> AuthenticatedCaller:
    """
    Authenticate requests via either:
    1) X-API-Key (for trusted Supabase Edge Function / server-to-server calls)
    2) Authorization: Bearer <supabase_access_token>
    """
    if x_api_key and settings.face_service_api_key:
        if hmac.compare_digest(x_api_key, settings.face_service_api_key):
            return AuthenticatedCaller(subject_id=None, role="service", auth_method="api_key")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid X-API-Key header.",
        )

    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        if not token:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Empty bearer token.",
            )
        user_info = store.verify_supabase_jwt(token)
        if not user_info:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired Supabase session token.",
            )
        return AuthenticatedCaller(
            subject_id=user_info["id"],
            role=user_info.get("role", "student"),
            auth_method="jwt",
        )

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication required (Bearer JWT or X-API-Key).",
    )

