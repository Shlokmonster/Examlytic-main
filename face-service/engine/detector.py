"""YuNet face detection & single-face quality validation via OpenCV FaceDetectorYN."""

from pathlib import Path
from typing import List, Optional, Union
import cv2
import numpy as np

from .types import (
    BiometricError,
    BoundingBox,
    DetectedFace,
    FaceTooSmallError,
    MultipleFacesDetectedError,
    NoFaceDetectedError,
)

DEFAULT_YUNET_MODEL = (
    Path(__file__).resolve().parent.parent / "models" / "face_detection_yunet_2023mar.onnx"
)


def decode_image(image_input: Union[bytes, np.ndarray]) -> np.ndarray:
    """Decode raw image bytes (JPEG/PNG/WebP) or validate an existing BGR ndarray."""
    if isinstance(image_input, np.ndarray):
        if image_input.size == 0 or image_input.ndim < 2:
            raise BiometricError("INVALID_IMAGE", "Empty or invalid image array.")
        return image_input

    if isinstance(image_input, (bytes, bytearray)):
        buf = np.frombuffer(image_input, dtype=np.uint8)
        img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
        if img is None:
            raise BiometricError("INVALID_IMAGE", "Unable to decode image bytes.")
        return img

    raise BiometricError("INVALID_IMAGE", f"Unsupported image type: {type(image_input)}")


class YuNetDetector:
    """Thread-safe wrapper around OpenCV's FaceDetectorYN (YuNet ONNX)."""

    def __init__(
        self,
        model_path: Union[str, Path] = DEFAULT_YUNET_MODEL,
        score_threshold: float = 0.75,
        nms_threshold: float = 0.3,
        top_k: int = 5000,
    ) -> None:
        self.model_path = Path(model_path)
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"YuNet model not found at {self.model_path}. Run scripts/download_models.py."
            )
        self.score_threshold = score_threshold
        self.nms_threshold = nms_threshold
        self.top_k = top_k
        self._detector = cv2.FaceDetectorYN.create(
            model=str(self.model_path),
            config="",
            input_size=(320, 320),
            score_threshold=self.score_threshold,
            nms_threshold=self.nms_threshold,
            top_k=self.top_k,
        )

    def detect_faces(self, image: Union[bytes, np.ndarray]) -> List[DetectedFace]:
        """Return all faces detected in the BGR image."""
        bgr = decode_image(image)
        h, w = bgr.shape[:2]
        self._detector.setInputSize((w, h))
        _, raw_faces = self._detector.detect(bgr)

        if raw_faces is None or len(raw_faces) == 0:
            return []

        results: List[DetectedFace] = []
        for row in raw_faces:
            bbox = BoundingBox(
                x=float(row[0]),
                y=float(row[1]),
                width=float(row[2]),
                height=float(row[3]),
            )
            landmarks = (
                (float(row[4]), float(row[5])),
                (float(row[6]), float(row[7])),
                (float(row[8]), float(row[9])),
                (float(row[10]), float(row[11])),
                (float(row[12]), float(row[13])),
            )
            results.append(
                DetectedFace(
                    bbox=bbox,
                    confidence=float(row[14]),
                    landmarks=landmarks,
                    raw_detection=row.astype(np.float32),
                )
            )
        return results

    def detect_single_face(
        self,
        image: Union[bytes, np.ndarray],
        min_face_size: int = 48,
    ) -> DetectedFace:
        """Strictly require exactly one clear face meeting minimum pixel dimensions."""
        faces = self.detect_faces(image)
        if len(faces) == 0:
            raise NoFaceDetectedError()
        if len(faces) > 1:
            raise MultipleFacesDetectedError(len(faces))

        face = faces[0]
        if face.bbox.width < min_face_size or face.bbox.height < min_face_size:
            raise FaceTooSmallError(face.bbox.width, face.bbox.height, min_face_size)

        return face


def detect_face(
    image: Union[bytes, np.ndarray],
    detector: Optional[YuNetDetector] = None,
    min_face_size: int = 48,
) -> DetectedFace:
    """Convenience functional API for single-face detection."""
    det = detector or YuNetDetector()
    return det.detect_single_face(image, min_face_size=min_face_size)

