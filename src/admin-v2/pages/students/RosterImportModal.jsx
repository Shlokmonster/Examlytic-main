import { useRef, useState } from 'react';
import { LuDownload, LuFileUp, LuUpload } from 'react-icons/lu';
import Modal from '../../components/Modal';
import { Button } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { updateRoster } from '../../data/students';
import { parseRosterCsv } from '../../data/mappers/students';
import { downloadCsv, ROSTER_CSV_COLUMNS } from '../../utils/csv';

const MAX_BYTES = 1024 * 1024;
const SHOW_PROBLEMS = 5;
const EMPTY = { fileName: '', parsed: null, result: null, error: '' };

/**
 * Import students from a CSV (Email + Name / Class / Roll No), matched by email.
 * Emails nobody has signed in with yet become "Not signed in yet" students; they
 * are linked when they first sign in with Google using that exact email.
 */
export default function RosterImportModal({ open, onClose, students }) {
  const toast = useToast();
  const inputRef = useRef(null);
  const [state, setState] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  // Start over every time the dialog opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setState(EMPTY);
  }

  const { fileName, parsed, result, error } = state;
  const close = () => !busy && onClose();

  const readFile = async (file) => {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setState({ ...EMPTY, fileName: file.name, error: 'That file is larger than 1 MB.' });
      return;
    }
    try {
      setState({ ...EMPTY, fileName: file.name, parsed: parseRosterCsv(await file.text()) });
    } catch {
      setState({ ...EMPTY, fileName: file.name, error: "Couldn't read that file. Save it as CSV and try again." });
    }
  };

  const importRows = async () => {
    setBusy(true);
    try {
      const res = await updateRoster(parsed.rows);
      setState((s) => ({ ...s, result: res }));
      if (res.created || res.updated) toast({ message: `${res.created} added, ${res.updated} updated` });
    } catch (err) {
      setState((s) => ({ ...s, error: err.message || 'Import failed. Please try again.' }));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragging(false);
    readFile(e.dataTransfer.files?.[0]);
  };

  const rows = parsed?.rows || [];
  const problems = parsed?.problems || [];
  const columns = parsed
    ? [parsed.columns.user_name && 'Name', parsed.columns.class_name && 'Class', parsed.columns.roll_no && 'Roll No'].filter(Boolean)
    : [];

  return (
    <Modal
      open={open}
      onClose={close}
      width={540}
      title="Import students"
      description="Upload a CSV with Name, Email, Class and Roll No. New emails are added as students who haven't signed in yet."
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            className="v2-import__template"
            onClick={() => downloadCsv('student-roster.csv', ROSTER_CSV_COLUMNS, students)}
          >
            <LuDownload aria-hidden="true" /> Download template
          </Button>
          <Button variant="outline" size="sm" onClick={close} disabled={busy}>
            {result ? 'Done' : 'Cancel'}
          </Button>
          {!result && (
            <Button size="sm" onClick={importRows} disabled={busy || !rows.length}>
              <LuUpload aria-hidden="true" /> {busy ? 'Importing…' : `Import ${rows.length || ''} student${rows.length === 1 ? '' : 's'}`}
            </Button>
          )}
        </>
      }
    >
      {result ? (
        <div className="v2-import__result" role="status">
          <p>
            <strong>{result.created}</strong> added (not signed in yet) · <strong>{result.updated}</strong> updated.
          </p>
          {result.created > 0 && (
            <p className="v2-field__hint">New students are linked when they first sign in with Google using the same email.</p>
          )}
          {result.unmatched.length > 0 && (
            <>
              <p className="v2-field__hint">
                {result.unmatched.length} row{result.unmatched.length === 1 ? ' was' : 's were'} skipped (an admin account or an invalid
                email):
              </p>
              <ul className="v2-import__list">
                {result.unmatched.map((email) => (
                  <li key={email}>{email}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <>
          <button
            type="button"
            className={`v2-import__drop ${dragging ? 'is-dragging' : ''}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <LuFileUp aria-hidden="true" />
            <span className="v2-import__drop-title">{fileName || 'Choose a CSV file'}</span>
            <span className="v2-field__hint">{fileName ? 'Click to choose another file' : 'or drop it here'}</span>
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            hidden
            onChange={(e) => {
              readFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />

          {parsed && rows.length > 0 && (
            <p className="v2-import__summary">
              <strong>{rows.length}</strong> student{rows.length === 1 ? '' : 's'} to add or update · {columns.join(', ')}. Empty cells
              keep the current value.
            </p>
          )}
          {parsed && !rows.length && !problems.length && <p className="v2-field__hint">No rows with values to import.</p>}

          {problems.length > 0 && (
            <div className="v2-import__problems" role="alert">
              <ul className="v2-import__list">
                {problems.slice(0, SHOW_PROBLEMS).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              {problems.length > SHOW_PROBLEMS && <p className="v2-field__hint">and {problems.length - SHOW_PROBLEMS} more.</p>}
            </div>
          )}

          {error && (
            <p className="v2-field__error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </Modal>
  );
}
