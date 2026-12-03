import { useEffect, useState } from 'react';
import Modal from './Modal';
import { Button } from './ui';
import { useToast } from './toast/toastContext';
import { enrollStudentFace, listFaceEnrollments } from '../../services/faceAuthService';

export default function EnrollFaceModal({ open, onClose }) {
  const toast = useToast();
  const [roster, setRoster] = useState([]);
  const [loading, setLoading] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [imageBase64, setImageBase64] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const rows = await listFaceEnrollments();
        if (active) {
          setRoster(rows);
          if (rows.length > 0 && !selectedUserId) {
            setSelectedUserId(rows[0].user_id);
          }
        }
      } catch (err) {
        if (active) {
          toast({ message: `Could not load face enrollments. ${err.message || ''}`, tone: 'danger' });
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [open, selectedUserId, toast]);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setImageBase64(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleEnroll = async (e) => {
    e.preventDefault();
    if (!selectedUserId || !imageBase64) return;
    setSubmitting(true);
    try {
      await enrollStudentFace({ userId: selectedUserId, imageBase64 });
      toast({ message: 'Student face enrolled successfully.', tone: 'success' });
      const refreshed = await listFaceEnrollments();
      setRoster(refreshed);
      setImageBase64('');
    } catch (err) {
      toast({ message: `Enrollment failed: ${err.message}`, tone: 'danger' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Biometric Face Enrollment">
      <form onSubmit={handleEnroll} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div>
          <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '6px' }}>
            Student Account
          </label>
          <select
            value={selectedUserId}
            onChange={(e) => setSelectedUserId(e.target.value)}
            disabled={loading || roster.length === 0}
            style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid #CBD5E1' }}
          >
            {roster.map((s) => (
              <option key={s.user_id} value={s.user_id}>
                {s.user_name || s.email} ({s.email}) — {s.enrollment_status}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, marginBottom: '6px' }}>
            Reference Portrait Photo (Clear front-facing image)
          </label>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={handleFileChange} required />
        </div>

        {imageBase64 && (
          <img
            src={imageBase64}
            alt="Reference Preview"
            style={{ width: '140px', height: '140px', objectFit: 'cover', borderRadius: '10px', border: '1px solid #CBD5E1' }}
          />
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
          <Button variant="outline" type="button" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" disabled={!selectedUserId || !imageBase64 || submitting}>
            {submitting ? 'Enrolling...' : 'Enroll Face ID'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
