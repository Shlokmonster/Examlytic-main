import { useEffect, useState } from 'react';
import { useParams, Navigate, Outlet, useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import supabase from '../SupabaseClient';
import useAuth from '../hooks/useAuth';
import { isMissingFunctionError } from '../services/grading';

import Loader from './common/Loader';

// Helper function to validate UUID
const isValidUUID = (uuid) => {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return uuid && uuid.match(uuidRegex);
};

/**
 * Loads the exam for the student pages (intro / attempt / blocked) and decides
 * whether the student may enter it.
 *
 * Uses get_exam_public_info_v1, which never returns the questions or answer
 * keys, plus an `availability`: open | locked | draft | closed | scheduled |
 * ended | archived | missing. Falls back to the old table read only if that
 * function is not deployed. Admins can always enter (to preview).
 */
function ExamStatusCheck() {
  const { id } = useParams();
  const location = useLocation();
  const { role } = useAuth();
  const [isLoading, setIsLoading] = useState(true);
  const [exam, setExam] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    const checkExamStatus = async () => {
      if (!id || !isValidUUID(id)) {
        setError('Invalid exam ID');
        setIsLoading(false);
        return;
      }

      try {
        const { data: info, error: rpcError } = await supabase.rpc('get_exam_public_info_v1', { p_exam_id: id });

        if (!rpcError) {
          if (!info) {
            setError('Exam not found');
            return;
          }
          setExam(info);
          return;
        }
        if (!isMissingFunctionError(rpcError)) throw rpcError;

        // Fallback for databases without the RPC (old behaviour).
        // Never the questions column (answer keys; it can't be read on current databases).
        const { data, error: fetchError } = await supabase
          .from('exams')
          .select('id, title, subject, class_name, instructions, duration_minutes, support_email, is_active, status, code, start_at, end_at')
          .eq('id', id)
          .maybeSingle();
        if (fetchError) throw fetchError;
        if (!data) {
          setError('Exam not found');
          return;
        }
        setExam({
          ...data,
          question_count: 0,
          availability: data.is_active ? 'open' : 'locked',
        });
      } catch (err) {
        console.error('Error checking exam status:', err);
        setError(err.message || 'Error checking exam status');
      } finally {
        setIsLoading(false);
      }
    };

    checkExamStatus();
  }, [id]);

  if (isLoading) {
    return <Loader fullPage message="Loading exam..." />;
  }

  if (error) {
    toast.error('Invalid or expired exam link');
    return <Navigate to="/examcode" replace state={{ from: location, error }} />;
  }

  if (!exam) {
    return <Navigate to="/examcode" replace />;
  }

  const availability = exam.availability || (exam.is_active ? 'open' : 'locked');
  const canEnter = availability === 'open' || role === 'admin';
  const onBlockedPage = location.pathname.includes('/blocked');

  if (!canEnter && !onBlockedPage) {
    return <Navigate to={`/exam/${id}/blocked`} replace state={{ reason: availability }} />;
  }

  return <Outlet context={{ exam, availability }} />;
}

export default ExamStatusCheck;
