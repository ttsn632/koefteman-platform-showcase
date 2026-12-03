import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useCommandIntent } from './commandIntent';
import { supabase } from './main';
import {
  ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, assignableRoles, canChangeMember, canManageInvitation, describeAuditEvent,
  inviteTeamMember, listInvitations, listTeam, removeTeamMember, resendInvitation, revokeInvitation, setTeamMemberRole,
  type AdminAuditEvent, type Role, type TeamInvitation, type TeamMember,
} from './roleModel';
import { userInitials } from './sidebarModel';
import PageHeader from './ui/PageHeader';
import DataTable from './ui/DataTable';
import Panel from './ui/Panel';
import ListRow from './ui/ListRow';
import Button from './ui/Button';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import Field, { Select } from './ui/Field';

const day = (v: string) => new Date(v).toLocaleDateString('de-DE');

// "Team" (v2): owners and admins invite people, change roles and remove members. Every change goes through the
// audited team interfaces, the same ones an AI or API client uses with a member token. An invited person
// becomes a member only after accepting the e-mailed link (docs/security/ADMIN_AUTHORIZATION.md).
// Layout: page head with "Einladen" (opens the invitation dialog), the members as a table, open invitations and the
// log below it, the roles in the side column.
export default function TeamSettings({ tenantId, role, readOnly }: { tenantId: string; role: Role; readOnly: boolean }) {
  const db = supabase as any;
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [invitations, setInvitations] = useState<TeamInvitation[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  // Kasse by default: a new employee signs in with his own account in the role Kasse (docs/PERSONALBOGEN.md).
  const [inviteRole, setInviteRole] = useState<Role>('cashier');
  const [inviteError, setInviteError] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [inviteMessage, setInviteMessage] = useState('');
  const [events, setEvents] = useState<AdminAuditEvent[]>([]);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!db) return;
    const [team, open, audit] = await Promise.all([
      listTeam(db, tenantId),
      listInvitations(db, tenantId),
      db.from('tenant_admin_audit_events').select('id,created_at,actor_role,source,action,target,previous,next')
        .eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(10),
    ]);
    if (team.error) setMessage(team.error);
    else setMembers(team.members ?? []);
    if (open.error) setInviteMessage(open.error);
    else setInvitations(open.invitations ?? []);
    setEvents(audit.data ?? []);
  }, [db, tenantId]);

  useEffect(() => { void load(); }, [load]);

  async function apply(change: Promise<{ members: TeamMember[] | null; error: string | null }>, done: string, leavesTeam = false) {
    setSaving(true);
    setMessage('');
    const result = await change;
    if (result.error) setMessage(result.error);
    else if (leavesTeam) {
      window.location.reload();
      return;
    } else {
      setMessage(done);
      await load();
    }
    setSaving(false);
  }

  async function accessToken() {
    return (await db.auth.getSession()).data.session?.access_token as string | undefined;
  }

  // Create and resend: the server mails the link. The answer is the same whether or not the address has an account.
  // Returns whether the mail went out; a sent mail shows its result line under the open invitations, a failure goes to `failed`.
  async function send(change: (token: string) => ReturnType<typeof inviteTeamMember>, done: (email: string) => string, failed: (error: string) => void) {
    setSaving(true);
    setInviteMessage('');
    const token = await accessToken();
    const result = token ? await change(token) : { invitation: null, sent: false, error: 'Bitte melde dich erneut an.' };
    const sent = Boolean(result.sent && result.invitation);
    if (sent) setInviteMessage(done(result.invitation!.email));
    else failed(result.error ?? '');
    await load();
    setSaving(false);
    return sent;
  }

  async function invite(e: FormEvent) {
    e.preventDefault();
    setInviteError('');
    const sent = await send(token => inviteTeamMember(token, tenantId, inviteEmail.trim(), inviteRole), email => `Einladung an ${email} verschickt.`,
      error => setInviteError(error || 'Einladung konnte nicht verschickt werden.'));
    if (sent) { setInviteEmail(''); setInviteOpen(false); }
  }

  async function revoke(invitationId: string) {
    setConfirmRevoke(null);
    setSaving(true);
    setInviteMessage('');
    const result = await revokeInvitation(db, tenantId, invitationId);
    setInviteMessage(result.error ?? 'Einladung widerrufen.');
    await load();
    setSaving(false);
  }

  const roles = assignableRoles(role);
  const editable = !readOnly && roles.length > 0;
  const openInvite = () => { setInviteError(''); if (!roles.includes(inviteRole)) setInviteRole(roles[roles.length - 1]); setInviteOpen(true); };
  // ⌘K "Teammitglied einladen": opens the invitation dialog, whose e-mail field takes the focus.
  useCommandIntent('inviteMember', openInvite, { ready: editable });
  return <div className="settings-page team-page">
    <PageHeader title="Team" description="Wer in diesem Betrieb was darf. Änderungen werden protokolliert."
      actions={editable && <Button icon="invite" onClick={openInvite}>Einladen</Button>} />
    {readOnly && <Notice tone="warn">Dieser Betrieb ist gesperrt. Das Team kann nur angesehen werden.</Notice>}
    <div className="page-split page-split-narrow team-layout">
      <div className="page-stack">
        <DataTable className="team-table" foot={message ? <span role="status">{message}</span> : <span>{members.length === 1 ? '1 Mitglied' : `${members.length} Mitglieder`}</span>}>
          <table className="tbl tbl-stack">
            <thead><tr><th>Mitglied</th><th>Rolle</th><th>Seit</th><th className="w0"><span className="sr-only">Aktionen</span></th></tr></thead>
            <tbody>{members.map(member => {
              const changeable = editable && canChangeMember(role, member);
              const name = member.email ?? member.userId;
              return <tr key={member.userId}>
                <td><div className="team-member">
                  <span className="avatar avatar-lg" aria-hidden="true">{userInitials(member.email)}</span>
                  <div className="team-member-text"><span className="strong">{name}</span>{member.isSelf && <StatusBadge tone="neutral">du</StatusBadge>}</div>
                </div></td>
                <td className="m-inline"><Select aria-label={`Rolle von ${name}`} className="team-role" value={member.role} disabled={!changeable || saving}
                  onChange={e => {
                    const next = e.target.value as Role;
                    void apply(setTeamMemberRole(db, tenantId, member.userId, next), 'Rolle geändert.',
                      member.isSelf && next !== 'owner' && next !== 'admin');
                  }}>
                  {ROLES.map(r => <option key={r} value={r} disabled={!roles.includes(r)}>{ROLE_LABELS[r]}</option>)}
                </Select></td>
                <td className="m-inline">seit {day(member.createdAt)}</td>
                <td>{changeable && (confirmRemove === member.userId
                  ? <div className="team-confirm">
                      <Button size="sm" variant="danger" disabled={saving}
                        onClick={() => { setConfirmRemove(null); void apply(removeTeamMember(db, tenantId, member.userId), 'Entfernt.', member.isSelf); }}>Entfernen bestätigen</Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(null)}>Abbrechen</Button>
                    </div>
                  : <div className="acts"><button type="button" className="icon-btn" aria-label={`${name} entfernen`} title="Entfernen" disabled={saving}
                      onClick={() => setConfirmRemove(member.userId)}><Icon name="trash" /></button></div>)}</td>
              </tr>;
            })}</tbody>
          </table>
        </DataTable>
        {(editable || invitations.length > 0) && <Panel className="panel-card team-invitations" title="Offene Einladungen"
          description="Die Person gehört erst zum Team, wenn sie den Link in der E-Mail annimmt. Der Link gilt 7 Tage.">
          {invitations.map(invitation => {
            const manageable = !readOnly && canManageInvitation(role, invitation);
            return <ListRow key={invitation.id} title={invitation.email}
              meta={`${ROLE_LABELS[invitation.role]} · ${invitation.expired ? 'abgelaufen' : `gültig bis ${day(invitation.expiresAt)}`}`}
              trailing={manageable && (confirmRevoke === invitation.id
                ? <><Button size="sm" variant="danger" disabled={saving} onClick={() => void revoke(invitation.id)}>Widerrufen bestätigen</Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirmRevoke(null)}>Abbrechen</Button></>
                : <><Button size="sm" variant="ghost" disabled={saving}
                      onClick={() => void send(token => resendInvitation(token, tenantId, invitation.id), email => `Neuer Link an ${email} verschickt.`, setInviteMessage)}>Erneut senden</Button>
                    <Button size="sm" variant="ghost" disabled={saving} onClick={() => setConfirmRevoke(invitation.id)}>Widerrufen</Button></>)} />;
          })}
          {!invitations.length && <p className="panel-body team-empty">Keine offenen Einladungen.</p>}
          {inviteMessage && <p className="panel-body team-result" role="status">{inviteMessage}</p>}
        </Panel>}
        {events.length > 0 && <Panel className="panel-card" title="Protokoll">
          <ul className="team-log">
            {events.map(event => <li key={event.id}><span>{describeAuditEvent(event)}</span><time dateTime={event.created_at}>{new Date(event.created_at).toLocaleString('de-DE')}</time></li>)}
          </ul>
        </Panel>}
      </div>
      <Panel className="panel-card" title="Rollen">
        <dl className="team-roles">{ROLES.map(r => <div key={r}><dt>{ROLE_LABELS[r]}</dt><dd>{ROLE_DESCRIPTIONS[r]}</dd></div>)}</dl>
      </Panel>
    </div>
    <Sheet open={inviteOpen} onClose={() => setInviteOpen(false)} title="Teammitglied einladen" onSubmit={e => void invite(e)}
      dirty={inviteEmail.trim() !== ''} error={inviteError || undefined} note="Der Link gilt 7 Tage."
      footer={close => <>
        <Button variant="secondary" onClick={close}>Abbrechen</Button>
        <Button type="submit" icon="send" busy={saving}>Einladung senden</Button>
      </>}>
      <div className="team-invite">
        <Field label="E-Mail">{id => <input id={id} type="email" required maxLength={254} autoFocus placeholder="name@beispiel.de" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} />}</Field>
        <fieldset className="radio-cards">
          <legend className="field-label">Rolle</legend>
          {roles.map(r => <label className="radio-card" key={r}>
            <input type="radio" name="invite-role" value={r} checked={inviteRole === r} onChange={() => setInviteRole(r)} />
            <span className="radio-card-text"><b>{ROLE_LABELS[r]}</b><span>{ROLE_DESCRIPTIONS[r]}</span></span>
          </label>)}
        </fieldset>
        <p className="team-invite-hint">Die Person gehört erst zum Team, wenn sie annimmt.</p>
      </div>
    </Sheet>
  </div>;
}
