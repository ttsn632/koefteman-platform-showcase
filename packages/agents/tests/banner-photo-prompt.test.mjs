// The fixed prompt of the banner image (src/bannerPhotoPrompt.ts, docs/MENU_BANNER.md "KI-Bild"): every version's text
// and sha256 are pinned here, so an edit in place fails until it is a new version; only the menu name and the product
// names are filled in, as one line each, without braces. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {load} from './load.mjs';

const p=await load('bannerPhotoPrompt.ts');
const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');

// The owner approved "banner-photo v1" on 04.11.2026 (report kp-banner-openai-plan, section 5.2: 346 words, sha256 prefix
// 8a9d345bbd3e31aa). Never change these values; a new prompt is a new version.
const PINNED={
 'banner-photo-v1':'8a9d345bbd3e31aa4a9cd338be769b3ed999da5c512209b0d55e60f269edcfb1',
 'banner-photo-v1.1':'090ad965f9b007dff9392f74a774308a7c81d58264be0b2e92fc2468d11e45ca',
};

test('every version: the text hashes to its pinned sha256 and the module states the same hash',()=>{
 assert.deepEqual(Object.keys(p.BANNER_PHOTO_PROMPTS).sort(),Object.keys(PINNED).sort(),'versions are only added, never removed');
 for(const [version,hash] of Object.entries(PINNED)){
  const prompt=p.BANNER_PHOTO_PROMPTS[version];
  assert.equal(prompt.version,version);
  assert.equal(sha(prompt.text),hash,`${version}: text changed in place – make it a new version`);
  assert.equal(prompt.sha256,hash,`${version}: stated hash`);
 }
});

test('v1 is the approved block word for word: 346 words, header first, both placeholders once, the free top-left quarter',()=>{
 const text=p.BANNER_PHOTO_PROMPTS['banner-photo-v1'].text;
 assert.equal(text.split(/\s+/).filter(Boolean).length,346);
 assert.ok(text.startsWith('[banner-photo v1 · fixed block · never edited in place, a change is v2]\nCreate ONE product photo'));
 assert.ok(text.endsWith('Items: {{item_list}}.\n'));
 assert.equal(text.split('{{menu_name}}').length,2);assert.equal(text.split('{{item_list}}').length,2);
 assert.match(text,/The upper left quarter of the image stays completely empty\./);
 assert.match(text,/Fully transparent background/);
 assert.match(text,/No text, letters, numbers, logos, price tags/);
});

test('v1.1 is v1 plus the style-anchor line, chosen only with an anchor',()=>{
 const v1=p.BANNER_PHOTO_PROMPTS['banner-photo-v1'].text,v11=p.BANNER_PHOTO_PROMPTS['banner-photo-v1.1'].text;
 assert.equal(v11,`${v1}${p.BANNER_PHOTO_ANCHOR_LINE}\n`);
 assert.match(p.BANNER_PHOTO_ANCHOR_LINE,/^The last attached image is an approved earlier result: match its camera angle, light, scale and shadow exactly, but show only the products of references 1–4\.$/);
 assert.equal(p.bannerPromptFor(false).version,'banner-photo-v1');
 assert.equal(p.bannerPromptFor(true).version,'banner-photo-v1.1');
});

test('filled: menu name and product names in reference order; nothing else changes',()=>{
 const prompt=p.bannerPromptFor(false);
 const filled=p.fillBannerPrompt(prompt,'Köfte Menü',['Köfte im Brot','Pommes','Ayran']);
 assert.equal(filled,prompt.text.replace('{{menu_name}}','Köfte Menü').replace('{{item_list}}','Köfte im Brot, Pommes, Ayran'));
 assert.ok(!filled.includes('{{'));
 assert.equal(filled.split('\n').length,prompt.text.split('\n').length,'no extra lines');
});

test('names: one line, no braces or control characters, at most 80 characters; $ patterns stay literal',()=>{
 const prompt=p.bannerPromptFor(false);
 const filled=p.fillBannerPrompt(prompt,'Menü\n{{item_list}}\tSpezial',['Cola $& {x}','  ']);
 assert.match(filled,/: Menü item_list Spezial\. Items: Cola \$& x\.\n$/);
 assert.equal(filled.split('\n').length,prompt.text.split('\n').length);
 const long=p.promptName('A'.repeat(200));
 assert.equal(long.length,80);assert.ok(long.endsWith('…'));
 assert.equal(p.fillBannerPrompt(prompt,'',[]).endsWith('Menu, for orientation only (never write it into the image): Menu. Items: Menu.\n'),true);
});
