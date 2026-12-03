// Ad texts of the Werbemittel pack (src/adCopy.ts, docs/WERBETEXTE.md): fixed German templates from the menu's facts,
// every platform limit (counted in code points after NFC), the fallback chains (shorter variants, contents shortened by
// whole items, never inside a word), the "statt" rule of the banner (savingShown), long menu names and umlauts, the
// hashtag list (parse, default, TikTok and post) and the setting on the tenant row (tenants.ad_hashtags). No AI, no
// network, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule as load} from './load-module.mjs';

const m=await load('../src/adCopy.ts');
const {AD_LIMITS:L}=m;
const KOEFTEMAN_TAGS=['#köfteman','#köfte','#menü','#badnauheim'];
// The report's sample: Köfte Classic Menü, 11,90 € statt 14,20 €.
const sample=(over={})=>({title:'Köfte Classic Menü',lines:['Köfte im Brot','Pommes','Getränk nach Wahl'],priceCents:1190,singleCents:1420,
 showSaving:true,business:'Köfteman',domain:'koefteman.de',hashtags:KOEFTEMAN_TAGS,...over});
const len=t=>[...t.normalize('NFC')].length;
// Every text of a pack with its limit.
const texts=c=>[...c.google.headlines.map(t=>[t,L.googleHeadline]),[c.google.longHeadline,L.googleLongHeadline],
 ...c.google.descriptions.map(t=>[t,L.googleDescription]),...(c.google.businessName?[[c.google.businessName,L.googleBusinessName]]:[]),
 [c.meta.primaryText,L.metaPrimaryText],[c.meta.headline,L.metaHeadline],[c.meta.description,L.metaDescription],
 [c.tiktok.caption,L.tiktokCaption],[c.post.caption,L.postCaption]];
const allText=c=>texts(c).map(([t])=>t).join('\n');
const assertValid=(c,label)=>{
 for(const [t,limit] of texts(c)){assert.ok(t&&len(t)<=limit,`${label}: "${t}" (${len(t)}/${limit})`);assert.equal(t,t.normalize('NFC'),`${label}: not NFC`)}
 assert.ok(c.google.headlines.length>=3&&c.google.headlines.length<=5,`${label}: ${c.google.headlines.length} headlines`);
 assert.ok(c.google.descriptions.length>=2&&c.google.descriptions.length<=3,`${label}: ${c.google.descriptions.length} descriptions`);
 assert.deepEqual(m.checkAdCopy(c),[],label);
};

test('limits: the platform limits of the pack',()=>{
 assert.deepEqual({...L},{googleHeadline:30,googleLongHeadline:90,googleDescription:90,googleBusinessName:25,metaPrimaryText:125,
  metaHeadline:27,metaDescription:27,tiktokCaption:100,postCaption:2200});
 assert.equal(m.MAX_HASHTAGS,30);
});

test('sample: the report sample gives exactly these texts, each within its limit',()=>{
 const c=m.adCopy(sample());
 assert.deepEqual(c,{
  google:{headlines:['Köfte Classic Menü','Köfte Classic Menü 11,90 €','Nur 11,90 € statt 14,20 €','Jetzt online bestellen','Köfte im Brot + Pommes'],
   longHeadline:'Köfte Classic Menü: Köfte im Brot, Pommes und Getränk nach Wahl für 11,90 €',
   descriptions:['Köfte im Brot, Pommes und Getränk nach Wahl. Jetzt bei Köfteman online bestellen.',
    'Nur 11,90 € statt 14,20 € einzeln. Direkt im Shop von Köfteman bestellen.','Köfte Classic Menü auf koefteman.de bestellen.'],
   businessName:'Köfteman'},
  meta:{primaryText:'Köfte Classic Menü: Köfte im Brot, Pommes und Getränk nach Wahl für nur 11,90 € statt 14,20 €. Jetzt online bestellen!',
   headline:'Köfte Classic Menü 11,90 €',description:'Nur 11,90 € statt 14,20 €'},
  tiktok:{caption:'Köfte Classic Menü für 11,90 € statt 14,20 € – jetzt online bestellen! #köfteman #köfte #menü'},
  post:{caption:'Köfte Classic Menü: Köfte im Brot, Pommes und Getränk nach Wahl für nur 11,90 € statt 14,20 €. Jetzt online bestellen auf koefteman.de!\n\n#köfteman #köfte #menü #badnauheim'},
 });
 assertValid(c,'sample');
 assert.ok(!c.google.headlines.some(h=>h.includes('!')),'Google headline with "!"');
 assert.equal(m.adCopy(sample()).tiktok.caption,c.tiktok.caption,'not deterministic');
});

test('limits: every text of many menus stays within its limit, with at least 3 headlines and 2 descriptions',()=>{
 const titles=['Mini','Köfte Classic Menü','Familien-Box XXL für vier','Großes Familien-Grillfest-Menü für die ganze Woche mit Freunden',
  'Donnerstagsüberraschungsmenükombinationsangebot','Ärger-Öl-Übermaß-Menü ßß'];
 const lineSets=[[],['Köfte'],['Köfte im Brot','Pommes','Getränk nach Wahl'],['4 × Köfte im Brot mit extra scharfer Soße','2 × große Pommes rot-weiß',
  'Getränk nach Wahl','Dessert nach Wahl','Salat nach Wahl','Soße nach Wahl'],['Riesenportionköftetellermitallemdrumunddran'.repeat(3)]];
 const businesses=['Köfteman','Restaurant Roma Bad Nauheim am Kurpark','Gasthaus „Zum goldenen Löwen“ – seit 1890 in Friedberg','X'];
 const prices=[[590,null],[1190,1420],[1290,1290],[99999,123456],[3990,4780]];
 const tagSets=[[],KOEFTEMAN_TAGS,Array.from({length:30},(_,i)=>`#hashtagnummer${i}mitlängeremtext`)];
 let n=0;
 for(const title of titles)for(const lines of lineSets)for(const business of businesses)for(const [priceCents,singleCents] of prices)
  for(const domain of [null,'koefteman.de','eine-sehr-lange-domain-fuer-einen-test.example'])for(const hashtags of tagSets){
   const input={title,lines,priceCents,singleCents,showSaving:true,business,domain,hashtags};
   assertValid(m.adCopy(input),JSON.stringify(input));n++;
  }
 assert.ok(n>2000);
});

test('fallbacks: a long menu name gives way to "Menü für <Preis>" and texts without the name, never a cut name',()=>{
 const title='Großes Familien-Grillfest-Menü für die ganze Woche';
 const c=m.adCopy(sample({title}));
 assert.equal(c.google.headlines[0],'Menü für 11,90 €');
 assert.ok(!c.google.headlines.some(h=>h.includes('Großes')&&h!==title),'a shortened title as headline');
 assert.equal(c.meta.headline,'Menü für 11,90 €');
 assert.equal(c.google.longHeadline,`${title}: Köfte im Brot und mehr für 11,90 €`);
 // Every text either contains the whole title or none of its words that the templates do not use themselves.
 for(const [t] of texts(c))assert.ok(t.includes(title)||!/Großes|Familien|Grillfest|Woche/.test(t),`cut title in "${t}"`);
 assertValid(c,'long title');
});

test('fallbacks: the contents are shortened by whole items with "und mehr", never inside a word',()=>{
 assert.deepEqual(m.contentVariants(['A','B','C']),['A, B und C','A, B und mehr','A und mehr']);
 assert.deepEqual(m.contentVariants(['A']),['A']);
 assert.deepEqual(m.contentVariants([]),[]);
 assert.equal(m.germanList(['A','B']),'A und B');
 const lines=['4 × Köfte im Brot mit extra scharfer Soße','2 × große Pommes rot-weiß','Getränk nach Wahl','Dessert nach Wahl'];
 const c=m.adCopy(sample({lines,title:'Familien-Box'}));
 assert.equal(c.google.longHeadline,'Familien-Box: 4 × Köfte im Brot mit extra scharfer Soße und mehr für 11,90 €');
 assert.equal(c.google.descriptions[0],'4 × Köfte im Brot mit extra scharfer Soße und mehr. Jetzt bei Köfteman online bestellen.');
 // A content list in any text is a whole prefix of the lines, ending in "und mehr" or the last line.
 for(const [t] of texts(c))for(const line of lines.map(l=>l.split(' ').at(-1)))assert.ok(!t.includes(`${line.slice(0,-1)} `),`cut word in "${t}"`);
 assertValid(c,'long contents');
});

test('fallbacks: shortenAtWord ends after a whole word without a dangling separator; null when the first word is too long',()=>{
 assert.equal(m.shortenAtWord('Restaurant Roma Bad Nauheim am Kurpark',25),'Restaurant Roma Bad');
 assert.equal(m.shortenAtWord('Köfte im Brot, Pommes und Getränk',16),'Köfte im Brot');
 assert.equal(m.shortenAtWord('Köfte + Pommes',8),'Köfte');
 assert.equal(m.shortenAtWord('Kurz',30),'Kurz');
 assert.equal(m.shortenAtWord('Donnerstagsüberraschungsmenü',10),null);
 assert.equal(m.pick(5,'zu lang','',null,false,'  ok  '),'ok');
 assert.equal(m.pick(1,'zu lang'),null);
 const c=m.adCopy(sample({business:'Gasthausbetriebsgesellschaftmbh Friedberg'}));
 assert.equal(c.google.businessName,null,'a business name that cannot be shortened at a word is left for the owner');
 assert.deepEqual(m.checkAdCopy(c),[{field:'google.businessName',problem:'Text fehlt.'}]);
});

test('statt: the old price appears only when the banner shows it (showSaving and the single sum above the price), always after the price',()=>{
 const shown=m.adCopy(sample());
 const all=allText(shown);
 // Google headline 3 and description 2, Meta primary text and description, TikTok, post.
 assert.equal(all.match(/statt/g).length,6);
 assert.equal(all.match(/statt (\d|,| |€)+/g).every(s=>s.trim()==='statt 14,20 €'),true);
 for(const s of all.split('statt').slice(0,-1))assert.match(s,/11,90 € $/,'statt without the price before it');
 for(const over of [{showSaving:false},{singleCents:null},{singleCents:1190},{singleCents:1000}]){
  const c=m.adCopy(sample(over));
  assert.ok(!/statt|14,20|einzeln/.test(allText(c)),`${JSON.stringify(over)}: ${allText(c)}`);
  assert.equal(c.meta.description,'Jetzt online bestellen');
  assert.equal(c.google.descriptions[1],'Köfte Classic Menü für 11,90 €. Direkt im Shop von Köfteman bestellen.');
  assertValid(c,JSON.stringify(over));
 }
 // Whole euros as the banner prints them.
 const whole=m.adCopy(sample({priceCents:2400,singleCents:2990}));
 assert.equal(whole.google.headlines[2],'Nur 24 € statt 29,90 €');
});

test('umlauts: decomposed input is published in NFC and counted in code points, so ä/ö/ü/ß count once',()=>{
 const nfd='Ko\u0308fte A\u0308rger Menu\u0308 Straße'.normalize('NFD');
 assert.equal(m.textLength(nfd),nfd.normalize('NFC').length);
 assert.equal(m.textLength('Köfte'.normalize('NFD')),5);
 assert.equal(m.tidy('  Köfte \n  Menü  '.normalize('NFD')),'Köfte Menü');
 // A title of exactly 30 characters with umlauts is still a headline, typed in NFD or NFC.
 const title='Ärger Öl Übermaß Köfte Süßmenü';
 assert.equal([...title].length,30);
 for(const t of [title,title.normalize('NFD')]){
  const c=m.adCopy(sample({title:t,lines:['Köfte im Brot','Getränk nach Wahl'].map(l=>l.normalize('NFD')),hashtags:['#köfte'.normalize('NFD'),'#menü']}));
  assert.equal(c.google.headlines[0],title);
  assert.equal(c.tiktok.caption.normalize('NFC'),c.tiktok.caption);
  assertValid(c,'umlauts');
 }
 // One over the limit falls back.
 assert.equal(m.adCopy(sample({title:`${title}X`})).google.headlines[0],'Menü für 11,90 €');
});

test('hashtags: the admin field accepts spaces, commas and line breaks, # optional, umlauts; refuses other characters and more than 30',()=>{
 assert.deepEqual(m.parseHashtags('#köfteman köfte, #menü\n#badnauheim'),{tags:KOEFTEMAN_TAGS,problem:null});
 assert.deepEqual(m.parseHashtags(''),{tags:[],problem:null});
 assert.deepEqual(m.parseHashtags('#Köfte #köfte ##menü').tags,['#Köfte','#menü'],'duplicates ignoring case are dropped');
 assert.deepEqual(m.parseHashtags('#ko\u0308fte').tags,['#köfte'],'NFC');
 assert.deepEqual(m.parseHashtags('#bad_nauheim2026').tags,['#bad_nauheim2026']);
 for(const bad of ['#bad-nauheim','#köfte!','#','#a.b',`#${'x'.repeat(50)}`])assert.match(m.parseHashtags(bad).problem??'',/kein gültiger Hashtag/,bad);
 assert.equal(m.parseHashtags(`#${'x'.repeat(49)}`).problem,null);
 assert.match(m.parseHashtags(Array.from({length:31},(_,i)=>`#t${i}`).join(' ')).problem,/Höchstens 30/);
 assert.equal(m.parseHashtags(Array.from({length:30},(_,i)=>`#t${i}`).join(' ')).problem,null);
});

test('hashtags: without an own list a business uses its name as one tag; an empty list means none',()=>{
 assert.deepEqual(m.defaultHashtags('Köfteman'),['#köfteman']);
 assert.deepEqual(m.defaultHashtags('Restaurant Roma'),['#restaurantroma']);
 assert.deepEqual(m.defaultHashtags('Gasthaus „Zum Löwen“ & Co.'),['#gasthauszumlöwenco']);
 assert.deepEqual(m.defaultHashtags('Ko\u0308fteman'),['#köfteman']);
 assert.deepEqual(m.defaultHashtags('!!!'),[]);
 assert.equal(m.defaultHashtags('x'.repeat(80))[0].length,50);
 assert.deepEqual(m.effectiveHashtags(null,'Restaurant Roma'),['#restaurantroma']);
 assert.deepEqual(m.effectiveHashtags(undefined,'Roma'),['#roma']);
 assert.deepEqual(m.effectiveHashtags([],'Roma'),[]);
 assert.deepEqual(m.effectiveHashtags(KOEFTEMAN_TAGS,'Köfteman'),KOEFTEMAN_TAGS);
 for(const t of [...m.defaultHashtags('Köfteman'),...KOEFTEMAN_TAGS])assert.ok(m.isHashtag(t),t);
});

test('hashtags: TikTok keeps the hashtags from the front that fit in 100 characters; the post carries all; invalid ones are skipped',()=>{
 assert.equal(m.adCopy(sample({showSaving:false})).tiktok.caption,'Köfte Classic Menü für 11,90 € – jetzt online bestellen! #köfteman #köfte #menü #badnauheim');
 assert.equal(m.adCopy(sample({hashtags:[]})).tiktok.caption,'Köfte Classic Menü für 11,90 € statt 14,20 € – jetzt online bestellen!');
 assert.equal(m.adCopy(sample({hashtags:[]})).post.caption,'Köfte Classic Menü: Köfte im Brot, Pommes und Getränk nach Wahl für nur 11,90 € statt 14,20 €. Jetzt online bestellen auf koefteman.de!');
 assert.equal(m.adCopy(sample({hashtags:['#köfteman','kein tag','#bad-nauheim','#menü']})).post.caption.split('\n\n')[1],'#köfteman #menü');
 // A long first tag: the next shorter body that still carries it (here without the "statt" part).
 const longTag=`#${'x'.repeat(49)}`;
 assert.equal(m.adCopy(sample({hashtags:[longTag]})).tiktok.caption,`Köfte Classic Menü für 11,90 € – jetzt bestellen! ${longTag}`);
 // A long title: "Menü für <Preis>" with the tag.
 const title='Großes Familien-Grillfest-Menü für die ganze Woche';
 assert.equal(m.adCopy(sample({title,hashtags:[longTag]})).tiktok.caption,`Menü für 11,90 € – jetzt bestellen! ${longTag}`);
 // Thirty tags: all in the post, the first ones under TikTok.
 const tags=Array.from({length:30},(_,i)=>`#tag${i}`);
 const c=m.adCopy(sample({hashtags:tags}));
 assert.equal(c.post.caption.split('\n\n')[1],tags.join(' '));
 const body='Köfte Classic Menü für 11,90 € statt 14,20 € – jetzt online bestellen!';
 const kept=c.tiktok.caption.slice(body.length+1).split(' ');
 assert.ok(c.tiktok.caption.startsWith(`${body} #tag0`));
 assert.deepEqual(kept,tags.slice(0,kept.length),'not the first tags in order');
 assert.ok(len(`${c.tiktok.caption} ${tags[kept.length]}`)>100,'one more tag would still fit');
 assertValid(c,'30 tags');
 // Default of another business.
 assert.ok(m.adCopy(sample({business:'Restaurant Roma',hashtags:m.effectiveHashtags(null,'Restaurant Roma')})).tiktok.caption.endsWith(' #restaurantroma'));
});

test('without a domain the texts name the business instead; without a business name no text says "bei"',()=>{
 const c=m.adCopy(sample({domain:null}));
 assert.equal(c.google.descriptions[2],'Köfte Classic Menü direkt im Shop von Köfteman bestellen.');
 assert.match(c.post.caption,/Jetzt online bestellen bei Köfteman!/);
 assertValid(c,'no domain');
 const nameless=m.adCopy(sample({business:'  ',domain:null}));
 assert.ok(!/ bei | von \.|bei !|  /.test(allText(nameless)),allText(nameless));
 assert.equal(nameless.google.businessName,null);
 const untitled=m.adCopy(sample({title:'  '}));
 assert.equal(untitled.google.headlines[0],'Menü');
 assert.ok(!/(^|\n): /.test(allText(untitled)),allText(untitled));
 assertValid(untitled,'no title');
});

test('checker: names texts over their limit, missing texts, too few or duplicate headlines and "!" in a headline',()=>{
 const c=m.adCopy(sample());
 const broken={...c,google:{...c.google,headlines:['Köfte!','köfte!'],longHeadline:'x'.repeat(91),descriptions:['ok']},
  meta:{...c.meta,primaryText:'o\u0308'.repeat(125),headline:''},tiktok:{caption:'y'.repeat(101)},
  post:{caption:`Text ${Array.from({length:31},(_,i)=>`#t${i}`).join(' ')}`}};
 assert.deepEqual(m.checkAdCopy(broken),[
  {field:'google.headlines',problem:'Mindestens 3 Anzeigentitel.'},
  {field:'google.headlines',problem:'Zwei Anzeigentitel sind gleich.'},
  {field:'google.headlines',problem:'Google erlaubt im Anzeigentitel kein Ausrufezeichen.'},
  {field:'google.longHeadline',limit:90,length:91},
  {field:'google.descriptions',problem:'Mindestens 2 Beschreibungen.'},
  {field:'meta.headline',problem:'Text fehlt.'},
  {field:'tiktok.caption',limit:100,length:101},
  {field:'post.caption',problem:'Höchstens 30 Hashtags.'}]);
 // 125 x "ö" typed decomposed is 125 characters, not 250.
 assert.ok(!m.checkAdCopy(broken).some(i=>i.field==='meta.primaryText'));
});

// A fake Supabase client: records the calls and answers with the given result.
function fakeDb(result){
 const calls=[];
 const chain={select(c){calls.push(['select',c]);return chain},update(v){calls.push(['update',v]);return chain},eq(k,v){calls.push(['eq',k,v]);return chain},
  maybeSingle(){return Promise.resolve(result)}};
 return {calls,from(t){calls.push(['from',t]);return chain}};
}
test('setting: load and save the tenant row; null returns to the default, a filtered row or a refused check is explained in German',async()=>{
 let db=fakeDb({data:{name:'Köfteman',ad_hashtags:KOEFTEMAN_TAGS},error:null});
 assert.deepEqual(await m.loadAdHashtags(db,'t-1'),{business:'Köfteman',stored:KOEFTEMAN_TAGS});
 assert.deepEqual(db.calls,[['from','tenants'],['select','name,ad_hashtags'],['eq','id','t-1']]);
 assert.deepEqual(await m.loadAdHashtags(fakeDb({data:{name:'Roma',ad_hashtags:null},error:null}),'t-2'),{business:'Roma',stored:null});
 await assert.rejects(m.loadAdHashtags(fakeDb({data:null,error:{message:'kaputt'}}),'t-1'),/kaputt/);

 db=fakeDb({data:{ad_hashtags:['#köfte']},error:null});
 assert.deepEqual(await m.saveAdHashtags(db,'t-1',['#köfte']),['#köfte']);
 assert.deepEqual(db.calls,[['from','tenants'],['update',{ad_hashtags:['#köfte']}],['eq','id','t-1'],['select','ad_hashtags']]);
 db=fakeDb({data:{ad_hashtags:null},error:null});
 assert.equal(await m.saveAdHashtags(db,'t-1',null),null);
 assert.deepEqual(db.calls[1],['update',{ad_hashtags:null}]);
 await assert.rejects(m.saveAdHashtags(fakeDb({data:null,error:null}),'t-1',[]),/Nur Inhaber und Admins/);
 await assert.rejects(m.saveAdHashtags(fakeDb({data:null,error:{code:'42501',message:'permission denied'}}),'t-1',[]),/Nur Inhaber und Admins/);
 await assert.rejects(m.saveAdHashtags(fakeDb({data:null,error:{code:'23514',message:'check'}}),'t-1',['#x']),/nicht das richtige Format/);
});

test('setting: Einstellungen has the section "Werbetexte"',async()=>{
 const {SETTINGS_SECTIONS,isSettingsSection}=await load('../src/settingsModel.ts');
 assert.deepEqual(SETTINGS_SECTIONS.find(s=>s.id==='ads'),{id:'ads',label:'Werbetexte',icon:'promotions'});
 assert.ok(isSettingsSection('ads'));
});
