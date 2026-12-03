// Werbe-Tracking in the admin (src/adChannelModel.ts): what the integration cards of Meta, TikTok and Google Ads say,
// and what the form sends to set_ad_channel_v1. Pure model checks, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/adChannelModel.ts');
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const channel=(provider,over={})=>({provider,status:'connected',enabled:true,pixelId:provider==='google_ads'?'AW-123456789':provider==='meta'?'123456789012345':'CABCDEFGHIJ1234567890',
 conversionLabel:provider==='google_ads'?'abcDEF123':null,browserEvents:true,serverEvents:provider!=='google_ads',advancedMatching:true,testMode:false,testEventCode:null,
 tokenStored:provider!=='google_ads',tokenUpdatedAt:null,tokenVerifiedAt:null,lastTestAt:null,lastTestOk:null,lastError:null,
 supportsToken:provider!=='google_ads',supportsTestCode:provider!=='google_ads',...over});

test('card status: not set up, error, switched off, token missing for server events, connected',()=>{
 assert.equal(m.adCardStatus(null),'Nicht verbunden');
 assert.equal(m.adCardStatus(channel('meta',{pixelId:null,status:'not_connected',enabled:false})),'Nicht verbunden');
 assert.equal(m.adCardStatus(channel('meta',{lastError:'token_invalid'})),'Fehler');
 assert.equal(m.adCardStatus(channel('tiktok',{enabled:false,status:'disabled'})),'Ausgeschaltet');
 assert.equal(m.adCardStatus(channel('meta',{tokenStored:false})),'Aktion erforderlich');
 assert.equal(m.adCardStatus(channel('meta',{tokenStored:false,serverEvents:false})),'Verbunden','browser only needs no token');
 assert.equal(m.adCardStatus(channel('google_ads')),'Verbunden');
 assert.equal(m.adCardDetail(channel('meta',{testMode:true,testEventCode:'TEST1'})),'Dataset-ID (Pixel-ID) 123456789012345 · Testmodus an');
 assert.equal(m.adCardDetail(channel('tiktok',{tokenStored:false})),'Pixel-Code CABCDEFGHIJ1234567890 · Zugriffsschlüssel fehlt');
 assert.equal(m.adCardDetail(channel('meta',{lastError:'pixel_unknown'})),'Dataset-ID (Pixel-ID) 123456789012345 · ID unbekannt oder nicht freigegeben');
 assert.equal(m.adCardDetail(channel('meta',{pixelId:null})),null);
});

test('the form: same rules as the database, in German, before anything is sent',()=>{
 const form=(provider,over={})=>({...m.formOf(channel(provider)),...over});
 assert.equal(m.formProblem('meta',form('meta')),null);
 assert.match(m.formProblem('meta',form('meta',{pixelId:'abc'})),/Ziffern/);
 assert.match(m.formProblem('google_ads',form('google_ads',{pixelId:'123456789'})),/AW-/);
 assert.match(m.formProblem('tiktok',form('tiktok',{pixelId:''})),/ID eintragen/);
 assert.equal(m.formProblem('tiktok',form('tiktok',{pixelId:'',enabled:false})),null);
 assert.match(m.formProblem('google_ads',form('google_ads',{conversionLabel:''})),/Conversion-Label/);
 assert.match(m.formProblem('meta',form('meta',{testMode:true,testEventCode:''})),/Test-Code/);
 assert.match(m.formProblem('meta',form('meta',{testEventCode:'not valid!'})),/Format/);
});

test('set_ad_channel_v1 arguments: the whole form with source admin_ui; Google Ads sends no server or test fields',()=>{
 assert.deepEqual(m.setArgs(TENANT,'meta',{...m.formOf(channel('meta')),pixelId:' 123456789012345 ',testMode:true,testEventCode:' TEST12345 '}),{
  p_tenant_id:TENANT,p_provider:'meta',p_pixel_id:'123456789012345',p_enabled:true,p_browser:true,p_server:true,p_advanced_matching:true,
  p_test_mode:true,p_test_event_code:'TEST12345',p_conversion_label:null,p_source:'admin_ui'});
 const google=m.setArgs(TENANT,'google_ads',m.formOf(channel('google_ads')));
 assert.equal(google.p_server,null);
 assert.equal(google.p_test_mode,null);
 assert.equal(google.p_test_event_code,null);
 assert.equal(google.p_conversion_label,'abcDEF123');
});

test('test event: only with ID, token and test mode with its code; Google Ads points to Tag Assistant',()=>{
 assert.match(m.testBlocker(channel('google_ads')),/Tag Assistant/);
 assert.match(m.testBlocker(channel('meta',{tokenStored:false})),/Zugriffsschlüssel/);
 assert.match(m.testBlocker(channel('meta')),/Testmodus/);
 assert.equal(m.testBlocker(channel('meta',{testMode:true,testEventCode:'TEST12345'})),null);
 assert.equal(m.refusalMessage({hint:'test_code_missing'},'x'),'Für den Testmodus bitte den Test-Code eintragen.');
 assert.equal(m.refusalMessage({code:'42501'},'x'),'Für diesen Betrieb fehlt die Berechtigung.');
 assert.equal(m.refusalMessage(null,'x'),'x');
});

// Step 5: Google Analytics 4 as a fourth card ("Statistik"); a measurement ID G-…, no label, server events, advanced
// matching, test code or token; the AI may not change a channel.
test('Google Analytics: fourth card, measurement ID G-…, no server, test, label or matching fields; the AI refusal in German',()=>{
 assert.deepEqual(m.AD_PROVIDERS,['meta','tiktok','google_ads','google_analytics']);
 assert.equal(m.AD_NAMES.google_analytics.name,'Google Analytics');
 assert.equal(m.PIXEL_LABELS.google_analytics,'Mess-ID');
 const ga={...channel('meta'),provider:'google_analytics',pixelId:'G-ABC123DEF4',conversionLabel:null,serverEvents:false,tokenStored:false,supportsToken:false,supportsTestCode:false};
 assert.equal(m.adCardStatus(ga),'Verbunden');
 assert.equal(m.adCardDetail(ga),'Mess-ID G-ABC123DEF4');
 const form=m.formOf(ga);
 assert.equal(m.formProblem('google_analytics',form),null);
 assert.match(m.formProblem('google_analytics',{...form,pixelId:'g-abc123def4'}),/„G-“/);
 assert.match(m.formProblem('google_analytics',{...form,pixelId:'AW-123456789'}),/„G-“/);
 assert.equal(m.formProblem('google_analytics',{...form,testMode:true,testEventCode:''}),null,'no test mode to check');
 assert.equal(m.formProblem('google_analytics',{...form,enabled:true,pixelId:''}),'Zum Einschalten bitte zuerst die ID eintragen.');
 assert.deepEqual(m.setArgs(TENANT,'google_analytics',form),{p_tenant_id:TENANT,p_provider:'google_analytics',p_pixel_id:'G-ABC123DEF4',p_enabled:true,p_browser:true,
  p_server:null,p_advanced_matching:null,p_test_mode:null,p_test_event_code:null,p_conversion_label:null,p_source:'admin_ui'});
 assert.match(m.testBlocker(ga),/Google Analytics hat keinen Test-Code/);
 assert.equal(m.refusalMessage({code:'42501',hint:'ai_not_allowed'},'x'),'Werbe- und Statistik-Kanäle ändern nur Inhaber und Admins selbst im Admin.');
});
