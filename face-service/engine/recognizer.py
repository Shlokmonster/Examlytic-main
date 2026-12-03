"""OpenCV landmark alignment + SFace 128-D embedding extraction."""

from pathlib import Path
from typing import Optional, Union
import cv2
import numpy as np

from .detector import YuNetDetector, decode_image
from .types import DetectedFace

DEFAULT_SFACE_MODEL = (
    Path(__file__).resolve().parent.parent / "models" / "face_recognition_sface_2021dec.onnx"
)


class SFaceRecognizer:
    """Wrapper around OpenCV's FaceRecognizerSF (SFace ONNX)."""

    def __init__(self, model_path: Union[str, Path] = DEFAULT_SFACE_MODEL) -> None:
        self.model_path = Path(model_path)
        if not self.model_path.exists():
            raise FileNotFoundError(
                f"SFace model not found at {self.model_path}. Run scripts/download_models.py."
            )
        self._recognizer = cv2.FaceRecognizerSF.create(
            model=str(self.model_path),
            config="",
        )

    def align_crop(self, image: Union[bytes, np.ndarray], face: DetectedFace) -> np.ndarray:
        """Align and crop the face to SFace's canonical 112x112 frame using 5 landmarks."""
        bgr = decode_image(image)
        return self._recognizer.alignCrop(bgr, face.raw_detection)

    def extract_embedding(
        self,
        image: Union[bytes, np.ndarray],
        face: DetectedFace,
    ) -> np.ndarray:
        """Align crop and compute L2-normalized 128-D float32 SFace embedding."""
        aligned = self.align_crop(image, face)
        feature = self._recognizer.feature(aligned)
        vec = np.asarray(feature, dtype=np.float32).reshape(-1)
        norm = float(np.linalg.norm(vec))
        if norm > 0.0:
            vec = vec / norm
        return vec


def generate_embedding(
    image: Union[bytes, np.ndarray],
    face: Optional[DetectedFace] = None,
    detector: Optional[YuNetDetector] = None,
    recognizer: Optional[SFaceRecognizer] = None,
    min_face_size: int = 48,
) -> np.ndarray:
    """Detect (if needed), align, and generate a normalized 128-D embedding."""
    bgr = decode_image(image)
    det_face = face or (detector or YuNetDetector()).detect_single_face(
        bgr, min_face_size=min_face_size
    )
    rec = recognizer or SFaceRecognizer()
    return rec.extract_embedding(bgr, det_face)

