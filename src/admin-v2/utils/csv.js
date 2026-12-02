/** Download rows as a CSV file. columns: [{ key, label }] */
export function downloadCsv(filename, columns, rows) {
  const escape = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => escape(c.label)).join(','), ...rows.map((r) => columns.map((c) => escape(r[c.key])).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Parse CSV text into rows of cells (RFC 4180: quoted cells, "" escapes,
 * commas and line breaks inside quotes, CRLF or LF, optional BOM).
 * Blank lines are skipped.
 */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  const endRow = () => {
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
    cell = '';
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) endRow();
  return rows;
}

export const STUDENT_CSV_COLUMNS = [
  { key: 'user_name', label: 'Name' },
  { key: 'email', label: 'Email' },
  { key: 'class_name', label: 'Class' },
  { key: 'roll_no', label: 'Roll No' },
  { key: 'exams_taken', label: 'Exams Taken' },
  { key: 'avg_score', label: 'Avg Score (%)' },
  { key: 'integrity_score', label: 'Integrity Score' },
  { key: 'status', label: 'Status' },
  { key: 'last_active_at', label: 'Last Active' },
];

/** Columns of the roster import template (same headers as the export, so an export can be re-imported). */
export const ROSTER_CSV_COLUMNS = [
  { key: 'user_name', label: 'Name' },
  { key: 'email', label: 'Email' },
  { key: 'class_name', label: 'Class' },
  { key: 'roll_no', label: 'Roll No' },
];
