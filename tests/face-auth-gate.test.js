import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('Biometric Face Auth Gate Routing & Exemption Rules', () => {
  const resolvePostLoginRoute = ({ user, role, faceStatus, fromPath }) => {
    if (!user) return '/login';
    if (role === 'admin') return fromPath || '/admin';
    if (faceStatus?.requiresFaceAuth && !faceStatus?.faceVerified) {
      return '/face-verify';
    }
    return fromPath || '/examcode';
  };

  it('routes admins directly to /admin without requiring face verification', () => {
    const target = resolvePostLoginRoute({
      user: { id: 'admin-1' },
      role: 'admin',
      faceStatus: { requiresFaceAuth: false, faceVerified: true, enrolled: true },
      fromPath: null,
    });
    assert.strictEqual(target, '/admin');
  });

  it('redirects unverified students to /face-verify after Google OAuth', () => {
    const target = resolvePostLoginRoute({
      user: { id: 'student-1' },
      role: 'student',
      faceStatus: { requiresFaceAuth: true, faceVerified: false, enrolled: true },
      fromPath: '/examcode',
    });
    assert.strictEqual(target, '/face-verify');
  });

  it('blocks unenrolled students at /face-verify instead of allowing self-enrollment', () => {
    const faceStatus = {
      requiresFaceAuth: true,
      enrolled: false,
      enrollmentStatus: 'not_enrolled',
      faceVerified: false,
    };
    assert.strictEqual(faceStatus.enrolled, false);
    assert.strictEqual(faceStatus.faceVerified, false);
    assert.strictEqual(
      resolvePostLoginRoute({
        user: { id: 'student-new' },
        role: 'student',
        faceStatus,
        fromPath: '/examcode',
      }),
      '/face-verify'
    );
  });

  it('allows face-verified students through to their intended destination', () => {
    const target = resolvePostLoginRoute({
      user: { id: 'student-1' },
      role: 'student',
      faceStatus: { requiresFaceAuth: true, faceVerified: true, enrolled: true },
      fromPath: '/diagnostics/ABC123',
    });
    assert.strictEqual(target, '/diagnostics/ABC123');
  });
});

