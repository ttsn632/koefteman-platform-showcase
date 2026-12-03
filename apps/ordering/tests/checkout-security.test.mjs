// Contract checks that run with Node's built-in test runner, without secrets.
// These are static regression checks, not substitutes for isolated integration tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const worker=readFileSync(new URL('../src/worker.ts',import.meta.url),'utf8');
const flow=readFileSync(new URL('../src/CheckoutFlow.tsx',import.meta.url),'utf8');
const migration=readFileSync(new URL('../../../supabase/migrations/202610080001_dev002_checkout_security.sql',import.meta.url),'utf8');
test('both checkout routes require server-side capability claim',()=>{
 assert.match(worker,/claim\(req,env,'stripe'\)/);
 assert.match(worker,/claim\(req,env,'paypal'\)/);
 assert.match(worker,/claim_checkout_attempt_v1/);
 assert.match(worker,/if\(!body\?\.orderId\|\|!body.tenantId\|\|!body.checkoutToken\)/);
});
test('order creation issues a checkout token',()=>{
 assert.match(flow,/checkoutToken:created.checkoutToken/);
 assert.match(migration,/extensions\.gen_random_bytes\(32\)/);
 assert.match(migration,/extensions\.digest\(v_token,'sha256'\)/);
 assert.match(migration,/interval '15 minutes'/);
});
test('capability is order-tenant scoped, expires and is serialized',()=>{
 assert.match(migration,/order_id=p_order_id and tenant_id=p_tenant_id and token_hash=extensions\.digest/);
 assert.match(migration,/for update/);
 assert.match(migration,/v_cap.expires_at <= now\(\)/);
 assert.match(migration,/order_id uuid not null unique/);
});
test('provider requests carry persisted attempt idempotency key',()=>{
 assert.match(worker,/'idempotency-key':attempt.id/);
 assert.match(worker,/'paypal-request-id':attempt.id/);
});
test('webhooks validate signatures and use tenant-bound DB status machine',()=>{
 assert.match(worker,/verifyStripeSignature\(raw,signature/);
 assert.match(worker,/verification_status!=='SUCCESS'/);
 assert.match(migration,/provider_account=p_account and provider_reference=p_reference/);
 assert.match(migration,/v_current in \('paid','refunded'\)/);
 assert.match(migration,/primary key \(provider, provider_account, event_id\)/);
});
test('PayPal capture requires atomic reservation',()=>{
 assert.match(migration,/capture_started_at is not null/);
});

test('only first serialized claim can initiate provider checkout',()=>{
 assert.match(migration,/v_may_initiate boolean := false/);
 assert.match(migration,/returning \* into v_attempt;\s*v_may_initiate := true/);
 assert.match(migration,/'mayInitiate',v_may_initiate/);
 assert.match(worker,/mayInitiate:boolean/);
 assert.equal((worker.match(/attempt\.mayInitiate!==true/g)??[]).length,2);
});
