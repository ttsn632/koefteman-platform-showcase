// The employment contract (Arbeitsvertrag) of a Personalbogen (docs/PERSONALBOGEN.md "Arbeitsvertrag"): the owner's
// template with the paragraphs § 1 to § 13 word for word, filled with the values of the record and the employer's
// details of the restaurant. Pure, no I/O and no personal data: the admin Worker answers POST /api/staff/contract with
// the values (decrypted there and logged as a view), the admin UI builds the document with contractDocument() and
// prints it in the browser ("Als PDF sichern"); nothing is stored on a server.
//
// Where the template prints a value bold (§ 1 to § 5), the document has a ContractPart { value }; a value
// the record or the restaurant lacks becomes { missing: label }, printed as a visible "fehlt" marker instead of an empty
// line. Only these sentences depend on the values, everything else is the template's text:
//   § 1  "besteht seit dem" (start today or earlier) or "beginnt am" (start in the future); "auf unbestimmte Zeit
//        geschlossen" or "bis zum … befristet" with the ordinary termination before the end (§ 15 Abs. 4 TzBfG);
//        "Eine Probezeit wird nicht vereinbart." or the agreed months with the two-week notice (§ 622 Abs. 3 BGB);
//   § 3  the readiness sentence only with the optional fields weekendWork, holidayWork and lateShiftUntil;
//   § 4  "ein monatliches Bruttogehalt" (Monatslohn) or "einen Bruttostundenlohn" (Stundenlohn);
//   § 5  the days of the working week ("Fünf-Tage-Woche").
import { FIELD_BY_NAME, todayIso, type StaffValues } from './staffModel';

// The fields the contract reads; the Worker decrypts and logs exactly these (plus the marker 'contract').
export const CONTRACT_FIELDS = ['firstName', 'lastName', 'street', 'postalCode', 'city', 'birthDate', 'startDate', 'fixedTermUntil', 'probationMonths',
  'jobTitle', 'workplace', 'weeklyHours', 'workDaysPerWeek', 'payType', 'payAmount', 'vacationDays', 'weekendWork', 'holidayWork', 'lateShiftUntil'] as const;

// The restaurant as employer (staff_employer_v1): name and address from Einstellungen → Betrieb, the owner's name from
// the contract page. null: not entered.
export type ContractEmployer = {
  name: string | null; ownerName: string | null; addressLine1: string | null; addressLine2: string | null; postalCode: string | null; city: string | null;
};
export const EMPLOYER_LABELS: Record<'name' | 'ownerName' | 'address' | 'postalCity' | 'city', string> = {
  name: 'Name des Betriebs', ownerName: 'Inhaber', address: 'Adresse des Betriebs', postalCity: 'PLZ und Ort des Betriebs', city: 'Ort des Betriebs',
};

export type ContractPart = string | { value: string } | { missing: string };
export type ContractLine = ContractPart[];
export type ContractSection = { title: string; text: ContractLine };
export type ContractDocument = {
  employer: ContractLine[];
  employee: ContractLine[];
  intro: string;
  sections: ContractSection[];
  place: ContractLine;
  employerSignature: ContractLine;
  employeeSignature: ContractLine;
  // The labels of everything that is missing, in the order of the document, each once.
  missing: string[];
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const numberOf = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const germanDate = (v: string) => `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}`;
const isoDate = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const decimal = (n: number) => String(n).replace('.', ',');
const euro = (n: number) => `${new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;
const DAY_WORDS: Record<number, string> = { 1: 'Ein', 2: 'Zwei', 3: 'Drei', 4: 'Vier', 5: 'Fünf', 6: 'Sechs', 7: 'Sieben' };
const label = (name: string) => FIELD_BY_NAME.get(name)?.label ?? name;

export function contractDocument(values: StaffValues, employer: ContractEmployer, today = todayIso()): ContractDocument {
  const missing: string[] = [];
  const lack = (name: string): ContractPart => { if (!missing.includes(name)) missing.push(name); return { missing: name }; };
  const field = (name: string, format: (v: string) => string = v => v): ContractPart => {
    const v = name === 'birthDate' || name === 'startDate' || name === 'fixedTermUntil' ? isoDate(values[name]) : str(values[name]);
    return v ? { value: format(v) } : lack(label(name));
  };
  const plain = (part: ContractPart): ContractPart => (typeof part === 'object' && 'value' in part ? part.value : part);

  // Parties
  const ownerName = str(employer.ownerName), businessName = str(employer.name), street = str(employer.addressLine1), street2 = str(employer.addressLine2);
  const place = [str(employer.postalCode), str(employer.city)].filter(Boolean).join(' ');
  const firstName = str(values.firstName), lastName = str(values.lastName);
  const employeeName: ContractPart = firstName || lastName ? { value: [firstName, lastName].filter(Boolean).join(' ') } : lack('Name des Arbeitnehmers');
  const employerLines: ContractLine[] = [
    [ownerName ? ownerName : lack(EMPLOYER_LABELS.ownerName)],
    [businessName ? businessName : lack(EMPLOYER_LABELS.name)],
    [street ? street : lack(EMPLOYER_LABELS.address)],
    ...(street2 ? [[street2]] : []),
    [str(employer.postalCode) && str(employer.city) ? place : lack(EMPLOYER_LABELS.postalCity)],
  ];
  const employeePlace = [str(values.postalCode), str(values.city)].filter(Boolean).join(' ');
  const employeeLines: ContractLine[] = [
    [plain(employeeName)],
    ['Anschrift: ', plain(field('street'))],
    [str(values.postalCode) && str(values.city) ? employeePlace : lack(`${label('postalCode')} und ${label('city')}`)],
    ['geboren am: ', plain(field('birthDate', germanDate))],
  ];

  // § 1 Beginn und Dauer
  const start = isoDate(values.startDate), end = isoDate(values.fixedTermUntil);
  const probation = numberOf(values.probationMonths);
  const s1: ContractLine = [
    start && start > today ? 'Das Arbeitsverhältnis beginnt am ' : 'Das Arbeitsverhältnis besteht seit dem ', field('startDate', germanDate),
    ...(end ? [' und ist bis zum ', { value: germanDate(end) }, ' befristet. Es kann auch vor Ablauf der Befristung nach § 11 ordentlich gekündigt werden.']
      : [' und ist auf unbestimmte Zeit geschlossen.']),
    ...(probation === 0 ? [' Eine Probezeit wird nicht vereinbart.'] : [
      probation === 1 ? ' Der erste ' : ' Die ersten ',
      probation === null ? lack(label('probationMonths')) : { value: probation === 1 ? 'Monat' : `${decimal(probation)} Monate` },
      probation === 1 ? ' gilt als Probezeit;' : ' gelten als Probezeit;',
      ' in dieser Zeit kann das Arbeitsverhältnis mit einer Frist von zwei Wochen gekündigt werden.',
    ]),
  ];

  // § 2 Tätigkeit und Arbeitsort
  const s2: ContractLine = [
    'Der Arbeitnehmer wird als ', field('jobTitle'), ' eingestellt. Zu seinen Aufgaben gehören insbesondere die Zubereitung von Speisen, der Verkauf und '
    + 'Service am Imbiss, die Kasse sowie Reinigungs- und Hygienearbeiten. Der Arbeitgeber kann ihm im Rahmen des Zumutbaren auch andere, gleichwertige '
    + 'Tätigkeiten übertragen. Arbeitsort ist ', plain(field('workplace')), '.',
  ];

  // § 3 Arbeitszeit
  const hours = numberOf(values.weeklyHours);
  const weekend = values.weekendWork === true, holiday = values.holidayWork === true;
  const late = str(values.lateShiftUntil);
  const ready: ContractLine = [];
  if (weekend || holiday) ready.push('an ', { value: weekend && holiday ? 'Wochenenden und Feiertagen' : weekend ? 'Wochenenden' : 'Feiertagen' });
  if (late) ready.push(...(ready.length ? [' sowie '] : []), 'in ', { value: `Spätschichten bis ${late} Uhr` });
  const s3: ContractLine = [
    'Die regelmäßige wöchentliche Arbeitszeit beträgt ', hours !== null ? { value: `${decimal(hours)} ${hours === 1 ? 'Stunde' : 'Stunden'}` } : lack(label('weeklyHours')),
    '. Lage und Verteilung der Arbeitszeit richten sich nach dem Dienstplan und können variieren.',
    ...(ready.length ? [' Der Arbeitnehmer erklärt sich bereit, im Rahmen des Dienstplans auch ', ...ready, ' zu arbeiten.'] : []),
    ' Die Pausen und Ruhezeiten richten sich nach dem Arbeitszeitgesetz. Überstunden sind auf Anordnung im betriebsüblichen Rahmen zu leisten und werden '
    + 'durch Freizeit ausgeglichen oder vergütet.',
  ];

  // § 4 Vergütung
  const pay = numberOf(values.payAmount), payType = str(values.payType);
  const s4: ContractLine = [
    ...(payType === 'stunde' ? ['Der Arbeitnehmer erhält einen Bruttostundenlohn von ']
      : payType === 'monat' ? ['Der Arbeitnehmer erhält ein monatliches Bruttogehalt von ']
      : ['Der Arbeitnehmer erhält ', lack(label('payType')), ' von ']),
    pay !== null ? { value: euro(pay) } : lack(label('payAmount')),
    '. Die Vergütung wird jeweils zum Monatsende fällig und auf ein vom Arbeitnehmer benanntes Konto überwiesen. Die Vergütung liegt über dem gesetzlichen '
    + 'Mindestlohn; dieser bleibt in jedem Fall gewahrt.',
  ];

  // § 5 Urlaub
  const vacation = numberOf(values.vacationDays), days = numberOf(values.workDaysPerWeek);
  const s5: ContractLine = [
    'Der Arbeitnehmer erhält einen jährlichen Erholungsurlaub von ',
    vacation !== null ? { value: `${decimal(vacation)} ${vacation === 1 ? 'Arbeitstag' : 'Arbeitstagen'}` } : lack(label('vacationDays')),
    ' bezogen auf eine ', days !== null ? `${DAY_WORDS[days] ?? decimal(days)}-Tage-Woche` : lack(label('workDaysPerWeek')),
    '. Im Eintritts- und Austrittsjahr besteht der Anspruch anteilig. Der Urlaub ist rechtzeitig zu beantragen und wird unter Berücksichtigung der '
    + 'betrieblichen Belange gewährt.',
  ];

  const city = str(employer.city);
  return {
    employer: employerLines,
    employee: employeeLines,
    intro: 'Zwischen den oben genannten Parteien wird folgender Arbeitsvertrag geschlossen:',
    sections: [
      { title: '§ 1 Beginn und Dauer', text: s1 },
      { title: '§ 2 Tätigkeit und Arbeitsort', text: s2 },
      { title: '§ 3 Arbeitszeit', text: s3 },
      { title: '§ 4 Vergütung', text: s4 },
      { title: '§ 5 Urlaub', text: s5 },
      ...FIXED_SECTIONS.map(([title, text]) => ({ title, text: [text] })),
    ],
    place: [city ? city : lack(EMPLOYER_LABELS.city), ', den '],
    employerSignature: [ownerName ? ownerName : lack(EMPLOYER_LABELS.ownerName), ' (Arbeitgeber)'],
    employeeSignature: [plain(employeeName), ' (Arbeitnehmer)'],
    missing,
  };
}

// § 6 to § 13: the template's text without any value.
export const FIXED_SECTIONS: readonly [string, string][] = [
  ['§ 6 Arbeitsverhinderung und Krankheit', 'Der Arbeitnehmer zeigt eine Arbeitsunfähigkeit und deren voraussichtliche Dauer unverzüglich an. Dauert sie länger '
    + 'als drei Kalendertage, ist spätestens am darauffolgenden Arbeitstag eine ärztliche Bescheinigung vorzulegen bzw. die elektronische '
    + 'Arbeitsunfähigkeitsbescheinigung abrufbar zu machen. Die Entgeltfortzahlung richtet sich nach dem Entgeltfortzahlungsgesetz.'],
  ['§ 7 Hygiene und Infektionsschutz', 'Der Arbeitnehmer verpflichtet sich, die Hygienevorschriften im Umgang mit Lebensmitteln einzuhalten. Er legt vor '
    + 'Aufnahme der Tätigkeit eine Bescheinigung nach § 43 Infektionsschutzgesetz vor und nimmt an der Erstbelehrung sowie den regelmäßigen '
    + 'Folgebelehrungen teil.'],
  ['§ 8 Arbeitserlaubnis', 'Der Arbeitnehmer versichert, zur Ausübung einer Beschäftigung in Deutschland berechtigt zu sein, und legt einen entsprechenden '
    + 'Nachweis (z. B. Aufenthaltstitel) vor. Änderungen oder ein Wegfall der Berechtigung sind dem Arbeitgeber unverzüglich mitzuteilen.'],
  ['§ 9 Verschwiegenheit und Datenschutz', 'Der Arbeitnehmer verpflichtet sich, über Betriebs- und Geschäftsgeheimnisse sowie über Daten von Kunden, auch '
    + 'nach Ende des Arbeitsverhältnisses, Stillschweigen zu bewahren und die Vorgaben zum Datenschutz einzuhalten.'],
  ['§ 10 Nebentätigkeit', 'Eine entgeltliche Nebentätigkeit ist dem Arbeitgeber vorher anzuzeigen. Sie darf nur abgelehnt werden, wenn berechtigte '
    + 'betriebliche Interessen entgegenstehen.'],
  ['§ 11 Kündigung', 'Für die Kündigung gelten die gesetzlichen Kündigungsfristen (§ 622 BGB). Eine Kündigung bedarf der Schriftform. Das Recht zur '
    + 'fristlosen Kündigung aus wichtigem Grund bleibt unberührt. Will der Arbeitnehmer geltend machen, dass eine Kündigung sozial ungerechtfertigt '
    + 'oder aus anderen Gründen unwirksam ist, muss er innerhalb von drei Wochen nach Zugang der schriftlichen Kündigung Klage beim Arbeitsgericht '
    + 'erheben (§ 4 Kündigungsschutzgesetz); andernfalls gilt die Kündigung als wirksam.'],
  ['§ 12 Ausschlussfristen', 'Ansprüche aus dem Arbeitsverhältnis verfallen, wenn sie nicht innerhalb von drei Monaten nach Fälligkeit in Textform '
    + 'gegenüber der anderen Vertragspartei geltend gemacht werden. Dies gilt nicht für Ansprüche auf den gesetzlichen Mindestlohn, für Ansprüche aus '
    + 'vorsätzlicher oder grob fahrlässiger Pflichtverletzung sowie für Ansprüche aus der Verletzung von Leben, Körper oder Gesundheit.'],
  ['§ 13 Schlussbestimmungen', 'Ein Tarifvertrag findet auf das Arbeitsverhältnis derzeit keine Anwendung. Änderungen und Ergänzungen dieses Vertrages '
    + 'bedürfen der Schriftform. Sollte eine Bestimmung unwirksam sein, bleibt die Wirksamkeit der übrigen Bestimmungen unberührt. Jede Partei erhält '
    + 'eine Ausfertigung dieses Vertrages.'],
];

// The plain text of a line (tests, accessibility): values as they are, missing values as "[fehlt: label]".
export const lineText = (line: ContractLine) => line.map(p => (typeof p === 'string' ? p : 'value' in p ? p.value : `[fehlt: ${p.missing}]`)).join('');

// The employer's details of the Worker's answer.
export function toEmployer(raw: unknown): ContractEmployer {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === 'string' && (r[k] as string).trim() ? (r[k] as string).trim() : null);
  return { name: s('name'), ownerName: s('ownerName'), addressLine1: s('addressLine1'), addressLine2: s('addressLine2'), postalCode: s('postalCode'), city: s('city') };
}
