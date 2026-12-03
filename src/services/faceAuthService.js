import supabase from '../SupabaseClient';

const DEFAULT_FACE_SERVICE_URL = 'http://localhost:8001';

export const getFaceServiceUrl = () => {
  const configured = import.meta.env?.VITE_FACE_SERVICE_URL;
  return (configured || DEFAULT_FACE_SERVICE_URL).replace(/\/+$/, '');
};

/**
 * Query caller's face enrollment & session verification status via Supabase RPC.
 * Admins are automatically marked exempt (requires_face_auth = false, face_verified = true).
 */
export const getMyFaceAuthStatus = async (roleHint = 'student') => {
  if (roleHint === 'admin') {
    return {
      requiresFaceAuth: false,
      enrolled: true,
      enrollmentStatus: 'exempt_admin',
      faceVerified: true,
      verifiedUntil: null,
    };
  }

  try {
    const { data, error } = await supabase.rpc('get_my_face_auth_status_v1');
    if (error) {
      console.warn('[faceAuthService] Status RPC notice:', error.message);
      return {
        requiresFaceAuth: true,
        enrolled: false,
        enrollmentStatus: 'not_enrolled',
        faceVerified: false,
        verifiedUntil: null,
        rpcError: error.message,
      };
    }

    return {
      requiresFaceAuth: Boolean(data?.requires_face_auth ?? true),
      enrolled: Boolean(data?.enrolled ?? false),
      enrollmentStatus: data?.enrollment_status || 'not_enrolled',
      faceVerified: Boolean(data?.face_verified ?? false),
      verifiedUntil: data?.verified_until || null,
    };
  } catch (err) {
    console.error('[faceAuthService] Error checking face auth status:', err);
    return {
      requiresFaceAuth: true,
      enrolled: false,
      enrollmentStatus: 'not_enrolled',
      faceVerified: false,
      verifiedUntil: null,
    };
  }
};

/**
 * Call Python FastAPI /v1/verify with live webcam capture + multi-frame liveness burst.
 */
export const verifyStudentFace = async ({
  userId,
  imageBase64,
  framesBase64 = null,
  challengeType = null,
}) => {
  const { data: { session } } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new Error('Active Supabase session required for face verification.');
  }

  let response;
  try {
    response = await fetch(`${getFaceServiceUrl()}/v1/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        user_id: userId || undefined,
        image_base64: imageBase64,
        frames_base64: framesBase64,
        challenge_type: challengeType,
      }),
    });
  } catch {
    throw new Error(`Cannot reach face recognition service at ${getFaceServiceUrl()}. Ensure the service is running.`);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detailMsg =
      typeof payload?.detail === 'string'
        ? payload.detail
        : payload?.detail?.message || `Verification failed (${response.status})`;
    throw new Error(detailMsg);
  }

  return payload;
};

/**
 * Admin-only: Enroll a student's reference photograph into private Supabase Storage
 * and register their encrypted SFace template via FastAPI /v1/enroll.
 */
export const enrollStudentFace = async ({ userId, imageBase64 }) => {
  const { data: { session } } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new Error('Admin session required for face enrollment.');
  }

  let response;
  try {
    response = await fetch(`${getFaceServiceUrl()}/v1/enroll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        user_id: userId,
        image_base64: imageBase64,
        replace_existing: true,
      }),
    });
  } catch {
    throw new Error(`Cannot reach face recognition service at ${getFaceServiceUrl()}. Ensure the service is running.`);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detailMsg =
      typeof payload?.detail === 'string'
        ? payload.detail
        : payload?.detail?.message || `Enrollment failed (${response.status})`;
    throw new Error(detailMsg);
  }

  return payload;
};

/**
 * Admin-only: List student face enrollment statuses via RPC.
 */
export const listFaceEnrollments = async () => {
  const { data, error } = await supabase.rpc('admin_list_face_enrollments_v1');
  if (error) throw error;
  return Array.isArray(data) ? data : [];
};

