import { useState } from 'react';
import { LuMailX, LuTrash2, LuUserPlus } from 'react-icons/lu';
import Avatar from '../../components/Avatar';
import Modal from '../../components/Modal';
import { Button, ErrorState, Skeleton } from '../../components/ui';
import { useToast } from '../../components/toast/toastContext';
import { useData } from '../../data/useData';
import { cancelInvite, inviteAdmin, listTeam, removeAdmin } from '../../data/settings';
import { relativeTime } from '../../utils/time';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Admins and pending invites. Changes apply immediately (not through the
 * page's Save bar). Only the Admin role exists for now.
 */
export default function TeamSection() {
  const toast = useToast();
  const { data, loading, error, refetch } = useData(listTeam);
  const team = data || [];
  const admins = team.filter((m) => m.kind === 'admin');
  const invites = team.filter((m) => m.kind === 'invite');

  // invite: { email, confirmName? } — confirmName is set when the email belongs to a student
  const [invite, setInvite] = useState(null);
  const [removing, setRemoving] = useState(null); // admin to remove
  const [busy, setBusy] = useState(false);
  const [inviteError, setInviteError] = useState('');

  const showError = (what, err) => toast({ message: `Couldn't ${what}. ${err?.message || 'Please try again.'}`, tone: 'danger' });

  const submitInvite = async () => {
    const email = invite.email.trim();
    setBusy(true);
    setInviteError('');
    try {
      const { status, name } = await inviteAdmin(email, Boolean(invite.confirmName));
      if (status === 'needs_confirm') {
        setInvite({ email, confirmName: name });
        return;
      }
      if (status === 'already_admin') {
        setInviteError(`${name} is already an admin.`);
        return;
      }
      setInvite(null);
      toast({
        message:
          status === 'promoted' ? `${name} is now an admin` : `Invite saved. ${email} becomes an admin when they sign in with Google.`,
      });
    } catch (err) {
      setInviteError(err.message || 'Could not send the invite.');
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    const member = removing;
    setBusy(true);
    try {
      await removeAdmin(member.user_id);
      setRemoving(null);
      toast({ message: `${member.name} is no longer an admin`, tone: 'neutral' });
    } catch (err) {
      showError('remove the admin', err);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (member) => {
    try {
      await cancelInvite(member.email);
      toast({ message: `Invite for ${member.email} cancelled`, tone: 'neutral' });
    } catch (err) {
      showError('cancel the invite', err);
    }
  };

  if (error && !data) return <ErrorState error={error} onRetry={refetch} />;

  return (
    <>
      <div className="v2-team__head">
        <span className="v2-setting-row__hint">
          {admins.length} {admins.length === 1 ? 'admin' : 'admins'}
          {invites.length ? ` · ${invites.length} pending` : ''}
        </span>
        <Button
          size="sm"
          onClick={() => {
            setInvite({ email: '' });
            setInviteError('');
          }}
        >
          <LuUserPlus aria-hidden="true" /> Invite admin
        </Button>
      </div>

      {loading ? (
        <Skeleton height={180} />
      ) : (
        <ul className="v2-team">
          {admins.map((m) => (
            <li key={m.id} className="v2-team__row">
              <Avatar name={m.name} src={m.avatar} size={36} />
              <div className="v2-person__text">
                <span className="v2-person__name">
                  {m.name} {m.is_me && <span className="v2-pill v2-pill--neutral">You</span>}
                </span>
                <span className="v2-person__email">{m.email}</span>
              </div>
              <span className={`v2-pill v2-pill--success ${m.is_me ? 'v2-team__owner' : ''}`}>Admin</span>
              {!m.is_me && (
                <button
                  type="button"
                  className="v2-icon-btn v2-icon-btn--ghost v2-icon-btn--sm v2-team__remove"
                  aria-label={`Remove ${m.name} as admin`}
                  title="Remove as admin"
                  onClick={() => setRemoving(m)}
                >
                  <LuTrash2 />
                </button>
              )}
            </li>
          ))}
          {invites.map((m) => (
            <li key={m.id} className="v2-team__row">
              <Avatar name={m.email} size={36} />
              <div className="v2-person__text">
                <span className="v2-person__name">
                  {m.email} <span className="v2-pill v2-pill--warning">Invited</span>
                </span>
                <span className="v2-person__email">
                  {m.invited_by ? `By ${m.invited_by} · ` : ''}
                  {m.since ? relativeTime(m.since) : ''} · becomes admin on first sign-in
                </span>
              </div>
              <button
                type="button"
                className="v2-icon-btn v2-icon-btn--ghost v2-icon-btn--sm v2-team__remove"
                aria-label={`Cancel the invite for ${m.email}`}
                title="Cancel invite"
                onClick={() => revoke(m)}
              >
                <LuMailX />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="v2-settings__note">
        Admins can create and edit exams, monitor live, review attempts and change settings. A removed admin becomes a student. You
        can't remove yourself, and the workspace always keeps at least one admin.
      </p>

      <Modal
        open={Boolean(invite)}
        onClose={() => !busy && setInvite(null)}
        width={460}
        title={invite?.confirmName ? 'Make them an admin?' : 'Invite an admin'}
        description={
          invite?.confirmName
            ? `${invite.confirmName} (${invite.email}) already has a student account. Making them an admin gives them full access right away.`
            : 'They become an admin the first time they sign in with Google using this email. No email is sent yet, so let them know.'
        }
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setInvite(null)} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" onClick={submitInvite} disabled={busy || !invite || !EMAIL_RE.test(invite.email.trim())}>
              <LuUserPlus aria-hidden="true" /> {busy ? 'Saving…' : invite?.confirmName ? 'Make admin' : 'Invite'}
            </Button>
          </>
        }
      >
        {invite && !invite.confirmName && (
          <label className="v2-field">
            <span className="v2-field__label">Email</span>
            <input
              className="v2-input"
              type="email"
              placeholder="name@school.edu"
              value={invite.email}
              onChange={(e) => setInvite({ email: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && EMAIL_RE.test(invite.email.trim()) && submitInvite()}
            />
          </label>
        )}
        {inviteError && (
          <p className="v2-field__error" role="alert">
            {inviteError}
          </p>
        )}
      </Modal>

      <Modal
        open={Boolean(removing)}
        onClose={() => !busy && setRemoving(null)}
        width={420}
        title={`Remove ${removing?.name ?? ''} as admin?`}
        description="They become a student and lose access to the admin pages. You can invite them again later."
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setRemoving(null)} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" className="v2-btn--danger" onClick={confirmRemove} disabled={busy}>
              <LuTrash2 aria-hidden="true" /> {busy ? 'Removing…' : 'Remove admin'}
            </Button>
          </>
        }
      />
    </>
  );
}
