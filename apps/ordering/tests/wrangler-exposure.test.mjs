// Guards that deploys keep the workers.dev route and Preview URLs off, so neither
// Worker is reachable on a public host that bypasses the Cloudflare Access gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const load=app=>JSON.parse(readFileSync(new URL(`../../${app}/wrangler.jsonc`,import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
for(const app of ['ordering','admin']){
 test(`${app} wrangler config disables workers.dev and preview URLs`,()=>{
  const config=load(app);
  assert.equal(config.workers_dev,false);
  assert.equal(config.preview_urls,false);
  assert.equal(config.routes,undefined);
  assert.equal(config.route,undefined);
 });
}
// Staging (docs/STAGING.md) must be a separate Worker that never reuses production's name,
// never exposes a public host and never runs payments in live mode.
for(const app of ['ordering','admin']){
 test(`${app} staging env is a separate, closed, test-mode Worker`,()=>{
  const config=load(app),staging=config.env?.staging;
  assert.equal(config.name,`koefteman-${app}`);
  assert.ok(['test','live'].includes(config.vars?.PAYMENT_MODE));
  assert.equal(staging.name,`koefteman-${app}-staging`);
  assert.notEqual(staging.name,config.name);
  assert.equal(staging.workers_dev,false);
  assert.equal(staging.preview_urls,false);
  assert.equal(staging.routes,undefined);
  assert.equal(staging.route,undefined);
  assert.deepEqual(staging.vars,{PAYMENT_MODE:'test'});
 });
}
// DEV-017: the ordering Worker has exactly one cron (production and staging); every job behind it is
// switched on by its own flag. The admin Worker has one as well, for the integration outbox (docs/HELLOCASH.md),
// so external systems never run inside the customer-facing ordering Worker.
test('ordering and admin each run one five-minute cron in production and staging; the flags stay secrets',()=>{
 const ordering=load('ordering'),admin=load('admin');
 for(const config of [ordering,ordering.env.staging,admin,admin.env.staging])assert.deepEqual(config.triggers,{crons:['*/5 * * * *']});
 for(const config of [ordering,ordering.env.staging])
  for(const flag of ['RECONCILIATION_ENABLED','NOTIFICATION_RETRY_ENABLED','OPS_ALERTS_ENABLED'])
   assert.equal(config.vars?.[flag],undefined,`${flag} must stay a secret flag, not a committed var`);
 for(const config of [admin,admin.env.staging])assert.equal(config.vars?.INTEGRATION_SYNC_ENABLED,undefined,'INTEGRATION_SYNC_ENABLED must stay a secret flag');
});
