// Service worker of the app "Usta" (/usta, docs/USTA_APP.md). It does two things only:
// 1. A push (src/webPush.ts) shows one notification. The push carries no personal data: a generic title and the id of
//    the event ({"t": "...", "id": "<uuid>"}); the details load in the app after the person's own login.
// 2. A tap on the notification opens the app on that event (or focuses the open app and tells it which event).
// It caches nothing and answers no requests: no event, order or chat ever lies in a cache on the phone.
'use strict';

const APP_PATH = '/usta';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FALLBACK_TITLE = 'Usta: Neues Ereignis';
const BODY = 'Tippe, um es in der App anzusehen.';

function readPush(data) {
  let raw = null;
  try { raw = data ? data.json() : null; } catch (_) { raw = null; }
  const id = raw && typeof raw.id === 'string' && UUID.test(raw.id) ? raw.id : null;
  // Only a short plain title is shown; anything else falls back to the generic one.
  const title = raw && typeof raw.t === 'string' && raw.t.length > 0 && raw.t.length <= 60 ? raw.t : FALLBACK_TITLE;
  return { id, title };
}

function eventUrl(id) {
  return id ? `${APP_PATH}?ereignis=${id}` : APP_PATH;
}

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });

self.addEventListener('push', event => {
  const push = readPush(event.data);
  event.waitUntil(self.registration.showNotification(push.title, {
    body: BODY,
    tag: push.id || 'usta',
    data: { id: push.id },
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = event.notification.data && typeof event.notification.data.id === 'string' && UUID.test(event.notification.data.id) ? event.notification.data.id : null;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find(client => new URL(client.url).pathname.startsWith(APP_PATH));
    if (open) {
      open.postMessage({ type: 'usta-event', id });
      return open.focus();
    }
    return self.clients.openWindow(eventUrl(id));
  })());
});

if (typeof module !== 'undefined') module.exports = { readPush, eventUrl };
