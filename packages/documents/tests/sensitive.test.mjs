// The rule for sensitive letters (src/sensitive.ts): subjects and file names that point at health, religion, union or
// criminal matters, or payroll, keep a document away from the AI; ordinary invoices do not match.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {looksSensitive}=await load('sensitive.ts');

test('sensitive subjects and file names match, also with umlauts, ß and separators',()=>{
 for(const text of ['Krankmeldung Herr M.','AU-Bescheinigung.pdf','Scan_AU_Bescheinigung_0001.pdf','Ihre Krankenkasse informiert','AOK Beitragsbescheid',
  'Bußgeldbescheid Az 123','Strafbefehl','Lohnabrechnung Oktober 2026.pdf','Gehaltsabrechnung','Kirchensteuer','Schreiben der Berufsgenossenschaft',
  'Anhörungsbogen','Lohnpfändung','Ärztliches Attest','Fwd: Polizei Vorladung','Gewerkschaft ver.di',
  'Zahnarztrechnung.pdf','Betriebskrankenkasse Bescheid','Monatslohnabrechnung.pdf','Hausarzt Brief','Zahnärztliche Behandlung.pdf','Betriebsärztliche Untersuchung','Fachärztin Brief','Zahnärztin Rechnung','ELStAM Änderungsliste','Ärztliche Bescheinigung.pdf'.normalize('NFD'),
  'Arbeitsunfähigkeit.pdf'.normalize('NFD'),'Bußgeldbescheid'.normalize('NFD'),'Anhörungsbogen'.normalize('NFD')])assert.equal(looksSensitive(text),true,text);
 assert.equal(looksSensitive('Rechnung 4711','Krankmeldung.pdf'),true,'any of the texts');
});

test('ordinary invoices, receipts and letters do not match; empty input does not match',()=>{
 for(const text of ['Rechnung 4711 Metro','Fwd: Ihre Stromrechnung','Kassenbon.jpg','Lieferschein Getränke','Mahnung','Gutschrift Lieferando','Scan_0001.pdf',
  'Frankfurter Allgemeine Abo','Darstellung Angebot','Bankkonto Kontoauszug',
  'Schwarztee Großhandel','Bau Bescheinigung','Artikelstammdaten Metro.pdf','Lieferantenartikelstamm','Hotelstammgast','Kontoauszug geschwärzt','Kakao Lieferung','Sandkasten Spielplatz','Pfandbon Leergut'])assert.equal(looksSensitive(text),false,text);
 assert.equal(looksSensitive(),false);
 assert.equal(looksSensitive(null,undefined,'  '),false);
});
