import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import baselineProductsJson from '../../products_store.json';
import {
  checkAdminTestEmailRateLimit,
  checkContactRateLimit,
  checkForgotPasswordRateLimit,
  checkOrderCreationRateLimit,
  hasEmailBeenSent,
  initRateLimiterFromSupabase,
  isFreeOrder,
  markEmailAsSent,
  recordAdminTestEmail,
  recordContactMessage,
  recordForgotPasswordSuccess,
  recordOrderCreation,
  syncRateLimiterToSupabase,
} from '../lib/rateLimiter.ts';
import {
  createNewTotpSecretWeb,
  createTempTotpTokenWeb,
  generateAdminTokenWeb,
  generateTotpQrCodeDataUrlWeb,
  getAdminTotpSecretWeb,
  getWorkerAdminConfig,
  persistAdminSecurityState,
  persistTotpSecretWeb,
  requireWorkerAdminAuth,
  resetAdminTotpSecretWeb,
  revokeAdminToken,
  syncAdminSecurityState,
  timingSafeStringEqual,
  verifyAdminTotpCodeWeb,
  verifyTempTotpTokenWeb,
} from './auth';
import {
  buildContactAdminEmailHtml,
  buildContactReplyEmailHtml,
  buildContactUserAutoReplyHtml,
  buildForgotPasswordEmailHtml,
  buildNewUserAdminEmailHtml,
  buildOrderAdminEmailHtml,
  buildOrderCustomerEmailHtml,
  buildOrderStatusEmailHtml,
  buildSecurityAlertEmailHtml,
  buildTestEmailHtml,
  buildWelcomeEmailHtml,
  escapeHtml,
  normalizeResendFromEmail,
  resolveResendConfig,
  sanitizeErrorLog,
  sendMailWithResend,
  syncEmailLogsFromSupabase,
  workerResendRuntimeCache,
} from './resend';
import type { WorkerEnv, WorkerExecutionContext } from './types';

const ARCHIVED_PRODUCT_IDS = new Set(['45399']);
const CATALOG_PRICING_VERSION = '2026-12-standard-v1';

const DEFAULT_COUPONS = [
  { code: 'DREAM20', discount: '۲۰٪', percent: 20, minSpend: '۱,۰۰۰,۰۰۰ تومان', minSpendNum: 1000000, description: 'تخفیف ویژه اولین خرید', active: false },
  { code: 'BEDAR40', discount: '۴۰٪', percent: 40, minSpend: 'بدون حداقل خرید', minSpendNum: 0, description: 'تخفیف طلایی کمپین رویا', active: true },
  { code: 'VIPGATES', discount: '۱۵٪', percent: 15, minSpend: '۵۰۰,۰۰۰ تومان', minSpendNum: 500000, description: 'کد تخفیف اعضای VIP', active: true },
  { code: 'FIRST20', discount: '۲۰٪', percent: 20, minSpend: 'بدون حداقل خرید', minSpendNum: 0, description: 'تخفیف سفارش اول', active: true },
  { code: 'WELCOME20', discount: '۲۰٪', percent: 20, minSpend: 'بدون حداقل خرید', minSpendNum: 0, description: 'تخفیف خوش‌آمدگویی', active: true },
];

const DEFAULT_SUPABASE_URL = 'https://msyomyfwitwdpdgflzvi.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE = 'sb_publishable_MZO-v0WCtwY8B4c0UVyetg__iRn0JVq';

const runtimeSupabaseOverride: { url?: string; anonKey?: string; serviceKey?: string } = {};

let rateLimiterInitialized = false;
let productsCache: any[] = filterArchivedProducts(Array.isArray(baselineProductsJson) ? baselineProductsJson : []);
let couponsCache: any[] = [...DEFAULT_COUPONS];
let ordersCache: any[] = [];
let usersCache: any[] = [];
let contactsCache: any[] = [];
let vipCapacityCache = { enrolled: 21, capacity: 40 };

function runInBackground(ctx: WorkerExecutionContext | undefined, promise: Promise<unknown>): void {
  if (ctx?.waitUntil) {
    ctx.waitUntil(promise.catch(() => {}));
  }
}

function getSupabaseKeys(env: WorkerEnv) {
  const url = (
    runtimeSupabaseOverride.url ||
    env.SUPABASE_URL ||
    env.VITE_SUPABASE_URL ||
    DEFAULT_SUPABASE_URL
  ).trim();
  const anonKey = (
    runtimeSupabaseOverride.anonKey ||
    env.SUPABASE_PUBLISHABLE_KEY ||
    env.SUPABASE_ANON_KEY ||
    env.VITE_SUPABASE_ANON_KEY ||
    DEFAULT_SUPABASE_PUBLISHABLE
  ).trim();
  const serviceKey = (
    runtimeSupabaseOverride.serviceKey ||
    env.SUPABASE_SECRET_KEY ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  return { url, anonKey, serviceKey };
}

function createWorkerSupabaseClient(env: WorkerEnv): SupabaseClient | null {
  const { url, anonKey, serviceKey } = getSupabaseKeys(env);
  const key = serviceKey || anonKey;
  if (!url || !key || url.includes('placeholder')) return null;
  try {
    return createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  } catch {
    return null;
  }
}

async function ensureRateLimiterReady(supabase: SupabaseClient | null): Promise<void> {
  if (!rateLimiterInitialized && supabase) {
    rateLimiterInitialized = true;
    await initRateLimiterFromSupabase(supabase);
  }
}

function getAllowedAdminCorsOrigin(request: Request, requestUrl: URL): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  if (origin === requestUrl.origin) return origin;
  if (
    origin === 'https://40gates.ir' ||
    origin === 'https://www.40gates.ir' ||
    origin === 'http://localhost:3000' ||
    origin === 'http://127.0.0.1:3000' ||
    origin.endsWith('.workers.dev') ||
    origin.endsWith('.pages.dev')
  ) {
    return origin;
  }
  return null;
}

function buildCorsHeaders(request: Request, isAdminRoute: boolean): Record<string, string> {
  const url = new URL(request.url);
  const base: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-admin-token',
    Vary: 'Origin',
  };

  if (isAdminRoute) {
    const allowedOrigin = getAllowedAdminCorsOrigin(request, url);
    if (allowedOrigin) {
      base['Access-Control-Allow-Origin'] = allowedOrigin;
    }
  } else {
    const reqOrigin = request.headers.get('Origin');
    base['Access-Control-Allow-Origin'] = reqOrigin || '*';
  }
  return base;
}

function jsonResponse(
  request: Request,
  data: unknown,
  status: number = 200,
  isAdminRoute: boolean = false
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(request, isAdminRoute),
    },
  });
}

async function parseJsonBody(request: Request): Promise<Record<string, any>> {
  try {
    const text = await request.text();
    if (!text) return {};
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return {};
  }
}

function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return '127.0.0.1';
}

function filterArchivedProducts(list: any[]): any[] {
  if (!Array.isArray(list)) return [];
  return list.filter((p) => p && p.id && !ARCHIVED_PRODUCT_IDS.has(p.id) && !p.isArchived);
}

function prioritizeProducts(list: any[]): any[] {
  if (!Array.isArray(list) || list.length === 0) return list;
  const topIds = ['45375', '45322', '45329'];
  const topItems: any[] = [];
  const otherItems: any[] = [];
  for (const tid of topIds) {
    const found = list.find((p) => p && p.id === tid);
    if (found) topItems.push(found);
  }
  for (const item of list) {
    if (item && item.id && !topIds.includes(item.id)) {
      otherItems.push(item);
    }
  }
  return [...topItems, ...otherItems];
}

function applyCatalogPricingMigration(list: any[]): { products: any[]; changed: boolean } {
  const baseline = Array.isArray(baselineProductsJson) ? baselineProductsJson : [];
  let changed = false;
  const updated = list.map((item) => {
    if (!item || !item.id || item.pricingVersion === CATALOG_PRICING_VERSION) return item;
    const ref = baseline.find((b: any) => b && b.id === item.id);
    if (ref) {
      changed = true;
      const migrated: any = {
        ...item,
        price: ref.price,
        shortDescription: ref.shortDescription || item.shortDescription,
        pricingVersion: CATALOG_PRICING_VERSION,
      };
      if (typeof ref.salePrice === 'number') {
        migrated.salePrice = ref.salePrice;
      } else {
        delete migrated.salePrice;
      }
      return migrated;
    }
    return item;
  });
  return { products: updated, changed };
}

async function syncProductsFromSupabase(supabase: SupabaseClient | null): Promise<any[]> {
  if (!supabase) {
    productsCache = prioritizeProducts(filterArchivedProducts(productsCache));
    return productsCache;
  }
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'products_store')
      .single();

    if (!error && data?.value && Array.isArray(data.value) && data.value.length > 0) {
      const filtered = filterArchivedProducts(data.value);
      const migrated = applyCatalogPricingMigration(filtered);
      productsCache = prioritizeProducts(migrated.products);
      if (filtered.length !== data.value.length || migrated.changed) {
        await persistProductsToSupabase(supabase, productsCache);
      }
      return productsCache;
    }

    const { data: tableData, error: tableErr } = await supabase.from('products').select('*');
    if (!tableErr && Array.isArray(tableData) && tableData.length > 0) {
      const mapped = tableData.map((row: any) => row.data || row);
      const filtered = filterArchivedProducts(mapped);
      const migrated = applyCatalogPricingMigration(filtered);
      productsCache = prioritizeProducts(migrated.products);
      if (filtered.length !== mapped.length || migrated.changed) {
        await persistProductsToSupabase(supabase, productsCache);
      }
      return productsCache;
    }
  } catch {
    // Keep baseline/cache
  }
  productsCache = prioritizeProducts(filterArchivedProducts(productsCache));
  return productsCache;
}

async function persistProductsToSupabase(
  supabase: SupabaseClient | null,
  productsList: any[]
): Promise<void> {
  if (!supabase || !Array.isArray(productsList) || productsList.length === 0) return;
  try {
    await supabase.from('site_settings').upsert({
      id: 'products_store',
      value: productsList,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
  try {
    const rows = productsList.map((p) => ({
      id: p.id,
      data: p,
      stock: p.stock,
      price: p.price,
      updated_at: new Date().toISOString(),
    }));
    await supabase.from('products').upsert(rows);
  } catch {
    // Non-fatal
  }
}

async function syncCouponsFromSupabase(supabase: SupabaseClient | null): Promise<any[]> {
  if (!supabase) return couponsCache;
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'coupons_store')
      .single();
    if (!error && data?.value && Array.isArray(data.value) && data.value.length > 0) {
      let changed = false;
      couponsCache = data.value.map((c: any) => {
        if (c && String(c.code || '').toUpperCase() === 'DREAM20' && c.active !== false) {
          changed = true;
          return { ...c, active: false };
        }
        return c;
      });
      if (changed) {
        await persistCouponsToSupabase(supabase, couponsCache);
      }
    }
  } catch {
    // Keep cache
  }
  return couponsCache;
}

async function persistCouponsToSupabase(supabase: SupabaseClient | null, list: any[]): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.from('site_settings').upsert({
      id: 'coupons_store',
      value: list,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

async function syncVipFromSupabase(supabase: SupabaseClient | null) {
  if (!supabase) return vipCapacityCache;
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'vip_capacity_store')
      .single();
    if (!error && data?.value && typeof data.value.enrolled === 'number') {
      const val = data.value as { enrolled: number; capacity?: number };
      if ([1, 4, 9, 15, 17].includes(val.enrolled)) {
        vipCapacityCache = { ...vipCapacityCache, ...val, enrolled: 21, capacity: 40 };
        await persistVipToSupabase(supabase);
      } else {
        vipCapacityCache = { ...vipCapacityCache, ...val };
      }
    }
  } catch {
    // Keep cache
  }
  return vipCapacityCache;
}

async function persistVipToSupabase(supabase: SupabaseClient | null): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.from('site_settings').upsert({
      id: 'vip_capacity_store',
      value: vipCapacityCache,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

async function syncOrdersFromSupabase(supabase: SupabaseClient | null): Promise<any[]> {
  if (!supabase) return ordersCache;
  try {
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .order('created_at', { ascending: false });
    if (!error && Array.isArray(data) && data.length > 0) {
      ordersCache = data.map((item: any) => item.data || item);
      return ordersCache;
    }
    const { data: settingsData, error: settingsErr } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'orders_store')
      .single();
    if (!settingsErr && settingsData?.value && Array.isArray(settingsData.value)) {
      ordersCache = settingsData.value;
    }
  } catch {
    // Keep cache
  }
  return ordersCache;
}

async function persistOrderToSupabase(supabase: SupabaseClient | null, order: any): Promise<void> {
  if (!supabase || !order?.id) return;
  try {
    await supabase.from('orders').upsert({
      id: order.id,
      data: order,
      user_email: order.userEmail || order.shippingAddress?.email || '',
      created_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
  try {
    await supabase.from('site_settings').upsert({
      id: 'orders_store',
      value: ordersCache,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

async function syncUsersFromSupabase(supabase: SupabaseClient | null): Promise<any[]> {
  if (!supabase) return usersCache;
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'registered_users_store')
      .single();
    if (!error && data?.value && Array.isArray(data.value)) {
      usersCache = data.value;
    }
  } catch {
    // Keep cache
  }
  return usersCache;
}

async function persistUsersToSupabase(supabase: SupabaseClient | null): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.from('site_settings').upsert({
      id: 'registered_users_store',
      value: usersCache,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

async function syncContactMessagesFromSupabase(supabase: SupabaseClient | null): Promise<any[]> {
  if (!supabase) return contactsCache;
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'contact_messages_store')
      .single();
    if (!error && data?.value && Array.isArray(data.value)) {
      for (const msg of data.value) {
        if (msg && msg.id && !contactsCache.some((m) => m.id === msg.id)) {
          contactsCache.push(msg);
        }
      }
    }
  } catch {
    // Keep cache
  }
  return contactsCache;
}

async function persistContactMessagesToSupabase(supabase: SupabaseClient | null): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.from('site_settings').upsert({
      id: 'contact_messages_store',
      value: contactsCache,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Non-fatal
  }
}

export async function handleWorkerApiRequest(
  request: Request,
  env: WorkerEnv,
  ctx?: WorkerExecutionContext
): Promise<Response> {
  const url = new URL(request.url);
  const rawPath = url.pathname.replace(/\/+$/, '') || '/';
  const path = rawPath.startsWith('/api') ? rawPath : `/api${rawPath.startsWith('/') ? '' : '/'}${rawPath}`;
  const method = request.method.toUpperCase();
  const isAdminRoute = path.startsWith('/api/admin/') || path === '/api/email/test';

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: buildCorsHeaders(request, isAdminRoute),
    });
  }

  const supabase = createWorkerSupabaseClient(env);
  const appUrl = (env.APP_URL || url.origin || 'https://40gates.ir').trim();

  // 1. Health Check
  if (method === 'GET' && path === '/api/health') {
    const resendCfg = await resolveResendConfig(env, supabase);
    const { adminPassword } = getWorkerAdminConfig(env);
    return jsonResponse(request, {
      status: 'ok',
      runtime: 'cloudflare-worker',
      serverTime: new Date().toISOString(),
      resendConfigured: Boolean(resendCfg.apiKey),
      resendFromEmail: resendCfg.fromEmail,
      supabaseConfigured: Boolean(supabase),
      adminAuthConfigured: Boolean(adminPassword),
    });
  }

  // 2. Email Logs
  if (method === 'GET' && path === '/api/email/logs') {
    const logs = await syncEmailLogsFromSupabase(supabase);
    return jsonResponse(request, { success: true, logs });
  }

  // 3. Test Email (Admin Only)
  if (method === 'POST' && (path === '/api/admin/test-email' || path === '/api/email/test')) {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) {
      return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    }

    await ensureRateLimiterReady(supabase);
    const rateCheck = checkAdminTestEmailRateLimit(auth.email || auth.token);
    if (!rateCheck.allowed) {
      return jsonResponse(
        request,
        {
          success: false,
          error:
            rateCheck.message ||
            'سقف مجاز ارسال ایمیل تست (۵ ایمیل در ۱۰ دقیقه) تکمیل شده است. لطفاً چند دقیقه صبر کنید.',
        },
        429,
        true
      );
    }

    const body = await parseJsonBody(request);
    const resendCfg = await resolveResendConfig(env, supabase);
    const target = String(body.testEmail || body.to || resendCfg.adminEmail || '').trim();
    if (!target || !target.includes('@')) {
      return jsonResponse(request, { success: false, error: 'آدرس ایمیل گیرنده نامعتبر است.' }, 400, true);
    }

    const result = await sendMailWithResend(
      env,
      supabase,
      {
        to: target,
        subject: '🧪 ایمیل آزمایشی آکادمی ۴۰ دروازه - تست سرویس Resend API',
        html: buildTestEmailHtml({ fromEmail: resendCfg.fromEmail, target }),
      },
      'test-email',
      ctx
    );

    recordAdminTestEmail(auth.email, Date.now(), supabase);
    runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));

    return jsonResponse(
      request,
      {
        success: result.success,
        status: result.status,
        configured: Boolean(resendCfg.apiKey),
        message:
          result.status === 'sent'
            ? `ایمیل تست با موفقیت از طریق Resend API به ${target} ارسال شد.`
            : result.status === 'simulated'
              ? 'کلید RESEND_API_KEY در تنظیمات Cloudflare Workers یا پنل مدیریت یافت نشد.'
              : result.error || 'خطا در ارسال ایمیل از طریق Resend API',
        details: result,
      },
      result.success ? 200 : result.status === 'simulated' ? 200 : 502,
      true
    );
  }

  // 4. Forgot Password Email
  if (method === 'POST' && path === '/api/email/forgot-password') {
    const body = await parseJsonBody(request);
    const email = body.email;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return jsonResponse(request, { success: false, error: 'آدرس ایمیل معتبر الزامی است.' }, 400);
    }

    await ensureRateLimiterReady(supabase);
    const cleanEmail = email.trim().toLowerCase();
    const rateCheck = checkForgotPasswordRateLimit(cleanEmail);
    if (!rateCheck.allowed) {
      return jsonResponse(
        request,
        {
          success: false,
          error: rateCheck.message,
          reason: rateCheck.reason,
          waitMinutes: rateCheck.waitMinutes,
        },
        429
      );
    }

    const resendCfg = await resolveResendConfig(env, supabase);
    const userResult = await sendMailWithResend(
      env,
      supabase,
      {
        to: cleanEmail,
        subject: '🔑 درخواست بازیابی کلمه عبور در آکادمی ۴۰ دروازه',
        html: buildForgotPasswordEmailHtml({ email: cleanEmail, adminEmail: resendCfg.adminEmail }),
      },
      'forgot-password',
      ctx
    );

    runInBackground(
      ctx,
      sendMailWithResend(
        env,
        supabase,
        {
          to: resendCfg.adminEmail,
          subject: `🔑 درخواست بازیابی کلمه عبور: ${cleanEmail}`,
          html: `<div dir="rtl" style="font-family: Tahoma, sans-serif; padding: 20px; background: #0f172a; color: #f8fafc; border-radius: 12px;"><h3 style="color: #fbbf24;">🔑 درخواست بازیابی رمز عبور جدید ثبت شد</h3><p><strong>ایمیل کاربر:</strong> ${escapeHtml(cleanEmail)}</p></div>`,
        },
        'forgot-password-admin-notify',
        ctx
      )
    );

    if (userResult.success) {
      recordForgotPasswordSuccess(cleanEmail, Date.now(), supabase);
      runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));
    }

    return jsonResponse(
      request,
      {
        success: userResult.success,
        status: userResult.status,
        message: userResult.success
          ? 'دستورالعمل بازیابی کلمه عبور به ایمیل شما ارسال شد.'
          : undefined,
        error: userResult.success ? undefined : userResult.error,
      },
      userResult.success ? 200 : 502
    );
  }

  // 5. Welcome Email
  if (method === 'POST' && path === '/api/email/welcome') {
    const body = await parseJsonBody(request);
    const email = String(body.email || '').trim();
    const fullName = String(body.fullName || '').trim();
    if (!email || !email.includes('@')) {
      return jsonResponse(request, { success: false, error: 'آدرس ایمیل الزامی است' }, 400);
    }

    await syncUsersFromSupabase(supabase);
    const existing = usersCache.find((u) => String(u.email || '').toLowerCase() === email.toLowerCase());
    if (!existing) {
      usersCache.unshift({
        id: 'USR-' + Date.now(),
        fullName: fullName || 'هنرجوی رویابینی شفاف',
        email,
        phone: '',
        registeredAt: new Date().toISOString(),
        faDate: new Date().toLocaleDateString('fa-IR'),
      });
      runInBackground(ctx, persistUsersToSupabase(supabase));
    }

    const resendCfg = await resolveResendConfig(env, supabase);
    const welcomeResult = await sendMailWithResend(
      env,
      supabase,
      {
        to: email,
        subject: 'خوش آمدید به آکادمی ۴۰ دروازه | بیداری در قلمرو رویاها',
        html: buildWelcomeEmailHtml({
          fullName,
          appUrl,
          supportEmail: env.GMAIL_USER || resendCfg.adminEmail,
        }),
      },
      'welcome',
      ctx
    );

    return jsonResponse(request, {
      success: welcomeResult.success,
      registered: true,
      emailSent: welcomeResult.success,
      status: welcomeResult.status,
      error: welcomeResult.error,
      message:
        welcomeResult.status === 'sent'
          ? 'ایمیل خوش‌آمدگویی با موفقیت ارسال شد.'
          : welcomeResult.status === 'simulated'
            ? 'ثبت‌نام انجام شد اما کلید RESEND_API_KEY تنظیم نشده است.'
            : `ثبت‌نام انجام شد اما ارسال ایمیل با خطا مواجه شد: ${welcomeResult.error}`,
    });
  }

  // 6. Order Created Email
  if (method === 'POST' && path === '/api/email/order-created') {
    const body = await parseJsonBody(request);
    const { order, customerEmail, customerName } = body;
    if (!order || !customerEmail) {
      return jsonResponse(request, { success: false, error: 'اطلاعات سفارش و ایمیل نامعتبر است' }, 400);
    }

    if (isFreeOrder(order)) {
      return jsonResponse(request, {
        success: true,
        message: 'سفارش رایگان با موفقیت ثبت شد (برای سفارش‌های رایگان ایمیل ارسال نمی‌شود).',
        emailSkipped: true,
        reason: 'free_order',
      });
    }

    await ensureRateLimiterReady(supabase);
    const eventKey = `order-created:${order.id}`;
    if (hasEmailBeenSent(eventKey)) {
      return jsonResponse(request, {
        success: true,
        message: 'ایمیل سفارش قبلاً ارسال شده است.',
        emailSkipped: true,
        reason: 'already_sent',
      });
    }

    const resendCfg = await resolveResendConfig(env, supabase);
    const totalAmount = Number(order.totalAmount || 0);

    const customerResult = await sendMailWithResend(
      env,
      supabase,
      {
        to: String(customerEmail).trim(),
        subject: `تایید سفارش #${order.id} - آکادمی ۴۰ دروازه`,
        html: buildOrderCustomerEmailHtml({ order, customerName }),
      },
      'order-customer',
      ctx
    );

    const adminResult = await sendMailWithResend(
      env,
      supabase,
      {
        to: resendCfg.adminEmail,
        subject: `🔔 سفارش جدید ثبت شد #${order.id} - ${totalAmount.toLocaleString('fa-IR')} تومان`,
        html: buildOrderAdminEmailHtml({ order, customerEmail, customerName }),
      },
      'order-admin',
      ctx
    );

    if (customerResult.success || adminResult.success) {
      markEmailAsSent(eventKey, Date.now(), supabase);
      runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));
    }

    return jsonResponse(request, {
      success: customerResult.success || adminResult.success,
      emailSent: customerResult.success || adminResult.success,
      message:
        customerResult.success || adminResult.success
          ? 'ایمیل تایید سفارش ارسال شد.'
          : customerResult.error || adminResult.error || 'ارسال ایمیل با خطا مواجه شد.',
      customerStatus: customerResult.status,
      adminStatus: adminResult.status,
      error: !customerResult.success ? customerResult.error : undefined,
    });
  }

  // 7. Order Status Email
  if (method === 'POST' && path === '/api/email/order-status') {
    const body = await parseJsonBody(request);
    const { orderId, newStatus, trackingCode, customerEmail, customerName } = body;
    if (!orderId || !customerEmail) {
      return jsonResponse(request, { success: false, error: 'پارامترهای تغییر وضعیت سفارش نامعتبر است' }, 400);
    }

    await ensureRateLimiterReady(supabase);
    const statusEventKey = `order-status:${orderId}:${newStatus || 'updated'}`;
    if (hasEmailBeenSent(statusEventKey)) {
      return jsonResponse(request, {
        success: true,
        message: 'ایمیل تغییر وضعیت برای این مرحله قبلاً ارسال شده است.',
        emailSkipped: true,
        reason: 'already_sent',
      });
    }

    const statusLabels: Record<string, string> = {
      pending: 'در انتظار پرداخت و تایید اولیه',
      processing: 'تایید سفارش و در حال آماده‌سازی',
      shipped: 'ارسال شده با پست پیشتاز',
      completed: 'تکمیل شده و تحویل داده شده',
      cancelled: 'لغو شده',
    };
    const label = statusLabels[String(newStatus)] || String(newStatus || 'بروزرسانی');

    const statusResult = await sendMailWithResend(
      env,
      supabase,
      {
        to: String(customerEmail).trim(),
        subject: `تغییر وضعیت سفارش #${orderId}: ${label} - آکادمی ۴۰ دروازه`,
        html: buildOrderStatusEmailHtml({
          orderId: String(orderId),
          label,
          trackingCode: trackingCode ? String(trackingCode) : undefined,
          customerName: customerName ? String(customerName) : undefined,
          appUrl,
        }),
      },
      'order-status',
      ctx
    );

    if (statusResult.success) {
      markEmailAsSent(statusEventKey, Date.now(), supabase);
      runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));
    }

    return jsonResponse(request, {
      success: statusResult.success,
      status: statusResult.status,
      error: statusResult.error,
      message: statusResult.success
        ? 'ایمیل تغییر وضعیت سفارش ارسال شد.'
        : statusResult.error || 'خطا در ارسال ایمیل تغییر وضعیت.',
    });
  }

  // 8. Contact Form (/api/contact & /api/email/contact)
  if (method === 'POST' && (path === '/api/contact' || path === '/api/email/contact')) {
    const body = await parseJsonBody(request);
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const subject = String(body.subject || 'پشتیبانی').trim();
    const message = String(body.message || '').trim();

    if (!name || !email || !message) {
      return jsonResponse(request, { success: false, error: 'نام، ایمیل و متن پیام الزامی است.' }, 400);
    }

    await ensureRateLimiterReady(supabase);
    const clientIp = getClientIp(request);
    const rateCheck = checkContactRateLimit({ email, ip: clientIp });
    if (!rateCheck.allowed) {
      return jsonResponse(
        request,
        {
          success: false,
          error:
            rateCheck.message ||
            'سقف مجاز ارسال پیام (حداکثر ۳ پیام در ۲۴ ساعت) تکمیل شده است.',
        },
        429
      );
    }

    await syncContactMessagesFromSupabase(supabase);
    const newMessage = {
      id: 'MSG-' + Date.now(),
      name,
      email,
      subject,
      message,
      timestamp: new Date().toISOString(),
      faDate: new Date().toLocaleDateString('fa-IR'),
      faTime: new Date().toLocaleTimeString('fa-IR'),
      read: false,
    };
    contactsCache.unshift(newMessage);
    await persistContactMessagesToSupabase(supabase);

    const resendCfg = await resolveResendConfig(env, supabase);

    const adminNotify = await sendMailWithResend(
      env,
      supabase,
      {
        to: resendCfg.adminEmail,
        subject: `💬 پیام جدید از فرم تماس: ${name} (${newMessage.id})`,
        html: buildContactAdminEmailHtml(newMessage),
        replyTo: email,
      },
      'contact-admin-notify',
      ctx
    );

    const userReply = await sendMailWithResend(
      env,
      supabase,
      {
        to: email,
        subject: `✨ دریافت پیام شما در آکادمی ۴۰ دروازه (کد تیکت: ${newMessage.id})`,
        html: buildContactUserAutoReplyHtml(newMessage, resendCfg.adminEmail),
      },
      'contact-user-autoreply',
      ctx
    );

    recordContactMessage({ email, ip: clientIp }, Date.now(), supabase);
    runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));

    return jsonResponse(request, {
      success: true,
      ticketId: newMessage.id,
      emailSent: adminNotify.success || userReply.success,
      adminEmailStatus: adminNotify.status,
      userEmailStatus: userReply.status,
      message: 'پیام شما ثبت شد. یک ایمیل تاییدیه دریافت پیام به آدرس ایمیل شما ارسال گردید.',
    });
  }

  // 9. Products
  if (path === '/api/products') {
    if (method === 'GET') {
      const products = await syncProductsFromSupabase(supabase);
      return jsonResponse(request, { success: true, products });
    }
    if (method === 'POST') {
      const body = await parseJsonBody(request);
      if (Array.isArray(body.products) && body.products.length > 0) {
        productsCache = filterArchivedProducts(body.products);
        await persistProductsToSupabase(supabase, productsCache);
      } else if (body.product && body.product.id && !ARCHIVED_PRODUCT_IDS.has(body.product.id)) {
        await syncProductsFromSupabase(supabase);
        const idx = productsCache.findIndex((p) => p.id === body.product.id);
        if (idx >= 0) {
          productsCache[idx] = { ...productsCache[idx], ...body.product };
        } else {
          productsCache.unshift(body.product);
        }
        await persistProductsToSupabase(supabase, productsCache);
      }
      return jsonResponse(request, { success: true, products: productsCache, syncedWithSupabase: Boolean(supabase) });
    }
  }

  // 10. Coupons
  if (path === '/api/coupons') {
    if (method === 'GET') {
      const coupons = await syncCouponsFromSupabase(supabase);
      return jsonResponse(request, { success: true, coupons });
    }
    if (method === 'POST') {
      await syncCouponsFromSupabase(supabase);
      const body = await parseJsonBody(request);
      if (Array.isArray(body.coupons) && body.coupons.length > 0) {
        couponsCache = body.coupons;
        await persistCouponsToSupabase(supabase, couponsCache);
      } else if (body.coupon && body.coupon.code) {
        const codeUpper = String(body.coupon.code).trim().toUpperCase();
        const existingIdx = couponsCache.findIndex((c) => String(c.code).toUpperCase() === codeUpper);
        if (existingIdx >= 0) {
          couponsCache[existingIdx] = { ...couponsCache[existingIdx], ...body.coupon, code: codeUpper };
        } else {
          couponsCache.unshift({ ...body.coupon, code: codeUpper });
        }
        await persistCouponsToSupabase(supabase, couponsCache);
      }
      return jsonResponse(request, { success: true, coupons: couponsCache, syncedWithSupabase: Boolean(supabase) });
    }
  }

  if (method === 'DELETE' && path.startsWith('/api/coupons/')) {
    const code = decodeURIComponent(path.slice('/api/coupons/'.length)).trim().toUpperCase();
    await syncCouponsFromSupabase(supabase);
    couponsCache = couponsCache.filter((c) => String(c.code).toUpperCase() !== code);
    await persistCouponsToSupabase(supabase, couponsCache);
    return jsonResponse(request, { success: true, coupons: couponsCache, syncedWithSupabase: Boolean(supabase) });
  }

  // 11. VIP Capacity
  if (path === '/api/settings/vip-capacity') {
    if (method === 'GET') {
      const vip = await syncVipFromSupabase(supabase);
      return jsonResponse(request, { success: true, ...vip });
    }
    if (method === 'POST') {
      await syncVipFromSupabase(supabase);
      const body = await parseJsonBody(request);
      if (typeof body.enrolled === 'number') {
        vipCapacityCache.enrolled = Math.max(
          0,
          Math.min(body.capacity || vipCapacityCache.capacity || 40, body.enrolled)
        );
      }
      if (typeof body.capacity === 'number' && body.capacity > 0) {
        vipCapacityCache.capacity = body.capacity;
      }
      await persistVipToSupabase(supabase);
      return jsonResponse(request, { success: true, ...vipCapacityCache, syncedWithSupabase: Boolean(supabase) });
    }
  }

  // 12. Orders
  if (path === '/api/orders') {
    if (method === 'GET') {
      const orders = await syncOrdersFromSupabase(supabase);
      return jsonResponse(request, { success: true, orders });
    }
    if (method === 'POST') {
      const body = await parseJsonBody(request);
      const order = body.order;
      if (!order || !order.id) {
        return jsonResponse(request, { success: false, error: 'اطلاعات سفارش نامعتبر است.' }, 400);
      }

      await ensureRateLimiterReady(supabase);
      await syncOrdersFromSupabase(supabase);

      const custEmail = String(order.shippingAddress?.email || order.userEmail || '').trim().toLowerCase();
      const custName = String(order.shippingAddress?.fullName || '').trim();
      const custPhone = String(order.shippingAddress?.phone || '').trim();
      const userIdentifier = custEmail || custPhone || String(order.id);
      const existingIdx = ordersCache.findIndex((o) => o.id === order.id);

      if (existingIdx < 0) {
        const orderRateCheck = checkOrderCreationRateLimit(userIdentifier);
        if (!orderRateCheck.allowed) {
          return jsonResponse(
            request,
            {
              success: false,
              error:
                orderRateCheck.message ||
                'سقف مجاز ثبت سفارش (حداکثر ۲ سفارش در ۲۴ ساعت) تکمیل شده است.',
            },
            429
          );
        }
        ordersCache.unshift(order);
        recordOrderCreation(userIdentifier, order.id, Date.now(), supabase);
        runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));
      } else {
        ordersCache[existingIdx] = { ...ordersCache[existingIdx], ...order };
      }

      await persistOrderToSupabase(supabase, order);

      if (isFreeOrder(order)) {
        return jsonResponse(request, {
          success: true,
          orders: ordersCache,
          emailSkipped: true,
          reason: 'free_order',
        });
      }

      const eventKey = `order-created:${order.id}`;
      if (hasEmailBeenSent(eventKey)) {
        return jsonResponse(request, {
          success: true,
          orders: ordersCache,
          emailSkipped: true,
          reason: 'already_sent',
        });
      }

      const resendCfg = await resolveResendConfig(env, supabase);
      let custResult: { success: boolean } | null = null;
      if (custEmail) {
        custResult = await sendMailWithResend(
          env,
          supabase,
          {
            to: custEmail,
            subject: `🛒 تایید ثبت سفارش #${order.id} - آکادمی ۴۰ دروازه`,
            html: buildOrderCustomerEmailHtml({ order, customerName: custName }),
          },
          'order-customer',
          ctx
        );
      }

      const totalAmount = Number(order.totalAmount || 0);
      const admResult = await sendMailWithResend(
        env,
        supabase,
        {
          to: resendCfg.adminEmail,
          subject: `🔔 سفارش جدید ثبت شد #${order.id} - ${totalAmount.toLocaleString('fa-IR')} تومان`,
          html: buildOrderAdminEmailHtml({ order, customerEmail: custEmail, customerName: custName }),
        },
        'order-admin-notify',
        ctx
      );

      const anyEmailSent = Boolean(custResult?.success || admResult.success);
      if (anyEmailSent) {
        markEmailAsSent(eventKey, Date.now(), supabase);
        runInBackground(ctx, syncRateLimiterToSupabase(supabase, true));
      }

      return jsonResponse(request, { success: true, orders: ordersCache, emailSent: anyEmailSent });
    }
  }

  if (method === 'PATCH' && /^\/api\/orders\/[^/]+\/status$/.test(path)) {
    const id = decodeURIComponent(path.split('/')[3]);
    const body = await parseJsonBody(request);
    await syncOrdersFromSupabase(supabase);
    const target = ordersCache.find((o) => o.id === id);
    if (!target) {
      return jsonResponse(request, { success: false, error: 'سفارش یافت نشد' }, 404);
    }
    if (body.status) target.status = body.status;
    if (body.trackingCode) target.trackingCode = body.trackingCode;
    await persistOrderToSupabase(supabase, target);
    return jsonResponse(request, { success: true, order: target });
  }

  if (method === 'DELETE' && (/^\/api\/admin\/orders\/[^/]+$/.test(path) || /^\/api\/orders\/[^/]+$/.test(path))) {
    const isAdminDelete = path.startsWith('/api/admin/');
    if (isAdminDelete) {
      const auth = await requireWorkerAdminAuth(request, env);
      if (!auth.ok) {
        return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
      }
    }
    const id = decodeURIComponent(path.split('/').pop() || '');
    await syncOrdersFromSupabase(supabase);
    ordersCache = ordersCache.filter((o) => o.id !== id);
    if (supabase) {
      try {
        await supabase.from('orders').delete().eq('id', id);
        await supabase.from('site_settings').upsert({
          id: 'orders_store',
          value: ordersCache,
          updated_at: new Date().toISOString(),
        });
      } catch {
        // Non-fatal
      }
    }
    return jsonResponse(
      request,
      { success: true, message: `سفارش #${id} با موفقیت حذف گردید.`, orders: ordersCache },
      200,
      isAdminDelete
    );
  }

  // 13. Users
  if (method === 'GET' && path === '/api/users') {
    const users = await syncUsersFromSupabase(supabase);
    return jsonResponse(request, { success: true, users });
  }

  if (method === 'POST' && path === '/api/users/register') {
    const body = await parseJsonBody(request);
    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim();
    const phone = String(body.phone || '').trim();
    await syncUsersFromSupabase(supabase);

    if (email) {
      const existing = usersCache.find((u) => String(u.email || '').toLowerCase() === email.toLowerCase());
      if (existing) {
        if (fullName) existing.fullName = fullName;
        if (phone) existing.phone = phone;
      } else {
        const newUser = {
          id: 'USR-' + Date.now(),
          fullName: fullName || 'هنرجوی رویابینی شفاف',
          email,
          phone,
          registeredAt: new Date().toISOString(),
          faDate: new Date().toLocaleDateString('fa-IR'),
        };
        usersCache.unshift(newUser);
        const resendCfg = await resolveResendConfig(env, supabase);
        runInBackground(
          ctx,
          sendMailWithResend(
            env,
            supabase,
            {
              to: resendCfg.adminEmail,
              subject: `👤 ثبت‌نام کاربر جدید: ${newUser.fullName} (${newUser.email})`,
              html: buildNewUserAdminEmailHtml(newUser),
            },
            'user-register-admin-notify',
            ctx
          )
        );
      }
      await persistUsersToSupabase(supabase);
    }

    return jsonResponse(request, { success: true, users: usersCache });
  }

  // 14. Supabase Status & Runtime Config
  if (method === 'GET' && path === '/api/supabase/status') {
    const { url: sbUrl, anonKey, serviceKey } = getSupabaseKeys(env);
    const isConfigured = Boolean(sbUrl && (anonKey || serviceKey));
    if (!isConfigured) {
      return jsonResponse(request, {
        connected: false,
        configured: false,
        url: sbUrl || null,
        hasAnonKey: Boolean(anonKey),
        hasServiceKey: Boolean(serviceKey),
        message: 'کلیدهای اتصال SUPABASE_URL و SUPABASE_ANON_KEY هنوز مقداردهی نشده‌اند.',
      });
    }
    try {
      const checkRes = await fetch(`${sbUrl.replace(/\/$/, '')}/rest/v1/`, {
        method: 'GET',
        headers: {
          apikey: anonKey || serviceKey,
          Authorization: `Bearer ${anonKey || serviceKey}`,
        },
      });
      const connected = checkRes.ok || [200, 401, 404].includes(checkRes.status);
      return jsonResponse(request, {
        connected,
        configured: true,
        url: sbUrl,
        hasAnonKey: Boolean(anonKey),
        hasServiceKey: Boolean(serviceKey),
        httpStatus: checkRes.status,
        message: connected
          ? 'اتصال به دیتابیس Supabase با موفقیت برقرار است.'
          : `پاسخ ناخواسته از Supabase (کد ${checkRes.status}).`,
      });
    } catch (err: unknown) {
      return jsonResponse(request, {
        connected: false,
        configured: true,
        url: sbUrl,
        hasAnonKey: Boolean(anonKey),
        hasServiceKey: Boolean(serviceKey),
        error: sanitizeErrorLog(err instanceof Error ? err.message : String(err), env),
        message: 'خطا در شبکه هنگام برقراری ارتباط با Supabase.',
      });
    }
  }

  if (method === 'POST' && path === '/api/supabase/config') {
    const body = await parseJsonBody(request);
    if (body.url !== undefined) runtimeSupabaseOverride.url = String(body.url).trim();
    if (body.anonKey !== undefined) runtimeSupabaseOverride.anonKey = String(body.anonKey).trim();
    if (body.serviceKey !== undefined) runtimeSupabaseOverride.serviceKey = String(body.serviceKey).trim();
    return jsonResponse(request, {
      success: true,
      message: 'تنظیمات کلیدهای Supabase به‌روزرسانی گردید.',
      config: {
        url: runtimeSupabaseOverride.url || getSupabaseKeys(env).url,
        hasAnonKey: Boolean(runtimeSupabaseOverride.anonKey || getSupabaseKeys(env).anonKey),
        hasServiceKey: Boolean(runtimeSupabaseOverride.serviceKey || getSupabaseKeys(env).serviceKey),
      },
    });
  }

  // 15. Admin Authentication Routes
  if (method === 'POST' && path === '/api/admin/login') {
    const { adminEmail, adminPassword, signingSecret } = getWorkerAdminConfig(env);
    if (!adminPassword || !signingSecret) {
      return jsonResponse(
        request,
        {
          success: false,
          error: 'رمز عبور مدیریت (ADMIN_PASSWORD) در متغیرهای محیطی Cloudflare Workers تنظیم نشده است.',
        },
        503,
        true
      );
    }

    const secState = await syncAdminSecurityState(supabase);
    if (Date.now() < secState.lockedUntil) {
      const remainingMinutes = Math.ceil((secState.lockedUntil - Date.now()) / 60000);
      return jsonResponse(
        request,
        {
          success: false,
          error: `حساب مدیریت به دلیل تلاش‌های ناموفق متعدد قفل شده است. لطفا ${remainingMinutes} دقیقه دیگر مجدداً تلاش کنید.`,
        },
        429,
        true
      );
    }

    const body = await parseJsonBody(request);
    const inputEmail = String(body.email || '').trim().toLowerCase();
    const inputPass = String(body.password || '').trim();
    const clientIp = getClientIp(request);
    const userAgent = request.headers.get('user-agent') || undefined;

    const isValidEmail = timingSafeStringEqual(inputEmail, adminEmail.toLowerCase());
    const isValidPass = timingSafeStringEqual(inputPass, adminPassword);

    if (!isValidEmail || !isValidPass) {
      secState.failedPasswordCount += 1;
      secState.loginLogs.unshift({
        id: 'LOG-' + Date.now(),
        timestamp: new Date().toISOString(),
        faTime: new Date().toLocaleTimeString('fa-IR'),
        faDate: new Date().toLocaleDateString('fa-IR'),
        ip: clientIp,
        status: secState.failedPasswordCount >= 5 ? 'LOCKED' : 'FAILED_PASSWORD',
        email: String(body.email || 'نامشخص'),
        userAgent,
      });

      const alert = buildSecurityAlertEmailHtml({
        reason: secState.failedPasswordCount >= 5 ? 'LOCKED' : 'FAILED_PASSWORD',
        clientIp,
        enteredEmail: String(body.email || 'نامشخص'),
        userAgent,
        attemptCount: secState.failedPasswordCount,
      });

      const resendCfg = await resolveResendConfig(env, supabase);
      runInBackground(
        ctx,
        sendMailWithResend(
          env,
          supabase,
          { to: resendCfg.adminEmail, subject: alert.subject, html: alert.html },
          'admin-security-alert',
          ctx
        )
      );

      if (secState.failedPasswordCount >= 5) {
        secState.lockedUntil = Date.now() + 15 * 60 * 1000;
        await persistAdminSecurityState(secState, supabase, ctx);
        return jsonResponse(
          request,
          {
            success: false,
            error: 'تعداد ۵ تلاش ناموفق ورود ثبت شد. حساب مدیریت به مدت ۱۵ دقیقه مسدود گردید.',
          },
          429,
          true
        );
      }

      await persistAdminSecurityState(secState, supabase, ctx);
      return jsonResponse(
        request,
        {
          success: false,
          error: `ایمیل یا رمز عبور مدیر اشتباه است. (تلاش ${secState.failedPasswordCount} از ۵)`,
        },
        401,
        true
      );
    }

    secState.failedPasswordCount = 0;
    await persistAdminSecurityState(secState, supabase, ctx);

    const envTotp = (env.ADMIN_TOTP_SECRET || '').trim();
    let totpInfo = await getAdminTotpSecretWeb(envTotp, supabase);

    if (!totpInfo.secret) {
      const newSecret = createNewTotpSecretWeb();
      await persistTotpSecretWeb(newSecret, false, envTotp, supabase);
      totpInfo = { secret: newSecret, isSetup: false, source: 'memory' };
    }

    if (!totpInfo.isSetup) {
      const { qrCodeDataUrl } = await generateTotpQrCodeDataUrlWeb(adminEmail, totpInfo.secret);
      const tempToken = await createTempTotpTokenWeb(adminEmail, true, signingSecret);
      return jsonResponse(
        request,
        {
          success: true,
          requireSetup: true,
          qrCode: qrCodeDataUrl,
          tempToken,
          message:
            'راه‌اندازی اولیه: لطفاً این QR کد را در اپلیکیشن Google Authenticator اسکن نموده و کد ۶ رقمی را وارد کنید.',
        },
        200,
        true
      );
    }

    const tempToken = await createTempTotpTokenWeb(adminEmail, false, signingSecret);
    return jsonResponse(
      request,
      {
        success: true,
        requireSetup: false,
        tempToken,
        message: 'کد ۶ رقمی نرم‌افزار Google Authenticator یا Microsoft Authenticator خود را وارد نمایید.',
      },
      200,
      true
    );
  }

  if (method === 'POST' && (path === '/api/admin/verify-totp' || path === '/api/admin/verify-otp')) {
    const { adminEmail, signingSecret } = getWorkerAdminConfig(env);
    if (!signingSecret) {
      return jsonResponse(
        request,
        { success: false, error: 'تنظیمات امنیتی مدیریت در سرور کامل نیست.' },
        503,
        true
      );
    }

    const secState = await syncAdminSecurityState(supabase);
    if (Date.now() < secState.lockedUntil) {
      const remainingMinutes = Math.ceil((secState.lockedUntil - Date.now()) / 60000);
      return jsonResponse(
        request,
        { success: false, error: `حساب مدیریت قفل شده است. لطفا ${remainingMinutes} دقیقه دیگر صبر کنید.` },
        429,
        true
      );
    }

    const body = await parseJsonBody(request);
    const verifiedTemp = await verifyTempTotpTokenWeb(String(body.tempToken || ''), signingSecret);
    if (!verifiedTemp.valid || !verifiedTemp.payload) {
      return jsonResponse(
        request,
        {
          success: false,
          error: 'نشست زمان‌دار ورود منقضی شده یا معتبر نیست. لطفاً مجدداً ایمیل و رمز عبور را وارد نمایید.',
        },
        401,
        true
      );
    }

    const inputCode = String(body.code || '').trim().replace(/\s+/g, '');
    if (!/^\d{6}$/.test(inputCode)) {
      return jsonResponse(request, { success: false, error: 'لطفاً کد ۶ رقمی را به طور کامل وارد کنید.' }, 400, true);
    }

    const envTotp = (env.ADMIN_TOTP_SECRET || '').trim();
    const totpInfo = await getAdminTotpSecretWeb(envTotp, supabase);
    if (!totpInfo.secret) {
      return jsonResponse(
        request,
        { success: false, error: 'کلید احراز هویت یافت نشد. لطفاً مجدداً فرآیند ورود را آغاز کنید.' },
        400,
        true
      );
    }

    if (!verifyAdminTotpCodeWeb(inputCode, totpInfo.secret)) {
      secState.failedPasswordCount = (secState.failedPasswordCount || 0) + 1;
      const clientIp = getClientIp(request);
      const userAgent = request.headers.get('user-agent') || undefined;

      secState.loginLogs.unshift({
        id: 'LOG-' + Date.now(),
        timestamp: new Date().toISOString(),
        faTime: new Date().toLocaleTimeString('fa-IR'),
        faDate: new Date().toLocaleDateString('fa-IR'),
        ip: clientIp,
        status: 'FAILED_OTP',
        email: adminEmail,
        userAgent,
      });

      const alert = buildSecurityAlertEmailHtml({
        reason: 'FAILED_2FA',
        clientIp,
        enteredEmail: adminEmail,
        userAgent,
        attemptCount: secState.failedPasswordCount,
      });
      const resendCfg = await resolveResendConfig(env, supabase);
      runInBackground(
        ctx,
        sendMailWithResend(
          env,
          supabase,
          { to: resendCfg.adminEmail, subject: alert.subject, html: alert.html },
          'admin-security-alert',
          ctx
        )
      );

      await persistAdminSecurityState(secState, supabase, ctx);
      return jsonResponse(
        request,
        {
          success: false,
          error: 'کد ۶ رقمی نرم‌افزار Authenticator اشتباه است. لطفاً کد جدید نمایش داده شده در اپلیکیشن را وارد کنید.',
        },
        401,
        true
      );
    }

    if (!totpInfo.isSetup || verifiedTemp.payload.requireSetup) {
      await persistTotpSecretWeb(totpInfo.secret, true, envTotp, supabase);
    }

    secState.failedPasswordCount = 0;
    secState.loginLogs.unshift({
      id: 'LOG-' + Date.now(),
      timestamp: new Date().toISOString(),
      faTime: new Date().toLocaleTimeString('fa-IR'),
      faDate: new Date().toLocaleDateString('fa-IR'),
      ip: getClientIp(request),
      status: 'SUCCESS',
      email: adminEmail,
      userAgent: request.headers.get('user-agent') || undefined,
    });
    await persistAdminSecurityState(secState, supabase, ctx);

    const token = await generateAdminTokenWeb(adminEmail, signingSecret);
    return jsonResponse(
      request,
      {
        success: true,
        token,
        admin: { email: adminEmail },
        message: verifiedTemp.payload.requireSetup
          ? 'احراز هویت دو عاملی با موفقیت راه‌اندازی و وارد شدید.'
          : 'ورود به پنل مدیریت با موفقیت انجام شد.',
      },
      200,
      true
    );
  }

  if (method === 'POST' && path === '/api/admin/reset-totp') {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);

    const envTotp = (env.ADMIN_TOTP_SECRET || '').trim();
    const result = await resetAdminTotpSecretWeb(envTotp, supabase);
    if (!result.success) {
      return jsonResponse(
        request,
        { success: false, isEnvLocked: result.isEnvLocked, error: result.message },
        400,
        true
      );
    }
    return jsonResponse(request, { success: true, isEnvLocked: false, message: result.message }, 200, true);
  }

  if (method === 'GET' && path === '/api/admin/verify-session') {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    return jsonResponse(request, { success: true, valid: true, admin: { email: auth.email } }, 200, true);
  }

  if (method === 'POST' && path === '/api/admin/logout') {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    revokeAdminToken(auth.token);
    return jsonResponse(request, { success: true, message: 'با موفقیت از پنل مدیریت خارج شدید.' }, 200, true);
  }

  if (method === 'GET' && path === '/api/admin/logs') {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    const secState = await syncAdminSecurityState(supabase);
    return jsonResponse(request, { success: true, logs: secState.loginLogs }, 200, true);
  }

  if (method === 'GET' && path === '/api/admin/settings') {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);

    const resendCfg = await resolveResendConfig(env, supabase);
    const envTotp = (env.ADMIN_TOTP_SECRET || '').trim();
    const totpInfo = await getAdminTotpSecretWeb(envTotp, supabase);
    const secState = await syncAdminSecurityState(supabase);
    const isResendConfigured = Boolean(resendCfg.apiKey);

    return jsonResponse(
      request,
      {
        success: true,
        settings: {
          adminEmail: resendCfg.adminEmail,
          emailService: 'resend',
          resendConfigured: isResendConfigured,
          resendApiKeyMasked: isResendConfigured ? 're_••••••••' : 'تنظیم نشده',
          resendFromEmail: resendCfg.fromEmail,
          totpConfigured: Boolean(totpInfo.secret && totpInfo.isSetup),
          totpSource: totpInfo.source,
          isEnvLocked: totpInfo.source === 'env',
          smtpConfigured: isResendConfigured,
          smtpUser: resendCfg.fromEmail,
          activeSessionsCount: 1,
          totalLogins: secState.loginLogs.length,
        },
      },
      200,
      true
    );
  }

  if (method === 'POST' && (path === '/api/admin/email-config' || path === '/api/admin/smtp-config')) {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);

    const body = await parseJsonBody(request);
    const current = await resolveResendConfig(env, supabase);
    const newApiKey = String(
      body.resendApiKey ||
        body.apiKey ||
        (typeof body.gmailPass === 'string' && body.gmailPass.startsWith('re_') ? body.gmailPass : '') ||
        ''
    ).trim();
    const rawFromEmail = String(
      body.resendFromEmail ||
        body.fromEmail ||
        (typeof body.gmailUser === 'string' && !body.gmailUser.includes('@gmail.com') ? body.gmailUser : '') ||
        ''
    ).trim();
    const newFromEmail = rawFromEmail ? normalizeResendFromEmail(rawFromEmail) : '';
    const newAdminEmail = String(body.adminEmail || '').trim();

    const updated = {
      apiKey: newApiKey || current.apiKey,
      fromEmail: newFromEmail || current.fromEmail,
      adminEmail: newAdminEmail || current.adminEmail,
    };

    workerResendRuntimeCache.apiKey = updated.apiKey;
    workerResendRuntimeCache.fromEmail = updated.fromEmail;
    workerResendRuntimeCache.adminEmail = updated.adminEmail;

    if (supabase) {
      try {
        await supabase.from('site_settings').upsert({
          id: 'email_config',
          value: {
            apiKey: updated.apiKey,
            fromEmail: updated.fromEmail,
            adminEmail: updated.adminEmail,
            updatedAt: new Date().toISOString(),
          },
        });
      } catch {
        // Non-fatal
      }
    }

    const isResendConfigured = Boolean(updated.apiKey);
    return jsonResponse(
      request,
      {
        success: true,
        message: 'تنظیمات ارسال ایمیل (Resend API) با موفقیت ذخیره و فعال گردید.',
        resendConfigured: isResendConfigured,
        fromEmail: updated.fromEmail,
        adminEmail: updated.adminEmail,
        smtpConfigured: isResendConfigured,
        smtpUser: updated.fromEmail,
      },
      200,
      true
    );
  }

  // Admin Contact Messages
  if (method === 'GET' && path === '/api/admin/contact-messages') {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    const messages = await syncContactMessagesFromSupabase(supabase);
    return jsonResponse(request, { success: true, messages }, 200, true);
  }

  if (method === 'PATCH' && /^\/api\/admin\/contact-messages\/[^/]+$/.test(path)) {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    const id = decodeURIComponent(path.split('/').pop() || '');
    await syncContactMessagesFromSupabase(supabase);
    const msg = contactsCache.find((m) => m.id === id);
    if (!msg) return jsonResponse(request, { success: false, error: 'پیام یافت نشد.' }, 404, true);
    msg.read = true;
    await persistContactMessagesToSupabase(supabase);
    return jsonResponse(request, { success: true, message: 'وضعیت پیام به خوانده شده تغییر یافت.', messages: contactsCache }, 200, true);
  }

  if (method === 'DELETE' && /^\/api\/admin\/contact-messages\/[^/]+$/.test(path)) {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    const id = decodeURIComponent(path.split('/').pop() || '');
    await syncContactMessagesFromSupabase(supabase);
    const idx = contactsCache.findIndex((m) => m.id === id);
    if (idx < 0) return jsonResponse(request, { success: false, error: 'پیام مورد نظر یافت نشد.' }, 404, true);
    contactsCache.splice(idx, 1);
    await persistContactMessagesToSupabase(supabase);
    return jsonResponse(request, { success: true, message: 'پیام با موفقیت حذف گردید.', messages: contactsCache }, 200, true);
  }

  if (method === 'POST' && /^\/api\/admin\/contact-messages\/[^/]+\/reply$/.test(path)) {
    const auth = await requireWorkerAdminAuth(request, env);
    if (!auth.ok) return jsonResponse(request, { success: false, error: auth.error }, auth.status, true);
    const id = decodeURIComponent(path.split('/')[4] || '');
    const body = await parseJsonBody(request);
    const replyText = String(body.replyText || '').trim();
    if (!replyText) {
      return jsonResponse(request, { success: false, error: 'لطفاً متن پاسخ را وارد نمایید.' }, 400, true);
    }

    await syncContactMessagesFromSupabase(supabase);
    const msg = contactsCache.find((m) => m.id === id);
    if (!msg) return jsonResponse(request, { success: false, error: 'پیام مورد نظر یافت نشد.' }, 404, true);

    const resendCfg = await resolveResendConfig(env, supabase);
    const subject =
      String(body.replySubject || '').trim() ||
      `✨ پاسخ به پیام شما: ${msg.subject || 'پشتیبانی آکادمی ۴۰ دروازه'} (کد: ${msg.id})`;

    const sendRes = await sendMailWithResend(
      env,
      supabase,
      {
        to: msg.email,
        subject,
        html: buildContactReplyEmailHtml({ msg, replyText, adminEmail: resendCfg.adminEmail }),
        replyTo: resendCfg.adminEmail,
      },
      'contact-reply',
      ctx
    );

    msg.read = true;
    msg.replied = sendRes.success;
    msg.replyText = replyText;
    msg.replySubject = subject;
    msg.repliedAt = `${new Date().toLocaleDateString('fa-IR')} ساعت ${new Date().toLocaleTimeString('fa-IR')}`;
    await persistContactMessagesToSupabase(supabase);

    return jsonResponse(
      request,
      {
        success: sendRes.success,
        status: sendRes.status,
        error: sendRes.error,
        message: sendRes.success
          ? 'پاسخ با موفقیت به ایمیل کاربر ارسال گردید.'
          : sendRes.error || 'خطا در ارسال پاسخ به ایمیل.',
        messageItem: msg,
        messages: contactsCache,
      },
      sendRes.success ? 200 : 502,
      true
    );
  }

  return jsonResponse(request, { success: false, error: `مسیر API یافت نشد: ${path}` }, 404, isAdminRoute);
}
