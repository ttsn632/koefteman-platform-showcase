import { BriefingCard, BriefingSettingsPanel } from './OwnerBriefing';
import { CHEF_LABEL } from './ownerBriefingModel';
import type { View } from './roleModel';
import type { OwnerBriefing } from './useOwnerBriefing';
import Button from './ui/Button';
import { type IconName } from './ui/Icon';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import { useAgent } from './ui/AgentPanel';

// Chef-Chat (docs/CHEF_BRIEFING.md; owner, 02.12.2026: "Admin ODER Chef-Chat"): the owner's or admin's start page when
// they pick it. On top Usta's morning briefing of yesterday, quick ways into the admin, and Usta's chat beside it (the
// agent panel of this page, with new orders as cards like on Übersicht). Below the person's settings. Usta only reports
// and suggests; every step happens on its page.
const QUICK: ReadonlyArray<{ view: View; label: string; icon: IconName }> = [
  { view: 'overview', label: 'Übersicht', icon: 'overview' }, { view: 'orders', label: 'Bestellungen', icon: 'orders' },
  { view: 'haccp', label: 'Temperaturen', icon: 'haccp' }, { view: 'documents', label: 'Belege', icon: 'documents' },
  { view: 'statistics', label: 'Statistiken', icon: 'statistics' }, { view: 'staff', label: 'Personal', icon: 'staff' },
];

export default function ChefChat({ briefing, allowed, onNavigate, userEmail }:
  { briefing: OwnerBriefing; allowed: readonly View[]; onNavigate: (view: View) => void; userEmail?: string | null }) {
  const agent = useAgent();
  return <div className="chef-chat-page">
    <PageHeader title={CHEF_LABEL} description="Usta meldet sich jeden Morgen mit dem Briefing. Frag im Chat weiter."
      actions={agent.available && <Button icon="chat" onClick={agent.open}>Usta fragen</Button>} />
    <div className="chef-chat-columns">
      <BriefingCard state={briefing.briefing} allowed={allowed} onOpen={onNavigate} />
      <div className="chef-chat-side">
        <Panel className="panel-card chef-quick" title="Schnell zu">
          <div className="chef-quick-grid">{QUICK.filter(q => allowed.includes(q.view)).map(q =>
            <Button key={q.view} variant="secondary" size="sm" icon={q.icon} onClick={() => onNavigate(q.view)}>{q.label}</Button>)}</div>
        </Panel>
        <BriefingSettingsPanel briefing={briefing} userEmail={userEmail} />
      </div>
    </div>
  </div>;
}
