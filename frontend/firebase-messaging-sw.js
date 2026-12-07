/* eslint-disable no-undef */
// Firebase Cloud Messaging Background Service Worker for SMART SECURITY BOX

importScripts('/api/notifications/sw-config.js');
importScripts('/vendor/firebase/firebase-app-compat.js');
importScripts('/vendor/firebase/firebase-messaging-compat.js');

const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyC8qAIxiOzHa-lv0mETOaTeD1jAgQXFDck',
  authDomain: 'smart-security-box-f1a22.firebaseapp.com',
  projectId: 'smart-security-box-f1a22',
  storageBucket: 'smart-security-box-f1a22.firebasestorage.app',
  messagingSenderId: '561634058400',
  appId: '1:561634058400:web:7057c00fb2f2914561a9c5',
  measurementId: 'G-M8ZG908LRH',
};

const activeConfig = self.__SSB_FIREBASE_CONFIG__ || DEFAULT_FIREBASE_CONFIG;

if (activeConfig && typeof firebase !== 'undefined') {
  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(activeConfig);
    }
    const messaging = firebase.messaging();

    messaging.onBackgroundMessage((payload) => {
      const title = payload?.data?.title || payload?.notification?.title || 'SECURITY ALERT!';
      const body =
        payload?.data?.body ||
        payload?.notification?.body ||
        'Your Smart Security Box outer compartment has been opened.';
      const tag =
        payload?.data?.tag ||
        (payload?.data?.eventKey
          ? `ssb-${String(payload.data.eventKey).toLowerCase()}`
          : 'ssb-security-alert');

      const notifyPromise = self.registration.showNotification(title, {
        body,
        icon: payload?.data?.icon || '/pwa/icons/icon-192.png',
        badge: payload?.data?.badge || '/pwa/icons/badge-72.png',
        tag,
        renotify: true,
        requireInteraction: true,
        vibrate: [200, 100, 200, 100, 300],
        data: {
          url: payload?.data?.url || '/',
          eventKey: payload?.data?.eventKey || 'SECURITY_EVENT',
          eventId: payload?.data?.eventId || '',
        },
      });

      const broadcastToTabs = self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clients) => {
          clients.forEach((client) => {
            client.postMessage({
              type: 'SSB_PUSH_RECEIVED',
              payload: payload?.data || payload,
            });
          });
        });

      return Promise.all([notifyPromise, broadcastToTabs]);
    });
  } catch (err) {
    console.warn('[FCM SW] Initialization skipped:', err);
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/';
  const eventId = event.notification?.data?.eventId || '';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.postMessage({ type: 'SSB_NAVIGATE', url: targetUrl, eventId });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
