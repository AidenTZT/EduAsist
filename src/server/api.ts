import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import * as db from './localDb.ts';
import {
  generateToken,
  verifyToken,
  setAuthCookie,
  clearAuthCookie,
  extractToken,
  extractTokenWithSource,
  requireAuth,
  requireRole,
  validateDocenteOwnership,
  verifySameOriginForCookieMutations,
  isCoordinadorSeccional,
  getCoordinadorSeccionalAnos,
  assertCoordinadorSeccionalAno,
  assertUserAnoScope,
  STAFF_SESSION_MS,
  STAFF_INACTIVITY_TIMEOUT_MS,
  REP_SESSION_MS,
  shouldRefreshTokenSliding,
  registerStaffSession,
  validateAndTouchStaffSession,
  revokeStaffSession,
  resolveStaffSessionId,
  hasConfiguredEnvJwtSecret,
} from './auth.ts';
import {
  validateBody,
  validateQuery,
  validatePositiveIntParam,
  loginCredentialsSchema,
  createStaffUserSchema,
  updateStaffUserSchema,
  createRepresentanteSchema,
  updateRepresentanteSchema,
  updateRepresentanteCredencialesSchema,
  asistenciaBatchSchema,
  updateAsistenciaJustificacionSchema,
  attendanceHistoryQuerySchema,
  auditLogsQuerySchema,
  createHorarioSchema,
  recesoSchema,
  entradaSchema,
  updateEntradaSchema,
  salidaSchema,
  updateSalidaSchema,
  createLapsoSchema,
  updateLapsoSchema,
  activateLapsoSchema,
  pushSubscriptionSchema,
  pushRotateSchema,
  pushUnsubscribeSchema,
  pushTestSchema,
  updateHorariosConfigSchema,
  triggerMilestonePushSchema,
  entradaInstitucionalTriggerSchema,
  promoverEstudiantesSchema,
  createDiaNoLaborableSchema,
  verificarFechaQuerySchema,
  testPushLoadSchema,
  updateEstudianteSchema,
  cierreAnioEscolarSchema,
  limpiarAntiguosSchema,
  resumenesAsistenciaQuerySchema,
  restoreBackupSchema,
  resetDatabaseSchema,
  backupLogsQuerySchema,
  backupLogIdParamSchema,
  configuracionEntrySchema,
  updateRecesoSchema,
  createAnoSchema,
  updateAnoSchema,
  createSeccionSchema,
  updateSeccionSchema,
  createMateriaSchema,
  updateMateriaSchema,
  assignDocenteMateriaSchema,
  assignDocenteMateriasBatchSchema,
  replaceDocenteMateriasSchema,
  createEstudianteSchema,
  asistenciaQuerySchema,
  validateHorarioConflictSchema,
  suggestSlotsSchema,
  updateHorarioSchema,
  usersQuerySchema,
  soloActivosQuerySchema,
  lapsosQuerySchema,
  idAnoOptionalQuerySchema,
  docenteMateriasQuerySchema,
  estudiantesQuerySchema,
  horariosQuerySchema,
  notificacionesQuerySchema,
  createSuplenciaSchema,
  updateSuplenciaSchema,
  suplenciasQuerySchema,
  horaLibreNotificationSchema,
  updateTelegramConfigSchema,
  telegramBroadcastSchema,
} from './validation.ts';
import type { EstadoAsistencia, RolUsuario } from '../types.ts';
import {
  getVapidPublicKey,
  getVapidPublicKeyFingerprint,
  warnProductionPushPersistenceConfig,
  dispatchAttendancePushNotificationsDirect,
  buildAttendanceNotificationDetails,
  dispatchHoraLibrePushNotificationsDirect,
  sendTestPushToSubscriptions,
  testPushLoad,
  runBoundedPushDispatch,
  hasConfiguredEnvVapidKeys,
} from './pushService.ts';
import {
  getSchoolClockInTimezone,
  triggerMilestonePush,
  enqueueManualMilestonePush,
  startInstitutionalMilestoneScheduler,
  maybeTriggerMilestoneCheckFromTraffic,
  recordEntradaInboxNotifications,
  executeEntradaPushNotification,
  recordSalidaInboxNotifications,
  executeSalidaPushNotification,
} from './scheduleNotifier.ts';
import {
  SCHOOL_TIMEZONE,
  formatDateTimeCaracas,
  formatSchoolWallTime12h,
  getLocalNowTimeHHMMSS,
  getLocalTodayDateString,
} from '../lib/utils.ts';
import {
  getTelegramChannelConfigStatus,
  updateTelegramChannelConfig,
  announceAttendancePassToTelegram,
  announceHoraLibreToTelegram,
  announceEntradaRuleToTelegram,
  announceSalidaRuleToTelegram,
  announceNonWorkingDayToTelegram,
  sendTelegramTestAnnouncement,
  sendTelegramCustomBroadcast,
  hasConfiguredEnvTelegramCreds,
} from './telegramChannelService.ts';

export { startInstitutionalMilestoneScheduler, warnProductionPushPersistenceConfig };

export const apiRouter = express.Router();
export const schoolApp = express();

const standardJsonParser = express.json({ limit: '1mb' });
const restoreJsonParser = express.json({ limit: '50mb' });

schoolApp.set('trust proxy', 1);
schoolApp.use(cookieParser());
schoolApp.use(verifySameOriginForCookieMutations);
schoolApp.use((req, res, next) => {
  if (req.path === '/backup/restore' && req.method === 'POST') {
    return restoreJsonParser(req, res, next);
  }
  return standardJsonParser(req, res, next);
});
schoolApp.use(express.urlencoded({ extended: true, limit: '1mb' }));
schoolApp.use((err: any, _req: Request, res: Response, next: express.NextFunction) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    res.status(413).json({
      error: 'La carga útil enviada excede el tamaño máximo permitido.',
      code: 'PAYLOAD_TOO_LARGE',
    });
    return;
  }
  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({
      error: 'Cuerpo JSON malformado.',
      code: 'INVALID_JSON',
    });
    return;
  }
  next(err);
});
schoolApp.use((_req, _res, next) => {
  maybeTriggerMilestoneCheckFromTraffic();
  next();
});
schoolApp.use(apiRouter);

function getAuditAuthorFromReq(req: Request) {
  if (req.authType === 'staff' && req.user) {
    return {
      idUsuario: req.user.id,
      emailOCedula: req.user.email,
      rol: req.user.rol,
      ipOrigen: req.ip || req.socket.remoteAddress || null,
      userAgent: req.headers['user-agent'] || null,
    };
  }
  if (req.authType === 'representante' && req.representante) {
    return {
      idUsuario: req.representante.idRepresentante,
      emailOCedula: req.representante.email || req.representante.cedula,
      rol: 'representante',
      ipOrigen: req.ip || req.socket.remoteAddress || null,
      userAgent: req.headers['user-agent'] || null,
    };
  }
  return {
    idUsuario: null,
    emailOCedula: null,
    rol: null,
    ipOrigen: req.ip || req.socket.remoteAddress || null,
    userAgent: req.headers['user-agent'] || null,
  };
}

async function resolveAllowedAnosScope(req: Request): Promise<number[] | undefined> {
  if (req.authType !== 'staff' || !req.user) {
    return undefined;
  }
  return db.getUserAllowedAnosScope(req.user);
}

function requireStaffSession(req: Request, res: Response, next: express.NextFunction): void {
  if (req.authType !== 'staff' || !req.user) {
    res.status(403).json({
      error: 'Acceso denegado: este recurso es exclusivo para el personal institucional.',
      code: 'STAFF_ONLY_RESOURCE',
    });
    return;
  }
  next();
}

function sendInternalError(
  res: Response,
  context: string,
  err: unknown,
  fallbackMessage: string = 'Error interno del servidor al procesar la solicitud.'
): void {
  console.error(`[API Error] ${context}:`, err);
  res.status(500).json({
    error: fallbackMessage,
    code: 'INTERNAL_SERVER_ERROR',
  });
}

// Rate limiter estricto contra fuerza bruta en login
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiados intentos de inicio de sesión. Por seguridad, espere unos minutos antes de reintentar.',
      code: 'RATE_LIMITED',
    });
  },
});

const pushRotateRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Demasiadas solicitudes de rotación de suscripción push.',
      code: 'RATE_LIMITED',
    });
  },
});

const loadTestRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: 'Límite de pruebas de carga alcanzado. Espere unos minutos antes de reintentar.',
      code: 'RATE_LIMITED',
    });
  },
});

// ---------------------------------------------------------------------------
// 0. HEALTH & AUTENTICACIÓN LOCAL POR BASE DE DATOS
// ---------------------------------------------------------------------------
apiRouter.get('/health', (_req: Request, res: Response) => {
  const nowIso = new Date().toISOString();
  res.json({
    status: 'ok',
    timestamp: nowIso,
    timezone: SCHOOL_TIMEZONE,
    schoolDate: getLocalTodayDateString(),
    schoolTime: getLocalNowTimeHHMMSS(),
    caracasTime: formatDateTimeCaracas(nowIso),
    service: 'EduAsist - Autenticación Local BD (Bcrypt + JWT) & Web Push',
    security: {
      localDatabaseAuth: true,
      bcryptPasswordHashing: true,
      httpOnlyJwtCookie: true,
      rbacEnforced: true,
      webPushActive: true,
    },
  });
});

apiRouter.post(
  '/auth/login',
  loginRateLimiter,
  validateBody(loginCredentialsSchema),
  async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, any>;
      const identifier = String(
        body.usuario ||
          body.identificador ||
          body.emailOrCedula ||
          body.cedulaOrEmail ||
          body.email ||
          body.cedula ||
          ''
      ).trim();
      const password = String(body.password || '');
      const preferredPortal = body.preferredPortal as 'staff' | 'representante' | undefined;

      const attempt = await db.authenticateCredentials(identifier, password, preferredPortal);

      if (!attempt.ok) {
        const accion =
          attempt.code === 'PORTAL_MISMATCH'
            ? 'LOGIN_RECHAZADO_PORTAL_INCORRECTO'
            : attempt.code === 'USER_INACTIVE'
            ? 'LOGIN_RECHAZADO_INACTIVO'
            : 'LOGIN_FALLIDO';

        void db
          .logAuditEvent({
            emailOCedula: identifier,
            accion,
            entidad: 'auth',
            ipOrigen: req.ip || req.socket.remoteAddress || null,
            userAgent: req.headers['user-agent'] || null,
            detalles: { motivo: attempt.code, preferredPortal },
          })
          .catch((auditErr) => {
            console.warn('[Auth] Advertencia registrando auditoría de rechazo de login:', auditErr);
          });
        const status =
          attempt.code === 'USER_INACTIVE' || attempt.code === 'PORTAL_MISMATCH' ? 403 : 401;
        return res.status(status).json({
          error: attempt.error,
          code: attempt.code,
        });
      }

      // Doble verificación de separación de portales en el controlador HTTP
      if (preferredPortal && attempt.type !== preferredPortal) {
        void db
          .logAuditEvent({
            emailOCedula: identifier,
            accion: 'LOGIN_RECHAZADO_PORTAL_INCORRECTO',
            entidad: 'auth',
            ipOrigen: req.ip || req.socket.remoteAddress || null,
            userAgent: req.headers['user-agent'] || null,
            detalles: { motivo: 'PORTAL_MISMATCH', preferredPortal, resolvedType: attempt.type },
          })
          .catch((auditErr) => {
            console.warn('[Auth] Advertencia registrando auditoría de portal incorrecto:', auditErr);
          });
        return res.status(403).json({
          error:
            preferredPortal === 'staff'
              ? 'Las cuentas de representantes deben ingresar exclusivamente a través del Portal de Representantes.'
              : 'Las cuentas del personal institucional deben ingresar exclusivamente a través del Panel Institucional.',
          code: 'PORTAL_MISMATCH',
        });
      }

      if (attempt.type === 'staff') {
        const sid = crypto.randomUUID();
        try {
          await registerStaffSession(sid, attempt.user.id);
        } catch (sessionErr) {
          console.error(
            '[Auth] Error registrando sesión de personal en archivo auxiliar (continuando):',
            sessionErr
          );
        }
        const token = generateToken({
          userId: attempt.user.id,
          emailOrCedula: attempt.user.email,
          rol: attempt.user.rol,
          type: 'staff',
          sid,
        });
        setAuthCookie(res, token, STAFF_SESSION_MS, 'staff');

        try {
          await db.logAuditEvent({
            idUsuario: attempt.user.id,
            emailOCedula: attempt.user.email,
            rol: attempt.user.rol,
            accion: 'LOGIN_EXITOSO_PERSONAL',
            entidad: 'users',
            idEntidad: attempt.user.id,
            ipOrigen: req.ip || req.socket.remoteAddress || null,
            userAgent: req.headers['user-agent'] || null,
            detalles: {
              rol: attempt.user.rol,
              cargo: attempt.user.cargo,
              nombreCompleto: `${attempt.user.nombre} ${attempt.user.apellidos}`,
              metodo: 'Credenciales Locales BD (Bcrypt + JWT)',
            },
          });
        } catch (auditErr) {
          console.error('[Auth] Error registrando auditoría de login personal (no bloqueante):', auditErr);
        }

        return res.json({
          authenticated: true,
          type: 'staff',
          redirectPortal: 'staff',
          token,
          idleTimeoutMs: STAFF_INACTIVITY_TIMEOUT_MS,
          maxSessionMs: STAFF_SESSION_MS,
          user: attempt.user,
        });
      }

      // Representante
      const token = generateToken({
        userId: attempt.representante.idRepresentante,
        emailOrCedula: attempt.representante.cedula,
        rol: 'representante',
        type: 'representante',
      });
      setAuthCookie(res, token, REP_SESSION_MS, 'representante');

      try {
        await db.logAuditEvent({
          idUsuario: attempt.representante.idRepresentante,
          emailOCedula: attempt.representante.email || attempt.representante.cedula,
          rol: 'representante',
          accion: 'LOGIN_EXITOSO_REPRESENTANTE',
          entidad: 'representantes',
          idEntidad: attempt.representante.idRepresentante,
          ipOrigen: req.ip || req.socket.remoteAddress || null,
          userAgent: req.headers['user-agent'] || null,
          detalles: {
            nombre: `${attempt.representante.nombres} ${attempt.representante.apellidos}`,
            metodo: 'Credenciales Locales BD (Bcrypt + JWT)',
          },
        });
      } catch (auditErr) {
        console.error(
          '[Auth] Error registrando auditoría de login representante (no bloqueante):',
          auditErr
        );
      }

      return res.json({
        authenticated: true,
        type: 'representante',
        redirectPortal: 'representante',
        token,
        representante: attempt.representante,
      });
    } catch (error: any) {
      console.error(
        `[Auth] Error crítico en POST /api/auth/login (dataDir="${db.resolveWritableDataDir()}"):`,
        error?.code || '',
        error?.message || error
      );
      const isStorageError = ['EACCES', 'EROFS', 'ENOENT', 'ENOSPC', 'EPERM'].includes(
        String(error?.code || '')
      );
      return res.status(isStorageError ? 503 : 500).json({
        error: isStorageError
          ? 'El almacenamiento de datos del servidor no está disponible temporalmente. Contacte al administrador.'
          : 'Error interno al procesar el inicio de sesión.',
        ...(isStorageError ? { code: 'STORAGE_UNAVAILABLE' } : {}),
      });
    }
  }
);

apiRouter.get('/auth/me', async (req: Request, res: Response) => {
  try {
    const extracted = extractTokenWithSource(req);
    const token = extracted?.token;
    const source = extracted?.source;
    const sourcePortal: 'staff' | 'representante' | undefined =
      source === 'staff_cookie'
        ? 'staff'
        : source === 'rep_cookie'
        ? 'representante'
        : undefined;
    if (!token) {
      return res.json({ authenticated: false });
    }

    const decoded = verifyToken(token);
    if (!decoded) {
      if (sourcePortal) clearAuthCookie(res, sourcePortal);
      return res.json({ authenticated: false });
    }

    if (decoded.type === 'staff') {
      const sessionCheck = await validateAndTouchStaffSession(decoded);
      if (!sessionCheck.valid) {
        clearAuthCookie(res, 'staff');
        return res.json({
          authenticated: false,
          code: sessionCheck.code,
          error:
            sessionCheck.code === 'SESSION_IDLE_TIMEOUT'
              ? 'Sesión cerrada automáticamente por inactividad para proteger la información del plantel.'
              : undefined,
        });
      }

      const user =
        (await db.getUserById(decoded.userId)) ||
        (decoded.emailOrCedula ? await db.getUserByEmailOrCedula(decoded.emailOrCedula) : null);
      if (!user || user.activo === false) {
        await revokeStaffSession(
          sessionCheck.sid,
          decoded.userId,
          decoded.exp ? decoded.exp * 1000 : undefined
        );
        clearAuthCookie(res, 'staff');
        return res.json({ authenticated: false });
      }
      return res.json({
        authenticated: true,
        type: 'staff',
        redirectPortal: 'staff',
        idleTimeoutMs: STAFF_INACTIVITY_TIMEOUT_MS,
        maxSessionMs: STAFF_SESSION_MS,
        user,
      });
    }

    if (decoded.type === 'representante') {
      const rep = await db.getRepresentanteById(decoded.userId);
      if (!rep || rep.activo === false) {
        clearAuthCookie(res, 'representante');
        return res.json({ authenticated: false });
      }
      let refreshedToken: string | undefined;
      if (shouldRefreshTokenSliding(decoded)) {
        refreshedToken = generateToken({
          userId: rep.idRepresentante,
          emailOrCedula: rep.cedula,
          rol: 'representante',
          type: 'representante',
        });
        setAuthCookie(res, refreshedToken, REP_SESSION_MS, 'representante');
        res.setHeader('X-Eduasist-Refreshed-Token', refreshedToken);
      }
      return res.json({
        authenticated: true,
        type: 'representante',
        redirectPortal: 'representante',
        ...(refreshedToken ? { token: refreshedToken } : {}),
        representante: rep,
      });
    }

    if (sourcePortal) clearAuthCookie(res, sourcePortal);
    return res.json({ authenticated: false });
  } catch (error) {
    console.error('Error in GET /api/auth/me:', error);
    return res.json({ authenticated: false });
  }
});

apiRouter.post('/auth/heartbeat', requireAuth, requireStaffSession, (_req: Request, res: Response) => {
  return res.json({
    ok: true,
    idleTimeoutMs: STAFF_INACTIVITY_TIMEOUT_MS,
    maxSessionMs: STAFF_SESSION_MS,
    serverTime: Date.now(),
  });
});

apiRouter.post('/auth/logout', async (req: Request, res: Response) => {
  const requestedPortal =
    req.body?.portalType === 'staff' || req.body?.portalType === 'representante'
      ? (req.body.portalType as 'staff' | 'representante')
      : undefined;
  let resolvedPortal: 'staff' | 'representante' | undefined = requestedPortal;
  try {
    const extracted = extractTokenWithSource(req);
    const token = extracted?.token;
    const source = extracted?.source;
    if (!resolvedPortal) {
      if (source === 'staff_cookie') resolvedPortal = 'staff';
      else if (source === 'rep_cookie') resolvedPortal = 'representante';
    }
    if (token) {
      const decoded = verifyToken(token);
      if (decoded) {
        if (!resolvedPortal && (decoded.type === 'staff' || decoded.type === 'representante')) {
          resolvedPortal = decoded.type;
        }
        if (decoded.type === 'staff') {
          await revokeStaffSession(
            resolveStaffSessionId(decoded),
            decoded.userId,
            decoded.exp ? decoded.exp * 1000 : undefined,
            req.body?.reason === 'idle_timeout' ? 'idle_timeout' : 'manual'
          );
        }
        await db.logAuditEvent({
          idUsuario: decoded.userId,
          emailOCedula: decoded.emailOrCedula,
          rol: decoded.rol || decoded.type,
          accion: req.body?.reason === 'idle_timeout' ? 'LOGOUT_INACTIVIDAD' : 'LOGOUT_SESION',
          entidad: 'session',
          ipOrigen: req.ip || req.socket.remoteAddress || null,
          userAgent: req.headers['user-agent'] || null,
          detalles: req.body?.reason ? { motivo: String(req.body.reason) } : undefined,
        });
      }
    }
    clearAuthCookie(res, resolvedPortal);
    return res.json({ success: true });
  } catch {
    clearAuthCookie(res, resolvedPortal);
    return res.json({ success: true });
  }
});

// ---------------------------------------------------------------------------
// 1. CONFIGURACIÓN INSTITUCIONAL & RECESOS
// ---------------------------------------------------------------------------
apiRouter.get('/configuracion', requireAuth, requireStaffSession, async (_req: Request, res: Response) => {
  try {
    res.json(await db.getConfiguracion());
  } catch (e: any) {
    sendInternalError(res, 'GET /configuracion', e, 'No se pudo obtener la configuración institucional.');
  }
});

apiRouter.put(
  '/configuracion',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(configuracionEntrySchema),
  async (req: Request, res: Response) => {
    try {
      const { clave, valor, descripcion } = req.body;
      const updated = await db.setConfiguracion(clave, valor, descripcion ?? undefined);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'CONFIGURACION_INSTITUCIONAL_MODIFICADA',
        entidad: 'configuracion_institucional',
        idEntidad: clave,
        detalles: { clave, valor, descripcion },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/configuracion/horarios',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(updateHorariosConfigSchema),
  async (req: Request, res: Response) => {
    try {
      const updated = await db.updateHorariosConfiguracion(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'CONFIGURACION_HORARIOS_MODIFICADA',
        entidad: 'configuracion_institucional',
        idEntidad: 'horarios',
        detalles: req.body,
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/recesos',
  requireAuth,
  validateQuery(soloActivosQuerySchema),
  async (_req: Request, res: Response) => {
    try {
      const { soloActivos } = res.locals.validatedQuery as { soloActivos: boolean };
      res.json(await db.getRecesos(soloActivos));
    } catch (e: any) {
      sendInternalError(res, 'GET /recesos', e, 'Error al consultar los recesos institucionales.');
    }
  }
);

apiRouter.post(
  '/recesos',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(recesoSchema),
  async (req: Request, res: Response) => {
    try {
      const created = await db.createReceso(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'RECESO_CREADO',
        entidad: 'recesos_institucionales',
        idEntidad: created.idReceso,
        detalles: req.body,
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/recesos/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'receso'),
  validateBody(updateRecesoSchema),
  async (req: Request, res: Response) => {
    try {
      const idReceso = res.locals.validatedParams.id as number;
      const updated = await db.updateReceso(idReceso, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'RECESO_ACTUALIZADO',
        entidad: 'recesos_institucionales',
        idEntidad: idReceso,
        detalles: req.body,
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.patch(
  '/recesos/:id/toggle',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'receso'),
  async (req: Request, res: Response) => {
    try {
      const idReceso = res.locals.validatedParams.id as number;
      const updated = await db.toggleReceso(idReceso);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'RECESO_ESTADO_ALTERNADO',
        entidad: 'recesos_institucionales',
        idEntidad: idReceso,
        detalles: { idReceso, nuevoEstado: updated.activo },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/recesos/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'receso'),
  async (req: Request, res: Response) => {
    try {
      const idReceso = res.locals.validatedParams.id as number;
      await db.deleteReceso(idReceso);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'RECESO_ELIMINADO',
        entidad: 'recesos_institucionales',
        idEntidad: idReceso,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 1.0 HORA DE ENTRADA INSTITUCIONAL & DESPACHO PUSH
// ---------------------------------------------------------------------------

apiRouter.get(
  '/entradas',
  requireAuth,
  validateQuery(soloActivosQuerySchema),
  async (_req: Request, res: Response) => {
    try {
      const { soloActivos } = res.locals.validatedQuery as { soloActivos: boolean };
      res.json(await db.getEntradas(soloActivos));
    } catch (e: any) {
      sendInternalError(res, 'GET /entradas', e, 'Error al consultar las horas de entrada institucionales.');
    }
  }
);

apiRouter.post(
  '/entradas',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(entradaSchema),
  async (req: Request, res: Response) => {
    try {
      const created = await db.createEntrada(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ENTRADA_CREADA',
        entidad: 'entradas_institucionales',
        idEntidad: created.idEntrada,
        detalles: req.body,
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/entradas/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de entrada'),
  validateBody(updateEntradaSchema),
  async (req: Request, res: Response) => {
    try {
      const idEntrada = res.locals.validatedParams.id as number;
      const updated = await db.updateEntrada(idEntrada, req.body || {});
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ENTRADA_ACTUALIZADA',
        entidad: 'entradas_institucionales',
        idEntidad: idEntrada,
        detalles: req.body,
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.patch(
  '/entradas/:id/toggle',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de entrada'),
  async (req: Request, res: Response) => {
    try {
      const idEntrada = res.locals.validatedParams.id as number;
      const updated = await db.toggleEntrada(idEntrada);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ENTRADA_ESTADO_ALTERNADO',
        entidad: 'entradas_institucionales',
        idEntidad: idEntrada,
        detalles: { idEntrada, nuevoEstado: updated.activo },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/entradas/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de entrada'),
  async (req: Request, res: Response) => {
    try {
      const idEntrada = res.locals.validatedParams.id as number;
      await db.deleteEntrada(idEntrada);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ENTRADA_ELIMINADA',
        entidad: 'entradas_institucionales',
        idEntidad: idEntrada,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/entradas/:id/notificar',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de entrada'),
  async (req: Request, res: Response) => {
    try {
      const idEntrada = res.locals.validatedParams.id as number;
      if (
        !(await ensureActiveLapsoOrBlock(req, res, {
          entidad: 'entradas_institucionales',
          idEntidad: idEntrada,
          message: db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR,
          operacion: 'notificar_entrada_manual',
        }))
      ) {
        return;
      }

      const clock = getSchoolClockInTimezone();
      const author = getAuditAuthorFromReq(req);
      const payload = await db.getEntradasPushDispatchPayload(idEntrada);

      await recordEntradaInboxNotifications(payload, clock);

      const formatTgNote = (tg?: { ok?: boolean; skipped?: boolean; reason?: string; error?: string }) =>
        tg?.ok
          ? ' Telegram: publicado.'
          : tg?.skipped
          ? tg.reason === 'EVENT_DISABLED'
            ? ' Telegram: omitido (evento desactivado).'
            : tg.reason === 'TELEGRAM_DISABLED'
            ? ' Telegram: omitido (canal desactivado).'
            : ' Telegram: omitido (sin configurar).'
          : tg?.error
          ? ` Telegram: error (${tg.error}).`
          : '';

      if (payload.subscriptions.length === 0 || payload.targets.length === 0) {
        await db.markEntradaNotified(payload.entrada.idEntrada, clock.dateYmd, clock.timeHHMM);
        const telegram = await announceEntradaRuleToTelegram({
          institutionId: payload.institutionId,
          institutionName: payload.institutionName,
          nombreInstitucion: payload.nombreInstitucion,
          nombreEntrada: payload.entrada.nombre,
          horaEntrada: payload.entrada.horaEntrada,
          alcanceNombre: payload.entrada.nombreNivel || 'Toda la institución',
          fecha: clock.dateYmd,
          motivo: 'manual',
        }).catch((err: any) => ({
          ok: false,
          error: err?.message || 'Error inesperado comunicando con Telegram.',
        }));
        return res.json({
          success: true,
          queued: false,
          entrada: {
            ...payload.entrada,
            ultimaNotificacionFecha: clock.dateYmd,
            ultimaNotificacionHora: clock.timeHHMM,
          },
          sent: 0,
          failed: 0,
          totalDispositivos: 0,
          totalRepresentantes: payload.targets.length,
          expiredRemoved: 0,
          telegram,
          mensaje: `Hora de entrada (${formatSchoolWallTime12h(payload.entrada.horaEntrada)}) registrada en el portal de representantes. No hay dispositivos suscritos a push para este alcance.${formatTgNote(telegram)}`,
        });
      }

      await db.markEntradaNotified(payload.entrada.idEntrada, clock.dateYmd, clock.timeHHMM, 'manual');
      const dispatch = await runBoundedPushDispatch(`entrada_manual_${idEntrada}`, 12_000, async () => {
        const result = await executeEntradaPushNotification(
          idEntrada,
          'manual',
          clock,
          author,
          payload,
          true
        );
        await db.logAuditEvent({
          ...author,
          accion: 'ENTRADA_PUSH_MANUAL_ENVIADA',
          entidad: 'entradas_institucionales',
          idEntidad: idEntrada,
          detalles: {
            nombre: result.entrada.nombre,
            horaEntrada: result.entrada.horaEntrada,
            alcance: result.entrada.nombreNivel,
            totalObjetivos: result.totalDispositivos,
            enviadosExitosos: result.sent,
            eliminados410: result.expiredRemoved,
            fallidosRed: result.fallidosRed,
            duracionMs: result.duracionMs,
            totalRepresentantes: result.totalRepresentantes,
          },
        });
        return result;
      });

      if (dispatch.completed && dispatch.result) {
        const result = dispatch.result;
        return res.json({
          success: true,
          queued: false,
          entrada: result.entrada,
          sent: result.sent,
          failed: result.failed,
          totalDispositivos: result.totalDispositivos,
          totalRepresentantes: result.totalRepresentantes,
          expiredRemoved: result.expiredRemoved,
          telegram: result.telegram,
          mensaje:
            result.sent > 0
              ? `Alerta de entrada enviada a ${result.sent} dispositivo(s) de ${result.totalRepresentantes} representante(s).${formatTgNote(result.telegram)}`
              : `Alerta de entrada registrada en el portal, pero falló la entrega Web Push (${result.failed} fallo(s)${result.lastError ? `: ${result.lastError}` : ''}).${formatTgNote(result.telegram)}`,
        });
      }

      res.status(202).json({
        success: true,
        queued: true,
        entrada: {
          ...payload.entrada,
          ultimaNotificacionFecha: clock.dateYmd,
          ultimaNotificacionHora: clock.timeHHMM,
        },
        sent: 0,
        failed: 0,
        totalDispositivos: payload.subscriptions.length,
        totalRepresentantes: payload.targets.length,
        expiredRemoved: 0,
        mensaje: `Alerta de entrada en curso para ${payload.subscriptions.length} dispositivo(s) de ${payload.targets.length} representante(s) y canal Telegram.`,
      });
    } catch (e: any) {
      const statusCode =
        e instanceof db.NoActiveLapsoError || e?.code === db.NO_ACTIVE_LAPSO_ERROR_CODE || e?.status === 409
          ? 409
          : 400;
      res.status(statusCode).json({
        error: e.message || 'Error al enviar notificación de hora de entrada.',
        ...(e?.code ? { code: e.code } : {}),
      });
    }
  }
);

// ---------------------------------------------------------------------------
// 1.1 HORA DE SALIDA INSTITUCIONAL & DESPACHO PUSH
// (Planificador automático unificado en scheduleNotifier.ts)
// ---------------------------------------------------------------------------

apiRouter.get(
  '/salidas',
  requireAuth,
  validateQuery(soloActivosQuerySchema),
  async (_req: Request, res: Response) => {
    try {
      const { soloActivos } = res.locals.validatedQuery as { soloActivos: boolean };
      res.json(await db.getSalidas(soloActivos));
    } catch (e: any) {
      sendInternalError(res, 'GET /salidas', e, 'Error al consultar las horas de salida institucionales.');
    }
  }
);

apiRouter.post(
  '/salidas',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(salidaSchema),
  async (req: Request, res: Response) => {
    try {
      const created = await db.createSalida(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SALIDA_CREADA',
        entidad: 'salidas_institucionales',
        idEntidad: created.idSalida,
        detalles: req.body,
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/salidas/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de salida'),
  validateBody(updateSalidaSchema),
  async (req: Request, res: Response) => {
    try {
      const idSalida = res.locals.validatedParams.id as number;
      const updated = await db.updateSalida(idSalida, req.body || {});
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SALIDA_ACTUALIZADA',
        entidad: 'salidas_institucionales',
        idEntidad: idSalida,
        detalles: req.body,
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.patch(
  '/salidas/:id/toggle',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de salida'),
  async (req: Request, res: Response) => {
    try {
      const idSalida = res.locals.validatedParams.id as number;
      const updated = await db.toggleSalida(idSalida);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SALIDA_ESTADO_ALTERNADO',
        entidad: 'salidas_institucionales',
        idEntidad: idSalida,
        detalles: { idSalida, nuevoEstado: updated.activo },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/salidas/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de salida'),
  async (req: Request, res: Response) => {
    try {
      const idSalida = res.locals.validatedParams.id as number;
      await db.deleteSalida(idSalida);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SALIDA_ELIMINADA',
        entidad: 'salidas_institucionales',
        idEntidad: idSalida,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

async function ensureActiveLapsoOrBlock(
  req: Request,
  res: Response,
  options: {
    entidad: string;
    idEntidad?: number | string | null;
    message: string;
    operacion: string;
    detalles?: Record<string, any>;
  }
): Promise<boolean> {
  const activeLapso = await db.getActiveLapso();
  if (activeLapso) return true;

  await db.logAuditEvent({
    ...getAuditAuthorFromReq(req),
    accion: 'OPERACION_PAUSADA_SIN_LAPSO_ACTIVO',
    entidad: options.entidad,
    idEntidad: options.idEntidad ?? null,
    detalles: {
      motivo: 'vacaciones_o_receso_sin_lapso_activo',
      operacion: options.operacion,
      mensaje: options.message,
      ...(options.detalles || {}),
    },
  });

  res.status(409).json({
    error: options.message,
    code: db.NO_ACTIVE_LAPSO_ERROR_CODE,
  });
  return false;
}

apiRouter.post(
  '/salidas/:id/notificar',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'hora de salida'),
  async (req: Request, res: Response) => {
    try {
      const idSalida = res.locals.validatedParams.id as number;
      if (
        !(await ensureActiveLapsoOrBlock(req, res, {
          entidad: 'salidas_institucionales',
          idEntidad: idSalida,
          message: db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR,
          operacion: 'notificar_salida_manual',
        }))
      ) {
        return;
      }

      const clock = getSchoolClockInTimezone();
      const author = getAuditAuthorFromReq(req);
      const payload = await db.getSalidasPushDispatchPayload(idSalida);

      await recordSalidaInboxNotifications(payload, clock);

      if (payload.subscriptions.length === 0 || payload.targets.length === 0) {
        await db.markSalidaNotified(payload.salida.idSalida, clock.dateYmd, clock.timeHHMM);
        void announceSalidaRuleToTelegram({
          institutionId: payload.institutionId,
          institutionName: payload.institutionName,
          nombreInstitucion: payload.nombreInstitucion,
          nombreSalida: payload.salida.nombre,
          horaSalida: payload.salida.horaSalida,
          alcanceNombre: payload.salida.nombreNivel || 'Toda la institución',
          fecha: clock.dateYmd,
          motivo: 'manual',
        });
        return res.json({
          success: true,
          queued: false,
          salida: {
            ...payload.salida,
            ultimaNotificacionFecha: clock.dateYmd,
            ultimaNotificacionHora: clock.timeHHMM,
          },
          sent: 0,
          failed: 0,
          totalDispositivos: 0,
          totalRepresentantes: payload.targets.length,
          expiredRemoved: 0,
          mensaje: `Hora de salida (${formatSchoolWallTime12h(payload.salida.horaSalida)}) registrada en el portal de representantes. No hay dispositivos suscritos a push para este alcance.`,
        });
      }

      // Marcar fecha/hora de despacho manual (sin bloquear el disparo automático) y ejecutar envío acotado con await
      await db.markSalidaNotified(payload.salida.idSalida, clock.dateYmd, clock.timeHHMM, 'manual');
      const dispatch = await runBoundedPushDispatch(`salida_manual_${idSalida}`, 12_000, async () => {
        const result = await executeSalidaPushNotification(
          idSalida,
          'manual',
          clock,
          author,
          payload,
          true
        );
        await db.logAuditEvent({
          ...author,
          accion: 'SALIDA_PUSH_MANUAL_ENVIADA',
          entidad: 'salidas_institucionales',
          idEntidad: idSalida,
          detalles: {
            nombre: result.salida.nombre,
            horaSalida: result.salida.horaSalida,
            alcance: result.salida.nombreNivel,
            totalObjetivos: result.totalDispositivos,
            enviadosExitosos: result.sent,
            eliminados410: result.expiredRemoved,
            fallidosRed: result.fallidosRed,
            duracionMs: result.duracionMs,
            totalRepresentantes: result.totalRepresentantes,
          },
        });
        return result;
      });

      if (dispatch.completed && dispatch.result) {
        const result = dispatch.result;
        return res.json({
          success: true,
          queued: false,
          salida: result.salida,
          sent: result.sent,
          failed: result.failed,
          totalDispositivos: result.totalDispositivos,
          totalRepresentantes: result.totalRepresentantes,
          expiredRemoved: result.expiredRemoved,
          mensaje:
            result.sent > 0
              ? `Alerta de salida enviada a ${result.sent} dispositivo(s) de ${result.totalRepresentantes} representante(s).`
              : `Alerta de salida registrada en el portal, pero falló la entrega Web Push (${result.failed} fallo(s)${result.lastError ? `: ${result.lastError}` : ''}).`,
        });
      }

      res.status(202).json({
        success: true,
        queued: true,
        salida: {
          ...payload.salida,
          ultimaNotificacionFecha: clock.dateYmd,
          ultimaNotificacionHora: clock.timeHHMM,
        },
        sent: 0,
        failed: 0,
        totalDispositivos: payload.subscriptions.length,
        totalRepresentantes: payload.targets.length,
        expiredRemoved: 0,
        mensaje: `Alerta de salida en curso para ${payload.subscriptions.length} dispositivo(s) de ${payload.targets.length} representante(s).`,
      });
    } catch (e: any) {
      const statusCode =
        e instanceof db.NoActiveLapsoError || e?.code === db.NO_ACTIVE_LAPSO_ERROR_CODE || e?.status === 409
          ? 409
          : 400;
      res.status(statusCode).json({
        error: e.message || 'Error al enviar notificación de hora de salida.',
        ...(e?.code ? { code: e.code } : {}),
      });
    }
  }
);

apiRouter.post(
  '/notificaciones/hora-libre',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(horaLibreNotificationSchema),
  async (req: Request, res: Response) => {
    try {
      const idAno = Number(req.body.idAno);
      if (!(await assertCoordinadorSeccionalAno(req, res, idAno, 'notificaciones_hora_libre'))) {
        return;
      }
      if (
        !(await ensureActiveLapsoOrBlock(req, res, {
          entidad: 'notificaciones_hora_libre',
          idEntidad: `${idAno}-${Number(req.body.idSeccion)}-${Number(req.body.idMateria)}`,
          message: db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR,
          operacion: 'notificar_hora_libre',
          detalles: {
            idAno,
            idSeccion: Number(req.body.idSeccion),
            idMateria: Number(req.body.idMateria),
          },
        }))
      ) {
        return;
      }

      const author = getAuditAuthorFromReq(req);
      const actorNombre = req.user
        ? `${req.user.nombre} ${req.user.apellidos || ''}`.trim()
        : 'Coordinación';

      const result = await db.notificarHoraLibreInDb({
        idAno,
        idSeccion: Number(req.body.idSeccion),
        idMateria: Number(req.body.idMateria),
        idHorario: req.body.idHorario != null ? Number(req.body.idHorario) : null,
        idDocenteTitular:
          req.body.idDocenteTitular != null ? Number(req.body.idDocenteTitular) : null,
        horaBloque: req.body.horaBloque || null,
        descripcion: req.body.descripcion || null,
        author,
        actorNombre,
      });

      // Difusión pública opcional en canal único de Telegram (sin PII, fuera de write lock)
      void announceHoraLibreToTelegram({
        institutionId: result.institutionId,
        institutionName: result.institutionName,
        nombreInstitucion: result.nombreInstitucion,
        nombreNivel: result.nombreNivel,
        nombreSeccion: result.nombreSeccion,
        nombreMateria: result.nombreMateria,
        horaBloque: result.horaBloque,
        docenteTitularNombre: result.docenteTitularNombre,
        descripcion: result.descripcion,
        fecha: result.fecha,
        horaEvento: result.horaEvento,
      });

      const basePayload = {
        success: true,
        fecha: result.fecha,
        horaEvento: result.horaEvento,
        idAno: result.idAno,
        nombreNivel: result.nombreNivel,
        idSeccion: result.idSeccion,
        nombreSeccion: result.nombreSeccion,
        idMateria: result.idMateria,
        nombreMateria: result.nombreMateria,
        horaBloque: result.horaBloque,
        docenteTitularNombre: result.docenteTitularNombre,
        descripcion: result.descripcion,
        totalEstudiantes: result.totalEstudiantes,
        totalRepresentantes: result.targets.length,
        totalDispositivos: result.subscriptions.length,
        sent: 0,
        failed: 0,
        expiredRemoved: 0,
      };

      if (result.subscriptions.length === 0 || result.targets.length === 0) {
        return res.json({
          ...basePayload,
          queued: false,
          mensaje:
            result.targets.length === 0
              ? `Evento de hora libre auditado para ${result.nombreNivel} - Sección ${result.nombreSeccion}. No hay representantes activos asociados en esta sección.`
              : `Hora libre notificada a la bandeja de ${result.targets.length} representante(s) y registrada en auditoría. No hay dispositivos suscritos a Web Push en esta sección.`,
        });
      }

      const dispatch = await runBoundedPushDispatch(
        `hora_libre_${result.idAno}_${result.idSeccion}_${result.idMateria}`,
        12_000,
        () =>
          dispatchHoraLibrePushNotificationsDirect({
            idAno: result.idAno,
            nombreNivel: result.nombreNivel,
            idSeccion: result.idSeccion,
            nombreSeccion: result.nombreSeccion,
            idMateria: result.idMateria,
            nombreMateria: result.nombreMateria,
            horaBloque: result.horaBloque,
            docenteTitularNombre: result.docenteTitularNombre,
            descripcion: result.descripcion,
            fecha: result.fecha,
            horaEvento: result.horaEvento,
            targets: result.targets,
            subscriptions: result.subscriptions,
            author,
          })
      );

      if (dispatch.completed && dispatch.result) {
        const pushRes = dispatch.result;
        return res.json({
          ...basePayload,
          queued: false,
          sent: pushRes.sent,
          failed: pushRes.failed,
          expiredRemoved: pushRes.metrics.eliminados410,
          mensaje:
            pushRes.sent > 0
              ? `Hora libre registrada en auditoría, enviada a la bandeja de ${result.targets.length} representante(s) y entregada por Web Push a ${pushRes.sent} dispositivo(s).`
              : `Hora libre registrada en auditoría y bandeja interna de ${result.targets.length} representante(s). Web Push no entregó alertas (${pushRes.failed} fallo(s)${pushRes.lastError ? `: ${pushRes.lastError}` : ''}).`,
        });
      }

      return res.status(202).json({
        ...basePayload,
        queued: true,
        mensaje: `Hora libre registrada en auditoría, enviada a la bandeja de ${result.targets.length} representante(s) y en curso por Web Push para ${result.subscriptions.length} dispositivo(s).`,
      });
    } catch (e: any) {
      const statusCode = e?.status === 409 ? 409 : 400;
      return res.status(statusCode).json({
        error: e?.message || 'Error al notificar hora libre.',
        ...(e?.code ? { code: e.code } : {}),
      });
    }
  }
);

// ---------------------------------------------------------------------------
// 2.1 LAPSOS ESCOLARES (PERÍODOS ACADÉMICOS OFICIALES)
// ---------------------------------------------------------------------------
apiRouter.get('/lapsos/activo', requireAuth, async (_req: Request, res: Response) => {
  try {
    const [lapsoActivo, lapsos] = await Promise.all([db.getActiveLapso(), db.getLapsos()]);
    res.json({ lapsoActivo, lapsos });
  } catch (e: any) {
    sendInternalError(res, 'GET /lapsos/activo', e, 'Error al consultar el lapso escolar activo.');
  }
});

apiRouter.get(
  '/lapsos',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateQuery(lapsosQuerySchema),
  async (_req: Request, res: Response) => {
    try {
      const { anioEscolar, soloActivos } = res.locals.validatedQuery as {
        anioEscolar?: string;
        soloActivos: boolean;
      };
      res.json(await db.getLapsos({ anioEscolar, soloActivos }));
    } catch (e: any) {
      sendInternalError(res, 'GET /lapsos', e, 'Error al consultar los lapsos escolares.');
    }
  }
);

apiRouter.post(
  '/lapsos',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(createLapsoSchema),
  async (req: Request, res: Response) => {
    try {
      const created = await db.createLapso(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'LAPSO_ESCOLAR_CREADO',
        entidad: 'lapsos_escolares',
        idEntidad: created.id,
        detalles: {
          id: created.id,
          nombre: created.nombre,
          numeroLapso: created.numeroLapso,
          fechaInicio: created.fechaInicio,
          fechaFin: created.fechaFin,
          anioEscolar: created.anioEscolar,
          activo: created.activo,
        },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/lapsos/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'lapso escolar'),
  validateBody(updateLapsoSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const updated = await db.updateLapso(id, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'LAPSO_ESCOLAR_ACTUALIZADO',
        entidad: 'lapsos_escolares',
        idEntidad: id,
        detalles: {
          id,
          nombre: updated.nombre,
          numeroLapso: updated.numeroLapso,
          fechaInicio: updated.fechaInicio,
          fechaFin: updated.fechaFin,
          anioEscolar: updated.anioEscolar,
          activo: updated.activo,
        },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.patch(
  '/lapsos/:id/activar',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'lapso escolar'),
  validateBody(activateLapsoSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const activo = req.body?.activo !== undefined ? Boolean(req.body.activo) : true;
      const updated = await db.activateLapso(id, activo);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: updated.activo ? 'LAPSO_ESCOLAR_ACTIVADO' : 'LAPSO_ESCOLAR_CERRADO',
        entidad: 'lapsos_escolares',
        idEntidad: id,
        detalles: {
          id,
          nombre: updated.nombre,
          numeroLapso: updated.numeroLapso,
          activo: updated.activo,
        },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/lapsos/:id/cerrar',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'lapso escolar'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const closed = await db.closeLapso(id, getAuditAuthorFromReq(req));
      res.json(closed);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/lapsos/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'lapso escolar'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      await db.deleteLapso(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'LAPSO_ESCOLAR_ELIMINADO',
        entidad: 'lapsos_escolares',
        idEntidad: id,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 2. PERSONAL INSTITUCIONAL (USERS)
// ---------------------------------------------------------------------------
apiRouter.get(
  '/users',
  requireAuth,
  validateQuery(usersQuerySchema),
  async (req: Request, res: Response) => {
    if (req.authType !== 'staff' || !req.user) {
      return res.status(403).json({ error: 'Acceso reservado para personal institucional.' });
    }
    try {
      const { rol } = res.locals.validatedQuery as { rol?: RolUsuario };
      res.json(await db.getUsers(rol, { id: req.user.id, rol: req.user.rol }));
    } catch (e: any) {
      sendInternalError(res, 'GET /users', e, 'Error al consultar el directorio de personal.');
    }
  }
);

apiRouter.post(
  '/users',
  requireAuth,
  requireRole('director'),
  validateBody(createStaffUserSchema),
  async (req: Request, res: Response) => {
    try {
      const created = await db.createUser(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'USUARIO_PERSONAL_CREADO',
        entidad: 'users',
        idEntidad: created.id,
        detalles: {
          id: created.id,
          email: created.email,
          usuario: created.usuario,
          rol: created.rol,
          cargo: created.cargo,
        },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/users/:id',
  requireAuth,
  requireRole('director'),
  validatePositiveIntParam('id', 'usuario'),
  validateBody(updateStaffUserSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const updated = await db.updateUser(id, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'USUARIO_PERSONAL_ACTUALIZADO',
        entidad: 'users',
        idEntidad: id,
        detalles: {
          idActualizado: id,
          rol: updated.rol,
          cargo: updated.cargo,
          camposModificados: Object.keys(req.body || {}).filter((k) => k !== 'password'),
        },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/users/:id',
  requireAuth,
  requireRole('director'),
  validatePositiveIntParam('id', 'usuario'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (req.user?.id === id) {
        return res.status(400).json({
          error: 'Operación denegada: No puede eliminar su propia cuenta activa.',
        });
      }
      await db.deleteUser(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'USUARIO_PERSONAL_ELIMINADO',
        entidad: 'users',
        idEntidad: id,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 3. AÑOS ESCOLARES, SECCIONES, MATERIAS & ASIGNACIONES
// ---------------------------------------------------------------------------
apiRouter.get('/anos', requireAuth, requireStaffSession, async (req: Request, res: Response) => {
  try {
    res.json(await db.getAnosEscolares(await resolveAllowedAnosScope(req)));
  } catch (e: any) {
    sendInternalError(res, 'GET /anos', e, 'Error al consultar los años escolares.');
  }
});

apiRouter.post(
  '/anos',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(createAnoSchema),
  async (req: Request, res: Response) => {
    try {
      const { nombreNivel, activo = true } = req.body;
      const created = await db.createAnoEscolar(nombreNivel, activo);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ANO_ESCOLAR_CREADO',
        entidad: 'anos_escolares',
        idEntidad: created.idAno,
        detalles: { nombreNivel },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/anos/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'año escolar'),
  validateBody(updateAnoSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const { nombreNivel, activo } = req.body;
      const updated = await db.updateAnoEscolar(id, nombreNivel, activo);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ANO_ESCOLAR_ACTUALIZADO',
        entidad: 'anos_escolares',
        idEntidad: id,
        detalles: { nombreNivel: updated.nombreNivel, activo: updated.activo },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/anos/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'año escolar'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      await db.deleteAnoEscolar(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ANO_ESCOLAR_ELIMINADO',
        entidad: 'anos_escolares',
        idEntidad: id,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/secciones',
  requireAuth,
  validateQuery(idAnoOptionalQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { idAno } = res.locals.validatedQuery as { idAno?: number };
      if (idAno && !(await assertUserAnoScope(req, res, idAno, 'secciones'))) {
        return;
      }
      res.json(await db.getSecciones(idAno, await resolveAllowedAnosScope(req)));
    } catch (e: any) {
      sendInternalError(res, 'GET /secciones', e, 'Error al consultar las secciones.');
    }
  }
);

apiRouter.post(
  '/secciones',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(createSeccionSchema),
  async (req: Request, res: Response) => {
    try {
      const { idAno, nombreSeccion } = req.body;
      if (!(await assertCoordinadorSeccionalAno(req, res, idAno, 'secciones'))) {
        return;
      }
      const created = await db.createSeccion(idAno, nombreSeccion);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SECCION_CREADA',
        entidad: 'secciones',
        idEntidad: created.idSeccion,
        detalles: { idAno: created.idAno, nombreSeccion: created.nombreSeccion },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/secciones/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'sección'),
  validateBody(updateSeccionSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const existing = await db.getSeccionById(id);
        if (!existing) {
          return res.status(404).json({ error: 'Sección no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'secciones'))) {
          return;
        }
        if (
          req.body.idAno !== undefined &&
          !(await assertCoordinadorSeccionalAno(req, res, req.body.idAno, 'secciones'))
        ) {
          return;
        }
      }
      const { nombreSeccion, idAno } = req.body;
      const updated = await db.updateSeccion(id, nombreSeccion, idAno);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SECCION_ACTUALIZADA',
        entidad: 'secciones',
        idEntidad: id,
        detalles: { idAno: updated.idAno, nombreSeccion: updated.nombreSeccion },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/secciones/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'sección'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const existing = await db.getSeccionById(id);
      if (isCoordinadorSeccional(req.user)) {
        if (!existing) {
          return res.status(404).json({ error: 'Sección no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'secciones'))) {
          return;
        }
      }
      await db.deleteSeccion(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SECCION_ELIMINADA',
        entidad: 'secciones',
        idEntidad: id,
        detalles: existing ? { idAno: existing.idAno, nombreSeccion: existing.nombreSeccion } : null,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/materias',
  requireAuth,
  validateQuery(idAnoOptionalQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { idAno } = res.locals.validatedQuery as { idAno?: number };
      if (idAno && !(await assertUserAnoScope(req, res, idAno, 'materias'))) {
        return;
      }
      const includeTeacherEmail =
        req.authType === 'staff' &&
        req.user?.rol !== 'docente' &&
        req.user?.rol !== 'docente_suplente';
      res.json(await db.getMaterias(idAno, includeTeacherEmail, await resolveAllowedAnosScope(req)));
    } catch (e: any) {
      sendInternalError(res, 'GET /materias', e, 'Error al consultar las asignaturas.');
    }
  }
);

apiRouter.post(
  '/materias',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(createMateriaSchema),
  async (req: Request, res: Response) => {
    try {
      const { idAno, nombreMateria } = req.body;
      if (!(await assertCoordinadorSeccionalAno(req, res, idAno, 'materias'))) {
        return;
      }
      const created = await db.createMateria(idAno, nombreMateria);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'MATERIA_CREADA',
        entidad: 'materias',
        idEntidad: created.idMateria,
        detalles: { idAno: created.idAno, nombreMateria: created.nombreMateria },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/materias/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'materia'),
  validateBody(updateMateriaSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const existing = await db.getMateriaById(id);
        if (!existing) {
          return res.status(404).json({ error: 'Materia no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'materias'))) {
          return;
        }
        if (
          req.body.idAno !== undefined &&
          !(await assertCoordinadorSeccionalAno(req, res, req.body.idAno, 'materias'))
        ) {
          return;
        }
      }
      const { nombreMateria, idAno } = req.body;
      const updated = await db.updateMateria(id, nombreMateria, idAno);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'MATERIA_ACTUALIZADA',
        entidad: 'materias',
        idEntidad: id,
        detalles: { idAno: updated.idAno, nombreMateria: updated.nombreMateria },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/materias/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'materia'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const existing = await db.getMateriaById(id);
      if (isCoordinadorSeccional(req.user)) {
        if (!existing) {
          return res.status(404).json({ error: 'Materia no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'materias'))) {
          return;
        }
      }
      await db.deleteMateria(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'MATERIA_ELIMINADA',
        entidad: 'materias',
        idEntidad: id,
        detalles: existing ? { idAno: existing.idAno, nombreMateria: existing.nombreMateria } : null,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/docente-materias',
  requireAuth,
  requireStaffSession,
  validateQuery(docenteMateriasQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { idUsuario, idMateria } = res.locals.validatedQuery as {
        idUsuario?: number;
        idMateria?: number;
      };
      const allowedAnos = await resolveAllowedAnosScope(req);

      if (req.user?.rol === 'docente') {
        res.json(await db.getDocenteMaterias(req.user.id, idMateria, allowedAnos));
        return;
      }

      if (req.user?.rol === 'docente_suplente') {
        const sups = (await db.getSuplenciasDocentes({ idSuplente: req.user.id, soloVigentes: false })).filter(
          (s) => s.activo !== false
        );
        const supMateriaSet = new Set<number>();
        for (const s of sups) {
          for (const m of s.materiasTitularResumen || []) {
            supMateriaSet.add(m.idMateria);
          }
          if (s.idMateria != null) {
            supMateriaSet.add(s.idMateria);
          }
        }
        if (supMateriaSet.size === 0) {
          res.json([]);
          return;
        }
        const allScoped = await db.getDocenteMaterias(undefined, idMateria, allowedAnos);
        res.json(allScoped.filter((dm) => supMateriaSet.has(dm.idMateria)));
        return;
      }

      res.json(await db.getDocenteMaterias(idUsuario, idMateria, allowedAnos));
    } catch (e: any) {
      sendInternalError(res, 'GET /docente-materias', e, 'Error al consultar las asignaciones docentes.');
    }
  }
);

apiRouter.post(
  '/docente-materias',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(assignDocenteMateriaSchema),
  async (req: Request, res: Response) => {
    try {
      const { idUsuario, idMateria } = req.body;
      if (isCoordinadorSeccional(req.user)) {
        const mat = await db.getMateriaById(idMateria);
        if (!mat) {
          return res.status(404).json({ error: 'Materia no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, mat.idAno, 'docente_materias'))) {
          return;
        }
      }
      const created = await db.assignDocenteMateria(idUsuario, idMateria);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ASIGNACION_DOCENTE_MATERIA',
        entidad: 'docente_materias',
        idEntidad: created.idAsignacion,
        detalles: { idUsuario, idMateria },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/docente-materias/batch',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(assignDocenteMateriasBatchSchema),
  async (req: Request, res: Response) => {
    try {
      const { idUsuario, idMaterias } = req.body;
      if (isCoordinadorSeccional(req.user)) {
        for (const idMat of idMaterias as number[]) {
          const mat = await db.getMateriaById(idMat);
          if (!mat) {
            return res.status(404).json({ error: `La materia ID ${idMat} no existe.` });
          }
          if (!(await assertCoordinadorSeccionalAno(req, res, mat.idAno, 'docente_materias'))) {
            return;
          }
        }
      }
      const result = await db.assignDocenteMateriasBatch(idUsuario, idMaterias);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ASIGNACION_DOCENTE_MATERIAS_BATCH',
        entidad: 'docente_materias',
        idEntidad: idUsuario,
        detalles: { idUsuario, totalMaterias: idMaterias.length },
      });
      res.json(result);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/docente-materias/docente/:idDocente',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('idDocente', 'docente'),
  validateBody(replaceDocenteMateriasSchema),
  async (req: Request, res: Response) => {
    try {
      const idDocente = res.locals.validatedParams.idDocente as number;
      const { idMaterias } = req.body as { idMaterias: number[] };
      const allowedAnos = isCoordinadorSeccional(req.user)
        ? await getCoordinadorSeccionalAnos(req.user)
        : undefined;

      const result = await db.replaceDocenteMaterias(idDocente, idMaterias, allowedAnos);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ASIGNACION_DOCENTE_MATERIAS_REEMPLAZADA',
        entidad: 'docente_materias',
        idEntidad: idDocente,
        detalles: {
          idUsuario: idDocente,
          totalMaterias: result.count,
          agregadas: result.addedCount,
          removidas: result.removedCount,
        },
      });
      res.json(result);
    } catch (e: any) {
      const msg = String(e?.message || 'Error al reemplazar asignaciones del docente.');
      const status = msg.startsWith('Acceso denegado') ? 403 : msg.includes('no existe') ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  }
);

apiRouter.delete(
  '/docente-materias/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'asignación docente-materia'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const allAssignments = await db.getDocenteMaterias();
        const existing = allAssignments.find((a) => a.idAsignacion === id);
        if (!existing) {
          return res.status(404).json({ error: 'Asignación docente-materia no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'docente_materias'))) {
          return;
        }
      }
      await db.removeDocenteMateria(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'DESASIGNACION_DOCENTE_MATERIA',
        entidad: 'docente_materias',
        idEntidad: id,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 3B. SUPLENCIAS DOCENTES
// ---------------------------------------------------------------------------
apiRouter.get(
  '/suplencias',
  requireAuth,
  validateQuery(suplenciasQuerySchema),
  async (req: Request, res: Response) => {
    if (req.authType !== 'staff' || !req.user) {
      return res.status(403).json({ error: 'Acceso reservado para personal institucional.' });
    }
    try {
      const q = res.locals.validatedQuery as {
        idSuplente?: number;
        idDocenteTitular?: number;
        idMateria?: number;
        idAno?: number;
        soloVigentes?: boolean;
        fecha?: string;
      };

      if (q.idAno && !(await assertUserAnoScope(req, res, q.idAno, 'suplencias_docentes'))) {
        return;
      }

      const includeEmails = req.user.rol !== 'docente' && req.user.rol !== 'docente_suplente';
      const effectiveFilters = {
        ...q,
        idSuplente: req.user.rol === 'docente_suplente' ? req.user.id : q.idSuplente,
        idDocenteTitular: req.user.rol === 'docente' ? req.user.id : q.idDocenteTitular,
        allowedAnos: await resolveAllowedAnosScope(req),
        includeEmails,
      };

      res.json(await db.getSuplenciasDocentes(effectiveFilters));
    } catch (e: any) {
      sendInternalError(res, 'GET /suplencias', e, 'Error al consultar las suplencias docentes.');
    }
  }
);

function getSuplenciaCoveredAnoIds(sup: {
  idAno?: number | null;
  materiasTitularResumen?: Array<{ idAno: number }>;
}): number[] {
  const fromResumen = (sup.materiasTitularResumen || []).map((m) => m.idAno);
  if (fromResumen.length > 0) {
    return Array.from(new Set(fromResumen));
  }
  return sup.idAno != null ? [sup.idAno] : [];
}

apiRouter.post(
  '/suplencias',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(createSuplenciaSchema),
  async (req: Request, res: Response) => {
    try {
      if (req.body.alcanceCompleto) {
        if (isCoordinadorSeccional(req.user)) {
          if (req.body.idSeccion) {
            const secs = await db.getSecciones();
            const sec = secs.find((s) => s.idSeccion === Number(req.body.idSeccion));
            if (sec && !(await assertCoordinadorSeccionalAno(req, res, sec.idAno, 'suplencias_docentes'))) {
              return;
            }
          } else {
            const titularMats = await db.getDocenteMaterias(req.body.idDocenteTitular);
            const titularAnos = Array.from(
              new Set(titularMats.map((dm) => dm.idAno).filter((id): id is number => id != null))
            );
            for (const anoId of titularAnos) {
              if (!(await assertCoordinadorSeccionalAno(req, res, anoId, 'suplencias_docentes'))) {
                return;
              }
            }
          }
        }
      } else {
        const materia = await db.getMateriaById(req.body.idMateria);
        if (!materia) {
          return res.status(404).json({ error: 'La materia seleccionada no existe.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, materia.idAno, 'suplencias_docentes'))) {
          return;
        }
      }

      const created = await db.createSuplenciaDocente(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SUPLENCIA_DOCENTE_CREADA',
        entidad: 'suplencias_docentes',
        idEntidad: created.idSuplencia,
        detalles: {
          idSuplencia: created.idSuplencia,
          idSuplente: created.idSuplente,
          idDocenteTitular: created.idDocenteTitular,
          alcanceCompleto: Boolean(created.alcanceCompleto),
          idMateria: created.idMateria ?? null,
          idAno: created.idAno ?? null,
          idSeccion: created.idSeccion ?? null,
          fechaInicio: created.fechaInicio ?? null,
          fechaFin: created.fechaFin ?? null,
          motivo: created.motivo ?? null,
        },
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/suplencias/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'suplencia docente'),
  validateBody(updateSuplenciaSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const existing = await db.getSuplenciaById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Suplencia docente no encontrada.' });
      }
      if (isCoordinadorSeccional(req.user)) {
        const existingAnos = getSuplenciaCoveredAnoIds(existing);
        for (const anoId of existingAnos) {
          if (!(await assertCoordinadorSeccionalAno(req, res, anoId, 'suplencias_docentes'))) {
            return;
          }
        }
      }

      const nextAlcanceCompleto =
        req.body.alcanceCompleto !== undefined
          ? Boolean(req.body.alcanceCompleto)
          : Boolean(existing.alcanceCompleto);

      if (!nextAlcanceCompleto && req.body.idMateria !== undefined && req.body.idMateria !== null) {
        const mat = await db.getMateriaById(req.body.idMateria);
        if (!mat) {
          return res.status(404).json({ error: 'Materia no encontrada.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, mat.idAno, 'suplencias_docentes'))) {
          return;
        }
      } else if (nextAlcanceCompleto && isCoordinadorSeccional(req.user)) {
        const targetTitularId = req.body.idDocenteTitular ?? existing.idDocenteTitular;
        const targetSeccionId =
          req.body.idSeccion !== undefined ? req.body.idSeccion : existing.idSeccion;
        if (targetSeccionId) {
          const secs = await db.getSecciones();
          const sec = secs.find((s) => s.idSeccion === Number(targetSeccionId));
          if (sec && !(await assertCoordinadorSeccionalAno(req, res, sec.idAno, 'suplencias_docentes'))) {
            return;
          }
        } else {
          const titularMats = await db.getDocenteMaterias(targetTitularId);
          const titularAnos = Array.from(
            new Set(titularMats.map((dm) => dm.idAno).filter((ano): ano is number => ano != null))
          );
          for (const anoId of titularAnos) {
            if (!(await assertCoordinadorSeccionalAno(req, res, anoId, 'suplencias_docentes'))) {
              return;
            }
          }
        }
      }

      const updated = await db.updateSuplenciaDocente(id, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SUPLENCIA_DOCENTE_ACTUALIZADA',
        entidad: 'suplencias_docentes',
        idEntidad: id,
        detalles: {
          idSuplencia: id,
          alcanceCompleto: Boolean(updated.alcanceCompleto),
          idAno: updated.idAno ?? null,
          idMateria: updated.idMateria ?? null,
          idSeccion: updated.idSeccion ?? null,
          activo: updated.activo,
        },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.patch(
  '/suplencias/:id/toggle',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'suplencia docente'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const existing = await db.getSuplenciaById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Suplencia docente no encontrada.' });
      }
      if (isCoordinadorSeccional(req.user)) {
        for (const anoId of getSuplenciaCoveredAnoIds(existing)) {
          if (!(await assertCoordinadorSeccionalAno(req, res, anoId, 'suplencias_docentes'))) {
            return;
          }
        }
      }
      const updated = await db.toggleSuplenciaDocente(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SUPLENCIA_DOCENTE_ESTADO_ALTERNADO',
        entidad: 'suplencias_docentes',
        idEntidad: id,
        detalles: {
          idSuplencia: id,
          alcanceCompleto: Boolean(updated.alcanceCompleto),
          idAno: updated.idAno ?? null,
          idMateria: updated.idMateria ?? null,
          activo: updated.activo,
        },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/suplencias/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'suplencia docente'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const existing = await db.getSuplenciaById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Suplencia docente no encontrada.' });
      }
      if (isCoordinadorSeccional(req.user)) {
        for (const anoId of getSuplenciaCoveredAnoIds(existing)) {
          if (!(await assertCoordinadorSeccionalAno(req, res, anoId, 'suplencias_docentes'))) {
            return;
          }
        }
      }
      await db.deleteSuplenciaDocente(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'SUPLENCIA_DOCENTE_ELIMINADA',
        entidad: 'suplencias_docentes',
        idEntidad: id,
        detalles: {
          alcanceCompleto: Boolean(existing.alcanceCompleto),
          idAno: existing.idAno ?? null,
          idMateria: existing.idMateria ?? null,
        },
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 4. REPRESENTANTES & ESTUDIANTES
// ---------------------------------------------------------------------------
apiRouter.get('/representantes', requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.authType === 'representante' && req.representante) {
      return res.json([req.representante]);
    }
    if (req.user?.rol === 'docente' || req.user?.rol === 'docente_suplente') {
      return res.json([]);
    }
    res.json(await db.getRepresentantes(await resolveAllowedAnosScope(req)));
  } catch (e: any) {
    sendInternalError(res, 'GET /representantes', e, 'Error al consultar los representantes.');
  }
});

apiRouter.post(
  '/representantes',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(createRepresentanteSchema),
  async (req: Request, res: Response) => {
    try {
      const rep = await db.createRepresentante(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'REPRESENTANTE_CREADO',
        entidad: 'representantes',
        idEntidad: rep.idRepresentante,
        detalles: { cedula: rep.cedula, email: rep.email, usuario: rep.usuario },
      });
      res.status(201).json(rep);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/representantes/:id',
  requireAuth,
  validatePositiveIntParam('id', 'representante'),
  validateBody(updateRepresentanteSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const isSelfRep = req.authType === 'representante';

      if (isSelfRep) {
        if (!req.representante || req.representante.idRepresentante !== id) {
          return res.status(403).json({
            error: 'Acceso denegado: Solo puede modificar los datos de su propia cuenta.',
          });
        }
      } else if (
        !req.user ||
        !['director', 'coordinador', 'coordinador_seccional'].includes(req.user.rol)
      ) {
        return res.status(403).json({
          error: 'Acceso denegado: Solo Director o Coordinador pueden modificar representantes.',
        });
      } else if (isCoordinadorSeccional(req.user)) {
        const allowedAnos = getCoordinadorSeccionalAnos(req.user);
        const repStudents = await db.getEstudiantes({ idRepresentante: id }, false);
        if (
          repStudents.length === 0 ||
          !repStudents.some((e) => e.idAnoActual != null && allowedAnos.includes(e.idAnoActual))
        ) {
          return res.status(403).json({
            error:
              'Acceso denegado: Este representante no tiene estudiantes vinculados dentro de sus años asignados.',
            code: 'FORBIDDEN_YEAR_SCOPE',
          });
        }
      }

      const updated = await db.updateRepresentante(id, req.body, isSelfRep);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'REPRESENTANTE_ACTUALIZADO',
        entidad: 'representantes',
        idEntidad: id,
        detalles: {
          camposModificados: Object.keys(req.body || {}).filter(
            (k) => k !== 'password' && k !== 'currentPassword' && k !== 'newPassword'
          ),
        },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/representantes/:id/credenciales',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'representante'),
  validateBody(updateRepresentanteCredencialesSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const allowedAnos = getCoordinadorSeccionalAnos(req.user);
        const repStudents = await db.getEstudiantes({ idRepresentante: id }, false);
        if (
          repStudents.length === 0 ||
          !repStudents.some((e) => e.idAnoActual != null && allowedAnos.includes(e.idAnoActual))
        ) {
          return res.status(403).json({
            error:
              'Acceso denegado: Este representante no tiene estudiantes vinculados dentro de sus años asignados.',
            code: 'FORBIDDEN_YEAR_SCOPE',
          });
        }
      }
      const result = await db.updateRepresentanteCredenciales(id, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'REPRESENTANTE_CREDENCIALES_ACTUALIZADAS',
        entidad: 'representantes',
        idEntidad: id,
        detalles: {
          email: req.body.email,
          usuario: req.body.usuario,
          activo: req.body.activo,
          passwordActualizada: Boolean(req.body.password),
        },
      });
      res.json(result);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/representantes/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'representante'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      await db.deleteRepresentante(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'REPRESENTANTE_ELIMINADO',
        entidad: 'representantes',
        idEntidad: id,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/estudiantes',
  requireAuth,
  validateQuery(estudiantesQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { idAno, idSeccion, idRepresentante: queryIdRep } = res.locals.validatedQuery as {
        idAno?: number;
        idSeccion?: number;
        idRepresentante?: number;
      };

      if (idAno && !(await assertUserAnoScope(req, res, idAno, 'estudiantes'))) {
        return;
      }

      const isRep = req.authType === 'representante' && Boolean(req.representante);
      const isDocenteTitular = req.authType === 'staff' && req.user?.rol === 'docente';
      const isDocenteSuplente = req.authType === 'staff' && req.user?.rol === 'docente_suplente';
      const isTeacherMasked = isDocenteTitular || isDocenteSuplente;

      const idRepresentante = isRep
        ? req.representante!.idRepresentante
        : isTeacherMasked
        ? undefined
        : queryIdRep;

      const idDocenteScope = isDocenteTitular ? req.user!.id : undefined;
      const idSuplenteScope = isDocenteSuplente ? req.user!.id : undefined;
      const canReadReps = req.authType === 'staff' && !isTeacherMasked;

      res.json(
        await db.getEstudiantes(
          {
            idAno,
            idSeccion,
            idRepresentante,
            idDocenteScope,
            idSuplenteScope,
            allowedAnos: await resolveAllowedAnosScope(req),
          },
          canReadReps
        )
      );
    } catch (e: any) {
      sendInternalError(res, 'GET /estudiantes', e, 'Error al consultar la matrícula estudiantil.');
    }
  }
);

apiRouter.post(
  '/estudiantes',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(createEstudianteSchema),
  async (req: Request, res: Response) => {
    try {
      if (!(await assertCoordinadorSeccionalAno(req, res, req.body.idAnoActual, 'estudiantes'))) {
        return;
      }
      const est = await db.createEstudiante(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ESTUDIANTE_INSCRITO',
        entidad: 'estudiantes',
        idEntidad: est.idEstudiante,
        detalles: { cedula: est.cedula, idAnoActual: est.idAnoActual },
      });
      res.status(201).json(est);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/estudiantes/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'estudiante'),
  validateBody(updateEstudianteSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const existing = await db.getEstudianteById(id);
        if (!existing) {
          return res.status(404).json({ error: 'Estudiante no encontrado.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAnoActual, 'estudiantes'))) {
          return;
        }
        if (
          req.body.idAnoActual !== undefined &&
          req.body.idAnoActual !== null &&
          !(await assertCoordinadorSeccionalAno(req, res, req.body.idAnoActual, 'estudiantes'))
        ) {
          return;
        }
      }
      const updated = await db.updateEstudiante(id, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ESTUDIANTE_ACTUALIZADO',
        entidad: 'estudiantes',
        idEntidad: id,
        detalles: { idAnoActual: updated.idAnoActual, idSeccion: updated.idSeccion },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/estudiantes/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'estudiante'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const existing = await db.getEstudianteById(id);
        if (!existing) {
          return res.status(404).json({ error: 'Estudiante no encontrado.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAnoActual, 'estudiantes'))) {
          return;
        }
      }
      await db.deleteEstudiante(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'ESTUDIANTE_ELIMINADO',
        entidad: 'estudiantes',
        idEntidad: id,
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/estudiantes/promover/estado',
  requireAuth,
  requireRole('director', 'coordinador'),
  async (_req: Request, res: Response) => {
    try {
      res.json(await db.getEstadoPromocionesCiclo());
    } catch (e: any) {
      sendInternalError(
        res,
        'GET /estudiantes/promover/estado',
        e,
        'Error al consultar el estado de promociones.'
      );
    }
  }
);

apiRouter.post(
  '/estudiantes/promover',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(promoverEstudiantesSchema),
  async (req: Request, res: Response) => {
    try {
      const result = await db.promoverEstudiantesMasivo(req.body, getAuditAuthorFromReq(req));
      res.json(result);
    } catch (e: any) {
      if (e?.code === 'PROMOTION_DOUBLE_CONFIRM_REQUIRED' || e?.statusCode === 409) {
        res.status(409).json({
          error: e.message,
          code: e.code || 'PROMOTION_DOUBLE_CONFIRM_REQUIRED',
          warnings: Array.isArray(e.warnings) ? e.warnings : [e.message],
        });
        return;
      }
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 4.1 CALENDARIO DE DÍAS NO LABORABLES Y FERIADOS
// ---------------------------------------------------------------------------
apiRouter.get('/calendario/no-laborables', requireAuth, async (_req: Request, res: Response) => {
  try {
    res.json(await db.getDiasNoLaborables());
  } catch (e: any) {
    sendInternalError(
      res,
      'GET /calendario/no-laborables',
      e,
      'Error al consultar los días no laborables.'
    );
  }
});

apiRouter.post(
  '/calendario/no-laborables',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(createDiaNoLaborableSchema),
  async (req: Request, res: Response) => {
    try {
      const created = await db.createDiaNoLaborable(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'DIA_NO_LABORABLE_CREADO',
        entidad: 'dias_no_laborables',
        idEntidad: created.id,
        detalles: {
          fechaInicio: created.fechaInicio,
          fechaFin: created.fechaFin,
          motivo: created.motivo,
          lapsoId: created.lapsoId ?? null,
        },
      });
      const config = await db.getConfiguracion();
      void announceNonWorkingDayToTelegram({
        institutionId: config.institutionId || config.codigoPlantel,
        institutionName: config.nombreInstitucion,
        nombreInstitucion: config.nombreInstitucion,
        fechaInicio: created.fechaInicio,
        fechaFin: created.fechaFin,
        motivo: created.motivo,
        lapsoNombre: created.lapsoNombre ?? null,
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/calendario/no-laborables/:id',
  requireAuth,
  requireRole('director', 'coordinador'),
  validatePositiveIntParam('id', 'día no laborable'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      const removed = await db.deleteDiaNoLaborable(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'DIA_NO_LABORABLE_ELIMINADO',
        entidad: 'dias_no_laborables',
        idEntidad: id,
        detalles: {
          fechaInicio: removed.fechaInicio,
          fechaFin: removed.fechaFin,
          motivo: removed.motivo,
        },
      });
      res.json({ success: true, removed });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.get(
  '/calendario/verificar',
  requireAuth,
  validateQuery(verificarFechaQuerySchema),
  async (_req: Request, res: Response) => {
    try {
      const { fecha } = res.locals.validatedQuery as { fecha: string };
      res.json(await db.verificarDiaNoLaborable(fecha));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 5. ASISTENCIA & PORTAL REPRESENTANTE
// ---------------------------------------------------------------------------
apiRouter.get(
  '/asistencia',
  requireAuth,
  validateQuery(asistenciaQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const q = res.locals.validatedQuery as {
        fecha?: string;
        mes?: string;
        startDate?: string;
        endDate?: string;
        estado?: EstadoAsistencia;
        idMateria?: number;
        idMaterias?: string;
        idEstudiante?: number;
        idRepresentante?: number;
        idSeccion?: number;
        idAno?: number;
        lapsoId?: number;
        lapso_id?: number;
      };

      if (q.idAno && !(await assertUserAnoScope(req, res, q.idAno, 'asistencia'))) {
        return;
      }

      const allowedAnos = await resolveAllowedAnosScope(req);

      let requestedIdMaterias = q.idMaterias
        ? q.idMaterias
            .split(',')
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n > 0)
        : undefined;

      // Restringir automáticamente consultas de docentes a sus materias y años asignados (ligero y seguro)
      if (req.authType === 'staff' && req.user?.rol === 'docente') {
        const assigned = await db.getDocenteMaterias(req.user.id, undefined, allowedAnos);
        const assignedSet = new Set(assigned.map((a) => a.idMateria));
        if (q.idMateria && !assignedSet.has(q.idMateria)) {
          return res.json([]);
        }
        if (requestedIdMaterias) {
          requestedIdMaterias = requestedIdMaterias.filter((id) => assignedSet.has(id));
        } else if (!q.idMateria) {
          requestedIdMaterias = Array.from(assignedSet);
        }
      }

      let suplenciaRestrictions:
        | Array<{
            idMateria: number;
            idAno: number;
            idSeccion?: number | null;
            fechaInicio?: string | null;
            fechaFin?: string | null;
          }>
        | undefined;
      if (req.authType === 'staff' && req.user?.rol === 'docente_suplente') {
        const candidateSups = q.fecha
          ? await db.getActiveSuplenciasForUser(req.user.id, q.fecha)
          : (await db.getSuplenciasDocentes({ idSuplente: req.user.id, soloVigentes: false })).filter(
              (s) => s.activo !== false
            );
        if (candidateSups.length === 0) {
          return res.json([]);
        }
        const restrictions: Array<{
          idMateria: number;
          idAno: number;
          idSeccion?: number | null;
          fechaInicio?: string | null;
          fechaFin?: string | null;
        }> = [];
        const supMateriaSet = new Set<number>();

        for (const s of candidateSups) {
          if (s.materiasTitularResumen && s.materiasTitularResumen.length > 0) {
            for (const m of s.materiasTitularResumen) {
              supMateriaSet.add(m.idMateria);
              restrictions.push({
                idMateria: m.idMateria,
                idAno: m.idAno,
                idSeccion: s.idSeccion ?? null,
                fechaInicio: s.fechaInicio ?? null,
                fechaFin: s.fechaFin ?? null,
              });
            }
          } else if (s.idMateria != null && s.idAno != null) {
            supMateriaSet.add(s.idMateria);
            restrictions.push({
              idMateria: s.idMateria,
              idAno: s.idAno,
              idSeccion: s.idSeccion ?? null,
              fechaInicio: s.fechaInicio ?? null,
              fechaFin: s.fechaFin ?? null,
            });
          }
        }

        if (restrictions.length === 0) {
          return res.json([]);
        }
        if (q.idMateria && !supMateriaSet.has(q.idMateria)) {
          return res.json([]);
        }
        if (requestedIdMaterias) {
          requestedIdMaterias = requestedIdMaterias.filter((id) => supMateriaSet.has(id));
        }
        suplenciaRestrictions = restrictions;
      }

      const isTeacherMasked =
        req.user?.rol === 'docente' || req.user?.rol === 'docente_suplente';

      const filters = {
        fecha: q.fecha,
        mes: q.mes,
        startDate: q.startDate,
        endDate: q.endDate,
        estado: q.estado,
        idMateria: q.idMateria,
        idMaterias: requestedIdMaterias,
        idEstudiante: q.idEstudiante,
        idRepresentante:
          req.authType === 'representante' && req.representante
            ? req.representante.idRepresentante
            : isTeacherMasked
            ? undefined
            : q.idRepresentante,
        idSeccion: q.idSeccion,
        idAno: q.idAno,
        lapsoId: q.lapsoId || q.lapso_id,
        allowedAnos,
        suplenciaRestrictions,
      };
      res.json(await db.getAsistencia(filters));
    } catch (e: any) {
      sendInternalError(res, 'GET /asistencia', e, 'Error al consultar los registros de asistencia.');
    }
  }
);

const handleGetAttendanceHistoryPaginated = async (req: Request, res: Response) => {
  try {
    const query = res.locals.validatedQuery as {
      page: number;
      limit: number;
      idAno?: number;
      idSeccion?: number;
      idMateria?: number;
      idEstudiante?: number;
      lapsoId?: number;
      fecha?: string;
      mes?: string;
      startDate?: string;
      endDate?: string;
      estado?: EstadoAsistencia;
      search?: string;
    };
    if (query.idAno && !(await assertCoordinadorSeccionalAno(req, res, query.idAno, 'asistencia'))) {
      return;
    }
    res.json(
      await db.getAsistenciaPaginated({
        ...query,
        allowedAnos: await resolveAllowedAnosScope(req),
      })
    );
  } catch (e: any) {
    sendInternalError(res, 'GET /asistencia/general', e, 'Error al consultar el historial de asistencia.');
  }
};

apiRouter.get(
  '/asistencia/general',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateQuery(attendanceHistoryQuerySchema),
  handleGetAttendanceHistoryPaginated
);

apiRouter.get(
  '/attendance/history',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateQuery(attendanceHistoryQuerySchema),
  handleGetAttendanceHistoryPaginated
);

const handleRegistrarAsistenciaBatch = async (req: Request, res: Response) => {
  try {
    const { idMateria, fecha, records } = req.body;
    if (
      !(await ensureActiveLapsoOrBlock(req, res, {
        entidad: 'asistencia',
        idEntidad: idMateria,
        message: db.NO_ACTIVE_LAPSO_ATTENDANCE_ERROR,
        operacion: 'registrar_asistencia_batch',
        detalles: { idMateria, fecha },
      }))
    ) {
      return;
    }

    const todayStr = getLocalTodayDateString();
    if (fecha > todayStr) {
      return res.status(400).json({
        error: `No se puede registrar asistencia para una fecha futura (${fecha}).`,
        code: 'FUTURE_ATTENDANCE_DATE',
      });
    }

    const activeLapso = await db.getActiveLapso();
    if (activeLapso && (fecha < activeLapso.fechaInicio || fecha > activeLapso.fechaFin)) {
      return res.status(400).json({
        error: `La fecha ${fecha} está fuera del rango vigente del ${activeLapso.nombre} (${activeLapso.fechaInicio} al ${activeLapso.fechaFin}).`,
        code: 'DATE_OUTSIDE_ACTIVE_LAPSO',
      });
    }

    const nonWorkingCheck = await db.verificarDiaNoLaborable(fecha);
    if (nonWorkingCheck.esNoLaborable) {
      return res.status(400).json({
        error: `Sin actividades escolares: ${nonWorkingCheck.motivo}`,
        code: 'NON_WORKING_DAY',
        check: nonWorkingCheck,
      });
    }

    const studentIds = Array.isArray(records)
      ? records
          .map((r: any) => Number(r.idEstudiante))
          .filter((id: number) => Number.isInteger(id) && id > 0)
      : undefined;

    const ownership = await validateDocenteOwnership(req, Number(idMateria), {
      fecha,
      studentIds,
    });
    if (!ownership.allowed) {
      return res.status(403).json({ error: ownership.reason });
    }

    // Restricción RBAC: Los docentes (titulares y suplentes) pueden marcar "Justificado" en el pase de lista,
    // pero "Reposo Médico" sigue reservado exclusivamente a Coordinación / Dirección.
    if (req.user?.rol === 'docente' || req.user?.rol === 'docente_suplente') {
      const existingDayRecords = await db.getAsistencia({
        idMateria: Number(idMateria),
        fecha,
      });
      const existingByStudent = new Map(existingDayRecords.map((r) => [r.idEstudiante, r]));
      const unauthorizedMedicalLeaves = (
        records as Array<{ idEstudiante: number; estado: EstadoAsistencia }>
      ).filter((r) => {
        if (r.estado !== 'Reposo Médico') return false;
        const existing = existingByStudent.get(Number(r.idEstudiante));
        // Permitir únicamente conservar el mismo estado si ya fue validado previamente por Coordinación
        return !existing || existing.estado !== 'Reposo Médico';
      });

      if (unauthorizedMedicalLeaves.length > 0) {
        await db.logAuditEvent({
          ...getAuditAuthorFromReq(req),
          accion: 'INTENTO_JUSTIFICACION_ASISTENCIA_DENEGADO',
          entidad: 'asistencia',
          idEntidad: idMateria,
          detalles: {
            idMateria,
            fecha,
            rolPresente: req.user.rol,
            motivo:
              'Un docente intentó registrar estado Reposo Médico sin permisos de Coordinación.',
          },
        });
        return res.status(403).json({
          error:
            'Acceso denegado: Solo los roles de Coordinador o Director pueden registrar reposos médicos con soporte.',
          code: 'FORBIDDEN_JUSTIFICATION_ROLE',
        });
      }
    }

    const actorNombre = req.user
      ? `${req.user.nombre} ${req.user.apellidos || ''}`.trim()
      : 'Sistema';
    const author = getAuditAuthorFromReq(req);

    // Persistencia consolidada en una única transacción atómica: asistencia + auditLogs + notificacionesRepresentante
    const batchResult = await db.registrarAsistenciaBatch(Number(idMateria), fecha, records, {
      actorId: req.user?.id,
      actorNombre,
      actorRol: req.user?.rol,
      suplenciaInfo: ownership.suplenciaInfo ?? null,
      auditAuthor: author,
      buildNotification: buildAttendanceNotificationDetails,
    });

    // Difusión pública opcional en canal único de Telegram (solo resumen de sección/materia, sin PII)
    if (batchResult.updatedCount > 0 && batchResult.telegramSummary) {
      void announceAttendancePassToTelegram({
        ...batchResult.telegramSummary,
        fecha,
      });
    }

    // Lectura ligera en memoria para despacho Web Push acotado dentro de la petición HTTP
    const pushPayload = await db.getPushDispatchPayloadForBatch(
      Number(idMateria),
      batchResult.changedRecords
    );

    let pushSent = 0;
    let pushFailed = 0;
    let pushTimedOut = false;

    if (pushPayload.subscriptions.length > 0 && pushPayload.records.length > 0) {
      const dispatch = await runBoundedPushDispatch(`asistencia_batch_${idMateria}`, 10_000, () =>
        dispatchAttendancePushNotificationsDirect({
          idMateria: pushPayload.idMateria,
          nombreMateria: pushPayload.nombreMateria,
          fecha,
          records: pushPayload.records,
          subscriptions: pushPayload.subscriptions,
          author,
          context: 'asistencia_batch',
        })
      );
      if (dispatch.completed && dispatch.result) {
        pushSent = dispatch.result.sent;
        pushFailed = dispatch.result.failed;
      } else {
        pushTimedOut = dispatch.timedOut;
      }
    }

    res.json({
      success: true,
      count: batchResult.updatedCount,
      updatedCount: batchResult.updatedCount,
      skippedCount: batchResult.skippedCount,
      skippedStudents: batchResult.skippedStudents,
      pushSent,
      pushFailed,
      pushTimedOut,
    });
  } catch (e: any) {
    const statusCode =
      e instanceof db.NoActiveLapsoError || e?.code === db.NO_ACTIVE_LAPSO_ERROR_CODE || e?.status === 409
        ? 409
        : 400;
    res.status(statusCode).json({
      error: e.message,
      ...(e?.code ? { code: e.code } : {}),
    });
  }
};

apiRouter.post(
  '/asistencia/batch',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional', 'docente', 'docente_suplente'),
  validateBody(asistenciaBatchSchema),
  handleRegistrarAsistenciaBatch
);

apiRouter.post(
  '/attendance/batch',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional', 'docente', 'docente_suplente'),
  validateBody(asistenciaBatchSchema),
  handleRegistrarAsistenciaBatch
);

const handleUpdateAsistenciaJustificacion = async (req: Request, res: Response) => {
  try {
    const idAsistencia = res.locals.validatedParams.id as number;

    if (!req.user) {
      return res.status(401).json({ error: 'No autenticado.' });
    }

    if (isCoordinadorSeccional(req.user)) {
      const existing = await db.getAsistenciaById(idAsistencia);
      if (!existing) {
        return res.status(404).json({ error: 'Registro de asistencia no encontrado.' });
      }
      if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'asistencia'))) {
        return;
      }
    }

    if (
      !(await ensureActiveLapsoOrBlock(req, res, {
        entidad: 'asistencia',
        idEntidad: idAsistencia,
        message: db.NO_ACTIVE_LAPSO_ATTENDANCE_ERROR,
        operacion: 'actualizar_justificacion_asistencia',
      }))
    ) {
      return;
    }

    const { estado, motivoJustificacion, numeroJustificante, fechaRecepcionDocumento } = req.body;
    const actorNombre = `${req.user.nombre} ${req.user.apellidos || ''}`.trim();
    const author = getAuditAuthorFromReq(req);

    // Persistencia consolidada en una única transacción atómica: actualización + auditoría + bandeja representante
    const updated = await db.updateAsistenciaJustificacion(
      idAsistencia,
      {
        estado,
        motivoJustificacion,
        numeroJustificante: numeroJustificante || null,
        fechaRecepcionDocumento: fechaRecepcionDocumento || null,
      },
      {
        id: req.user.id,
        nombre: actorNombre,
        rol: req.user.rol,
      },
      {
        auditAuthor: author,
        buildNotification: buildAttendanceNotificationDetails,
      }
    );

    if (!updated) {
      return res.status(404).json({ error: 'Registro de asistencia no encontrado.' });
    }

    // Lectura ligera en memoria para despacho Web Push acotado dentro de la petición HTTP
    const pushPayload = await db.getPushDispatchPayloadForBatch(updated.registro.idMateria, [
      updated.registro,
    ]);

    let pushSent = 0;
    let pushFailed = 0;
    let pushTimedOut = false;

    if (pushPayload.subscriptions.length > 0 && pushPayload.records.length > 0) {
      const dispatch = await runBoundedPushDispatch(
        `asistencia_justificacion_${idAsistencia}`,
        10_000,
        () =>
          dispatchAttendancePushNotificationsDirect({
            idMateria: pushPayload.idMateria,
            nombreMateria: pushPayload.nombreMateria,
            fecha: updated.registro.fecha,
            records: pushPayload.records,
            subscriptions: pushPayload.subscriptions,
            author,
            context: 'asistencia_justificacion',
          })
      );
      if (dispatch.completed && dispatch.result) {
        pushSent = dispatch.result.sent;
        pushFailed = dispatch.result.failed;
      } else {
        pushTimedOut = dispatch.timedOut;
      }
    }

    res.json({
      success: true,
      mensaje: 'Registro de asistencia actualizado y auditado correctamente.',
      registro: updated.registro,
      pushSent,
      pushFailed,
      pushTimedOut,
    });
  } catch (e: any) {
    const statusCode =
      e instanceof db.NoActiveLapsoError || e?.code === db.NO_ACTIVE_LAPSO_ERROR_CODE || e?.status === 409
        ? 409
        : 400;
    res.status(statusCode).json({
      error: e.message || 'Error al actualizar el registro de asistencia.',
      ...(e?.code ? { code: e.code } : {}),
    });
  }
};

apiRouter.patch(
  '/asistencia/:id',
  requireAuth,
  requireRole('coordinador', 'coordinador_seccional', 'director'),
  validatePositiveIntParam('id', 'registro de asistencia'),
  validateBody(updateAsistenciaJustificacionSchema),
  handleUpdateAsistenciaJustificacion
);

apiRouter.patch(
  '/attendance/:id',
  requireAuth,
  requireRole('coordinador', 'coordinador_seccional', 'director'),
  validatePositiveIntParam('id', 'registro de asistencia'),
  validateBody(updateAsistenciaJustificacionSchema),
  handleUpdateAsistenciaJustificacion
);

apiRouter.get(
  '/portal/representante/:id',
  requireAuth,
  validatePositiveIntParam('id', 'representante'),
  async (req: Request, res: Response) => {
    try {
      const idRep = res.locals.validatedParams.id as number;
      if (req.authType === 'representante') {
        if (!req.representante || req.representante.idRepresentante !== idRep) {
          return res.status(403).json({
            error: 'Acceso denegado: Solo puede consultar su propio portal de representante.',
          });
        }
      } else if (!req.user || !['director', 'coordinador'].includes(req.user.rol)) {
        return res.status(403).json({ error: 'Acceso denegado al portal de representante.' });
      }

      const data = await db.getPortalRepresentanteData(idRep);
      if (!data) {
        return res.status(404).json({ error: 'Representante no encontrado.' });
      }
      res.json(data);
    } catch (e: any) {
      sendInternalError(res, 'GET /portal/representante/:id', e, 'Error al consultar el portal del representante.');
    }
  }
);

apiRouter.get(
  '/portal/representante/:id/notificaciones',
  requireAuth,
  validatePositiveIntParam('id', 'representante'),
  validateQuery(notificacionesQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const idRep = res.locals.validatedParams.id as number;
      if (req.authType === 'representante') {
        if (!req.representante || req.representante.idRepresentante !== idRep) {
          return res.status(403).json({ error: 'Acceso denegado a notificaciones de otro representante.' });
        }
      } else if (!req.user || !['director', 'coordinador'].includes(req.user.rol)) {
        return res.status(403).json({ error: 'Acceso denegado.' });
      }
      const { unread, limit } = res.locals.validatedQuery as {
        unread: boolean;
        limit: number;
      };
      res.json(await db.getNotificacionesRepresentante(idRep, { onlyUnread: unread, limit }));
    } catch (e: any) {
      sendInternalError(res, 'GET /portal/representante/:id/notificaciones', e, 'Error al consultar las notificaciones.');
    }
  }
);

apiRouter.patch(
  '/portal/representante/:id/notificaciones/leer-todas',
  requireAuth,
  validatePositiveIntParam('id', 'representante'),
  async (req: Request, res: Response) => {
    try {
      const idRep = res.locals.validatedParams.id as number;
      if (
        req.authType !== 'representante' ||
        !req.representante ||
        req.representante.idRepresentante !== idRep
      ) {
        return res.status(403).json({
          error: 'Solo el representante titular puede marcar sus notificaciones como leídas.',
        });
      }
      const result = await db.markTodasNotificacionesLeidas(idRep);
      res.json({ success: true, ...result });
    } catch (e: any) {
      sendInternalError(res, 'PATCH /portal/representante/:id/notificaciones/leer-todas', e, 'Error al actualizar las notificaciones.');
    }
  }
);

apiRouter.patch(
  '/portal/representante/:id/notificaciones/:idNotif/leer',
  requireAuth,
  validatePositiveIntParam('id', 'representante'),
  validatePositiveIntParam('idNotif', 'notificación'),
  async (req: Request, res: Response) => {
    try {
      const idRep = res.locals.validatedParams.id as number;
      const idNotif = res.locals.validatedParams.idNotif as number;
      if (
        req.authType !== 'representante' ||
        !req.representante ||
        req.representante.idRepresentante !== idRep
      ) {
        return res.status(403).json({
          error: 'Solo el representante titular puede marcar su notificación como leída.',
        });
      }
      const updated = await db.markNotificacionLeida(idRep, idNotif);
      if (!updated) {
        return res.status(404).json({ error: 'Notificación no encontrada.' });
      }
      res.json({ success: true, notificacion: updated });
    } catch (e: any) {
      sendInternalError(res, 'PATCH /portal/representante/:id/notificaciones/:idNotif/leer', e, 'Error al marcar la notificación como leída.');
    }
  }
);

// ---------------------------------------------------------------------------
// 6. HORARIOS ESCOLARES & ANTICONFLICTOS
// ---------------------------------------------------------------------------
apiRouter.get(
  '/horarios',
  requireAuth,
  requireStaffSession,
  validateQuery(horariosQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const filters = res.locals.validatedQuery as {
        idAno?: number;
        idSeccion?: number;
        diaSemana?: string;
        idMateria?: number;
        idDocente?: number;
      };
      if (filters.idAno && !(await assertUserAnoScope(req, res, filters.idAno, 'horarios'))) {
        return;
      }
      const isDocenteSuplente = req.authType === 'staff' && req.user?.rol === 'docente_suplente';
      res.json(
        await db.getHorarios({
          ...filters,
          allowedAnos: await resolveAllowedAnosScope(req),
          idSuplenteScope: isDocenteSuplente ? req.user!.id : undefined,
        })
      );
    } catch (e: any) {
      sendInternalError(res, 'GET /horarios', e, 'Error al consultar los horarios escolares.');
    }
  }
);

apiRouter.post(
  '/horarios/validate-conflict',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(validateHorarioConflictSchema),
  async (req: Request, res: Response) => {
    try {
      if (!(await assertCoordinadorSeccionalAno(req, res, req.body.idAno, 'horarios'))) {
        return;
      }
      res.json(await db.detectHorarioConflict(req.body));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/horarios/suggest-slots',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(suggestSlotsSchema),
  async (req: Request, res: Response) => {
    try {
      if (!(await assertCoordinadorSeccionalAno(req, res, req.body.idAno, 'horarios'))) {
        return;
      }
      res.json(await db.suggestConflictFreeSlots(req.body));
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/horarios/auto-resolve',
  requireAuth,
  requireRole('director', 'coordinador'),
  async (req: Request, res: Response) => {
    try {
      const result = await db.autoResolveHorarioConflicts();
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'HORARIOS_AUTORESULETOS',
        entidad: 'horarios',
        detalles: result,
      });
      res.json(result);
    } catch (e: any) {
      sendInternalError(res, 'POST /horarios/auto-resolve', e, 'Error al resolver conflictos de horarios.');
    }
  }
);

apiRouter.post(
  '/horarios',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateBody(createHorarioSchema),
  async (req: Request, res: Response) => {
    try {
      if (!(await assertCoordinadorSeccionalAno(req, res, req.body.idAno, 'horarios'))) {
        return;
      }
      if (isCoordinadorSeccional(req.user)) {
        const mat = await db.getMateriaById(req.body.idMateria);
        if (!mat || !(await assertCoordinadorSeccionalAno(req, res, mat.idAno, 'horarios'))) {
          return;
        }
      }
      const created = await db.createHorario(req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'HORARIO_BLOQUE_CREADO',
        entidad: 'horarios',
        idEntidad: created.idHorario,
        detalles: req.body,
      });
      res.status(201).json(created);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.put(
  '/horarios/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'horario'),
  validateBody(updateHorarioSchema),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      if (isCoordinadorSeccional(req.user)) {
        const existing = await db.getHorarioById(id);
        if (!existing) {
          return res.status(404).json({ error: 'Bloque horario no encontrado.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'horarios'))) {
          return;
        }
        if (
          req.body.idAno !== undefined &&
          !(await assertCoordinadorSeccionalAno(req, res, req.body.idAno, 'horarios'))
        ) {
          return;
        }
        if (req.body.idMateria !== undefined) {
          const mat = await db.getMateriaById(req.body.idMateria);
          if (!mat || !(await assertCoordinadorSeccionalAno(req, res, mat.idAno, 'horarios'))) {
            return;
          }
        }
      }
      const updated = await db.updateHorario(id, req.body);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'HORARIO_BLOQUE_ACTUALIZADO',
        entidad: 'horarios',
        idEntidad: id,
        detalles: { ...req.body, idAno: updated.idAno },
      });
      res.json(updated);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.delete(
  '/horarios/:id',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validatePositiveIntParam('id', 'horario'),
  async (req: Request, res: Response) => {
    try {
      const id = res.locals.validatedParams.id as number;
      let existingAno: number | undefined;
      if (isCoordinadorSeccional(req.user)) {
        const existing = await db.getHorarioById(id);
        if (!existing) {
          return res.status(404).json({ error: 'Bloque horario no encontrado.' });
        }
        if (!(await assertCoordinadorSeccionalAno(req, res, existing.idAno, 'horarios'))) {
          return;
        }
        existingAno = existing.idAno;
      }
      await db.deleteHorario(id);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'HORARIO_BLOQUE_ELIMINADO',
        entidad: 'horarios',
        idEntidad: id,
        ...(existingAno !== undefined ? { detalles: { idAno: existingAno } } : {}),
      });
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

// ---------------------------------------------------------------------------
// 7. AUDITORÍA, RESPALDO & RESTAURACIÓN
// ---------------------------------------------------------------------------
const handleGetAuditLogsPaginated = async (req: Request, res: Response) => {
  try {
    const query = res.locals.validatedQuery as {
      page: number;
      limit: number;
      accion?: string;
      entidad?: string;
      search?: string;
      startDate?: string;
      endDate?: string;
    };
    res.json(
      await db.getAuditLogsPaginated({
        ...query,
        allowedAnos: await resolveAllowedAnosScope(req),
        actorIdScope: isCoordinadorSeccional(req.user) ? req.user?.id : undefined,
      })
    );
  } catch (e: any) {
    sendInternalError(res, 'GET /auditoria', e, 'Error al consultar la bitácora de auditoría.');
  }
};

apiRouter.get(
  '/auditoria',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateQuery(auditLogsQuerySchema),
  handleGetAuditLogsPaginated
);

apiRouter.get(
  '/audit-logs',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateQuery(auditLogsQuerySchema),
  handleGetAuditLogsPaginated
);

apiRouter.get(
  '/backup/status',
  requireAuth,
  requireRole('director'),
  async (_req: Request, res: Response) => {
    try {
      const persistence = await db.getPersistenceRuntimeDiagnostics();
      res.json({
        persistenceMode: persistence.persistenceMode,
        isFirestoreConnected: persistence.isFirestoreConnected,
        hasFirebaseCredentials: persistence.hasFirebaseCredentials,
        firestoreCollectionPath: persistence.firestoreCollectionPath,
        firestoreProjectId: persistence.firestoreProjectId,
        firestoreDatabaseId: persistence.firestoreDatabaseId,
        firestoreLastSyncAt: persistence.firestoreLastSyncAt,
        firestoreStateByteSize: persistence.firestoreStateByteSize,
        firestoreError: persistence.firestoreError,
        firebaseEnvChecklist: persistence.firebaseEnvChecklist,
        isPersistentDataDirConfigured: persistence.isPersistentDataDirConfigured,
        dataDirSource: persistence.dataDirSource,
        resolvedDataDir: persistence.resolvedDataDir,
        backupsDir: persistence.backupsDir,
        dbFileExists: persistence.dbFileExists,
        backupsOnDiskCount: persistence.backupsOnDiskCount,
        latestBackupOnDisk: persistence.latestBackupOnDisk,
        lastInitializationMode: persistence.lastInitializationMode,
        recoveredBackupFile: persistence.recoveredBackupFile,
        hasFixedJwtSecret: hasConfiguredEnvJwtSecret(),
        hasFixedVapidKeys: hasConfiguredEnvVapidKeys(),
        hasPersistedVapidKeysInDb: persistence.hasPersistedVapidKeysInDb,
        hasFixedTelegramEnv: hasConfiguredEnvTelegramCreds(),
        nodeEnv: process.env.NODE_ENV || 'development',
      });
    } catch (e: any) {
      sendInternalError(res, 'GET /backup/status', e, 'Error al consultar estado de persistencia.');
    }
  }
);

apiRouter.get(
  '/backup/stats',
  requireAuth,
  requireRole('director'),
  async (_req: Request, res: Response) => {
    try {
      res.json(await db.getDatabaseStats());
    } catch (e: any) {
      sendInternalError(res, 'GET /backup/stats', e, 'Error al consultar estadísticas de base de datos.');
    }
  }
);

apiRouter.get(
  '/backup/export',
  requireAuth,
  requireRole('director'),
  async (req: Request, res: Response) => {
    const author = getAuditAuthorFromReq(req);
    const fullName = req.user ? `${req.user.nombre} ${req.user.apellidos}`.trim() : undefined;
    try {
      const backup = await db.createFullDatabaseBackup(
        req.user
          ? {
              id: req.user.id,
              email: req.user.email,
              nombre: fullName,
              rol: req.user.rol,
              ipOrigen: author.ipOrigen,
              userAgent: author.userAgent,
            }
          : undefined
      );
      res.json(backup);
    } catch (e: any) {
      await db.recordBackupLogOutcome({
        usuarioId: req.user?.id ?? null,
        usuarioNombre: fullName ?? null,
        usuarioEmail: req.user?.email ?? null,
        rol: req.user?.rol ?? 'director',
        ipOrigen: author.ipOrigen,
        userAgent: author.userAgent,
        tipo: 'completo',
        origen: 'manual',
        estado: 'fallido',
        tamanoBytes: 0,
        totalRegistros: 0,
        detalleError: 'Error interno al generar copia de seguridad completa.',
      });
      sendInternalError(res, 'GET /backup/export', e, 'Error al generar copia de seguridad completa.');
    }
  }
);

apiRouter.get(
  '/backup/logs',
  requireAuth,
  requireRole('director'),
  validateQuery(backupLogsQuerySchema),
  async (_req: Request, res: Response) => {
    try {
      const query = res.locals.validatedQuery as {
        page: number;
        limit: number;
        tipo?: 'completo' | 'cierre_anio';
        origen?: 'manual' | 'previo_cierre';
        estado?: 'exitoso' | 'fallido';
        search?: string;
      };
      res.json(await db.getBackupLogsPaginated(query));
    } catch (e: any) {
      sendInternalError(res, 'GET /backup/logs', e, 'Error al consultar historial de respaldos.');
    }
  }
);

apiRouter.get(
  '/backup/logs/:id/download',
  requireAuth,
  requireRole('director'),
  async (req: Request, res: Response) => {
    try {
      const parsedId = backupLogIdParamSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(400).json({
          error: parsedId.error.issues[0]?.message || 'ID de registro de respaldo inválido.',
        });
        return;
      }

      const { filename, content, log } = await db.readBackupFileByLogId(parsedId.data);
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'BACKUP_HISTORIAL_DESCARGADO',
        entidad: 'backup_logs',
        idEntidad: String(log.id),
        detalles: { filename, tipo: log.tipo, origen: log.origen },
      });

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(content);
    } catch (e: any) {
      const status = e?.statusCode === 404 ? 404 : 400;
      res.status(status).json({ error: e.message || 'No se pudo descargar el respaldo solicitado.' });
    }
  }
);

apiRouter.post(
  '/backup/restore',
  requireAuth,
  requireRole('director'),
  validateBody(restoreBackupSchema),
  async (req: Request, res: Response) => {
    try {
      const author = getAuditAuthorFromReq(req);
      const result = await db.restoreFullDatabaseBackup(req.body, {
        id: req.user?.id,
        email: req.user?.email,
        rol: req.user?.rol,
        ipOrigen: author.ipOrigen,
        userAgent: author.userAgent,
      });
      res.json(result);
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/backup/reset',
  requireAuth,
  requireRole('director'),
  validateBody(resetDatabaseSchema),
  async (req: Request, res: Response) => {
    try {
      const result = await db.resetDatabaseToMasterSeed();
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'REINICIO_SEMILLA_MAESTRA_EJECUTADO',
        entidad: 'DATABASE',
        idEntidad: 'seed_reset',
        detalles: { resultado: result.mensaje },
      });
      res.json(result);
    } catch (e: any) {
      sendInternalError(res, 'POST /backup/reset', e, 'Error al reiniciar el sistema a la semilla maestra.');
    }
  }
);

// ---------------------------------------------------------------------------
// 7.1 MANTENIMIENTO, CIERRE DE AÑO LECTIVO & POLÍTICAS DE RETENCIÓN (DIRECTOR)
// ---------------------------------------------------------------------------
apiRouter.get(
  '/mantenimiento/resumenes-asistencia',
  requireAuth,
  requireRole('director', 'coordinador', 'coordinador_seccional'),
  validateQuery(resumenesAsistenciaQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const query = res.locals.validatedQuery as {
        anioLectivo?: string;
        estudianteId?: number;
        lapsoId?: number;
      };
      const allowedAnos = isCoordinadorSeccional(req.user)
        ? getCoordinadorSeccionalAnos(req.user)
        : undefined;
      res.json(await db.getResumenesAsistencia({ ...query, allowedAnos }));
    } catch (e: any) {
      sendInternalError(res, 'GET /mantenimiento/resumenes-asistencia', e, 'Error al consultar resúmenes consolidados.');
    }
  }
);

apiRouter.post(
  '/mantenimiento/cierre-anio-escolar',
  requireAuth,
  requireRole('director'),
  validateBody(cierreAnioEscolarSchema),
  async (req: Request, res: Response) => {
    try {
      const author = getAuditAuthorFromReq(req);
      const authorInfo = req.user
        ? {
            id: req.user.id,
            email: req.user.email,
            nombre: `${req.user.nombre} ${req.user.apellidos}`.trim(),
            rol: req.user.rol,
            ipOrigen: author.ipOrigen,
            userAgent: author.userAgent,
          }
        : undefined;
      const result = await db.ejecutarCierreAnioEscolar(req.body, authorInfo);
      res.json(result);
    } catch (e: any) {
      res.status(400).json({
        error: e.message || 'Error al procesar el cierre de año escolar y compactación.',
      });
    }
  }
);

apiRouter.post(
  '/mantenimiento/limpiar-antiguos',
  requireAuth,
  requireRole('director'),
  validateBody(limpiarAntiguosSchema),
  async (req: Request, res: Response) => {
    try {
      const result = await db.limpiarDatosAntiguos(req.body, getAuditAuthorFromReq(req));
      res.json(result);
    } catch (e: any) {
      res.status(400).json({
        error: e.message || 'Error al ejecutar la limpieza de registros antiguos.',
      });
    }
  }
);

// ---------------------------------------------------------------------------
// 8. NOTIFICACIONES WEB PUSH
// ---------------------------------------------------------------------------
apiRouter.get('/push/vapid-public-key', async (_req: Request, res: Response) => {
  try {
    const [publicKey, fingerprint] = await Promise.all([
      getVapidPublicKey(),
      getVapidPublicKeyFingerprint(),
    ]);
    res.json({ publicKey, fingerprint });
  } catch (error: any) {
    console.error('Error getting VAPID public key:', error);
    res.status(500).json({ error: 'No se pudo obtener la clave pública VAPID.' });
  }
});

apiRouter.get('/push/status', requireAuth, async (req: Request, res: Response) => {
  if (req.authType !== 'representante' || !req.representante) {
    return res.json({
      activeDevices: 0,
      currentEndpointActive: false,
      otherAccountsOnEndpoint: 0,
      vapidMismatchDetected: false,
      vapidKeyHash: null,
      lastAuthFailureAt: null,
    });
  }
  const rawEndpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
  const activeVapidHash = await getVapidPublicKeyFingerprint().catch(() => null);
  const status = await db.getPushSubscriptionStatusForRep(
    req.representante.idRepresentante,
    rawEndpoint || undefined,
    activeVapidHash
  );
  res.json(status);
});

apiRouter.post(
  '/push/subscribe',
  requireAuth,
  validateBody(pushSubscriptionSchema),
  async (req: Request, res: Response) => {
    if (req.authType !== 'representante' || !req.representante) {
      return res.status(403).json({
        error: 'Solo representantes autenticados pueden activar alertas push.',
      });
    }
    try {
      const vapidKeyHash = await getVapidPublicKeyFingerprint().catch(() => null);
      const sub = await db.upsertPushSubscription({
        idRepresentante: req.representante.idRepresentante,
        endpoint: req.body.endpoint,
        p256dh: req.body.keys.p256dh,
        auth: req.body.keys.auth,
        userAgent: req.headers['user-agent'] || null,
        vapidKeyHash,
      });
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'PUSH_SUSCRIPCION_REGISTRADA',
        entidad: 'push_subscriptions',
        idEntidad: sub.idSubscription,
      });
      res.json({ success: true, idSubscription: sub.idSubscription });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  }
);

apiRouter.post(
  '/push/rotate',
  pushRotateRateLimiter,
  validateBody(pushRotateSchema),
  async (req: Request, res: Response) => {
    try {
      // Si hay cookie/token vigente, restringir rotación al representante autenticado
      let expectedRepId: number | undefined;
      const token = extractToken(req);
      if (token) {
        const decoded = verifyToken(token);
        if (decoded?.type === 'representante') {
          expectedRepId = decoded.userId;
        }
      }

      const vapidKeyHash = await getVapidPublicKeyFingerprint().catch(() => null);
      const { oldEndpoint, oldKeys, newSubscription } = req.body;
      const result = await db.rotatePushSubscriptionByPreviousKeys({
        oldEndpoint,
        oldP256dh: oldKeys.p256dh,
        oldAuth: oldKeys.auth,
        newEndpoint: newSubscription.endpoint,
        newP256dh: newSubscription.keys.p256dh,
        newAuth: newSubscription.keys.auth,
        userAgent: req.headers['user-agent'] || null,
        expectedRepId,
        vapidKeyHash,
      });

      if (!result.rotated) {
        return res.status(401).json({
          error: 'No se pudo validar la suscripción previa para rotación silenciosa.',
          code: 'ROTATION_UNAUTHORIZED',
        });
      }

      await db.logAuditEvent({
        idUsuario: result.idRepresentante ?? null,
        rol: 'representante',
        accion: 'PUSH_SUSCRIPCION_ROTADA',
        entidad: 'push_subscriptions',
        idEntidad: result.idSubscription,
        ipOrigen: req.ip || req.socket.remoteAddress || null,
        userAgent: req.headers['user-agent'] || null,
      });

      return res.json({ success: true, idSubscription: result.idSubscription });
    } catch (e: any) {
      return res.status(400).json({ error: e.message || 'Error rotando suscripción push.' });
    }
  }
);

apiRouter.post(
  '/push/unsubscribe',
  requireAuth,
  validateBody(pushUnsubscribeSchema),
  async (req: Request, res: Response) => {
    if (req.authType !== 'representante' || !req.representante) {
      return res.json({ success: false, removed: false, remainingOnEndpoint: 0 });
    }
    const removed = await db.deactivatePushSubscriptionForRep(
      req.body.endpoint,
      req.representante.idRepresentante
    );
    const remainingOnEndpoint = await db.countActiveSubscriptionsForEndpoint(
      req.body.endpoint,
      req.representante.idRepresentante
    );
    res.json({ success: true, removed, remainingOnEndpoint });
  }
);

apiRouter.post(
  '/push/test',
  requireAuth,
  validateBody(pushTestSchema),
  async (req: Request, res: Response) => {
    if (req.authType !== 'representante' || !req.representante) {
      return res.status(403).json({
        error: 'Solo representantes autenticados pueden probar alertas push.',
      });
    }
    try {
      const subs = await db.getPushSubscriptionsForRep(req.representante.idRepresentante);
      if (subs.length === 0) {
        return res.status(400).json({
          error: 'No hay dispositivos suscritos para este representante. Active las alertas push primero.',
        });
      }

      const currentEndpoint =
        typeof req.body?.currentEndpoint === 'string' ? req.body.currentEndpoint.trim() : '';
      const repNombre = `${req.representante.nombres} ${req.representante.apellidos}`.trim();
      const result = await sendTestPushToSubscriptions(subs, repNombre, getAuditAuthorFromReq(req));
      const currentEndpointExpired = currentEndpoint
        ? result.expiredEndpoints.includes(currentEndpoint)
        : false;

      res.json({
        success: result.sent > 0,
        sent: result.sent,
        failed: result.failed,
        totalDevices: subs.length,
        expiredRemoved: result.metrics.eliminados410,
        expiredEndpoints: result.expiredEndpoints,
        currentEndpointExpired,
        message:
          result.sent > 0
            ? `Notificación de prueba enviada a ${result.sent} dispositivo(s).`
            : `No se pudo entregar la notificación de prueba${result.lastError ? `: ${result.lastError}` : '.'}`,
      });
    } catch (e: any) {
      sendInternalError(res, 'POST /push/test', e, 'Error al enviar notificación de prueba.');
    }
  }
);

apiRouter.get(
  '/push/milestones/status',
  requireAuth,
  requireRole('director', 'coordinador'),
  async (_req: Request, res: Response) => {
    try {
      const clock = getSchoolClockInTimezone();
      const [targets, recentHistory] = await Promise.all([
        db.getMilestonePushTargets(),
        db.getMilestoneDispatches(20),
      ]);
      res.json({
        targetDevices: targets.targetDevices,
        targetRepresentantes: targets.targetRepresentantes,
        serverSchoolTime: clock.timeHHMM,
        serverSchoolDate: clock.dateYmd,
        timezone: clock.timezone,
        recentHistory,
      });
    } catch (e: any) {
      sendInternalError(
        res,
        'GET /push/milestones/status',
        e,
        'Error al consultar estado de hitos push.'
      );
    }
  }
);

apiRouter.post(
  '/push/milestones/trigger',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(triggerMilestonePushSchema),
  async (req: Request, res: Response) => {
    try {
      const { tipo, mensajePersonalizado } = req.body as {
        tipo: 'entrada' | 'receso' | 'salida';
        mensajePersonalizado?: string;
      };
      if (
        !(await ensureActiveLapsoOrBlock(req, res, {
          entidad: 'push_notifications',
          idEntidad: tipo,
          message: db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR,
          operacion: 'disparar_hito_push_manual',
          detalles: { tipo },
        }))
      ) {
        return;
      }
      const result = await enqueueManualMilestonePush(tipo, {
        mensajePersonalizado,
        author: getAuditAuthorFromReq(req),
      });
      res.status(result.queued ? 202 : 200).json(result);
    } catch (e: any) {
      const statusCode =
        e instanceof db.NoActiveLapsoError || e?.code === db.NO_ACTIVE_LAPSO_ERROR_CODE || e?.status === 409
          ? 409
          : 400;
      res.status(statusCode).json({
        error: e.message || 'Error al disparar notificación de hito.',
        ...(e?.code ? { code: e.code } : {}),
      });
    }
  }
);

apiRouter.post(
  '/entrada-institucional/disparar',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(entradaInstitucionalTriggerSchema),
  async (req: Request, res: Response) => {
    try {
      const { mensajePersonalizado } = (req.body || {}) as {
        mensajePersonalizado?: string;
      };
      if (
        !(await ensureActiveLapsoOrBlock(req, res, {
          entidad: 'push_notifications',
          idEntidad: 'entrada',
          message: db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR,
          operacion: 'disparar_entrada_institucional_manual',
          detalles: { tipo: 'entrada' },
        }))
      ) {
        return;
      }
      const result = await enqueueManualMilestonePush('entrada', {
        mensajePersonalizado,
        author: getAuditAuthorFromReq(req),
      });
      res.status(result.queued ? 202 : 200).json(result);
    } catch (e: any) {
      const statusCode =
        e instanceof db.NoActiveLapsoError || e?.code === db.NO_ACTIVE_LAPSO_ERROR_CODE || e?.status === 409
          ? 409
          : 400;
      res.status(statusCode).json({
        error: e.message || 'Error al disparar notificación de entrada institucional.',
        ...(e?.code ? { code: e.code } : {}),
      });
    }
  }
);

apiRouter.post(
  '/push/test-load',
  requireAuth,
  requireRole('director'),
  loadTestRateLimiter,
  validateBody(testPushLoadSchema),
  async (req: Request, res: Response) => {
    try {
      const { totalObjetivos, chunkSize, chunkDelayMs } = (req.body || {}) as {
        totalObjetivos?: number;
        chunkSize?: number;
        chunkDelayMs?: number;
      };
      const report = await testPushLoad({
        totalObjetivos: totalObjetivos ?? 3000,
        chunkSize: chunkSize ?? 35,
        chunkDelayMs: chunkDelayMs ?? 75,
      });

      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'PUSH_TEST_CARGA_SIMULADA',
        entidad: 'push_notifications',
        idEntidad: 'testPushLoad',
        detalles: {
          ...report.metricasDespacho,
          heapUsedAntesMB: report.memoriaRAM.heapUsedAntesMB,
          heapUsedDespuesMB: report.memoriaRAM.heapUsedDespuesMB,
          excepcionesNoCapturadas: report.estabilidad.excepcionesNoCapturadas,
        },
      });

      res.json(report);
    } catch (e: any) {
      const status = String(e?.message || '').includes('en ejecución') ? 409 : 500;
      res.status(status).json({ error: e.message || 'Error ejecutando prueba de carga simulada.' });
    }
  }
);

const handleGetTelegramConfig = async (_req: Request, res: Response) => {
  try {
    const status = await getTelegramChannelConfigStatus();
    res.json(status);
  } catch (e: any) {
    sendInternalError(
      res,
      'GET /telegram/config',
      e,
      'No se pudo consultar la configuración del canal institucional de Telegram.'
    );
  }
};

apiRouter.get(
  '/telegram/config',
  requireAuth,
  requireRole('director', 'coordinador'),
  handleGetTelegramConfig
);

apiRouter.get(
  '/telegram/status',
  requireAuth,
  requireRole('director', 'coordinador'),
  handleGetTelegramConfig
);

apiRouter.put(
  '/telegram/config',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(updateTelegramConfigSchema),
  async (req: Request, res: Response) => {
    try {
      const {
        enabled,
        botToken,
        channelId,
        events,
        clearCredentials,
        useEnvDefaults,
      } = req.body as {
        enabled?: boolean;
        botToken?: string;
        channelId?: string;
        events?: Partial<{
          entrada: boolean;
          asistenciaSeccion: boolean;
          horaLibre: boolean;
          receso: boolean;
          salida: boolean;
          diasFeriados: boolean;
        }>;
        clearCredentials?: boolean;
        useEnvDefaults?: boolean;
      };

      const { status, tokenUpdated } = await updateTelegramChannelConfig({
        enabled,
        botToken,
        channelId,
        events,
        clearCredentials,
        useEnvDefaults,
      });

      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: status.notificationsEnabled
          ? 'TELEGRAM_CONFIG_ACTUALIZADA'
          : 'TELEGRAM_CONFIG_DESACTIVADA',
        entidad: 'telegram_channel',
        idEntidad: 'institutional_board',
        detalles: {
          configured: status.configured,
          notificationsEnabled: status.notificationsEnabled,
          hasBotToken: status.hasBotToken,
          hasChannelId: status.hasChannelId,
          channelId: status.channelId || null,
          institutionFilterId: status.institutionFilterId || null,
          institutionDisplayName: status.institutionDisplayName,
          events: status.events,
          source: status.source,
          tokenUpdated,
          cleared: Boolean(clearCredentials),
          useEnvDefaults: Boolean(useEnvDefaults),
        },
      });

      const message = clearCredentials
        ? 'Credenciales de Telegram eliminadas y notificaciones desactivadas.'
        : !status.configured
        ? `Configuración guardada. Las notificaciones permanecen desactivadas porque falta configurar: ${status.missing
            .map((m) => (m === 'TELEGRAM_BOT_TOKEN' ? 'Token del Bot' : 'ID del Canal'))
            .join(' y ')}.`
        : status.notificationsEnabled
        ? 'Configuración de Telegram guardada y notificaciones activadas.'
        : 'Configuración de Telegram guardada con notificaciones desactivadas.';

      res.json({
        success: true,
        status,
        message,
      });
    } catch (e: any) {
      sendInternalError(
        res,
        'PUT /telegram/config',
        e,
        'No se pudo actualizar la configuración del canal de Telegram.'
      );
    }
  }
);

apiRouter.delete(
  '/telegram/config',
  requireAuth,
  requireRole('director', 'coordinador'),
  async (req: Request, res: Response) => {
    try {
      const { status } = await updateTelegramChannelConfig({ clearCredentials: true });
      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'TELEGRAM_CONFIG_DESACTIVADA',
        entidad: 'telegram_channel',
        idEntidad: 'institutional_board',
        detalles: {
          configured: status.configured,
          notificationsEnabled: status.notificationsEnabled,
          cleared: true,
        },
      });
      res.json({
        success: true,
        status,
        message: 'Credenciales de Telegram eliminadas y notificaciones desactivadas.',
      });
    } catch (e: any) {
      sendInternalError(
        res,
        'DELETE /telegram/config',
        e,
        'No se pudo desactivar la configuración de Telegram.'
      );
    }
  }
);

apiRouter.post(
  '/telegram/test',
  requireAuth,
  requireRole('director', 'coordinador'),
  async (req: Request, res: Response) => {
    try {
      const status = await getTelegramChannelConfigStatus();
      if (!status.configured) {
        return res.status(400).json({
          ok: false,
          configured: false,
          notificationsEnabled: false,
          missing: status.missing,
          error: `Canal de Telegram desactivado: falta configurar ${status.missing
            .map((m) => (m === 'TELEGRAM_BOT_TOKEN' ? 'Token del Bot' : 'ID del Canal'))
            .join(' y ')}.`,
        });
      }

      if (!status.notificationsEnabled) {
        return res.status(400).json({
          ok: false,
          configured: true,
          notificationsEnabled: false,
          missing: [],
          error: 'Las notificaciones por Telegram están desactivadas. Actívalas y guarda para enviar una prueba.',
        });
      }

      const config = await db.getConfiguracion();
      const actorNombre = req.user
        ? `${req.user.nombre} ${req.user.apellidos || ''}`.trim()
        : undefined;

      const result = await sendTelegramTestAnnouncement({
        institutionId: config.institutionId || config.codigoPlantel,
        institutionName: config.nombreInstitucion,
        nombreInstitucion: config.nombreInstitucion,
        actorNombre,
      });

      const refreshedStatus = await getTelegramChannelConfigStatus();

      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'TELEGRAM_CANAL_TEST',
        entidad: 'telegram_channel',
        idEntidad: 'institutional_board',
        detalles: {
          ok: result.ok,
          skipped: Boolean(result.skipped),
          reason: result.reason ?? null,
          institutionId: config.institutionId || config.codigoPlantel || null,
          institutionName: refreshedStatus.institutionDisplayName || config.nombreInstitucion,
          statusCode: result.statusCode ?? null,
          error: result.error ?? null,
        },
      });

      if (!result.ok) {
        return res.status(502).json({
          ok: false,
          configured: true,
          notificationsEnabled: true,
          missing: [],
          statusCode: result.statusCode ?? null,
          status: refreshedStatus,
          error: result.error || 'Telegram no pudo entregar el mensaje de prueba.',
        });
      }

      return res.json({
        ok: true,
        configured: true,
        notificationsEnabled: true,
        missing: [],
        status: refreshedStatus,
        message: `Aviso de prueba publicado correctamente en el canal de Telegram (${refreshedStatus.institutionDisplayName}).`,
      });
    } catch (e: any) {
      return sendInternalError(
        res,
        'POST /telegram/test',
        e,
        'Error al verificar la conexión con el canal institucional de Telegram.'
      );
    }
  }
);

apiRouter.post(
  '/telegram/broadcast',
  requireAuth,
  requireRole('director', 'coordinador'),
  validateBody(telegramBroadcastSchema),
  async (req: Request, res: Response) => {
    try {
      const status = await getTelegramChannelConfigStatus();
      if (!status.configured) {
        return res.status(400).json({
          ok: false,
          configured: false,
          notificationsEnabled: false,
          missing: status.missing,
          error: `Canal de Telegram sin configurar: falta ${status.missing
            .map((m) => (m === 'TELEGRAM_BOT_TOKEN' ? 'Token del Bot' : 'ID del Canal'))
            .join(' y ')}.`,
        });
      }

      if (!status.notificationsEnabled) {
        return res.status(400).json({
          ok: false,
          configured: true,
          notificationsEnabled: false,
          missing: [],
          error: 'Las notificaciones de Telegram están desactivadas. Actívalas primero para publicar comunicados.',
        });
      }

      const { title, message } = req.body as { title?: string; message: string };
      const config = await db.getConfiguracion();
      const actorNombre = req.user
        ? `${req.user.nombre} ${req.user.apellidos || ''}`.trim()
        : undefined;

      const result = await sendTelegramCustomBroadcast({
        institutionId: config.institutionId || config.codigoPlantel,
        institutionName: config.nombreInstitucion,
        title,
        message,
        actorNombre,
      });

      const refreshedStatus = await getTelegramChannelConfigStatus();

      await db.logAuditEvent({
        ...getAuditAuthorFromReq(req),
        accion: 'TELEGRAM_COMUNICADO_PERSONALIZADO',
        entidad: 'telegram_channel',
        idEntidad: 'institutional_board',
        detalles: {
          ok: result.ok,
          skipped: Boolean(result.skipped),
          reason: result.reason ?? null,
          titulo: title?.trim() || 'Comunicado Institucional',
          longitudMensaje: message.trim().length,
          institutionId: config.institutionId || config.codigoPlantel || null,
          institutionName: refreshedStatus.institutionDisplayName || config.nombreInstitucion,
          statusCode: result.statusCode ?? null,
          error: result.error ?? null,
        },
      });

      if (!result.ok) {
        return res.status(502).json({
          ok: false,
          configured: true,
          notificationsEnabled: true,
          statusCode: result.statusCode ?? null,
          status: refreshedStatus,
          error: result.error || 'Telegram rechazó el comunicado institucional.',
        });
      }

      return res.json({
        ok: true,
        configured: true,
        notificationsEnabled: true,
        status: refreshedStatus,
        message: `Comunicado institucional publicado en Telegram para ${refreshedStatus.institutionDisplayName}.`,
      });
    } catch (e: any) {
      return sendInternalError(
        res,
        'POST /telegram/broadcast',
        e,
        'Error al publicar el comunicado en el canal institucional de Telegram.'
      );
    }
  }
);

apiRouter.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint de API no encontrado.' });
});
