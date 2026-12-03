import { useEffect, useRef, useState, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { FaCamera, FaCheckCircle, FaExclamationTriangle, FaLock, FaSignOutAlt, FaUserShield } from 'react-icons/fa';
import BrandMark from '../Components/common/BrandMark';
import Loader from '../Components/common/Loader';
import { useAuth } from '../hooks/useAuth';
import { verifyStudentFace } from '../services/faceAuthService';

const CHALLENGES = [
  { id: 'head_move', label: 'Slightly turn or nod your head while looking at the camera' },
];

export default function FaceVerify() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, role, profile, faceStatus, loading, signOut, refreshFaceStatus } = useAuth();

  const videoRef = useRef(null);
  const streamRef = useRef(null);

  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [resultState, setResultState] = useState(null); // { ok, reason, similarity, message }
  const [attempts, setAttempts] = useState(0);

  const destination = location.state?.from?.pathname || '/examcode';

  // Redirect admins or already-verified students immediately
  useEffect(() => {
    if (loading || !user) return;
    if (role === 'admin') {
      navigate('/admin', { replace: true });
      return;
    }
    if (faceStatus?.faceVerified) {
      navigate(destination, { replace: true });
    }
  }, [loading, user, role, faceStatus, destination, navigate]);

  // Start webcam only if the student is enrolled
  useEffect(() => {
    if (loading || !user || role !== 'student' || !faceStatus?.enrolled) {
      return undefined;
    }

    let cancelled = false;
    const startCamera = async () => {
      try {
        setCameraError(null);
        const preferredId = localStorage.getItem('examlytic_preferred_camera_id');
        const videoConstraints = preferredId
          ? { deviceId: { ideal: preferredId }, width: { ideal: 640 }, height: { ideal: 480 } }
          : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } };

        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        if (cancelled) {
          mediaStream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = mediaStream;
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraReady(true);
      } catch (err) {
        setCameraError(
          err?.message || 'Camera access is required for face verification.'
        );
      }
    };

    startCamera();
    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [loading, user, role, faceStatus?.enrolled]);

  const captureFrameBase64 = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return null;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.9);
  }, []);

  const captureBurst = useCallback(async (count = 4, intervalMs = 280) => {
    const frames = [];
    for (let i = 0; i < count; i++) {
      const frame = captureFrameBase64();
      if (frame) frames.push(frame);
      if (i < count - 1) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
    return frames;
  }, [captureFrameBase64]);

  const handleVerify = async () => {
    if (!cameraReady || verifying) return;
    setVerifying(true);
    setResultState(null);

    try {
      const frames = await captureBurst(4, 280);
      if (frames.length === 0) {
        throw new Error('Could not capture frame from webcam.');
      }

      const res = await verifyStudentFace({
        userId: user.id,
        imageBase64: frames[frames.length - 1],
        framesBase64: frames,
        challengeType: CHALLENGES[0].id,
      });

      if (res.verified) {
        await refreshFaceStatus();
        setResultState({
          ok: true,
          reason: res.reason,
          similarity: res.similarity,
          message: 'Identity verified. Redirecting to Examlytic...',
        });
        setTimeout(() => navigate(destination, { replace: true }), 650);
      } else {
        setAttempts((a) => a + 1);
        setResultState({
          ok: false,
          reason: res.reason,
          similarity: res.similarity,
          message:
            res.reason === 'STATIC_IMAGE_SPOOF'
              ? 'Liveness check failed (static image detected). Please blink or move naturally.'
              : res.reason === 'CHALLENGE_NOT_COMPLETED'
              ? 'Please move or turn your head slightly during capture.'
              : res.reason === 'NOT_ENROLLED'
              ? 'Your face is not enrolled. Please contact your administrator.'
              : 'You do not have access to this platform — face verification did not match.',
        });
      }
    } catch (err) {
      setAttempts((a) => a + 1);
      setResultState({
        ok: false,
        reason: 'SERVICE_ERROR',
        message: err?.message || 'Face verification service error. Please try again.',
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleLogout = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  if (loading) {
    return <Loader fullPage message="Checking biometric access..." />;
  }

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#F8FAFC', display: 'flex', flexDirection: 'column', fontFamily: "'Inter', -apple-system, sans-serif" }}>
      <header className="diagnostics-nav" style={{ backgroundColor: '#fff', borderBottom: '1px solid #E5E7EB', padding: '0.85rem 2rem' }}>
        <div className="nav-container" style={{ maxWidth: '1280px', margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <BrandMark fallback="BIOMETRIC GATE" />
          <button
            type="button"
            onClick={handleLogout}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '8px 14px',
              borderRadius: '8px',
              border: '1px solid #E2E8F0',
              backgroundColor: '#FFFFFF',
              color: '#334155',
              fontSize: '0.85rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <FaSignOutAlt /> Sign Out
          </button>
        </div>
      </header>

      <main style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
        <div style={{
          width: '100%',
          maxWidth: '520px',
          backgroundColor: '#FFFFFF',
          borderRadius: '16px',
          border: '1px solid #E2E8F0',
          padding: '28px',
          boxShadow: '0 10px 25px -5px rgba(15, 23, 42, 0.08)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' }}>
            <div style={{ width: '40px', height: '40px', borderRadius: '10px', backgroundColor: '#ECFDF5', color: '#059669', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <FaUserShield size={20} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: '#0F172A' }}>
                Biometric Face Verification
              </h1>
              <p style={{ margin: 0, fontSize: '0.82rem', color: '#64748B' }}>
                Signed in as {profile?.email || user?.email}
              </p>
            </div>
          </div>

          {!faceStatus?.enrolled ? (
            <div style={{
              marginTop: '18px',
              padding: '18px',
              borderRadius: '12px',
              backgroundColor: '#FEF2F2',
              border: '1px solid #FECACA',
              color: '#991B1B',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '1rem', marginBottom: '8px' }}>
                <FaLock /> Access Denied — Face Not Enrolled
              </div>
              <p style={{ margin: '0 0 14px 0', fontSize: '0.9rem', lineHeight: 1.5 }}>
                You do not have access to this platform yet because no reference face photograph is enrolled for your account. Please contact your institution administrator to enroll your face profile.
              </p>
              <button
                type="button"
                onClick={handleLogout}
                style={{
                  width: '100%',
                  padding: '10px 16px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Return to Login
              </button>
            </div>
          ) : (
            <>
              <div style={{
                marginTop: '14px',
                padding: '10px 14px',
                borderRadius: '10px',
                backgroundColor: '#ECFDF5',
                border: '1px solid #A7F3D0',
                color: '#065F46',
                fontSize: '0.85rem',
                fontWeight: 600,
              }}>
                Liveness Prompt: {CHALLENGES[0].label}
              </div>

              <div style={{
                marginTop: '16px',
                position: 'relative',
                borderRadius: '12px',
                overflow: 'hidden',
                backgroundColor: '#0F172A',
                aspectRatio: '4 / 3',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}>
                {cameraError ? (
                  <div style={{ color: '#FCA5A5', padding: '20px', textAlign: 'center', fontSize: '0.9rem' }}>
                    {cameraError}
                  </div>
                ) : (
                  <video
                    ref={videoRef}
                    autoPlay
                    muted
                    playsInline
                    style={{ width: '100%', height: '100%', objectFit: 'cover', transform: 'scaleX(-1)' }}
                  />
                )}
              </div>

              {resultState && (
                <div style={{
                  marginTop: '14px',
                  padding: '12px 14px',
                  borderRadius: '10px',
                  backgroundColor: resultState.ok ? '#ECFDF5' : '#FEF2F2',
                  border: `1px solid ${resultState.ok ? '#A7F3D0' : '#FECACA'}`,
                  color: resultState.ok ? '#065F46' : '#991B1B',
                  fontSize: '0.86rem',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}>
                  {resultState.ok ? <FaCheckCircle /> : <FaExclamationTriangle />}
                  <span>{resultState.message}</span>
                </div>
              )}

              <button
                type="button"
                disabled={!cameraReady || verifying}
                onClick={handleVerify}
                style={{
                  marginTop: '16px',
                  width: '100%',
                  padding: '12px 18px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: !cameraReady || verifying ? '#94A3B8' : '#059669',
                  color: '#FFFFFF',
                  fontSize: '0.95rem',
                  fontWeight: 700,
                  cursor: !cameraReady || verifying ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                }}
              >
                <FaCamera />
                {verifying ? 'Verifying Face & Liveness...' : attempts > 0 ? 'Retry Face Verification' : 'Verify & Enter Platform'}
              </button>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

