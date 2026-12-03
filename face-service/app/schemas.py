"""Pydantic v2 request and response schemas for Examlytic Face Service."""

from typing import List, Optional
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str
    service: str
    models_loaded: bool
    cached_templates: int


class EnrollRequest(BaseModel):
    user_id: str = Field(..., min_length=1, description="Target student auth.users UUID")
    image_base64: str = Field(..., min_length=16, description="Base64-encoded image (raw or data URI)")
    replace_existing: bool = True


class EnrollResponse(BaseModel):
    success: bool
    user_id: str
    storage_path: str
    model_version: str
    embedding_dim: int


class VerifyRequest(BaseModel):
    user_id: Optional[str] = Field(
        None, description="Claimed student UUID; defaults to authenticated JWT subject when omitted."
    )
    image_base64: str = Field(..., min_length=16, description="Primary live probe image (base64)")
    frames_base64: Optional[List[str]] = Field(
        None, description="Optional multi-frame sequence for temporal liveness / PAD checks"
    )
    challenge_type: Optional[str] = Field(
        None, description="Optional challenge cue completed by user (e.g., blink, turn_left)"
    )


class VerifyResponse(BaseModel):
    verified: bool
    user_id: str
    similarity: float
    threshold: float
    liveness_passed: bool
    reason: str
    verification_token: Optional[str] = None
    expires_in_seconds: Optional[int] = None


class IdentifyRequest(BaseModel):
    image_base64: str = Field(..., min_length=16)
    top_k: int = Field(5, ge=1, le=20)


class CandidateMatch(BaseModel):
    student_id: str
    similarity: float


class IdentifyResponse(BaseModel):
    matched: bool
    student_id: Optional[str]
    similarity: float
    margin_from_second: float
    reason: str
    top_candidates: List[CandidateMatch]


class LivenessRequest(BaseModel):
    frames_base64: List[str] = Field(..., min_length=1)
    challenge_type: Optional[str] = None


class LivenessResponse(BaseModel):
    liveness_passed: bool
    confidence: float
    reason: str
    frames_analyzed: int

