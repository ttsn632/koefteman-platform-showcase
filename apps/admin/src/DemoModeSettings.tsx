import Panel from './ui/Panel';
import Switch from './ui/Switch';
import Notice from './ui/Notice';
import EmptyState from './ui/EmptyState';
import type { DemoModeState } from './useDemoMode';

// Einstellungen -> Vorführ-Modus (docs/VORFUEHRMODUS.md): the owner switches it; admins see whether it is on. What it
// masks and what it leaves alone is said here, so nobody relies on it for paper or e-mails.
export default function DemoModeSettings({ demo }: { demo: DemoModeState }) {
  const { mode, saving, error, set } = demo;
  return <Panel className="settings-card" title="Vorführ-Modus"
    description="Für Videos und Vorführungen: Kundendaten werden auf allen Bildschirmen unkenntlich, solange der Modus an ist. Gespeichert wird nichts anders; aus heißt sofort wieder alles sichtbar.">
    {!mode ? <EmptyState compact title="Wird geladen …" /> : <>
      <Switch label="Vorführ-Modus an" checked={mode.enabled} disabled={!mode.canChange || saving}
        description={mode.canChange ? 'Gilt sofort für alle Geräte dieses Betriebs.' : 'Nur Inhaber schalten den Vorführ-Modus.'}
        onChange={e => void set(e.target.checked)} />
      <ul className="demo-mode-list">
        <li><b>Unkenntlich:</b> Namen („M***“), Telefonnummern („+49 *** ** 12“), E-Mail-Adressen, Straße und Hausnummer (PLZ nur grob), Bestellnotizen (eine Abholzeit bleibt) – in Bestellungen, Theke, Küche, Lieferungen, Suche, Kunden, Newsletter, Gewinnspiel, Prüfliste, Guthaben und in Antworten von Usta.</li>
        <li><b>Sichtbar:</b> Umsatz, Beträge, Artikel, Mengen, Zeiten, Status und alle Abläufe.</li>
        <li><b>Unverändert:</b> gedruckte Küchenbons, Fahrer-Bons und Belege, E-Mails an Kunden, die Kasse (HelloCash) und der Shop für die Kunden. Den Drucker also nicht filmen.</li>
      </ul>
    </>}
    {error && <Notice tone="danger">{error}</Notice>}
  </Panel>;
}
