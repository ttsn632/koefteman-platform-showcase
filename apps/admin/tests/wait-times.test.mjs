// Einstellungen -> Öffnungszeiten: pickup and delivery time for the shop header, empty = not shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule as load} from './load-module.mjs';

const {parseWaitMinutes,waitForm,waitUpdate}=await load('../src/waitTimesModel.ts');

test('wait times: empty hides the part, whole minutes 1-240 are saved, anything else is refused',()=>{
 assert.equal(parseWaitMinutes(''),null);
 assert.equal(parseWaitMinutes(' 15 '),15);
 assert.equal(parseWaitMinutes('240'),240);
 for(const bad of ['0','241','12,5','-5','abc'])assert.equal(parseWaitMinutes(bad),undefined,bad);
});
test('wait times: the form round-trips the tenant row and names the invalid field',()=>{
 assert.deepEqual(waitForm({pickup_minutes:15,delivery_minutes:null}),{pickup:'15',delivery:''});
 assert.deepEqual(waitForm(null),{pickup:'',delivery:''});
 assert.deepEqual(waitUpdate({pickup:'15',delivery:''}),{update:{pickup_minutes:15,delivery_minutes:null},error:''});
 assert.match(waitUpdate({pickup:'15',delivery:'999'}).error,/^Lieferzeit:/);
 assert.equal(waitUpdate({pickup:'x',delivery:'40'}).update,null);
});
