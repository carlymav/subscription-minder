// Delivery channels: Web Push (to installed PWAs / browsers) and email.

import webpush from 'web-push';
import nodemailer from 'nodemailer';
import { getSetting, setSetting } from './db.js';

// ---------- Web Push ----------

export function initPush(db, config) {
  let publicKey = config.vapidPublicKey || getSetting(db, 'vapid_public');
  let privateKey = config.vapidPrivateKey || getSetting(db, 'vapid_private');
  if (!publicKey || !privateKey) {
    ({ publicKey, privateKey } = webpush.generateVAPIDKeys());
    setSetting(db, 'vapid_public', publicKey);
    setSetting(db, 'vapid_private', privateKey);
  }
  webpush.setVapidDetails(config.vapidSubject, publicKey, privateKey);
  return { publicKey };
}

/**
 * Send a push payload to every device the user has subscribed.
 * Dead subscriptions (404/410) are removed. Returns the number delivered.
 */
export async function sendPush(db, userId, payload, { send = webpush.sendNotification } = {}) {
  const subs = db.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').all(userId);
  let delivered = 0;
  for (const s of subs) {
    try {
      await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 86400 });
      delivered++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
      } else {
        console.warn(`[push] failed for subscription ${s.id}:`, err.statusCode || err.message);
      }
    }
  }
  return delivered;
}

// ---------- Email ----------

export function createMailer(config) {
  if (!config.smtpUrl) {
    return {
      configured: false,
      async send({ to, subject, text }) {
        console.log(`[email:dev] SMTP_URL not set; would send to ${to}\nSubject: ${subject}\n${text}\n`);
        return true;
      },
    };
  }
  const transport = nodemailer.createTransport(config.smtpUrl);
  return {
    configured: true,
    async send({ to, subject, text, html }) {
      await transport.sendMail({ from: config.mailFrom, to, subject, text, html });
      return true;
    },
  };
}
