import { Routes, Route, Navigate, useLocation, useParams } from "react-router-dom";
import { ToastContainer } from "react-toastify";
import { useAuth } from "./hooks/useAuth";

// Pages
import Login from "./Pages/Login";
import ExamIntro from "./Pages/ExamIntro";
import ExamAttempt from "./Pages/ExamAttempt";
import ExamBlocked from "./Pages/ExamBlocked";
import ExamStatusCheck from "./Components/ExamStatusCheck";
import Examdone from "./Pages/Examdone";
import ExamRedirect from "./Pages/ExamRedirect";
import Examcode from "./Pages/Examcode";
import { ExamActivityProvider } from "./context/ExamActivityProvider";
import Diagnostics from "./Pages/Diagnostics";
import Loader from "./Components/common/Loader";
import AdminV2Routes from "./admin-v2/AdminV2Routes";
import Landing from "./landing/Landing";
import FaceVerify from "./Pages/FaceVerify";

/**
 * Route protection wrapper:
 * - Shows loading state during initial session & role discovery
 * - Preserves requested location URL if unauthenticated
 * - Enforces biometric face verification for students (admins exempt)
 * - Restricts access to role-gated routes
 */
function ProtectedRoute({ children, requiredRole, skipFaceGate = false }) {
  const { user, role, faceStatus, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <Loader fullPage message="Authenticating session..." />;
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requiredRole && role !== requiredRole) {
    return <Navigate to={role === "admin" ? "/admin" : "/examcode"} replace />;
  }

  if (!skipFaceGate && role === "student" && faceStatus?.requiresFaceAuth && !faceStatus?.faceVerified) {
    return <Navigate to="/face-verify" state={{ from: location }} replace />;
  }

  return children;
}

/** Old Live Monitor links (/admin/monitor/:examId, /monitor/:examId) -> the Live Monitor page. */
function LiveMonitorRedirect() {
  const { examId } = useParams();
  return <Navigate to={`/admin/live-monitor?exam=${encodeURIComponent(examId)}`} replace />;
}

/** Links from the preview period (/v2/admin/...) -> /admin/... */
function V2AdminRedirect() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/v2\/admin/, "/admin")}${search}${hash}`} replace />;
}

function App() {
  const { user, role, faceStatus, loading } = useAuth();

  if (loading) {
    return <Loader fullPage message="Loading application..." />;
  }

  return (
    <ExamActivityProvider enabled={role === "admin"}>
    <Routes>
      {/* Public / Authentication Route */}
      <Route path="/login" element={<Login />} />
      <Route
        path="/face-verify"
        element={
          <ProtectedRoute skipFaceGate>
            <FaceVerify />
          </ProtectedRoute>
        }
      />

      {/* Public landing page. Preview route while it's being built; `/` switches to it at the end. */}
      <Route path="/landing" element={<Landing />} />

      {/* Common Exam Routes (Accessible by authenticated users) */}
      <Route
        path="/exam/:id"
        element={
          <ProtectedRoute>
            <ExamStatusCheck />
          </ProtectedRoute>
        }
      >
        <Route index element={<ExamIntro />} />
        <Route path="attempt" element={<ExamAttempt />} />
        <Route path="blocked" element={<ExamBlocked />} />
      </Route>

      <Route
        path="/exam/attempt/:id"
        element={
          <ProtectedRoute>
            <ExamAttempt />
          </ProtectedRoute>
        }
      />

      <Route
        path="/exam-redirect"
        element={
          <ProtectedRoute>
            <ExamRedirect />
          </ProtectedRoute>
        }
      />
      <Route
        path="/exam-redirect/:id"
        element={
          <ProtectedRoute>
            <ExamRedirect />
          </ProtectedRoute>
        }
      />

      <Route
        path="/examdone"
        element={
          <ProtectedRoute>
            <Examdone />
          </ProtectedRoute>
        }
      />
      <Route
        path="/exam/:examId/done"
        element={
          <ProtectedRoute>
            <Examdone />
          </ProtectedRoute>
        }
      />

      {/* Admin (the redesigned admin, src/admin-v2) */}
      <Route
        path="/admin/*"
        element={
          <ProtectedRoute requiredRole="admin">
            <AdminV2Routes />
          </ProtectedRoute>
        }
      />
      {/* Old admin links keep working */}
      <Route path="/admin/monitor/:examId" element={<LiveMonitorRedirect />} />
      <Route path="/monitor/:examId" element={<LiveMonitorRedirect />} />
      <Route path="/create-exam" element={<Navigate to="/admin/exams/new" replace />} />
      <Route path="/v2/admin/*" element={<V2AdminRedirect />} />

      {/* Student Protected Routes */}
      <Route
        path="/examcode"
        element={
          <ProtectedRoute requiredRole="student">
            <Examcode />
          </ProtectedRoute>
        }
      />
      <Route
        path="/diagnostics/:examCode"
        element={
          <ProtectedRoute requiredRole="student">
            <Diagnostics />
          </ProtectedRoute>
        }
      />
      <Route path="/exam" element={<Navigate to="/examcode" replace />} />

      {/* Root & Catch-all Fallbacks */}
      <Route
        path="/"
        element={
          user ? (
            <Navigate
              to={
                role === "admin"
                  ? "/admin"
                  : faceStatus?.faceVerified
                  ? "/examcode"
                  : "/face-verify"
              }
              replace
            />
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route
        path="*"
        element={
          user ? (
            <Navigate
              to={
                role === "admin"
                  ? "/admin"
                  : faceStatus?.faceVerified
                  ? "/examcode"
                  : "/face-verify"
              }
              replace
            />
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
    </Routes>
    {/* Pop-up messages for the student pages (toast() in ExamAttempt / ExamStatusCheck). The admin has its own. */}
    <ToastContainer position="top-right" newestOnTop theme="colored" />
    </ExamActivityProvider>
  );
}

export default App;
