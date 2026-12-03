"""Shared domain types and exceptions for the Examlytic biometric engine."""

from dataclasses import dataclass
from typing import List, Optional, Tuple
import numpy as np


class BiometricError(Exception):
    """Base error raised by biometric detection, alignment, or matching."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class NoFaceDetectedError(BiometricError):
    def __init__(self, message: str = "No face detected in image.") -> None:
        super().__init__("NO_FACE_DETECTED", message)


class MultipleFacesDetectedError(BiometricError):
    def __init__(self, count: int) -> None:
        super().__init__(
            "MULTIPLE_FACES_DETECTED",
            f"Expected exactly 1 face, but detected {count} faces.",
        )
        self.count = count


class FaceTooSmallError(BiometricError):
    def __init__(self, width: float, height: float, min_size: int) -> None:
        super().__init__(
            "FACE_TOO_SMALL",
            f"Detected face ({int(width)}x{int(height)}px) is smaller than required {min_size}px.",
        )


@dataclass(frozen=True)
class BoundingBox:
    x: float
    y: float
    width: float
    height: float


@dataclass
class DetectedFace:
    """YuNet face detection output (15-element raw row + parsed fields)."""

    bbox: BoundingBox
    confidence: float
    landmarks: Tuple[
        Tuple[float, float],  # right eye
        Tuple[float, float],  # left eye
        Tuple[float, float],  # nose tip
        Tuple[float, float],  # right mouth corner
        Tuple[float, float],  # left mouth corner
    ]
    raw_detection: np.ndarray


@dataclass(frozen=True)
class MatchResult:
    """Result of a 1:1 verification comparison."""

    matched: bool
    similarity: float
    threshold: float


@dataclass(frozen=True)
class CandidateScore:
    student_id: str
    similarity: float


@dataclass(frozen=True)
class IdentificationResult:
    """Result of a 1:N identification search across enrolled templates."""

    matched: bool
    student_id: Optional[str]
    similarity: float
    margin_from_second: float
    reason: str
    top_candidates: List[CandidateScore]

