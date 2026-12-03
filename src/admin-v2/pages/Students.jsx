import { useState } from 'react';
import { LuDownload, LuFileUp, LuScanFace, LuUserPlus } from 'react-icons/lu';
import './students/Students.css';
import PageHeader from '../components/PageHeader';
import { Button } from '../components/ui';
import { useToast } from '../components/toast/toastContext';
import InviteStudentsModal from '../components/InviteStudentsModal';
import EnrollFaceModal from '../components/EnrollFaceModal';
import StudentStats from './students/StudentStats';
import StudentsTable from './students/StudentsTable';
import IntegrityOverview from './students/IntegrityOverview';
import TopViolations from './students/TopViolations';
import TopPerformers from './students/TopPerformers';
import RosterImportModal from './students/RosterImportModal';
import { listExams } from '../data/exams';
import { listStudents } from '../data/students';
import { fetchCached, useData } from '../data/useData';
import { downloadCsv, STUDENT_CSV_COLUMNS } from '../utils/csv';
import NotificationBell from '../components/notifications/NotificationBell';

export default function Students() {
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState(null); // 'invite' | 'import' | null
  const students = useData(listStudents).data || [];
  const exams = useData(listExams).data || [];

  const exportAll = async () => {
    try {
      downloadCsv('students.csv', STUDENT_CSV_COLUMNS, await fetchCached(listStudents));
    } catch (err) {
      toast({ message: `Couldn't export students. ${err.message || ''}`.trim(), tone: 'danger' });
    }
  };

  const closeModal = () => setModal(null);

  return (
    <div className="v2-students-page">
      <PageHeader
        title="Students"
        showDate
        search={search}
        onSearch={setSearch}
        searchPlaceholder="Search by name, email or roll no..."
      >
        <NotificationBell />
        <Button variant="outline" onClick={() => setModal('face')} className="v2-students-page__export">
          <LuScanFace aria-hidden="true" /> Face IDs
        </Button>
        <Button variant="outline" onClick={() => setModal('import')} className="v2-students-page__export">
          <LuFileUp aria-hidden="true" /> Import CSV
        </Button>
        <Button variant="outline" onClick={exportAll} className="v2-students-page__export">
          <LuDownload aria-hidden="true" /> Export CSV
        </Button>
        <Button onClick={() => setModal('invite')}>
          Invite Students <LuUserPlus aria-hidden="true" />
        </Button>
      </PageHeader>

      <StudentStats />

      <div className="v2-students-page__grid">
        <StudentsTable search={search} />
        <aside className="v2-students-page__side">
          <IntegrityOverview />
          <TopViolations />
          <TopPerformers />
        </aside>
      </div>

      <InviteStudentsModal open={modal === 'invite'} onClose={closeModal} exams={exams} />
      <RosterImportModal open={modal === 'import'} onClose={closeModal} students={students} />
      <EnrollFaceModal open={modal === 'face'} onClose={closeModal} />
    </div>
  );
}
