import { useState } from 'react';
import {
  BRIEFING_FOOTER, BRIEFING_PRIVACY, BRIEFING_TITLE, SEND_HOURS, attentionCount, briefingHeadline, briefingItems, dayLabel, lastRunText,
  type BriefingItem, type BriefingSettings,
} from './ownerBriefingModel';
import type { View } from './roleModel';
import type { BriefingState, OwnerBriefing } from './useOwnerBriefing';
import { AgentAvatar } from './ui/AgentMessages';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import Icon from './ui/Icon';
import Panel from './ui/Panel';
import Segmented from './ui/Segmented';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';

// The Chef-Briefing in the admin (docs/CHEF_BRIEFING.md): the list of its lines (each with "Öffnen" into the page where a
// person acts, only pages the role may open), as a card (Chef-Chat, Übersicht) and as Usta's first message of the day in
// the chat; and the person's settings (start page, e-mail, the restaurant's hour). Usta only reports: nothing here
// changes anything but the settings.
const TONE_MARK: Record<BriefingItem['tone'], string> = { ok: 'ok', info: 'info', warn: 'warn', danger: 'danger' };

function BriefingList({ items, allowed, onOpen, compact = false }: { items: BriefingItem[]; allowed: readonly View[]; onOpen: (view: View) => void; compact?: boolean }) {
  return <ul className={`briefing-list${compact ? ' briefing-list-compact' : ''}`} aria-label={BRIEFING_TITLE}>
    {items.map(item => <li key={item.id} className="briefing-row">
      <i className={`todo-mark todo-mark-${TONE_MARK[item.tone]}`} aria-hidden="true" />
      <div className="briefing-body"><span className="briefing-title">{item.title}</span>{item.detail && <span className="briefing-detail">{item.detail}</span>}</div>
      {item.view && allowed.includes(item.view) && <Button size="sm" variant="ghost" aria-label={`Öffnen: ${item.title}`} onClick={() => onOpen(item.view!)}>Öffnen</Button>}
    </li>)}
  </ul>;
}

// The card: the headline, the lines, and the rule line under it.
export function BriefingCard({ state, allowed, onOpen, onOpenChat, compact = false }:
  { state: BriefingState; allowed: readonly View[]; onOpen: (view: View) => void; onOpenChat?: () => void; compact?: boolean }) {
  const facts = state && 'facts' in state ? state.facts : null;
  const items = facts ? briefingItems(facts) : [];
  const open = attentionCount(items);
  return <Panel className="panel-card agent-briefing owner-briefing" title={<><Icon name="sparkles" size={16} />{BRIEFING_TITLE}</>}
    description={facts ? dayLabel(facts.day) : undefined}
    actions={facts && <StatusBadge tone={open ? 'warn' : 'ok'} dot>{open ? `${open} offen` : 'Alles gut'}</StatusBadge>}>
    <div className="panel-body">
      {!state ? <EmptyState compact title="Wird geladen …" />
        : 'error' in state ? <p>{state.error}</p>
        : <><p className="briefing-headline">{briefingHeadline(state.facts)}</p>
          <BriefingList items={compact ? items.slice(0, 5) : items} allowed={allowed} onOpen={onOpen} compact={compact} />
          {compact && items.length > 5 && <p className="briefing-more">{items.length - 5} weitere Punkte im Chef-Chat</p>}
          {!compact && <p className="briefing-foot">{BRIEFING_FOOTER} {BRIEFING_PRIVACY}</p>}</>}
      {onOpenChat && <Button variant="secondary" size="sm" icon="chat" onClick={onOpenChat}>Chef-Chat öffnen</Button>}
    </div>
  </Panel>;
}

// Usta's first message of the day in the chat (pinned above the conversation of Übersicht and Chef-Chat).
export function BriefingMessage({ state, allowed, onOpen }: { state: BriefingState; allowed: readonly View[]; onOpen: (view: View) => void }) {
  if (!state || !('facts' in state)) return null;
  return <div className="agent-msg agent-msg-agent briefing-message" role="article" aria-label={`${BRIEFING_TITLE} ${dayLabel(state.facts.day)}`}>
    <AgentAvatar size="sm" />
    <div className="briefing-bubble">
      <small className="briefing-meta">{BRIEFING_TITLE} · {dayLabel(state.facts.day)}</small>
      <p className="briefing-headline">{briefingHeadline(state.facts)}</p>
      <BriefingList items={briefingItems(state.facts)} allowed={allowed} onOpen={onOpen} compact />
    </div>
  </div>;
}

// Start page, the e-mail to the person's login address and the restaurant's hour. Saved at once.
export function BriefingSettingsPanel({ briefing, userEmail }: { briefing: OwnerBriefing; userEmail?: string | null }) {
  const settings: BriefingSettings | null = briefing.settings;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  if (!settings?.available) return null;
  const save = async (patch: Parameters<OwnerBriefing['save']>[0], done: string) => {
    setBusy(true); setMessage(null);
    const error = await briefing.save(patch);
    setMessage(error ? { tone: 'danger', text: error } : { tone: 'ok', text: done });
    setBusy(false);
  };
  const run = lastRunText(settings.lastRun);
  return <Panel className="panel-card briefing-settings" title="Einstellungen" description="Gilt für dich; die Uhrzeit für alle Inhaber und Admins des Betriebs.">
    <div className="panel-body briefing-settings-body">
      <div className="briefing-setting"><span className="briefing-setting-label">Startseite im Admin</span>
        <Segmented label="Startseite im Admin" value={settings.startPage} onChange={v => void save({ startPage: v }, v === 'chef' ? 'Der Admin startet jetzt im Chef-Chat.' : 'Der Admin startet wieder klassisch.')}
          options={[{ value: 'admin', label: 'Admin' }, { value: 'chef', label: 'Chef-Chat' }]} /></div>
      <Switch label="Briefing jeden Morgen per E-Mail" disabled={busy} checked={settings.briefingEmail}
        description={userEmail ? `an ${userEmail} · nur Zahlen, keine Kundendaten` : 'an deine Anmelde-Adresse · nur Zahlen, keine Kundendaten'}
        onChange={e => void save({ briefingEmail: e.currentTarget.checked }, e.currentTarget.checked ? 'Das Briefing kommt ab morgen früh per E-Mail.' : 'Kein Briefing mehr per E-Mail.')} />
      <Field label="Uhrzeit der E-Mail" hint="Zeitzone des Betriebs. Das Briefing berichtet über den Vortag.">
        {(id, describedBy) => <Select id={id} aria-describedby={describedBy} value={String(settings.sendHour)} disabled={busy}
          onChange={e => void save({ sendHour: Number(e.currentTarget.value) }, 'Uhrzeit gespeichert.')}>
          {SEND_HOURS.map(h => <option key={h} value={h}>{`${h}:00 Uhr`}</option>)}
        </Select>}
      </Field>
      {run && <p className="overview-caption">{run}</p>}
      {message && <p className={`briefing-message-line briefing-message-${message.tone}`} role={message.tone === 'danger' ? 'alert' : 'status'}>{message.text}</p>}
    </div>
  </Panel>;
}
