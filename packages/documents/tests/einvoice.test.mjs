// E-invoices as data (src/einvoice.ts): XRechnung UBL and ZUGFeRD/Factur-X CII fields become suggestions without AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {parseEInvoice}=await load('einvoice.ts');
const UBL=`<?xml version="1.0" encoding="UTF-8"?>
<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:cac" xmlns:cbc="urn:cbc">
 <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
 <cbc:ID>RE-2026-0815</cbc:ID>
 <cbc:IssueDate>2026-10-02</cbc:IssueDate>
 <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
 <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>Getränke Kurz</cbc:Name></cac:PartyName>
  <cac:PartyLegalEntity><cbc:RegistrationName>Getränke Kurz &amp; Söhne GmbH</cbc:RegistrationName><cbc:ID>HRB 1</cbc:ID></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
 <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">47.50</cbc:TaxAmount>
  <cac:TaxSubtotal><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal>
  <cac:TaxSubtotal><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>7.00</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
 <cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount currencyID="EUR">250.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">297.50</cbc:TaxInclusiveAmount>
  <cbc:PayableAmount currencyID="EUR">297.50</cbc:PayableAmount></cac:LegalMonetaryTotal>
 <cac:InvoiceLine><cbc:ID>1</cbc:ID></cac:InvoiceLine>
</ubl:Invoice>`;
const CII=`<?xml version="1.0"?><rsm:CrossIndustryInvoice xmlns:rsm="r" xmlns:ram="a" xmlns:udt="u">
 <rsm:ExchangedDocument><ram:ID>G-77</ram:ID><ram:TypeCode>381</ram:TypeCode><ram:IssueDateTime><udt:DateTimeString format="102">20260930</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
 <rsm:SupplyChainTradeTransaction><ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Stadtwerke Beispiel</ram:Name></ram:SellerTradeParty></ram:ApplicableHeaderTradeAgreement>
 <ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
  <ram:ApplicableTradeTax><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>
  <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:TaxBasisTotalAmount>-100.00</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">-19.00</ram:TaxTotalAmount>
  <ram:GrandTotalAmount>-119.00</ram:GrandTotalAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

test('XRechnung UBL: supplier (legal name), number, date, currency, totals, VAT and rates',()=>{
 assert.deepEqual(parseEInvoice(UBL),{provider:'einvoice',confidence:1,supplierName:'Getränke Kurz & Söhne GmbH',invoiceNumber:'RE-2026-0815',
  documentDate:'2026-10-02',currency:'EUR',totalCents:29750,netCents:25000,vatCents:4750,vatRates:[19,7],documentType:'invoice'});
});

test('CII (ZUGFeRD/Factur-X) credit note: type code 381, date format 102, negative amounts',()=>{
 assert.deepEqual(parseEInvoice(CII),{provider:'einvoice',confidence:1,supplierName:'Stadtwerke Beispiel',invoiceNumber:'G-77',documentDate:'2026-09-30',
  currency:'EUR',totalCents:-11900,netCents:-10000,vatCents:-1900,vatRates:[19],documentType:'credit_note'});
});

test('anything else or missing fields: null or only what is there',()=>{
 assert.equal(parseEInvoice('<Order><ID>1</ID></Order>'),null);
 assert.deepEqual(parseEInvoice('<CreditNote><cbc:ID>K1</cbc:ID><cbc:DocumentCurrencyCode>euro</cbc:DocumentCurrencyCode></CreditNote>'),
  {provider:'einvoice',confidence:1,invoiceNumber:'K1',documentType:'credit_note'});
});

test('a date that does not exist in the calendar is dropped, the other fields stay',()=>{
 assert.equal(parseEInvoice(UBL.replace('2026-10-02','2026-02-30')).documentDate,undefined);
 assert.equal(parseEInvoice(UBL.replace('2026-10-02','2026-02-30')).invoiceNumber,'RE-2026-0815');
 assert.equal(parseEInvoice(CII.replace('20260930','20260431')).documentDate,undefined);
 assert.equal(parseEInvoice(UBL.replace('2026-10-02','2028-02-29')).documentDate,'2028-02-29');
});
