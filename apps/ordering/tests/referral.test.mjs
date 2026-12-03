// Freunde werben in the shop (apps/ordering/src/referral.ts, ReferralViews.tsx, docs/EMPFEHLUNGEN.md): the invitation
// link is kept until the visitor has an account and claimed once (before an order), the own program is parsed so that
// an invite is only date and status, the link is shared or copied, and the rendered account page shows no data of
// another person. Claims and rewards themselves are tested in supabase/tests/referrals and referral_admin. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
function compile(file,replace={}){
 let js=ts.transpileModule(readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries(replace))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return js;
}
const storageUrl=dataUrl(compile('shopStorage.ts'));
const legalUrl=dataUrl(compile('legal.ts'));
const referralUrl=dataUrl(compile('referral.ts',{'./shopStorage':storageUrl,'./legal':legalUrl}));
const R=await import(referralUrl);
const S=await import(storageUrl);
const V=await import(dataUrl(compile('ReferralViews.tsx',{'./referral':referralUrl,'./WhatsAppIcon':dataUrl(compile('WhatsAppIcon.tsx',{'react/jsx-runtime':import.meta.resolve('react/jsx-runtime')})),'react/jsx-runtime':import.meta.resolve('react/jsx-runtime'),react:import.meta.resolve('react')})));
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const memory=()=>{const data=new Map();return{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k),data}};
const money=c=>`${(c/100).toFixed(2).replace('.',',')} €`;
const client=(answer)=>{const calls=[];return{calls,rpc:async(name,args)=>{calls.push([name,args]);return typeof answer==='function'?answer(name,args):answer}}};
const RAW={enabled:true,signedIn:true,minOrderCents:1500,referrerReward:{label:'Gratis Köfte',type:'amount_off',percent:null,amountCents:750},inviteeReward:null,
 code:'AH69VHQY',stats:{invited:2},
 invites:[{claimedAt:'2026-10-24T10:00:00Z',status:'rewarded',name:'Berta',email:'b@example.invalid',phone:'0151 2000051'},{claimedAt:'2026-10-23T10:00:00Z',status:'closed'},{claimedAt:'x',status:'fraud'}],
 rewards:[{id:'g1',recipient:'referrer',code:'REF-ABCDEFGHJK',label:'Gratis Köfte',status:'available',createdAt:'2026-10-24T11:00:00Z'},{id:'g2',recipient:'referrer',code:null,label:'Gratis Köfte',status:'held',createdAt:'2026-10-24T12:00:00Z'},{id:7}],
 referredBy:null};

test('own program: an invite is date and status only, whatever else the answer carries; broken rows are dropped',()=>{
 const m=R.toMyReferral(RAW);
 assert.deepEqual(m.invites,[{claimedAt:'2026-10-24T10:00:00Z',status:'rewarded'},{claimedAt:'2026-10-23T10:00:00Z',status:'closed'}]);
 assert.deepEqual(m.rewards.map(g=>g.id),['g1','g2']);
 assert.equal(m.code,'AH69VHQY');
 assert.equal(R.toMyReferral({enabled:true,code:'kaputt!'}).code,null);
 assert.deepEqual(R.toMyReferral(null),{enabled:false,signedIn:false,minOrderCents:0,referrerReward:null,inviteeReward:null,code:null,invites:[],rewards:[],referredBy:null,maxRewardsPerPeriod:null,rewardPeriodDays:null,memberReward:null,memberOffer:null});
});

test('invitation link: the code is kept for the registration, the address loses ?ref; the link is built from the code',()=>{
 const storage=memory();
 assert.equal(R.captureReferral('https://shop.example/?ref=ah69vhqy&x=1#top',storage),'/?x=1#top');
 assert.equal(R.pendingReferral(storage),'AH69VHQY');
 const other=memory();
 assert.equal(R.captureReferral('https://shop.example/?ref=%3Cscript%3E',other),'/','an invalid code is dropped from the address');
 assert.equal(R.pendingReferral(other),null,'an invalid code is not kept');
 assert.equal(R.captureReferral('https://shop.example/?account=1',other),null,'no link, nothing to do');
 assert.equal(R.referralLink('https://shop.example/','AH69VHQY'),'https://shop.example/?ref=AH69VHQY');
 assert.equal(R.referralParam(new URL(R.referralLink('https://shop.example','AH69VHQY')).search),'AH69VHQY');
});

test('claim: once signed in the kept code is claimed, with the device id only while the program is on, and removed; refusals get one neutral text',async()=>{
 const storage=memory();
 const none=client({data:null,error:null});
 assert.equal(await R.claimPendingReferral(none,'t1',storage,money),null);
 assert.equal(none.calls.length,0,'nothing to claim, no call');
 S.savePendingReferral(storage,'AH69VHQY');
 const program=(answer,enabled=true)=>client(name=>name==='get_my_referral_v1'?{data:{enabled,signedIn:true},error:null}:answer);
 const ok=program({data:{claimed:true,status:'pending',minOrderCents:1500},error:null});
 const [a,b]=await Promise.all([R.claimPendingReferral(ok,'t1',storage,money),R.claimPendingReferral(ok,'t1',storage,money)]);
 assert.deepEqual(ok.calls.map(c=>c[0]),['get_my_referral_v1','claim_referral_v1'],'account page and checkout share one claim');
 assert.equal(ok.calls[0][1].p_device_id,null);
 assert.equal(ok.calls[1][1].p_tenant_id,'t1');
 assert.equal(ok.calls[1][1].p_code,'AH69VHQY');
 assert.match(ok.calls[1][1].p_device_id,/^[A-Za-z0-9-]{16,200}$/);
 assert.equal(ok.calls[1][1].p_device_id,storage.getItem(S.DEVICE_STORAGE_KEY));
 assert.equal(a,b);
 assert.deepEqual(a,{claimed:true,message:'Einladung angenommen. Sobald deine erste Bestellung ab 15,00 € abgeholt ist, bekommt dein Freund seine Belohnung.'});
 assert.equal(R.pendingReferral(storage),null,'the code is claimed once');
 S.savePendingReferral(storage,'AH69VHQY');
 const down=client({data:null,error:{code:'PGRST000',message:'offline'}});
 assert.equal(await R.claimPendingReferral(down,'t1',storage,money),null);
 assert.equal(R.pendingReferral(storage),'AH69VHQY','kept after an error for the next attempt');
 const claimDown=program({data:null,error:{code:'PGRST000',message:'offline'}});
 assert.equal(await R.claimPendingReferral(claimDown,'t1',storage,money),null);
 assert.equal(R.pendingReferral(storage),'AH69VHQY','kept after a failed claim for the next attempt');
 const refused=program({data:{claimed:false,reason:'referral_not_available'},error:null});
 assert.deepEqual(await R.claimPendingReferral(refused,'t1',storage,money),{claimed:false,message:R.REFERRAL_NOT_AVAILABLE});
 assert.equal(R.pendingReferral(storage),null);
 const fresh=memory();
 S.savePendingReferral(fresh,'AH69VHQY');
 const off=program({data:{claimed:false,reason:'disabled'},error:null},false);
 assert.deepEqual(await R.claimPendingReferral(off,'t1',fresh,money),{claimed:false,message:'Freunde werben ist gerade nicht aktiv.'});
 assert.equal(off.calls[1][1].p_device_id,null,'a claim while the program is off sends no device id');
 assert.equal(fresh.getItem(S.DEVICE_STORAGE_KEY),null,'a claim while the program is off writes no device id');
 assert.equal(R.pendingReferral(fresh),null);
 assert.equal(R.claimMessage({claimed:false,reason:'unknown_code'},money).message,'Dieser Einladungscode ist nicht (mehr) gültig.');
 assert.equal(R.claimMessage({claimed:false,reason:'self_referral'},money).message,R.REFERRAL_NOT_AVAILABLE,'specific reasons never reach the shop text');
});

test('order: Mein Konto claims a pending invitation before it loads the own program',async()=>{
 const storage=memory();
 S.savePendingReferral(storage,'AH69VHQY');
 let loads=0;
 const db=client(name=>name==='claim_referral_v1'?{data:{claimed:true,minOrderCents:1500},error:null}:{data:{...RAW,referredBy:loads++?{status:'pending',claimedAt:'2026-10-24T10:00:00Z'}:null},error:null});
 const {claim,program}=await R.loadAccountReferral(db,'t1',storage,money);
 const names=db.calls.map(c=>c[0]);
 assert.ok(names.indexOf('claim_referral_v1')<names.lastIndexOf('get_my_referral_v1'),'the program loads after the claim');
 assert.equal(db.calls.at(-1)[1].p_device_id,null,'the account load sends no device id');
 assert.equal(claim.claimed,true);
 assert.equal(program.referredBy.status,'pending','the loaded program already shows the claim');
 const plain=client({data:RAW,error:null});
 const nothing=await R.loadAccountReferral(plain,'t1',memory(),money);
 assert.deepEqual(plain.calls.map(c=>c[0]),['get_my_referral_v1'],'nothing to claim, only the program loads');
 assert.equal(nothing.claim,null);
 assert.equal(nothing.program.code,'AH69VHQY');
});

test('order: the checkout claims a pending invitation before the order is placed, and orders anyway',async()=>{
 const order=calls=>async()=>{calls.push(['create_public_order_secure_v2']);return{data:{id:'o1'},error:null}};
 const storage=memory();
 S.savePendingReferral(storage,'AH69VHQY');
 const db=client(name=>name==='get_my_referral_v1'?{data:{enabled:true,signedIn:true},error:null}:{data:{claimed:true},error:null});
 assert.deepEqual(await R.claimBeforeOrder(db,'t1',storage,money,order(db.calls)),{data:{id:'o1'},error:null});
 assert.deepEqual(db.calls.map(c=>c[0]),['get_my_referral_v1','claim_referral_v1','create_public_order_secure_v2']);
 const none=client({data:null,error:null});
 assert.deepEqual(await R.claimBeforeOrder(none,'t1',memory(),money,order(none.calls)),{data:{id:'o1'},error:null});
 assert.deepEqual(none.calls.map(c=>c[0]),['create_public_order_secure_v2'],'nothing to claim, the order still runs');
 const kept=memory();
 S.savePendingReferral(kept,'AH69VHQY');
 const down=client(name=>name==='get_my_referral_v1'?{data:{enabled:true,signedIn:true},error:null}:{data:null,error:{message:'offline'}});
 assert.deepEqual(await R.claimBeforeOrder(down,'t1',kept,money,order(down.calls)),{data:{id:'o1'},error:null});
 assert.equal(down.calls.at(-1)[0],'create_public_order_secure_v2','a failed claim does not stop the order');
 assert.equal(R.pendingReferral(kept),'AH69VHQY');
 const thrown=memory();
 S.savePendingReferral(thrown,'AH69VHQY');
 const broken={calls:[],rpc:async()=>{throw new Error('network')}};
 assert.deepEqual(await R.claimBeforeOrder(broken,'t1',thrown,money,order(broken.calls)),{data:{id:'o1'},error:null});
});

test('own program: guests and the account load send no device id and write none; opening Freunde werben sends it only while the program is on',async()=>{
 const storage=memory();
 const guest=client({data:{enabled:true,signedIn:false,minOrderCents:1500},error:null});
 const offer=await R.loadMyReferral(guest,'t1',storage,false);
 assert.equal(offer.enabled,true);
 assert.equal(guest.calls[0][1].p_device_id,null);
 assert.equal(await R.openMyReferral(guest,'t1',storage,offer),offer);
 assert.equal(guest.calls.length,1,'a guest sends no device id');
 const account=client({data:RAW,error:null});
 const loaded=await R.loadMyReferral(account,'t1',storage,false);
 assert.equal(account.calls[0][0],'get_my_referral_v1');
 assert.equal(account.calls[0][1].p_device_id,null,'the account load sends no device id');
 assert.equal(storage.getItem(S.DEVICE_STORAGE_KEY),null,'the account load writes no device id');
 const off=client({data:{...RAW,enabled:false},error:null});
 const disabled=R.toMyReferral({...RAW,enabled:false});
 assert.equal(await R.openMyReferral(off,'t1',storage,disabled),disabled);
 assert.equal(await R.openMyReferral(off,'t1',storage,null),null);
 assert.equal(off.calls.length,0,'no call while the program is off');
 assert.equal(storage.data.size,0,'writes no device id while the program is off');
 const opened=await R.openMyReferral(account,'t1',storage,loaded);
 assert.equal(account.calls[1][0],'get_my_referral_v1');
 assert.match(storage.getItem(S.DEVICE_STORAGE_KEY),/^[A-Za-z0-9-]{16,200}$/);
 assert.equal(account.calls[1][1].p_device_id,storage.getItem(S.DEVICE_STORAGE_KEY));
 assert.equal(opened.code,'AH69VHQY');
 assert.equal(await R.openMyReferral(client({data:null,error:{message:'x'}}),'t1',storage,loaded),loaded,'a failed reload keeps the program');
 assert.equal(await R.loadMyReferral(client({data:null,error:{message:'x'}}),'t1',storage,false),null);
});

test('sign-up e-mail: with a pending invitation the confirmation link carries ?ref, so another browser keeps the code',()=>{
 const storage=memory();
 assert.equal(R.signupRedirect('https://shop.example',storage),'https://shop.example/');
 S.savePendingReferral(storage,'AH69VHQY');
 const link=R.signupRedirect('https://shop.example',storage);
 assert.equal(link,'https://shop.example/?ref=AH69VHQY');
 const other=memory();
 assert.equal(R.captureReferral(link,other),'/');
 assert.equal(R.pendingReferral(other),'AH69VHQY','the browser that opens the e-mail keeps the code');
});

test('share: the device share sheet, else the clipboard; closing the sheet is no error',async()=>{
 const shared=[];
 assert.equal(await R.shareReferral({share:async d=>{shared.push(d)}},{title:'t',text:'x',url:'https://shop.example/?ref=A'}),'shared');
 assert.equal(shared[0].url,'https://shop.example/?ref=A');
 assert.equal(await R.shareReferral({share:async()=>{throw Object.assign(new Error('x'),{name:'AbortError'})}},{title:'t',text:'x',url:'u'}),'cancelled');
 const copied=[];
 assert.equal(await R.shareReferral({clipboard:{writeText:async v=>{copied.push(v)}}},{title:'t',text:'x',url:'https://shop.example/?ref=A'}),'copied');
 assert.deepEqual(copied,['https://shop.example/?ref=A']);
 assert.equal(await R.shareReferral({share:async()=>{throw new Error('not allowed')},clipboard:{writeText:async()=>{throw new Error('denied')}}},{title:'t',text:'x',url:'u'}),'failed');
 assert.equal(R.shareMessage({minOrderCents:1500,inviteeReward:{label:'3 € Willkommen'}},'Köfteman',money),'Bestell bei Köfteman: Registriere dich mit meinem Link und bestelle ab 15,00 €. Du bekommst 3 € Willkommen.');
});

test('WhatsApp: a ready-made text with the own link, the friend\'s welcome reward only when the restaurant has one',()=>{
 const link='https://www.koefteman.de/?ref=AH69VHQY';
 assert.equal(R.whatsAppText({inviteeReward:null},'Köfteman',link,money),
  'Hol dir was Leckeres bei Köfteman! Registrier dich über meinen Link und bestell auf koefteman.de: https://www.koefteman.de/?ref=AH69VHQY');
 assert.equal(R.whatsAppText({inviteeReward:{label:'',type:'amount_off',percent:null,amountCents:300}},'Köfteman',link,money),
  'Hol dir was Leckeres bei Köfteman! Zur Begrüßung bekommst du 3,00 € Rabatt. Registrier dich über meinen Link und bestell auf koefteman.de: https://www.koefteman.de/?ref=AH69VHQY');
 assert.ok(!/€|Belohnung|Rabatt|Gratis/.test(R.whatsAppText(R.toMyReferral(RAW),'Köfteman',link,money)),'no reward promised when the restaurant has no welcome reward');
 assert.match(R.whatsAppText({inviteeReward:null},'  ',link,money),/^Hol dir was Leckeres bei koefteman\.de!/,'without a shop name the address');
 assert.ok(![...R.whatsAppText({inviteeReward:{label:'3 € Rabatt'}},'Köfteman',link,money)].some(c=>c.codePointAt(0)>0xffff),'no emoji: WhatsApp would show them as �');
 const url=R.whatsAppShareUrl('Köfte & mehr 🔥: https://shop.example/?ref=A');
 assert.ok(url.startsWith('https://api.whatsapp.com/send?text='),'not wa.me, whose redirect breaks emoji');
 assert.equal(new URL(url).searchParams.get('text'),'Köfte & mehr 🔥: https://shop.example/?ref=A','the whole text, link included, survives the encoding');
});

test('account page: link, code, what both get, invites as date and status, own reward codes; nobody else\'s data',()=>{
 const html=renderToStaticMarkup(h(V.ReferralPanel,{info:R.toMyReferral(RAW),origin:'https://shop.example',shopName:'Köfteman',money}));
 assert.match(html,/value="https:\/\/shop.example\/\?ref=AH69VHQY"/);
 assert.match(html,/value="AH69VHQY"/);
 assert.match(html,/ab 15,00 €/);
 assert.match(html,/<strong>Gratis Köfte<\/strong>/);
 assert.match(html,/Registriert am 24\.10\.2026<\/span><strong>Belohnt/);
 assert.match(html,/Ohne Belohnung/);
 assert.match(html,/Code REF-ABCDEFGHJK – an der Kasse eingeben/);
 assert.match(html,/Wird vom Restaurant geprüft/);
 assert.ok(!/@|Berta|2000051/.test(html),'the page shows data of the invited person');
 assert.ok(!/disabled/.test(html),'share and copy are always usable');
 const wa=html.match(/<a class="referral-secondary referral-whatsapp" href="([^"]+)" target="_blank" rel="noopener noreferrer"><svg class="whatsapp-icon"[^>]*aria-hidden="true"[^>]*>.*?<\/svg>PER WHATSAPP TEILEN<\/a>/);
 assert.ok(wa,'WhatsApp button opens in a new tab or the app');
 const glyph=wa[0].match(/<svg class="whatsapp-icon".*?<\/svg>/)[0];
 assert.ok([...glyph.matchAll(/fill="([^"]+)"/g)].every(m=>m[1]==='currentColor'),'the glyph is drawn in the button text colour, so a theme that recolours the button background cannot hide it');
 assert.equal(new URL(wa[1].replaceAll('&amp;','&')).searchParams.get('text'),'Hol dir was Leckeres bei Köfteman! Registrier dich über meinen Link und bestell auf shop.example: https://shop.example/?ref=AH69VHQY');
 const off=renderToStaticMarkup(h(V.ReferralPanel,{info:{...R.toMyReferral(RAW),enabled:false},origin:'https://shop.example',shopName:'Köfteman',money}));
 assert.ok(!/wa\.me|WHATSAPP/.test(off),'no WhatsApp button while the program is off');
 const invite=renderToStaticMarkup(h(V.ReferralInvitation,{info:R.toMyReferral({enabled:true,minOrderCents:1500,inviteeReward:{label:'3 € Willkommen'}}),money}));
 assert.match(invite,/Du wurdest eingeladen\. Registriere dich und bestelle ab 15,00 €/);
 assert.match(invite,/3 € Willkommen/);
 assert.equal(renderToStaticMarkup(h(V.ReferralInvitation,{info:R.toMyReferral({enabled:false}),money})),'','no invitation note while the program is off');
});

test('own rewards: a revoked reward reads just "Widerrufen", whether the order was cancelled or the restaurant marked fraud',()=>{
 assert.equal(R.ownRewardText({id:'g',code:null,status:'revoked',createdAt:'2026-10-24T10:00:00Z'}),'Widerrufen');
});
