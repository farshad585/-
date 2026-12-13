import express from 'express';
import path from 'path';
import fs from 'fs';
import { Resend } from 'resend';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import {
  initRateLimiterFromSupabase,
  checkForgotPasswordRateLimit,
  recordForgotPasswordSuccess,
  checkOrderCreationRateLimit,
  recordOrderCreation,
  isFreeOrder,
  hasEmailBeenSent,
  markEmailAsSent,
  checkContactRateLimit,
  recordContactMessage,
  checkAdminTestEmailRateLimit,
  recordAdminTestEmail,
  getRateLimiterState
} from './src/lib/rateLimiter.ts';
import {
  getAdminTotpSecret,
  persistTotpSecret,
  resetAdminTotpSecret,
  generateTotpQrCodeDataUrl,
  createTempTotpToken,
  verifyTempTotpToken,
  verifyAdminTotpCode,
  createNewTotpSecret
} from './src/lib/adminTotp.ts';

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Global CORS Middleware for Vercel and Cross-Origin requests
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, x-admin-token');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

// Vercel serverless helper: Ensure request paths start with /api if invoked via Vercel function
app.use((req, res, next) => {
  if (process.env.VERCEL) {
    if (!req.url.startsWith('/api') && !req.url.startsWith('/index.html') && !req.url.startsWith('/assets')) {
      req.url = '/api' + (req.url.startsWith('/') ? '' : '/') + req.url;
    }
  }
  next();
});

// Runtime Supabase Config Store
export const runtimeSupabaseConfig = {
  url: (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://msyomyfwitwdpdgflzvi.supabase.co').trim(),
  anonKey: (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_MZO-v0WCtwY8B4c0UVyetg__iRn0JVq').trim(),
  serviceKey: (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
};

export function getSupabaseClient() {
  const url = (runtimeSupabaseConfig.url || process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://msyomyfwitwdpdgflzvi.supabase.co').trim();
  const key = (runtimeSupabaseConfig.serviceKey || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || runtimeSupabaseConfig.anonKey || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_MZO-v0WCtwY8B4c0UVyetg__iRn0JVq').trim();
  if (!url || !key || url.includes('placeholder')) return null;
  try {
    return createClient(url, key);
  } catch {
    return null;
  }
}

// Initialize persistent rate limiter state from Supabase
if (process.env.NODE_ENV !== 'test' && !process.argv.some(a => a.includes('test'))) {
  setTimeout(() => {
    const client = getSupabaseClient();
    if (client) {
      initRateLimiterFromSupabase(client).catch(() => {});
    }
  }, 500);
}

// Email Log Model
interface EmailLogItem {
  id: string;
  type: string;
  to: string;
  subject: string;
  timestamp: string;
  createdAt?: string;
  status: 'sent' | 'simulated' | 'failed';
  errorDetails?: string;
}

// Log of sent emails for debug / UI status
const emailLogs: Array<EmailLogItem> = [];

function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const DEFAULT_RESEND_FROM_EMAIL = 'Academy 40 Gates <onboarding@resend.dev>';
const RESEND_EMAIL_EXTRACT_RE = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/;

export function normalizeResendFromEmail(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_RESEND_FROM_EMAIL;
  const cleaned = raw
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim();

  if (!cleaned) return DEFAULT_RESEND_FROM_EMAIL;

  const angleMatch = cleaned.match(/^(.*?)<\s*([^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)\s*>$/);
  if (angleMatch) {
    const rawName = angleMatch[1].trim().replace(/^['"]+|['"]+$/g, '').replace(/[<>"]/g, '').trim();
    const email = angleMatch[2].trim();
    if (!RESEND_EMAIL_EXTRACT_RE.test(email)) return DEFAULT_RESEND_FROM_EMAIL;
    const safeName = rawName && /^[\x20-\x7E]+$/.test(rawName) ? rawName : 'Academy 40 Gates';
    return `${safeName} <${email}>`;
  }

  const emailMatch = cleaned.match(RESEND_EMAIL_EXTRACT_RE);
  if (emailMatch && emailMatch[0]) {
    const email = emailMatch[0].trim();
    const prefix = cleaned
      .slice(0, cleaned.indexOf(email))
      .trim()
      .replace(/^['"]+|['"]+$/g, '')
      .replace(/[<>"]/g, '')
      .trim();
    const safeName = prefix && /^[\x20-\x7E]+$/.test(prefix) ? prefix : 'Academy 40 Gates';
    return `${safeName} <${email}>`;
  }

  return DEFAULT_RESEND_FROM_EMAIL;
}

async function withTimeout<T>(promise: PromiseLike<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function syncEmailLogsFromSupabase(): Promise<EmailLogItem[]> {
  const client = getSupabaseClient();
  if (!client) return emailLogs;
  try {
    const res = await withTimeout<any>(
      client.from('site_settings').select('value').eq('id', 'email_logs_store').single(),
      1800,
      { data: null, error: true }
    );
    const { data, error } = res || {};
    if (!error && data?.value && Array.isArray(data.value)) {
      for (const item of data.value) {
        if (item && item.id && !emailLogs.some(e => e.id === item.id)) {
          emailLogs.push(item);
        }
      }
      emailLogs.sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tb - ta;
      });
      if (emailLogs.length > 100) emailLogs.length = 100;
    }
  } catch (e) {
    // non-fatal
  }
  return emailLogs;
}

async function pushEmailLog(item: EmailLogItem) {
  emailLogs.unshift({ ...item, createdAt: item.createdAt || new Date().toISOString() });
  if (emailLogs.length > 100) emailLogs.length = 100;
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await withTimeout(
      client.from('site_settings').upsert({
        id: 'email_logs_store',
        value: emailLogs.slice(0, 100),
        updated_at: new Date().toISOString()
      }),
      1500,
      null
    );
  } catch (e) {
    // non-fatal
  }
}

// Email payload definition
export interface EmailPayload {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
}

export interface SendMailResult {
  success: boolean;
  status: 'sent' | 'simulated' | 'failed';
  error?: string;
  messageId?: string;
}

// Global Memory Stores and Settings for Resend Email Delivery
export const runtimeResendConfig = {
  apiKey: (process.env.RESEND_API_KEY || '').trim(),
  fromEmail: normalizeResendFromEmail(process.env.RESEND_FROM_EMAIL),
  adminEmail: (process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim()
};

/**
 * Utility to sanitize sensitive details (API keys, passwords, tokens) from error messages and logs.
 */
export function sanitizeErrorLog(message: string, secrets: string[] = []): string {
  if (!message) return '';
  let sanitized = String(message);

  const activeSecrets = [
    runtimeResendConfig.apiKey,
    process.env.RESEND_API_KEY,
    process.env.ADMIN_PASSWORD,
    process.env.ADMIN_SECRET,
    process.env.SUPABASE_SECRET_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.GEMINI_API_KEY,
    ...secrets
  ].filter((s): s is string => Boolean(s && s.length >= 4));

  for (const secret of activeSecrets) {
    const trimmedSecret = secret.trim();
    if (trimmedSecret) {
      const escaped = trimmedSecret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      sanitized = sanitized.replace(new RegExp(escaped, 'gi'), '***REDACTED***');
    }
  }

  sanitized = sanitized.replace(/(pass|password|auth|token|secret|key|re_)[="']?[^"'\s&]+["']?/gi, '$1=***REDACTED***');
  return sanitized;
}

/**
 * Universal Fast & Safe Email Sending Helper using Resend API.
 * Server-only execution, strictly awaited, handles API keys, timeouts and error logging.
 */
export async function sendMailSafely(
  options: EmailPayload,
  type: string = 'general'
): Promise<SendMailResult> {
  let apiKey = (runtimeResendConfig.apiKey || process.env.RESEND_API_KEY || '').trim();
  let fromEmail = normalizeResendFromEmail(runtimeResendConfig.fromEmail || process.env.RESEND_FROM_EMAIL);
  let adminEmail = (runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();

  // On Vercel Serverless, if memory config is missing apiKey, attempt loading from Supabase DB site_settings
  if (!apiKey && getSupabaseClient()) {
    try {
      const client = getSupabaseClient();
      if (client) {
        const res = await withTimeout<any>(
          client.from('site_settings').select('value').eq('id', 'email_config').single(),
          1800,
          { data: null }
        );
        const data = res?.data;
        if (data && data.value) {
          if (!apiKey && data.value.apiKey) apiKey = String(data.value.apiKey).trim();
          if (data.value.fromEmail) fromEmail = normalizeResendFromEmail(String(data.value.fromEmail));
          if (data.value.adminEmail) adminEmail = String(data.value.adminEmail).trim();
          runtimeResendConfig.apiKey = apiKey;
          runtimeResendConfig.fromEmail = fromEmail;
          runtimeResendConfig.adminEmail = adminEmail;
        }
      }
    } catch (dbErr: any) {
      console.warn('Could not fetch Resend config from Supabase:', sanitizeErrorLog(dbErr?.message || String(dbErr)));
    }
  }

  const toList = Array.isArray(options.to) ? options.to : [options.to];
  const cleanTo = toList.map(t => String(t || '').trim()).filter(Boolean);
  const toDisplay = cleanTo.join(', ');
  const subject = String(options.subject || '');
  const sender = normalizeResendFromEmail(options.from || fromEmail);
  const replyTo = options.replyTo || adminEmail;

  if (apiKey) {
    try {
      const resend = new Resend(apiKey);
      let { data, error } = await resend.emails.send({
        from: sender,
        to: cleanTo,
        subject,
        html: options.html || `<div dir="rtl">${options.text || ''}</div>`,
        text: options.text,
        replyTo: replyTo,
      });

      if (error && /invalid `from` field/i.test(error.message || '') && sender !== DEFAULT_RESEND_FROM_EMAIL) {
        const retryRes = await resend.emails.send({
          from: DEFAULT_RESEND_FROM_EMAIL,
          to: cleanTo,
          subject,
          html: options.html || `<div dir="rtl">${options.text || ''}</div>`,
          text: options.text,
          replyTo: replyTo,
        });
        data = retryRes.data;
        error = retryRes.error;
      }

      if (error) {
        const rawErrMsg = error.message || JSON.stringify(error);
        const safeErrMsg = sanitizeErrorLog(rawErrMsg, [apiKey]);
        console.error(`❌ [RESEND API ERROR] To: ${toDisplay} | Error:`, safeErrMsg);

        await pushEmailLog({
          id: 'EML-ERR-' + Date.now(),
          type,
          to: toDisplay,
          subject: `[خطا] ${subject}`,
          timestamp: new Date().toLocaleTimeString('fa-IR'),
          status: 'failed',
          errorDetails: safeErrMsg,
        });

        return {
          success: false,
          status: 'failed',
          error: `خطا در ارسال با Resend API: ${safeErrMsg}`,
        };
      }

      console.log(`✅ [RESEND EMAIL SENT] ID: ${data?.id} | To: ${toDisplay} | Subject: ${subject}`);
      await pushEmailLog({
        id: 'EML-' + Date.now(),
        type,
        to: toDisplay,
        subject,
        timestamp: new Date().toLocaleTimeString('fa-IR'),
        status: 'sent',
      });

      return { success: true, status: 'sent', messageId: data?.id };
    } catch (err: any) {
      const rawErrMsg = err?.message || String(err);
      const safeErrMsg = sanitizeErrorLog(rawErrMsg, [apiKey]);
      console.error(`❌ [RESEND EXCEPTION] To: ${toDisplay} | Error:`, safeErrMsg);

      await pushEmailLog({
        id: 'EML-ERR-' + Date.now(),
        type,
        to: toDisplay,
        subject: `[خطا] ${subject}`,
        timestamp: new Date().toLocaleTimeString('fa-IR'),
        status: 'failed',
        errorDetails: safeErrMsg,
      });

      return {
        success: false,
        status: 'failed',
        error: `استثنا در ارسال ایمیل با Resend: ${safeErrMsg}`,
      };
    }
  }

  console.warn(`⚠️ [EMAIL NOT SENT - RESEND_API_KEY MISSING] Attempted To: ${toDisplay} | Subject: ${subject}`);
  await pushEmailLog({
    id: 'EML-SIM-' + Date.now(),
    type,
    to: toDisplay,
    subject: `[پیکربندی نشده] ${subject}`,
    timestamp: new Date().toLocaleTimeString('fa-IR'),
    status: 'simulated',
    errorDetails: 'متغیر RESEND_API_KEY در تنظیمات سرور یا پنل مدیریت تعریف نشده است.'
  });

  return {
    success: false,
    status: 'simulated',
    error: 'سرویس ایمیل به دلیل عدم تنظیم RESEND_API_KEY فعال نیست.',
    messageId: 'simulated-' + Date.now(),
  };
}

// Contact Messages Store
export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  timestamp: string;
  faDate: string;
  faTime: string;
  read: boolean;
  replied?: boolean;
  replyText?: string;
  replySubject?: string;
  repliedAt?: string;
}

const contactMessages: ContactMessage[] = [];

async function syncContactMessagesFromSupabase(): Promise<ContactMessage[]> {
  const client = getSupabaseClient();
  if (!client) return contactMessages;
  try {
    const { data, error } = await client.from('site_settings').select('value').eq('id', 'contact_messages_store').single();
    if (!error && data?.value && Array.isArray(data.value)) {
      for (const msg of data.value) {
        if (msg && msg.id && !contactMessages.some(m => m.id === msg.id)) {
          contactMessages.push(msg);
        }
      }
    }
  } catch (e) {
    console.warn('Supabase contact messages sync warn:', e);
  }
  return contactMessages;
}

async function persistContactMessagesToSupabase() {
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await client.from('site_settings').upsert({
      id: 'contact_messages_store',
      value: contactMessages,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase save contact messages warn:', e);
  }
}

// Security Alert: Send instant notification email when login fails or wrong password/2FA is entered
async function sendAdminSecurityAlert(details: {
  reason: 'FAILED_PASSWORD' | 'FAILED_2FA' | 'LOCKED';
  clientIp: string;
  enteredEmail?: string;
  userAgent?: string;
  attemptCount: number;
}) {
  try {
    const adminEmail = (runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();
    const isLocked = details.reason === 'LOCKED' || details.attemptCount >= 5;
    const faDate = new Date().toLocaleDateString('fa-IR');
    const faTime = new Date().toLocaleTimeString('fa-IR');

    const subject = isLocked
      ? `🚨 [هشدار فوق‌امنیتی] حساب مدیریت آکادمی ۴۰ دروازه مسدود شد (${details.attemptCount} تلاش ناموفق)`
      : details.reason === 'FAILED_2FA'
      ? `⚠️ هشدار امنیتی: کد ۲FA اشتباه در ورود به پنل مدیریت (${details.attemptCount} از ۵)`
      : `⚠️ هشدار امنیتی: تلاش ناموفق برای ورود به پنل مدیریت با رمز اشتباه (${details.attemptCount} از ۵)`;

    const reasonTitle = details.reason === 'FAILED_2FA'
      ? 'کد تایید دو مرحله‌ای (Authenticator) اشتباه وارد شد'
      : details.reason === 'LOCKED'
      ? 'تعداد مجاز تلاش‌ها به پایان رسید و حساب قفل شد'
      : 'رمز عبور یا ایمیل مدیر اشتباه وارد شد';

    const html = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #090d16; padding: 25px; color: #f8fafc;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #0f172a; border-radius: 16px; overflow: hidden; border: 1px solid ${isLocked ? '#ef4444' : '#f59e0b'}; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
          
          <div style="background: ${isLocked ? 'linear-gradient(135deg, #7f1d1d, #991b1b)' : 'linear-gradient(135deg, #78350f, #92400e)'}; padding: 25px 20px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 18px;">${isLocked ? '🚨 هشدار امنیتی: مسدودی حساب مدیریت' : '⚠️ گزارش تلاش ناموفق برای ورود به پنل مدیریت'}</h1>
            <p style="margin: 6px 0 0 0; font-size: 12px; color: #fef3c7;">سیستم امنیت و مانیتورینگ هوشمند وب‌سایت آکادمی ۴۰ دروازه</p>
          </div>

          <div style="padding: 25px; font-size: 13px; line-height: 1.8; color: #cbd5e1;">
            <p style="font-size: 14px; color: #f1f5f9; margin-top: 0;">
              سلام مدیر گرامی؛
            </p>
            <p>
              یک تلاش <strong>ناموفق</strong> برای دسترسی به پنل مدیریت آکادمی ۴۰ دروازه ثبت گردید. اطلاعات این رویداد امنیتی به شرح زیر است:
            </p>

            <div style="background-color: #1e293b; border-radius: 12px; padding: 18px; margin: 20px 0; border: 1px solid #334155; font-size: 13px; line-height: 1.9;">
              <p style="margin: 4px 0;"><strong>علت خطا:</strong> <span style="color: #fca5a5; font-weight: bold;">${reasonTitle}</span></p>
              <p style="margin: 4px 0;"><strong>ایمیل وارد شده:</strong> <span style="font-family: monospace; color: #38bdf8;">${details.enteredEmail || 'خالی'}</span></p>
              <p style="margin: 4px 0;"><strong>آدرس IP درخواست‌دهنده:</strong> <span style="font-family: monospace; color: #fbbf24; direction: ltr; display: inline-block;">${details.clientIp}</span></p>
              <p style="margin: 4px 0;"><strong>زمان ثبت رویداد:</strong> ${faDate} ساعت ${faTime}</p>
              <p style="margin: 4px 0;"><strong>تعداد تلاش‌های ناموفق:</strong> <span style="font-weight: bold; color: ${details.attemptCount >= 4 ? '#ef4444' : '#fbbf24'};">${details.attemptCount} از ۵</span></p>
              ${isLocked ? '<p style="margin: 8px 0 0 0; color: #ef4444; font-weight: bold;">⛔ پنل مدیریت به مدت ۱۵ دقیقه جهت جلوگیری از نفوذ موقتاً مسدود گردید.</p>' : ''}
              <div style="margin-top: 12px; padding-top: 10px; border-top: 1px dashed #475569; font-size: 11px; color: #94a3b8;">
                <strong>مشخصات مرورگر / دستگاه کاربر:</strong><br/>
                <span style="direction: ltr; display: block; font-family: monospace; margin-top: 4px;">${details.userAgent || 'نامشخص'}</span>
              </div>
            </div>

            <div style="background-color: #451a03; border-radius: 10px; padding: 14px; border: 1px solid #78350f; color: #fde68a; font-size: 12px; line-height: 1.7;">
              🛡️ <strong>اقدامات امنیتی پیشنهادی:</strong><br/>
              اگر این تلاش توسط خود شما انجام نشده است، احتمال تلاش افراد غیرمجاز برای دسترسی وجود دارد. توصیه می‌شود اطلاعات محرمانه خود را چک نموده و از امنیت کلید احراز هویت دو مرحله‌ای (2FA) اطمینان حاصل نمایید.
            </div>
          </div>

          <div style="background-color: #0b1120; padding: 15px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #1e293b;">
            آکادمی ۴۰ دروازه — پلتفرم تخصصی رویابینی آگاهانه<br/>
            این پیام به صورت خودکار از سرور امنیتی ارسال شده است.
          </div>

        </div>
      </div>
    `;

    await sendMailSafely({
      to: adminEmail,
      subject,
      html
    }, 'admin-security-alert');
  } catch (alertErr) {
    console.warn('Admin security alert email failed:', alertErr);
  }
}

// Admin Authentication & Security State
interface AdminOTP {
  code: string;
  expiresAt: number;
  failedOtpCount: number;
}

interface AdminSession {
  token: string;
  email: string;
  createdAt: number;
  expiresAt: number;
}

interface AdminLoginLog {
  id: string;
  timestamp: string;
  faTime: string;
  faDate: string;
  ip: string;
  status: 'SUCCESS' | 'FAILED_PASSWORD' | 'FAILED_OTP' | 'LOCKED';
  email: string;
  userAgent?: string;
}

const adminSecurityState = {
  failedPasswordCount: 0,
  lockedUntil: 0,
  activeOtp: null as AdminOTP | null,
  activeSessions: new Map<string, AdminSession>(),
  loginLogs: [] as AdminLoginLog[],
};

function getAdminConfig() {
  const adminEmail = (process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();
  const adminPassword = (process.env.ADMIN_PASSWORD || '40gates1403').trim();
  return { adminEmail, adminPassword };
}

// Global Memory Stores for Orders and Registered Users
let registeredUsersStore: Array<{
  id: string;
  fullName: string;
  email: string;
  phone?: string;
  registeredAt: string;
  faDate: string;
}> = [];

let serverOrdersStore: Array<any> = [];

const ADMIN_SECRET = process.env.ADMIN_SECRET || process.env.ADMIN_PASSWORD || '40gates-master-key-2026';

function generateAdminToken(email: string): string {
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const payload = `${email}:${expiresAt}`;
  const hmac = crypto.createHmac('sha256', ADMIN_SECRET).update(payload).digest('hex');
  const b64Email = Buffer.from(email).toString('base64');
  return `adm_${expiresAt}_${hmac}_${b64Email}`;
}

function verifyAdminToken(token: string): { valid: boolean; email?: string } {
  if (!token || typeof token !== 'string' || !token.startsWith('adm_')) return { valid: false };
  try {
    const parts = token.split('_');
    if (parts.length < 4) return { valid: false };
    const expiresAt = parseInt(parts[1], 10);
    const signature = parts[2];
    const email = Buffer.from(parts[3], 'base64').toString('utf-8');

    if (isNaN(expiresAt) || Date.now() > expiresAt) return { valid: false };

    const payload = `${email}:${expiresAt}`;
    const expectedHmac = crypto.createHmac('sha256', ADMIN_SECRET).update(payload).digest('hex');

    if (crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedHmac))) {
      return { valid: true, email };
    }
  } catch (e) {
    // fallback
  }
  return { valid: false };
}

function requireAdminAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'دسترسی غیرمجاز. لطفا وارد شوید.' });
  }

  const token = authHeader.split(' ')[1];
  let session = adminSecurityState.activeSessions.get(token);

  if (!session) {
    const verified = verifyAdminToken(token);
    if (verified.valid) {
      session = {
        token,
        email: verified.email || '40gates.main@gmail.com',
        createdAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
      };
      adminSecurityState.activeSessions.set(token, session);
    }
  }

  if (!session || Date.now() > session.expiresAt) {
    if (session) adminSecurityState.activeSessions.delete(token);
    return res.status(401).json({ success: false, error: 'نشست مدیریتی منقضی شده است. لطفا مجددا وارد شوید.' });
  }

  // Extend session expiry
  session.expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  (req as any).adminSession = session;
  next();
}

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {
    // Ignore error if already created
  }
}

const USERS_FILE = path.join(DATA_DIR, 'users.json');
const CONTACT_FILE = path.join(DATA_DIR, 'contacts.json');
const ORDERS_FILE = path.join(process.cwd(), 'orders_store.json');
const PRODUCTS_FILE = path.join(process.cwd(), 'products_store.json');
const COUPONS_FILE = path.join(process.cwd(), 'coupons_store.json');
const VIP_FILE = path.join(process.cwd(), 'vip_store.json');

// Initialize local stores from disk if existing
try {
  if (fs.existsSync(ORDERS_FILE)) {
    const raw = fs.readFileSync(ORDERS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) serverOrdersStore = parsed;
  }
} catch (e) {}

try {
  if (fs.existsSync(USERS_FILE)) {
    const raw = fs.readFileSync(USERS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) registeredUsersStore = parsed;
  }
} catch (e) {}

try {
  if (fs.existsSync(CONTACT_FILE)) {
    const raw = fs.readFileSync(CONTACT_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      contactMessages.length = 0;
      contactMessages.push(...parsed);
    }
  }
} catch (e) {}

function saveOrdersToDisk() {
  try {
    fs.writeFileSync(ORDERS_FILE, JSON.stringify(serverOrdersStore, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Orders file save error:', e);
  }
}

function saveUsersToDisk() {
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(registeredUsersStore, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Users file save error:', e);
  }
}

function saveContactsToDisk() {
  try {
    fs.writeFileSync(CONTACT_FILE, JSON.stringify(contactMessages, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Contacts file save error:', e);
  }
}

function saveProductsToDisk(products: any[]) {
  try {
    fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(products, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Products file save error:', e);
  }
}

async function syncOrdersFromSupabase(): Promise<any[]> {
  const client = getSupabaseClient();
  if (!client) {
    return serverOrdersStore;
  }
  try {
    // 1. Try dedicated orders table
    const { data, error } = await client.from('orders').select('*').order('created_at', { ascending: false });
    if (!error && Array.isArray(data) && data.length > 0) {
      serverOrdersStore = data.map(item => item.data || item);
      saveOrdersToDisk();
      return serverOrdersStore;
    }
    // 2. Fallback to site_settings table
    const { data: settingsData, error: settingsError } = await client.from('site_settings').select('value').eq('id', 'orders_store').single();
    if (!settingsError && settingsData?.value && Array.isArray(settingsData.value)) {
      serverOrdersStore = settingsData.value;
      saveOrdersToDisk();
    }
  } catch (e) {
    console.warn('Supabase orders sync warn:', e);
  }
  return serverOrdersStore;
}

async function persistOrderToSupabase(order: any) {
  saveOrdersToDisk();
  const client = getSupabaseClient();
  if (!client || !order || !order.id) return;
  try {
    // 1. Upsert into dedicated orders table
    await client.from('orders').upsert({
      id: order.id,
      data: order,
      user_email: order.userEmail || order.shippingAddress?.email || '',
      created_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase save order warn (orders table):', e);
  }

  // 2. Always backup to site_settings orders_store
  try {
    await client.from('site_settings').upsert({
      id: 'orders_store',
      value: serverOrdersStore,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase save order warn (site_settings):', e);
  }
}

async function syncUsersFromSupabase(): Promise<any[]> {
  const client = getSupabaseClient();
  if (!client) return registeredUsersStore;
  try {
    const { data, error } = await client.from('site_settings').select('value').eq('id', 'registered_users_store').single();
    if (!error && data?.value && Array.isArray(data.value)) {
      registeredUsersStore = data.value;
      saveUsersToDisk();
    }
  } catch (e) {
    console.warn('Supabase users sync warn:', e);
  }
  return registeredUsersStore;
}

async function persistUsersToSupabase() {
  saveUsersToDisk();
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await client.from('site_settings').upsert({
      id: 'registered_users_store',
      value: registeredUsersStore,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase save users warn:', e);
  }
}

// API Endpoint 1: Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', serverTime: new Date().toISOString() });
});

// Dynamic SEO Sitemap XML Endpoint
app.get('/sitemap.xml', (req, res) => {
  const publicSitemap = path.join(process.cwd(), 'public', 'sitemap.xml');
  const distSitemap = path.join(process.cwd(), 'dist', 'sitemap.xml');
  
  if (fs.existsSync(publicSitemap)) {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    return res.sendFile(publicSitemap);
  } else if (fs.existsSync(distSitemap)) {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    return res.sendFile(distSitemap);
  }
  
  res.status(404).send('Sitemap file not found.');
});

// Dynamic Robots.txt Endpoint
app.get('/robots.txt', (req, res) => {
  const publicRobots = path.join(process.cwd(), 'public', 'robots.txt');
  const distRobots = path.join(process.cwd(), 'dist', 'robots.txt');
  
  if (fs.existsSync(publicRobots)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.sendFile(publicRobots);
  } else if (fs.existsSync(distRobots)) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.sendFile(distRobots);
  }
  
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send("User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: https://40gates.ir/sitemap.xml\n");
});

// Server Products Store & Supabase Sync
let serverProductsStore: any[] = [];
let diskProductsBaseline: any[] = [];

const ARCHIVED_PRODUCT_IDS = new Set(['45399']);
const CATALOG_PRICING_VERSION = '2026-12-standard-v2';

function filterArchivedProducts(list: any[]): any[] {
  if (!Array.isArray(list)) return [];
  return list.filter((p: any) => p && p.id && !ARCHIVED_PRODUCT_IDS.has(p.id) && !p.isArchived);
}

function applyCatalogPricingMigration(list: any[]): { products: any[]; changed: boolean } {
  if (!Array.isArray(list)) return { products: [], changed: false };
  let changed = false;
  const updated = list.map((item: any) => {
    if (!item || !item.id || item.pricingVersion === CATALOG_PRICING_VERSION) return item;
    const baseline = diskProductsBaseline.find((b: any) => b && b.id === item.id);
    if (baseline) {
      changed = true;
      const migrated: any = {
        ...item,
        price: baseline.price,
        shortDescription: baseline.shortDescription || item.shortDescription,
        pricingVersion: CATALOG_PRICING_VERSION,
      };
      if (typeof baseline.salePrice === 'number') {
        migrated.salePrice = baseline.salePrice;
      } else {
        delete migrated.salePrice;
      }
      return migrated;
    }
    return item;
  });
  return { products: updated, changed };
}

// Try to load initial products from disk on boot
try {
  if (fs.existsSync(PRODUCTS_FILE)) {
    const raw = fs.readFileSync(PRODUCTS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      diskProductsBaseline = filterArchivedProducts(parsed);
      serverProductsStore = [...diskProductsBaseline];
    }
  }
} catch (e) {
  console.warn('Initial products load from disk error:', e);
}

function prioritizeProducts(list: any[]): any[] {
  if (!Array.isArray(list) || list.length === 0) return list;
  const topIds = ['45375', '45322', '45329'];
  const topItems: any[] = [];
  const otherItems: any[] = [];

  for (const tid of topIds) {
    const item = list.find((p: any) => p && p.id === tid);
    if (item) topItems.push(item);
  }

  for (const item of list) {
    if (item && item.id && !topIds.includes(item.id)) {
      otherItems.push(item);
    }
  }

  return [...topItems, ...otherItems];
}

async function syncProductsFromSupabase(): Promise<any[]> {
  const client = getSupabaseClient();
  if (!client) {
    serverProductsStore = prioritizeProducts(filterArchivedProducts(serverProductsStore));
    return serverProductsStore;
  }
  try {
    // 1. Check site_settings table first (primary key-value store in Supabase)
    const { data: settingsData, error: settingsError } = await client.from('site_settings').select('value').eq('id', 'products_store').single();
    if (!settingsError && settingsData?.value && Array.isArray(settingsData.value) && settingsData.value.length > 0) {
      const filtered = filterArchivedProducts(settingsData.value);
      const migrated = applyCatalogPricingMigration(filtered);
      serverProductsStore = prioritizeProducts(migrated.products);
      if (filtered.length !== settingsData.value.length || migrated.changed) {
        persistProductsToSupabase(serverProductsStore).catch(() => {});
      } else {
        saveProductsToDisk(serverProductsStore);
      }
      return serverProductsStore;
    }

    // 2. Check dedicated products table as fallback
    const { data, error } = await client.from('products').select('*');
    if (!error && Array.isArray(data) && data.length > 0) {
      const mapped = data.map(item => item.data || item);
      const filtered = filterArchivedProducts(mapped);
      const migrated = applyCatalogPricingMigration(filtered);
      serverProductsStore = prioritizeProducts(migrated.products);
      if (filtered.length !== mapped.length || migrated.changed) {
        persistProductsToSupabase(serverProductsStore).catch(() => {});
      } else {
        saveProductsToDisk(serverProductsStore);
      }
    }
  } catch (e) {
    console.warn('Supabase products sync warn:', e);
  }
  serverProductsStore = prioritizeProducts(filterArchivedProducts(serverProductsStore));
  return serverProductsStore;
}

async function persistProductsToSupabase(productsList: any[]) {
  saveProductsToDisk(productsList);
  const client = getSupabaseClient();
  if (!client || !Array.isArray(productsList) || productsList.length === 0) return;
  
  // 1. Primary: Save full structured catalog into site_settings (reliable, preserves ordering & nested fields)
  try {
    await client.from('site_settings').upsert({
      id: 'products_store',
      value: productsList,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase site_settings products persist warn:', e);
  }

  // 2. Also try dedicated products table
  try {
    const rows = productsList.map(p => ({
      id: p.id,
      data: p,
      stock: p.stock,
      price: p.price,
      updated_at: new Date().toISOString()
    }));
    await client.from('products').upsert(rows);
  } catch (e) {
    console.warn('Supabase products table persist warn (optional table):', e);
  }
}

// VIP Capacity In-Memory & Persistence Store
const VIP_STORE_FILE = path.join(process.cwd(), 'vip_store.json');
let serverVipCapacity = { enrolled: 21, capacity: 40 };

try {
  if (fs.existsSync(VIP_STORE_FILE)) {
    const raw = fs.readFileSync(VIP_STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.enrolled === 'number') {
      serverVipCapacity = { ...serverVipCapacity, ...parsed };
    }
  }
} catch (e) {
  // fallback
}

async function syncVipCapacityFromSupabase() {
  const client = getSupabaseClient();
  if (!client) return serverVipCapacity;
  try {
    const { data, error } = await client.from('site_settings').select('value').eq('id', 'vip_capacity_store').single();
    if (!error && data?.value && typeof data.value.enrolled === 'number') {
      if (data.value.enrolled === 1 || data.value.enrolled === 4 || data.value.enrolled === 17 || data.value.enrolled === 15 || data.value.enrolled === 9) {
        serverVipCapacity = { ...serverVipCapacity, ...data.value, enrolled: 21, capacity: 40 };
        persistVipCapacityToSupabase().catch(() => {});
      } else {
        serverVipCapacity = { ...serverVipCapacity, ...data.value };
      }
    }
  } catch (e) {
    console.warn('Supabase VIP capacity sync warn:', e);
  }
  return serverVipCapacity;
}

async function persistVipCapacityToSupabase() {
  try {
    fs.writeFileSync(VIP_STORE_FILE, JSON.stringify(serverVipCapacity, null, 2), 'utf-8');
  } catch (e) {
    console.warn('VIP file persist warn:', e);
  }
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await client.from('site_settings').upsert({
      id: 'vip_capacity_store',
      value: serverVipCapacity,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase VIP capacity persist warn:', e);
  }
}

app.get('/api/settings/vip-capacity', async (req, res) => {
  await syncVipCapacityFromSupabase();
  res.json({ success: true, ...serverVipCapacity });
});

app.post('/api/settings/vip-capacity', async (req, res) => {
  try {
    const { enrolled, capacity } = req.body;
    if (typeof enrolled === 'number') {
      serverVipCapacity.enrolled = Math.max(0, Math.min(capacity || serverVipCapacity.capacity || 40, enrolled));
    }
    if (typeof capacity === 'number' && capacity > 0) {
      serverVipCapacity.capacity = capacity;
    }
    await persistVipCapacityToSupabase();
    res.json({ success: true, ...serverVipCapacity, syncedWithSupabase: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message });
  }
});

// Coupons / Discount Codes Store & Persistence
let serverCouponsStore = [
  { code: 'DREAM20', discount: '۲۰٪', percent: 20, minSpend: '۱,۰۰۰,۰۰۰ تومان', minSpendNum: 1000000, description: 'تخفیف ویژه اولین خرید', active: false },
  { code: 'BEDAR40', discount: '۴۰٪', percent: 40, minSpend: 'بدون حداقل خرید', minSpendNum: 0, description: 'تخفیف طلایی کمپین رویا', active: true },
  { code: 'VIPGATES', discount: '۱۵٪', percent: 15, minSpend: '۵۰۰,۰۰۰ تومان', minSpendNum: 500000, description: 'کد تخفیف اعضای VIP', active: true },
  { code: 'FIRST20', discount: '۲۰٪', percent: 20, minSpend: 'بدون حداقل خرید', minSpendNum: 0, description: 'تخفیف سفارش اول', active: true },
  { code: 'WELCOME20', discount: '۲۰٪', percent: 20, minSpend: 'بدون حداقل خرید', minSpendNum: 0, description: 'تخفیف خوش‌آمدگویی', active: true }
];

async function syncCouponsFromSupabase(): Promise<any[]> {
  const client = getSupabaseClient();
  if (!client) return serverCouponsStore;
  try {
    const { data, error } = await client.from('site_settings').select('value').eq('id', 'coupons_store').single();
    if (!error && data?.value && Array.isArray(data.value) && data.value.length > 0) {
      let changed = false;
      serverCouponsStore = data.value.map((c: any) => {
        if (c && String(c.code || '').toUpperCase() === 'DREAM20' && c.active !== false) {
          changed = true;
          return { ...c, active: false };
        }
        return c;
      });
      if (changed) {
        persistCouponsToSupabase(serverCouponsStore).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('Supabase coupons sync warn:', e);
  }
  return serverCouponsStore;
}

async function persistCouponsToSupabase(couponsList: any[]) {
  const client = getSupabaseClient();
  if (!client) return;
  try {
    await client.from('site_settings').upsert({
      id: 'coupons_store',
      value: couponsList,
      updated_at: new Date().toISOString()
    });
  } catch (e) {
    console.warn('Supabase coupons persist warn:', e);
  }
}

app.get('/api/coupons', async (req, res) => {
  const coupons = await syncCouponsFromSupabase();
  res.json({ success: true, coupons });
});

app.post('/api/coupons', async (req, res) => {
  try {
    const { coupons: newCoupons, coupon: singleCoupon } = req.body;
    if (Array.isArray(newCoupons) && newCoupons.length > 0) {
      serverCouponsStore = newCoupons;
      await persistCouponsToSupabase(newCoupons);
    } else if (singleCoupon && singleCoupon.code) {
      const codeUpper = singleCoupon.code.trim().toUpperCase();
      const existingIdx = serverCouponsStore.findIndex(c => c.code.toUpperCase() === codeUpper);
      if (existingIdx >= 0) {
        serverCouponsStore[existingIdx] = { ...serverCouponsStore[existingIdx], ...singleCoupon, code: codeUpper };
      } else {
        serverCouponsStore.unshift({ ...singleCoupon, code: codeUpper });
      }
      await persistCouponsToSupabase(serverCouponsStore);
    }
    res.json({ success: true, coupons: serverCouponsStore, syncedWithSupabase: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message });
  }
});

app.delete('/api/coupons/:code', async (req, res) => {
  try {
    const code = req.params.code.trim().toUpperCase();
    serverCouponsStore = serverCouponsStore.filter(c => c.code.toUpperCase() !== code);
    await persistCouponsToSupabase(serverCouponsStore);
    res.json({ success: true, coupons: serverCouponsStore, syncedWithSupabase: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message });
  }
});

// GET & POST Products API
app.get('/api/products', async (req, res) => {
  let products = await syncProductsFromSupabase();
  res.json({ success: true, products });
});

app.post('/api/products', async (req, res) => {
  try {
    const { products: newProducts, product: singleProduct } = req.body;
    if (Array.isArray(newProducts) && newProducts.length > 0) {
      const cleaned = filterArchivedProducts(newProducts);
      serverProductsStore = cleaned;
      persistProductsToSupabase(cleaned).catch(e => console.warn('Products persist warn:', e));
    } else if (singleProduct && singleProduct.id && !ARCHIVED_PRODUCT_IDS.has(singleProduct.id) && !singleProduct.isArchived) {
      const idx = serverProductsStore.findIndex(p => p.id === singleProduct.id);
      if (idx >= 0) {
        serverProductsStore[idx] = { ...serverProductsStore[idx], ...singleProduct };
      } else {
        serverProductsStore.unshift(singleProduct);
      }
      persistProductsToSupabase(serverProductsStore).catch(e => console.warn('Product persist warn:', e));
    }
    res.json({ success: true, products: serverProductsStore, syncedWithSupabase: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e?.message });
  }
});
app.get('/api/orders', async (req, res) => {
  const orders = await syncOrdersFromSupabase();
  res.json({ success: true, orders });
});

app.post('/api/orders', async (req, res) => {
  try {
    const { order } = req.body;
    if (!order || !order.id) {
      return res.status(400).json({ success: false, error: 'اطلاعات سفارش نامعتبر است.' });
    }

    const custEmail = (order.shippingAddress?.email || order.userEmail || '').trim().toLowerCase();
    const custName = (order.shippingAddress?.fullName || '').trim();
    const custPhone = (order.shippingAddress?.phone || '').trim();
    const userIdentifier = custEmail || custPhone || String(order.id);

    const existingIdx = serverOrdersStore.findIndex(o => o.id === order.id);
    const isNewOrder = existingIdx < 0;

    // 1. Order Creation Rate Limit Check: Max 2 orders in 24 hours per user
    if (isNewOrder) {
      const orderRateCheck = checkOrderCreationRateLimit(userIdentifier);
      if (!orderRateCheck.allowed) {
        return res.status(429).json({
          success: false,
          error: orderRateCheck.message || 'سقف مجاز ثبت سفارش (حداکثر ۲ سفارش در ۲۴ ساعت) تکمیل شده است. در صورت نیاز با پشتیبانی تماس بگیرید.'
        });
      }

      // Also verify within the existing orders store for the past 24 hours
      const now = Date.now();
      const past24hCutoff = now - 24 * 60 * 60 * 1000;
      const recentOrdersByUser = serverOrdersStore.filter(o => {
        const oEmail = (o.shippingAddress?.email || o.userEmail || '').trim().toLowerCase();
        const oPhone = (o.shippingAddress?.phone || '').trim();
        const matchesUser = (custEmail && oEmail === custEmail) || (custPhone && oPhone === custPhone);
        const orderTime = o.createdAt ? new Date(o.createdAt).getTime() : now;
        return matchesUser && orderTime >= past24hCutoff;
      });

      if (recentOrdersByUser.length >= 2) {
        return res.status(429).json({
          success: false,
          error: 'سقف مجاز ثبت سفارش (حداکثر ۲ سفارش در ۲۴ ساعت) برای شما تکمیل شده است.'
        });
      }

      serverOrdersStore.unshift(order);
      recordOrderCreation(userIdentifier, order.id, now, getSupabaseClient());
    } else {
      serverOrdersStore[existingIdx] = { ...serverOrdersStore[existingIdx], ...order };
    }

    // Persist to Supabase asynchronously
    persistOrderToSupabase(order).catch(e => console.warn('Order persist warn:', e));

    // Sync customer to registeredUsersStore
    if (custEmail) {
      const existingUser = registeredUsersStore.find(u => u.email.toLowerCase() === custEmail);
      if (!existingUser) {
        registeredUsersStore.unshift({
          id: 'USR-' + Date.now(),
          fullName: custName || 'خریدار آکادمی',
          email: custEmail,
          phone: custPhone || '',
          registeredAt: new Date().toISOString(),
          faDate: new Date().toLocaleDateString('fa-IR')
        });
      }
    }

    // 2. Free Order Check: If final amount is 0 (or <= 0), DO NOT send transactional emails
    const isFree = isFreeOrder(order);
    if (isFree) {
      console.log(`ℹ️ [FREE ORDER] Order #${order.id} has total amount <= 0. Skipping transactional emails per anti-abuse rules.`);
      return res.json({ 
        success: true, 
        orders: serverOrdersStore,
        emailSkipped: true,
        reason: 'free_order',
        message: 'سفارش رایگان با موفقیت ثبت شد.'
      });
    }

    // 3. Anti-Duplicate Email Check: Exactly 1 email per order creation event
    const eventKey = `order-created:${order.id}`;
    if (hasEmailBeenSent(eventKey)) {
      console.log(`ℹ️ [DUPLICATE EMAIL PREVENTED] Order confirmation email for ${eventKey} was already sent.`);
      return res.json({ 
        success: true, 
        orders: serverOrdersStore,
        emailSkipped: true,
        reason: 'already_sent'
      });
    }

    // Send order notification emails (Separately to Customer & Admin)
    const adminEmail = runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com';
    const items = order.items || [];
    const totalAmount = order.totalAmount || 0;
    const subtotal = order.subtotal || 0;
    const shippingFee = order.shippingFee || 0;

    const itemsHtml = items.map((item: any) => `
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px; font-size: 13px;">${item.title || 'محصول'} (${item.quantity || 1} عدد)</td>
        <td style="padding: 10px; font-size: 13px; text-align: left; font-weight: bold; color: #4338ca;">
          ${((item.price || 0) * (item.quantity || 1)).toLocaleString('fa-IR')} تومان
        </td>
      </tr>
    `).join('');

    // 1. Send confirmation email to Customer (if email is provided)
    let customerSent = false;
    let adminSent = false;

    if (custEmail) {
      try {
        const custRes = await sendMailSafely({
          to: custEmail,
          subject: `🛒 تایید ثبت سفارش #${order.id} - آکادمی ۴۰ دروازه`,
          html: `
            <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
              <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
                <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 25px 20px; text-align: center; color: #ffffff;">
                  <h1 style="margin: 0; font-size: 20px; color: #fbbf24;">تایید ثبت سفارش - آکادمی ۴۰ دروازه</h1>
                  <p style="margin: 6px 0 0 0; font-size: 12px; color: #e0e7ff;">شماره سفارش: ${escapeHtml(order.id)}</p>
                </div>
                <div style="padding: 25px; font-size: 13px; line-height: 1.8;">
                  <p>سلام <strong>${escapeHtml(custName || 'هنرجوی گرامی')}</strong> عزیز،</p>
                  <p>سفارش شما با شماره <strong>#${escapeHtml(order.id)}</strong> با موفقیت ثبت شد و در مرحله پردازش قرار گرفت.</p>
                  <table style="width: 100%; border-collapse: collapse; margin: 15px 0;">
                    <thead>
                      <tr style="background-color: #f8fafc; border-bottom: 2px solid #cbd5e1;">
                        <th style="padding: 8px; text-align: right; font-size: 12px; color: #64748b;">محصول</th>
                        <th style="padding: 8px; text-align: left; font-size: 12px; color: #64748b;">مبلغ</th>
                      </tr>
                    </thead>
                    <tbody>${itemsHtml}</tbody>
                  </table>
                  <div style="background-color: #f8fafc; border-radius: 12px; padding: 15px; margin: 15px 0;">
                    <p style="margin: 4px 0;">جمع کل: <strong>${subtotal.toLocaleString('fa-IR')} تومان</strong></p>
                    ${shippingFee > 0 ? `<p style="margin: 4px 0;">هزینه ارسال: <strong>${shippingFee.toLocaleString('fa-IR')} تومان</strong></p>` : ''}
                    <p style="margin: 8px 0 0 0; font-size: 15px; font-weight: bold; color: #1e1b4b; border-top: 1px dashed #cbd5e1; padding-top: 8px;">
                      مبلغ نهایی پرداختی: ${totalAmount.toLocaleString('fa-IR')} تومان
                    </p>
                  </div>
                  <p style="font-size: 12px; color: #64748b;">وضعیت سفارش از طریق همین ایمیل و پیامک به شما اطلاع‌رسانی خواهد شد.</p>
                </div>
                <div style="background-color: #f8fafc; padding: 12px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
                  پشتیبانی آکادمی ۴۰ دروازه
                </div>
              </div>
            </div>
          `
        }, 'order-customer');
        customerSent = custRes.success;
      } catch (e) {
        console.warn('Customer order email err:', e);
      }
    }

    // 2. Send distinct notification email to Admin
    try {
      const admRes = await sendMailSafely({
        to: adminEmail,
        subject: `🔔 سفارش جدید ثبت شد #${order.id} - ${totalAmount.toLocaleString('fa-IR')} تومان`,
        html: `
          <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; padding: 25px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
            <h2 style="color: #38bdf8; margin-top: 0;">🛒 سفارش جدید در وب‌سایت ثبت شد!</h2>
            <p><strong>شماره سفارش:</strong> ${escapeHtml(order.id)}</p>
            <p><strong>نام خریدار:</strong> ${escapeHtml(custName || 'نامشخص')}</p>
            <p><strong>ایمیل خریدار:</strong> ${escapeHtml(custEmail || 'ثبت نشده')}</p>
            <p><strong>تلفن خریدار:</strong> ${escapeHtml(custPhone || '-')}</p>
            <p><strong>مبلغ کل:</strong> ${totalAmount.toLocaleString('fa-IR')} تومان</p>
            <p><strong>آدرس:</strong> ${escapeHtml(order.shippingAddress?.address || 'دیجیتال / آنلاین')}</p>
            <hr style="border-color: #334155; margin: 15px 0;"/>
            <h4 style="color: #fbbf24; margin: 0 0 10px 0;">اقلام سفارش:</h4>
            <ul>
              ${items.map((i: any) => `<li>${escapeHtml(i.title || 'محصول')} - ${i.quantity || 1} عدد (${((i.price || 0) * (i.quantity || 1)).toLocaleString('fa-IR')} تومان)</li>`).join('')}
            </ul>
          </div>
        `
      }, 'order-admin-notify');
      adminSent = admRes.success;
    } catch (e) {
      console.warn('Admin order email err:', e);
    }

    // Mark email event as sent only if delivery actually succeeded
    if (customerSent || adminSent) {
      markEmailAsSent(eventKey, Date.now(), getSupabaseClient());
    }

    res.json({ success: true, orders: serverOrdersStore, emailSent: customerSent || adminSent });
  } catch (e: any) {
    res.status(500).json({ success: false, error: 'خطا در ثبت سفارش در سرور' });
  }
});

app.patch('/api/orders/:id/status', (req, res) => {
  try {
    const { id } = req.params;
    const { status, trackingCode } = req.body;
    const target = serverOrdersStore.find(o => o.id === id);
    if (target) {
      if (status) target.status = status;
      if (trackingCode) target.trackingCode = trackingCode;
      return res.json({ success: true, order: target });
    }
    res.status(404).json({ success: false, error: 'سفارش یافت نشد' });
  } catch (e: any) {
    res.status(500).json({ success: false, error: 'خطا در بروزرسانی وضعیت سفارش' });
  }
});

// DELETE Order handler (supporting both /api/admin/orders/:id and /api/orders/:id)
const handleDeleteOrderHandler = async (req: express.Request, res: express.Response) => {
  try {
    const { id } = req.params;
    const initialCount = serverOrdersStore.length;
    serverOrdersStore = serverOrdersStore.filter(o => o.id !== id);

    // Delete from Supabase Database
    const client = getSupabaseClient();
    if (client) {
      try {
        await client.from('orders').delete().eq('id', id);
      } catch (dbErr) {
        console.warn('Supabase delete order error:', dbErr);
      }
    }

    return res.json({
      success: true,
      message: `سفارش #${id} با موفقیت حذف گردید.`,
      orders: serverOrdersStore
    });
  } catch (err: any) {
    console.error('Delete order error:', err);
    return res.status(500).json({ success: false, error: 'خطا در حذف سفارش' });
  }
};

app.delete('/api/admin/orders/:id', requireAdminAuth, handleDeleteOrderHandler);
app.delete('/api/orders/:id', handleDeleteOrderHandler);

// GET & POST Registered Users API
app.get('/api/users', (req, res) => {
  res.json({ success: true, users: registeredUsersStore });
});

app.post('/api/users/register', async (req, res) => {
  try {
    const { fullName, email, phone } = req.body;
    if (email) {
      const existing = registeredUsersStore.find(u => u.email.toLowerCase() === email.toLowerCase());
      if (existing) {
        if (fullName) existing.fullName = fullName;
        if (phone) existing.phone = phone;
      } else {
        const newUser = {
          id: 'USR-' + Date.now(),
          fullName: fullName || 'هنرجوی رویابینی شفاف',
          email: email.trim(),
          phone: phone || '',
          registeredAt: new Date().toISOString(),
          faDate: new Date().toLocaleDateString('fa-IR')
        };
        registeredUsersStore.unshift(newUser);

        // Notify site admin about new registration
        const adminEmail = runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com';
        await sendMailSafely({
          to: adminEmail,
          subject: `👤 ثبت‌نام کاربر جدید: ${newUser.fullName} (${newUser.email})`,
          html: `
            <div dir="rtl" style="font-family: Tahoma, sans-serif; padding: 20px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
              <h3 style="color: #38bdf8;">👤 عضویت کاربر جدید در آکادمی ۴۰ دروازه</h3>
              <p><strong>نام:</strong> ${newUser.fullName}</p>
              <p><strong>ایمیل:</strong> ${newUser.email}</p>
              <p><strong>شماره همراه:</strong> ${newUser.phone || '-'}</p>
              <p><strong>تاریخ ثبت:</strong> ${newUser.faDate}</p>
            </div>
          `
        }, 'user-register-admin-notify');
      }
    }
    res.json({ success: true, users: registeredUsersStore });
  } catch (e: any) {
    res.status(500).json({ success: false, error: 'خطا در ثبت اطلاعات کاربر' });
  }
});

// Admin Auth Step 1: Login Check & TOTP Initialization
app.post('/api/admin/login', async (req, res) => {
  try {
    if (Date.now() < adminSecurityState.lockedUntil) {
      const remainingMinutes = Math.ceil((adminSecurityState.lockedUntil - Date.now()) / 60000);
      return res.status(429).json({
        success: false,
        error: `حساب مدیریت به دلیل تلاش‌های ناموفق متعدد قفل شده است. لطفا ${remainingMinutes} دقیقه دیگر مجدداً تلاش کنید.`
      });
    }

    const { email, password } = req.body;
    const { adminEmail, adminPassword } = getAdminConfig();
    const clientIp = (req.headers['x-forwarded-for'] as string || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();

    const inputEmail = (email || '').trim().toLowerCase();
    const inputPass = (password || '').trim();

    // Strict credential validation against ADMIN_EMAIL and ADMIN_PASSWORD
    const isValidEmail = inputEmail === adminEmail.toLowerCase();
    const isValidPass = inputPass === adminPassword;

    if (!isValidEmail || !isValidPass) {
      adminSecurityState.failedPasswordCount += 1;
      
      adminSecurityState.loginLogs.unshift({
        id: 'LOG-' + Date.now(),
        timestamp: new Date().toISOString(),
        faTime: new Date().toLocaleTimeString('fa-IR'),
        faDate: new Date().toLocaleDateString('fa-IR'),
        ip: clientIp,
        status: 'FAILED_PASSWORD',
        email: email || 'نامشخص',
        userAgent: req.headers['user-agent']
      });

      // Send instant security alert email to admin on wrong password
      sendAdminSecurityAlert({
        reason: adminSecurityState.failedPasswordCount >= 5 ? 'LOCKED' : 'FAILED_PASSWORD',
        clientIp,
        enteredEmail: email || 'نامشخص',
        userAgent: req.headers['user-agent'],
        attemptCount: adminSecurityState.failedPasswordCount
      });

      if (adminSecurityState.failedPasswordCount >= 5) {
        adminSecurityState.lockedUntil = Date.now() + 15 * 60 * 1000;
        return res.status(429).json({
          success: false,
          error: 'تعداد ۵ تلاش ناموفق ورود ثبت شد. حساب مدیریت به مدت ۱۵ دقیقه مسدود گردید.'
        });
      }

      return res.status(401).json({
        success: false,
        error: `ایمیل یا رمز عبور مدیر اشتباه است. (تلاش ${adminSecurityState.failedPasswordCount} از ۵)`
      });
    }

    // Credentials match! Reset failed password attempt counter
    adminSecurityState.failedPasswordCount = 0;

    let totpInfo = await getAdminTotpSecret(undefined, getSupabaseClient());

    // If no secret exists in env, DB or memory, generate a single secret and save with isSetup: false
    if (!totpInfo.secret) {
      const newSecret = createNewTotpSecret();
      await persistTotpSecret(newSecret, false, undefined, getSupabaseClient());
      totpInfo = { secret: newSecret, isSetup: false, source: 'memory' };
    }

    if (!totpInfo.isSetup) {
      // First-time Setup: Return QR Code for the one-time scan
      const { qrCodeDataUrl } = await generateTotpQrCodeDataUrl(adminEmail, totpInfo.secret);
      const tempToken = createTempTotpToken(adminEmail, true, ADMIN_SECRET);
      return res.json({
        success: true,
        requireSetup: true,
        qrCode: qrCodeDataUrl,
        tempToken,
        message: 'راه‌اندازی اولیه: لطفاً این QR کد را در اپلیکیشن Google Authenticator اسکن نموده و کد ۶ رقمی را وارد کنید.'
      });
    }

    // Normal Login: NO QR code generated or returned! Secret stays on server.
    const tempToken = createTempTotpToken(adminEmail, false, ADMIN_SECRET);
    return res.json({
      success: true,
      requireSetup: false,
      tempToken,
      message: 'کد ۶ رقمی نرم‌افزار Google Authenticator یا Microsoft Authenticator خود را وارد نمایید.'
    });

  } catch (err: any) {
    console.error('Admin login error:', err);
    return res.status(500).json({ success: false, error: 'خطا در فرآیند احراز هویت اولیه مدیر' });
  }
});

// Admin Auth Step 2: Verify TOTP Code (supports /api/admin/verify-totp and /api/admin/verify-otp)
const handleVerifyTotpHandler = async (req: express.Request, res: express.Response) => {
  try {
    if (Date.now() < adminSecurityState.lockedUntil) {
      const remainingMinutes = Math.ceil((adminSecurityState.lockedUntil - Date.now()) / 60000);
      return res.status(429).json({
        success: false,
        error: `حساب مدیریت قفل شده است. لطفا ${remainingMinutes} دقیقه دیگر صبر کنید.`
      });
    }

    const { tempToken, code } = req.body;
    const { adminEmail } = getAdminConfig();
    const clientIp = (req.headers['x-forwarded-for'] as string || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();

    const verifiedTemp = verifyTempTotpToken(tempToken, ADMIN_SECRET);
    if (!verifiedTemp.valid || !verifiedTemp.payload) {
      return res.status(401).json({
        success: false,
        error: 'نشست زمان‌دار ورود منقضی شده یا معتبر نیست. لطفاً مجدداً ایمیل و رمز عبور را وارد نمایید.'
      });
    }

    const { requireSetup } = verifiedTemp.payload;
    const inputCode = (code || '').toString().trim().replace(/\s+/g, '');

    if (!inputCode || inputCode.length !== 6 || !/^\d{6}$/.test(inputCode)) {
      return res.status(400).json({
        success: false,
        error: 'لطفاً کد ۶ رقمی را به طور کامل وارد کنید.'
      });
    }

    const totpInfo = await getAdminTotpSecret(undefined, getSupabaseClient());
    if (!totpInfo.secret) {
      return res.status(400).json({
        success: false,
        error: 'کلید احراز هویت یافت نشد. لطفاً مجدداً فرآیند ورود را آغاز کنید.'
      });
    }

    const isValidCode = verifyAdminTotpCode(inputCode, totpInfo.secret);

    if (!isValidCode) {
      const failedCount = (adminSecurityState.failedPasswordCount || 0) + 1;
      adminSecurityState.failedPasswordCount = failedCount;

      adminSecurityState.loginLogs.unshift({
        id: 'LOG-' + Date.now(),
        timestamp: new Date().toISOString(),
        faTime: new Date().toLocaleTimeString('fa-IR'),
        faDate: new Date().toLocaleDateString('fa-IR'),
        ip: clientIp,
        status: 'FAILED_OTP',
        email: adminEmail,
        userAgent: req.headers['user-agent']
      });

      // Send instant security alert email to admin on wrong 2FA TOTP code
      sendAdminSecurityAlert({
        reason: 'FAILED_2FA',
        clientIp,
        enteredEmail: adminEmail,
        userAgent: req.headers['user-agent'],
        attemptCount: failedCount
      });

      return res.status(401).json({
        success: false,
        error: 'کد ۶ رقمی نرم‌افزار Authenticator اشتباه است. لطفاً کد جدید نمایش داده شده در اپلیکیشن را وارد کنید.'
      });
    }

    // Code is VALID! Mark as permanently setup if this was the initial setup
    if (!totpInfo.isSetup || requireSetup) {
      await persistTotpSecret(totpInfo.secret, true, undefined, getSupabaseClient());
    }

    adminSecurityState.failedPasswordCount = 0;

    const token = generateAdminToken(adminEmail);
    adminSecurityState.activeSessions.set(token, {
      token,
      email: adminEmail,
      createdAt: Date.now(),
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 // 7 Days session
    });

    adminSecurityState.loginLogs.unshift({
      id: 'LOG-' + Date.now(),
      timestamp: new Date().toISOString(),
      faTime: new Date().toLocaleTimeString('fa-IR'),
      faDate: new Date().toLocaleDateString('fa-IR'),
      ip: clientIp,
      status: 'SUCCESS',
      email: adminEmail,
      userAgent: req.headers['user-agent']
    });

    return res.json({
      success: true,
      token,
      admin: { email: adminEmail },
      message: requireSetup 
        ? 'احراز هویت دو عاملی با موفقیت راه‌اندازی و وارد شدید.' 
        : 'ورود به پنل مدیریت با موفقیت انجام شد.'
    });

  } catch (err: any) {
    console.error('Verify TOTP error:', err);
    return res.status(500).json({ success: false, error: 'خطا در بررسی کد احراز هویت دو عاملی' });
  }
};

app.post('/api/admin/verify-totp', handleVerifyTotpHandler);
app.post('/api/admin/verify-otp', handleVerifyTotpHandler);

// Admin Auth: Reset TOTP 2FA secret
app.post('/api/admin/reset-totp', requireAdminAuth, async (req, res) => {
  try {
    const result = await resetAdminTotpSecret(undefined, getSupabaseClient());
    if (!result.success) {
      return res.status(400).json({
        success: false,
        isEnvLocked: result.isEnvLocked,
        error: result.message
      });
    }
    return res.json({
      success: true,
      isEnvLocked: false,
      message: result.message
    });
  } catch (e: any) {
    return res.status(500).json({ success: false, error: 'خطا در بازنشانی تنظیمات 2FA' });
  }
});

// Admin Auth: Verify Active Session
app.get('/api/admin/verify-session', requireAdminAuth, (req, res) => {
  const session = (req as any).adminSession;
  res.json({ success: true, valid: true, admin: { email: session.email } });
});

// Admin Auth: Logout
app.post('/api/admin/logout', requireAdminAuth, (req, res) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (token) adminSecurityState.activeSessions.delete(token);
  res.json({ success: true, message: 'با موفقیت از پنل مدیریت خارج شدید.' });
});

// Admin Logs Endpoint
app.get('/api/admin/logs', requireAdminAuth, (req, res) => {
  res.json({ success: true, logs: adminSecurityState.loginLogs });
});

// Admin Settings Endpoint
app.get('/api/admin/settings', requireAdminAuth, async (req, res) => {
  const { adminEmail } = getAdminConfig();
  const activeAdminEmail = runtimeResendConfig.adminEmail || adminEmail;
  const isResendConfigured = Boolean(runtimeResendConfig.apiKey || process.env.RESEND_API_KEY);
  const fromEmail = normalizeResendFromEmail(runtimeResendConfig.fromEmail || process.env.RESEND_FROM_EMAIL);
  const totpInfo = await getAdminTotpSecret(undefined, getSupabaseClient());

  res.json({
    success: true,
    settings: {
      adminEmail: activeAdminEmail,
      emailService: 'resend',
      resendConfigured: isResendConfigured,
      resendApiKeyMasked: isResendConfigured ? 're_••••••••' : 'تنظیم نشده',
      resendFromEmail: fromEmail,
      // 2FA TOTP Status (Secret is NEVER sent to frontend)
      totpConfigured: Boolean(totpInfo.secret && totpInfo.isSetup),
      totpSource: totpInfo.source,
      isEnvLocked: totpInfo.source === 'env',
      // Backward compatibility fields
      smtpConfigured: isResendConfigured,
      smtpUser: fromEmail,
      activeSessionsCount: adminSecurityState.activeSessions.size,
      totalLogins: adminSecurityState.loginLogs.length
    }
  });
});

// Admin Update Email / Resend Credentials Endpoint
const handleUpdateEmailConfig = async (req: express.Request, res: express.Response) => {
  try {
    const { resendApiKey, apiKey, resendFromEmail, fromEmail, adminEmail, gmailUser, gmailPass } = req.body;
    
    // Accept either Resend specific params or legacy alias keys
    const newApiKey = (resendApiKey || apiKey || (gmailPass && gmailPass.startsWith('re_') ? gmailPass : '') || '').trim();
    const rawFromEmail = (resendFromEmail || fromEmail || (gmailUser && !gmailUser.includes('@gmail.com') ? gmailUser : '') || '').trim();
    const newFromEmail = rawFromEmail ? normalizeResendFromEmail(rawFromEmail) : '';
    const newAdminEmail = (adminEmail || '').trim();

    if (newApiKey) runtimeResendConfig.apiKey = newApiKey;
    if (newFromEmail) runtimeResendConfig.fromEmail = newFromEmail;
    if (newAdminEmail) runtimeResendConfig.adminEmail = newAdminEmail;

    const isResendConfigured = Boolean(runtimeResendConfig.apiKey || process.env.RESEND_API_KEY);

    // Save to Supabase DB so Vercel Serverless Functions can read it across stateless requests
    if (getSupabaseClient()) {
      try {
        const client = getSupabaseClient();
        if (client) {
          await client.from('site_settings').upsert({
            id: 'email_config',
            value: {
              apiKey: runtimeResendConfig.apiKey,
              fromEmail: runtimeResendConfig.fromEmail,
              adminEmail: runtimeResendConfig.adminEmail,
              updatedAt: new Date().toISOString()
            }
          });
        }
      } catch (dbErr) {
        console.warn('Could not persist Resend config to Supabase:', dbErr);
      }
    }

    return res.json({
      success: true,
      message: 'تنظیمات ارسال ایمیل (Resend API) با موفقیت در سرور به‌روزرسانی شد.',
      resendConfigured: isResendConfigured,
      fromEmail: runtimeResendConfig.fromEmail,
      adminEmail: runtimeResendConfig.adminEmail,
      // Backward-compat
      smtpConfigured: isResendConfigured,
      smtpUser: runtimeResendConfig.fromEmail
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'خطا در ذخیره تنظیمات ایمیل' });
  }
};

app.post('/api/admin/email-config', requireAdminAuth, handleUpdateEmailConfig);
app.post('/api/admin/smtp-config', requireAdminAuth, handleUpdateEmailConfig);

// Public Contact Endpoint
const handleContactMessage = async (req: express.Request, res: express.Response) => {
  try {
    const { name, email, subject, message } = req.body;
    if (!name || !email || !message) {
      return res.status(400).json({ success: false, error: 'نام، ایمیل و متن پیام الزامی است.' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || req.ip || '127.0.0.1';

    // 1. Rate Limiting Check: Max 3 contact form submissions per 24 hours per email & IP
    const rateCheck = checkContactRateLimit({ email: cleanEmail, ip: clientIp });
    if (!rateCheck.allowed) {
      return res.status(429).json({
        success: false,
        error: rateCheck.message || 'سقف مجاز ارسال پیام (حداکثر ۳ پیام در ۲۴ ساعت) تکمیل شده است. لطفاً بعداً تلاش کنید یا مستقیماً به ایمیل پشتیبانی پیام دهید.'
      });
    }

    const newMessage = {
      id: 'MSG-' + Date.now(),
      name: name.trim(),
      email: cleanEmail,
      subject: subject || 'پشتیبانی',
      message: message.trim(),
      timestamp: new Date().toISOString(),
      faDate: new Date().toLocaleDateString('fa-IR'),
      faTime: new Date().toLocaleTimeString('fa-IR'),
      read: false
    };

    contactMessages.unshift(newMessage);
    persistContactMessagesToSupabase().catch(() => {});

    const siteEmail = (runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();
    const safeName = escapeHtml(name.trim());
    const safeEmailHtml = escapeHtml(cleanEmail);
    const safeSubject = escapeHtml(subject || 'پشتیبانی');
    const safeMessageHtml = escapeHtml(message.trim()).replace(/\n/g, '<br/>');

    // 1. Send notification email to site owner
    await sendMailSafely({
      to: siteEmail,
      subject: `💬 پیام جدید از فرم تماس: ${name.trim()} (${newMessage.id})`,
      html: `
        <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
          <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; padding: 30px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
            <h2 style="color: #4338ca; margin-top: 0; border-bottom: 2px solid #e0e7ff; pb: 10px;">💬 پیام جدید در بخش تماس با فرشاد میرشکاری</h2>
            
            <div style="margin: 20px 0; font-size: 14px; line-height: 1.8;">
              <p><strong>کد تیکت:</strong> <span style="font-family: monospace; color: #4338ca;">${newMessage.id}</span></p>
              <p><strong>نام فرستنده:</strong> ${safeName}</p>
              <p><strong>ایمیل فرستنده:</strong> <a href="mailto:${safeEmailHtml}" style="color: #2563eb;">${safeEmailHtml}</a></p>
              <p><strong>موضوع پیام:</strong> ${safeSubject}</p>
              <p><strong>تاریخ و زمان:</strong> ${newMessage.faDate} - ساعت ${newMessage.faTime}</p>
            </div>

            <div style="background-color: #f1f5f9; border-right: 4px solid #6366f1; padding: 18px; border-radius: 8px; font-size: 13px; line-height: 1.8; color: #0f172a;">
              <strong>متن پیام:</strong><br/>
              ${safeMessageHtml}
            </div>

            <p style="font-size: 11px; color: #64748b; margin-top: 25px; border-top: 1px solid #f1f5f9; pt: 15px;">
              این پیام از فرم تماس با فرشاد میرشکاری وب‌سایت آکادمی ۴۰ دروازه ارسال گردیده است.
            </p>
          </div>
        </div>
      `
    }, 'contact-admin-notify');

    // 2. Send auto-reply confirmation email to the user
    const userHtml = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; padding: 30px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
          
          <div style="text-align: center; margin-bottom: 25px;">
            <h2 style="color: #4338ca; margin: 0 0 8px 0;">✨ پیام شما دریافت شد</h2>
            <p style="color: #64748b; font-size: 13px; margin: 0;">آکادمی ۴۰ دروازه | فرشاد میرشکاری</p>
          </div>

          <p style="font-size: 14px; line-height: 1.8; color: #334155;">
            جناب آقای / سرکار خانم <strong>${safeName}</strong> عزیز، با سلام و احترام؛
          </p>

          <p style="font-size: 13px; line-height: 1.8; color: #475569;">
            پیام شما با موفقیت در سیستم تیکتینگ آکادمی ۴۰ دروازه ثبت گردید. پیام شما توسط فرشاد میرشکاری و تیم پشتیبانی بررسی شده و در کمتر از ۲۴ ساعت آینده، پاسخ آن به همین آدرس ایمیل ارسال خواهد شد.
          </p>

          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin: 20px 0; font-size: 13px; line-height: 1.8;">
            <h4 style="color: #312e81; margin-top: 0; margin-bottom: 12px; font-size: 14px;">📋 خلاصه پیام ثبت شده شما:</h4>
            <p style="margin: 4px 0;"><strong>کد پیگیری:</strong> <span style="font-family: monospace; color: #4338ca;">${newMessage.id}</span></p>
            <p style="margin: 4px 0;"><strong>موضوع:</strong> ${safeSubject}</p>
            <p style="margin: 4px 0;"><strong>تاریخ ثبت:</strong> ${newMessage.faDate} - ساعت ${newMessage.faTime}</p>
            <div style="margin-top: 10px; padding-top: 10px; border-top: 1px dashed #cbd5e1; color: #334155;">
              <strong>متن پیام:</strong><br/>
              ${safeMessageHtml}
            </div>
          </div>

          <div style="background-color: #eff6ff; border-radius: 10px; padding: 15px; font-size: 12px; color: #1e40af; line-height: 1.6;">
            💡 <strong>نکته:</strong> اگر نیاز به ارسال فایل یا توضیحات تکمیلی دارید، می‌توانید مستقیماً به همین ایمیل (40gates.main@gmail.com) یا اکانت تلگرام <a href="https://t.me/GodOfDreamsAcademy" style="color: #2563eb; font-weight: bold;">t.me/GodOfDreamsAcademy</a> پیام دهید.
          </div>

          <div style="text-align: center; margin-top: 30px; pt: 20px; border-top: 1px solid #f1f5f9; color: #94a3b8; font-size: 11px;">
            آکادمی ۴۰ دروازه — مرجع تخصصی رویابینی آگاهانه<br/>
            ایمیل رسمی: <a href="mailto:40gates.main@gmail.com" style="color: #6366f1;">40gates.main@gmail.com</a>
          </div>

        </div>
      </div>
    `;

    await sendMailSafely({
      to: cleanEmail,
      subject: `✨ دریافت پیام شما در آکادمی ۴۰ دروازه (کد تیکت: ${newMessage.id})`,
      html: userHtml
    }, 'contact-user-autoreply');

    // Record contact message in rate limiter and sync to Supabase
    recordContactMessage({ email: cleanEmail, ip: clientIp }, Date.now(), getSupabaseClient());

    return res.json({ 
      success: true, 
      message: 'پیام شما ثبت شد. یک ایمیل تاییدیه دریافت پیام به آدرس ایمیل شما ارسال گردید.',
      ticketId: newMessage.id
    });
  } catch (err: any) {
    console.error('Contact endpoint error:', err);
    return res.status(500).json({ success: false, error: 'خطا در ثبت پیام' });
  }
};

app.post('/api/contact', handleContactMessage);
app.post('/api/email/contact', handleContactMessage);

// Protected Contact Messages Endpoints for Admin
app.get('/api/admin/contact-messages', requireAdminAuth, async (req, res) => {
  await syncContactMessagesFromSupabase();
  res.json({ success: true, messages: contactMessages });
});

app.patch('/api/admin/contact-messages/:id', requireAdminAuth, async (req, res) => {
  const msg = contactMessages.find(m => m.id === req.params.id);
  if (msg) {
    msg.read = true;
    await persistContactMessagesToSupabase();
    return res.json({ success: true, message: 'وضعیت پیام به خوانده شده تغییر یافت.', messages: contactMessages });
  }
  return res.status(404).json({ success: false, error: 'پیام یافت نشد.' });
});

// DELETE Contact Message
app.delete('/api/admin/contact-messages/:id', requireAdminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const idx = contactMessages.findIndex(m => m.id === id);
    if (idx >= 0) {
      contactMessages.splice(idx, 1);
      await persistContactMessagesToSupabase();
      return res.json({ success: true, message: 'پیام با موفقیت حذف گردید.', messages: contactMessages });
    }
    return res.status(404).json({ success: false, error: 'پیام مورد نظر یافت نشد.' });
  } catch (err: any) {
    console.error('Delete message error:', err);
    return res.status(500).json({ success: false, error: 'خطا در حذف پیام' });
  }
});

// POST Reply to Contact Message (Sends formatted email to user)
app.post('/api/admin/contact-messages/:id/reply', requireAdminAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { replyText, replySubject } = req.body;

    if (!replyText || !replyText.trim()) {
      return res.status(400).json({ success: false, error: 'لطفاً متن پاسخ را وارد نمایید.' });
    }

    const msg = contactMessages.find(m => m.id === id);
    if (!msg) {
      return res.status(404).json({ success: false, error: 'پیام مورد نظر یافت نشد.' });
    }

    const subject = replySubject?.trim() || `✨ پاسخ به پیام شما: ${msg.subject || 'پشتیبانی آکادمی ۴۰ دروازه'} (کد: ${msg.id})`;
    const adminEmail = (runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();
    const replyDateFa = new Date().toLocaleDateString('fa-IR');
    const replyTimeFa = new Date().toLocaleTimeString('fa-IR');

    const emailHtml = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
          
          <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 25px 20px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 20px; color: #fbbf24;">پاسخ پشتیبانی آکادمی ۴۰ دروازه</h1>
            <p style="margin: 6px 0 0 0; font-size: 12px; color: #e0e7ff;">فرشاد میرشکاری — مرجع تخصصی رویابینی آگاهانه</p>
          </div>

          <div style="padding: 30px; font-size: 14px; line-height: 1.8; color: #334155;">
            <p style="margin-top: 0; font-size: 15px;">
              جناب آقای / سرکار خانم <strong>${msg.name}</strong> عزیز، با سلام و درود؛
            </p>

            <p style="color: #475569;">
              در پاسخ به پیامی که از طریق فرم تماس وب‌سایت با شناسه پیگیری <strong style="font-family: monospace; color: #4338ca;">${msg.id}</strong> ثبت نموده‌اید:
            </p>

            <!-- Admin Reply Text Box -->
            <div style="background-color: #f0fdf4; border-right: 4px solid #16a34a; border-radius: 10px; padding: 20px; margin: 20px 0; font-size: 14px; line-height: 1.9; color: #14532d; box-shadow: 0 2px 4px rgba(0,0,0,0.02);">
              <h4 style="margin: 0 0 10px 0; color: #166534; font-size: 14px;">
                ✍️ متن پاسخ مدیریت / فرشاد میرشکاری:
              </h4>
              <div style="white-space: pre-wrap;">${replyText.trim().replace(/\n/g, '<br/>')}</div>
            </div>

            <!-- Original Message Quote Box -->
            <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; margin: 20px 0; font-size: 12px; line-height: 1.7; color: #64748b;">
              <h5 style="margin: 0 0 8px 0; color: #334155; font-size: 13px;">📋 نقل‌قول پیام اولیه شما:</h5>
              <p style="margin: 3px 0;"><strong>موضوع:</strong> ${msg.subject || 'پشتیبانی'}</p>
              <p style="margin: 3px 0;"><strong>تاریخ ارسال:</strong> ${msg.faDate} ساعت ${msg.faTime}</p>
              <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed #cbd5e1; color: #475569;">
                ${msg.message.replace(/\n/g, '<br/>')}
              </div>
            </div>

            <p style="font-size: 13px; color: #64748b; margin-top: 20px;">
              در صورت وجود هرگونه پرسش یا نیاز به توضیحات بیشتر، می‌توانید مستقیماً به همین ایمیل پاسخ دهید یا از طریق تلگرام با ما در ارتباط باشید:
            </p>

            <div style="background-color: #eff6ff; border-radius: 10px; padding: 12px 15px; font-size: 12px; color: #1e40af; display: inline-block; margin-top: 5px;">
              💬 پشتیبانی تلگرام: <a href="https://t.me/GodOfDreamsAcademy" style="color: #2563eb; font-weight: bold; text-decoration: none;">t.me/GodOfDreamsAcademy</a>
            </div>
          </div>

          <div style="background-color: #f1f5f9; padding: 15px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            آکادمی ۴۰ دروازه | ایمیل رسمی: <a href="mailto:${adminEmail}" style="color: #6366f1;">${adminEmail}</a> | وب‌سایت: <a href="https://40gates.ir" style="color: #6366f1;">40gates.ir</a>
          </div>

        </div>
      </div>
    `;

    await sendMailSafely({
      to: msg.email,
      subject,
      html: emailHtml,
      replyTo: adminEmail
    }, 'contact-reply');

    msg.read = true;
    msg.replied = true;
    msg.replyText = replyText.trim();
    msg.replySubject = subject;
    msg.repliedAt = `${replyDateFa} ساعت ${replyTimeFa}`;

    await persistContactMessagesToSupabase();

    return res.json({
      success: true,
      message: 'پاسخ با موفقیت به ایمیل کاربر ارسال گردید.',
      messageItem: msg,
      messages: contactMessages
    });

  } catch (err: any) {
    console.error('Reply contact error:', err);
    return res.status(500).json({ success: false, error: 'خطا در ارسال پاسخ به ایمیل' });
  }
});

// GET /api/supabase/status - Test live connection to Supabase
app.get('/api/supabase/status', async (req, res) => {
  const url = (runtimeSupabaseConfig.url || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (runtimeSupabaseConfig.anonKey || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const serviceKey = (runtimeSupabaseConfig.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const isConfigured = Boolean(url && (anonKey || serviceKey));

  if (!isConfigured) {
    return res.json({
      connected: false,
      configured: false,
      url: url || null,
      hasAnonKey: Boolean(anonKey),
      hasServiceKey: Boolean(serviceKey),
      message: 'کلیدهای اتصال VITE_SUPABASE_URL و VITE_SUPABASE_ANON_KEY هنوز مقداردهی نشده‌اند.'
    });
  }

  try {
    const checkUrl = `${url.replace(/\/$/, '')}/rest/v1/`;
    const response = await fetch(checkUrl, {
      method: 'GET',
      headers: {
        'apikey': anonKey || serviceKey,
        'Authorization': `Bearer ${anonKey || serviceKey}`
      }
    });

    if (response.ok || response.status === 200 || response.status === 401 || response.status === 404) {
      return res.json({
        connected: true,
        configured: true,
        url,
        hasAnonKey: Boolean(anonKey),
        hasServiceKey: Boolean(serviceKey),
        httpStatus: response.status,
        message: 'اتصال به دیتابیس Supabase با موفقیت برقرار است.'
      });
    } else {
      return res.json({
        connected: false,
        configured: true,
        url,
        hasAnonKey: Boolean(anonKey),
        hasServiceKey: Boolean(serviceKey),
        httpStatus: response.status,
        message: `پاسخ ناخواسته از Supabase (کد ${response.status}). صحت کلیدها را بررسی کنید.`
      });
    }
  } catch (err: any) {
    return res.json({
      connected: false,
      configured: true,
      url,
      hasAnonKey: Boolean(anonKey),
      hasServiceKey: Boolean(serviceKey),
      error: err?.message || String(err),
      message: 'خطا در شبکه هنگام برقراری ارتباط با Supabase. URL پروژه را چک کنید.'
    });
  }
});

// POST /api/supabase/config - Update Supabase keys at runtime
app.post('/api/supabase/config', (req, res) => {
  const { url, anonKey, serviceKey } = req.body;
  if (url !== undefined) runtimeSupabaseConfig.url = String(url).trim();
  if (anonKey !== undefined) runtimeSupabaseConfig.anonKey = String(anonKey).trim();
  if (serviceKey !== undefined) runtimeSupabaseConfig.serviceKey = String(serviceKey).trim();

  return res.json({
    success: true,
    message: 'تنظیمات کلیدهای Supabase به‌روزرسانی گردید.',
    config: {
      url: runtimeSupabaseConfig.url,
      hasAnonKey: Boolean(runtimeSupabaseConfig.anonKey),
      hasServiceKey: Boolean(runtimeSupabaseConfig.serviceKey)
    }
  });
});

app.patch('/api/admin/contact-messages/:id', requireAdminAuth, (req, res) => {
  const msg = contactMessages.find(m => m.id === req.params.id);
  if (msg) {
    msg.read = true;
    return res.json({ success: true, message: 'وضعیت پیام به خوانده شده تغییر یافت.' });
  }
  return res.status(404).json({ success: false, error: 'پیام یافت نشد.' });
});

// API Endpoint 2: Get Email Logs
app.get('/api/email/logs', async (req, res) => {
  const logs = await syncEmailLogsFromSupabase();
  res.json({ success: true, logs });
});

// Admin & Developer Test Email Endpoint (with Resend API)
const handleTestEmail = async (req: express.Request, res: express.Response) => {
  try {
    const adminIdentifier = (req as any).adminSession?.email || (req as any).adminSession?.token || 'admin-user';

    // 1. Check Rate Limit: Max 5 test emails per 10 minutes
    const rateCheck = checkAdminTestEmailRateLimit(adminIdentifier);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        success: false,
        error: rateCheck.message || 'سقف مجاز ارسال ایمیل تست (۵ ایمیل در ۱۰ دقیقه) تکمیل شده است. لطفاً چند دقیقه صبر کنید.'
      });
    }

    const { testEmail, to } = req.body;
    const target = (testEmail || to || runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();

    const isConfigured = Boolean(runtimeResendConfig.apiKey || process.env.RESEND_API_KEY);
    const result = await sendMailSafely({
      to: target,
      subject: '🧪 ایمیل آزمایشی آکادمی ۴۰ دروازه - تست سرویس Resend API',
      html: `
        <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; padding: 25px; background: #0f172a; color: #fff; border-radius: 12px;">
          <h2 style="color: #38bdf8; margin-top: 0;">✅ تست ارسال ایمیل Resend API موفقیت‌آمیز بود!</h2>
          <p>این ایمیل جهت تست سرویس ارسال ایمیل مدرن آکادمی ۴۰ دروازه از طریق <strong>Resend API</strong> ارسال گردیده است.</p>
          <div style="background: #1e293b; padding: 15px; border-radius: 8px; margin: 15px 0; font-size: 13px;">
            <p style="margin: 4px 0;"><strong>فرستنده:</strong> ${runtimeResendConfig.fromEmail || process.env.RESEND_FROM_EMAIL || 'Academy 40 Gates <onboarding@resend.dev>'}</p>
            <p style="margin: 4px 0;"><strong>گیرنده:</strong> ${target}</p>
            <p style="margin: 4px 0;"><strong>زمان ارسال:</strong> ${new Date().toLocaleString('fa-IR')}</p>
          </div>
          <p style="font-size: 12px; color: #94a3b8; margin-bottom: 0;">سیستم ارسال ایمیل به Resend متصل است و عملیات با موفقیت تایید شد.</p>
        </div>
      `
    }, 'test-email');

    // Record test email in rate limiter
    recordAdminTestEmail(adminIdentifier, Date.now(), getSupabaseClient());

    return res.json({
      success: result.success,
      status: result.status,
      configured: isConfigured,
      message: result.status === 'sent' 
        ? `ایمیل تست با موفقیت از طریق Resend API به ${target} ارسال شد.` 
        : result.status === 'simulated'
        ? `کلید RESEND_API_KEY در متغیرهای محیطی یافت نشد. ارسال شبیه‌سازی شد (محیط آزمایشی).` 
        : `خطا در ارسال ایمیل از طریق Resend API: ${result.error}`,
      details: result
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'خطا در تست ایمیل' });
  }
};

app.post('/api/admin/test-email', requireAdminAuth, handleTestEmail);
app.post('/api/email/test', requireAdminAuth, handleTestEmail);

// API Endpoint: Password Reset Email (Rate limited to 3 per 24h & 10m cooldown)
app.post('/api/email/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ success: false, error: 'آدرس ایمیل معتبر الزامی است.' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // 1. Rate Limiting Check: Max 3 requests in 24 hours per email + 10-minute cooldown
    const rateCheck = checkForgotPasswordRateLimit(cleanEmail);
    if (!rateCheck.allowed) {
      console.warn(`[FORGOT_PASSWORD_BLOCKED] Rate limit blocked for ${cleanEmail}: ${rateCheck.reason}`);
      return res.status(429).json({
        success: false,
        error: rateCheck.message,
        reason: rateCheck.reason,
        waitMinutes: rateCheck.waitMinutes
      });
    }

    const adminEmail = runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || '40gates.main@gmail.com';

    // 2. Send instruction email to the requesting user
    const userResetHtml = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; padding: 30px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
          <div style="text-align: center; margin-bottom: 25px;">
            <h2 style="color: #4338ca; margin: 0 0 8px 0;">🔑 بازیابی کلمه عبور - آکادمی ۴۰ دروازه</h2>
            <p style="color: #64748b; font-size: 13px; margin: 0;">راهنمای تنظیم مجدد گذرواژه حساب کاربری</p>
          </div>

          <p style="font-size: 14px; line-height: 1.8; color: #334155;">
            سلام دوست گرامی؛<br/>
            درخواست بازیابی کلمه عبور برای حساب کاربری متصل به ایمیل <strong>${cleanEmail}</strong> ثبت شده است.
          </p>

          <div style="background-color: #f1f5f9; border-right: 4px solid #6366f1; padding: 15px; border-radius: 8px; margin: 20px 0; font-size: 13px; line-height: 1.8;">
            جهت تسریع در بازیابی کلمه عبور و حفظ امنیت حساب، لطفاً با ایمیل پشتیبانی به آدرس <a href="mailto:${adminEmail}" style="color: #2563eb; font-weight: bold;">${adminEmail}</a> یا پشتیبانی تلگرام <a href="https://t.me/GodOfDreamsAcademy" style="color: #2563eb; font-weight: bold;">t.me/GodOfDreamsAcademy</a> در ارتباط باشید.
          </div>

          <p style="font-size: 12px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 15px; margin-top: 20px;">
            اگر این درخواست توسط شما ثبت نشده است، می‌توانید این ایمیل را نادیده بگیرید.
          </p>
        </div>
      </div>
    `;

    const userEmailResult = await sendMailSafely({
      to: cleanEmail,
      subject: '🔑 درخواست بازیابی کلمه عبور در آکادمی ۴۰ دروازه',
      html: userResetHtml,
    }, 'forgot-password');

    // 3. Notify site admin about password reset request
    try {
      await sendMailSafely({
        to: adminEmail,
        subject: `🔑 درخواست بازیابی کلمه عبور: ${cleanEmail}`,
        html: `
          <div dir="rtl" style="font-family: Tahoma, sans-serif; padding: 20px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
            <h3 style="color: #fbbf24;">🔑 درخواست بازیابی رمز عبور جدید ثبت شد</h3>
            <p><strong>ایمیل کاربر:</strong> ${cleanEmail}</p>
            <p><strong>تاریخ و زمان:</strong> ${new Date().toLocaleDateString('fa-IR')} - ساعت ${new Date().toLocaleTimeString('fa-IR')}</p>
          </div>
        `
      }, 'forgot-password-admin-notify');
    } catch (e) {
      console.warn('Admin password reset notify err:', e);
    }

    // Record success only when email succeeds (or keep state synced)
    if (userEmailResult.success) {
      recordForgotPasswordSuccess(cleanEmail, Date.now(), getSupabaseClient());
    }

    return res.status(userEmailResult.success ? 200 : 502).json({
      success: userEmailResult.success,
      message: userEmailResult.success ? 'دستورالعمل بازیابی کلمه عبور به ایمیل شما ارسال شد.' : undefined,
      error: userEmailResult.success ? undefined : userEmailResult.error,
      status: userEmailResult.status
    });
  } catch (err: any) {
    console.error('Forgot password endpoint error:', err);
    return res.status(500).json({ success: false, error: 'خطا در فرآیند بازیابی کلمه عبور' });
  }
});

// API Endpoint 3: Register / Welcome Email
app.post('/api/email/welcome', async (req, res) => {
  try {
    const { email, fullName } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, error: 'آدرس ایمیل الزامی است' });
    }

    const gmailUser = process.env.GMAIL_USER;

    const htmlContent = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
          
          <!-- Header -->
          <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 30px 20px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 22px; color: #fbbf24;">آکادمی ۴۰ دروازه</h1>
            <p style="margin: 8px 0 0 0; font-size: 13px; color: #e0e7ff;">شاهکلید یادگیری عمیق در قلمرو رویاها</p>
          </div>

          <!-- Content -->
          <div style="padding: 25px; line-height: 1.8; font-size: 14px;">
            <h2 style="color: #312e81; font-size: 18px; margin-top: 0;">سلام ${escapeHtml(fullName || 'سالک گرامی')} عزیز، خوش آمدید! 🌸</h2>
            <p>عضویت شما در وبسایت رسمی آکادمی ۴۰ دروازه با موفقیت ثبت گردید.</p>
            
            <div style="background-color: #f1f5f9; border-right: 4px solid #6366f1; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <p style="margin: 0; font-weight: bold; color: #1e1b4b;">«شما هر شب موقع خواب به دنیای شخصی خویش قدم می‌گذارید؛ و از این حق انتخاب برخوردار هستید که به شکل آدمی معمولی یا در قامت پادشاهی بی‌همتا ظاهر شوید. آری؛ انتخاب با خود شماست. البته به این شرط که صاحب گوهر خودآگاهی باشید.»</p>
              <p style="margin: 8px 0 0 0; font-size: 12px; color: #4338ca; font-style: italic;">— فرشاد میرشکاری</p>
            </div>

            <p>اکنون می‌توانید از پنل کاربری خود به تمامی دوره‌های ثبت‌نامی، کتاب‌های دیجیتال و فایل‌های صوتی دسترسی داشته باشید.</p>

            <div style="text-align: center; margin: 30px 0;">
              <a href="${process.env.APP_URL || 'https://40gates.ir'}/#dashboard" style="background: linear-gradient(to right, #4f46e5, #7c3aed); color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 12px; font-weight: bold; display: inline-block;">ورود به حساب کاربری</a>
            </div>

            <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 25px 0;" />

            <div style="font-size: 12px; color: #64748b; line-height: 1.6;">
              <p style="margin: 0;"><strong>راه ارتباط مستقیم با فرشاد میرشکاری:</strong></p>
              <p style="margin: 4px 0;">📷 اینستاگرام: <a href="https://www.instagram.com/40gates_ir" style="color: #4f46e5;">instagram.com/40gates_ir</a></p>
              <p style="margin: 4px 0;">✈️ تلگرام: <a href="https://t.me/GodOfDreamsAcademy" style="color: #0284c7;">t.me/GodOfDreamsAcademy</a></p>
              ${gmailUser ? `<p style="margin: 4px 0;">✉️ ایمیل پشتیبانی: <a href="mailto:${gmailUser}" style="color: #4f46e5;">${gmailUser}</a></p>` : ''}
            </div>
          </div>

          <!-- Footer -->
          <div style="background-color: #f8fafc; padding: 15px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            © تمامی حقوق برای آکادمی ۴۰ دروازه و فرشاد میرشکاری محفوظ است.
          </div>
        </div>
      </div>
    `;

    // Store user in server memory store
    if (email) {
      const existingUser = registeredUsersStore.find(u => u.email.toLowerCase() === email.trim().toLowerCase());
      if (!existingUser) {
        registeredUsersStore.unshift({
          id: 'USR-' + Date.now(),
          fullName: fullName || 'هنرجوی رویابینی شفاف',
          email: email.trim(),
          phone: '',
          registeredAt: new Date().toISOString(),
          faDate: new Date().toLocaleDateString('fa-IR')
        });
      }
    }

    const welcomeResult = await sendMailSafely({
      to: email.trim(),
      subject: 'خوش آمدید به آکادمی ۴۰ دروازه | بیداری در قلمرو رویاها',
      html: htmlContent,
    }, 'welcome');

    return res.json({ 
      success: welcomeResult.success,
      registered: true,
      emailSent: welcomeResult.success,
      error: welcomeResult.error,
      message: welcomeResult.status === 'sent'
        ? 'ایمیل خوش‌آمدگویی با موفقیت ارسال شد.'
        : welcomeResult.status === 'simulated'
        ? 'ثبت‌نام انجام شد اما کلید RESEND_API_KEY تنظیم نشده است.'
        : `ثبت‌نام انجام شد (${welcomeResult.error})`,
      status: welcomeResult.status
    });
  } catch (err: any) {
    console.error('Welcome Email error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'خطا در ارسال ایمیل' });
  }
});

// API Endpoint 4: Order Creation Email (To Customer & To Site Owner)
app.post('/api/email/order-created', async (req, res) => {
  try {
    const { order, customerEmail, customerName } = req.body;
    if (!order || !customerEmail) {
      return res.status(400).json({ success: false, error: 'اطلاعات سفارش و ایمیل نامعتبر است' });
    }

    // 1. Free Order Guard: Do not send transactional emails for free orders
    if (isFreeOrder(order)) {
      console.log(`ℹ️ [FREE ORDER] /api/email/order-created - Order #${order.id} is free. Skipping email.`);
      return res.json({ 
        success: true, 
        message: 'سفارش رایگان با موفقیت ثبت شد (برای سفارش‌های رایگان ایمیل ارسال نمی‌شود).',
        emailSkipped: true,
        reason: 'free_order'
      });
    }

    // 2. Anti-Duplicate Email Guard: Exactly 1 email per order creation
    const eventKey = `order-created:${order.id}`;
    if (hasEmailBeenSent(eventKey)) {
      console.log(`ℹ️ [DUPLICATE EMAIL SKIPPED] Email for order event ${eventKey} has already been sent.`);
      return res.json({ 
        success: true, 
        message: 'ایمیل سفارش قبلاً ارسال شده است.',
        emailSkipped: true,
        reason: 'already_sent'
      });
    }

    const adminEmail = runtimeResendConfig.adminEmail || process.env.ADMIN_EMAIL || process.env.GMAIL_USER || '40gates.main@gmail.com';

    const items = order.items || [];
    const subtotal = order.subtotal || 0;
    const shippingFee = order.shippingFee || 0;
    const totalAmount = order.totalAmount || 0;

    const itemsHtml = items.map((item: any) => `
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px; font-size: 13px;">${item.title || 'محصول'} (${item.quantity || 1} عدد)</td>
        <td style="padding: 10px; font-size: 13px; text-align: left; font-weight: bold; color: #4338ca;">
          ${((item.price || 0) * (item.quantity || 1)).toLocaleString('fa-IR')} تومان
        </td>
      </tr>
    `).join('');

    // HTML for Customer
    const customerHtml = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
          
          <!-- Header -->
          <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 25px 20px; text-align: center; color: #ffffff;">
            <h1 style="margin: 0; font-size: 20px; color: #fbbf24;">تایید ثبت سفارش - آکادمی ۴۰ دروازه</h1>
            <p style="margin: 6px 0 0 0; font-size: 12px; color: #e0e7ff;">شماره سفارش: ${order.id}</p>
          </div>

          <!-- Content -->
          <div style="padding: 25px; font-size: 13px; line-height: 1.8;">
            <p>سلام <strong>${customerName || 'کاربر گرامی'}</strong> عزیز،</p>
            <p>سفارش شما با موفقیت در سیستم ثبت گردید و هم‌اکنون در مرحله <strong>تایید و پردازش اولیه</strong> قرار دارد.</p>

            <h3 style="color: #312e81; font-size: 15px; border-bottom: 2px solid #e0e7ff; padding-bottom: 6px; margin-top: 20px;">اقلام سفارش:</h3>
            <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
              <thead>
                <tr style="background-color: #f8fafc; border-bottom: 2px solid #cbd5e1;">
                  <th style="padding: 8px; text-align: right; font-size: 12px; color: #64748b;">محصول</th>
                  <th style="padding: 8px; text-align: left; font-size: 12px; color: #64748b;">مبلغ</th>
                </tr>
              </thead>
              <tbody>
                ${itemsHtml}
              </tbody>
            </table>

            <div style="background-color: #f8fafc; border-radius: 12px; padding: 15px; margin: 15px 0;">
              <p style="margin: 4px 0; display: flex; justify-content: space-between;">
                <span>جمع کل اقلام:</span> <strong>${subtotal.toLocaleString('fa-IR')} تومان</strong>
              </p>
              ${shippingFee > 0 ? `
              <p style="margin: 4px 0; display: flex; justify-content: space-between;">
                <span>هزینه ارسال پستی:</span> <strong>${shippingFee.toLocaleString('fa-IR')} تومان</strong>
              </p>` : ''}
              <p style="margin: 8px 0 0 0; font-size: 15px; font-weight: bold; color: #1e1b4b; border-top: 1px dashed #cbd5e1; padding-top: 8px;">
                مبلغ نهایی پرداختی: ${totalAmount.toLocaleString('fa-IR')} تومان
              </p>
            </div>

            ${order.trackingCode ? `
            <div style="background-color: #e0e7ff; border-right: 4px solid #4f46e5; padding: 12px; border-radius: 8px; margin: 15px 0;">
              <span style="font-size: 12px; color: #312e81; display: block; font-weight: bold;">کد رهگیری پستی مرسوله:</span>
              <strong style="font-size: 16px; color: #1e1b4b; letter-spacing: 1px;">${order.trackingCode}</strong>
            </div>
            ` : ''}

            <p style="font-size: 12px; color: #64748b; margin-top: 20px;">
              با سپاس از اعتماد شما به آکادمی ۴۰ دروازه. هرگونه تغییر در وضعیت سفارش مجدداً از طریق همین ایمیل اطلاع‌رسانی خواهد شد.
            </p>
          </div>

          <!-- Footer -->
          <div style="background-color: #f8fafc; padding: 12px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            پشتیبانی آکادمی ۴۰ دروازه
          </div>
        </div>
      </div>
    `;

    // 1. Send email to Customer
    const customerResult = await sendMailSafely({
      to: customerEmail.trim(),
      subject: `تایید سفارش #${order.id} - آکادمی ۴۰ دروازه`,
      html: customerHtml,
    }, 'order-customer');

    // 2. Send email notification to Site Owner / Admin
    const ownerHtml = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; padding: 20px; color: #0f172a;">
        <h2 style="color: #047857;">🔔 سفارش جدید در وبسایت ثبت شد!</h2>
        <p><strong>شماره سفارش:</strong> ${order.id}</p>
        <p><strong>نام مشتری:</strong> ${customerName || order.shippingAddress?.fullName || 'ثبت شده'}</p>
        <p><strong>ایمیل مشتری:</strong> ${customerEmail}</p>
        <p><strong>تلفن مشتری:</strong> ${order.shippingAddress?.phone || '-'}</p>
        <p><strong>مبلغ کل:</strong> ${totalAmount.toLocaleString('fa-IR')} تومان</p>
        <p><strong>روش پرداخت:</strong> ${order.paymentGateway || 'کارت به کارت'}</p>
        <p><strong>آدرس ارسال:</strong> ${order.shippingAddress?.address || 'ارسال دیجیتال/آنلاین'}</p>
        <hr/>
        <h4>اقلام سفارش:</h4>
        <ul>
          ${items.map((i: any) => `<li>${i.title || 'محصول'} - ${i.quantity || 1} عدد (${(i.price || 0).toLocaleString('fa-IR')} تومان)</li>`).join('')}
        </ul>
      </div>
    `;

    const adminResult = await sendMailSafely({
      to: adminEmail.trim(),
      subject: `🔔 سفارش جدید ثبت شد #${order.id} - ${totalAmount.toLocaleString('fa-IR')} تومان`,
      html: ownerHtml,
    }, 'order-admin');

    // Mark email event as sent only when Resend succeeds
    const anyOrderEmailSent = customerResult.success || adminResult.success;
    if (anyOrderEmailSent) {
      markEmailAsSent(eventKey, Date.now(), getSupabaseClient());
    }

    // Store order in server memory store
    if (order && order.id) {
      const existingIdx = serverOrdersStore.findIndex(o => o.id === order.id);
      if (existingIdx >= 0) {
        serverOrdersStore[existingIdx] = { ...serverOrdersStore[existingIdx], ...order };
      } else {
        serverOrdersStore.unshift(order);
      }
    }

    return res.json({ 
      success: anyOrderEmailSent,
      emailSent: anyOrderEmailSent,
      message: anyOrderEmailSent ? 'سفارش ثبت و ایمیل با موفقیت ارسال گردید.' : (customerResult.error || adminResult.error || 'خطا در ارسال ایمیل سفارش.'),
      customerStatus: customerResult.status,
      adminStatus: adminResult.status
    });
  } catch (err: any) {
    console.error('Order email error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'خطا در ارسال ایمیل سفارش' });
  }
});

// API Endpoint 5: Order Status Update Email (Confirming, Preparing, Shipped)
app.post('/api/email/order-status', async (req, res) => {
  try {
    const { orderId, newStatus, trackingCode, customerEmail, customerName } = req.body;
    if (!orderId || !customerEmail) {
      return res.status(400).json({ success: false, error: 'پارامترهای تغییر وضعیت سفارش نامعتبر است' });
    }

    // Anti-duplicate status email check
    const statusEventKey = `order-status:${orderId}:${newStatus || 'updated'}`;
    if (hasEmailBeenSent(statusEventKey)) {
      console.log(`ℹ️ [DUPLICATE EMAIL SKIPPED] Status update email for ${statusEventKey} already sent.`);
      return res.json({
        success: true,
        message: 'ایمیل تغییر وضعیت برای این مرحله قبلاً ارسال شده است.',
        emailSkipped: true,
        reason: 'already_sent'
      });
    }

    // Update in server store
    const targetOrder = serverOrdersStore.find(o => o.id === orderId);
    if (targetOrder) {
      if (newStatus) targetOrder.status = newStatus;
      if (trackingCode) targetOrder.trackingCode = trackingCode;
    }

    const statusLabels: Record<string, string> = {
      pending: 'در انتظار پرداخت و تایید اولیه',
      processing: 'تایید سفارش و در حال آماده‌سازی',
      shipped: 'ارسال شده با پست پیشتاز',
      completed: 'تکمیل شده و تحویل داده شده',
      cancelled: 'لغو شده'
    };

    const label = statusLabels[newStatus] || newStatus;

    const htmlContent = `
      <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
        <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0;">
          <div style="background: linear-gradient(135deg, #1e1b4b, #312e81); padding: 25px; text-align: center; color: #ffffff;">
            <h2 style="margin: 0; color: #fbbf24;">بروزرسانی وضعیت سفارش #${orderId}</h2>
            <p style="margin: 6px 0 0 0; font-size: 13px;">آکادمی ۴۰ دروازه - فرشاد میرشکاری</p>
          </div>

          <div style="padding: 25px; font-size: 13px; line-height: 1.8;">
            <p>سلام <strong>${customerName || 'کاربر گرامی'}</strong> عزیز،</p>
            <p>وضعیت سفارش شما شماره <strong>#${orderId}</strong> تغییر کرد:</p>

            <div style="background-color: #f1f5f9; border-right: 4px solid #4f46e5; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <span style="font-size: 12px; color: #64748b; display: block;">وضعیت جدید سفارش:</span>
              <strong style="font-size: 16px; color: #1e1b4b;">${label}</strong>
            </div>

            ${trackingCode ? `
            <div style="background-color: #ecfdf5; border: 1px solid #a7f3d0; padding: 15px; border-radius: 12px; margin: 20px 0;">
              <h4 style="margin: 0 0 6px 0; color: #047857; font-size: 14px;">کد رهگیری مرسوله پستی:</h4>
              <p style="margin: 0; font-size: 18px; font-weight: bold; color: #065f46; letter-spacing: 1px;">${trackingCode}</p>
              <p style="margin: 8px 0 0 0; font-size: 11px; color: #047857;">می‌توانید مرسوله خود را از طریق سامانه epost.post.ir پیگیری نمایید.</p>
            </div>
            ` : ''}

            <div style="text-align: center; margin: 25px 0;">
              <a href="${process.env.APP_URL || 'https://40gates.ir'}/#track/${orderId}" style="background-color: #4f46e5; color: #ffffff; text-decoration: none; padding: 10px 24px; border-radius: 10px; font-weight: bold; display: inline-block;">پیگیری مستقیم سفارش</a>
            </div>
          </div>

          <div style="background-color: #f8fafc; padding: 12px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            با تشکر - آکادمی ۴۰ دروازه
          </div>
        </div>
      </div>
    `;

    const statusEmailResult = await sendMailSafely({
      to: customerEmail.trim(),
      subject: `تغییر وضعیت سفارش #${orderId}: ${label} - آکادمی ۴۰ دروازه`,
      html: htmlContent,
    }, 'order-status');

    // Mark email event as sent only when Resend succeeds
    if (statusEmailResult.success) {
      markEmailAsSent(statusEventKey, Date.now(), getSupabaseClient());
    }

    return res.json({ 
      success: statusEmailResult.success,
      emailSent: statusEmailResult.success,
      error: statusEmailResult.error,
      message: statusEmailResult.success ? 'بروزرسانی وضعیت سفارش ارسال شد.' : (statusEmailResult.error || 'خطا در ارسال ایمیل وضعیت سفارش.'),
      status: statusEmailResult.status
    });
  } catch (err: any) {
    console.error('Status email error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'خطا در بروزرسانی وضعیت' });
  }
});


async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL && process.env.NODE_ENV !== 'test' && !process.argv.some(a => a.includes('test'))) {
  startServer();
}

export default app;
