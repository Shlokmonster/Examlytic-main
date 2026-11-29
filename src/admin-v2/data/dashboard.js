/**
 * Admin v2 Dashboard data layer.
 *
 * No queries of its own: every widget is computed (./mappers/dashboard) from
 * the cached lists the other pages already load, so the numbers always match
 * Exams, Students, Results and the Review Queue.
 *  - exams      listExams           (admin_list_exams_v1)
 *  - students   getStudentStats     (Students page stat cards)
 *  - results    listResultRows      (admin_result_rows_v1)
 *  - questions  listQuestionStats   (admin_question_stats_v1)
 *  - reviews    listReviewCases     (admin_review_cases_v1)
 *  - access     getExamAccess       (assigned exams' candidates)
 */
import { listExams } from './exams';
import { getStudentStats, listStudents } from './students';
import { listQuestionStats, listResultRows } from './results';
import { listReviewCases } from './reviews';
import { getExamAccess } from './examAccess';
import { defineQuery, fetchCached } from './useData';
import { accessPreview } from './mappers/students';
import {
  attendanceVsPass,
  cheatingConfirmed,
  dashboardStats,
  questionInsights,
  resultOverview,
  upcomingExams,
} from './mappers/dashboard';

const TAGS = ['exams', 'attempts', 'results', 'students', 'reviews'];
const allRows = () => fetchCached(listResultRows, null);

export const getDashboardStats = defineQuery(
  async function getDashboardStats() {
    const [exams, studentStats, rows] = await Promise.all([fetchCached(listExams), fetchCached(getStudentStats), allRows()]);
    return dashboardStats(exams, studentStats, rows);
  },
  { tags: TAGS },
);

export const getAttendanceVsPass = defineQuery(
  async function getAttendanceVsPass(period = 'monthly') {
    return attendanceVsPass(await allRows(), period);
  },
  { tags: TAGS },
);

export const getInsights = defineQuery(
  async function getInsights() {
    const [stats, cases] = await Promise.all([fetchCached(listQuestionStats, null), fetchCached(listReviewCases)]);
    return { questions: questionInsights(stats), proctoring: { cheatingDetected: cheatingConfirmed(cases) } };
  },
  { tags: TAGS },
);

/** Upcoming exams with candidates: everyone for open exams, the "Who can join" list for assigned ones. */
export const getUpcomingExams = defineQuery(
  async function getUpcomingExams(range = 'today') {
    const [exams, students] = await Promise.all([fetchCached(listExams), fetchCached(listStudents)]);
    const list = upcomingExams(exams, range);
    const candidates = new Map();
    await Promise.all(
      list.map(async (row) => {
        const access = await fetchCached(getExamAccess, row.id);
        candidates.set(row.id, access?.mode === 'assigned' ? accessPreview(access, students).count : students.length);
      }),
    );
    return list.map((row) => ({ ...row, candidates: candidates.get(row.id) ?? null }));
  },
  { tags: [...TAGS, 'exam-access'] },
);

export const getResultOverview = defineQuery(
  async function getResultOverview() {
    return resultOverview(await allRows());
  },
  { tags: TAGS },
);
