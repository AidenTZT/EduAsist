import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Request, Response, NextFunction, CookieOptions } from 'express';
import jwt from 'jsonwebtoken';
import {
  resolveWritableDataDir,
  getUserById,
  getUserByEmailOrCedula,
  getRepresentanteById,
  getRepresentantes,
  isDocenteAssignedToMateria,
  getActiveSuplenciasForUser,
  getMateriaById,
  getEstudiantes,
  getUserAllowedAnosScope,
  logAuditEvent,
} from './localDb.ts';
import type { RolUsuario, Usuario, Representante, AuthTokenPayload } from '../types.ts';

// -------------------------------------------------------------
// BLINDAJE DE SECRETOS CRIPTOGRÁFICOS Y PERSISTENCIA ENTRE REINICIOS
// -------------------------------------------------------------
const PERSISTENT_JWT_SECRET_FILE = path.join(resolveWritableDataDir(), '.jwt-secret');
const FALLBACK_TMP_JWT_SECRET_FILE = '/tmp/.eduasist-jwt-secret';
let cachedJwtSecretFileValue: string | null = null;
let cachedJwtSecretFileMtimeMs: number | null = null;
let cachedJwtFallbackSecret: string | null = null;
let loggedMissingEnvJwtSecretNotice = false;

export function hasConfiguredEnvJwtSecret(): boolean {
  const rawJwtSecret = process.env.JWT_SECRET?.trim();
  return Boolean(rawJwtSecret && rawJwtSecret.length >= 32);
}

function writeJwtSecretAtomic(filePath: string, secretValue: string): number | null {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmpPath, 'w', 0o600);
  try {
    fs.writeFileSync(fd, secretValue, { encoding: 'utf-8' });
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

export function getEffectiveJwtSecret(): string {
  const rawJwtSecret = process.env.JWT_SECRET?.trim();
  if (rawJwtSecret && rawJwtSecret.length >= 32) {
    return rawJwtSecret;
  }

  try {
    const st = fs.statSync(PERSISTENT_JWT_SECRET_FILE);
    if (
      cachedJwtSecretFileValue &&
      cachedJwtSecretFileMtimeMs !== null &&
      st.mtimeMs === cachedJwtSecretFileMtimeMs
    ) {
      return cachedJwtSecretFileValue;
    }
    const stored = fs.readFileSync(PERSISTENT_JWT_SECRET_FILE, 'utf-8').trim();
    if (stored.length >= 32) {
      cachedJwtSecretFileValue = stored;
      cachedJwtSecretFileMtimeMs = st.mtimeMs;
      return stored;
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      // Continuar con respaldo/generación si no se pudo leer
    }
  }

  try {
    if (fs.existsSync(FALLBACK_TMP_JWT_SECRET_FILE)) {
      const storedTmp = fs.readFileSync(FALLBACK_TMP_JWT_SECRET_FILE, 'utf-8').trim();
      if (storedTmp.length >= 32) {
        try {
          const mtime = writeJwtSecretAtomic(PERSISTENT_JWT_SECRET_FILE, storedTmp);
          cachedJwtSecretFileValue = storedTmp;
          cachedJwtSecretFileMtimeMs = mtime;
          return storedTmp;
        } catch {
          cachedJwtFallbackSecret = storedTmp;
          return storedTmp;
        }
      }
    }
  } catch {
    // Continuar con generación nueva
  }

  const generated = cachedJwtFallbackSecret || crypto.randomBytes(32).toString('hex');
  for (const filePath of [PERSISTENT_JWT_SECRET_FILE, FALLBACK_TMP_JWT_SECRET_FILE]) {
    try {
      const mtime = writeJwtSecretAtomic(filePath, generated);
      if (filePath === PERSISTENT_JWT_SECRET_FILE) {
        cachedJwtSecretFileValue = generated;
        cachedJwtSecretFileMtimeMs = mtime;
      } else {
        cachedJwtFallbackSecret = generated;
      }
      if (!loggedMissingEnvJwtSecretNotice) {
        loggedMissingEnvJwtSecretNotice = true;
        const isProdEnv = process.env.NODE_ENV === 'production';
        console.warn(
          isProdEnv
            ? `[SECURITY NOTICE]: JWT_SECRET no estaba definida en entorno; se generó y persistió una clave segura en ${filePath}.`
            : `[SECURITY NOTICE]: JWT_SECRET no estaba definida; usando clave persistida localmente en ${filePath}.`
        );
      }
      return generated;
    } catch {
      // Intentar siguiente ubicación
    }
  }

  if (!loggedMissingEnvJwtSecretNotice) {
    loggedMissingEnvJwtSecretNotice = true;
    console.warn(
      '[SECURITY WARNING]: No se pudo persistir .jwt-secret en disco; usando clave en memoria para esta instancia.'
    );
  }
  cachedJwtFallbackSecret = generated;
  return generated;
}

export const JWT_SECRET = getEffectiveJwtSecret();

export const AUTH_COOKIE_NAME = 'eduasist_token';
export const STAFF_AUTH_COOKIE_NAME = 'eduasist_staff_token';
export const REP_AUTH_COOKIE_NAME = 'eduasist_rep_token';
const LEGACY_AUTH_COOKIE_NAME = 'educontrol_token';

declare global {
  namespace Express {
    interface Request {
      user?: Usuario;
      representante?: Representante;
      authType?: 'staff' | 'representante';
      authToken?: string;
    }
  }
}

export const STAFF_SESSION_MS = 8 * 60 * 60 * 1000;
const parsedIdleMinutes = Number(process.env.STAFF_IDLE_TIMEOUT_MINUTES);
export const STAFF_INACTIVITY_MINUTES =
  Number.isFinite(parsedIdleMinutes) && parsedIdleMinutes >= 1 && parsedIdleMinutes <= 480
    ? parsedIdleMinutes
    : 15;
export const STAFF_INACTIVITY_TIMEOUT_MS = STAFF_INACTIVITY_MINUTES * 60 * 1000;
export const STAFF_ACTIVITY_PERSIST_THROTTLE_MS = 30 * 1000;

export const REP_SESSION_MS = 90 * 24 * 60 * 60 * 1000;
export const REP_SLIDING_REFRESH_THRESHOLD_MS = 60 * 24 * 60 * 60 * 1000;

interface StaffSessionRecord {
  userId: number;
  lastActivityAt: number;
  expiresAt: number;
  revoked?: boolean;
  revokedReason?: 'manual' | 'idle_timeout';
}

const STAFF_SESSIONS_FILE = path.join(resolveWritableDataDir(), 'staff-sessions.json');
let staffSessionsCache: Map<string, StaffSessionRecord> | null = null;
let staffSessionsMtimeMs: number | null = null;
let staffSessionsLoadPromise: Promise<Map<string, StaffSessionRecord>> | null = null;
let staffSessionsWriteQueue: Promise<void> = Promise.resolve();
let lastStaffSessionsPersistAt = 0;

function pruneExpiredStaffSessions(map: Map<string, StaffSessionRecord>, nowMs: number): boolean {
  let changed = false;
  for (const [sid, rec] of map.entries()) {
    if (rec.expiresAt <= nowMs) {
      map.delete(sid);
      changed = true;
    }
  }
  return changed;
}

async function ensureStaffSessionsLoaded(): Promise<Map<string, StaffSessionRecord>> {
  if (staffSessionsCache) {
    const cached = staffSessionsCache;
    try {
      const st = await fs.promises.stat(STAFF_SESSIONS_FILE);
      if (staffSessionsMtimeMs !== null && st.mtimeMs === staffSessionsMtimeMs) {
        return cached;
      }
      staffSessionsCache = null;
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        if (staffSessionsMtimeMs === null) {
          return cached;
        }
        staffSessionsMtimeMs = null;
        staffSessionsCache = new Map<string, StaffSessionRecord>();
        return staffSessionsCache;
      }
      return cached;
    }
  }
  if (staffSessionsLoadPromise) {
    return staffSessionsLoadPromise;
  }

  staffSessionsLoadPromise = (async () => {
    const map = new Map<string, StaffSessionRecord>();
    let loadedMtimeMs: number | null = null;
    try {
      const st = await fs.promises.stat(STAFF_SESSIONS_FILE);
      loadedMtimeMs = st.mtimeMs;
      const raw = await fs.promises.readFile(STAFF_SESSIONS_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, Partial<StaffSessionRecord>> | null;
      if (parsed && typeof parsed === 'object') {
        const nowMs = Date.now();
        for (const [sid, rec] of Object.entries(parsed)) {
          if (
            rec &&
            typeof rec.userId === 'number' &&
            typeof rec.lastActivityAt === 'number' &&
            typeof rec.expiresAt === 'number' &&
            rec.expiresAt > nowMs
          ) {
            map.set(sid, {
              userId: rec.userId,
              lastActivityAt: rec.lastActivityAt,
              expiresAt: rec.expiresAt,
              ...(rec.revoked ? { revoked: true } : {}),
              ...(rec.revokedReason === 'idle_timeout' || rec.revokedReason === 'manual'
                ? { revokedReason: rec.revokedReason }
                : {}),
            });
          }
        }
      }
    } catch {
      // Si el archivo auxiliar no existe o está corrupto, iniciar mapa limpio sin bloquear
      loadedMtimeMs = null;
    }
    staffSessionsMtimeMs = loadedMtimeMs;
    staffSessionsCache = map;
    return map;
  })();

  try {
    return await staffSessionsLoadPromise;
  } finally {
    staffSessionsLoadPromise = null;
  }
}

async function persistStaffSessionsFileNow(map: Map<string, StaffSessionRecord>): Promise<void> {
  const nowMs = Date.now();
  pruneExpiredStaffSessions(map, nowMs);
  const serialized: Record<string, StaffSessionRecord> = {};
  for (const [sid, rec] of map.entries()) {
    serialized[sid] = rec;
  }
  const json = JSON.stringify(serialized);
  staffSessionsWriteQueue = staffSessionsWriteQueue
    .catch(() => {})
    .then(async () => {
      try {
        await fs.promises.mkdir(path.dirname(STAFF_SESSIONS_FILE), { recursive: true });
        const tmpPath = `${STAFF_SESSIONS_FILE}.${process.pid}.${Date.now()}.tmp`;
        let fh: fs.promises.FileHandle | null = null;
        try {
          fh = await fs.promises.open(tmpPath, 'w', 0o600);
          await fh.writeFile(json, 'utf-8');
          await fh.sync();
          await fh.close();
          fh = null;
          await fs.promises.rename(tmpPath, STAFF_SESSIONS_FILE);
        } catch (writeErr) {
          if (fh) await fh.close().catch(() => {});
          await fs.promises.unlink(tmpPath).catch(() => {});
          throw writeErr;
        }
        try {
          const st = await fs.promises.stat(STAFF_SESSIONS_FILE);
          staffSessionsMtimeMs = st.mtimeMs;
        } catch {
          // Ignorar si no se pudo leer mtimeMs
        }
        lastStaffSessionsPersistAt = Date.now();
      } catch (err) {
        console.error('[Auth] No se pudo persistir staff-sessions.json en disco; manteniendo sesión en memoria:', err);
      }
    });
  return staffSessionsWriteQueue;
}

export function resolveStaffSessionId(decoded: Pick<AuthTokenPayload, 'userId' | 'sid' | 'iat'>): string {
  if (decoded.sid && decoded.sid.trim()) {
    return decoded.sid.trim();
  }
  return `legacy-staff-${decoded.userId}-${decoded.iat || 0}`;
}

export async function registerStaffSession(
  sid: string,
  userId: number,
  nowMs: number = Date.now()
): Promise<void> {
  try {
    const map = await ensureStaffSessionsLoaded();
    map.set(sid, {
      userId,
      lastActivityAt: nowMs,
      expiresAt: nowMs + STAFF_SESSION_MS,
    });
    await persistStaffSessionsFileNow(map);
  } catch (err) {
    console.error('[Auth] Error registrando sesión de personal en disco (continuando en memoria):', err);
  }
}

export async function revokeStaffSession(
  sid: string,
  userId?: number,
  expiresAt?: number,
  reason: 'manual' | 'idle_timeout' = 'manual'
): Promise<void> {
  try {
    const map = await ensureStaffSessionsLoaded();
    const existing = map.get(sid);
    const nowMs = Date.now();
    const effectiveExpiresAt =
      expiresAt && expiresAt > nowMs
        ? expiresAt
        : existing?.expiresAt && existing.expiresAt > nowMs
        ? existing.expiresAt
        : nowMs + STAFF_SESSION_MS;
    map.set(sid, {
      userId: userId ?? existing?.userId ?? 0,
      lastActivityAt: existing?.lastActivityAt ?? nowMs,
      expiresAt: effectiveExpiresAt,
      revoked: true,
      revokedReason: existing?.revokedReason === 'idle_timeout' ? 'idle_timeout' : reason,
    });
    await persistStaffSessionsFileNow(map);
  } catch (err) {
    console.error('[Auth] Error revocando sesión de personal en disco:', err);
  }
}

export async function validateAndTouchStaffSession(
  decoded: AuthTokenPayload & { exp?: number; iat?: number },
  nowMs: number = Date.now(),
  options?: { forcePersist?: boolean }
): Promise<{ valid: true; sid: string } | { valid: false; code: 'SESSION_IDLE_TIMEOUT' | 'TOKEN_EXPIRED_OR_INVALID' }> {
  const sid = resolveStaffSessionId(decoded);
  const map = await ensureStaffSessionsLoaded();
  const existing = map.get(sid);
  const tokenExpMs = decoded.exp ? decoded.exp * 1000 : nowMs + STAFF_SESSION_MS;

  if (existing) {
    if (existing.revoked) {
      return {
        valid: false,
        code: existing.revokedReason === 'idle_timeout' ? 'SESSION_IDLE_TIMEOUT' : 'TOKEN_EXPIRED_OR_INVALID',
      };
    }
    if (nowMs > existing.expiresAt || nowMs > tokenExpMs) {
      map.delete(sid);
      void persistStaffSessionsFileNow(map);
      return { valid: false, code: 'TOKEN_EXPIRED_OR_INVALID' };
    }
    if (nowMs - existing.lastActivityAt > STAFF_INACTIVITY_TIMEOUT_MS) {
      map.set(sid, {
        ...existing,
        revoked: true,
        revokedReason: 'idle_timeout',
        expiresAt: Math.min(existing.expiresAt, tokenExpMs),
      });
      await persistStaffSessionsFileNow(map);
      return { valid: false, code: 'SESSION_IDLE_TIMEOUT' };
    }

    existing.lastActivityAt = nowMs;
    if (options?.forcePersist || nowMs - lastStaffSessionsPersistAt >= STAFF_ACTIVITY_PERSIST_THROTTLE_MS) {
      if (options?.forcePersist) {
        await persistStaffSessionsFileNow(map);
      } else {
        void persistStaffSessionsFileNow(map);
      }
    }
    return { valid: true, sid };
  }

  // Fallback seguro para tokens emitidos antes de este despliegue o tras reinicio sin archivo previo
  const issuedAtMs = decoded.iat ? decoded.iat * 1000 : nowMs;
  if (nowMs > tokenExpMs) {
    return { valid: false, code: 'TOKEN_EXPIRED_OR_INVALID' };
  }
  if (nowMs - issuedAtMs > STAFF_INACTIVITY_TIMEOUT_MS) {
    map.set(sid, {
      userId: decoded.userId,
      lastActivityAt: issuedAtMs,
      expiresAt: tokenExpMs,
      revoked: true,
      revokedReason: 'idle_timeout',
    });
    await persistStaffSessionsFileNow(map);
    return { valid: false, code: 'SESSION_IDLE_TIMEOUT' };
  }

  map.set(sid, {
    userId: decoded.userId,
    lastActivityAt: nowMs,
    expiresAt: Math.min(tokenExpMs, issuedAtMs + STAFF_SESSION_MS),
  });
  if (options?.forcePersist || nowMs - lastStaffSessionsPersistAt >= STAFF_ACTIVITY_PERSIST_THROTTLE_MS) {
    if (options?.forcePersist) {
      await persistStaffSessionsFileNow(map);
    } else {
      void persistStaffSessionsFileNow(map);
    }
  }
  return { valid: true, sid };
}

export function generateToken(payload: AuthTokenPayload): string {
  const expiresIn = payload.type === 'representante' ? '90d' : '8h';
  const sid =
    payload.type === 'staff' ? payload.sid || crypto.randomUUID() : payload.sid;
  return jwt.sign(
    {
      userId: payload.userId,
      emailOrCedula: payload.emailOrCedula,
      rol: payload.rol,
      type: payload.type,
      ...(sid ? { sid } : {}),
    },
    getEffectiveJwtSecret(),
    { expiresIn }
  );
}

export function verifyToken(
  token: string
): (AuthTokenPayload & { exp?: number; iat?: number }) | null {
  try {
    return jwt.verify(token, getEffectiveJwtSecret()) as AuthTokenPayload & {
      exp?: number;
      iat?: number;
    };
  } catch {
    return null;
  }
}

export function shouldRefreshTokenSliding(
  decoded: { exp?: number } | null | undefined,
  thresholdMs: number = REP_SLIDING_REFRESH_THRESHOLD_MS
): boolean {
  if (!decoded?.exp) return false;
  const remainingMs = decoded.exp * 1000 - Date.now();
  return remainingMs > 0 && remainingMs < thresholdMs;
}

function buildCookieOptions(isHttps: boolean, overrides?: Partial<CookieOptions>): CookieOptions {
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    path: '/',
    ...(isHttps ? { partitioned: true } : {}),
    ...overrides,
  } as CookieOptions;
}

export function setAuthCookie(
  res: Response,
  token: string,
  maxAgeMs: number = STAFF_SESSION_MS,
  portalType?: 'staff' | 'representante'
): void {
  const req = (res as any).req as Request | undefined;
  const isHttps = req ? req.secure || req.headers['x-forwarded-proto'] === 'https' : true;
  const resolvedPortal = portalType || verifyToken(token)?.type;
  const cookieName =
    resolvedPortal === 'representante'
      ? REP_AUTH_COOKIE_NAME
      : resolvedPortal === 'staff'
      ? STAFF_AUTH_COOKIE_NAME
      : AUTH_COOKIE_NAME;

  res.cookie(cookieName, token, buildCookieOptions(isHttps, { maxAge: maxAgeMs }));
}

export function clearAuthCookie(
  res: Response,
  portalType?: 'staff' | 'representante'
): void {
  const req = (res as any).req as Request | undefined;
  const isHttps = req ? req.secure || req.headers['x-forwarded-proto'] === 'https' : true;
  const expireCookie = (name: string) => {
    res.clearCookie(name, buildCookieOptions(isHttps));
    res.cookie(name, '', buildCookieOptions(isHttps, { expires: new Date(0), maxAge: 0 }));
  };

  if (portalType === 'staff') {
    expireCookie(STAFF_AUTH_COOKIE_NAME);
    expireCookie(AUTH_COOKIE_NAME);
    expireCookie(LEGACY_AUTH_COOKIE_NAME);
    return;
  }

  if (portalType === 'representante') {
    expireCookie(REP_AUTH_COOKIE_NAME);
    expireCookie(AUTH_COOKIE_NAME);
    expireCookie(LEGACY_AUTH_COOKIE_NAME);
    return;
  }

  expireCookie(STAFF_AUTH_COOKIE_NAME);
  expireCookie(REP_AUTH_COOKIE_NAME);
  expireCookie(AUTH_COOKIE_NAME);
  expireCookie(LEGACY_AUTH_COOKIE_NAME);
}

export type TokenSource = 'bearer' | 'staff_cookie' | 'rep_cookie' | 'legacy_cookie';

export function extractTokenWithSource(
  req: Request
): { token: string; source: TokenSource } | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.substring(7).trim();
    if (bearer) {
      return { token: bearer, source: 'bearer' };
    }
  }

  const cookies = req.cookies || {};
  const preferRepCookie =
    req.path.startsWith('/portal/representante') || req.path.startsWith('/push/');

  if (preferRepCookie) {
    if (cookies[REP_AUTH_COOKIE_NAME]) {
      return { token: cookies[REP_AUTH_COOKIE_NAME], source: 'rep_cookie' };
    }
    if (cookies[STAFF_AUTH_COOKIE_NAME]) {
      return { token: cookies[STAFF_AUTH_COOKIE_NAME], source: 'staff_cookie' };
    }
  } else {
    if (cookies[STAFF_AUTH_COOKIE_NAME]) {
      return { token: cookies[STAFF_AUTH_COOKIE_NAME], source: 'staff_cookie' };
    }
    if (cookies[REP_AUTH_COOKIE_NAME]) {
      return { token: cookies[REP_AUTH_COOKIE_NAME], source: 'rep_cookie' };
    }
  }

  if (cookies[AUTH_COOKIE_NAME]) {
    return { token: cookies[AUTH_COOKIE_NAME], source: 'legacy_cookie' };
  }
  if (cookies[LEGACY_AUTH_COOKIE_NAME]) {
    return { token: cookies[LEGACY_AUTH_COOKIE_NAME], source: 'legacy_cookie' };
  }

  return null;
}

export function extractToken(req: Request): string | null {
  return extractTokenWithSource(req)?.token || null;
}

const isProdEnv = process.env.NODE_ENV === 'production';

const explicitAllowedOrigins = new Set<string>(
  [
    process.env.APP_URL,
    ...(process.env.CORS_ALLOWED_ORIGINS ? process.env.CORS_ALLOWED_ORIGINS.split(',') : []),
  ]
    .map((entry) => {
      if (!entry) return '';
      try {
        return new URL(entry.trim()).origin.toLowerCase();
      } catch {
        return '';
      }
    })
    .filter(Boolean)
);

function getRequestHostNormalized(req?: Request): string | null {
  if (!req) return null;
  const rawForwarded = req.headers['x-forwarded-host'];
  const forwarded = Array.isArray(rawForwarded) ? rawForwarded[0] : rawForwarded;
  const rawHost = (forwarded || req.headers.host || '').split(',')[0].trim().toLowerCase();
  if (!rawHost) return null;
  // Normalizar puertos por defecto (:443 / :80) para comparar con URL.origin
  return rawHost.replace(/:(443|80)$/, '');
}

function getRequestProtoNormalized(req?: Request): 'http:' | 'https:' {
  if (!req) return isProdEnv ? 'https:' : 'http:';
  const rawProto = req.headers['x-forwarded-proto'];
  const protoHeader = (Array.isArray(rawProto) ? rawProto[0] : rawProto || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (protoHeader === 'https') return 'https:';
  if (protoHeader === 'http') return 'http:';
  return req.secure ? 'https:' : 'http:';
}

export function isOriginAllowedForRequest(origin: string, req?: Request): boolean {
  let parsed: URL;
  try {
    parsed = new URL(String(origin || '').trim());
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const normalizedOrigin = parsed.origin.toLowerCase();
  if (explicitAllowedOrigins.has(normalizedOrigin)) {
    return true;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!isProdEnv && (hostname === 'localhost' || hostname === '127.0.0.1')) {
    return true;
  }

  const reqHost = getRequestHostNormalized(req);
  if (reqHost) {
    const reqProto = getRequestProtoNormalized(req);
    const parsedHostNormalized = parsed.host.toLowerCase().replace(/:(443|80)$/, '');
    if (parsedHostNormalized === reqHost) {
      if (!isProdEnv || parsed.protocol === reqProto || parsed.protocol === 'https:') {
        return true;
      }
    }
  }

  return false;
}

const MUTABLE_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Protección CSRF para peticiones mutables con sesión por cookies HttpOnly:
 * Valida Origin / Referer / Sec-Fetch-Site contra el mismo host y orígenes explícitamente configurados.
 * No interfiere con el flujo normal de login ni con clientes Bearer sin cookies cruzadas.
 */
export function verifySameOriginForCookieMutations(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (!MUTABLE_HTTP_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const hasAuthCookie = Boolean(
    req.cookies?.[STAFF_AUTH_COOKIE_NAME] ||
      req.cookies?.[REP_AUTH_COOKIE_NAME] ||
      req.cookies?.[AUTH_COOKIE_NAME] ||
      req.cookies?.[LEGACY_AUTH_COOKIE_NAME]
  );
  const authHeader = req.headers.authorization;
  const hasBearer = Boolean(authHeader && authHeader.startsWith('Bearer '));

  const rawOrigin = req.headers.origin;
  const originHeader = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;

  if (originHeader) {
    if (!isOriginAllowedForRequest(originHeader, req)) {
      res.status(403).json({
        error: 'Solicitud bloqueada por validación de origen (CSRF).',
        code: 'CSRF_ORIGIN_MISMATCH',
      });
      return;
    }
    next();
    return;
  }

  const rawReferer = req.headers.referer;
  const refererHeader = Array.isArray(rawReferer) ? rawReferer[0] : rawReferer;

  if (refererHeader) {
    let refOrigin = '';
    try {
      refOrigin = new URL(refererHeader).origin;
    } catch {
      refOrigin = '';
    }
    if (!refOrigin || !isOriginAllowedForRequest(refOrigin, req)) {
      res.status(403).json({
        error: 'Solicitud bloqueada por validación de referencia de origen (CSRF).',
        code: 'CSRF_REFERER_MISMATCH',
      });
      return;
    }
    next();
    return;
  }

  const rawFetchSite = req.headers['sec-fetch-site'];
  const fetchSite = (Array.isArray(rawFetchSite) ? rawFetchSite[0] : rawFetchSite || '')
    .trim()
    .toLowerCase();

  const rawRequestedWith = req.headers['x-requested-with'];
  const requestedWith = (Array.isArray(rawRequestedWith) ? rawRequestedWith[0] : rawRequestedWith || '')
    .trim();
  const isSwPushSubscribe =
    req.path === '/push/subscribe' &&
    requestedWith === 'EduAsist-SW' &&
    fetchSite !== 'cross-site';

  if (hasAuthCookie && !hasBearer && fetchSite !== 'same-origin' && !isSwPushSubscribe) {
    res.status(403).json({
      error: 'Solicitud rechazada: se requiere cabecera Origin/Referer válida o contexto same-origin para mutaciones con cookie.',
      code: 'CSRF_ORIGIN_REQUIRED',
    });
    return;
  }

  next();
}

/**
 * Middleware centralizado de Autenticación
 * Valida la existencia y autenticidad del JWT, comprueba activo !== false y carga la entidad en req
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const extracted = extractTokenWithSource(req);

    if (!extracted) {
      return res.status(401).json({
        error: 'No autenticado: Se requiere una sesión activa válida.',
        code: 'UNAUTHENTICATED',
      });
    }

    const { token, source } = extracted;
    const decoded = verifyToken(token);
    if (!decoded) {
      if (source === 'staff_cookie') {
        clearAuthCookie(res, 'staff');
      } else if (source === 'rep_cookie') {
        clearAuthCookie(res, 'representante');
      } else if (source === 'legacy_cookie') {
        clearAuthCookie(res);
      } else {
        const unverified = jwt.decode(token) as Partial<AuthTokenPayload> | null;
        if (unverified?.type === 'staff' || unverified?.type === 'representante') {
          clearAuthCookie(res, unverified.type);
        }
      }
      return res.status(401).json({
        error: 'Sesión inválida o expirada. Por favor, vuelva a iniciar sesión.',
        code: 'TOKEN_EXPIRED_OR_INVALID',
      });
    }

    req.authToken = token;
    req.authType = decoded.type;

    if (decoded.type === 'staff') {
      const isHeartbeat = req.path === '/auth/heartbeat' || req.originalUrl?.endsWith('/auth/heartbeat');
      const sessionCheck = await validateAndTouchStaffSession(decoded, Date.now(), {
        forcePersist: Boolean(isHeartbeat),
      });
      if (!sessionCheck.valid) {
        clearAuthCookie(res, 'staff');
        return res.status(401).json({
          error:
            sessionCheck.code === 'SESSION_IDLE_TIMEOUT'
              ? 'Sesión cerrada automáticamente por inactividad para proteger la información del plantel.'
              : 'Sesión inválida o expirada. Por favor, vuelva a iniciar sesión.',
          code: sessionCheck.code,
        });
      }

      let user = await getUserById(decoded.userId);
      if (!user && decoded.emailOrCedula) {
        user = await getUserByEmailOrCedula(decoded.emailOrCedula);
        if (user && user.activo !== false) {
          const refreshedToken = generateToken({
            userId: user.id,
            emailOrCedula: user.email,
            rol: user.rol,
            type: 'staff',
            sid: sessionCheck.sid,
          });
          setAuthCookie(res, refreshedToken, STAFF_SESSION_MS, 'staff');
        }
      }

      if (!user) {
        clearAuthCookie(res, 'staff');
        return res.status(401).json({
          error: 'Usuario no encontrado en la base de datos institucional.',
          code: 'USER_NOT_FOUND',
        });
      }

      if (user.activo === false) {
        await revokeStaffSession(sessionCheck.sid, user.id, decoded.exp ? decoded.exp * 1000 : undefined);
        clearAuthCookie(res, 'staff');
        return res.status(403).json({
          error: 'Su cuenta institucional ha sido desactivada. Contacte a la Dirección del plantel.',
          code: 'USER_INACTIVE',
        });
      }

      req.user = user;
    } else if (decoded.type === 'representante') {
      let rep = await getRepresentanteById(decoded.userId);
      let needsCookieRefresh = false;
      if (!rep && decoded.emailOrCedula) {
        const reps = await getRepresentantes();
        rep =
          reps.find(
            (r) =>
              r.cedula.trim().toLowerCase() === decoded.emailOrCedula.trim().toLowerCase() ||
              (r.email && r.email.trim().toLowerCase() === decoded.emailOrCedula.trim().toLowerCase()) ||
              (r.usuario && r.usuario.trim().toLowerCase() === decoded.emailOrCedula.trim().toLowerCase())
          ) || null;
        if (rep && rep.activo !== false) {
          needsCookieRefresh = true;
        }
      } else if (rep && rep.activo !== false && shouldRefreshTokenSliding(decoded)) {
        needsCookieRefresh = true;
      }

      if (!rep) {
        clearAuthCookie(res, 'representante');
        return res.status(401).json({
          error: 'Representante no encontrado en el registro institucional.',
          code: 'REPRESENTANTE_NOT_FOUND',
        });
      }

      if (rep.activo === false) {
        clearAuthCookie(res, 'representante');
        return res.status(403).json({
          error: 'Su cuenta de representante se encuentra inactiva. Contacte al plantel.',
          code: 'USER_INACTIVE',
        });
      }

      if (needsCookieRefresh) {
        const refreshedToken = generateToken({
          userId: rep.idRepresentante,
          emailOrCedula: rep.cedula,
          rol: 'representante',
          type: 'representante',
        });
        setAuthCookie(res, refreshedToken, REP_SESSION_MS, 'representante');
        res.setHeader('X-Eduasist-Refreshed-Token', refreshedToken);
      }

      req.representante = rep;
    } else {
      clearAuthCookie(res);
      return res.status(401).json({
        error: 'Tipo de sesión no reconocido.',
        code: 'INVALID_SESSION_TYPE',
      });
    }

    next();
  } catch (error: any) {
    console.error('Error in requireAuth middleware:', error);
    return res.status(500).json({ error: 'Error interno de autenticación de seguridad.' });
  }
}

/**
 * Middleware de Control de Acceso Basado en Roles (RBAC estricto)
 */
export function requireRole(...allowedRoles: RolUsuario[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Acceso no autenticado o exclusivo para personal institucional.',
        code: 'UNAUTHENTICATED',
      });
    }

    if (!allowedRoles.includes(req.user.rol)) {
      await logAuditEvent({
        idUsuario: req.user.id,
        emailOCedula: req.user.email,
        rol: req.user.rol,
        accion: 'INTENTO_ACCESO_DENEGADO_RBAC',
        entidad: 'API_ENDPOINT',
        idEntidad: req.originalUrl,
        ipOrigen: req.ip || req.socket.remoteAddress,
        userAgent: req.headers['user-agent'],
        detalles: {
          metodo: req.method,
          endpoint: req.originalUrl,
          rolRequerido: allowedRoles,
          rolPresente: req.user.rol,
        },
      });

      return res.status(403).json({
        error: `Acceso denegado: Esta acción requiere permisos de ${allowedRoles.join(' o ')}. Su rol actual es '${req.user.rol}'.`,
        code: 'FORBIDDEN_ROLE',
      });
    }

    next();
  };
}

export function isCoordinadorSeccional(user?: Usuario | null): boolean {
  return Boolean(user && user.rol === 'coordinador_seccional');
}

export function getCoordinadorSeccionalAnos(user?: Usuario | null): number[] {
  if (!user || user.rol !== 'coordinador_seccional' || !Array.isArray(user.anosAsignados)) {
    return [];
  }
  return Array.from(
    new Set(
      user.anosAsignados
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  );
}

export async function assertCoordinadorSeccionalAno(
  req: Request,
  res: Response,
  idAno: number | null | undefined,
  contextLabel: string
): Promise<boolean> {
  if (!req.user || req.user.rol !== 'coordinador_seccional') {
    return true;
  }
  const allowedAnos = getCoordinadorSeccionalAnos(req.user);
  const targetAno = idAno != null ? Number(idAno) : NaN;
  if (!Number.isInteger(targetAno) || !allowedAnos.includes(targetAno)) {
    await logAuditEvent({
      idUsuario: req.user.id,
      emailOCedula: req.user.email,
      rol: req.user.rol,
      accion: 'INTENTO_ACCESO_ANO_FUERA_ALCANCE',
      entidad: contextLabel,
      idEntidad: Number.isInteger(targetAno) ? targetAno : req.originalUrl,
      ipOrigen: req.ip || req.socket.remoteAddress,
      userAgent: req.headers['user-agent'],
      detalles: {
        metodo: req.method,
        endpoint: req.originalUrl,
        idAnoSolicitado: idAno ?? null,
        anosAsignados: allowedAnos,
      },
    });
    res.status(403).json({
      error:
        'Acceso denegado: Su rol de Coordinador Seccional no tiene asignado el año escolar solicitado.',
      code: 'FORBIDDEN_YEAR_SCOPE',
    });
    return false;
  }
  return true;
}

export async function assertUserAnoScope(
  req: Request,
  res: Response,
  idAno: number | null | undefined,
  contextLabel: string
): Promise<boolean> {
  if (!req.user) {
    return true;
  }
  if (req.user.rol === 'coordinador_seccional') {
    return assertCoordinadorSeccionalAno(req, res, idAno, contextLabel);
  }
  if (req.user.rol !== 'docente' && req.user.rol !== 'docente_suplente') {
    return true;
  }

  const allowedAnos = (await getUserAllowedAnosScope(req.user)) || [];
  const targetAno = idAno != null ? Number(idAno) : NaN;
  if (!Number.isInteger(targetAno) || !allowedAnos.includes(targetAno)) {
    await logAuditEvent({
      idUsuario: req.user.id,
      emailOCedula: req.user.email,
      rol: req.user.rol,
      accion: 'INTENTO_ACCESO_ANO_FUERA_ALCANCE',
      entidad: contextLabel,
      idEntidad: Number.isInteger(targetAno) ? targetAno : req.originalUrl,
      ipOrigen: req.ip || req.socket.remoteAddress,
      userAgent: req.headers['user-agent'],
      detalles: {
        metodo: req.method,
        endpoint: req.originalUrl,
        idAnoSolicitado: idAno ?? null,
        anosPermitidos: allowedAnos,
      },
    });
    res.status(403).json({
      error:
        req.user.rol === 'docente_suplente'
          ? 'Acceso denegado: No posee suplencias activas asignadas para el año escolar solicitado.'
          : 'Acceso denegado: El año escolar solicitado no forma parte de los años asignados a su usuario.',
      code: 'FORBIDDEN_YEAR_SCOPE',
    });
    return false;
  }
  return true;
}

export interface OwnershipValidationResult {
  allowed: boolean;
  reason?: string;
  suplenciaInfo?: {
    idSuplencia: number;
    idSuplente: number;
    suplenteNombre: string;
    idDocenteTitular: number;
    docenteTitularNombre: string;
    motivo?: string | null;
  };
}

/**
 * Validador estricto de propiedad para docentes titulares, docentes suplentes y coordinadores seccionales
 */
export async function validateDocenteOwnership(
  req: Request,
  idMateria: number,
  options?: { fecha?: string; studentIds?: number[] }
): Promise<OwnershipValidationResult> {
  if (!req.user) {
    return { allowed: false, reason: 'Usuario no autenticado' };
  }

  if (req.user.rol === 'director' || req.user.rol === 'coordinador') {
    return { allowed: true };
  }

  if (req.user.rol === 'coordinador_seccional') {
    const allowedAnos = getCoordinadorSeccionalAnos(req.user);
    const materia = await getMateriaById(idMateria);
    if (!materia || !allowedAnos.includes(materia.idAno)) {
      await logAuditEvent({
        idUsuario: req.user.id,
        emailOCedula: req.user.email,
        rol: req.user.rol,
        accion: 'INTENTO_ACCESO_ANO_FUERA_ALCANCE',
        entidad: 'materias',
        idEntidad: idMateria,
        ipOrigen: req.ip || req.socket.remoteAddress,
        userAgent: req.headers['user-agent'],
        detalles: {
          idMateria,
          idAnoMateria: materia?.idAno ?? null,
          anosAsignados: allowedAnos,
        },
      });
      return {
        allowed: false,
        reason: 'Acceso denegado: La materia seleccionada pertenece a un año escolar fuera de su coordinación seccional.',
      };
    }

    if (options?.studentIds && options.studentIds.length > 0) {
      const estudiantes = await getEstudiantes({}, false);
      const estMap = new Map(estudiantes.map((e) => [e.idEstudiante, e]));
      const outOfScope = options.studentIds.some((idEst) => {
        const est = estMap.get(Number(idEst));
        return !est || est.idAnoActual == null || !allowedAnos.includes(est.idAnoActual);
      });
      if (outOfScope) {
        return {
          allowed: false,
          reason:
            'Acceso denegado: Uno o más estudiantes seleccionados no pertenecen a sus años escolares asignados.',
        };
      }
    }

    return { allowed: true };
  }

  if (req.user.rol === 'docente') {
    const isAssigned = await isDocenteAssignedToMateria(req.user.id, idMateria);
    if (!isAssigned) {
      await logAuditEvent({
        idUsuario: req.user.id,
        emailOCedula: req.user.email,
        rol: req.user.rol,
        accion: 'INTENTO_MODIFICACION_MATERIA_NO_ASIGNADA',
        entidad: 'docente_materias',
        idEntidad: idMateria,
        ipOrigen: req.ip || req.socket.remoteAddress,
        userAgent: req.headers['user-agent'],
        detalles: {
          idDocente: req.user.id,
          idMateria,
          alerta: 'El docente intentó registrar o alterar asistencia de una asignatura no asignada.',
        },
      });
      return {
        allowed: false,
        reason: `Acceso denegado: El docente no tiene asignada la materia ID ${idMateria} en el sistema institucional.`,
      };
    }

    const materia = await getMateriaById(idMateria);
    if (!materia) {
      return {
        allowed: false,
        reason: 'La asignatura seleccionada no existe en el sistema.',
      };
    }

    const allowedAnos = await getUserAllowedAnosScope(req.user);
    if (allowedAnos !== undefined && !allowedAnos.includes(materia.idAno)) {
      await logAuditEvent({
        idUsuario: req.user.id,
        emailOCedula: req.user.email,
        rol: req.user.rol,
        accion: 'INTENTO_ACCESO_ANO_FUERA_ALCANCE',
        entidad: 'materias',
        idEntidad: idMateria,
        ipOrigen: req.ip || req.socket.remoteAddress,
        userAgent: req.headers['user-agent'],
        detalles: {
          idDocente: req.user.id,
          idMateria,
          idAnoMateria: materia.idAno,
          anosPermitidos: allowedAnos,
        },
      });
      return {
        allowed: false,
        reason:
          'Acceso denegado: La asignatura seleccionada pertenece a un año escolar fuera de sus años asignados.',
      };
    }

    if (options?.studentIds && options.studentIds.length > 0) {
      const estudiantes = await getEstudiantes({}, false);
      const estMap = new Map(estudiantes.map((e) => [e.idEstudiante, e]));
      const invalidStudent = options.studentIds.some((idEst) => {
        const est = estMap.get(Number(idEst));
        return !est || est.estadoAcademico !== 'ACTIVO' || est.idAnoActual !== materia.idAno;
      });
      if (invalidStudent) {
        return {
          allowed: false,
          reason:
            'Acceso denegado: Uno o más estudiantes seleccionados no están activos o no pertenecen al año escolar de la materia.',
        };
      }
    }

    return { allowed: true };
  }

  if (req.user.rol === 'docente_suplente') {
    const activeSups = await getActiveSuplenciasForUser(
      req.user.id,
      options?.fecha,
      Number(idMateria)
    );
    if (activeSups.length === 0) {
      await logAuditEvent({
        idUsuario: req.user.id,
        emailOCedula: req.user.email,
        rol: req.user.rol,
        accion: 'INTENTO_MODIFICACION_SUPLENCIA_NO_AUTORIZADA',
        entidad: 'suplencias_docentes',
        idEntidad: idMateria,
        ipOrigen: req.ip || req.socket.remoteAddress,
        userAgent: req.headers['user-agent'],
        detalles: {
          idSuplente: req.user.id,
          idMateria,
          fecha: options?.fecha ?? null,
          alerta: 'El docente suplente intentó registrar asistencia sin suplencia activa o vigente.',
        },
      });
      return {
        allowed: false,
        reason:
          'Acceso denegado: No posee una suplencia activa y vigente asignada para esta materia en la fecha indicada.',
      };
    }

    let matchedSup = activeSups[0];
    if (options?.studentIds && options.studentIds.length > 0) {
      const estudiantes = await getEstudiantes({}, false);
      const estMap = new Map(estudiantes.map((e) => [e.idEstudiante, e]));
      for (const rawEstId of options.studentIds) {
        const est = estMap.get(Number(rawEstId));
        const coveringSup =
          est && est.estadoAcademico === 'ACTIVO'
            ? activeSups.find((s) => {
                const secOk = s.idSeccion == null || s.idSeccion === est.idSeccion;
                if (!secOk) return false;
                if (s.materiasTitularResumen && s.materiasTitularResumen.length > 0) {
                  return s.materiasTitularResumen.some(
                    (m) => m.idMateria === Number(idMateria) && m.idAno === est.idAnoActual
                  );
                }
                return s.idAno === est.idAnoActual;
              })
            : undefined;
        if (!coveringSup) {
          await logAuditEvent({
            idUsuario: req.user.id,
            emailOCedula: req.user.email,
            rol: req.user.rol,
            accion: 'INTENTO_MODIFICACION_SUPLENCIA_NO_AUTORIZADA',
            entidad: 'suplencias_docentes',
            idEntidad: idMateria,
            ipOrigen: req.ip || req.socket.remoteAddress,
            userAgent: req.headers['user-agent'],
            detalles: {
              idSuplente: req.user.id,
              idMateria,
              idEstudianteFueraAlcance: rawEstId,
              fecha: options?.fecha ?? null,
            },
          });
          return {
            allowed: false,
            reason:
              'Acceso denegado: Uno o más estudiantes no pertenecen al año escolar y sección asignados a su suplencia.',
          };
        }
        matchedSup = coveringSup;
      }
    }

    const suplenteNombre = `${req.user.nombre} ${req.user.apellidos || ''}`.trim();
    const docenteTitularNombre =
      `${matchedSup.titularNombre || ''} ${matchedSup.titularApellidos || ''}`.trim() ||
      `Docente #${matchedSup.idDocenteTitular}`;

    return {
      allowed: true,
      suplenciaInfo: {
        idSuplencia: matchedSup.idSuplencia,
        idSuplente: req.user.id,
        suplenteNombre,
        idDocenteTitular: matchedSup.idDocenteTitular,
        docenteTitularNombre,
        motivo: matchedSup.motivo ?? null,
      },
    };
  }

  return { allowed: false, reason: 'Rol no autorizado para gestionar actividades académicas' };
}
