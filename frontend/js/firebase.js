import { initializeApp } from "firebase/app";
import { getAnalytics, isSupported as isAnalyticsSupported } from "firebase/analytics";
import {
  getMessaging,
  getToken,
  onMessage,
  isSupported as isMessagingSupported,
} from "firebase/messaging";

// Web app's Firebase configuration (smart-security-box-f1a22)
const firebaseConfig = {
  apiKey: "AIzaSyC8qAIxiOzHa-lv0mETOaTeD1jAgQXFDck",
  authDomain: "smart-security-box-f1a22.firebaseapp.com",
  projectId: "smart-security-box-f1a22",
  storageBucket: "smart-security-box-f1a22.firebasestorage.app",
  messagingSenderId: "561634058400",
  appId: "1:561634058400:web:7057c00fb2f2914561a9c5",
  measurementId: "G-M8ZG908LRH",
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

let analytics = null;
if (typeof window !== "undefined") {
  isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        analytics = getAnalytics(app);
        if (window.SSB?.firebase) {
          window.SSB.firebase.analytics = analytics;
        }
      }
    })
    .catch(() => {
      analytics = null;
    });
}

async function getFirebaseMessaging() {
  if (typeof window === "undefined") return null;
  const supported = await isMessagingSupported().catch(() => false);
  if (!supported) return null;
  return getMessaging(app);
}

async function requestFcmToken(vapidKey, serviceWorkerRegistration) {
  const messaging = await getFirebaseMessaging();
  if (!messaging) {
    throw new Error("Firebase Cloud Messaging is not supported in this browser.");
  }
  return getToken(messaging, {
    vapidKey,
    serviceWorkerRegistration,
  });
}

async function subscribeForegroundMessages(handler) {
  const messaging = await getFirebaseMessaging();
  if (!messaging) return () => {};
  return onMessage(messaging, handler);
}

window.SSB = window.SSB || {};
window.SSB.firebase = {
  app,
  analytics,
  firebaseConfig,
  getFirebaseMessaging,
  requestFcmToken,
  subscribeForegroundMessages,
};
window.dispatchEvent(new CustomEvent("ssb:firebase-ready"));

export {
  app,
  analytics,
  firebaseConfig,
  getFirebaseMessaging,
  requestFcmToken,
  subscribeForegroundMessages,
};
