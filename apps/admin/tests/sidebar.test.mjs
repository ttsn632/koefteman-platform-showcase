// Admin sidebar: collapsed choice is remembered per browser and survives missing or throwing storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const model=await loadModule('../src/sidebarModel.ts');
const memory=(initial={})=>{const data={...initial};return{data,getItem:k=>k in data?data[k]:null,setItem:(k,v)=>{data[k]=String(v)}}};
const broken={getItem(){throw new Error('SecurityError')},setItem(){throw new Error('QuotaExceededError')}};

test('a saved choice decides the initial state',()=>{
 assert.equal(model.initialSidebarCollapsed(memory({[model.sidebarCollapsedKey]:'1'})),true);
 assert.equal(model.initialSidebarCollapsed(memory({[model.sidebarCollapsedKey]:'0'})),false);
});
test('without a saved choice the sidebar starts expanded',()=>{
 assert.equal(model.initialSidebarCollapsed(memory()),false);
 assert.equal(model.initialSidebarCollapsed(memory({[model.sidebarCollapsedKey]:'garbage'})),false);
});
test('missing or throwing storage starts expanded and saving does not throw',()=>{
 for(const storage of [null,undefined,broken]){
  assert.equal(model.initialSidebarCollapsed(storage),false);
  assert.doesNotThrow(()=>model.saveSidebarCollapsed(storage,true));
 }
});
test('saving round-trips through the same key',()=>{
 const storage=memory();
 model.saveSidebarCollapsed(storage,true);
 assert.equal(storage.data[model.sidebarCollapsedKey],'1');
 assert.equal(model.initialSidebarCollapsed(storage),true);
 model.saveSidebarCollapsed(storage,false);
 assert.equal(model.initialSidebarCollapsed(storage),false);
});
