"""Multi-frame Presentation-Attack Detection (PAD) & liveness verification engine."""

from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Union
import cv2
import numpy as np

from .detector import YuNetDetector, decode_image
from .types import BiometricError, DetectedFace


@dataclass(frozen=True)
class LivenessResult:
    liveness_passed: bool
    confidence: float
    reason: str
    frames_analyzed: int
    metrics: Dict[str, float] = field(default_factory=dict)


def _laplacian_sharpness(gray_roi: np.ndarray) -> float:
    if gray_roi.size == 0:
        return 0.0
    return float(cv2.Laplacian(gray_roi, cv2.CV_64F).var())


def _crop_face_gray(bgr: np.ndarray, face: DetectedFace) -> np.ndarray:
    h, w = bgr.shape[:2]
    x1 = max(0, int(face.bbox.x))
    y1 = max(0, int(face.bbox.y))
    x2 = min(w, int(face.bbox.x + face.bbox.width))
    y2 = min(h, int(face.bbox.y + face.bbox.height))
    roi = bgr[y1:y2, x1:x2]
    if roi.size == 0:
        return np.zeros((0, 0), dtype=np.uint8)
    return cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)


def _nose_yaw_ratio(face: DetectedFace) -> float:
    """Relative horizontal position of nose tip between right_eye (0) and left_eye (1)."""
    rx = face.landmarks[0][0]
    lx = face.landmarks[1][0]
    nx = face.landmarks[2][0]
    span = abs(lx - rx)
    if span < 1e-3:
        return 0.5
    return float((nx - min(rx, lx)) / span)


def evaluate_liveness(
    frames: Sequence[Union[bytes, np.ndarray]],
    detector: Optional[YuNetDetector] = None,
    challenge_type: Optional[str] = None,
    min_face_size: int = 48,
    min_sharpness: float = 18.0,
    min_motion_delta: float = 0.35,
    require_multi_frame: bool = False,
) -> LivenessResult:
    """
    Evaluate presentation-attack detection (PAD) over 1 or more webcam frames:
    - Single-face presence & minimum face size on every frame
    - Focus / Laplacian sharpness check to reject washed-out prints
    - Temporal pixel & landmark micro-motion check across frames to catch static photos
    - Optional 3D yaw challenge check ('turn_left', 'turn_right', 'head_move')
    """
    if not frames:
        return LivenessResult(
            liveness_passed=False,
            confidence=0.0,
            reason="NO_FRAMES_PROVIDED",
            frames_analyzed=0,
        )

    if require_multi_frame and len(frames) < 2:
        return LivenessResult(
            liveness_passed=False,
            confidence=0.0,
            reason="INSUFFICIENT_FRAMES_FOR_LIVENESS",
            frames_analyzed=len(frames),
        )

    det = detector or YuNetDetector()
    decoded_frames: List[np.ndarray] = []
    detected_faces: List[DetectedFace] = []
    sharpness_scores: List[float] = []
    yaw_ratios: List[float] = []

    for frame in frames:
        try:
            bgr = decode_image(frame)
            face = det.detect_single_face(bgr, min_face_size=min_face_size)
        except BiometricError as err:
            return LivenessResult(
                liveness_passed=False,
                confidence=0.0,
                reason=err.code,
                frames_analyzed=len(detected_faces),
            )

        gray_roi = _crop_face_gray(bgr, face)
        sharpness = _laplacian_sharpness(gray_roi)
        if sharpness < min_sharpness:
            return LivenessResult(
                liveness_passed=False,
                confidence=0.1,
                reason="BLURRY_OR_LOW_QUALITY",
                frames_analyzed=len(detected_faces) + 1,
                metrics={"sharpness": round(sharpness, 3)},
            )

        decoded_frames.append(bgr)
        detected_faces.append(face)
        sharpness_scores.append(sharpness)
        yaw_ratios.append(_nose_yaw_ratio(face))

    avg_sharpness = float(np.mean(sharpness_scores))

    # Single-frame path (when multi-frame burst is not required)
    if len(decoded_frames) == 1:
        return LivenessResult(
            liveness_passed=True,
            confidence=0.75,
            reason="SINGLE_FRAME_QUALITY_PASSED",
            frames_analyzed=1,
            metrics={"avg_sharpness": round(avg_sharpness, 3)},
        )

    # Multi-frame temporal pixel difference + landmark displacement checks
    pixel_diffs: List[float] = []
    landmark_shifts: List[float] = []

    for i in range(1, len(decoded_frames)):
        prev_gray = cv2.cvtColor(
            cv2.resize(decoded_frames[i - 1], (160, 120)), cv2.COLOR_BGR2GRAY
        )
        curr_gray = cv2.cvtColor(
            cv2.resize(decoded_frames[i], (160, 120)), cv2.COLOR_BGR2GRAY
        )
        pixel_diffs.append(float(np.mean(np.abs(curr_gray.astype(np.float32) - prev_gray.astype(np.float32)))))

        prev_pts = np.asarray(detected_faces[i - 1].landmarks, dtype=np.float32)
        curr_pts = np.asarray(detected_faces[i].landmarks, dtype=np.float32)
        landmark_shifts.append(float(np.mean(np.linalg.norm(curr_pts - prev_pts, axis=1))))

    max_pixel_diff = float(max(pixel_diffs))
    max_landmark_shift = float(max(landmark_shifts))
    yaw_span = float(max(yaw_ratios) - min(yaw_ratios))

    metrics = {
        "avg_sharpness": round(avg_sharpness, 3),
        "max_pixel_diff": round(max_pixel_diff, 4),
        "max_landmark_shift": round(max_landmark_shift, 4),
        "yaw_span": round(yaw_span, 4),
    }

    # Reject completely identical / frozen frames (e.g. re-uploaded static JPEG photo)
    if max_pixel_diff < min_motion_delta and max_landmark_shift < 0.25:
        return LivenessResult(
            liveness_passed=False,
            confidence=0.15,
            reason="STATIC_IMAGE_SPOOF",
            frames_analyzed=len(decoded_frames),
            metrics=metrics,
        )

    # Challenge-response yaw verification if requested
    if challenge_type in {"turn_left", "turn_right", "head_move"} and yaw_span < 0.04:
        return LivenessResult(
            liveness_passed=False,
            confidence=0.25,
            reason="CHALLENGE_NOT_COMPLETED",
            frames_analyzed=len(decoded_frames),
            metrics=metrics,
        )

    confidence = min(
        0.99,
        0.70
        + min(0.15, max_pixel_diff / 25.0)
        + min(0.10, max_landmark_shift / 10.0)
        + (0.04 if yaw_span >= 0.04 else 0.0),
    )

    return LivenessResult(
        liveness_passed=True,
        confidence=round(confidence, 4),
        reason="LIVENESS_PASSED",
        frames_analyzed=len(decoded_frames),
        metrics=metrics,
    )

