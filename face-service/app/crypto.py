"""AES-256-GCM encryption for 128-D float32 face embeddings stored in Supabase."""

import base64
import hashlib
import os
from typing import Sequence
import numpy as np
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_SIZE = 12


def _derive_aes_key(secret: str) -> bytes:
    if not secret or len(secret.strip()) < 16:
        raise ValueError(
            "FACE_EMBEDDING_SECRET must be set and at least 16 characters long."
        )
    return hashlib.sha256(secret.encode("utf-8")).digest()


def encrypt_embedding(embedding: Sequence[float], secret: str) -> str:
    """Serialize float32 vector to bytes and encrypt with AES-256-GCM (base64 token)."""
    key = _derive_aes_key(secret)
    vec = np.asarray(embedding, dtype=np.float32).reshape(-1)
    if vec.size == 0:
        raise ValueError("Cannot encrypt an empty embedding vector.")
    nonce = os.urandom(NONCE_SIZE)
    aesgcm = AESGCM(key)
    ciphertext = aesgcm.encrypt(nonce, vec.tobytes(), None)
    return base64.b64encode(nonce + ciphertext).decode("ascii")


def decrypt_embedding(token: str, secret: str) -> np.ndarray:
    """Decrypt base64 AES-256-GCM token back into a 1-D float32 NumPy embedding."""
    key = _derive_aes_key(secret)
    raw = base64.b64decode(token.encode("ascii"))
    if len(raw) <= NONCE_SIZE:
        raise ValueError("Corrupted encrypted embedding payload.")
    nonce, ciphertext = raw[:NONCE_SIZE], raw[NONCE_SIZE:]
    aesgcm = AESGCM(key)
    plaintext = aesgcm.decrypt(nonce, ciphertext, None)
    return np.frombuffer(plaintext, dtype=np.float32).copy()

