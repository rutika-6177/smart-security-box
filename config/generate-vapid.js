/**
 * Generates a fresh VAPID key pair for Web Push notifications.
 * Run with: npm run generate-vapid
 */
const webpush = require('web-push');

const vapidKeys = webpush.generateVAPIDKeys();

console.log('\n=== CaseGuard VAPID Key Pair ===');
console.log('Copy these lines into your .env file (keep VAPID_PRIVATE_KEY secret!):\n');
console.log(`VAPID_SUBJECT=mailto:your-email@example.com`);
console.log(`VAPID_PUBLIC_KEY=${vapidKeys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${vapidKeys.privateKey}`);
console.log('\n================================\n');
