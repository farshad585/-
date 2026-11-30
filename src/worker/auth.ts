import type { SupabaseClient } from '@supabase/supabase-js';
import { generateSecret, generateURI, verifySync } from 'otplib';
import QRCodeBrowser from 'qrcode/lib/browser';
import type { WorkerEnv, WorkerExecutionContext } from './types';

export interface AdminLoginLog {
  id: string;
  timestamp: string;
  faTime: string;
  faDate: string;
  ip: string;
  status: 'SUCCESS' | 'FAILED_PASSWORD' | 'FAILED_OTP' | 'LOCKED';
  email: string;
  userAgent?: string;
}

export interface AdminSecurityState {
  failedPasswordCount: number;
  lockedUntil: number;
  loginLogs: AdminLoginLog[];
}

export interface TempTotpPayload {
  email: string;
  requireSetup: boolean;
  expiresAt: number;
  nonce: string;
}

export interface AdminTotpInfo {
  secret: string;
  isSetup: boolean;
  source: 'env' | 'database' | 'memory' | 'none';
}

let cachedSecurityState: AdminSecurityState = {
  failedPasswordCount: 0,
  lockedUntil: 0,
  loginLogs: [],
};

let memoryTotpSecret = '';
let memoryTotpIsSetup = false;

const revokedAdminTokens = new Set<string>();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64url: string): string {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '==='.slice((b64.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function toBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function signHmacHex(secretKey: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(secretKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(payload));
  return toHex(new Uint8Array(sigBuffer));
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function getWorkerAdminConfig(env: WorkerEnv): {
  adminEmail: string;
  adminPassword: string;
  signingSecret: string;
} {
  const adminEmail = (env.ADMIN_EMAIL || '40gates.main@gmail.com').trim();
  const adminPassword = (env.ADMIN_PASSWORD || '').trim();
  const signingSecret = (env.ADMIN_SECRET || env.ADMIN_PASSWORD || '').trim();
  return { adminEmail, adminPassword, signingSecret };
}

export async function generateAdminTokenWeb(email: string, secretKey: string): Promise<string> {
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = `${email}:${expiresAt}`;
  const hmac = await signHmacHex(secretKey, payload);
  const b64Email = toBase64(email);
  return `adm_${expiresAt}_${hmac}_${b64Email}`;
}

export async function verifyAdminTokenWeb(
  token: string,
  secretKey: string
): Promise<{ valid: boolean; email?: string }> {
  if (!secretKey || !token || typeof token !== 'string' || !token.startsWith('adm_')) {
    return { valid: false };
  }
  if (revokedAdminTokens.has(token)) {
    return { valid: false };
  }
  try {
    const parts = token.split('_');
    if (parts.length < 4) return { valid: false };
    const expiresAt = parseInt(parts[1], 10);
    const signature = parts[2];
    const email = fromBase64(parts.slice(3).join('_'));
    if (isNaN(expiresAt) || Date.now() > expiresAt) return { valid: false };

    const expectedHmac = await signHmacHex(secretKey, `${email}:${expiresAt}`);
    if (timingSafeStringEqual(signature, expectedHmac)) {
      return { valid: true, email };
    }
  } catch {
    return { valid: false };
  }
  return { valid: false };
}

export async function createTempTotpTokenWeb(
  email: string,
  requireSetup: boolean,
  secretKey: string
): Promise<string> {
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const nonceBytes = new Uint8Array(8);
  crypto.getRandomValues(nonceBytes);
  const nonce = toHex(nonceBytes);
  const b64Payload = toBase64Url(JSON.stringify({ email, requireSetup, expiresAt, nonce }));
  const hmac = await signHmacHex(secretKey, b64Payload);
  return `tmp_${b64Payload}_${hmac}`;
}

export async function verifyTempTotpTokenWeb(
  token: string,
  secretKey: string
): Promise<{ valid: boolean; payload?: TempTotpPayload }> {
  if (!secretKey || !token || typeof token !== 'string' || !token.startsWith('tmp_')) {
    return { valid: false };
  }
  try {
    const parts = token.split('_');
    if (parts.length !== 3) return { valid: false };
    const b64Payload = parts[1];
    const signature = parts[2];
    const expectedHmac = await signHmacHex(secretKey, b64Payload);
    if (!timingSafeStringEqual(signature, expectedHmac)) {
      return { valid: false };
    }
    const payload = JSON.parse(fromBase64Url(b64Payload)) as TempTotpPayload;
    if (Date.now() > payload.expiresAt) {
      return { valid: false };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false };
  }
}

export function revokeAdminToken(token: string): void {
  if (token) revokedAdminTokens.add(token);
}

export async function getAdminTotpSecretWeb(
  envSecret: string,
  supabase: SupabaseClient | null
): Promise<AdminTotpInfo> {
  const envVal = (envSecret || '').trim();
  if (envVal) {
    memoryTotpSecret = envVal;
    memoryTotpIsSetup = true;
    return { secret: envVal, isSetup: true, source: 'env' };
  }

  if (memoryTotpSecret && memoryTotpIsSetup) {
    return { secret: memoryTotpSecret, isSetup: true, source: 'memory' };
  }

  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('site_settings')
        .select('value')
        .eq('id', 'admin_totp_config')
        .single();

      if (!error && data?.value && typeof (data.value as Record<string, unknown>).secret === 'string') {
        const val = data.value as { secret: string; isSetup?: boolean };
        memoryTotpSecret = val.secret.trim();
        memoryTotpIsSetup = val.isSetup !== false;
        return { secret: memoryTotpSecret, isSetup: memoryTotpIsSetup, source: 'database' };
      }
    } catch {
      // Non-fatal
    }
  }

  return {
    secret: memoryTotpSecret || '',
    isSetup: memoryTotpIsSetup,
    source: memoryTotpSecret ? 'memory' : 'none',
  };
}

export async function persistTotpSecretWeb(
  secret: string,
  isSetup: boolean,
  envSecret: string,
  supabase: SupabaseClient | null
): Promise<void> {
  const envVal = (envSecret || '').trim();
  if (envVal) {
    memoryTotpSecret = envVal;
    memoryTotpIsSetup = true;
    return;
  }

  memoryTotpSecret = secret.trim();
  memoryTotpIsSetup = isSetup;

  if (supabase && memoryTotpSecret) {
    try {
      await supabase.from('site_settings').upsert({
        id: 'admin_totp_config',
        value: {
          secret: memoryTotpSecret,
          isSetup,
          updatedAt: new Date().toISOString(),
        },
      });
    } catch {
      // Non-fatal
    }
  }
}

export async function resetAdminTotpSecretWeb(
  envSecret: string,
  supabase: SupabaseClient | null
): Promise<{ success: boolean; isEnvLocked: boolean; message: string }> {
  const envVal = (envSecret || '').trim();
  if (envVal) {
    return {
      success: false,
      isEnvLocked: true,
      message: 'کلید ۲FA از طریق متغیر محیطی ADMIN_TOTP_SECRET تعریف شده است و از پنل وب قابل تغییر یا حذف نیست.',
    };
  }

  memoryTotpSecret = '';
  memoryTotpIsSetup = false;

  if (supabase) {
    try {
      await supabase.from('site_settings').delete().eq('id', 'admin_totp_config');
    } catch {
      // Non-fatal
    }
  }

  return {
    success: true,
    isEnvLocked: false,
    message: 'تنظیمات احراز هویت دو عاملی با موفقیت بازنشانی شد. در ورود بعدی، QR کد راه‌اندازی جدید ایجاد خواهد شد.',
  };
}

export async function generateTotpQrCodeDataUrlWeb(
  adminEmail: string,
  secret: string
): Promise<{ otpUri: string; qrCodeDataUrl: string }> {
  const otpUri = generateURI({
    issuer: 'Academy 40 Gates',
    label: adminEmail || 'admin@40gates.ir',
    secret: secret.trim(),
  });

  const svg = await QRCodeBrowser.toString(otpUri, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 250,
  });

  const qrCodeDataUrl = `data:image/svg+xml;base64,${toBase64(svg)}`;
  return { otpUri, qrCodeDataUrl };
}

export function verifyAdminTotpCodeWeb(inputCode: string, secret: string): boolean {
  if (!inputCode || !secret) return false;
  const cleanCode = inputCode.toString().trim().replace(/\s+/g, '');
  if (cleanCode.length !== 6 || !/^\d{6}$/.test(cleanCode)) return false;
  try {
    const result = verifySync({ token: cleanCode, secret: secret.trim(), epochTolerance: 30 });
    return Boolean(result && result.valid === true);
  } catch {
    return false;
  }
}

export function createNewTotpSecretWeb(): string {
  return generateSecret();
}

export async function requireWorkerAdminAuth(
  request: Request,
  env: WorkerEnv
): Promise<{ ok: true; email: string; token: string } | { ok: false; status: number; error: string }> {
  const { signingSecret } = getWorkerAdminConfig(env);
  if (!signingSecret) {
    return {
      ok: false,
      status: 503,
      error: 'متغیر امنیتی ADMIN_PASSWORD یا ADMIN_SECRET در تنظیمات سرور تعریف نشده است.',
    };
  }

  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'دسترسی غیرمجاز. لطفا وارد شوید.' };
  }

  const token = authHeader.slice(7).trim();
  const verified = await verifyAdminTokenWeb(token, signingSecret);
  if (!verified.valid || !verified.email) {
    return {
      ok: false,
      status: 401,
      error: 'نشست مدیریتی منقضی شده یا نامعتبر است. لطفا مجددا وارد شوید.',
    };
  }

  return { ok: true, email: verified.email, token };
}

export async function syncAdminSecurityState(
  supabase: SupabaseClient | null
): Promise<AdminSecurityState> {
  if (!supabase) return cachedSecurityState;
  try {
    const { data, error } = await supabase
      .from('site_settings')
      .select('value')
      .eq('id', 'admin_security_state')
      .single();

    if (!error && data?.value && typeof data.value === 'object') {
      const val = data.value as Partial<AdminSecurityState>;
      cachedSecurityState = {
        failedPasswordCount: typeof val.failedPasswordCount === 'number' ? val.failedPasswordCount : 0,
        lockedUntil: typeof val.lockedUntil === 'number' ? val.lockedUntil : 0,
        loginLogs: Array.isArray(val.loginLogs) ? val.loginLogs.slice(0, 100) : [],
      };
    }
  } catch {
    // Keep cache
  }
  return cachedSecurityState;
}

export async function persistAdminSecurityState(
  state: AdminSecurityState,
  supabase: SupabaseClient | null,
  ctx?: WorkerExecutionContext
): Promise<void> {
  cachedSecurityState = {
    failedPasswordCount: state.failedPasswordCount,
    lockedUntil: state.lockedUntil,
    loginLogs: state.loginLogs.slice(0, 100),
  };

  if (!supabase) return;
  const task = (async () => {
    try {
      await supabase.from('site_settings').upsert({
        id: 'admin_security_state',
        value: cachedSecurityState,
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

