"""Download official OpenCV Zoo YuNet & SFace ONNX models into face-service/models/."""

from pathlib import Path
import urllib.request

MODELS_DIR = Path(__file__).resolve().parent.parent / "models"

MODELS = {
    "face_detection_yunet_2023mar.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/"
        "face_detection_yunet/face_detection_yunet_2023mar.onnx"
    ),
    "face_recognition_sface_2021dec.onnx": (
        "https://github.com/opencv/opencv_zoo/raw/main/models/"
        "face_recognition_sface/face_recognition_sface_2021dec.onnx"
    ),
}


def download_models(force: bool = False) -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    for filename, url in MODELS.items():
        dest = MODELS_DIR / filename
        if dest.exists() and not force:
            print(f"[models] Already present: {dest} ({dest.stat().st_size} bytes)")
            continue
        print(f"[models] Downloading {filename}...")
        urllib.request.urlretrieve(url, dest)
        print(f"[models] Saved {dest} ({dest.stat().st_size} bytes)")


if __name__ == "__main__":
    download_models()

