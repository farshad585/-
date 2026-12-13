import type { SupabaseClient } from '@supabase/supabase-js';
import type { WorkerEnv, WorkerExecutionContext } from './types';

export interface EmailLogItem {
  id: string;
  type: string;
  to: string;
  subject: string;
  timestamp: string;
  createdAt?: string;
  status: 'sent' | 'simulated' | 'failed';
  errorDetails?: string;
  messageId?: string;
}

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
  httpStatus?: number;
}

export interface ResendResolvedConfig {
  apiKey: string;
  fromEmail: string;
  adminEmail: string;
}

const DEFAULT_FROM_EMAIL = 'Academy 40 Gates <onboarding@resend.dev>';
const DEFAULT_ADMIN_EMAIL = '40gates.main@gmail.com';
const MAX_STORED_EMAIL_LOGS = 100;
const RESEND_EMAIL_EXTRACT_RE = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/;

async function withTimeout<T>(promise: PromiseLike<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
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

export function normalizeResendFromEmail(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_FROM_EMAIL;
  const cleaned = raw
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim();

  if (!cleaned) return DEFAULT_FROM_EMAIL;

  const angleMatch = cleaned.match(/^(.*?)<\s*([^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)\s*>$/);
  if (angleMatch) {
    const rawName = angleMatch[1].trim().replace(/^['"]+|['"]+$/g, '').replace(/[<>"]/g, '').trim();
    const email = angleMatch[2].trim();
    if (!RESEND_EMAIL_EXTRACT_RE.test(email)) return DEFAULT_FROM_EMAIL;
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

  return DEFAULT_FROM_EMAIL;
}

export const workerResendRuntimeCache: Partial<ResendResolvedConfig> = {};
let workerEmailLogsCache: EmailLogItem[] = [];

export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeHtmlWithBreaks(value: unknown): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br/>');
}

export function sanitizeErrorLog(
  message: string,
  env?: WorkerEnv,
  extraSecrets: string[] = []
): string {
  if (!message) return '';
  let sanitized = String(message);

  const activeSecrets = [
    workerResendRuntimeCache.apiKey,
    env?.RESEND_API_KEY,
    env?.ADMIN_PASSWORD,
    env?.ADMIN_SECRET,
    env?.ADMIN_TOTP_SECRET,
    env?.SUPABASE_SECRET_KEY,
    env?.SUPABASE_SERVICE_ROLE_KEY,
    ...extraSecrets,
  ].filter((s): s is string => Boolean(s && s.length >= 4));

  for (const secret of activeSecrets) {
    const trimmed = secret.trim();
    if (trimmed) {
      const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      sanitized = sanitized.replace(new RegExp(escaped, 'gi'), '***REDACTED***');
    }
  }

  sanitized = sanitized.replace(
    /(pass|password|auth|token|secret|key|re_)[="']?[^"'\s&]+["']?/gi,
    '$1=***REDACTED***'
  );
  return sanitized;
}

export async function resolveResendConfig(
  env: WorkerEnv,
  supabase: SupabaseClient | null
): Promise<ResendResolvedConfig> {
  let apiKey = (workerResendRuntimeCache.apiKey || env.RESEND_API_KEY || '').trim();
  let fromEmail = normalizeResendFromEmail(workerResendRuntimeCache.fromEmail || env.RESEND_FROM_EMAIL);
  let adminEmail = (
    workerResendRuntimeCache.adminEmail ||
    env.ADMIN_EMAIL ||
    DEFAULT_ADMIN_EMAIL
  ).trim();

  if (supabase && (!apiKey || !workerResendRuntimeCache.fromEmail || !workerResendRuntimeCache.adminEmail)) {
    try {
      const res = await withTimeout<any>(
        supabase.from('site_settings').select('value').eq('id', 'email_config').single(),
        2500,
        { data: null }
      );
      const data = res?.data;

      if (data?.value && typeof data.value === 'object') {
        const val = data.value as Record<string, unknown>;
        if (!apiKey && typeof val.apiKey === 'string' && val.apiKey.trim()) {
          apiKey = val.apiKey.trim();
        }
        if (typeof val.fromEmail === 'string' && val.fromEmail.trim() && !env.RESEND_FROM_EMAIL) {
          fromEmail = normalizeResendFromEmail(val.fromEmail);
        }
        if (typeof val.adminEmail === 'string' && val.adminEmail.trim() && !env.ADMIN_EMAIL) {
          adminEmail = val.adminEmail.trim();
        }
        if (apiKey) workerResendRuntimeCache.apiKey = apiKey;
        workerResendRuntimeCache.fromEmail = fromEmail;
        workerResendRuntimeCache.adminEmail = adminEmail;
      }
    } catch {
      // Ignore optional DB read error
    }
  }

  return { apiKey, fromEmail, adminEmail };
}

export async function syncEmailLogsFromSupabase(
  supabase: SupabaseClient | null
): Promise<EmailLogItem[]> {
  if (!supabase) return workerEmailLogsCache;
  try {
    const res = await withTimeout<any>(
      supabase.from('site_settings').select('value').eq('id', 'email_logs_store').single(),
      2500,
      { data: null, error: true }
    );
    const { data, error } = res || {};

    if (!error && data?.value && Array.isArray(data.value)) {
      const merged = [...workerEmailLogsCache];
      for (const item of data.value as EmailLogItem[]) {
        if (item && item.id && !merged.some((existing) => existing.id === item.id)) {
          merged.push(item);
        }
      }
      merged.sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tb - ta;
      });
      workerEmailLogsCache = merged.slice(0, MAX_STORED_EMAIL_LOGS);
    }
  } catch {
    // Keep cache
  }
  return workerEmailLogsCache;
}

async function persistEmailLogs(
  supabase: SupabaseClient | null,
  ctx?: WorkerExecutionContext
): Promise<void> {
  if (!supabase) return;
  const task = (async () => {
    try {
      await supabase.from('site_settings').upsert({
        id: 'email_logs_store',
        value: workerEmailLogsCache.slice(0, MAX_STORED_EMAIL_LOGS),
        updated_at: new Date().toISOString(),
      });
    } catch {
      // Non-fatal
    }
  })();

  if (ctx?.waitUntil) {
    ctx.waitUntil(task);
  } else {
    await task;
  }
}

async function recordEmailLog(
  item: EmailLogItem,
  supabase: SupabaseClient | null,
  ctx?: WorkerExecutionContext
): Promise<void> {
  await syncEmailLogsFromSupabase(supabase);
  workerEmailLogsCache.unshift(item);
  workerEmailLogsCache = workerEmailLogsCache.slice(0, MAX_STORED_EMAIL_LOGS);
  await persistEmailLogs(supabase, ctx);
}

function formatResendErrorMessage(rawMessage: string, fromEmail: string, httpStatus?: number): string {
  const lower = rawMessage.toLowerCase();
  if (
    lower.includes('only send testing emails to your own email address') ||
    (lower.includes('verify a domain') && fromEmail.includes('onboarding@resend.dev'))
  ) {
    return 'دامنه فرستنده در Resend تایید نشده است (حالت آزمایشی onboarding@resend.dev فقط به ایمیل مالک اکانت Resend ارسال می‌کند). لطفاً دامنه سایت (مثلاً noreply@40gates.ir) را در پنل Resend تایید و در RESEND_FROM_EMAIL تنظیم نمایید.';
  }
  if (httpStatus === 401 || lower.includes('api key is invalid')) {
    return 'کلید RESEND_API_KEY نامعتبر است یا دسترسی ارسال ندارد.';
  }
  if (httpStatus === 429) {
    return 'محدودیت نرخ ارسال (Rate Limit) سرویس Resend موقتاً پر شده است.';
  }
  return `خطا در ارسال با Resend API: ${rawMessage}`;
}

export async function sendMailWithResend(
  env: WorkerEnv,
  supabase: SupabaseClient | null,
  options: EmailPayload,
  type: string = 'general',
  ctx?: WorkerExecutionContext
): Promise<SendMailResult> {
  const { apiKey, fromEmail, adminEmail } = await resolveResendConfig(env, supabase);
  const toList = Array.isArray(options.to) ? options.to : [options.to];
  const cleanTo = toList.map((t) => String(t || '').trim()).filter(Boolean);
  const toDisplay = cleanTo.join(', ');
  const subject = String(options.subject || '').trim();
  const sender = normalizeResendFromEmail(options.from || fromEmail);
  const replyTo = (options.replyTo || adminEmail || DEFAULT_ADMIN_EMAIL).trim();
  const nowIso = new Date().toISOString();
  const faTime = new Date().toLocaleTimeString('fa-IR');

  if (!cleanTo.length) {
    return {
      success: false,
      status: 'failed',
      error: 'آدرس ایمیل گیرنده نامعتبر است.',
    };
  }

  if (!apiKey) {
    const missingMsg =
      'متغیر RESEND_API_KEY در تنظیمات Cloudflare Workers یا پنل مدیریت تعریف نشده است.';
    await recordEmailLog(
      {
        id: 'EML-SIM-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        type,
        to: toDisplay,
        subject: `[پیکربندی نشده] ${subject}`,
        timestamp: faTime,
        createdAt: nowIso,
        status: 'simulated',
        errorDetails: missingMsg,
      },
      supabase,
      ctx
    );

    return {
      success: false,
      status: 'simulated',
      error: missingMsg,
      messageId: 'simulated-' + Date.now(),
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: sender,
        to: cleanTo,
        subject,
        html: options.html || `<div dir="rtl">${escapeHtmlWithBreaks(options.text || '')}</div>`,
        ...(options.text ? { text: options.text } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const responseText = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = responseText ? (JSON.parse(responseText) as Record<string, unknown>) : {};
    } catch {
      parsed = { message: responseText };
    }

    if (!response.ok) {
      const rawErr =
        (typeof parsed.message === 'string' && parsed.message) ||
        (typeof parsed.error === 'string' && parsed.error) ||
        responseText ||
        `HTTP ${response.status}`;
      const safeErr = sanitizeErrorLog(rawErr, env, [apiKey]);
      const friendlyErr = formatResendErrorMessage(safeErr, sender, response.status);

      await recordEmailLog(
        {
          id: 'EML-ERR-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          type,
          to: toDisplay,
          subject: `[خطا] ${subject}`,
          timestamp: faTime,
          createdAt: nowIso,
          status: 'failed',
          errorDetails: friendlyErr,
        },
        supabase,
        ctx
      );

      return {
        success: false,
        status: 'failed',
        httpStatus: response.status,
        error: friendlyErr,
      };
    }

    const messageId = typeof parsed.id === 'string' ? parsed.id : undefined;

    await recordEmailLog(
      {
        id: 'EML-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        type,
        to: toDisplay,
        subject,
        timestamp: faTime,
        createdAt: nowIso,
        status: 'sent',
        messageId,
      },
      supabase,
      ctx
    );

    return {
      success: true,
      status: 'sent',
      messageId,
      httpStatus: response.status,
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeErr = sanitizeErrorLog(rawMsg, env, [apiKey]);

    await recordEmailLog(
      {
        id: 'EML-ERR-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        type,
        to: toDisplay,
        subject: `[خطا] ${subject}`,
        timestamp: faTime,
        createdAt: nowIso,
        status: 'failed',
        errorDetails: safeErr,
      },
      supabase,
      ctx
    );

    return {
      success: false,
      status: 'failed',
      error: `استثنا در ارسال ایمیل با Resend: ${safeErr}`,
    };
  }
}

export function buildWelcomeEmailHtml(params: {
  fullName?: string;
  appUrl: string;
  supportEmail?: string;
}): string {
  const safeName = escapeHtml(params.fullName || 'سالک گرامی');
  const safeAppUrl = escapeHtml(params.appUrl || 'https://40gates.ir');
  const safeSupportEmail = params.supportEmail ? escapeHtml(params.supportEmail) : '';

  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 30px 20px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 22px; color: #fbbf24;">آکادمی ۴۰ دروازه</h1>
          <p style="margin: 8px 0 0 0; font-size: 13px; color: #e0e7ff;">شاهکلید یادگیری عمیق در قلمرو رویاها</p>
        </div>
        <div style="padding: 25px; line-height: 1.8; font-size: 14px;">
          <h2 style="color: #312e81; font-size: 18px; margin-top: 0;">سلام ${safeName} عزیز، خوش آمدید! 🌸</h2>
          <p>عضویت شما در وبسایت رسمی آکادمی ۴۰ دروازه با موفقیت ثبت گردید.</p>
          <div style="background-color: #f1f5f9; border-right: 4px solid #6366f1; padding: 15px; border-radius: 8px; margin: 20px 0;">
            <p style="margin: 0; font-weight: bold; color: #1e1b4b;">«شما هر شب موقع خواب به دنیای شخصی خویش قدم می‌گذارید؛ و از این حق انتخاب برخوردار هستید که به شکل آدمی معمولی یا در قامت پادشاهی بی‌همتا ظاهر شوید. آری؛ انتخاب با خود شماست. البته به این شرط که صاحب گوهر خودآگاهی باشید.»</p>
            <p style="margin: 8px 0 0 0; font-size: 12px; color: #4338ca; font-style: italic;">— فرشاد میرشکاری</p>
          </div>
          <p>اکنون می‌توانید از پنل کاربری خود به تمامی دوره‌های ثبت‌نامی، کتاب‌های دیجیتال و فایل‌های صوتی دسترسی داشته باشید.</p>
          <div style="text-align: center; margin: 30px 0;">
            <a href="${safeAppUrl}/#dashboard" style="background: linear-gradient(to right, #4f46e5, #7c3aed); color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 12px; font-weight: bold; display: inline-block;">ورود به حساب کاربری</a>
          </div>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 25px 0;" />
          <div style="font-size: 12px; color: #64748b; line-height: 1.6;">
            <p style="margin: 0;"><strong>راه ارتباط مستقیم با فرشاد میرشکاری:</strong></p>
            <p style="margin: 4px 0;">📷 اینستاگرام: <a href="https://www.instagram.com/40gates_ir" style="color: #4f46e5;">instagram.com/40gates_ir</a></p>
            <p style="margin: 4px 0;">✈️ تلگرام: <a href="https://t.me/GodOfDreamsAcademy" style="color: #0284c7;">t.me/GodOfDreamsAcademy</a></p>
            ${safeSupportEmail ? `<p style="margin: 4px 0;">✉️ ایمیل پشتیبانی: <a href="mailto:${safeSupportEmail}" style="color: #4f46e5;">${safeSupportEmail}</a></p>` : ''}
          </div>
        </div>
        <div style="background-color: #f8fafc; padding: 15px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
          © تمامی حقوق برای آکادمی ۴۰ دروازه و فرشاد میرشکاری محفوظ است.
        </div>
      </div>
    </div>
  `;
}

export function buildForgotPasswordEmailHtml(params: { email: string; adminEmail: string }): string {
  const safeEmail = escapeHtml(params.email);
  const safeAdmin = escapeHtml(params.adminEmail);
  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; padding: 30px; border: 1px solid #e2e8f0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
        <div style="text-align: center; margin-bottom: 25px;">
          <h2 style="color: #4338ca; margin: 0 0 8px 0;">🔑 بازیابی کلمه عبور - آکادمی ۴۰ دروازه</h2>
          <p style="color: #64748b; font-size: 13px; margin: 0;">راهنمای تنظیم مجدد گذرواژه حساب کاربری</p>
        </div>
        <p style="font-size: 14px; line-height: 1.8; color: #334155;">
          سلام دوست گرامی؛<br/>
          درخواست بازیابی کلمه عبور برای حساب کاربری متصل به ایمیل <strong>${safeEmail}</strong> ثبت شده است.
        </p>
        <div style="background-color: #f1f5f9; border-right: 4px solid #6366f1; padding: 15px; border-radius: 8px; margin: 20px 0; font-size: 13px; line-height: 1.8;">
          جهت تسریع در بازیابی کلمه عبور و حفظ امنیت حساب، لطفاً با ایمیل پشتیبانی به آدرس <a href="mailto:${safeAdmin}" style="color: #2563eb; font-weight: bold;">${safeAdmin}</a> یا پشتیبانی تلگرام <a href="https://t.me/GodOfDreamsAcademy" style="color: #2563eb; font-weight: bold;">t.me/GodOfDreamsAcademy</a> در ارتباط باشید.
        </div>
        <p style="font-size: 12px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 15px; margin-top: 20px;">
          اگر این درخواست توسط شما ثبت نشده است، می‌توانید این ایمیل را نادیده بگیرید.
        </p>
      </div>
    </div>
  `;
}

export function buildOrderCustomerEmailHtml(params: {
  order: Record<string, any>;
  customerName?: string;
}): string {
  const { order, customerName } = params;
  const items = Array.isArray(order.items) ? order.items : [];
  const subtotal = Number(order.subtotal || 0);
  const shippingFee = Number(order.shippingFee || 0);
  const totalAmount = Number(order.totalAmount || 0);
  const safeOrderId = escapeHtml(order.id);
  const safeCustomerName = escapeHtml(customerName || order.shippingAddress?.fullName || 'کاربر گرامی');

  const itemsHtml = items
    .map(
      (item: Record<string, any>) => `
      <tr style="border-bottom: 1px solid #f1f5f9;">
        <td style="padding: 10px; font-size: 13px;">${escapeHtml(item.title || 'محصول')} (${Number(item.quantity || 1)} عدد)</td>
        <td style="padding: 10px; font-size: 13px; text-align: left; font-weight: bold; color: #4338ca;">
          ${(Number(item.price || 0) * Number(item.quantity || 1)).toLocaleString('fa-IR')} تومان
        </td>
      </tr>`
    )
    .join('');

  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 25px 20px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 20px; color: #fbbf24;">تایید ثبت سفارش - آکادمی ۴۰ دروازه</h1>
          <p style="margin: 6px 0 0 0; font-size: 12px; color: #e0e7ff;">شماره سفارش: ${safeOrderId}</p>
        </div>
        <div style="padding: 25px; font-size: 13px; line-height: 1.8;">
          <p>سلام <strong>${safeCustomerName}</strong> عزیز،</p>
          <p>سفارش شما با موفقیت در سیستم ثبت گردید و هم‌اکنون در مرحله <strong>تایید و پردازش اولیه</strong> قرار دارد.</p>
          <h3 style="color: #312e81; font-size: 15px; border-bottom: 2px solid #e0e7ff; padding-bottom: 6px; margin-top: 20px;">اقلام سفارش:</h3>
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
            <thead>
              <tr style="background-color: #f8fafc; border-bottom: 2px solid #cbd5e1;">
                <th style="padding: 8px; text-align: right; font-size: 12px; color: #64748b;">محصول</th>
                <th style="padding: 8px; text-align: left; font-size: 12px; color: #64748b;">مبلغ</th>
              </tr>
            </thead>
            <tbody>${itemsHtml}</tbody>
          </table>
          <div style="background-color: #f8fafc; border-radius: 12px; padding: 15px; margin: 15px 0;">
            <p style="margin: 4px 0;">جمع کل اقلام: <strong>${subtotal.toLocaleString('fa-IR')} تومان</strong></p>
            ${shippingFee > 0 ? `<p style="margin: 4px 0;">هزینه ارسال پستی: <strong>${shippingFee.toLocaleString('fa-IR')} تومان</strong></p>` : ''}
            <p style="margin: 8px 0 0 0; font-size: 15px; font-weight: bold; color: #1e1b4b; border-top: 1px dashed #cbd5e1; padding-top: 8px;">
              مبلغ نهایی پرداختی: ${totalAmount.toLocaleString('fa-IR')} تومان
            </p>
          </div>
          ${
            order.trackingCode
              ? `<div style="background-color: #e0e7ff; border-right: 4px solid #4f46e5; padding: 12px; border-radius: 8px; margin: 15px 0;">
              <span style="font-size: 12px; color: #312e81; display: block; font-weight: bold;">کد رهگیری پستی مرسوله:</span>
              <strong style="font-size: 16px; color: #1e1b4b; letter-spacing: 1px;">${escapeHtml(order.trackingCode)}</strong>
            </div>`
              : ''
          }
          <p style="font-size: 12px; color: #64748b; margin-top: 20px;">
            با سپاس از اعتماد شما به آکادمی ۴۰ دروازه. هرگونه تغییر در وضعیت سفارش مجدداً از طریق همین ایمیل اطلاع‌رسانی خواهد شد.
          </p>
        </div>
        <div style="background-color: #f8fafc; padding: 12px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
          پشتیبانی آکادمی ۴۰ دروازه
        </div>
      </div>
    </div>
  `;
}

export function buildOrderAdminEmailHtml(params: {
  order: Record<string, any>;
  customerEmail?: string;
  customerName?: string;
}): string {
  const { order, customerEmail, customerName } = params;
  const items = Array.isArray(order.items) ? order.items : [];
  const totalAmount = Number(order.totalAmount || 0);

  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; padding: 25px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
      <h2 style="color: #38bdf8; margin-top: 0;">🛒 سفارش جدید در وب‌سایت ثبت شد!</h2>
      <p><strong>شماره سفارش:</strong> ${escapeHtml(order.id)}</p>
      <p><strong>نام خریدار:</strong> ${escapeHtml(customerName || order.shippingAddress?.fullName || 'نامشخص')}</p>
      <p><strong>ایمیل خریدار:</strong> ${escapeHtml(customerEmail || order.userEmail || 'ثبت نشده')}</p>
      <p><strong>تلفن خریدار:</strong> ${escapeHtml(order.shippingAddress?.phone || '-')}</p>
      <p><strong>مبلغ کل:</strong> ${totalAmount.toLocaleString('fa-IR')} تومان</p>
      <p><strong>روش پرداخت:</strong> ${escapeHtml(order.paymentGateway || 'کارت به کارت')}</p>
      <p><strong>آدرس ارسال:</strong> ${escapeHtml(order.shippingAddress?.address || 'دیجیتال / آنلاین')}</p>
      <hr style="border-color: #334155; margin: 15px 0;"/>
      <h4 style="color: #fbbf24; margin: 0 0 10px 0;">اقلام سفارش:</h4>
      <ul>
        ${items
          .map(
            (i: Record<string, any>) =>
              `<li>${escapeHtml(i.title || 'محصول')} - ${Number(i.quantity || 1)} عدد (${(
                Number(i.price || 0) * Number(i.quantity || 1)
              ).toLocaleString('fa-IR')} تومان)</li>`
          )
          .join('')}
      </ul>
    </div>
  `;
}

export function buildOrderStatusEmailHtml(params: {
  orderId: string;
  label: string;
  trackingCode?: string;
  customerName?: string;
  appUrl: string;
}): string {
  const safeOrderId = escapeHtml(params.orderId);
  const safeLabel = escapeHtml(params.label);
  const safeName = escapeHtml(params.customerName || 'کاربر گرامی');
  const safeAppUrl = escapeHtml(params.appUrl || 'https://40gates.ir');

  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0;">
        <div style="background: linear-gradient(135deg, #1e1b4b, #312e81); padding: 25px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0; color: #fbbf24;">بروزرسانی وضعیت سفارش #${safeOrderId}</h2>
          <p style="margin: 6px 0 0 0; font-size: 13px;">آکادمی ۴۰ دروازه - فرشاد میرشکاری</p>
        </div>
        <div style="padding: 25px; font-size: 13px; line-height: 1.8;">
          <p>سلام <strong>${safeName}</strong> عزیز،</p>
          <p>وضعیت سفارش شما شماره <strong>#${safeOrderId}</strong> تغییر کرد:</p>
          <div style="background-color: #f1f5f9; border-right: 4px solid #4f46e5; padding: 15px; border-radius: 8px; margin: 20px 0;">
            <span style="font-size: 12px; color: #64748b; display: block;">وضعیت جدید سفارش:</span>
            <strong style="font-size: 16px; color: #1e1b4b;">${safeLabel}</strong>
          </div>
          ${
            params.trackingCode
              ? `<div style="background-color: #ecfdf5; border: 1px solid #a7f3d0; padding: 15px; border-radius: 12px; margin: 20px 0;">
              <h4 style="margin: 0 0 6px 0; color: #047857; font-size: 14px;">کد رهگیری مرسوله پستی:</h4>
              <p style="margin: 0; font-size: 18px; font-weight: bold; color: #065f46; letter-spacing: 1px;">${escapeHtml(params.trackingCode)}</p>
              <p style="margin: 8px 0 0 0; font-size: 11px; color: #047857;">می‌توانید مرسوله خود را از طریق سامانه epost.post.ir پیگیری نمایید.</p>
            </div>`
              : ''
          }
          <div style="text-align: center; margin: 25px 0;">
            <a href="${safeAppUrl}/#track/${safeOrderId}" style="background-color: #4f46e5; color: #ffffff; text-decoration: none; padding: 10px 24px; border-radius: 10px; font-weight: bold; display: inline-block;">پیگیری مستقیم سفارش</a>
          </div>
        </div>
        <div style="background-color: #f8fafc; padding: 12px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
          با تشکر - آکادمی ۴۰ دروازه
        </div>
      </div>
    </div>
  `;
}

export function buildContactAdminEmailHtml(msg: {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  faDate: string;
  faTime: string;
}): string {
  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; padding: 30px; border: 1px solid #e2e8f0;">
        <h2 style="color: #4338ca; margin-top: 0; border-bottom: 2px solid #e0e7ff; padding-bottom: 10px;">💬 پیام جدید در بخش تماس با فرشاد میرشکاری</h2>
        <div style="margin: 20px 0; font-size: 14px; line-height: 1.8;">
          <p><strong>کد تیکت:</strong> <span style="font-family: monospace; color: #4338ca;">${escapeHtml(msg.id)}</span></p>
          <p><strong>نام فرستنده:</strong> ${escapeHtml(msg.name)}</p>
          <p><strong>ایمیل فرستنده:</strong> <a href="mailto:${escapeHtml(msg.email)}" style="color: #2563eb;">${escapeHtml(msg.email)}</a></p>
          <p><strong>موضوع پیام:</strong> ${escapeHtml(msg.subject)}</p>
          <p><strong>تاریخ و زمان:</strong> ${escapeHtml(msg.faDate)} - ساعت ${escapeHtml(msg.faTime)}</p>
        </div>
        <div style="background-color: #f1f5f9; border-right: 4px solid #6366f1; padding: 18px; border-radius: 8px; font-size: 13px; line-height: 1.8; color: #0f172a;">
          <strong>متن پیام:</strong><br/>
          ${escapeHtmlWithBreaks(msg.message)}
        </div>
        <p style="font-size: 11px; color: #64748b; margin-top: 25px; border-top: 1px solid #f1f5f9; padding-top: 15px;">
          این پیام از فرم تماس با فرشاد میرشکاری وب‌سایت آکادمی ۴۰ دروازه ارسال گردیده است.
        </p>
      </div>
    </div>
  `;
}

export function buildContactUserAutoReplyHtml(
  msg: {
    id: string;
    name: string;
    subject: string;
    message: string;
    faDate: string;
    faTime: string;
  },
  adminEmail: string
): string {
  const safeAdmin = escapeHtml(adminEmail);
  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; padding: 30px; border: 1px solid #e2e8f0;">
        <div style="text-align: center; margin-bottom: 25px;">
          <h2 style="color: #4338ca; margin: 0 0 8px 0;">✨ پیام شما دریافت شد</h2>
          <p style="color: #64748b; font-size: 13px; margin: 0;">آکادمی ۴۰ دروازه | فرشاد میرشکاری</p>
        </div>
        <p style="font-size: 14px; line-height: 1.8; color: #334155;">
          جناب آقای / سرکار خانم <strong>${escapeHtml(msg.name)}</strong> عزیز، با سلام و احترام؛
        </p>
        <p style="font-size: 13px; line-height: 1.8; color: #475569;">
          پیام شما با موفقیت در سیستم تیکتینگ آکادمی ۴۰ دروازه ثبت گردید و در کمتر از ۲۴ ساعت پاسخ آن ارسال خواهد شد.
        </p>
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin: 20px 0; font-size: 13px; line-height: 1.8;">
          <h4 style="color: #312e81; margin-top: 0; margin-bottom: 12px; font-size: 14px;">📋 خلاصه پیام ثبت شده شما:</h4>
          <p style="margin: 4px 0;"><strong>کد پیگیری:</strong> <span style="font-family: monospace; color: #4338ca;">${escapeHtml(msg.id)}</span></p>
          <p style="margin: 4px 0;"><strong>موضوع:</strong> ${escapeHtml(msg.subject)}</p>
          <p style="margin: 4px 0;"><strong>تاریخ ثبت:</strong> ${escapeHtml(msg.faDate)} - ساعت ${escapeHtml(msg.faTime)}</p>
          <div style="margin-top: 10px; padding-top: 10px; border-top: 1px dashed #cbd5e1; color: #334155;">
            <strong>متن پیام:</strong><br/>
            ${escapeHtmlWithBreaks(msg.message)}
          </div>
        </div>
        <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #f1f5f9; color: #94a3b8; font-size: 11px;">
          آکادمی ۴۰ دروازه — ایمیل رسمی: <a href="mailto:${safeAdmin}" style="color: #6366f1;">${safeAdmin}</a>
        </div>
      </div>
    </div>
  `;
}

export function buildContactReplyEmailHtml(params: {
  msg: { id: string; name: string; subject: string; message: string; faDate: string; faTime: string };
  replyText: string;
  adminEmail: string;
}): string {
  const safeAdmin = escapeHtml(params.adminEmail);
  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #f8fafc; padding: 25px; color: #1e293b;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0;">
        <div style="background: linear-gradient(135deg, #1e1b4b, #312e81, #4c1d95); padding: 25px 20px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 20px; color: #fbbf24;">پاسخ پشتیبانی آکادمی ۴۰ دروازه</h1>
          <p style="margin: 6px 0 0 0; font-size: 12px; color: #e0e7ff;">فرشاد میرشکاری — مرجع تخصصی رویابینی آگاهانه</p>
        </div>
        <div style="padding: 30px; font-size: 14px; line-height: 1.8; color: #334155;">
          <p style="margin-top: 0; font-size: 15px;">جناب آقای / سرکار خانم <strong>${escapeHtml(params.msg.name)}</strong> عزیز، با سلام و درود؛</p>
          <p style="color: #475569;">در پاسخ به پیام شما با شناسه پیگیری <strong style="font-family: monospace; color: #4338ca;">${escapeHtml(params.msg.id)}</strong>:</p>
          <div style="background-color: #f0fdf4; border-right: 4px solid #16a34a; border-radius: 10px; padding: 20px; margin: 20px 0; font-size: 14px; line-height: 1.9; color: #14532d;">
            <h4 style="margin: 0 0 10px 0; color: #166534; font-size: 14px;">✍️ متن پاسخ مدیریت:</h4>
            <div style="white-space: pre-wrap;">${escapeHtmlWithBreaks(params.replyText)}</div>
          </div>
          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; margin: 20px 0; font-size: 12px; line-height: 1.7; color: #64748b;">
            <h5 style="margin: 0 0 8px 0; color: #334155; font-size: 13px;">📋 نقل‌قول پیام اولیه شما:</h5>
            <p style="margin: 3px 0;"><strong>موضوع:</strong> ${escapeHtml(params.msg.subject || 'پشتیبانی')}</p>
            <p style="margin: 3px 0;"><strong>تاریخ ارسال:</strong> ${escapeHtml(params.msg.faDate)} ساعت ${escapeHtml(params.msg.faTime)}</p>
            <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed #cbd5e1; color: #475569;">${escapeHtmlWithBreaks(params.msg.message)}</div>
          </div>
        </div>
        <div style="background-color: #f1f5f9; padding: 15px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
          آکادمی ۴۰ دروازه | ایمیل رسمی: <a href="mailto:${safeAdmin}" style="color: #6366f1;">${safeAdmin}</a>
        </div>
      </div>
    </div>
  `;
}

export function buildTestEmailHtml(params: { fromEmail: string; target: string }): string {
  return `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; padding: 25px; background: #0f172a; color: #fff; border-radius: 12px;">
      <h2 style="color: #38bdf8; margin-top: 0;">✅ تست ارسال ایمیل Resend API موفقیت‌آمیز بود!</h2>
      <p>این ایمیل جهت تست سرویس ارسال ایمیل آکادمی ۴۰ دروازه از طریق <strong>Resend API</strong> در Cloudflare Workers ارسال گردیده است.</p>
      <div style="background: #1e293b; padding: 15px; border-radius: 8px; margin: 15px 0; font-size: 13px;">
        <p style="margin: 4px 0;"><strong>فرستنده:</strong> ${escapeHtml(params.fromEmail)}</p>
        <p style="margin: 4px 0;"><strong>گیرنده:</strong> ${escapeHtml(params.target)}</p>
        <p style="margin: 4px 0;"><strong>زمان ارسال:</strong> ${escapeHtml(new Date().toLocaleString('fa-IR'))}</p>
      </div>
      <p style="font-size: 12px; color: #94a3b8; margin-bottom: 0;">سیستم ارسال ایمیل به Resend متصل است و عملیات با موفقیت تایید شد.</p>
    </div>
  `;
}

export function buildNewUserAdminEmailHtml(user: {
  fullName: string;
  email: string;
  phone?: string;
  faDate: string;
}): string {
  return `
    <div dir="rtl" style="font-family: Tahoma, sans-serif; padding: 20px; background: #0f172a; color: #f8fafc; border-radius: 12px;">
      <h3 style="color: #38bdf8;">👤 عضویت کاربر جدید در آکادمی ۴۰ دروازه</h3>
      <p><strong>نام:</strong> ${escapeHtml(user.fullName)}</p>
      <p><strong>ایمیل:</strong> ${escapeHtml(user.email)}</p>
      <p><strong>شماره همراه:</strong> ${escapeHtml(user.phone || '-')}</p>
      <p><strong>تاریخ ثبت:</strong> ${escapeHtml(user.faDate)}</p>
    </div>
  `;
}

export function buildSecurityAlertEmailHtml(details: {
  reason: 'FAILED_PASSWORD' | 'FAILED_2FA' | 'LOCKED';
  clientIp: string;
  enteredEmail?: string;
  userAgent?: string;
  attemptCount: number;
}): { subject: string; html: string } {
  const isLocked = details.reason === 'LOCKED' || details.attemptCount >= 5;
  const faDate = new Date().toLocaleDateString('fa-IR');
  const faTime = new Date().toLocaleTimeString('fa-IR');

  const subject = isLocked
    ? `🚨 [هشدار فوق‌امنیتی] حساب مدیریت آکادمی ۴۰ دروازه مسدود شد (${details.attemptCount} تلاش ناموفق)`
    : details.reason === 'FAILED_2FA'
      ? `⚠️ هشدار امنیتی: کد ۲FA اشتباه در ورود به پنل مدیریت (${details.attemptCount} از ۵)`
      : `⚠️ هشدار امنیتی: تلاش ناموفق برای ورود به پنل مدیریت با رمز اشتباه (${details.attemptCount} از ۵)`;

  const reasonTitle =
    details.reason === 'FAILED_2FA'
      ? 'کد تایید دو مرحله‌ای (Authenticator) اشتباه وارد شد'
      : details.reason === 'LOCKED'
        ? 'تعداد مجاز تلاش‌ها به پایان رسید و حساب قفل شد'
        : 'رمز عبور یا ایمیل مدیر اشتباه وارد شد';

  const html = `
    <div dir="rtl" style="font-family: Tahoma, Arial, sans-serif; background-color: #090d16; padding: 25px; color: #f8fafc;">
      <div style="max-width: 600px; margin: 0 auto; background-color: #0f172a; border-radius: 16px; overflow: hidden; border: 1px solid ${isLocked ? '#ef4444' : '#f59e0b'};">
        <div style="background: ${isLocked ? 'linear-gradient(135deg, #7f1d1d, #991b1b)' : 'linear-gradient(135deg, #78350f, #92400e)'}; padding: 25px 20px; text-align: center; color: #ffffff;">
          <h1 style="margin: 0; font-size: 18px;">${isLocked ? '🚨 هشدار امنیتی: مسدودی حساب مدیریت' : '⚠️ گزارش تلاش ناموفق برای ورود به پنل مدیریت'}</h1>
        </div>
        <div style="padding: 25px; font-size: 13px; line-height: 1.8; color: #cbd5e1;">
          <div style="background-color: #1e293b; border-radius: 12px; padding: 18px; margin: 10px 0; border: 1px solid #334155;">
            <p style="margin: 4px 0;"><strong>علت خطا:</strong> <span style="color: #fca5a5;">${escapeHtml(reasonTitle)}</span></p>
            <p style="margin: 4px 0;"><strong>ایمیل وارد شده:</strong> <span style="font-family: monospace; color: #38bdf8;">${escapeHtml(details.enteredEmail || 'خالی')}</span></p>
            <p style="margin: 4px 0;"><strong>آدرس IP:</strong> <span style="font-family: monospace; color: #fbbf24;">${escapeHtml(details.clientIp)}</span></p>
            <p style="margin: 4px 0;"><strong>زمان:</strong> ${escapeHtml(faDate)} ساعت ${escapeHtml(faTime)}</p>
            <p style="margin: 4px 0;"><strong>تعداد تلاش‌های ناموفق:</strong> ${details.attemptCount} از ۵</p>
            <p style="margin: 4px 0; font-size: 11px; color: #94a3b8;"><strong>مرورگر:</strong> ${escapeHtml(details.userAgent || 'نامشخص')}</p>
          </div>
        </div>
      </div>
    </div>
  `;

  return { subject, html };
}
