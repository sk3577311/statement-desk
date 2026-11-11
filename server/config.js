'use strict';
const crypto = require('node:crypto');

const env = process.env;
const NODE_ENV = env.NODE_ENV || 'development';
const isProd = NODE_ENV === 'production';

function required(name) {
  const v = env[name];
  if (!v && isProd) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

// 32-byte key for encrypting MFA secrets at rest. Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
let encKey = env.APP_ENCRYPTION_KEY ? Buffer.from(env.APP_ENCRYPTION_KEY, 'base64') : null;
if (!encKey) {
  if (isProd) throw new Error('Missing APP_ENCRYPTION_KEY (32 random bytes, base64)');
  encKey = crypto.createHash('sha256').update('dev-only-key-do-not-use-in-production').digest();
}
if (encKey.length !== 32) throw new Error('APP_ENCRYPTION_KEY must decode to exactly 32 bytes');

const APP_URL = (env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
if (isProd && !env.SMTP_URL && !env.BREVO_API_KEY && !env.RESEND_API_KEY) throw new Error('Missing email settings: set RESEND_API_KEY, BREVO_API_KEY or SMTP_URL. Production needs real email for verification and password resets');
if (isProd && !env.DATABASE_URL) throw new Error('Missing DATABASE_URL');
if (isProd && !APP_URL.startsWith('https://')) throw new Error('APP_URL must be https in production');

module.exports = {
  NODE_ENV, isProd, isTest: NODE_ENV === 'test',
  APP_NAME: env.APP_NAME || 'Statement Desk',
  APP_URL,
  PORT: Number(env.PORT || 3000),
  DATABASE_URL: env.DATABASE_URL || 'postgres://postgres@127.0.0.1:5432/statement_desk',
  TRUST_PROXY: env.TRUST_PROXY || (isProd ? '1' : '0'),
  encKey,
  cookieName: APP_URL.startsWith('https://') ? '__Host-sid' : 'sid',
  secureCookies: APP_URL.startsWith('https://'),
  SESSION_IDLE_MS: Number(env.SESSION_IDLE_HOURS || 12) * 3600e3,
  SESSION_MAX_MS: Number(env.SESSION_MAX_DAYS || 7) * 86400e3,
  SCRYPT: { N: Number(env.SCRYPT_N || 2 ** 17), r: 8, p: 1 },
  OPERATOR_EMAILS: (env.OPERATOR_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  // Multiplier for per-IP limits only (per-account limits are fixed). Raise it behind a shared office NAT, or in tests.
  IP_LIMIT_SCALE: Number(env.IP_LIMIT_SCALE || 1),
  SMTP_URL: env.SMTP_URL || '',
  BREVO_API_KEY: env.BREVO_API_KEY || '',
  RESEND_API_KEY: env.RESEND_API_KEY || '',
  // Days of free Pro for each new workspace; 0 turns the trial off.
  TRIAL_DAYS: Math.max(0, Number(env.TRIAL_DAYS ?? 90)),
  // Public contact for support, privacy requests and security reports (shown on the policy pages and in security.txt).
  CONTACT_EMAIL: env.CONTACT_EMAIL || `support@${new URL(APP_URL).hostname}`,
  // RBI bank rate, percent. MSMED Act s.16 interest is three times this, compounded monthly. Update when the RBI changes it.
  RBI_BANK_RATE: Number(env.RBI_BANK_RATE || 5.5),
  MAIL_FROM: env.MAIL_FROM || 'Statement Desk <no-reply@localhost>',
  RAZORPAY: {
    keyId: env.RAZORPAY_KEY_ID || '',
    keySecret: env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '',
    plans: { pro: env.RAZORPAY_PLAN_PRO || '', firm: env.RAZORPAY_PLAN_FIRM || '' },
    totalCount: Number(env.RAZORPAY_TOTAL_COUNT || 120),
  },
  required,
};
