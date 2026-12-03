// Images of option items (src/optionImageModel.ts, docs/OPTION_RULES.md "Bilder der Optionen"): the products the options
// stand for, the ways a name is written as a file name, and the assignment of several files by name: exact matches
// only, everything else listed with its reason (no option, several options, several files, not an image). Synthetic
// file names only; no network. The upload itself is the product photo pipeline (product-photos.test.mjs), the
// editor and the bulk sheet are mounted in edit-dialogs.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/optionImageModel.ts');
// The 14 ingredients and sauces of the restaurant and the file names the owner uses for them.
const NAMES=['Petersilie','Sumak-Zwiebel','Eisbergsalat','Tomate','Schmorzwiebel','Jalapeño','Hummus','Chili-Öl','Ketchup','Mayo','Knoblauchsoße','Joghurtsoße','Samurai-Soße','Sweet Chili'];
const FILES=['petersilie.png','sumak-zwiebel.png','eisbergsalat.png','tomate.png','schmorzwiebel.png','jalapeno.png','hummus.png','chili-oel.png','ketchup.png','mayo.png',
 'knoblauchsosse.png','joghurtsosse.png','samurai-sosse.png','sweet-chili.png'];
const targets=NAMES.map((name,i)=>({productId:`p${i}`,name}));
const file=(name,type='image/png')=>({name,type});

test('file names: lower case, "-" between words, ß as ss, accents dropped, umlauts as ae/oe/ue or without the e',()=>{
 assert.deepEqual(m.optionNameKeys('Sumak-Zwiebel'),['sumak-zwiebel']);
 assert.deepEqual(m.optionNameKeys('Chili-Öl'),['chili-oel','chili-ol']);
 assert.deepEqual(m.optionNameKeys('Knoblauchsoße'),['knoblauchsosse']);
 assert.deepEqual(m.optionNameKeys('Jalapeño'),['jalapeno']);
 assert.deepEqual(m.optionNameKeys('Sweet  Chili '),['sweet-chili']);
 assert.equal(m.fileNameKey('Sumak_Zwiebel.PNG'),'sumak-zwiebel');
 assert.equal(m.fileNameKey('chili öl.webp'),'chili-ol');
 assert.equal(m.fileNameKey('sweet.chili.jpg'),'sweet-chili');
 assert.equal(m.suggestedFileName('Samurai-Soße'),'samurai-sosse.png');
});

test('bulk: the 14 files of the owner each find their ingredient or sauce',()=>{
 const {matched,unmatched}=m.matchImageFiles(FILES.map(n=>file(n)),targets);
 assert.deepEqual(unmatched,[]);
 assert.deepEqual(matched.map(x=>[x.file.name,x.name]),FILES.map((n,i)=>[n,NAMES[i]]));
 assert.deepEqual(m.matchImageFiles([file('Chili-Öl.png'),file('KNOBLAUCHSOSSE.JPG','image/jpeg')],targets).matched.map(x=>x.productId),['p7','p10'],'spelled like the name works too');
});

test('bulk: nothing is guessed: unknown names, several options, several files and other files are listed with the reason',()=>{
 const two=[...targets,{productId:'x',name:'Chili Öl'}];
 const {matched,unmatched}=m.matchImageFiles([file('pommes.png'),file('chili-oel.png'),file('tomate.png'),file('tomate.jpg','image/jpeg'),file('mayo.txt','text/plain'),
  file('ketchu.png'),file('ketchup.png')],two);
 assert.deepEqual(matched.map(x=>x.file.name),['ketchup.png']);
 assert.deepEqual(unmatched.map(x=>[x.file.name,x.reason]),[
  ['pommes.png','keine Option mit diesem Namen'],
  ['chili-oel.png','passt zu mehreren Optionen: Chili-Öl, Chili Öl'],
  ['tomate.png','mehrere Dateien für „Tomate“'],
  ['tomate.jpg','mehrere Dateien für „Tomate“'],
  ['mayo.txt','kein Bild'],
  ['ketchu.png','keine Option mit diesem Namen']]);
 assert.deepEqual(m.matchImageFiles([file('mayo.png'),file('mayo.txt','text/plain')],targets).matched.map(x=>x.file.name),['mayo.png'],'a non-image does not block the image');
});

test('targets: the products of the options, once each, in group and option order; free-text options and unknown products left out',()=>{
 const groups=[{id:'g1'},{id:'g2'}];
 const items=[{group_id:'g1',linked_product_id:'b',sort_order:2},{group_id:'g1',linked_product_id:'a',sort_order:1},{group_id:'g1',linked_product_id:null,sort_order:0},
  {group_id:'g2',linked_product_id:'a',sort_order:0},{group_id:'g2',linked_product_id:'gone',sort_order:1},{group_id:'other',linked_product_id:'c',sort_order:0}];
 const products=[{id:'a',name:'Ketchup'},{id:'b',name:'Mayo'},{id:'c',name:'Cola'}];
 assert.deepEqual(m.optionImageTargets(groups,items,products),[{productId:'a',name:'Ketchup'},{productId:'b',name:'Mayo'}]);
});
