import { useEffect, useState, useRef, useCallback } from "react";
import { Box, TextField } from '@mui/material';
import { useParams, useNavigate } from "react-router-dom"
import supabase from "../SupabaseClient"
import Navbar from "../Components/common/Navbar"
import { Room, Track } from 'livekit-client';
import { FaVideo, FaVideoSlash, FaDesktop, FaExclamationTriangle, FaUser, FaFlag, FaRegFlag, FaLock, FaChevronLeft, FaChevronRight, FaCalculator, FaCheckCircle, FaInfoCircle, FaPencilAlt, FaEraser, FaTrash, FaShieldAlt } from 'react-icons/fa';
import { useReactMediaRecorder } from 'react-media-recorder';
import { uploadToCloudinary } from "../utils/cloudinary";
import Loader from "../Components/common/Loader";
import { toast } from 'react-toastify';
import { fetchLiveKitToken, sendStudentHeartbeat, autoSaveAnswers, submitExamAttempt, fetchExamDetails } from "../services/examService";
import {
  logExamEvent,
  logExamFlag,
  flushPendingAttemptEvents,
  flushQueuedExamEvents,
} from "../services/examActivity";
import { useWebcamProctoring } from "../services/proctoring/useWebcamProctoring";
import { useExamLockdown } from "../services/proctoring/useExamLockdown";
import { DEVICE_CHECKS, resolveDeviceChecks, wholeScreenShared } from "../services/proctoring/checks";
import LockOverlay from "../Components/exam/LockOverlay";
import QuestionWatermark from "../Components/exam/QuestionWatermark";
import { createTypingTracker, deviceSnapshot, tamperSignals } from "../services/proctoring/telemetry";
import { webglRenderer } from "../services/proctoring/checks";
import { parseExamConfig, resolveExamConfigFlag } from "../utils/examConfig";

export default function ExamAttempt() {
  const { id: examId } = useParams()
  const navigate = useNavigate()

  const [questions, setQuestions] = useState([])
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0)
  const [answers, setAnswers] = useState({})
  const [exam, setExam] = useState(null)
  const [timeLeft, setTimeLeft] = useState(5400)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isExamLoaded, setIsExamLoaded] = useState(false)
  const [error, setError] = useState(null)
  const videoRef = useRef()
  const canvasRef = useRef()
  const webcamStreamRef = useRef(null)
  const screenStreamRef = useRef(null)
  const isInitializingAttempt = useRef(false)
  const onStopResolver = useRef(null)
  const isDisposedRef = useRef(false)
  const [examAttemptId, setExamAttemptId] = useState(null)
  const currentAttemptIdRef = useRef(null)
  const expiresAtRef = useRef(null)
  // Raw exam questions as returned by fetchExamDetails. Only used by the
  // last-resort client grading fallback (see src/services/grading.js).
  const rawQuestionsRef = useRef([])
  const [studentId, setStudentId] = useState(null)
  const lastLogTime = useRef(Date.now())
  const logCooldown = 5000 // 5 seconds cooldown between logs for the same event
  const roomRef = useRef(null)
  const [connectionStatus, setConnectionStatus] = useState('Connecting...');
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const reconnectAttempts = useRef(0);
  const maxReconnectAttempts = 5;
  const [recordingUrl, setRecordingUrl] = useState(null);
  // Webcam checks run in useWebcamProctoring (src/services/proctoring); this
  // only mirrors the exam's webcam_proctoring setting for rendering.
  const [webcamChecksOn, setWebcamChecksOn] = useState(true);
  // Phase 4 lockdown: the exam's Block / Flag choice per device check, strict
  // tab mode (fullscreen + keyboard lock + DevTools block), and the share state:
  // pending (not asked yet) | whole | partial (a window / tab) | none (declined
  // or stopped) | unknown (the browser doesn't say what was shared).
  const [devicePolicy, setDevicePolicy] = useState(() => resolveDeviceChecks(null));
  const [strictTabsOn, setStrictTabsOn] = useState(true);
  const [shareState, setShareState] = useState('pending');
  // Phase 5: name (+ roll no) shown in the question watermark.
  const [watermarkWho, setWatermarkWho] = useState('');
  // Phase 6: typing statistics per question (sent with each telemetry tick).
  const typingRef = useRef(createTypingTracker());
  const currentQuestionIdRef = useRef(null);
  const activeQuestionId = questions[currentQuestionIndex]?.id || null;
  useEffect(() => {
    // Time on each question.
    if (activeQuestionId) typingRef.current.question(activeQuestionId, Date.now());
  }, [activeQuestionId]);
  const [flags, setFlags] = useState([]);
  const [flaggedQuestions, setFlaggedQuestions] = useState({});
  const [notes, setNotes] = useState('');
  const [currentDateTime, setCurrentDateTime] = useState(new Date());
  const [webcamReady, setWebcamReady] = useState(false);
  const [referenceTab, setReferenceTab] = useState('notes'); // 'notes' | 'diagram'
  const [diagramColor, setDiagramColor] = useState('#059669');
  const [isEraser, setIsEraser] = useState(false);
  const diagramCanvasRef = useRef(null);
  const isDrawingRef = useRef(false);
  const hasTriggeredBackSubmitRef = useRef(false);
  const historyGuardPushedRef = useRef(false);
  // True while the "Are you sure?" dialog is open or a submit is running.
  // Native dialogs exit fullscreen in Chrome; that must not be logged as cheating.
  const isFinishingRef = useRef(false);
  // Set below; called when the proctor ends the exam (realtime or heartbeat).
  const endedByProctorRef = useRef(null);
  const [proctorNotice, setProctorNotice] = useState(null);
  const handleSubmitRef = useRef(null);
  const [isFullscreenLocked, setIsFullscreenLocked] = useState(
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false
  );

  const requestFullscreenLock = useCallback(async () => {
    try {
      const elem = document.documentElement;
      if (!document.fullscreenElement) {
        if (elem.requestFullscreen) await elem.requestFullscreen();
        else if (elem.webkitRequestFullscreen) await elem.webkitRequestFullscreen();
      }
      setIsFullscreenLocked(Boolean(document.fullscreenElement || document.webkitFullscreenElement));
    } catch (err) {
      console.warn('[BrowserLock] Fullscreen request requires user gesture or was declined:', err);
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setCurrentDateTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // ---- Issue #4: refs that keep async listeners/handlers on fresh values ----
  const examAttemptIdRef = useRef(null)
  const studentIdRef = useRef(null)
  const examIdRef = useRef(examId)
  const userIdRef = useRef(null)
  const strictTabsRef = useRef(true)
  const webcamProctoringRef = useRef(true)
  // Per-event-type debounce map so one physical action -> one database row.
  const lastEventTimes = useRef({})
  // Pending window-blur timer (a blur only counts if it lasts 700 ms and the
  // tab didn't go hidden instead).
  const blurTimerRef = useRef(null)
  // When the page was hidden / lost focus, so the return can report how long.
  const awaySinceRef = useRef(null)
  // The browser's own prompts (screen-share picker, camera permission, the
  // submit confirm) take focus from the page. That isn't leaving the exam, so
  // window blurs are ignored while one is open and for a moment after.
  const nativePromptsOpenRef = useRef(0)
  const blurQuietUntilRef = useRef(0)
  // Lifecycle / recording finalization guards to keep events idempotent.
  const examStartedLoggedRef = useRef(false)
  const examEndedLoggedRef = useRef(false)
  const recordingFinalizedRef = useRef(false)
  const unmountTimerRef = useRef(null)
  const statusRef = useRef('idle')
  const recordingBlobRef = useRef(null)
  const processRecordingRef = useRef(null)
  const stopRecordingRef = useRef(null)

  useEffect(() => { examIdRef.current = examId }, [examId])
  useEffect(() => { studentIdRef.current = studentId }, [studentId])

  // Keep the attempt-id ref in sync and flush any events detected before the
  // attempt row existed (they are held in memory, never written with null).
  useEffect(() => {
    examAttemptIdRef.current = examAttemptId
    if (examAttemptId && studentId) {
      flushPendingAttemptEvents({ attemptId: examAttemptId, studentId, examId })
    }
  }, [examAttemptId, studentId, examId])

  // Respect per-exam configuration (undefined => legacy behaviour = enabled).
  // The `exams` table has no strict_tabs/webcam_proctoring columns — the flags
  // live in the `---CONFIG---` payload appended to `instructions` — so resolve
  // them through the shared parser (a real column, if ever added, still wins).
  useEffect(() => {
    strictTabsRef.current = resolveExamConfigFlag(exam, 'strict_tabs')
    webcamProctoringRef.current = resolveExamConfigFlag(exam, 'webcam_proctoring')
    setWebcamChecksOn(webcamProctoringRef.current)
    setStrictTabsOn(strictTabsRef.current)
    setDevicePolicy(resolveDeviceChecks(parseExamConfig(exam?.instructions)))
  }, [exam])

  // Replay locally queued events when connectivity returns.
  useEffect(() => {
    const handleOnline = () => { flushQueuedExamEvents() }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [])

  const formatTime = (totalSeconds) => {
    const hours = Math.floor(totalSeconds / 3600)
    const minutes = Math.floor((totalSeconds % 3600) / 60)
    const seconds = totalSeconds % 60
    return {
      hours: hours.toString().padStart(2, '0'),
      minutes: minutes.toString().padStart(2, '0'),
      seconds: seconds.toString().padStart(2, '0')
    }
  }

  const { hours, minutes, seconds } = formatTime(timeLeft)

  // Save a webcam flag (exam_flags) through the shared retry + offline queue.
  // `occurredAt` = when it really happened (the episode start), so the flag
  // time matches the recording.
  const saveFlag = useCallback(async (flagType, metadata = {}, occurredAt = null) => {
    if (!webcamProctoringRef.current) return null;
    let studentForFlag = studentIdRef.current || userIdRef.current;
    if (!studentForFlag) {
      const { data } = await supabase.auth.getSession();
      studentForFlag = data?.session?.user?.id || null;
    }
    const result = await logExamFlag(flagType, metadata, {
      attemptId: examAttemptIdRef.current || currentAttemptIdRef.current,
      studentId: studentForFlag,
      examId: examIdRef.current,
      occurredAt,
    });
    const timestamp = new Date(occurredAt || Date.now()).toISOString();
    setFlags((prev) => [
      { id: metadata.episode_id || `${flagType}-${timestamp}`, flag_type: flagType, timestamp },
      ...prev.slice(0, 9), // Keep only the 10 most recent flags
    ]);
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(`Exam Alert: ${flagType}`, {
          body: `Flagged at ${new Date(timestamp).toLocaleTimeString()}`,
          icon: '/logo192.png',
        });
      } catch {
        /* notifications are optional */
      }
    }
    return result;
  }, []);

  const beginNativePrompt = useCallback(() => {
    nativePromptsOpenRef.current += 1;
  }, []);
  const endNativePrompt = useCallback(() => {
    nativePromptsOpenRef.current = Math.max(0, nativePromptsOpenRef.current - 1);
    blurQuietUntilRef.current = Date.now() + 1500;
  }, []);
  const recorderPromptRef = useRef(false)
  // Last recorder state written to exam_logs (one RECORDING_STARTED / STOPPED each).
  const recordingStateLoggedRef = useRef(null)
  const endRecorderPrompt = useCallback(() => {
    if (!recorderPromptRef.current) return;
    recorderPromptRef.current = false;
    endNativePrompt();
  }, [endNativePrompt]);

  // Webcam episodes (src/services/proctoring/useWebcamProctoring.js):
  // one flag when an episode starts, one log row when it ends (with duration).
  const activityCtx = () => ({
    attemptId: examAttemptIdRef.current,
    studentId: studentIdRef.current,
    examId: examIdRef.current,
  });
  const handleEpisodeStart = useCallback((ep) => {
    const startedAt = new Date(ep.startedAt).toISOString();
    if (ep.type === 'DETECTION_STALLED') {
      return logExamEvent('DETECTION_STALLED', {
        episode_id: ep.episodeId,
        started_at: startedAt,
        reason: ep.details?.reason,
        message: 'Webcam checks could not run',
      }, activityCtx());
    }
    return saveFlag(ep.type, { ...ep.details, episode_id: ep.episodeId, started_at: startedAt }, ep.startedAt);
  }, [saveFlag]);
  const handleEpisodeEnd = useCallback((ep) => logExamEvent('PROCTOR_EPISODE_ENDED', {
    flag_type: ep.type,
    episode_id: ep.episodeId,
    started_at: new Date(ep.startedAt).toISOString(),
    ended_at: new Date(ep.endedAt).toISOString(),
    duration_ms: ep.durationMs,
    details: ep.details,
  }, activityCtx()), []);

  useWebcamProctoring({
    videoRef,
    canvasRef,
    enabled: webcamChecksOn && isExamLoaded,
    onEpisodeStart: handleEpisodeStart,
    onEpisodeEnd: handleEpisodeEnd,
  });

  // Phase 4: device checks, DevTools, extensions, keyboard lock (during the exam).
  const logLockdownEvent = useCallback((type, details) => logExamEvent(type, details, activityCtx()), []);
  const lockdown = useExamLockdown({
    enabled: isExamLoaded,
    policy: devicePolicy,
    strict: strictTabsOn,
    log: logLockdownEvent,
  });
  const lockdownBlockersRef = useRef([]);
  lockdownBlockersRef.current = lockdown.blockers;

  // Run face detection


  // Clean up resources
  const cleanupResources = useCallback(() => {
    console.log('Cleaning up resources...');
    isDisposedRef.current = true;
    
    if (webcamStreamRef.current) {
      webcamStreamRef.current.getTracks().forEach(track => track.stop());
      webcamStreamRef.current = null;
    }

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach(track => track.stop());
      screenStreamRef.current = null;
    }
    
    if (roomRef.current) {
      roomRef.current.disconnect();
      roomRef.current = null;
    }
  }, []);

  // Constants for upload configuration
  const MAX_RETRIES = 3;
  const CHUNK_SIZE = 1024 * 1024; // 1MB chunks
  const UPLOAD_TIMEOUT = 30000; // 30 seconds
  const CONCURRENCY = 3; // Number of parallel uploads
  
  // Configure react-media-recorder with optimized settings
  const [recordingBlob, setRecordingBlob] = useState(null);
  const [_isRecording, setIsRecording] = useState(false);
  const [_recordingReady, setRecordingReady] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadWarning, setUploadWarning] = useState(null);

  const {
    status,
    startRecording,
    stopRecording
  } = useReactMediaRecorder({
    screen: true,
    video: {
      width: { ideal: 1280, max: 1280 },
      height: { ideal: 720, max: 720 },
      frameRate: { ideal: 10, max: 15 }
    },
    // Use audio constraints instead of audioBitsPerSecond for better compatibility
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      sampleRate: 44100
    },
    // Use a more compatible mime type
    mimeType: 'video/webm',
    // Add constraints to control quality without using bitrate
    mediaRecorderOptions: {
      audioBitsPerSecond: 32000,
      videoBitsPerSecond: 1000000, // 1Mbps
      bitsPerSecond: 1032000 // Total bitrate (1000kbps video + 32kbps audio)
    },
    onStop: async (blobUrl, blob) => {
      try {
        if (!blob || blob.size === 0) {
          console.error('Empty or invalid recording blob received');
          return;
        }
        
        const sizeInMB = (blob.size / (1024 * 1024)).toFixed(2);
        console.log(`Recording stopped, size: ${sizeInMB}MB`);
        
        // Create a new blob reference to avoid potential issues with the original
        const blobCopy = new Blob([blob], { type: blob.type });
        
        // Update state with the new blob
        setRecordingBlob(blobCopy);
        setRecordingUrl(blobUrl);
        setRecordingReady(true);
        
        // Resolve the submission resolver if active
        if (onStopResolver.current) {
          console.log('Resolving deferred stopResolver with blob Copy');
          onStopResolver.current(blobCopy);
          onStopResolver.current = null;
        }
        
        console.log('Recording processing completed');
      } catch (error) {
        console.error('Error in recording onStop handler:', error);
        setError('Error processing recording: ' + error.message);
      }
    }
  });

  // Keep isRecording state synced with react-media-recorder status
  useEffect(() => {
    // The recorder's screen picker is answered once it leaves these states.
    if (status !== 'idle' && status !== 'acquiring_media') endRecorderPrompt();
    // The exact moment the screen recording starts / stops. Review markers are
    // measured from RECORDING_STARTED (examlytic_attempt_events), so they line
    // up with the video instead of the attempt start.
    const ctx = { attemptId: examAttemptIdRef.current, studentId: studentIdRef.current, examId: examIdRef.current };
    if (status === 'recording' && recordingStateLoggedRef.current !== 'recording') {
      recordingStateLoggedRef.current = 'recording';
      void logExamEvent('RECORDING_STARTED', { message: 'Screen recording started', kind: 'screen' }, ctx);
    } else if (status === 'stopped' && recordingStateLoggedRef.current === 'recording') {
      recordingStateLoggedRef.current = 'stopped';
      void logExamEvent('RECORDING_STOPPED', { message: 'Screen recording stopped', kind: 'screen' }, ctx);
    }
    if (status === 'recording') {
      setIsRecording(true);
      setRecordingReady(false);
    } else if (status === 'stopped' || status === 'idle') {
      setIsRecording(false);
    }
  }, [status, endRecorderPrompt]);

  // Clean up recording URL on unmount
  useEffect(() => {
    return () => {
      if (recordingUrl) {
        URL.revokeObjectURL(recordingUrl);
      }
    };
  }, [recordingUrl]);

  // Initialize LiveKit connection with reconnection logic
  // Start (or redo) the screen share and publish it to the exam room.
  // reuse: keep an already active share (first start). Without it (the lock
  // screen's "Share entire screen" button) the student picks again and the
  // old share is replaced. Whether the WHOLE screen was shared is checked
  // here (Exam Builder → Device checks → "Whole screen shared").
  const startScreenShareRef = useRef(null);
  const devicePolicyRef = useRef(devicePolicy);
  useEffect(() => {
    devicePolicyRef.current = devicePolicy;
  }, [devicePolicy]);
  const startScreenShare = async (room, { reuse = false } = {}) => {
    const ctx = activityCtx();
    try {
      let stream = reuse ? screenStreamRef.current : null;
      if (!stream || stream.getVideoTracks().length === 0 || !stream.active) {
        const constraints = {
          video: {
            displaySurface: 'monitor',
            logicalSurface: true,
            width: { ideal: 1280, max: 1280 },
            height: { ideal: 720, max: 720 },
            frameRate: { ideal: 10, max: 15 }
          },
          audio: false,
          // Chrome / Edge: offer whole screens, never this exam tab itself.
          monitorTypeSurfaces: 'include',
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'exclude',
        };

        beginNativePrompt();
        const fresh = await navigator.mediaDevices.getDisplayMedia(constraints).finally(endNativePrompt).catch(err => {
          console.warn('[LiveKit] Screen sharing dismissed or not permitted:', err);
          void logExamEvent('SCREEN_SHARE_DECLINED', {
            message: 'Screen sharing was dismissed or not permitted',
            error: err?.name || String(err),
          }, ctx);
          return null;
        });
        if (!fresh) {
          // Keep a share that is still running (a re-share was cancelled).
          const current = screenStreamRef.current;
          if (!current?.active) setShareState('none');
          return;
        }

        // Replace the previous share (the lock screen's "Share entire screen").
        const old = screenStreamRef.current;
        if (old && old !== fresh) {
          const oldTrack = old.getVideoTracks()[0];
          if (oldTrack && room?.localParticipant) {
            try {
              await room.localParticipant.unpublishTrack(oldTrack);
            } catch (unpubErr) {
              console.warn('[LiveKit] Could not unpublish the old screen share:', unpubErr);
            }
          }
          // stop() doesn't fire "ended", so this isn't logged as stopped.
          stopAllTracks(old);
        }
        stream = fresh;
        screenStreamRef.current = stream;
      }

      if (stream && stream.getVideoTracks().length > 0) {
        setIsScreenSharing(true);
        setConnectionStatus('Screen sharing active');

        const videoTrack = stream.getVideoTracks()[0];
        if (room?.localParticipant) {
          await room.localParticipant.publishTrack(videoTrack, { name: 'screen-share', source: Track.Source.ScreenShare });
        }

        const shareSettings = videoTrack.getSettings?.() || {};
        void logExamEvent('SCREEN_SHARE_STARTED', {
          display_surface: shareSettings.displaySurface || null,
          width: shareSettings.width || null,
          height: shareSettings.height || null,
          label: videoTrack.label || null,
        }, ctx);
        const whole = wholeScreenShared(shareSettings);
        setShareState(whole === null ? 'unknown' : whole ? 'whole' : 'partial');
        if (whole === false) {
          const mode = devicePolicyRef.current?.share_surface || DEVICE_CHECKS.share_surface.default;
          void logExamEvent(DEVICE_CHECKS.share_surface.event, {
            check: 'share_surface',
            mode,
            enforced: mode === 'block',
            detail: { display_surface: shareSettings.displaySurface },
          }, ctx);
        }
        // The OS or browser can pause a share without ending it.
        videoTrack.onmute = () => {
          if (isDisposedRef.current) return;
          void logExamEvent('SCREEN_SHARE_PAUSED', { message: 'Screen share stopped sending video' }, ctx);
        };
        videoTrack.onunmute = () => {
          if (isDisposedRef.current) return;
          void logExamEvent('SCREEN_SHARE_RESUMED', { message: 'Screen share is sending video again' }, ctx);
        };

        videoTrack.onended = () => {
          console.log('[LiveKit] Screen sharing track ended');
          setIsScreenSharing(false);
          setShareState('none');
          setConnectionStatus('Screen sharing ended by user');
          if (!isDisposedRef.current) {
            void logExamEvent('SCREEN_SHARE_STOPPED', {
              message: 'Screen sharing stopped by the user',
            }, ctx);
          }
          stopAllTracks(stream);
        };
      }
    } catch (err) {
      console.warn('[LiveKit] Screen share setup note (camera feed active):', err);
    }
  };
  useEffect(() => {
    startScreenShareRef.current = startScreenShare;
  });

  const setupPeerConnection = useCallback(async () => {
    if (reconnectAttempts.current >= maxReconnectAttempts) {
      setConnectionStatus('Failed to connect after multiple attempts. Please refresh the page.');
      return;
    }

    try {
      setConnectionStatus('Requesting streaming credentials...');
      
      const { data: { user } } = await supabase.auth.getUser();
      const resolvedStudentName = user?.user_metadata?.full_name || user?.email || 'Student';
      const effectiveAttemptId = currentAttemptIdRef.current || examAttemptId || 'attempt';
      const effectiveStudentId = studentId || user?.id || 'unknown';

      const { token, url } = await fetchLiveKitToken({
        roomName: `exam-${examId}`,
        participantName: `student___${effectiveAttemptId}___${effectiveStudentId}`,
        studentName: resolvedStudentName,
        isPublisher: true,
      });

      if (!url) {
        throw new Error('LiveKit streaming server URL is missing from server response. Please verify configuration.');
      }

      setConnectionStatus('Connecting to streaming server...');
      const room = new Room();

      room.on('disconnected', () => {
        if (isDisposedRef.current) {
          console.log('Disconnected intentionally. Skipping reconnect.');
          return;
        }
        console.log('Disconnected from LiveKit server. Reconnecting...');
        setConnectionStatus('Disconnected. Reconnecting...');
        reconnectAttempts.current++;
        setTimeout(() => {
          if (!isDisposedRef.current) {
            setupPeerConnection();
          }
        }, 2000);
      });

      await room.connect(url, token);
      console.log('Connected to LiveKit room:', room.name);
      setConnectionStatus('Connected to streaming server');
      reconnectAttempts.current = 0;
      roomRef.current = room;

      // 1. Immediately publish webcam video track for proctor live monitoring
      try {
        let webcamStream = webcamStreamRef.current;
        if (!webcamStream || webcamStream.getVideoTracks().length === 0 || !webcamStream.active) {
          webcamStream = await setupWebcamStream();
        }
        if (webcamStream && webcamStream.getVideoTracks().length > 0) {
          const cameraTrack = webcamStream.getVideoTracks()[0];
          console.log('[LiveKit] Publishing student camera track...');
          await room.localParticipant.publishTrack(cameraTrack, { name: 'camera', source: Track.Source.Camera });
        }
      } catch (camErr) {
        console.warn('[LiveKit] Could not publish camera track:', camErr);
      }

      // 2. Notify backend that the stream is now connected
      if (effectiveAttemptId && effectiveAttemptId !== 'attempt') {
        try {
          await sendStudentHeartbeat(effectiveAttemptId, 'STREAM_CONNECTED');
        } catch (hbErr) {
          console.warn('[LiveKit] Initial heartbeat notice:', hbErr);
        }
      }

      // 3. Start screen share and publish track (non-blocking)
      await startScreenShareRef.current?.(room, { reuse: true });

    } catch (error) {
      console.error('Error initializing LiveKit:', error);
      setConnectionStatus(`Error: ${error.message}. Retrying...`);
      reconnectAttempts.current++;
      setTimeout(setupPeerConnection, 2000);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, studentId, examAttemptId]);

  // Stop all tracks in a stream
  const stopAllTracks = (stream) => {
    if (stream) {
      stream.getTracks().forEach(track => {
        track.stop();
        track.onended = null;
      });
    }
  };

  // Set up webcam stream
  const setupWebcamStream = useCallback(async () => {
    // Skip if we already have a stream
    if (webcamStreamRef.current) {
      console.log('Webcam stream already exists');
      return webcamStreamRef.current;
    }

    try {
      console.log('Requesting webcam access...');
      const preferredCameraId = localStorage.getItem('examlytic_preferred_camera_id');
      const videoConstraints = {
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 15, max: 24 },
        facingMode: 'user'
      };
      if (preferredCameraId) {
        videoConstraints.deviceId = { ideal: preferredCameraId };
      }

      beginNativePrompt();
      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: videoConstraints, 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      }).finally(endNativePrompt);
      
      // Store the stream reference
      webcamStreamRef.current = stream;
      setWebcamReady(true);
      
      // Setup video element
      if (videoRef.current) {
        console.log('Webcam access granted, setting up video element...');
        
        // Stop any existing tracks to prevent memory leaks
        if (videoRef.current.srcObject && videoRef.current.srcObject !== stream) {
          videoRef.current.srcObject.getTracks().forEach(track => track.stop());
        }
        
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
        videoRef.current.playsInline = true;
        videoRef.current.setAttribute('playsinline', '');
        videoRef.current.style.transform = 'scaleX(-1)'; // Mirror the video
        videoRef.current.play().catch(err => console.warn('[Webcam] Play notice:', err));
        
        // The webcam checks (useWebcamProctoring) pick the video up by
        // themselves once it is playing.
      }
      return stream;
    } catch (err) {
      console.error("Webcam error:", err);
      setConnectionStatus('Webcam access denied. Some features may not work.');
      await saveFlag('WEBCAM_ACCESS_DENIED');
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // On mount: notification permission + webcam stream
  useEffect(() => {
    const init = async () => {
      try {
        // Request notification permission
        if (Notification.permission !== 'granted' && Notification.permission !== 'denied') {
          console.log('Requesting notification permission...');
          await Notification.requestPermission().then(permission => {
            console.log('Notification permission:', permission);
          });
        }
        
        // Start webcam stream
        console.log('Setting up webcam stream...');
        await setupWebcamStream();
      } catch (error) {
        console.error('❌ Error during initialization:', {
          message: error.message,
          stack: error.stack,
          timestamp: new Date().toISOString()
        });
      }
    };
    
    init();
    
    // Cleanup function
    return () => {
      console.log('Cleaning up...');
      // Stop all tracks in the stream
      if (webcamStreamRef.current) {
        webcamStreamRef.current.getTracks().forEach(track => {
          track.stop();
        });
        webcamStreamRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Removed dependencies to prevent re-runs


  useEffect(() => {
    const loadExam = async () => {
      setIsLoading(true);
      setError(null);
      try {
        if (isInitializingAttempt.current) {
          console.log('Already initializing exam attempt, skipping concurrent loadExam call.');
          return false;
        }
        isInitializingAttempt.current = true;

        // 1. Authenticate student
        const { data: { user }, error: userError } = await supabase.auth.getUser();
        if (userError || !user) {
          isInitializingAttempt.current = false;
          throw new Error('User not authenticated. Please login again.');
        }
        setStudentId(user.id);

        // 2. Fetch basic exam metadata (title, duration_minutes, is_active)
        const { data: examMeta, error: metaError } = await supabase
          .from('exams')
          .select('id, title, duration_minutes, is_active')
          .eq('id', examId)
          .maybeSingle();

        if (metaError || !examMeta) {
          isInitializingAttempt.current = false;
          setError('Exam not found or unavailable.');
          return false;
        }

        // Admins and tester accounts (users.is_tester, migration
        // 20261205000100) may open locked exams and retake submitted ones.
        const { data: userProfile } = await supabase
          .from('users')
          .select('role, is_tester, user_name, email, roll_no')
          .eq('id', user.id)
          .maybeSingle();
        // Watermark over the questions: who is looking at them (a photo or a
        // screenshot of the questions shows the student and the attempt).
        setWatermarkWho(
          [userProfile?.user_name || user.user_metadata?.full_name || userProfile?.email || user.email, userProfile?.roll_no]
            .filter(Boolean)
            .join(' · ')
        );
        const isUserAdmin = userProfile?.role === 'admin';
        const canRetake = isUserAdmin || userProfile?.is_tester === true;

        // Check if instructor has locked the exam from dashboard
        if (examMeta.is_active === false && !canRetake) {
          console.warn('[Exam Lifecycle] Exam is locked by instructor.');
          isInitializingAttempt.current = false;
          navigate(`/exam/${examId}/blocked`, { replace: true });
          return false;
        }

        const durationMinutes = Number(examMeta.duration_minutes) || 90;
        const durationSeconds = durationMinutes * 60;

        // 3. Check if student already submitted or completed this exam
        // NOTE: this one-attempt rule is only enforced here in the browser;
        // the server still allows a new attempt (docs/ISSUES.md M0).
        const { data: completedAttempt } = await supabase
          .from('exam_attempts')
          .select('id, submitted_at, completed_at, status')
          .eq('exam_id', examId)
          .eq('student_id', user.id)
          .or('submitted_at.not.is.null,completed_at.not.is.null,status.eq.completed')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        // Students who already submitted cannot retake (admins and testers can)
        if (completedAttempt && !canRetake) {
          console.log('Student has already submitted this exam, redirecting to completion page...');
          isInitializingAttempt.current = false;
          navigate(`/exam/${examId}/done`, {
            replace: true,
            state: { examId, attemptId: completedAttempt.id, alreadySubmitted: true },
          });
          return false;
        }

        // 4. Check for an active (unsubmitted) attempt for this student and exam
        const { data: existingAttempt } = await supabase
          .from('exam_attempts')
          .select('id, answers, created_at, started_at, status')
          .eq('exam_id', examId)
          .eq('student_id', user.id)
          .is('submitted_at', null)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        let _activeAttemptId = null;
        let loadedAnswers = {};
        let attemptStartTime = Date.now();

        if (existingAttempt) {
          const startTime = new Date(existingAttempt.started_at || existingAttempt.created_at).getTime();
          const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
          const remainingSeconds = durationSeconds - elapsedSeconds;

          // If attempt is actively in progress within its duration, resume it!
          if (remainingSeconds > 0 && existingAttempt.status === 'in_progress') {
            console.log('Resuming active in-flight attempt:', existingAttempt.id);
            _activeAttemptId = existingAttempt.id;
            currentAttemptIdRef.current = existingAttempt.id;
            setExamAttemptId(existingAttempt.id);
            attemptStartTime = startTime;
            expiresAtRef.current = startTime + (durationSeconds * 1000);
            setTimeLeft(remainingSeconds);

            if (existingAttempt.answers) {
              loadedAnswers = existingAttempt.answers;
              setAnswers(existingAttempt.answers);
            }
          } else {
            // Attempt is stale/expired from hours or days ago. Close it and start fresh!
            console.log('[Exam Lifecycle] Closing stale attempt and provisioning fresh attempt:', existingAttempt.id);
            await supabase
              .from('exam_attempts')
              .update({ status: 'expired' })
              .eq('id', existingAttempt.id);

            const nowIso = new Date().toISOString();
            const { data: freshAttempt, error: freshErr } = await supabase
              .from('exam_attempts')
              .insert({
                exam_id: examId,
                student_id: user.id,
                started_at: nowIso,
                last_heartbeat_at: nowIso,
                status: 'in_progress',
                stream_status: 'STREAM_NOT_STARTED',
                answers: {},
                score: 0,
                submitted_at: null,
                completed_at: null
              })
              .select()
              .single();

            if (freshErr) throw freshErr;

            _activeAttemptId = freshAttempt.id;
            currentAttemptIdRef.current = freshAttempt.id;
            setExamAttemptId(freshAttempt.id);
            attemptStartTime = Date.now();
            expiresAtRef.current = attemptStartTime + (durationSeconds * 1000);
            setTimeLeft(durationSeconds);
            setAnswers({});
          }
          isInitializingAttempt.current = false;
        } else {
          // Double-check to prevent concurrent insertion race in Strict Mode
          const { data: doubleCheckAttempt } = await supabase
            .from('exam_attempts')
            .select('id, answers, created_at, started_at, status')
            .eq('exam_id', examId)
            .eq('student_id', user.id)
            .is('submitted_at', null)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

          if (doubleCheckAttempt) {
            const startTime = new Date(doubleCheckAttempt.started_at || doubleCheckAttempt.created_at).getTime();
            const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
            const remainingSeconds = durationSeconds - elapsedSeconds;

            if (remainingSeconds > 0 && doubleCheckAttempt.status === 'in_progress') {
              console.log('Race condition prevented, resuming verified attempt:', doubleCheckAttempt.id);
              _activeAttemptId = doubleCheckAttempt.id;
              currentAttemptIdRef.current = doubleCheckAttempt.id;
              setExamAttemptId(doubleCheckAttempt.id);
              attemptStartTime = startTime;
              expiresAtRef.current = startTime + (durationSeconds * 1000);
              setTimeLeft(remainingSeconds);

              if (doubleCheckAttempt.answers) {
                loadedAnswers = doubleCheckAttempt.answers;
                setAnswers(doubleCheckAttempt.answers);
              }
            } else {
              await supabase
                .from('exam_attempts')
                .update({ status: 'expired' })
                .eq('id', doubleCheckAttempt.id);

              const nowIso = new Date().toISOString();
              const { data: freshAttempt, error: freshErr } = await supabase
                .from('exam_attempts')
                .insert({
                  exam_id: examId,
                  student_id: user.id,
                  started_at: nowIso,
                  last_heartbeat_at: nowIso,
                  status: 'in_progress',
                  stream_status: 'STREAM_NOT_STARTED',
                  answers: {},
                  score: 0,
                  submitted_at: null,
                  completed_at: null
                })
                .select()
                .single();

              if (freshErr) throw freshErr;

              _activeAttemptId = freshAttempt.id;
              currentAttemptIdRef.current = freshAttempt.id;
              setExamAttemptId(freshAttempt.id);
              attemptStartTime = Date.now();
              expiresAtRef.current = attemptStartTime + (durationSeconds * 1000);
              setTimeLeft(durationSeconds);
              setAnswers({});
            }
          } else {
            // Insert a new attempt record with submitted_at = null
            const nowIso = new Date().toISOString();
            const { data: newAttempt, error: insertError } = await supabase
              .from('exam_attempts')
              .insert({
                exam_id: examId,
                student_id: user.id,
                started_at: nowIso,
                last_heartbeat_at: nowIso,
                status: 'in_progress',
                stream_status: 'STREAM_NOT_STARTED',
                answers: {},
                score: 0,
                submitted_at: null,
                completed_at: null
              })
              .select()
              .single();

            if (insertError) {
              // The exam closed / isn't open (database rule): don't retry.
              if (String(insertError.message || '').includes('EXAM_NOT_AVAILABLE')) throw insertError;
              // Backward-compatibility fallback if started_at/status columns are not yet applied to DB
              console.warn('Initial insert with extended schema failed, retrying with core columns:', insertError.message);
              const { data: fallbackAttempt, error: fallbackError } = await supabase
                .from('exam_attempts')
                .insert({
                  exam_id: examId,
                  student_id: user.id,
                  answers: {},
                  score: 0,
                  submitted_at: null,
                  completed_at: null
                })
                .select()
                .single();

              if (fallbackError) {
                console.error('Error starting exam attempt in DB:', fallbackError);
                isInitializingAttempt.current = false;
                throw new Error('Could not initialize exam session on the server. Please try again.');
              }
              _activeAttemptId = fallbackAttempt.id;
              currentAttemptIdRef.current = fallbackAttempt.id;
              setExamAttemptId(fallbackAttempt.id);
              attemptStartTime = new Date(fallbackAttempt.created_at).getTime();
              expiresAtRef.current = attemptStartTime + (durationSeconds * 1000);
              setTimeLeft(durationSeconds);
            } else {
              console.log('Created new exam attempt in DB:', newAttempt.id);
              _activeAttemptId = newAttempt.id;
              currentAttemptIdRef.current = newAttempt.id;
              setExamAttemptId(newAttempt.id);
              attemptStartTime = new Date(newAttempt.started_at || newAttempt.created_at).getTime();
              expiresAtRef.current = attemptStartTime + (durationSeconds * 1000);
              setTimeLeft(durationSeconds);
            }
          }
          isInitializingAttempt.current = false;
        }

        // 5. Fetch sanitized exam configuration via secure RPC
        // (Active attempt is verified in DB, so get_student_exam_questions_v1 will return questions)
        const examData = await fetchExamDetails(examId);
        setExam(examData);
        rawQuestionsRef.current = Array.isArray(examData?.questions) ? examData.questions : [];

        if (!examData || !examData.questions || !Array.isArray(examData.questions) || examData.questions.length === 0) {
          isInitializingAttempt.current = false;
          setError('No questions found in this exam.');
          return false;
        }

        // Format and set questions
        // MCQ options are { key, text }: `key` is the letter saved as the
        // answer. With "Shuffle questions and options" the server sends the
        // questions in this attempt's order and an option_order per MCQ
        // (migration 20261207000100); the page shows the options in that
        // order with position labels A-D, but saves the ORIGINAL letter, so
        // grading is unchanged. Without it, letters follow the position (as before).
        const formattedQuestions = examData.questions.map((q, index) => {
          let options = q.options || [];
          if (q.type === 'mcq') {
            const order = Array.isArray(q.option_order) && q.option_order.length ? q.option_order : null;
            options = order
              ? order.filter((k) => q[`option${k}`]).map((k) => ({ key: k, text: q[`option${k}`] }))
              : [q.optionA, q.optionB, q.optionC, q.optionD].filter(Boolean)
                  .map((text, i) => ({ key: String.fromCharCode(65 + i), text }));
          }
          return {
            id: q.id || `q-${index}`,
            question_text: q.question || q.question_text || '',
            options,
            marks: q.marks || 1,
            type: q.type || 'mcq',
          };
        });
        setQuestions(formattedQuestions);
        
        // Re-initialize answers if not loaded from active attempt
        const initialAnswers = {};
        formattedQuestions.forEach(q => {
          initialAnswers[q.id] = loadedAnswers[q.id] !== undefined ? loadedAnswers[q.id] : '';
        });
        setAnswers(initialAnswers);

        setIsExamLoaded(true);
        isInitializingAttempt.current = false;
        return true;
      } catch (err) {
        console.error(err);
        isInitializingAttempt.current = false;
        const notAvailable = String(err?.message || '').match(/EXAM_NOT_AVAILABLE:(\w+)/);
        if (notAvailable) {
          navigate(`/exam/${examId}/blocked`, { replace: true, state: { reason: notAvailable[1] } });
          return false;
        }
        setError(err.message || 'Failed to load exam.');
        return false;
      } finally {
        setIsLoading(false);
      }
    };

    // Sequential startup: setup webcam -> load exam & attempt -> connect LiveKit & recorder
    const startAssessment = async () => {
      try {
        isDisposedRef.current = false;
        await setupWebcamStream();
        const attemptReady = await loadExam();
        if (attemptReady) {
          await setupPeerConnection();
          console.log('Starting screen recording via react-media-recorder...');
          // The recorder opens its own screen picker; not a tab switch.
          if (!recorderPromptRef.current) {
            recorderPromptRef.current = true;
            beginNativePrompt();
            setTimeout(endRecorderPrompt, 120000); // never leave blurs ignored for good
          }
          startRecording();
        }
      } catch (err) {
        console.error('Assessment startup error:', err);
      }
    };

    startAssessment();
    
    // Set up periodic status updates
    const statusInterval = setInterval(() => {
      if (roomRef.current && roomRef.current.state === 'connected') {
        setConnectionStatus(prev => {
          if (!prev.includes('Connected')) {
            return 'Connected to admin';
          }
          return prev;
        });
      }
    }, 10000);

    return () => {
      // Clean up resources
      cleanupResources();
      clearInterval(statusInterval);
      
      // Stop screen recording if active
      if (status === 'recording') {
        stopRecording();
      }
      // Clean up peer connection
      if (roomRef.current) {
        roomRef.current.disconnect();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  // Authoritative Exam Countdown Timer
  useEffect(() => {
    if (!isExamLoaded || !examAttemptId) return;

    if (timeLeft <= 0) {
      toast.info("Exam time has expired. Submitting your assessment...");
      handleSubmit(null, { isAutoSubmit: true, reason: 'time_expired' });
      return;
    }
    const timer = setInterval(() => {
      if (expiresAtRef.current) {
        const remaining = Math.max(0, Math.floor((expiresAtRef.current - Date.now()) / 1000));
        setTimeLeft(remaining);
      } else {
        setTimeLeft(prev => Math.max(0, prev - 1));
      }
    }, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft, examAttemptId, isExamLoaded]);

  // 15-second heartbeat ping for session vitality
  useEffect(() => {
    if (!examAttemptId) return;

    const pingHeartbeat = async () => {
      try {
        const streamState = (roomRef.current && roomRef.current.state === 'connected')
          ? 'STREAM_CONNECTED'
          : (roomRef.current && roomRef.current.state === 'reconnecting')
            ? 'STREAM_RECONNECTING'
            : 'STREAM_DISCONNECTED';

        const beat = await sendStudentHeartbeat(examAttemptId, streamState);
        // Backup for the realtime message: the proctor ended this exam.
        if (beat?.status === 'terminated') endedByProctorRef.current?.('Your exam was ended by the proctor.');
      } catch (err) {
        console.warn('[Heartbeat] Ping notice (non-fatal):', err);
      }
    };

    pingHeartbeat();
    const interval = setInterval(pingHeartbeat, 15000);
    return () => clearInterval(interval);
  }, [examAttemptId]);

  // Telemetry (Phase 6, migration 20261208000100): one device snapshot per
  // page load, then a numbered tick every 15 s with tamper signals and the
  // typing statistics. If ticks stop while other events still arrive, the
  // admin summary shows "checks blocked". Never blocks or breaks the exam.
  useEffect(() => {
    if (!examAttemptId) return undefined;
    const session =
      typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `s-${Date.now().toString(36)}`;
    let seq = 0;
    let stopped = false;
    const send = async (kind, n, payload) => {
      if (stopped) return;
      const { error } = await supabase.rpc('record_attempt_telemetry_v1', {
        p_attempt_id: examAttemptId,
        p_session: session,
        p_kind: kind,
        p_seq: n,
        p_payload: payload,
        p_client_at: new Date().toISOString(),
      });
      // Older database without the function: stop trying.
      if (error && (error.code === 'PGRST202' || error.code === '42883')) stopped = true;
    };
    const tick = () => {
      try {
        seq += 1;
        const blockers = lockdownBlockersRef.current || [];
        send('tick', seq, {
          tamper: tamperSignals(window),
          typing: typingRef.current.summary(Date.now()),
          hidden: document.hidden,
          focused: document.hasFocus(),
          fullscreen: Boolean(document.fullscreenElement),
          blockers: blockers.map((b) => b.key),
        }).catch(() => {});
      } catch (err) {
        console.warn('[Telemetry] tick skipped:', err);
      }
    };
    deviceSnapshot({ webglRenderer })
      .then((snap) => send('snapshot', 0, snap))
      .catch(() => {});
    const interval = setInterval(tick, 15000);
    return () => {
      clearInterval(interval);
      tick(); // the last numbers before leaving / submitting
      stopped = true;
    };
  }, [examAttemptId]);

  // Messages from the proctor (Live Monitor): warnings, notes, or "exam ended".
  // Delivered by Supabase Realtime on public.proctor_messages (RLS: own rows only).
  useEffect(() => {
    if (!examAttemptId) return undefined;
    const channel = supabase
      .channel(`proctor-messages-${examAttemptId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'proctor_messages', filter: `attempt_id=eq.${examAttemptId}` },
        (payload) => {
          const msg = payload?.new;
          if (!msg) return;
          if (msg.kind === 'terminated') {
            endedByProctorRef.current?.(msg.body);
            return;
          }
          setProctorNotice({ kind: msg.kind, body: msg.body, at: msg.created_at || new Date().toISOString() });
          if (msg.kind === 'warning') toast.warning(msg.body, { autoClose: 8000 });
          else toast.info(msg.body, { autoClose: 8000 });
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [examAttemptId]);

  const handleOptionChange = async (questionId, selectedOption) => {
    setAnswers(prev => {
      const updated = { ...prev, [questionId]: selectedOption };
      
      // Auto-save via examService (RPC or validated answers update)
      if (examAttemptId) {
        autoSaveAnswers(examAttemptId, updated);
      }
      return updated;
    });
  }

  const handleNextQuestion = () => {
    if (!questions || questions.length === 0) return;
    if (currentQuestionIndex < questions.length - 1) {
      setCurrentQuestionIndex(prev => prev + 1);
    } else {
      handleSubmit(null, { reason: 'last_question_button' });
    }
  }

  const handlePreviousQuestion = () => {
    if (currentQuestionIndex > 0) setCurrentQuestionIndex(prev => prev - 1)
  }

  // Issue #4 — ONE consolidated activity listener system + Browser Lock enforcement.
  useEffect(() => {
    // Canonical emitter: resolves the *current* ids from refs (no stale closure)
    // and debounces per event type so one physical action -> one row.
    const emit = (eventType, details = {}, debounceMs = 1200) => {
      const now = Date.now();
      const last = lastEventTimes.current[eventType] || 0;
      if (now - last < debounceMs) return;
      lastEventTimes.current[eventType] = now;
      void logExamEvent(eventType, details, {
        attemptId: examAttemptIdRef.current,
        studentId: studentIdRef.current,
        examId: examIdRef.current,
      });
    };
    // Every way of leaving the exam is ONE kind of event, TAB_SWITCH
    // (strict_tabs only marks whether the exam enforces it):
    //   kind 'tab'    - the page went hidden (other tab, minimised, other app full screen)
    //   kind 'window' - the page stayed visible but lost focus (Cmd/Alt+Tab to
    //                   another app next to the browser, clicking outside it)
    // The return logs WINDOW_FOCUS with how long the student was away.
    const leave = (kind, at) => {
      awaySinceRef.current = { at, type: 'TAB_SWITCH', kind };
      emit('TAB_SWITCH', {
        message: kind === 'tab'
          ? 'User switched tabs or minimized the browser'
          : 'User left the exam window (another app or outside the browser)',
        kind,
        url: window.location.href,
        enforced: strictTabsRef.current,
        left_at: new Date(at).toISOString(),
      }, 300);
    };

    const handleVisibilityChange = () => {
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
      if (document.hidden) {
        // Already away through the window (e.g. Cmd+Tab, then minimised): same trip.
        if (!awaySinceRef.current) leave('tab', Date.now());
      } else {
        emitReturn();
        void flushQueuedExamEvents();
      }
    };

    const emitReturn = () => {
      const away = awaySinceRef.current;
      awaySinceRef.current = null;
      const now = Date.now();
      emit('WINDOW_FOCUS', {
        message: 'Window/tab regained focus',
        url: window.location.href,
        returned_from: away?.type || null,
        kind: away?.kind || null,
        left_at: away ? new Date(away.at).toISOString() : null,
        away_ms: away ? now - away.at : null,
      }, 300);
    };

    const promptOpen = () => nativePromptsOpenRef.current > 0 || Date.now() < blurQuietUntilRef.current;

    const handleWindowBlur = () => {
      if (document.hidden || awaySinceRef.current || promptOpen()) return;
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
      const at = Date.now();
      blurTimerRef.current = setTimeout(() => {
        blurTimerRef.current = null;
        if (document.hidden) return; // it was a tab switch, logged as kind 'tab'
        if (document.hasFocus() || promptOpen()) return;
        leave('window', at);
      }, 700);
    };

    const handleWindowFocus = () => {
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
        return; // focus came back before the blur counted
      }
      if (awaySinceRef.current?.kind === 'window') emitReturn();
    };

    const handleFullscreenChange = () => {
      const inFullscreen = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      setIsFullscreenLocked(inFullscreen);
      // Leaving fullscreen because the submit dialog opened (or the exam is
      // finishing) is not suspicious; don't flag it.
      if (!inFullscreen && !isFinishingRef.current) {
        emit('FULLSCREEN_EXIT', {
          message: 'Fullscreen mode exited',
          url: window.location.href,
        }, 1500);
      }
    };

    const handleContextMenu = (e) => {
      e.preventDefault();
      emit('RIGHT_CLICK', {
        message: 'Right-click detected',
        target_element: e.target?.tagName,
        page_x: e.pageX,
        page_y: e.pageY,
      }, 1000);
    };

    const handleCopyCutPaste = (e) => {
      e.preventDefault();
      // For a paste, keep what they tried to paste (for the reviewer).
      let pasted = null;
      if (e.type === 'paste') {
        try {
          const text = e.clipboardData?.getData('text') || '';
          pasted = { pasted_length: text.length, pasted_text: text.slice(0, 2000) };
        } catch {
          pasted = null;
        }
        typingRef.current.input({ questionId: currentQuestionIdRef.current, inputType: 'insertFromPaste', length: pasted?.pasted_length || 0, at: Date.now() });
      }
      emit('COPY_CUT_PASTE', { type: e.type, message: `Clipboard action: ${e.type}`, ...(pasted || {}) }, 1000);
    };

    const handleKeyDown = (e) => {
      const keyLower = (e.key || '').toLowerCase();
      // Option/Cmd + ArrowLeft are normal caret keys on macOS while typing
      // (move by word / to line start). Never treat them as "Back" inside a
      // text field, or editing a written answer would submit the exam.
      const target = e.target;
      const isTyping = Boolean(
        target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      );
      const isBackNavShortcut =
        (!isTyping && (e.altKey || e.metaKey) && e.key === 'ArrowLeft') ||
        e.key === 'BrowserBack';

      if (isBackNavShortcut) {
        // Block the navigation itself; the exam is NOT submitted for a key press.
        // A real Back navigation still goes through the popstate guard below.
        e.preventDefault();
        emit('BACK_NAVIGATION_BLOCKED', { key: e.key, message: 'Back shortcut blocked' }, 3000);
        toast.warning('Going back is disabled during the exam.');
        return;
      }

      const isDevToolsShortcut =
        e.key === 'F12' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c'].includes(keyLower)) ||
        ((e.ctrlKey || e.metaKey) && ['u', 'c', 'v', 'x', 'p', 's'].includes(keyLower));

      if (isDevToolsShortcut) {
        e.preventDefault();
      }

      if (!(e.ctrlKey || e.metaKey || e.key === 'F12')) return;
      const now = Date.now();
      if (now - lastLogTime.current <= logCooldown) return;
      lastLogTime.current = now;
      emit('KEYBOARD_SHORTCUT', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        message: 'Keyboard shortcut detected',
      }, 0);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('copy', handleCopyCutPaste);
    document.addEventListener('cut', handleCopyCutPaste);
    document.addEventListener('paste', handleCopyCutPaste);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('copy', handleCopyCutPaste);
      document.removeEventListener('cut', handleCopyCutPaste);
      document.removeEventListener('paste', handleCopyCutPaste);
      document.removeEventListener('keydown', handleKeyDown);
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
    };
  }, []);

  // Request fullscreen lock when exam finishes loading
  useEffect(() => {
    if (isExamLoaded) {
      requestFullscreenLock();
    }
  }, [isExamLoaded, requestFullscreenLock]);

  // EXAM_STARTED — exactly once per attempt, as soon as the attempt id exists.
  useEffect(() => {
    if (!examAttemptId || !studentId) return;
    if (examStartedLoggedRef.current) return;
    examStartedLoggedRef.current = true;
    void logExamEvent('EXAM_STARTED', {
      message: 'Exam session started',
      user_agent: navigator.userAgent,
      screen_resolution: `${window.screen.width}x${window.screen.height}`,
      window_size: `${window.innerWidth}x${window.innerHeight}`,
    }, { attemptId: examAttemptId, studentId, examId });
  }, [examAttemptId, studentId, examId]);

  // EXAM_ENDED — idempotent, fired on submit / pagehide / real unmount.
  const logExamEnded = useCallback((reason = 'unmount') => {
    if (!examStartedLoggedRef.current) return;
    if (examEndedLoggedRef.current) return;
    examEndedLoggedRef.current = true;
    void logExamEvent('EXAM_ENDED', {
      message: 'Exam session ended',
      reason,
    }, {
      attemptId: examAttemptIdRef.current,
      studentId: studentIdRef.current,
      examId: examIdRef.current,
    });
  }, []);

  useEffect(() => {
    const handlePageHide = () => logExamEnded('pagehide');
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [logExamEnded]);

  // Function to upload blob to Cloudinary
  const uploadBlob = async (blob, userId, onProgress) => {
    if (!blob) {
      console.warn('No recording blob available');
      return null;
    }

    const sizeInMB = (blob.size / (1024 * 1024)).toFixed(2);
    console.log('Starting upload of', sizeInMB, 'MB recording to Cloudinary...');
    
    try {
      // Convert blob to file with a meaningful name
      const fileName = `exam_${examId}_${userId}_${Date.now()}.webm`;
      const file = new File([blob], fileName, { type: 'video/webm' });
      
      // Upload to Cloudinary
      const uploadResult = await uploadToCloudinary(file, userId, `examlytic/recordings/${examId}/${userId}`, onProgress);
      
      console.log('Upload to Cloudinary successful:', uploadResult.url);
      return {
        url: uploadResult.url,
        public_id: uploadResult.public_id,
        duration: uploadResult.duration
      };
    } catch (error) {
      console.error('Error uploading to Cloudinary:', error);
      throw new Error('Failed to upload recording to Cloudinary');
    }
  };

  // Helper function to update the latest exam attempt with recording info
  const updateLatestAttemptWithRecording = async (userId, examId, recordingData) => {
    try {
      console.log('Looking for latest exam attempt for user:', userId, 'exam:', examId);
      
      // Find the most recent exam attempt for this user and exam
      const { data: latestAttempt, error } = await supabase
        .from('exam_attempts')
        .select('id, submitted_at')
        .eq('student_id', userId)
        .eq('exam_id', examId)
        .order('submitted_at', { ascending: false })
        .limit(1)
        .single();

      if (error || !latestAttempt) {
        console.error('Error finding latest attempt:', error || 'No attempts found');
        return null;
      }

      console.log('Found latest attempt:', latestAttempt.id);
      
      // Update the attempt with recording info
      const { error: updateError } = await supabase
        .from('exam_attempts')
        .update(recordingData)
        .eq('id', latestAttempt.id);

      if (updateError) {
        console.error('Error updating latest attempt:', updateError);
        return null;
      }

      console.log('Successfully updated latest attempt with recording info');
      return latestAttempt.id;
    } catch (error) {
      console.error('Error in updateLatestAttemptWithRecording:', error);
      return null;
    }
  };

  // Process recording asynchronously
  const processRecording = async (blob, userId, onComplete) => {
    if (!blob || blob.size === 0) {
      console.log('No valid recording blob to process');
      onComplete?.();
      return;
    }

    console.log('Starting async recording processing...');
    
    try {
      console.log('Processing recording, size:', (blob.size / (1024 * 1024)).toFixed(2), 'MB');
      
      // Upload to Cloudinary
      const uploadResult = await uploadBlob(blob, userId);
      
      if (uploadResult?.url) {
        console.log('Recording uploaded successfully:', uploadResult.url);
        
        // If we have a valid attempt reference, update the record
        const targetAttemptId = currentAttemptIdRef.current || examAttemptIdRef.current || examAttemptId;
        if (targetAttemptId) {
          console.log('Updating exam attempt with recording URL, attempt ID:', targetAttemptId);
          const { error: updateError } = await supabase
            .from('exam_attempts')
            .update({ 
              recording_url: uploadResult.url,
              cloudinary_public_id: uploadResult.public_id,
              recording_duration: uploadResult.duration
            })
            .eq('id', targetAttemptId);
            
          if (updateError) {
            console.error('Error updating attempt with recording URL:', updateError);
            // If update fails, try to find the latest attempt for this user and exam
            await updateLatestAttemptWithRecording(userId, examId, {
              recording_url: uploadResult.url,
              cloudinary_public_id: uploadResult.public_id,
              recording_duration: uploadResult.duration
            });
          }
        } else {
          console.log('No examAttemptId available, trying to find latest attempt...');
          // If we don't have an examAttemptId, try to find the latest attempt for this user and exam
          await updateLatestAttemptWithRecording(userId, examId, {
            recording_url: uploadResult.url,
            cloudinary_public_id: uploadResult.public_id,
            recording_duration: uploadResult.duration
          });
        }
      }
    } catch (error) {
      console.error('Error processing recording:', error);
      // Don't throw, just log the error
    } finally {
      console.log('Recording processing completed');
      onComplete?.();
    }
  };

  // ---------------------------------------------------------------------------
  // Issue #4 — keep refs mirrored on the latest render values so the delayed
  // unmount finalizer never reads a stale closure.
  // ---------------------------------------------------------------------------
  useEffect(() => { userIdRef.current = studentId }, [studentId])
  useEffect(() => { statusRef.current = status }, [status])
  useEffect(() => { recordingBlobRef.current = recordingBlob }, [recordingBlob])
  useEffect(() => { processRecordingRef.current = processRecording })

  useEffect(() => { stopRecordingRef.current = stopRecording })

  // ---------------------------------------------------------------------------
  // Issue #4 — single StrictMode-safe unmount finalizer.
  //
  // Logs EXAM_ENDED once AND finalizes the recording (processRecording ->
  // Cloudinary), which previously lived inside the listener-cleanup effect that
  // was removed during the listener consolidation. A delayed timer is used so
  // React StrictMode's throwaway mount/unmount does not end the session or stop
  // the recording: the re-mount body cancels the pending timer. The database is
  // untouched — this only preserves the existing recording flow.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (unmountTimerRef.current) {
      clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }

    return () => {
      unmountTimerRef.current = setTimeout(async () => {
        unmountTimerRef.current = null;

        logExamEnded('component_unmount');

        // Finalize the recording at most once for this attempt.
        if (recordingFinalizedRef.current) return;
        recordingFinalizedRef.current = true;

        try {
          let blob = recordingBlobRef.current;

          if (statusRef.current === 'recording') {
            setRecordingReady(false);
            const stopPromise = new Promise((resolve) => {
              onStopResolver.current = resolve;
            });
            stopRecordingRef.current?.();
            blob = await stopPromise;
          }

          if (blob) {
            console.log('Starting background recording processing...');
            processRecordingRef.current?.(blob, userIdRef.current, () => {
              console.log('Background recording processing completed');
            });
          }
        } catch (finalizeError) {
          console.error('Error finalizing recording on unmount:', finalizeError);
        }
      }, 1200);
    };
  }, [logExamEnded]);

  // On submit, save answers and all logs
  const handleSubmit = async (e, options = {}) => {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    const isAutoSubmit = options?.isAutoSubmit || false;
    const submitReason = options?.reason || (isAutoSubmit ? 'auto' : 'manual');
    if (isFinishingRef.current) return; // a submit is already running
    isFinishingRef.current = true;
    if (!isAutoSubmit) {
      const answeredCount = questions.filter((q) => answers[q.id]).length;
      beginNativePrompt();
      const ok = window.confirm(
        `Submit the exam now? You answered ${answeredCount} of ${questions.length} questions. You cannot change your answers after submission.`
      );
      endNativePrompt();
      if (!ok) {
        isFinishingRef.current = false;
        // The native dialog exits fullscreen in Chrome; put the lock back.
        requestFullscreenLock();
        return;
      }
    }

    setIsSubmitting(true);
    setError(null);

    let user = null;
    let currentAttemptId = examAttemptId; // Store the current attempt ID

    try {
      // Get the current authenticated user
      const userResult = await supabase.auth.getUser();
      user = userResult?.data?.user;
      if (!user || userResult.error) {
        throw new Error('User not authenticated');
      }

      // Stop recording if it's active and wait for the blob
      let blobToUpload = recordingBlob;
      
      if (status === 'recording') {
        console.log('Stopping recording before submission...');
        
        const stopPromise = new Promise((resolve) => {
          onStopResolver.current = resolve;
          // Safety timeout in case onStop event is delayed
          setTimeout(() => {
            if (onStopResolver.current) {
              console.warn('stopRecording timeout elapsed (5s), proceeding with existing recordingBlob');
              resolve(recordingBlob);
              onStopResolver.current = null;
            }
          }, 5000);
        });
        
        stopRecording();
        
        // Wait for the onStop callback of useReactMediaRecorder to fire and resolve
        blobToUpload = await stopPromise;
        console.log('Received recording blob from stopped recorder:', blobToUpload);
      }

      // 0. Rare case: no attempt row yet (creation failed earlier). Create an
      //    in-progress attempt, then submit it through the same server path so
      //    the score is always computed by the server.
      if (!currentAttemptId) {
        const { data: inserted, error: insertError } = await supabase
          .from('exam_attempts')
          .insert([{ exam_id: examId, student_id: user.id, answers, status: 'in_progress' }])
          .select('id')
          .single();

        if (insertError || !inserted) {
          console.error('Error inserting attempt:', insertError);
          throw new Error('Could not save your answers to the server. Please try again or inform your instructor.');
        }

        currentAttemptId = inserted.id;
        currentAttemptIdRef.current = inserted.id;
        setExamAttemptId(inserted.id);
      }

      // 1. Submit to the server for authoritative scoring & completion.
      //    Retry a few times; if it still fails, keep the student on this page
      //    (answers are autosaved) instead of pretending it was submitted.
      let submitResult = null;
      let lastSubmitError = null;
      for (let attempt = 0; attempt < 3 && !submitResult; attempt += 1) {
        try {
          submitResult = await submitExamAttempt(currentAttemptId, answers, rawQuestionsRef.current);
          console.log('Authoritative exam submission result:', submitResult);
        } catch (subErr) {
          lastSubmitError = subErr;
          console.warn(`Exam submission failed (try ${attempt + 1}/3):`, subErr);
          if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
      if (!submitResult) {
        console.error('Exam submission failed after retries:', lastSubmitError);
        throw new Error('We could not submit your exam. Your answers are saved — check your internet connection and press Submit again.');
      }

      // null = not graded yet (e.g. the server could not grade); never a fake 0
      const finalScore = submitResult.score ?? null;
      const isExpired = submitResult.status === 'expired' || submitResult.error === 'EXAM_EXPIRED' ||
        ((expiresAtRef.current && Date.now() > expiresAtRef.current) || timeLeft <= 0);

      // 2. Upload video recording to Cloudinary with real-time feedback
      let uploadWarningMsg = null;
      if (blobToUpload && currentAttemptId) {
        const savedAttemptId = currentAttemptId;
        const savedUserId = user.id;
        console.log('Uploading proctoring recording for attempt:', savedAttemptId);
        setIsUploading(true);
        setUploadProgress(0);

        try {
          const uploadPromise = uploadBlob(blobToUpload, savedUserId, (percent) => {
            setUploadProgress(percent);
          });

          // Timeout safety: 45 seconds max
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Recording upload timed out after 45 seconds')), 45000)
          );

          const uploadResult = await Promise.race([uploadPromise, timeoutPromise]);

          if (uploadResult?.url) {
            console.log('Recording uploaded successfully to Cloudinary:', uploadResult.url);
            setRecordingUrl(uploadResult.url);
            await supabase
              .from('exam_attempts')
              .update({
                recording_url: uploadResult.url,
                cloudinary_public_id: uploadResult.public_id,
                recording_duration: uploadResult.duration || 0
              })
              .eq('id', savedAttemptId);
            console.log('Exam attempt successfully updated with recording URL');
          }
        } catch (uploadErr) {
          console.warn('Recording upload notice (non-fatal):', uploadErr);
          uploadWarningMsg = 'Screen recording upload could not complete due to network limits, but your answers were submitted successfully.';
          setUploadWarning(uploadWarningMsg);
        } finally {
          setIsUploading(false);
        }
      }

      // 3. Log completion event
      void logExamEvent(isExpired ? 'EXAM_EXPIRED' : 'EXAM_SUBMITTED', {
        score: finalScore,
        totalQuestions: questions.length,
        reason: submitReason,
      }, {
        attemptId: currentAttemptId,
        studentId: user.id,
        examId
      });

      // 4. Mark older unsubmitted duplicate attempts as abandoned (never delete records)
      if (currentAttemptId) {
        supabase
          .from('exam_attempts')
          .update({ status: 'abandoned' })
          .eq('exam_id', examId)
          .eq('student_id', user.id)
          .is('submitted_at', null)
          .neq('id', currentAttemptId)
          .then(({ error }) => {
            if (error) console.warn('Mark older attempts notice:', error.message);
          });
      }

      // 5. Record intentional end & navigate to the done page with the current state
      logExamEnded('submitted');
      navigate(`/exam/${examId}/done`, {
        state: {
          examId,
          attemptId: currentAttemptId,
          answers,
          questions: questions, // Use the questions from state
          score: finalScore,
          totalQuestions: questions.length,
          warning: uploadWarningMsg || uploadWarning,
          endedByProctor: submitReason === 'ended_by_proctor' ? (options?.proctorMessage || 'Your exam was ended by the proctor.') : null,
        }
      });
      
    } catch (error) {
      console.error('Error during exam submission:', error);
      setError(error.message || 'Failed to submit exam. Please try again.');
      // Allow the student to press Submit again (back-nav guard re-arms too).
      isFinishingRef.current = false;
      hasTriggeredBackSubmitRef.current = false;
    } finally {
      setIsSubmitting(false);
    }
  };

  // The proctor ended this exam: stop, upload the recording, go to the done page.
  // The server already submitted and graded the saved answers.
  useEffect(() => {
    endedByProctorRef.current = (message) => {
      if (isFinishingRef.current) return;
      toast.error(message || 'Your exam was ended by the proctor.', { autoClose: 10000 });
      handleSubmitRef.current?.(null, { isAutoSubmit: true, reason: 'ended_by_proctor', proctorMessage: message });
    };
  });

  // Keep ref pointing to latest handleSubmit for popstate / back-navigation auto-submit
  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
  });

  // Attach webcam stream to <video> as soon as the exam UI mounts (fixes black/missing live feed)
  useEffect(() => {
    if (isLoading) return;
    const stream = webcamStreamRef.current;
    const videoEl = videoRef.current;
    if (stream && videoEl) {
      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.setAttribute('playsinline', '');
      videoEl.style.transform = 'scaleX(-1)';
      videoEl.play().catch(err => console.warn('[Webcam] Auto-play notice:', err));
    }
  }, [isLoading, isExamLoaded, webcamReady]);

  // Auto-submit on browser Back button / popstate navigation once exam has started
  useEffect(() => {
    if (!isExamLoaded || isSubmitting) return;

    // Push the guard entry only once per session (this effect re-runs when
    // ids/submitting change; re-pushing piled up history entries).
    if (!historyGuardPushedRef.current) {
      window.history.pushState({ examSessionLock: true }, '', window.location.href);
      historyGuardPushedRef.current = true;
    }

    const handlePopState = () => {
      if (!hasTriggeredBackSubmitRef.current) {
        hasTriggeredBackSubmitRef.current = true;
        toast.warning('Browser back navigation detected! Submitting your exam automatically.');
        if (studentId) {
          void logExamEvent('BACK_NAVIGATION_AUTO_SUBMIT', {
            timestamp: new Date().toISOString()
          }, {
            attemptId: examAttemptIdRef.current || examAttemptId,
            studentId,
            examId
          });
        }
        handleSubmitRef.current?.(null, { isAutoSubmit: true, reason: 'back_navigation' });
      }
    };

    const handleBeforeUnload = (e) => {
      if (!hasTriggeredBackSubmitRef.current) {
        e.preventDefault();
        e.returnValue = 'Leaving this page will end your exam session.';
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExamLoaded, isSubmitting, examAttemptId, examId, studentId]);

  // Interactive Diagram Sketchpad helpers
  const getCanvasCoordinates = (e, canvas) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  };

  const startDiagramDraw = (e) => {
    const canvas = diagramCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const { x, y } = getCanvasCoordinates(e, canvas);
    ctx.beginPath();
    ctx.moveTo(x, y);
    isDrawingRef.current = true;
  };

  const drawDiagramMove = (e) => {
    if (!isDrawingRef.current) return;
    const canvas = diagramCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const { x, y } = getCanvasCoordinates(e, canvas);
    ctx.lineWidth = isEraser ? 14 : 2.5;
    ctx.lineCap = 'round';
    ctx.strokeStyle = isEraser ? '#ffffff' : diagramColor;
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const stopDiagramDraw = () => {
    isDrawingRef.current = false;
  };

  const clearDiagramCanvas = () => {
    const canvas = diagramCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  
  const currentQuestion = questions[currentQuestionIndex] || {}
  currentQuestionIdRef.current = currentQuestion.id || null;

  if (isLoading) return <Loader fullPage message="Loading exam content..." />;
  if (isSubmitting) {
    return (
      <Loader 
        fullPage 
        message={isUploading 
          ? `Uploading your proctor recording... ${uploadProgress}%` 
          : "Submitting your exam responses securely..."
        } 
      />
    );
  }
  if (error) {
    return (
      <div className="login-page" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div className="login-card" style={{ maxWidth: '480px', textAlign: 'center', padding: '32px' }}>
          <div style={{ fontSize: '48px', marginBottom: '16px' }}>⚠️</div>
          <h2 style={{ fontSize: '1.4rem', fontWeight: 700, color: '#DC2626', marginBottom: '12px' }}>
            Unable to Load Exam
          </h2>
          <p style={{ color: '#4B5563', fontSize: '0.95rem', lineHeight: '1.5', marginBottom: '24px' }}>
            {error}
          </p>
          <button 
            className="next-question-btn"
            style={{ width: '100%', justifyContent: 'center' }}
            onClick={() => navigate('/examcode')}
          >
            Return to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // Status indicator component with improved styling and animations
  const StatusIndicator = () => {
    // Determine status color based on connection state
    const getStatusColor = () => {
      if (connectionStatus.includes('Connected') || isScreenSharing) return '#4CAF50';
      if (connectionStatus.includes('error') || connectionStatus.includes('Error')) return '#f44336';
      if (connectionStatus.includes('Connecting') || connectionStatus.includes('Reconnecting')) return '#FFC107';
      return '#9E9E9E';
    };

    // Get status text based on screen sharing state
    const getStatusText = () => {
      if (isScreenSharing) return 'Screen Sharing Active';
      if (connectionStatus.includes('Connected')) return 'Connected';
      if (connectionStatus.includes('Connecting')) return 'Connecting...';
      if (connectionStatus.includes('Reconnecting')) return 'Reconnecting...';
      return 'Disconnected';
    };

    // Get status description
    const getStatusDescription = () => {
      if (isScreenSharing) return 'Your screen is being shared with the proctor';
      if (connectionStatus.includes('Connected')) return 'Ready to share screen when requested';
      if (connectionStatus.includes('error') || connectionStatus.includes('Error')) {
        return connectionStatus;
      }
      return 'Waiting for connection...';
    };

    return (
      <div style={{
        position: 'fixed',
        bottom: '20px',
        right: '20px',
        background: 'rgba(0, 0, 0, 0.9)',
        color: 'white',
        padding: '12px 18px',
        borderRadius: '8px',
        fontSize: '14px',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
        borderLeft: `4px solid ${getStatusColor()}`,
        maxWidth: '320px',
        transition: 'all 0.3s ease',
        backdropFilter: 'blur(4px)'
      }}>
        <div style={{
          width: '12px',
          height: '12px',
          borderRadius: '50%',
          background: getStatusColor(),
          flexShrink: 0,
          position: 'relative',
          animation: connectionStatus.includes('Connecting') || connectionStatus.includes('Reconnecting') 
            ? 'pulse 2s infinite' : 'none'
        }}>
          {/* Pulsing animation for connecting state */}
          <style>{
            `@keyframes pulse {
              0% { transform: scale(1); opacity: 1; }
              50% { transform: scale(1.5); opacity: 0.7; }
              100% { transform: scale(1); opacity: 1; }
            }`
          }</style>
        </div>
        <div>
          <div style={{ 
            fontWeight: 600,
            marginBottom: '4px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            <span>Proctoring Status:</span>
            <span style={{ color: getStatusColor() }}>
              {getStatusText()}
            </span>
          </div>
          <div style={{ 
            fontSize: '12px', 
            opacity: 0.9,
            lineHeight: '1.4'
          }}>
            {getStatusDescription()}
          </div>
        </div>
      </div>
    );
  };

  const formatDateTime = (date) => {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    const hh = String(date.getHours()).padStart(2, '0');
    const min = String(date.getMinutes()).padStart(2, '0');
    const sec = String(date.getSeconds()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min}:${sec}`;
  };

  return (
    <div className="exam-workspace-new">
      {/* Dynamic styling injected inline */}
      <style>{`
        body {
          background: #f8fafc !important;
          margin: 0;
          padding: 0;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
          color: #0f172a;
        }
        .exam-workspace-new {
          min-height: 100vh;
          display: flex;
          flex-direction: column;
          background: #f8fafc;
        }
        .exam-header-new {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 14px 36px;
          background: rgba(255, 255, 255, 0.95);
          backdrop-filter: blur(16px);
          -webkit-backdrop-filter: blur(16px);
          border-bottom: 1px solid #e2e8f0;
          position: sticky;
          top: 0;
          z-index: 100;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
        }
        .header-brand {
          display: flex;
          align-items: center;
          gap: 14px;
        }
        .brand-logo-badge {
          width: 36px;
          height: 36px;
          border-radius: 10px;
          background: linear-gradient(135deg, #4f46e5 0%, #06b6d4 100%);
          display: flex;
          align-items: center;
          justify-content: center;
          color: #ffffff;
          box-shadow: 0 2px 6px rgba(79, 70, 229, 0.25);
        }
        .brand-info-stack {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .brand-name-row {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .brand-name {
          font-size: 19px;
          font-weight: 800;
          color: #0f172a;
          letter-spacing: -0.4px;
        }
        .proctor-live-tag {
          font-size: 10px;
          font-weight: 700;
          color: #059669;
          background: #ecfdf5;
          border: 1px solid #a7f3d0;
          padding: 2px 7px;
          border-radius: 100px;
          letter-spacing: 0.5px;
          text-transform: uppercase;
        }
        .brand-divider {
          width: 1px;
          height: 24px;
          background: #e2e8f0;
        }
        .exam-meta-wrap {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .exam-title-display {
          font-size: 14px;
          font-weight: 700;
          color: #334155;
          max-width: 380px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .exam-subject-badge {
          font-size: 11px;
          font-weight: 600;
          color: #4f46e5;
          background: #eef2ff;
          padding: 3px 8px;
          border-radius: 6px;
        }
        .header-controls {
          display: flex;
          align-items: center;
          gap: 16px;
        }
        .timer-pill {
          display: flex;
          align-items: center;
          gap: 8px;
          background: #ffffff;
          color: #1e293b;
          padding: 8px 18px;
          border-radius: 10px;
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 16px;
          font-weight: 700;
          border: 1.5px solid #e2e8f0;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
          transition: all 0.25s ease;
        }
        .timer-warning {
          background: #fffbeb;
          color: #b45309;
          border-color: #fde68a;
        }
        .timer-critical {
          background: #fef2f2;
          color: #dc2626;
          border-color: #fecaca;
          animation: timerPulse 1s infinite alternate;
        }
        @keyframes timerPulse {
          0% { transform: scale(1); box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.4); }
          100% { transform: scale(1.02); box-shadow: 0 0 0 6px rgba(220, 38, 38, 0); }
        }
        .finish-exam-btn {
          background: linear-gradient(135deg, #4f46e5 0%, #4338ca 100%);
          color: #ffffff;
          border: none;
          border-radius: 10px;
          padding: 10px 22px;
          font-weight: 600;
          font-size: 14px;
          cursor: pointer;
          transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
          box-shadow: 0 2px 6px rgba(79, 70, 229, 0.25);
        }
        .finish-exam-btn:hover {
          background: linear-gradient(135deg, #4338ca 0%, #3730a3 100%);
          box-shadow: 0 4px 12px rgba(79, 70, 229, 0.35);
          transform: translateY(-1px);
        }
        .finish-exam-btn:active {
          transform: translateY(0);
        }
        .finish-exam-btn:disabled {
          background: #94a3b8;
          cursor: not-allowed;
          box-shadow: none;
          transform: none;
        }
        .exam-grid-new {
          display: grid;
          grid-template-columns: 290px 1fr 290px;
          gap: 24px;
          padding: 24px 36px;
          max-width: 1520px;
          margin: 0 auto;
          width: 100%;
          box-sizing: border-box;
        }
        .sidebar-column {
          display: flex;
          flex-direction: column;
          gap: 20px;
        }
        .sidebar-card {
          background: #ffffff;
          border-radius: 14px;
          border: 1px solid #e2e8f0;
          padding: 20px;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.03);
        }
        .sidebar-card-title {
          font-size: 12px;
          font-weight: 700;
          color: #64748b;
          letter-spacing: 0.8px;
          text-transform: uppercase;
          margin-bottom: 16px;
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .palette-stats-badge {
          font-size: 11px;
          color: #4f46e5;
          background: #eef2ff;
          padding: 2px 8px;
          border-radius: 6px;
          font-weight: 700;
        }
        .webcam-card-new {
          position: relative;
          border-radius: 14px;
          overflow: hidden;
          background: #0f172a;
          aspect-ratio: 4/3;
          display: flex;
          align-items: center;
          justify-content: center;
          border: 1px solid #e2e8f0;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.06);
        }
        .webcam-video {
          width: 100%;
          height: 100%;
          object-fit: cover;
          transform: scaleX(-1);
        }
        .webcam-canvas {
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          pointer-events: none;
          z-index: 5;
          transform: scaleX(-1);
        }
        .webcam-live-badge {
          position: absolute;
          top: 10px;
          left: 10px;
          display: flex;
          align-items: center;
          gap: 6px;
          background: rgba(15, 23, 42, 0.75);
          color: #ffffff;
          font-size: 10px;
          font-weight: 700;
          padding: 4px 9px;
          border-radius: 100px;
          backdrop-filter: blur(6px);
          letter-spacing: 0.4px;
          z-index: 10;
        }
        .pulse-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #10b981;
          box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.35);
          animation: pulseGreen 1.6s infinite;
        }
        @keyframes pulseGreen {
          0% { transform: scale(1); opacity: 1; }
          50% { transform: scale(1.3); opacity: 0.7; }
          100% { transform: scale(1); opacity: 1; }
        }
        .webcam-timestamp {
          position: absolute;
          bottom: 10px;
          left: 10px;
          background: rgba(15, 23, 42, 0.75);
          color: #ffffff;
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 11px;
          padding: 3px 8px;
          border-radius: 6px;
          backdrop-filter: blur(6px);
          pointer-events: none;
          z-index: 10;
        }
        .question-grid-new {
          display: grid;
          grid-template-columns: repeat(5, 1fr);
          gap: 8px;
          margin-bottom: 20px;
        }
        .q-num-btn {
          width: 100%;
          aspect-ratio: 1;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #ffffff;
          border: 1.5px solid #e2e8f0;
          border-radius: 10px;
          font-size: 14px;
          font-weight: 600;
          color: #334155;
          cursor: pointer;
          transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .q-num-btn:hover {
          border-color: #cbd5e1;
          background: #f8fafc;
          transform: translateY(-1px);
        }
        .q-num-btn.active {
          border-color: #4f46e5;
          background: #eef2ff;
          color: #4f46e5;
          border-width: 2px;
          font-weight: 700;
          box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.12);
        }
        .q-num-btn.answered {
          background: #4f46e5;
          border-color: #4f46e5;
          color: #ffffff;
        }
        .q-num-btn.flagged {
          background: #fdf4ff;
          border-color: #d8b4fe;
          color: #9333ea;
        }
        .q-num-btn.answered.flagged {
          background: linear-gradient(135deg, #4f46e5 0%, #9333ea 100%);
          border-color: #9333ea;
          color: #ffffff;
        }
        .completion-container {
          border-top: 1px solid #f1f5f9;
          padding-top: 16px;
        }
        .completion-label-row {
          display: flex;
          justify-content: space-between;
          font-size: 12px;
          font-weight: 700;
          color: #475569;
          margin-bottom: 8px;
        }
        .completion-bar-bg {
          width: 100%;
          height: 7px;
          background: #f1f5f9;
          border-radius: 10px;
          overflow: hidden;
        }
        .completion-bar-fill {
          height: 100%;
          background: linear-gradient(90deg, #4f46e5 0%, #06b6d4 100%);
          border-radius: 10px;
          transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .integrity-card-new {
          background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%);
          border: 1px solid #bbf7d0;
          border-radius: 14px;
          padding: 16px;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .integrity-header {
          display: flex;
          align-items: center;
          gap: 8px;
          font-weight: 700;
          font-size: 13px;
          color: #166534;
        }
        .integrity-subtext {
          font-size: 11px;
          line-height: 1.45;
          color: #15803d;
        }
        .question-workspace-card {
          background: #ffffff;
          border-radius: 16px;
          border: 1px solid #e2e8f0;
          padding: 32px 36px;
          box-shadow: 0 2px 10px rgba(0, 0, 0, 0.03);
          display: flex;
          flex-direction: column;
          min-height: 520px;
        }
        .workspace-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 22px;
        }
        .question-index-pill {
          background: #eef2ff;
          color: #4338ca;
          font-size: 12px;
          font-weight: 700;
          padding: 6px 14px;
          border-radius: 100px;
          border: 1px solid #e0e7ff;
          letter-spacing: 0.3px;
        }
        .flag-review-toggle {
          display: flex;
          align-items: center;
          gap: 7px;
          font-size: 13px;
          font-weight: 600;
          color: #64748b;
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 6px 12px;
          cursor: pointer;
          transition: all 0.2s ease;
        }
        .flag-review-toggle:hover {
          color: #334155;
          background: #f1f5f9;
        }
        .flag-review-toggle.flagged {
          background: #fdf4ff;
          border-color: #d8b4fe;
          color: #9333ea;
        }
        .question-body-text {
          font-size: 18px;
          font-weight: 650;
          line-height: 1.55;
          color: #0f172a;
          margin-bottom: 26px;
        }
        .options-stack {
          display: flex;
          flex-direction: column;
          gap: 13px;
          margin-bottom: 32px;
          flex: 1;
        }
        .custom-option-card {
          display: flex;
          align-items: center;
          gap: 16px;
          background: #ffffff;
          border: 1.5px solid #e2e8f0;
          border-radius: 12px;
          padding: 16px 20px;
          cursor: pointer;
          transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .custom-option-card:hover {
          border-color: #a5b4fc;
          background: #faf5ff;
          transform: translateY(-1px);
        }
        .custom-option-card.selected {
          background: linear-gradient(135deg, #eef2ff 0%, #f5f3ff 100%);
          border-color: #6366f1;
          box-shadow: 0 2px 8px rgba(99, 102, 241, 0.12);
        }
        .option-letter-badge {
          width: 32px;
          height: 32px;
          border-radius: 8px;
          background: #f1f5f9;
          border: 1px solid #e2e8f0;
          color: #475569;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
          font-size: 13px;
          flex-shrink: 0;
          transition: all 0.2s ease;
        }
        .custom-option-card.selected .option-letter-badge {
          background: #4f46e5;
          border-color: #4f46e5;
          color: #ffffff;
        }
        .option-text-display {
          font-size: 15px;
          font-weight: 500;
          color: #334155;
          flex: 1;
          line-height: 1.45;
        }
        .custom-option-card.selected .option-text-display {
          color: #0f172a;
          font-weight: 600;
        }
        .custom-radio-circle {
          width: 20px;
          height: 20px;
          border-radius: 50%;
          border: 2px solid #cbd5e1;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          transition: all 0.2s ease;
        }
        .custom-option-card.selected .custom-radio-circle {
          border-color: #4f46e5;
        }
        .custom-radio-inner {
          width: 10px;
          height: 10px;
          border-radius: 50%;
          background: #4f46e5;
        }
        .custom-textarea-answer {
          width: 100%;
          min-height: 160px;
          border-radius: 12px;
          border: 1.5px solid #e2e8f0;
          background: #ffffff;
          font-size: 15px;
          padding: 16px;
          box-sizing: border-box;
          resize: vertical;
          transition: all 0.2s ease;
          margin-bottom: 30px;
          flex: 1;
          font-family: inherit;
        }
        .custom-textarea-answer:focus {
          border-color: #6366f1;
          outline: none;
          box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.12);
        }
        .navigation-bar-new {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding-top: 22px;
          border-top: 1px solid #f1f5f9;
        }
        .nav-text-btn {
          display: flex;
          align-items: center;
          gap: 8px;
          background: #ffffff;
          border: 1.5px solid #e2e8f0;
          border-radius: 10px;
          color: #475569;
          font-size: 14px;
          font-weight: 600;
          padding: 9px 18px;
          cursor: pointer;
          transition: all 0.2s ease;
        }
        .nav-text-btn:hover:not(:disabled) {
          border-color: #cbd5e1;
          background: #f8fafc;
          color: #0f172a;
        }
        .nav-text-btn:disabled {
          color: #cbd5e1;
          border-color: #f1f5f9;
          cursor: not-allowed;
          background: #f8fafc;
        }
        .next-question-btn {
          display: flex;
          align-items: center;
          gap: 8px;
          background: linear-gradient(135deg, #4f46e5 0%, #4338ca 100%);
          color: #ffffff;
          border: none;
          border-radius: 10px;
          padding: 10px 22px;
          font-weight: 600;
          font-size: 14px;
          cursor: pointer;
          transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
          box-shadow: 0 2px 6px rgba(79, 70, 229, 0.25);
        }
        .next-question-btn:hover {
          background: linear-gradient(135deg, #4338ca 0%, #3730a3 100%);
          box-shadow: 0 4px 12px rgba(79, 70, 229, 0.35);
          transform: translateY(-1px);
        }
        .tool-box-inner {
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 10px;
          padding: 14px;
          margin-bottom: 16px;
        }
        .tool-box-inner:last-child {
          margin-bottom: 0;
        }
        .tool-box-title {
          font-size: 12px;
          font-weight: 700;
          color: #475569;
          margin-bottom: 8px;
        }
        .tool-formula {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 12px;
          color: #2563eb;
          background: #eff6ff;
          padding: 10px 14px;
          border-radius: 8px;
          border: 1px solid #dbeafe;
          overflow-x: auto;
          white-space: nowrap;
        }
        .scratchpad-area {
          width: 100%;
          height: 100px;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          background: #ffffff;
          padding: 10px;
          font-size: 12px;
          box-sizing: border-box;
          resize: vertical;
          font-family: inherit;
          color: #334155;
        }
        .scratchpad-area:focus {
          border-color: #6366f1;
          outline: none;
        }
        .stats-list-new {
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .stat-row-new {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 13px;
          font-weight: 600;
          color: #475569;
        }
        .stat-label-with-dot {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .stat-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
        }
        .stat-dot.red { background: #ef4444; }
        .stat-dot.purple { background: #9333ea; }
        .stat-dot.blue { background: #4f46e5; }
        .stat-count-value {
          font-weight: 700;
          color: #0f172a;
          background: #f1f5f9;
          padding: 2px 8px;
          border-radius: 6px;
          font-size: 12px;
        }
        .proctoring-alerts {
          position: fixed;
          top: 20px;
          right: 20px;
          z-index: 1000;
          max-width: 320px;
        }
        .alert {
          padding: 12px 16px;
          margin-bottom: 10px;
          border-radius: 10px;
          display: flex;
          align-items: center;
          background: #fffbeb;
          color: #92400e;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
          border: 1px solid #fef3c7;
          font-size: 13px;
        }
        .alert svg {
          margin-right: 8px;
          flex-shrink: 0;
        }
        .alert small {
          opacity: 0.8;
          margin-left: auto;
          font-size: 11px;
        }
        @media (max-width: 1080px) {
          .exam-grid-new {
            grid-template-columns: 1fr;
            padding: 16px;
          }
        }
      `}</style>

      {/* Floating status indicator for real-time proctor server connection */}
      <StatusIndicator />

      {/* Header bar with consistent Examlytic | SECURE PORTAL logo */}
      <header className="exam-header-new">
        <div className="header-brand">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '1.15rem' }}>
            <span style={{ color: '#059669', letterSpacing: '0.03em', fontWeight: 800 }}>Examlytic</span>
            <span style={{ color: '#D1D5DB', fontWeight: 300 }}>|</span>
            <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#4B5563', letterSpacing: '0.1em', textTransform: 'uppercase' }}>
              SECURE PORTAL
            </span>
          </div>
          <div className="brand-divider" />
          <div className="exam-meta-wrap">
            <span className="exam-title-display">
              {exam?.title || 'Assessment Workspace'}
            </span>
            {exam?.subject && <span className="exam-subject-badge">{exam.subject}</span>}
          </div>
        </div>
        <div className="header-controls">
          <button
            type="button"
            onClick={requestFullscreenLock}
            title={isFullscreenLocked ? 'Browser Lock Active (Fullscreen)' : 'Click to Activate Browser Lock (Fullscreen)'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 12px',
              borderRadius: '8px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: isFullscreenLocked ? 'default' : 'pointer',
              border: isFullscreenLocked ? '1px solid #a7f3d0' : '1px solid #fde68a',
              backgroundColor: isFullscreenLocked ? '#ecfdf5' : '#fffbeb',
              color: isFullscreenLocked ? '#047857' : '#b45309'
            }}
          >
            <FaLock size={12} />
            <span>{isFullscreenLocked ? 'Browser Locked' : 'Activate Lock'}</span>
          </button>
          <div className={`timer-pill ${timeLeft < 60 ? 'timer-critical' : timeLeft < 300 ? 'timer-warning' : ''}`}>
            <span>⏱️</span>
            <span>{hours !== '00' ? `${hours}:${minutes}:${seconds}` : `${minutes}:${seconds}`}</span>
          </div>
          <button 
            onClick={() => handleSubmit(null, { reason: 'finish_button' })} 
            disabled={isSubmitting} 
            className="finish-exam-btn"
            style={{ background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', boxShadow: '0 2px 6px rgba(5, 150, 105, 0.25)' }}
          >
            Finish Exam
          </button>
        </div>
      </header>

      {!isFullscreenLocked && (
        <div style={{
          backgroundColor: '#FFFBEB',
          borderBottom: '1px solid #FDE68A',
          padding: '10px 36px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          fontSize: '13px',
          color: '#92400E'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600 }}>
            <FaExclamationTriangle style={{ color: '#D97706' }} />
            <span>Browser Lock (Fullscreen) is required. Note: Pressing the browser Back button will automatically submit your exam.</span>
          </div>
          <button
            type="button"
            onClick={requestFullscreenLock}
            style={{
              backgroundColor: '#D97706',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '8px',
              padding: '6px 14px',
              fontSize: '12px',
              fontWeight: 700,
              cursor: 'pointer',
              flexShrink: 0
            }}
          >
            Enter Fullscreen Lock
          </button>
        </div>
      )}

      {/* Phase 4: hides the exam while something set to "Block" isn't fixed. */}
      <LockOverlay
        items={isExamLoaded && !isSubmitting ? [
          ...(strictTabsOn && !isFullscreenLocked ? [{
            key: 'fullscreen',
            label: 'Fullscreen is off',
            fix: 'The exam must stay in fullscreen.',
            action: { label: 'Return to fullscreen', onClick: requestFullscreenLock },
          }] : []),
          ...(devicePolicy.share_surface === 'block' && (shareState === 'partial' || shareState === 'none') ? [{
            key: 'share',
            label: shareState === 'partial' ? 'Only part of your screen is shared' : 'Your screen is not shared',
            fix: DEVICE_CHECKS.share_surface.fix,
            action: { label: 'Share entire screen', onClick: () => startScreenShare(roomRef.current) },
          }] : []),
          ...lockdown.blockers,
        ] : []}
        onRecheck={lockdown.recheck}
      />

      {/* Three Column Grid Workspace */}
      <main className="exam-grid-new">
        {/* Left Column */}
        <section className="sidebar-column">
          {/* Webcam Box */}
          <div className="webcam-card-new">
            <video ref={videoRef} autoPlay muted playsInline className="webcam-video" />
            <canvas ref={canvasRef} className="webcam-canvas" />
            <div className="webcam-live-badge">
              <span className="pulse-dot" />
              <span>LIVE PROCTOR FEED</span>
            </div>
            <div className="webcam-timestamp">
              {formatDateTime(currentDateTime)}
            </div>
          </div>

          {/* Exam Progress Card */}
          <div className="sidebar-card">
            <div className="sidebar-card-title">
              <span>Question Palette</span>
              <span className="palette-stats-badge">
                {questions.filter(q => answers[q.id]).length}/{questions.length} Answered
              </span>
            </div>
            <div className="question-grid-new">
              {questions.map((q, idx) => {
                const isCurrent = idx === currentQuestionIndex;
                const isAnswered = !!answers[q.id];
                const isFlagged = !!flaggedQuestions[q.id];
                
                let btnClass = "q-num-btn";
                if (isCurrent) btnClass += " active";
                if (isAnswered) btnClass += " answered";
                if (isFlagged) btnClass += " flagged";
                
                return (
                  <button
                    key={q.id}
                    className={btnClass}
                    onClick={() => setCurrentQuestionIndex(idx)}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
            <div className="completion-container">
              <div className="completion-label-row">
                <span>Overall Completion</span>
                <span>
                  {questions.length > 0 
                    ? Math.round((questions.filter(q => answers[q.id]).length / questions.length) * 100) 
                    : 0}%
                </span>
              </div>
              <div className="completion-bar-bg">
                <div 
                  className="completion-bar-fill" 
                  style={{ 
                    width: `${questions.length > 0 
                      ? Math.round((questions.filter(q => answers[q.id]).length / questions.length) * 100) 
                      : 0}%` 
                  }} 
                />
              </div>
            </div>
          </div>

          {/* Integrity Shield Card */}
          <div className="integrity-card-new">
            <div className="integrity-header">
              <FaShieldAlt />
              <span>Integrity Shield &amp; Lock Active</span>
            </div>
            <div className="integrity-subtext">
              Real-time video, screen, and browser session monitoring are enabled. <strong>Do not press the browser Back button or navigate away</strong> — doing so will automatically submit your exam.
            </div>
          </div>
        </section>

        {/* Center Main Workspace */}
        <section className="question-workspace-card" style={{ position: 'relative' }}>
          <QuestionWatermark text={[watermarkWho, examAttemptId ? `#${String(examAttemptId).slice(0, 8)}` : ''].filter(Boolean).join(' · ')} />
          <div className="workspace-header">
            <div className="question-index-pill">
              QUESTION {currentQuestionIndex + 1} OF {questions.length}
            </div>
            <button 
              className={`flag-review-toggle ${flaggedQuestions[currentQuestion.id] ? 'flagged' : ''}`}
              onClick={() => setFlaggedQuestions(prev => ({ 
                ...prev, 
                [currentQuestion.id]: !prev[currentQuestion.id] 
              }))}
            >
              {flaggedQuestions[currentQuestion.id] ? <FaFlag /> : <FaRegFlag />}
              <span>{flaggedQuestions[currentQuestion.id] ? 'Flagged for Review' : 'Flag for Review'}</span>
            </button>
          </div>

          {/* Question Text */}
          <div className="question-body-text">
            {currentQuestion.question_text}
          </div>

          {/* Dynamically Injected SVG Neural Network diagram for ANN questions */}
          {(currentQuestion.question_text?.toLowerCase().includes('gradient') || 
            currentQuestion.question_text?.toLowerCase().includes('neural') ||
            (exam && exam.title?.toLowerCase().includes('neural'))) && (
            <NeuralNetworkDiagram />
          )}

          {/* Question Input Selection */}
          {currentQuestion.type === 'mcq' ? (
            <div className="options-stack">
              {currentQuestion.options?.map((opt, oidx) => {
                // Shown label = position; saved value = the option's own letter.
                const label = String.fromCharCode(65 + oidx);
                const selected = answers[currentQuestion.id] === opt.key;
                return (
                  <div 
                    key={opt.key} 
                    className={`custom-option-card ${selected ? 'selected' : ''}`}
                    onClick={() => handleOptionChange(currentQuestion.id, opt.key)}
                  >
                    <div className="option-letter-badge">{label}</div>
                    <span className="option-text-display">{opt.text}</span>
                    <div className="custom-radio-circle">
                      {selected && <div className="custom-radio-inner" />}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <textarea
              className="custom-textarea-answer"
              placeholder="Type your notes or response details here..."
              value={answers[currentQuestion.id] || ''}
              onChange={e => {
                const before = (answers[currentQuestion.id] || '').length;
                const after = e.target.value.length;
                const inputType = e.nativeEvent?.inputType || (after < before ? 'deleteContentBackward' : 'insertText');
                typingRef.current.input({
                  questionId: currentQuestion.id,
                  inputType,
                  length: Math.abs(after - before),
                  at: Date.now(),
                });
                handleOptionChange(currentQuestion.id, e.target.value);
              }}
            />
          )}

          {/* Navigation Action Bar */}
          <div className="navigation-bar-new">
            <button 
              className="nav-text-btn"
              onClick={handlePreviousQuestion}
              disabled={currentQuestionIndex === 0}
            >
              <FaChevronLeft />
              <span>Previous</span>
            </button>

            <button 
              className="nav-text-btn"
              onClick={() => setFlaggedQuestions(prev => ({ 
                ...prev, 
                [currentQuestion.id]: !prev[currentQuestion.id] 
              }))}
            >
              <FaRegFlag />
              <span>{flaggedQuestions[currentQuestion.id] ? 'Unflag Question' : 'Review Later'}</span>
            </button>

            <button 
              className="next-question-btn"
              onClick={handleNextQuestion}
            >
              <span>{currentQuestionIndex === questions.length - 1 ? 'Submit Exam' : 'Next Question'}</span>
              <FaChevronRight />
            </button>
          </div>
        </section>

        {/* Right Column */}
        <section className="sidebar-column">
          {/* Reference Tools Card (Scratchpad & Diagram Sketchpad) */}
          <div className="sidebar-card">
            <div className="sidebar-card-title">
              <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <FaCalculator />
                <span>Reference Tools</span>
              </span>
            </div>

            {/* Switcher between Text Scratchpad and Diagram Sketchpad */}
            <div style={{ display: 'flex', gap: '6px', marginBottom: '12px' }}>
              <button
                type="button"
                onClick={() => setReferenceTab('notes')}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: referenceTab === 'notes' ? '1.5px solid #059669' : '1px solid #E2E8F0',
                  backgroundColor: referenceTab === 'notes' ? '#ECFDF5' : '#F8FAFC',
                  color: referenceTab === 'notes' ? '#047857' : '#475569'
                }}
              >
                Scratchpad
              </button>
              <button
                type="button"
                onClick={() => setReferenceTab('diagram')}
                style={{
                  flex: 1,
                  padding: '6px 10px',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '5px',
                  border: referenceTab === 'diagram' ? '1.5px solid #059669' : '1px solid #E2E8F0',
                  backgroundColor: referenceTab === 'diagram' ? '#ECFDF5' : '#F8FAFC',
                  color: referenceTab === 'diagram' ? '#047857' : '#475569'
                }}
              >
                <FaPencilAlt size={10} />
                <span>Diagram Pad</span>
              </button>
            </div>

            {referenceTab === 'notes' ? (
              <div className="tool-box-inner">
                <div className="tool-box-title">Quick Notes</div>
                <textarea 
                  className="scratchpad-area"
                  style={{ height: '140px' }}
                  placeholder="Type your scratch work, formulas, or notes here..."
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                />
              </div>
            ) : (
              <div className="tool-box-inner">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    {['#059669', '#1D4ED8', '#DC2626', '#111827'].map((col) => (
                      <button
                        type="button"
                        key={col}
                        onClick={() => { setDiagramColor(col); setIsEraser(false); }}
                        style={{
                          width: '16px',
                          height: '16px',
                          borderRadius: '50%',
                          backgroundColor: col,
                          border: !isEraser && diagramColor === col ? '2px solid #0f172a' : '1px solid #cbd5e1',
                          cursor: 'pointer',
                          padding: 0
                        }}
                        title="Pen color"
                      />
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={() => setIsEraser(!isEraser)}
                      title="Toggle Eraser"
                      style={{
                        border: isEraser ? '1px solid #059669' : '1px solid #CBD5E1',
                        backgroundColor: isEraser ? '#ECFDF5' : '#FFFFFF',
                        color: isEraser ? '#059669' : '#475569',
                        borderRadius: '6px',
                        padding: '3px 7px',
                        fontSize: '11px',
                        cursor: 'pointer'
                      }}
                    >
                      <FaEraser size={10} />
                    </button>
                    <button
                      type="button"
                      onClick={clearDiagramCanvas}
                      title="Clear Diagram"
                      style={{
                        border: '1px solid #FECACA',
                        backgroundColor: '#FEF2F2',
                        color: '#DC2626',
                        borderRadius: '6px',
                        padding: '3px 7px',
                        fontSize: '11px',
                        cursor: 'pointer'
                      }}
                    >
                      <FaTrash size={10} />
                    </button>
                  </div>
                </div>
                <canvas
                  ref={diagramCanvasRef}
                  width={240}
                  height={160}
                  onMouseDown={startDiagramDraw}
                  onMouseMove={drawDiagramMove}
                  onMouseUp={stopDiagramDraw}
                  onMouseLeave={stopDiagramDraw}
                  style={{
                    width: '100%',
                    height: '150px',
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #CBD5E1',
                    borderRadius: '8px',
                    cursor: isEraser ? 'cell' : 'crosshair',
                    display: 'block'
                  }}
                />
              </div>
            )}
          </div>

          {/* Quick Navigation Card */}
          <div className="sidebar-card">
            <div className="sidebar-card-title">
              <span>Exam Summary</span>
            </div>
            <div className="stats-list-new">
              <div className="stat-row-new">
                <div className="stat-label-with-dot">
                  <div className="stat-dot blue" />
                  <span>Attempted</span>
                </div>
                <span className="stat-count-value">
                  {questions.filter(q => answers[q.id]).length}
                </span>
              </div>
              <div className="stat-row-new">
                <div className="stat-label-with-dot">
                  <div className="stat-dot purple" />
                  <span>Flagged</span>
                </div>
                <span className="stat-count-value">
                  {Object.values(flaggedQuestions).filter(Boolean).length}
                </span>
              </div>
              <div className="stat-row-new">
                <div className="stat-label-with-dot">
                  <div className="stat-dot red" />
                  <span>Unanswered</span>
                </div>
                <span className="stat-count-value">
                  {questions.filter(q => !answers[q.id]).length}
                </span>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Message / warning from the proctor */}
      {proctorNotice && (
        <div
          role="alert"
          style={{
            position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 10000,
            maxWidth: 560, width: 'calc(100% - 32px)', padding: '14px 18px', borderRadius: 12,
            background: proctorNotice.kind === 'warning' ? '#fffbeb' : '#eff6ff',
            border: `1px solid ${proctorNotice.kind === 'warning' ? '#f59e0b' : '#93c5fd'}`,
            color: '#0f172a', boxShadow: '0 10px 30px rgba(0,0,0,0.15)', display: 'flex', gap: 12, alignItems: 'flex-start',
          }}
        >
          <FaExclamationTriangle style={{ color: proctorNotice.kind === 'warning' ? '#d97706' : '#2563eb', marginTop: 3, flex: 'none' }} />
          <div style={{ flex: 1 }}>
            <strong style={{ display: 'block', marginBottom: 2 }}>
              {proctorNotice.kind === 'warning' ? 'Warning from your proctor' : 'Message from your proctor'}
            </strong>
            <span style={{ fontSize: 14 }}>{proctorNotice.body}</span>
          </div>
          <button
            type="button"
            onClick={() => setProctorNotice(null)}
            style={{ border: 0, background: 'transparent', cursor: 'pointer', fontSize: 14, fontWeight: 600, color: '#334155' }}
          >
            OK
          </button>
        </div>
      )}

      {/* Proctoring Alerts Overlay */}
      <div className="proctoring-alerts">
        {flags.slice(0, 3).map((flag, index) => {
          // Saved flags use `flag_type` (exam_flags column); never crash if it's missing.
          const label = String(flag.flag_type || flag.type || 'unusual activity').replace(/_/g, ' ').toLowerCase();
          const at = flag.timestamp ? new Date(flag.timestamp) : null;
          return (
            <div key={flag.id || index} className="alert alert-warning">
              <FaExclamationTriangle /> Suspicious activity detected: {label}
              {at && !Number.isNaN(at.getTime()) && <small> at {at.toLocaleTimeString()}</small>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// -------------------------------------------------------------
// Helper sub-components placed below for clarity and organization
// -------------------------------------------------------------

const NeuralNetworkDiagram = () => (
  <div className="neural-diagram-container" style={{ margin: '20px 0', padding: '15px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'center' }}>
    <svg width="100%" height="200" viewBox="0 0 600 200" style={{ maxWidth: '500px' }}>
      {/* Connection Lines (Weights) */}
      {[40, 80, 120, 160].map(y1 => 
        [20, 60, 100, 140, 180].map(y2 => 
          <line key={`l1-${y1}-${y2}`} x1="80" y1={y1} x2="220" y2={y2} stroke="#cbd5e1" strokeWidth="1" />
        )
      )}
      {[20, 60, 100, 140, 180].map(y1 => 
        [20, 60, 100, 140, 180].map(y2 => 
          <line key={`l2-${y1}-${y2}`} x1="220" y1={y1} x2="360" y2={y2} stroke="#94a3b8" strokeWidth="1" />
        )
      )}
      {[20, 60, 100, 140, 180].map(y1 => 
        [70, 130].map(y2 => 
          <line key={`l3-${y1}-${y2}`} x1="360" y1={y1} x2="500" y2={y2} stroke="#cbd5e1" strokeWidth="1" />
        )
      )}

      {/* Nodes - Input Layer */}
      {[40, 80, 120, 160].map((y, i) => (
        <circle key={`n1-${i}`} cx="80" cy={y} r="10" fill="#fff" stroke="#3b82f6" strokeWidth="2.5" />
      ))}
      {/* Nodes - Hidden Layer 1 */}
      {[20, 60, 100, 140, 180].map((y, i) => (
        <circle key={`n2-${i}`} cx="220" cy={y} r="10" fill="#fff" stroke="#8b5cf6" strokeWidth="2.5" />
      ))}
      {/* Nodes - Hidden Layer 2 */}
      {[20, 60, 100, 140, 180].map((y, i) => (
        <circle key={`n3-${i}`} cx="360" cy={y} r="10" fill="#fff" stroke="#8b5cf6" strokeWidth="2.5" />
      ))}
      {/* Nodes - Output Layer */}
      {[70, 130].map((y, i) => (
        <circle key={`n4-${i}`} cx="500" cy={y} r="10" fill="#fff" stroke="#3b82f6" strokeWidth="2.5" />
      ))}

      {/* Labels */}
      <text x="80" y="195" fill="#64748b" fontSize="9" textAnchor="middle" fontWeight="bold">Input Layer (X)</text>
      <text x="290" y="195" fill="#64748b" fontSize="9" textAnchor="middle" fontWeight="bold">Hidden Layers (H1, H2)</text>
      <text x="500" y="195" fill="#64748b" fontSize="9" textAnchor="middle" fontWeight="bold">Output Layer (Y)</text>

      {/* Curves representing Backprop */}
      <path d="M 230 30 Q 290 5 350 30" fill="none" stroke="#8b5cf6" strokeWidth="1" strokeDasharray="3,3" />
      <text x="290" y="15" fill="#7e22ce" fontSize="8" textAnchor="middle" fontStyle="italic">Backpropagated Error</text>
    </svg>
  </div>
);