// SwitchBot cloud API v1.1 client (src/switchbot.ts) against a mocked SwitchBot: signing, device list filtered to
// thermometers, status reading, error codes; token and secret never in an error. No network, synthetic credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { load } from './load.mjs';

const { createSwitchBotClient, switchBotHeaders, SwitchBotError, switchBotErrorMessage, SWITCHBOT_API_BASE } = await load('switchbot.ts');

const TOKEN = 'TESTTOKEN0123456789abcdef', SECRET = 'TESTSECRET01', T = 1796217222000, NONCE = '00000000-0000-4000-8000-000000000001';
const ok = body => new Response(JSON.stringify({ statusCode: 100, message: 'success', body }), { status: 200 });

function client(handler) {
  const calls = []; let counted = 0;
  const api = createSwitchBotClient({ token: TOKEN, secret: SECRET, now: () => T, nonce: () => NONCE, onCall: () => { counted += 1; },
    fetch: async (url, init) => { calls.push({ url: String(url), init }); return handler(String(url)); } });
  return { api, calls, counted: () => counted };
}

test('signature: base64 HMAC-SHA256(secret, token + t + nonce), upper-cased', async () => {
  const h = await switchBotHeaders(TOKEN, SECRET, T, NONCE);
  const expected = createHmac('sha256', SECRET).update(`${TOKEN}${T}${NONCE}`).digest('base64').toUpperCase();
  assert.equal(h.sign, expected);
  assert.equal(h.authorization, TOKEN);
  assert.equal(h.t, String(T));
  assert.equal(h.nonce, NONCE);
});

test('device list: only thermometer types, with cloud flag', async () => {
  const { api, calls, counted } = client(() => ok({ deviceList: [
    { deviceId: 'C1A2B3C4D5E6', deviceName: 'Kühlung', deviceType: 'MeterPlus', enableCloudService: true, hubDeviceId: 'H1' },
    { deviceId: 'D1A2B3C4D5E6', deviceName: 'Truhe', deviceType: 'WoIOSensor', enableCloudService: false, hubDeviceId: 'H1' },
    { deviceId: 'E1A2B3C4D5E6', deviceName: 'Licht', deviceType: 'Plug Mini (EU)', enableCloudService: true },
  ], infraredRemoteList: [] }));
  const list = await api.listThermometers();
  assert.deepEqual(list.map(d => [d.id, d.type, d.cloud]), [['C1A2B3C4D5E6', 'MeterPlus', true], ['D1A2B3C4D5E6', 'WoIOSensor', false]]);
  assert.equal(calls[0].url, `${SWITCHBOT_API_BASE}/v1.1/devices`);
  assert.equal(counted(), 1);
});

test('status: temperature read, freezer values below -18 accepted', async () => {
  const { api, calls } = client(() => ok({ deviceId: 'D1A2B3C4D5E6', deviceType: 'WoIOSensor', temperature: -21.4, humidity: 40, battery: 100 }));
  assert.deepEqual(await api.readTemperature('D1A2B3C4D5E6'), { celsius: -21.4, humidity: 40, battery: 100 });
  assert.equal(calls[0].url, `${SWITCHBOT_API_BASE}/v1.1/devices/D1A2B3C4D5E6/status`);
});

test('errors: 401, 429, offline, not found, 5xx, network, odd body; no secret in them', async () => {
  const cases = [
    [() => new Response('{}', { status: 401 }), 'unauthorized'],
    [() => new Response('{}', { status: 429 }), 'rate_limited'],
    [() => new Response(JSON.stringify({ statusCode: 171 }), { status: 200 }), 'offline'],
    [() => new Response(JSON.stringify({ statusCode: 152 }), { status: 200 }), 'not_found'],
    [() => new Response('x', { status: 503 }), 'unavailable'],
    [() => { throw new Error('net'); }, 'unavailable'],
    [() => ok({ temperature: 'warm' }), 'invalid_response'],
  ];
  for (const [handler, code] of cases) {
    const { api } = client(handler);
    const error = await api.readTemperature('C1A2B3C4D5E6').then(() => null, e => e);
    assert.ok(error instanceof SwitchBotError, code);
    assert.equal(error.code, code);
    assert.ok(!String(error.message).includes(TOKEN) && !String(error.message).includes(SECRET));
    assert.ok(switchBotErrorMessage(error).length > 10);
  }
});
