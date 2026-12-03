// Marketing → Werbemittel (src/AdAssets.tsx, src/adPackModel.ts, src/zipWriter.ts, docs/WERBEMITTEL.md): the pack's
// snapshot (the banner with today's offer), staleness after a price/banner/contents change, the file names and texts of
// the ZIP (LIESMICH, texte.txt, texte.json), the STORE-only ZIP writer (read back with an independent parser and
// zlib's CRC-32), the RPC calls, and the page in jsdom with a fake database (menu list, "Erst Banner anlegen", the eight
// previews on paper, live counters, approval, the ZIP gate, the Social Media folders). No browser, no network, no AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32 as zlibCrc32} from 'node:zlib';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const m=await loadModule('../src/adPackModel.ts');
const z=await loadModule('../src/zipWriter.ts');
const compose=await loadModule('../src/menuBannerCompose.ts');
const copyModule=await loadModule('../src/adCopy.ts');

const T='b0a20000-0000-4000-8000-00000000000a',U=n=>`a0000000-0000-4000-8000-00000000000${n}`;
const BANNER={template:'photo',color:'#443284',title:'Köfte Classic Menü',badge:'',showSaving:true,validUntil:null,photos:[U(1)],priceCents:1190,singleCents:1420};
const OFFER={priceCents:1190,singleCents:1420};
const LINES=['Köfte im Brot','Pommes','Getränk nach Wahl'];
const BUSINESS={business:'Köfteman',domain:'koefteman.de',hashtags:['#köfteman','#köfte','#menü','#badnauheim']};

// ---------------------------------------------------------------------------------------------
// ZIP writer
// ---------------------------------------------------------------------------------------------
// An independent reader: the end record, every central entry and its local header; returns [{name, data, crc, flags, method}].
function readZip(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),dec=new TextDecoder();
 const end=bytes.length-22;assert.equal(v.getUint32(end,true),0x06054b50,'end record');
 const count=v.getUint16(end+10,true),size=v.getUint32(end+12,true),start=v.getUint32(end+16,true);
 assert.equal(start+size,end,'central directory ends at the end record');
 const out=[];let at=start;
 for(let i=0;i<count;i++){
  assert.equal(v.getUint32(at,true),0x02014b50,'central header');
  const flags=v.getUint16(at+8,true),method=v.getUint16(at+10,true),crc=v.getUint32(at+16,true),csize=v.getUint32(at+20,true),usize=v.getUint32(at+24,true);
  const nlen=v.getUint16(at+28,true),elen=v.getUint16(at+30,true),clen=v.getUint16(at+32,true),local=v.getUint32(at+42,true);
  const name=dec.decode(bytes.subarray(at+46,at+46+nlen));
  assert.equal(v.getUint32(local,true),0x04034b50,'local header');
  assert.equal(v.getUint32(local+14,true),crc,'local crc');assert.equal(v.getUint32(local+18,true),csize);
  assert.equal(dec.decode(bytes.subarray(local+30,local+30+v.getUint16(local+26,true))),name,'local name');
  const dataAt=local+30+v.getUint16(local+26,true)+v.getUint16(local+28,true);
  assert.equal(csize,usize,'stored');
  out.push({name,data:bytes.subarray(dataAt,dataAt+csize),crc,flags,method});
  at+=46+nlen+elen+clen;
 }
 return out;
}

test('zip: STORE entries with UTF-8 names, CRC-32 as zlib computes it, readable by an independent parser',()=>{
 const enc=new TextEncoder();
 const png=Uint8Array.from({length:3000},(_,i)=>(i*31)%256);
 const files=[{name:'Werbemittel_2026-11-04_koefte/LIESMICH.txt',data:enc.encode('Köfte „Menü“\n')},
  {name:'Werbemittel_2026-11-04_koefte/meta/feed_1x1_1080x1080.png',data:png},{name:'Werbemittel_2026-11-04_koefte/leer.txt',data:new Uint8Array()}];
 const zip=z.zipStore(files,new Date(2026,10,4,17,8,30));
 const back=readZip(zip);
 assert.deepEqual(back.map(e=>e.name),files.map(f=>f.name));
 back.forEach((e,i)=>{
  assert.deepEqual([...e.data],[...files[i].data],e.name);
  assert.equal(e.crc,zlibCrc32(files[i].data),'crc '+e.name);
  assert.equal(e.method,0,'stored');assert.equal(e.flags&0x0800,0x0800,'UTF-8 names');
 });
 assert.equal(z.crc32(enc.encode('123456789')),0xcbf43926,'CRC-32 check value');
 assert.deepEqual(z.dosDateTime(new Date(2026,10,4,17,8,30)),{time:(17<<11)|(8<<5)|15,date:((2026-1980)<<9)|(11<<5)|4});
 assert.equal(z.zipStore([]).length,22,'an empty archive is only the end record');
});

test('zip: refuses names that could escape the folder or repeat',()=>{
 const d=new Uint8Array([1]);
 for(const name of ['','/abs.txt','a/../b.txt','a//b.txt','a\\b.txt','..'])assert.throws(()=>z.zipStore([{name,data:d}]),/Ungültiger Dateiname/,name);
 assert.throws(()=>z.zipStore([{name:'a.txt',data:d},{name:'a.txt',data:d}]),/Doppelter Dateiname/);
});

// ---------------------------------------------------------------------------------------------
// The pack model
// ---------------------------------------------------------------------------------------------
test('snapshot: the banner composition with today\'s offer; "statt" only when the banner shows the saving and it is higher',()=>{
 assert.deepEqual(m.packComposition(BANNER,{priceCents:1290,singleCents:1500}),{...BANNER,priceCents:1290,singleCents:1500});
 assert.equal(m.packComposition(BANNER,{priceCents:1290,singleCents:1290}).singleCents,null,'no saving');
 assert.equal(m.packComposition({...BANNER,showSaving:false},OFFER).singleCents,null,'switch off');
 const withCutout={...BANNER,cutout:'f0000000-0000-4000-8000-000000000001'};
 assert.equal(m.packComposition(withCutout,OFFER).cutout,withCutout.cutout,'the KI-Bild stays');
 const d=m.packDesign(m.packComposition(BANNER,OFFER),LINES,4.2);
 assert.deepEqual({lines:d.lines,priceCents:d.priceCents,singleCents:d.singleCents,photoCount:d.photoCount,logoAspect:d.logoAspect,cutout:d.cutout},
  {lines:LINES,priceCents:1190,singleCents:1420,photoCount:1,logoAspect:4.2,cutout:undefined});
 // Every ad asset is drawn on paper whatever the banner's colour (PR 1): the design keeps the banner's, composeAdAsset paints paper.
 const scene=compose.composeAdAsset(d,'story');
 assert.equal(scene.ops[0].fill,compose.PAPER,'paper');
});

test('staleness: price, banner and contents; a current pack has none',()=>{
 const pack={composition:m.packComposition(BANNER,OFFER),lines:LINES};
 assert.deepEqual(m.packStale(pack,BANNER,OFFER,LINES),[]);
 assert.deepEqual(m.packStale(pack,{...BANNER,priceCents:999},OFFER,LINES),[],'the banner\'s own prices do not count');
 assert.deepEqual(m.packStale(pack,BANNER,{...OFFER,priceCents:1290},LINES),['price']);
 assert.deepEqual(m.packStale(pack,BANNER,{...OFFER,singleCents:1500},LINES),['price'],'"statt" changed');
 assert.deepEqual(m.packStale(pack,BANNER,null,LINES),['price'],'no offer');
 assert.deepEqual(m.packStale(pack,{...BANNER,title:'Neu'},OFFER,LINES),['banner']);
 assert.deepEqual(m.packStale(pack,null,OFFER,LINES),['banner'],'banner removed');
 assert.deepEqual(m.packStale(pack,BANNER,OFFER,['Köfte im Brot']),['lines']);
 const noSaving={composition:m.packComposition({...BANNER,showSaving:false},OFFER),lines:LINES};
 assert.deepEqual(m.packStale(noSaving,{...BANNER,showSaving:false},{...OFFER,singleCents:9999},LINES),[],'"statt" not drawn, its sum does not count');
 const hidden={composition:m.packComposition(BANNER,{priceCents:1190,singleCents:1100}),lines:LINES};
 assert.equal(hidden.composition.singleCents,null,'approved without a saving to show');
 assert.deepEqual(m.packStale(hidden,BANNER,{priceCents:1190,singleCents:1100},LINES),[]);
 assert.deepEqual(m.packStale(hidden,BANNER,{priceCents:1190,singleCents:1420},LINES),['price'],'the saving is shown now: "statt" would be drawn');
 assert.deepEqual(m.packStale(pack,{...BANNER,showSaving:false},OFFER,LINES),['banner'],'saving switched off on the banner: not a price change');
 assert.deepEqual(m.packStale(noSaving,BANNER,OFFER,LINES),['banner'],'saving switched on on the banner: not a price change');
});

test('files: folder Werbemittel_<date>_<slug>, the eight PNG paths of the sample pack (Meta 4:5 at 1440 x 1800)',()=>{
 assert.equal(m.packSlug('Köfte Classic Menü'),'koefte-classic-menue');
 assert.equal(m.packSlug('  Çiğ Köfte & Ayran (groß)! '),'cig-koefte-ayran-gross');
 assert.equal(m.packSlug('ÄÖÜ ß'),'aeoeue-ss');
 assert.equal(m.packSlug('***'),'menue');
 assert.ok(m.packSlug('x'.repeat(200)).length<=60);
 assert.equal(m.packFolder('2026-11-04','Köfte Classic Menü'),'Werbemittel_2026-11-04_koefte-classic-menue');
 assert.equal(m.packDate(new Date(2026,10,4,23,30).toISOString()),'2026-11-04','local day');
 assert.deepEqual(m.PACK_IMAGES.map(i=>i.path),['meta/feed_1x1_1080x1080.png','meta/feed_4x5_1440x1800.png','stories-reels-tiktok/9x16_1080x1920.png',
  'google-ads/bild_1.91x1_1200x628.png','google-ads/bild_1x1_1200x1200.png','google-ads/bild_4x5_960x1200.png','logo/logo_1x1_1200x1200.png','logo/logo_4x1_1200x300.png']);
 const story=m.imageZone(m.PACK_IMAGES[2]);
 assert.deepEqual(Object.fromEntries(Object.entries(story).map(([k,v])=>[k,Math.round(v)])),{top:270,right:140,bottom:675,left:65},'9:16 zone');
 assert.equal(m.imageZone(m.PACK_IMAGES[0]),null,'Meta feed has no platform zone');
 assert.deepEqual(m.imageZone(m.PACK_IMAGES[4]),{top:120,right:120,bottom:120,left:120},'Google centre 80 %');
});

const facts=(over={})=>{const composition=m.packComposition(BANNER,OFFER),texts=m.packCopy(composition,LINES,BUSINESS);
 return {menuName:'Köfte Classic Menü',business:'Köfteman',approvedDate:'2026-11-04',content:{composition,lines:LINES,texts},design:m.packDesign(composition,LINES,4.2),...over}};

test('LIESMICH, texte.txt and texte.json: contents, sizes, zones, price at approval, every text with its count',()=>{
 const f=facts(),[readme,txt,json]=m.packTextFiles(f);
 assert.deepEqual([readme.path,txt.path,json.path],['LIESMICH.txt','texte/texte.txt','texte/texte.json']);
 assert.match(readme.text,/^Werbemittel „Köfte Classic Menü“ – Köfteman\nFreigegeben am 04\.11\.2026/);
 assert.match(readme.text,/Papier-Beige \(#fbf1dc\)/);
 assert.match(readme.text,/Nichts wird automatisch gepostet/);
 for(const i of m.PACK_IMAGES)assert.ok(readme.text.includes(i.path),i.path);
 assert.match(readme.text,/stories-reels-tiktok\/9x16_1080x1920\.png\s+Stories, Reels, TikTok, 1080 × 1920 px \(Logo, Texte und Preis frei von: oben 270 px, unten 675 px, links 65 px, rechts 140 px\)/);
 assert.match(readme.text,/google-ads\/bild_1\.91x1_1200x628\.png\s+Google Ads Querformat, 1200 × 628 px \(Logo, Texte und Preis in den mittleren 80 %\)/);
 assert.match(readme.text,/Preis: 11,90 € statt 14,20 € \(Summe der Einzelpreise im Shop\) – der Shop-Preis des Menüs bei der Freigabe/);
 assert.match(readme.text,/Logo 1:1: vorerst das Schriftlogo/);
 assert.doesNotMatch(readme.text,/Gültig bis/);
 assert.match(m.liesmich(facts({content:{...f.content,composition:{...f.content.composition,validUntil:'2026-12-31'}}})),/Gültig bis 31\.12\.2026/);
 assert.match(txt.text,/^Google Anzeigentitel 1 \(18\/30\): Köfte Classic Menü$/m);
 assert.match(txt.text,/^Meta Primärtext \(\d+\/125\): Köfte Classic Menü: Köfte im Brot, Pommes und Getränk nach Wahl für nur 11,90 € statt 14,20 €\. Jetzt online bestellen!$/m);
 assert.match(txt.text,/^TikTok Anzeigentext \(mit Hashtags\) \(\d+\/100\): .*#köfteman/m);
 assert.match(txt.text,/== Instagram \/ Facebook Post \(organisch\) \(\d+\/2200\) ==\n.*\n\n#köfteman #köfte #menü #badnauheim/);
 assert.match(txt.text,/== Alt-Text \(Barrierefreiheit\) ==\nKöfte Classic Menü: Köfte im Brot, Pommes, Getränk nach Wahl\. 11,90 € statt 14,20 €\./);
 const data=JSON.parse(json.text);
 assert.deepEqual(data.menu,{name:'Köfte Classic Menü',business:'Köfteman',title:'Köfte Classic Menü',lines:LINES,priceCents:1190,singleCents:1420,validUntil:null});
 assert.equal(data.approvedDate,'2026-11-04');
 assert.deepEqual(data.texts.google,f.content.texts.google);
 assert.ok(data.checks.length>=13&&data.checks.every(c=>c.ok&&c.chars<=c.limit),JSON.stringify(data.checks.filter(c=>!c.ok)));
});

test('texts: fields with limits; issues in German; stored texts are NFC and trimmed, line breaks of the post kept',()=>{
 const copy=m.packCopy(m.packComposition(BANNER,OFFER),LINES,BUSINESS);
 const fields=m.copyFields(copy);
 assert.deepEqual(fields.map(f=>[f.key,f.limit]),[...copy.google.headlines.map((_,i)=>[`google.headlines.${i}`,30]),['google.longHeadline',90],
  ...copy.google.descriptions.map((_,i)=>[`google.descriptions.${i}`,90]),['google.businessName',25],['meta.primaryText',125],['meta.headline',27],
  ['meta.description',27],['tiktok.caption',100],['post.caption',2200]]);
 assert.deepEqual(m.copyIssues(copy),[]);
 const long=fields.find(f=>f.key==='meta.headline').set(copy,'x'.repeat(28));
 assert.deepEqual(m.copyIssues(long),['Meta · Überschrift: 28 von höchstens 27 Zeichen.']);
 const bang=fields[0].set(copy,'Jetzt!');
 assert.deepEqual(m.copyIssues(bang),['Google Ads: Google erlaubt im Anzeigentitel kein Ausrufezeichen.']);
 const empty=fields.find(f=>f.key==='tiktok.caption').set(copy,'  ');
 assert.deepEqual(m.copyIssues(empty),['TikTok · Anzeigentext mit Hashtags: Text fehlt.']);
 assert.equal(m.copyLength(' Köfte '),5,'NFC, trimmed');
 const cleaned=m.cleanCopy({...copy,post:{caption:' Text\n\n#a '},meta:{...copy.meta,headline:'Köfte '}});
 assert.equal(cleaned.post.caption,'Text\n\n#a');assert.equal(cleaned.meta.headline,'Köfte');
 assert.ok(m.sameContent({composition:BANNER,lines:LINES,texts:copy},{composition:{...BANNER},lines:[...LINES],texts:m.cleanCopy(copy)}));
 assert.ok(!m.sameContent({composition:BANNER,lines:LINES,texts:copy},{composition:BANNER,lines:LINES,texts:long}));
});

test('rpc: save and approve send the snapshot, contents and cleaned texts with source admin_ui; refusals in German',async()=>{
 const copy=m.packCopy(m.packComposition(BANNER,OFFER),LINES,BUSINESS),calls=[];
 const row={id:'p1',productId:U(9),composition:BANNER,lines:LINES,texts:copy,status:'approved',updatedAt:'2026-11-04T17:00:00Z',approvedAt:'2026-11-04T17:00:00Z'};
 const db={rpc:async(name,args)=>{calls.push([name,args]);return {data:row,error:null}}};
 const pack=await m.storeAdPack(db,T,U(9),{composition:BANNER,lines:LINES,texts:{...copy,tiktok:{caption:` ${copy.tiktok.caption} `}}},true);
 assert.equal(pack.status,'approved');
 assert.deepEqual(calls,[['approve_ad_asset_pack_v1',{p_tenant_id:T,p_product_id:U(9),p_composition:BANNER,p_lines:LINES,p_texts:copy,p_source:'admin_ui'}]]);
 await m.storeAdPack(db,T,U(9),{composition:BANNER,lines:LINES,texts:copy},false);
 assert.equal(calls[1][0],'save_ad_asset_pack_v1');
 for(const [hint,text] of [['ai_not_allowed',/nicht Usta/],['price_changed',/Shop-Preis des Menüs hat sich geändert/],['no_banner',/Erst das Banner anlegen/],['invalid_texts',/länger als die Plattform erlaubt/]]){
  const refusing={rpc:async()=>({data:null,error:{code:hint==='ai_not_allowed'?'42501':'22023',hint,message:'raw'}})};
  await assert.rejects(m.storeAdPack(refusing,T,U(9),{composition:BANNER,lines:LINES,texts:copy},true),text,hint);
 }
 await assert.rejects(m.storeAdPack({rpc:async()=>({data:null,error:{code:'42501',message:'raw'}})},T,U(9),{composition:BANNER,lines:LINES,texts:copy},true),/Nur Inhaber und Admins/);
 assert.equal(m.normalizeAdPack({...row,productId:undefined,product_id:U(9),approvedAt:undefined,approved_at:null,updated_at:'x'}).approvedAt,null,'table row');
 assert.equal(m.normalizeAdPack({...row,texts:{google:{}}}),null,'malformed texts');
 assert.equal(m.normalizeAdPack({...row,status:'published'}),null,'unknown status');
});

// ---------------------------------------------------------------------------------------------
// The page (jsdom, fake database)
// ---------------------------------------------------------------------------------------------
const product=(id,name,cents,extra={})=>({id,name,slug:id,description:null,category_id:'c',price_cents:cents,selling_price_gross_cents:cents,selling_price_net_cents:null,
 tax_rate:7,unit:'piece',is_available:true,is_sold_out:false,image_url:null,image_alt:null,sort_order:0,...extra});
const photo=n=>({image_media_id:`m${n}`,image_square_path:`${T}/d000000${n}-0000-4000-8000-000000000001-square.webp`});
const GROUP=(id,name)=>({id,tenant_id:T,kind:'bundle_slot',name,description:null,min_selections:1,max_selections:1,is_required:true,is_active:true,sort_order:0,
 free_selection_count:0,charge_additional_from_product:true,show_images:false,show_descriptions:false,source_category_id:null});
const ITEM=(id,group,productId,sort)=>({id,group_id:group,name:productId,linked_product_id:productId,price_delta_cents:0,price_override_cents:null,max_quantity:1,
 default_selected:false,is_active:true,sort_order:sort});
const file=(n,suffix='')=>`${T}/e000000${n}-0000-4000-8000-000000000000${suffix}.webp`;
const storedBanner=composition=>({source:file(1),carousel:file(2,'-carousel'),card:file(2,'-card'),crops:{carousel:{x:0,y:0,w:1,h:1},card:{x:0,y:0,w:1,h:1}},composition});
const ROWS={
 products:[product(U(1),'Köfte im Brot',850,photo(1)),product(U(2),'Pommes',400),product(U(3),'Ayran',200),
  product(U(9),'Köfte Classic Menü',1190),product(U(8),'Mini Menü',800,{sort_order:2}),product(U(7),'Familien-Box',2400,{sort_order:3})],
 product_bundles:[{product_id:U(9),banner:storedBanner(BANNER),pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null},
  {product_id:U(8),banner:null,pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null},
  {product_id:U(7),banner:storedBanner(undefined),pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null}],
 product_option_groups:[GROUP('s1','Hauptgericht'),GROUP('s2','Beilage'),GROUP('s3','Getränk')],
 product_option_group_items:[ITEM('i1','s1',U(1),0),ITEM('i2','s2',U(2),0),ITEM('i3','s3',U(3),0),ITEM('i4','s3',U(2),1)],
 product_option_group_products:[{group_id:'s1',product_id:U(9),sort_order:0},{group_id:'s2',product_id:U(9),sort_order:1},{group_id:'s3',product_id:U(9),sort_order:2}],
 tenants:[{name:'Köfteman',domain:'koefteman.de',ad_hashtags:['#köfteman','#köfte','#menü','#badnauheim']}],
 ad_asset_packs:[],menu_banner_photos:[]};
// A supabase-js stand-in: reads answer rows[table] (maybeSingle: the first row); rpc answers rpc[name]; calls records rpc calls.
function fakeDb({rows=ROWS,rpc={}}={}){
 const calls=[];
 const offers={get_menu_offers_v1:a=>(a.p_tenant_id===T&&a.p_source==='admin_ui'?{data:[{productId:U(9),offer:OFFER},{productId:U(8),offer:{priceCents:800,singleCents:800}}],error:null}:{data:null,error:{code:'42501'}}),
  get_tenant_logo_v1:()=>({data:null,error:null})};
 return {calls,from(table){
  let single=false;
  const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,limit:()=>q,maybeSingle:()=>{single=true;return q},
   then:(resolve,reject)=>{const data=rows[table]??[];return Promise.resolve({data:single?data[0]??null:data,error:null}).then(resolve,reject)}};
  return q},
  async rpc(name,args){calls.push([name,args]);const f=rpc[name]??offers[name];return f?f(args):{data:null,error:null}},
  storage:{from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://cdn.test/${bucket}/${path}`}}),async download(){return {data:null,error:{message:'none'}}}})}};
}
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
async function typeInto(page,el,value){
 const proto=el.tagName==='TEXTAREA'?page.win.HTMLTextAreaElement.prototype:page.win.HTMLInputElement.prototype;
 const {act}=await import('react');
 await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
}
const fieldOf=(page,label)=>{const l=page.$$('.ad-copy-field label.field-label').find(x=>x.firstChild.textContent===label);return l&&page.doc.getElementById(l.htmlFor)};
async function waitFor(page,pred,n=40){for(let i=0;i<n&&!pred();i++)await page.click(page.doc.body);assert.ok(pred(),'condition not reached')}

test('page: every menu with its state; a menu without a banner points to Marketing → Banner; staff see nothing',async()=>{
 let banners=0;
 const page=await mountComponent('AdAssets.tsx',{db:fakeDb(),tenantId:T,role:'owner',onOpenBanners:()=>{banners+=1}});
 try{
  await waitFor(page,()=>page.$$('.ad-menu-list .list-row, .ad-menu-list [class*="row"]').length>0||/Köfte Classic Menü/.test(text(page.$('.ad-menu-list'))??''));
  const list=text(page.$('.ad-menu-list'));
  assert.match(list,/Köfte Classic Menü Noch nicht freigegeben/);
  assert.match(list,/11,90 € statt 14,20 €/);
  assert.match(list,/Mini Menü Kein Banner/);
  assert.match(list,/Familien-Box Banner ist ein eigenes Bild/);
  assert.equal(page.$$('button').filter(b=>text(b)==='Erst Banner anlegen').length,2);
  await page.click(page.button('Erst Banner anlegen'));
  assert.equal(banners,1);
 }finally{await page.done()}
 const staff=await mountComponent('AdAssets.tsx',{db:fakeDb(),tenantId:T,role:'staff'});
 try{assert.match(text(staff.doc.body),/Werbemittel geben nur Inhaber und Admins frei/)}finally{await staff.done()}
});

test('page: Social Media with the folder assets and its folders insta, facebook, tiktok; without a logo nothing to download',async()=>{
 const page=await mountComponent('AdAssets.tsx',{db:fakeDb(),tenantId:T,role:'owner'});
 try{
  await waitFor(page,()=>/Kein Logo/.test(text(page.$('.social-assets'))??''));
  const panel=page.$('.social-assets');
  assert.equal(text(panel.querySelector('.panel-title')),'Social Media');
  assert.equal(text(panel.querySelector('.social-root')),'assets');
  assert.deepEqual([...panel.querySelectorAll('.social-folder-title')].map(h=>text(h)),['assets/insta Instagram','assets/facebook Facebook','assets/tiktok TikTok']);
  assert.deepEqual([...panel.querySelectorAll('.social-folder')].map(f=>[...f.querySelectorAll('figcaption')].map(c=>text(c))),[
   ['Profilbild 1080 × 1080 px · PNG','Post-Vorlage 4:5 1080 × 1350 px · PNG','Story-Vorlage 9:16 1080 × 1920 px · PNG'],
   ['Profilbild 1080 × 1080 px · PNG','Titelbild 1640 × 624 px · PNG'],
   ['Profilbild 1080 × 1080 px · PNG','Video-Cover 9:16 1080 × 1920 px · PNG']]);
  assert.match(text(panel),/Für Werbemittel fehlt das Logo des Betriebs/);
  assert.equal([...panel.querySelectorAll('button')].find(b=>text(b)==='ZIP herunterladen').disabled,true);
  assert.equal(panel.querySelectorAll('canvas').length,0,'no image without the logo');
 }finally{await page.done()}
});

test('page: the pack shows the eight images on paper and the template texts with live counters; an over-long text blocks approval',async()=>{
 const db=fakeDb();
 const page=await mountComponent('AdAssets.tsx',{db,tenantId:T,role:'owner'});
 try{
  await waitFor(page,()=>page.button('Werbemittel öffnen'));
  await page.click(page.button('Werbemittel öffnen'));
  assert.equal(text(page.$('.page-header h1')),'Werbemittel für „Köfte Classic Menü“');
  assert.deepEqual(page.$$('.ad-preview figcaption').map(f=>text(f)),['Meta Feed 1:1 1080 × 1080 px · PNG','Meta Feed 4:5 1440 × 1800 px · PNG',
   'Stories, Reels, TikTok 9:16 1080 × 1920 px · PNG','Google Ads 1,91:1 1200 × 628 px · PNG','Google Ads 1:1 1200 × 1200 px · PNG',
   'Google Ads 4:5 960 × 1200 px · PNG','Logo 1:1','Logo 4:1'],'the logo images need the business logo');
  assert.deepEqual(page.$$('.ad-preview canvas').map(c=>[c.width,c.height]),[[216,216],[288,360],[216,384],[240,126],[240,240],[192,240]]);
  assert.match(text(page.doc.body),/Für Werbemittel fehlt das Logo des Betriebs/);
  assert.equal(page.$$('.ad-zone').length,0);
  await page.click(page.$('.panel-actions input[role="switch"]'));
  assert.equal(page.$$('.ad-zone').length,4,'zones of the 9:16 and the three Google images');
  const headline=fieldOf(page,'Überschrift');
  assert.equal(headline.value,'Köfte Classic Menü 11,90 €');
  assert.equal(text(headline.closest('.field').querySelector('.ad-count')),'26/27');
  assert.equal(fieldOf(page,'Post-Text mit Hashtags').value.split('\n\n')[1],'#köfteman #köfte #menü #badnauheim','the business hashtags');
  assert.equal(page.button('Freigeben').disabled,false);
  assert.equal(page.button('ZIP herunterladen').disabled,true,'only an approved pack');
  await typeInto(page,headline,'Köfte Classic Menü nur 11,90 €');
  assert.equal(text(headline.closest('.field').querySelector('.ad-count')),'30/27');
  assert.ok(headline.closest('.field').querySelector('.ad-count').classList.contains('is-over'));
  assert.match(text(page.$('.ad-issues')),/Meta · Überschrift: 30 von höchstens 27 Zeichen\./);
  assert.equal(page.button('Freigeben').disabled,true);
  assert.equal(page.button('Entwurf speichern').disabled,true);
  await page.click(page.button('Aus Vorlage neu erzeugen'));
  assert.equal(fieldOf(page,'Überschrift').value,'Köfte Classic Menü 11,90 €');
  assert.equal(page.button('Freigeben').disabled,false);
  assert.equal(db.calls.filter(c=>/ad_asset_pack/.test(c[0])).length,0,'nothing stored yet');
 }finally{await page.done()}
});

test('page: "Freigeben" stores exactly the shown pack (banner + today\'s offer, contents, texts); then it is approved',async()=>{
 const approve=a=>({data:{id:'p1',productId:a.p_product_id,composition:a.p_composition,lines:a.p_lines,texts:a.p_texts,status:'approved',
  updatedAt:'2026-11-04T17:00:00Z',approvedAt:'2026-11-04T17:00:00Z'},error:null});
 const db=fakeDb({rpc:{approve_ad_asset_pack_v1:approve}});
 const page=await mountComponent('AdAssets.tsx',{db,tenantId:T,role:'admin'});
 try{
  await waitFor(page,()=>page.button('Werbemittel öffnen'));
  await page.click(page.button('Werbemittel öffnen'));
  await typeInto(page,fieldOf(page,'Beschreibung'),'Jetzt bestellen');
  await page.click(page.button('Freigeben'));
  const [[name,args]]=db.calls.filter(c=>/ad_asset_pack/.test(c[0]));
  assert.equal(name,'approve_ad_asset_pack_v1');
  assert.deepEqual({...args,p_texts:undefined},{p_tenant_id:T,p_product_id:U(9),p_composition:{...BANNER,priceCents:1190,singleCents:1420},
   p_lines:['Köfte im Brot','Pommes','Getränk nach Wahl'],p_texts:undefined,p_source:'admin_ui'});
  assert.equal(args.p_texts.meta.description,'Jetzt bestellen');
  assert.deepEqual(copyModule.checkAdCopy(args.p_texts),[]);
  assert.match(text(page.doc.body),/Freigegeben\. Das ZIP enthält jetzt genau diese Bilder und Texte\./);
  assert.match(text(page.$('.page-header')),/Freigegeben am 04\.11\.2026/);
  assert.equal(page.button('Freigeben').disabled,true,'already approved');
  assert.equal(page.button('ZIP herunterladen').disabled,true,'still no logo');
  await page.click(page.button('Zurück'));
  assert.match(text(page.$('.ad-menu-list')),/Köfte Classic Menü Freigegeben/);
  assert.match(text(page.$('.ad-menu-list')),/freigegeben am 04\.11\.2026/);
 }finally{await page.done()}
});

test('page: an approved pack whose price changed is "Veraltet"; its texts are made again with the new price',async()=>{
 const old=m.packComposition(BANNER,{priceCents:1090,singleCents:1420});
 const texts=m.packCopy(old,LINES,BUSINESS);
 const rows={...ROWS,ad_asset_packs:[{id:'p1',product_id:U(9),composition:old,lines:LINES,texts,status:'approved',updated_at:'2026-11-01T10:00:00Z',approved_at:'2026-11-01T10:00:00Z'}]};
 const page=await mountComponent('AdAssets.tsx',{db:fakeDb({rows}),tenantId:T,role:'owner'});
 try{
  await waitFor(page,()=>/Veraltet/.test(text(page.$('.ad-menu-list'))??''));
  await page.click(page.button('Werbemittel öffnen'));
  assert.match(text(page.doc.body),/Freigabe veraltet\. Der Shop-Preis hat sich seit der Freigabe geändert\./);
  assert.equal(fieldOf(page,'Überschrift').value,'Köfte Classic Menü 11,90 €','today\'s price');
  assert.match(text(page.$('.page-header')),/Geändert – neu freigeben/);
  assert.equal(page.button('Freigeben').disabled,false);
  assert.equal(page.button('ZIP herunterladen').disabled,true);
 }finally{await page.done()}
});
