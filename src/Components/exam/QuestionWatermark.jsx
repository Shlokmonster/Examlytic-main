import './QuestionWatermark.css';

const ROWS = 6;
const PER_ROW = 3;

/**
 * Faint, slowly drifting text over the question area: the student's name,
 * roll number and attempt id. A photo or screenshot of a question shared
 * with others shows who leaked it. It never catches clicks.
 */
export default function QuestionWatermark({ text }) {
  if (!text) return null;
  return (
    <div className="question-watermark" aria-hidden="true">
      <div className="question-watermark__layer">
        {Array.from({ length: ROWS }, (_, r) => (
          <div key={r} className="question-watermark__row" style={{ marginLeft: r % 2 ? '-12%' : '0' }}>
            {Array.from({ length: PER_ROW }, (__, i) => (
              <span key={i}>{text}</span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
