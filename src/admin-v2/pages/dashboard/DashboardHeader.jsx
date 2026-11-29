import { LuGlobe, LuMessageCircleMore } from 'react-icons/lu';
import { useAuth } from '../../../hooks/useAuth';
import { Card, IconButton } from '../../components/ui';
import DateLine from '../../components/DateLine';
import NotificationBell from '../../components/notifications/NotificationBell';

function greeting(hour) {
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

export default function DashboardHeader() {
  const { user, profile } = useAuth();
  const now = new Date();
  const fullName = profile?.user_name || user?.user_metadata?.full_name || 'Admin';
  const firstName = fullName.split(' ')[0];

  return (
    <Card className="v2-dash-header">
      <div>
        <h1 className="h1">
          {greeting(now.getHours())}, {firstName}
        </h1>
        <DateLine />
      </div>

      <div className="v2-dash-header__actions">
        <NotificationBell />
        <IconButton label="Messages">
          <LuMessageCircleMore />
        </IconButton>
        <IconButton label="Language">
          <LuGlobe />
        </IconButton>
      </div>
    </Card>
  );
}
