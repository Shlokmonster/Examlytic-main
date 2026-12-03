"""Examlytic Face Recognition FastAPI microservice."""

import base64
from functools import lru_cache
import cv2
from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware

from engine import (
    BiometricError,
    SFaceRecognizer,
    YuNetDetector,
    compare_faces,
    decode_image,
    evaluate_liveness,
    identify_student,
)
from .auth import AuthenticatedCaller, require_caller
from .config import Settings, get_settings
from .schemas import (
    CandidateMatch,
    EnrollRequest,
    EnrollResponse,
    HealthResponse,
    IdentifyRequest,
    IdentifyResponse,
    LivenessRequest,
    LivenessResponse,
    VerifyRequest,
    VerifyResponse,
)
from .supabase_store import MODEL_VERSION, BiometricStore, get_biometric_store


def _decode_base64_image(raw_b64: str) -> bytes:
    payload = raw_b64.split(",", 1)[1] if "," in raw_b64 else raw_b64
    try:
        return base64.b64decode(payload, validate=False)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid base64 image payload: {exc}",
        ) from exc


@lru_cache(maxsize=1)
def get_detector() -> YuNetDetector:
    settings = get_settings()
    return YuNetDetector(score_threshold=settings.yunet_score_threshold)


@lru_cache(maxsize=1)
def get_recognizer() -> SFaceRecognizer:
    return SFaceRecognizer()


def create_app() -> FastAPI:
    settings = get_settings()
    application = FastAPI(
        title="Examlytic Face Recognition Service",
        version="1.0.0",
        description="YuNet + SFace + NumPy biometric verification engine for Examlytic",
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.parsed_cors_origins(),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/health", response_model=HealthResponse)
    def health(
        detector: YuNetDetector = Depends(get_detector),
        recognizer: SFaceRecognizer = Depends(get_recognizer),
        store: BiometricStore = Depends(get_biometric_store),
    ) -> HealthResponse:
        return HealthResponse(
            status="ok",
            service=settings.service_name,
            models_loaded=detector.model_path.exists() and recognizer.model_path.exists(),
            cached_templates=store.cached_count,
        )

    @application.post("/v1/enroll", response_model=EnrollResponse)
    def enroll_face(
        body: EnrollRequest,
        caller: AuthenticatedCaller = Depends(require_caller),
        detector: YuNetDetector = Depends(get_detector),
        recognizer: SFaceRecognizer = Depends(get_recognizer),
        store: BiometricStore = Depends(get_biometric_store),
        cfg: Settings = Depends(get_settings),
    ) -> EnrollResponse:
        # Strict admin-only or service-key enrollment policy
        if caller.auth_method == "jwt" and caller.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only administrators can enroll student faces.",
            )

        img_bytes = _decode_base64_image(body.image_base64)
        try:
            bgr = decode_image(img_bytes)
            face = detector.detect_single_face(bgr, min_face_size=cfg.min_face_size_px)
            embedding = recognizer.extract_embedding(bgr, face)
        except BiometricError as bio_err:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"code": bio_err.code, "message": bio_err.message},
            ) from bio_err

        # Normalize saved reference photo to clean JPEG bytes
        ok, jpeg_buf = cv2.imencode(".jpg", bgr)
        if not ok:
            raise HTTPException(status_code=500, detail="Failed to encode reference JPEG.")

        storage_path = store.save_enrollment(body.user_id, embedding, jpeg_buf.tobytes())
        store.log_verification(
            user_id=body.user_id,
            verification_type="enroll",
            matched=True,
            similarity_score=1.0,
            liveness_passed=True,
        )

        return EnrollResponse(
            success=True,
            user_id=body.user_id,
            storage_path=storage_path,
            model_version=MODEL_VERSION,
            embedding_dim=int(embedding.size),
        )

    @application.post("/v1/verify", response_model=VerifyResponse)
    def verify_face(
        body: VerifyRequest,
        caller: AuthenticatedCaller = Depends(require_caller),
        detector: YuNetDetector = Depends(get_detector),
        recognizer: SFaceRecognizer = Depends(get_recognizer),
        store: BiometricStore = Depends(get_biometric_store),
        cfg: Settings = Depends(get_settings),
    ) -> VerifyResponse:
        # Enforce identity ownership for JWT callers
        target_user_id = body.user_id or caller.subject_id
        if caller.auth_method == "jwt" and body.user_id and body.user_id != caller.subject_id and caller.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Students can only verify their own identity.",
            )
        if not target_user_id:
            raise HTTPException(status_code=400, detail="user_id is required.")

        enrolled_emb = store.get_embedding(target_user_id)
        if enrolled_emb is None:
            store.log_verification(
                user_id=target_user_id,
                verification_type="login_1to1",
                matched=False,
                similarity_score=0.0,
                liveness_passed=False,
                failure_reason="NOT_ENROLLED",
            )
            return VerifyResponse(
                verified=False,
                user_id=target_user_id,
                similarity=0.0,
                threshold=cfg.verify_threshold,
                liveness_passed=False,
                reason="NOT_ENROLLED",
            )

        img_bytes = _decode_base64_image(body.image_base64)
        try:
            bgr = decode_image(img_bytes)
            face = detector.detect_single_face(bgr, min_face_size=cfg.min_face_size_px)
            probe_emb = recognizer.extract_embedding(bgr, face)
        except BiometricError as bio_err:
            store.log_verification(
                user_id=target_user_id,
                verification_type="login_1to1",
                matched=False,
                similarity_score=0.0,
                liveness_passed=False,
                failure_reason=bio_err.code,
            )
            return VerifyResponse(
                verified=False,
                user_id=target_user_id,
                similarity=0.0,
                threshold=cfg.verify_threshold,
                liveness_passed=False,
                reason=bio_err.code,
            )

        # Liveness / Presentation-Attack Detection (PAD)
        probe_frames = (
            [_decode_base64_image(f) for f in body.frames_base64]
            if body.frames_base64
            else [img_bytes]
        )
        liveness_res = evaluate_liveness(
            probe_frames,
            detector=detector,
            challenge_type=body.challenge_type,
            min_face_size=cfg.min_face_size_px,
            min_sharpness=cfg.min_sharpness,
            require_multi_frame=cfg.require_multi_frame_liveness,
        )
        if not liveness_res.liveness_passed:
            store.log_verification(
                user_id=target_user_id,
                verification_type="login_1to1",
                matched=False,
                similarity_score=0.0,
                liveness_passed=False,
                failure_reason=liveness_res.reason,
            )
            return VerifyResponse(
                verified=False,
                user_id=target_user_id,
                similarity=0.0,
                threshold=cfg.verify_threshold,
                liveness_passed=False,
                reason=liveness_res.reason,
            )

        liveness_ok = liveness_res.liveness_passed
        match = compare_faces(probe_emb, enrolled_emb, threshold=cfg.verify_threshold)
        verified = bool(match.matched and liveness_ok)
        reason = "VERIFIED" if verified else "FACE_MISMATCH"

        audit_id = store.log_verification(
            user_id=target_user_id,
            verification_type="login_1to1",
            matched=match.matched,
            similarity_score=match.similarity,
            liveness_passed=liveness_ok,
            failure_reason=None if verified else reason,
        )

        return VerifyResponse(
            verified=verified,
            user_id=target_user_id,
            similarity=match.similarity,
            threshold=match.threshold,
            liveness_passed=liveness_ok,
            reason=reason,
            verification_token=audit_id if verified else None,
            expires_in_seconds=(cfg.verification_ttl_minutes * 60) if verified else None,
        )

    @application.post("/v1/identify", response_model=IdentifyResponse)
    def identify_face(
        body: IdentifyRequest,
        caller: AuthenticatedCaller = Depends(require_caller),
        detector: YuNetDetector = Depends(get_detector),
        recognizer: SFaceRecognizer = Depends(get_recognizer),
        store: BiometricStore = Depends(get_biometric_store),
        cfg: Settings = Depends(get_settings),
    ) -> IdentifyResponse:
        if caller.auth_method == "jwt" and caller.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="1:N identification requires admin or service credentials.",
            )

        img_bytes = _decode_base64_image(body.image_base64)
        try:
            bgr = decode_image(img_bytes)
            face = detector.detect_single_face(bgr, min_face_size=cfg.min_face_size_px)
            probe_emb = recognizer.extract_embedding(bgr, face)
        except BiometricError as bio_err:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"code": bio_err.code, "message": bio_err.message},
            ) from bio_err

        gallery = store.load_gallery()
        res = identify_student(
            probe_emb,
            gallery,
            threshold=cfg.identify_threshold,
            ambiguity_margin=cfg.ambiguity_margin,
            top_k=body.top_k,
        )

        store.log_verification(
            user_id=res.student_id,
            verification_type="identify_1toN",
            matched=res.matched,
            similarity_score=res.similarity,
            liveness_passed=True,
            failure_reason=None if res.matched else res.reason,
        )

        return IdentifyResponse(
            matched=res.matched,
            student_id=res.student_id,
            similarity=res.similarity,
            margin_from_second=res.margin_from_second,
            reason=res.reason,
            top_candidates=[
                CandidateMatch(student_id=c.student_id, similarity=c.similarity)
                for c in res.top_candidates
            ],
        )

    @application.post("/v1/liveness", response_model=LivenessResponse)
    def check_liveness(
        body: LivenessRequest,
        _caller: AuthenticatedCaller = Depends(require_caller),
        detector: YuNetDetector = Depends(get_detector),
        cfg: Settings = Depends(get_settings),
    ) -> LivenessResponse:
        frames = [_decode_base64_image(f) for f in body.frames_base64]
        res = evaluate_liveness(
            frames,
            detector=detector,
            challenge_type=body.challenge_type,
            min_face_size=cfg.min_face_size_px,
            min_sharpness=cfg.min_sharpness,
        )
        return LivenessResponse(
            liveness_passed=res.liveness_passed,
            confidence=res.confidence,
            reason=res.reason,
            frames_analyzed=res.frames_analyzed,
        )

    return application


app = create_app()

