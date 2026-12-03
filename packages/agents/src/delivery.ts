// Usta in Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md, Stufe 4): answers questions about delivery ("Liefern
// wir nach 10119?", "Was kostet die Lieferung nach Nord?") and, for owner and admin, drafts a change as a card: a zone's
// name, fee, minimum order, on/off and postal codes (a code moves from its old zone), a new zone, delivery on/off, the
// wait times the shop shows, or removing a zone (accepted by the owner only). Delivery areas are postal-code lists:
// the admin has no radius and no map, so Usta says so and points to Einstellungen → Lieferung. "Bestätigen" runs
// usta_save_delivery_settings_v1 (the whole configuration through save_delivery_settings_v1 with source ai: the same
// validation as the admin) or usta_set_wait_times_v1 under the person's own login.
// What reaches the model: on/off, the zones with fee, minimum, on/off and postal codes, and the wait times. No order,
// no address, no customer, no id.
import type { AgentTool } from './model';
import {
  answerChangeQuestion, CHANGE_RULES, fail, int, isObj, modelText, money, parseEuro, plainInput, propose, shortList, text, uuid,
  type ChangeAccess, type ChangeAreaSpec, type ChangeProposal, type ChangeQuestion, type ChangeResult, type ChangeRow, type ChangeRun, type Obj,
} from './ustaChange';
import { USTA_ANSWER_FORMAT } from './answerFormat';

export interface Zone { ref: string; id: string; name: string; fee: number; minimum: number; active: boolean; sortOrder: number; codes: string[] }
export interface DeliveryData {
  enabled: boolean; zones: Zone[]; pickupMinutes: number | null; deliveryMinutes: number | null;
  // delivery_settings_snapshot as read: the card's "Vorher" (p_expected), compared as stored.
  snapshot: Obj;
}
// As the database normalises and checks a postal code (normalize_postal_code, save_delivery_settings_v1).
export const normalizePostalCode = (v: unknown) => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '';
export const POSTAL_CODE = /^[0-9A-Z]([0-9A-Z -]*[0-9A-Z])?$/;
export const MAX_ZONE_CODES = 1000;

export function deliveryOf(raw: unknown): DeliveryData {
  const r = isObj(raw) ? raw : {};
  const list = Array.isArray(r.zones) ? r.zones.filter(isObj) : [];
  const snapshot = { is_enabled: r.is_enabled === true, zones: list };
  const zones = list.flatMap(z => {
    const id = uuid(z.id);
    return id ? [{ id, name: text(z.name, 100) ?? '–', fee: int(z.delivery_fee_cents) ?? 0, minimum: int(z.minimum_order_cents) ?? 0, active: z.is_active !== false,
      sortOrder: int(z.sort_order) ?? 0, codes: (Array.isArray(z.postal_codes) ? z.postal_codes : []).filter((c): c is string => typeof c === 'string') }] : [];
  }).map((z, i) => ({ ref: `Z${i + 1}`, ...z }));
  return { enabled: r.is_enabled === true, zones, pickupMinutes: int(r.pickupMinutes), deliveryMinutes: int(r.deliveryMinutes), snapshot };
}

const minutesLabel = (m: number | null) => m === null ? 'nicht angegeben' : `ca. ${m} Min.`;
const codesLabel = (codes: string[]) => codes.length > 12 ? `${codes.slice(0, 12).join(', ')} … (${codes.length} PLZ)` : codes.join(', ') || 'keine';
function deliveryForModel(d: DeliveryData): Obj {
  return {
    lieferung: d.enabled ? 'an' : 'aus',
    liefergebiete: d.zones.map(z => ({ nr: z.ref, name: z.name, liefergebühr: money(z.fee), mindestbestellwert: money(z.minimum), aktiv: z.active,
      plz: z.codes.slice(0, 200), anzahlPlz: z.codes.length })),
    ...(d.zones.length ? {} : { hinweis: 'Noch kein Liefergebiet angelegt.' }),
    wartezeiten: { abholung: minutesLabel(d.pickupMinutes), lieferung: minutesLabel(d.deliveryMinutes) },
    art: 'Liefergebiete sind Listen von Postleitzahlen; einen Radius oder eine Karte gibt es nicht.',
  };
}

// ---------------------------------------------------------------------------------------------
// Prompt and tools
// ---------------------------------------------------------------------------------------------
export const DELIVERY_SYSTEM_PROMPT = [
  'Du bist Usta, der Assistent eines Gastronomiebetriebs, hier für das Liefergebiet: ob geliefert wird, die Liefergebiete mit Liefergebühr, Mindestbestellwert und Postleitzahlen, und die Wartezeiten, die der Shop zeigt. Du antwortest ausschließlich anhand der Ergebnisse deiner Werkzeuge.',
  'delivery_settings liest alles (Liefergebiete mit Nummer Z…). Ob an eine Postleitzahl geliefert wird, steht in den PLZ der aktiven Liefergebiete.',
  'Vorschlagen: propose_delivery_zone ändert ein Liefergebiet (zone = Z…) oder legt eines an (zone leer): Name, Gebühr, Mindestbestellwert, an/aus, PLZ hinzufügen oder entfernen (eine PLZ, die in einem anderen Gebiet steht, wechselt dorthin). propose_delivery_switch schaltet die Lieferung an oder aus. propose_wait_times ändert die Wartezeiten (Abholung, Lieferung, 1 bis 240 Minuten). propose_delivery_zone_delete entfernt ein Liefergebiet (annehmen kann nur der Inhaber). Pro Antwort nur ein Vorschlag zu den Liefergebieten (Gebiet, Schalter oder Entfernen), dazu höchstens einer zu den Wartezeiten.',
  'Liefergebiete sind Listen von Postleitzahlen. Einen Radius in Kilometern oder ein Gebiet auf der Karte gibt es im Admin nicht: sag das und biete an, die passenden PLZ einzutragen, oder verweise auf Einstellungen → Lieferung.',
  'Beträge in Euro wie 2,50.',
  CHANGE_RULES,
  USTA_ANSWER_FORMAT,
].join('\n');

const EMPTY_INPUT = { type: 'object', properties: {}, required: [], additionalProperties: false };
export const DELIVERY_SETTINGS_TOOL: AgentTool = {
  name: 'delivery_settings',
  description: 'Liest, ob geliefert wird, die Liefergebiete (Nummer Z…) mit Liefergebühr, Mindestbestellwert, an/aus und PLZ, und die Wartezeiten. Ändert nichts.',
  inputSchema: EMPTY_INPUT,
};
const KEEP = 'Leer: bleibt.';
export const PROPOSE_DELIVERY_ZONE_TOOL: AgentTool = {
  name: 'propose_delivery_zone',
  description: 'Schlägt eine Änderung an einem Liefergebiet Z… vor oder ein neues (zone leer) (als Karte; geändert wird erst nach „Bestätigen“). Nur Felder angeben, die sich ändern.',
  inputSchema: {
    type: 'object',
    properties: {
      zone: { type: 'string', description: 'Z… zum Ändern, leer für ein neues Liefergebiet.' },
      name: { type: 'string', description: `Name (bis 100 Zeichen). ${KEEP}` },
      fee: { type: 'string', description: `Liefergebühr in Euro, 0 für gratis. ${KEEP}` },
      minimum: { type: 'string', description: `Mindestbestellwert in Euro, 0 für keinen. ${KEEP}` },
      active: { type: 'string', enum: ['unchanged', 'on', 'off'], description: 'Liefergebiet an oder aus; unchanged: bleibt.' },
      addPostalCodes: { type: 'array', items: { type: 'string' }, description: 'PLZ, die dazukommen (leer: keine).' },
      removePostalCodes: { type: 'array', items: { type: 'string' }, description: 'PLZ, die wegfallen (leer: keine).' },
    },
    required: ['zone', 'name', 'fee', 'minimum', 'active', 'addPostalCodes', 'removePostalCodes'],
    additionalProperties: false,
  },
};
export const PROPOSE_DELIVERY_SWITCH_TOOL: AgentTool = {
  name: 'propose_delivery_switch',
  description: 'Schlägt vor, die Lieferung ein- oder auszuschalten (als Karte; erst nach „Bestätigen“).',
  inputSchema: { type: 'object', properties: { enabled: { type: 'boolean', description: 'true: Lieferung an; false: aus (nur Abholung).' } }, required: ['enabled'], additionalProperties: false },
};
export const PROPOSE_WAIT_TIMES_TOOL: AgentTool = {
  name: 'propose_wait_times',
  description: 'Schlägt neue Wartezeiten vor, die der Shop zeigt („Abholung ca. 15 Min.“, „Lieferung ca. 40 Min.“) (als Karte; erst nach „Bestätigen“).',
  inputSchema: {
    type: 'object',
    properties: {
      pickupMinutes: { type: 'string', description: `Abholung in Minuten (1 bis 240), „keine“ zum Ausblenden. ${KEEP}` },
      deliveryMinutes: { type: 'string', description: `Lieferung in Minuten (1 bis 240), „keine“ zum Ausblenden. ${KEEP}` },
    },
    required: ['pickupMinutes', 'deliveryMinutes'],
    additionalProperties: false,
  },
};
export const PROPOSE_DELIVERY_ZONE_DELETE_TOOL: AgentTool = {
  name: 'propose_delivery_zone_delete',
  description: 'Schlägt vor, ein Liefergebiet Z… ganz zu entfernen (als Karte; annehmen kann nur der Inhaber). Zum Pausieren lieber propose_delivery_zone mit active off.',
  inputSchema: { type: 'object', properties: { zone: { type: 'string', description: 'Z…' } }, required: ['zone'], additionalProperties: false },
};
export const DELIVERY_READ_TOOLS: readonly AgentTool[] = [DELIVERY_SETTINGS_TOOL];
export const DELIVERY_PROPOSE_TOOLS: readonly AgentTool[] = [PROPOSE_DELIVERY_ZONE_TOOL, PROPOSE_DELIVERY_SWITCH_TOOL, PROPOSE_WAIT_TIMES_TOOL, PROPOSE_DELIVERY_ZONE_DELETE_TOOL];
export const deliveryTools = (access: ChangeAccess): AgentTool[] => access === 'propose' ? [...DELIVERY_READ_TOOLS, ...DELIVERY_PROPOSE_TOOLS] : [...DELIVERY_READ_TOOLS];

// ---------------------------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------------------------
type ZoneDraft = { id: string | null; name: string; delivery_fee_cents: number; minimum_order_cents: number; is_active: boolean; postal_codes: string[] };
const draftOf = (z: Zone): ZoneDraft => ({ id: z.id, name: z.name, delivery_fee_cents: z.fee, minimum_order_cents: z.minimum, is_active: z.active, postal_codes: [...z.codes] });
const zoneFields = (z: ZoneDraft): Array<[string, string]> => [
  ['Name', z.name], ['Liefergebühr', money(z.delivery_fee_cents)], ['Mindestbestellwert', money(z.minimum_order_cents)], ['Status', z.is_active ? 'aktiv' : 'aus'],
];
const settingsCall = (data: DeliveryData, enabled: boolean, zones: ZoneDraft[]) => ({ fn: 'usta_save_delivery_settings_v1' as const,
  args: { p_settings: { is_enabled: enabled, zones }, p_expected: data.snapshot } });
const settingsCarded = (run: ChangeRun<DeliveryData>) => run.proposals.some(p => p.call.fn === 'usta_save_delivery_settings_v1');
const SETTINGS_ONCE = 'Pro Antwort nur ein Vorschlag zu den Liefergebieten. Fasse es in einem Vorschlag zusammen oder frag danach noch einmal.';
const codeList = (v: unknown) => (Array.isArray(v) ? v : []).map(normalizePostalCode).filter(Boolean);

function zoneDraft(input: Obj, data: DeliveryData, run: ChangeRun<DeliveryData>): ChangeProposal | string {
  if (settingsCarded(run)) return SETTINGS_ONCE;
  const ref = plainInput(input.zone).toUpperCase();
  const existing = ref ? data.zones.find(z => z.ref === ref) ?? null : null;
  if (ref && !existing) return 'Dieses Liefergebiet gibt es nicht. Nimm eine Nummer Z… aus delivery_settings.';
  const zones = data.zones.map(draftOf);
  const zone: ZoneDraft = existing ? zones[data.zones.indexOf(existing)] : { id: null, name: '', delivery_fee_cents: 0, minimum_order_cents: 0, is_active: true, postal_codes: [] };
  const before = existing ? draftOf(existing) : null;
  const name = modelText(run, input.name, 100);
  if (name === null) return 'Der Name ist zu lang (höchstens 100 Zeichen).';
  if (name) zone.name = name;
  if (!existing && !zone.name) return 'Ein neues Liefergebiet braucht einen name.';
  const fee = plainInput(input.fee), minimum = plainInput(input.minimum);
  if (fee) { const c = parseEuro(fee); if (c === null) return 'fee als Betrag in Euro, z. B. 2,50 (0 für gratis).'; zone.delivery_fee_cents = c; }
  if (minimum) { const c = parseEuro(minimum); if (c === null) return 'minimum als Betrag in Euro, z. B. 15 (0 für keinen).'; zone.minimum_order_cents = c; }
  if (input.active === 'on' || input.active === 'off') zone.is_active = input.active === 'on';
  const add = codeList(input.addPostalCodes), remove = codeList(input.removePostalCodes);
  const bad = [...add, ...remove].find(c => !POSTAL_CODE.test(c) || c.length > 16);
  if (bad) return `„${bad}“ ist keine gültige PLZ (Buchstaben, Ziffern, Leerzeichen und Bindestrich, höchstens 16 Zeichen).`;
  const rows: ChangeRow[] = [];
  const moved: string[] = [];
  for (const c of add) {
    if (zone.postal_codes.includes(c)) continue;
    const other = zones.find(z => z !== zone && z.postal_codes.includes(c));
    if (other) {
      other.postal_codes = other.postal_codes.filter(x => x !== c);
      if (other.is_active && !other.postal_codes.length) return `Die PLZ ${c} ist die letzte von „${other.name}“; ein aktives Liefergebiet braucht mindestens eine PLZ. Erst dieses Gebiet ausschalten oder entfernen.`;
      moved.push(`${c} aus „${other.name}“`);
    }
    zone.postal_codes.push(c);
  }
  const missing = remove.filter(c => !zone.postal_codes.includes(c));
  if (missing.length) return `Nicht in diesem Liefergebiet: ${missing.join(', ')}.`;
  zone.postal_codes = zone.postal_codes.filter(c => !remove.includes(c));
  if (zone.postal_codes.length > MAX_ZONE_CODES) return `Höchstens ${MAX_ZONE_CODES} PLZ je Liefergebiet.`;
  if (zone.is_active && !zone.postal_codes.length) return 'Ein aktives Liefergebiet braucht mindestens eine PLZ.';
  if (data.enabled && !zones.concat(existing ? [] : [zone]).some(z => z.is_active)) return 'Dann wäre kein Liefergebiet mehr aktiv, aber die Lieferung an. Schlag dafür vor, die Lieferung auszuschalten.';
  const b = before ? zoneFields(before) : null;
  zoneFields(zone).forEach(([label, value], i) => { if (!b) rows.push({ label, before: '–', after: value }); else if (b[i][1] !== value) rows.push({ label, before: b[i][1], after: value }); });
  const added = add.filter(c => !before?.postal_codes.includes(c)), removed = remove.filter(c => before?.postal_codes.includes(c));
  if (added.length || removed.length || !before) rows.push({ label: 'PLZ', before: before ? codesLabel(before.postal_codes) : '–',
    after: `${codesLabel(zone.postal_codes)}${added.length ? ` (neu: ${shortList(added, 6)})` : ''}${removed.length ? ` (weg: ${shortList(removed, 6)})` : ''}` });
  if (moved.length) rows.push({ label: 'Wechselt hierher', before: shortList(moved, 3), after: zone.name });
  if (existing && !rows.length) return 'So ist das Liefergebiet schon eingestellt. Nichts zu ändern.';
  const all = existing ? zones : [...zones, zone];
  return { area: 'delivery', kind: 'delivery.settings', title: existing ? 'Liefergebiet ändern' : 'Neues Liefergebiet', subject: zone.name, rows,
    call: settingsCall(data, data.enabled, all) };
}

function switchDraft(input: Obj, data: DeliveryData, run: ChangeRun<DeliveryData>): ChangeProposal | string {
  if (settingsCarded(run)) return SETTINGS_ONCE;
  if (typeof input.enabled !== 'boolean') return 'enabled: true oder false.';
  if (input.enabled === data.enabled) return input.enabled ? 'Die Lieferung ist schon an.' : 'Die Lieferung ist schon aus.';
  if (input.enabled && !data.zones.some(z => z.active && z.codes.length)) return 'Ohne aktives Liefergebiet mit PLZ kann die Lieferung nicht an. Schlag zuerst ein Liefergebiet vor.';
  return { area: 'delivery', kind: 'delivery.settings', title: input.enabled ? 'Lieferung einschalten' : 'Lieferung ausschalten', subject: 'Lieferung',
    rows: [{ label: 'Lieferung', before: data.enabled ? 'an' : 'aus', after: input.enabled ? 'an' : 'aus (nur Abholung)' }],
    call: settingsCall(data, input.enabled, data.zones.map(draftOf)) };
}

function deleteDraft(input: Obj, data: DeliveryData, run: ChangeRun<DeliveryData>): ChangeProposal | string {
  if (settingsCarded(run)) return SETTINGS_ONCE;
  const z = data.zones.find(x => x.ref === plainInput(input.zone).toUpperCase());
  if (!z) return 'Dieses Liefergebiet gibt es nicht. Nimm eine Nummer Z… aus delivery_settings.';
  const rest = data.zones.filter(x => x !== z);
  if (data.enabled && !rest.some(x => x.active)) return 'Das ist das letzte aktive Liefergebiet. Schlag stattdessen vor, die Lieferung auszuschalten.';
  return { area: 'delivery', kind: 'delivery.zone.delete', title: 'Liefergebiet entfernen', subject: z.name,
    rows: [{ label: z.name, before: `${money(z.fee)} · ab ${money(z.minimum)} · ${codesLabel(z.codes)}`, after: 'entfernt (diese PLZ bekommen keine Lieferung mehr)' }],
    call: settingsCall(data, data.enabled, rest.map(draftOf)) };
}

function waitDraft(input: Obj, data: DeliveryData, run: ChangeRun<DeliveryData>): ChangeProposal | string {
  if (run.proposals.some(p => p.kind === 'delivery.wait_times')) return 'Für die Wartezeiten gibt es in dieser Antwort schon einen Vorschlag.';
  const next = { pickup: data.pickupMinutes, delivery: data.deliveryMinutes };
  for (const [key, field] of [['pickupMinutes', 'pickup'], ['deliveryMinutes', 'delivery']] as const) {
    const v = plainInput(input[key]);
    if (!v) continue;
    if (/^(keine?|leer|-|–|ausblenden)$/i.test(v)) { next[field] = null; continue; }
    const n = /^\d{1,3}$/.test(v.replace(/\s*min(uten|\.)?$/i, '')) ? Number(v.replace(/\s*min(uten|\.)?$/i, '')) : null;
    if (n === null || n < 1 || n > 240) return `${key}: 1 bis 240 Minuten oder „keine“.`;
    next[field] = n;
  }
  const rows: ChangeRow[] = [];
  if (next.pickup !== data.pickupMinutes) rows.push({ label: 'Abholung', before: minutesLabel(data.pickupMinutes), after: minutesLabel(next.pickup) });
  if (next.delivery !== data.deliveryMinutes) rows.push({ label: 'Lieferung', before: minutesLabel(data.deliveryMinutes), after: minutesLabel(next.delivery) });
  if (!rows.length) return 'So sind die Wartezeiten schon eingestellt. Nichts zu ändern.';
  return { area: 'delivery', kind: 'delivery.wait_times', title: 'Wartezeiten ändern', subject: 'Wartezeiten im Shop', rows,
    call: { fn: 'usta_set_wait_times_v1', args: { p_pickup: next.pickup, p_delivery: next.delivery,
      p_expected: { pickupMinutes: data.pickupMinutes, deliveryMinutes: data.deliveryMinutes } } } };
}

export const DELIVERY_SPEC: ChangeAreaSpec<DeliveryData> = {
  area: 'delivery',
  system: DELIVERY_SYSTEM_PROMPT,
  tools: deliveryTools,
  proposeTools: DELIVERY_PROPOSE_TOOLS.map(t => t.name),
  parse: raw => deliveryOf(raw),
  outOfCalls: 'Dafür müsste ich mehr nachlesen, als ich pro Frage darf. Bitte frag enger, z. B. nach einem Liefergebiet.',
  async runTool(call, run, input) {
    const data = await run.data();
    if (call.name === DELIVERY_SETTINGS_TOOL.name) return deliveryForModel(data);
    const draft = call.name === PROPOSE_DELIVERY_ZONE_TOOL.name ? zoneDraft(input, data, run)
      : call.name === PROPOSE_DELIVERY_SWITCH_TOOL.name ? switchDraft(input, data, run)
      : call.name === PROPOSE_WAIT_TIMES_TOOL.name ? waitDraft(input, data, run)
      : call.name === PROPOSE_DELIVERY_ZONE_DELETE_TOOL.name ? deleteDraft(input, data, run) : 'Dieses Werkzeug gibt es nicht.';
    return typeof draft === 'string' ? fail(draft) : propose(run, draft);
  },
};

export const answerDeliveryQuestion = (options: ChangeQuestion): Promise<ChangeResult> => answerChangeQuestion(DELIVERY_SPEC, options);
