// Guards the static holding page: the three public pages ship as assets, nothing
// loads from another origin, and the Worker stays off workers.dev and Preview URLs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const root=new URL('../',import.meta.url);
const config=JSON.parse(readFileSync(new URL('wrangler.jsonc',root),'utf8').replace(/^\s*\/\/.*$/gm,''));
const assets=new URL(`${config.assets.directory.replace(/^\.\//,'')}/`,root);
const read=file=>readFileSync(new URL(file,assets),'utf8');

test('wrangler config disables workers.dev and preview URLs and has no routes',()=>{
 assert.equal(config.name,'koefteman-landing');
 assert.equal(config.workers_dev,false);
 assert.equal(config.preview_urls,false);
 assert.equal(config.routes,undefined);
 assert.equal(config.route,undefined);
 assert.equal(config.main,undefined);
});

for(const [file,heading] of [['index.html','Köfteman'],['impressum.html','Impressum'],['datenschutz.html','Datenschutz']]){
 test(`${file} is served with German content and legal links`,()=>{
  const html=read(file);
  assert.match(html,/<html lang="de">/);
  assert.match(html,new RegExp(`<h1>${heading}`));
  assert.match(html,/href="\/impressum"/);
  assert.match(html,/href="\/datenschutz"/);
 });
}

test('impressum carries the operator data',()=>{
 const html=read('impressum.html');
 for(const text of ['Inhaber: Max Mustermann','Musterstraße 1','12345 Musterstadt','0000 0000000','info@koefteman.de','DE000000000','§ 18 Abs. 2 MStV'])assert.ok(html.includes(text),text);
 assert.doesNotMatch(html,/Geschäftsführer/);
});

test('assets make no requests to other origins',()=>{
 for(const file of readdirSync(assets).filter(name=>/\.(html|css)$/.test(name))){
  const source=read(file);
  assert.doesNotMatch(source,/(src|href)="(https?:)?\/\/(?!datenschutz\.hessen\.de)/,file);
  assert.doesNotMatch(source,/url\(\s*['"]?(https?:)?\/\//,file);
  assert.doesNotMatch(source,/<script/i,file);
 }
});
