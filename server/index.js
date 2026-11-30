import { openDb } from './db.js';
import { createApp } from './app.js';
import { createMailer, initPush } from './channels.js';
import { startScheduler } from './notifier.js';

const env = process.env;
const port = Number(env.PORT || 3000);

const config = {
  dbPath: env.DATABASE_PATH || './data/subscription-minder.db',
  appUrl: env.APP_URL || `http://localhost:${port}`,
  allowSignup: env.ALLOW_SIGNUP !== 'false',
  trustProxy: env.TRUST_PROXY === 'true' ? 1 : false,
  smtpUrl: env.SMTP_URL || '',
  mailFrom: env.MAIL_FROM || 'Subscription Minder <reminders@localhost>',
  vapidSubject: env.VAPID_SUBJECT || 'mailto:admin@example.com',
  vapidPublicKey: env.VAPID_PUBLIC_KEY,
  vapidPrivateKey: env.VAPID_PRIVATE_KEY,
};

const db = openDb(config.dbPath);
const { publicKey } = initPush(db, config);
const mailer = createMailer(config);
const app = createApp(db, config, { mailer, vapidPublicKey: publicKey });

app.listen(port, () => {
  console.log(`Subscription Minder listening on ${config.appUrl} (port ${port})`);
  if (!mailer.configured) console.log('SMTP_URL is not set: emails will be printed to the console instead of sent.');
});

startScheduler(db, { mailer, appUrl: config.appUrl });
