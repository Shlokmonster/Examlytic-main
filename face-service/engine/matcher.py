"""NumPy cosine similarity engine for 1:1 verification and 1:N student identification."""

from typing import Dict, List, Sequence, Tuple
import numpy as np

from .types import CandidateScore, IdentificationResult, MatchResult

# OpenCV Zoo SFace recommended cosine similarity threshold is ~0.363;
# we use 0.40 as a stricter default for exam authentication, configurable per deployment.
DEFAULT_VERIFY_THRESHOLD = 0.40
DEFAULT_IDENTIFY_THRESHOLD = 0.42
DEFAULT_AMBIGUITY_MARGIN = 0.05


def l2_normalize(vector: Sequence[float]) -> np.ndarray:
    """Convert to float32 1D array and L2-normalize safely."""
    arr = np.asarray(vector, dtype=np.float32).reshape(-1)
    norm = float(np.linalg.norm(arr))
    if norm == 0.0:
        return arr
    return arr / norm


def cosine_similarity(emb_a: Sequence[float], emb_b: Sequence[float]) -> float:
    """Compute cosine similarity S(A, B) = (A . B) / (||A|| ||B||)."""
    a = l2_normalize(emb_a)
    b = l2_normalize(emb_b)
    if a.shape != b.shape or a.size == 0:
        raise ValueError(f"Incompatible embedding shapes: {a.shape} vs {b.shape}")
    return float(np.dot(a, b))


def compare_faces(
    embedding_a: Sequence[float],
    embedding_b: Sequence[float],
    threshold: float = DEFAULT_VERIFY_THRESHOLD,
) -> MatchResult:
    """1:1 verification between two 128-D face embeddings."""
    sim = cosine_similarity(embedding_a, embedding_b)
    return MatchResult(
        matched=sim >= threshold,
        similarity=round(sim, 6),
        threshold=threshold,
    )


def identify_student(
    probe_embedding: Sequence[float],
    enrolled_templates: Dict[str, Sequence[float]],
    threshold: float = DEFAULT_IDENTIFY_THRESHOLD,
    ambiguity_margin: float = DEFAULT_AMBIGUITY_MARGIN,
    top_k: int = 5,
) -> IdentificationResult:
    """
    1:N identification against up to N (e.g. 500) enrolled student embeddings.
    Applies both an acceptance threshold and an ambiguity rejection margin
    between the best and second-best matches.
    """
    if not enrolled_templates:
        return IdentificationResult(
            matched=False,
            student_id=None,
            similarity=0.0,
            margin_from_second=0.0,
            reason="NO_ENROLLED_TEMPLATES",
            top_candidates=[],
        )

    probe = l2_normalize(probe_embedding)
    student_ids = list(enrolled_templates.keys())
    matrix = np.stack([l2_normalize(enrolled_templates[sid]) for sid in student_ids], axis=0)

    # Vectorized cosine similarity across all enrolled templates at once
    scores = matrix @ probe
    order = np.argsort(-scores)

    ranked: List[CandidateScore] = [
        CandidateScore(student_id=student_ids[int(idx)], similarity=round(float(scores[idx]), 6))
        for idx in order[: max(1, top_k)]
    ]

    best = ranked[0]
    second_score = ranked[1].similarity if len(ranked) > 1 else -1.0
    margin = round(best.similarity - second_score, 6) if len(ranked) > 1 else 1.0

    if best.similarity < threshold:
        return IdentificationResult(
            matched=False,
            student_id=None,
            similarity=best.similarity,
            margin_from_second=margin,
            reason="BELOW_THRESHOLD",
            top_candidates=ranked,
        )

    if len(ranked) > 1 and margin < ambiguity_margin:
        return IdentificationResult(
            matched=False,
            student_id=None,
            similarity=best.similarity,
            margin_from_second=margin,
            reason="AMBIGUOUS_MATCH",
            top_candidates=ranked,
        )

    return IdentificationResult(
        matched=True,
        student_id=best.student_id,
        similarity=best.similarity,
        margin_from_second=margin,
        reason="MATCHED",
        top_candidates=ranked,
    )

