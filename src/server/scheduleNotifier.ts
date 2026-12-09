import * as db from './localDb.ts';
import {
  dispatchMilestonePushNotifications,
  dispatchDeparturePushNotificationsDirect,
  buildMilestoneNotificationDetails,
  buildDepartureNotificationDetails,
  runBoundedPushDispatch,
  type PushAuditAuthor,
} from './pushService.ts';
import {
  announceMilestoneToTelegram,
  announceSalidaRuleToTelegram,
} from './telegramChannelService.ts';

const DEFAULT_SCHOOL_TIMEZONE = process.env.SCHOOL_TIMEZONE || 'America/Caracas';

export interface SchoolClock {
  timezone: string;
  dateYmd: string;
  timeHHMM: string;
  minutesOfDay: number;
  dayName: string;
  isWeekend: boolean;
}

export function getSchoolClockInTimezone(date: Date = new Date()): SchoolClock {
  const timezone = DEFAULT_SCHOOL_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
      hourCycle: 'h23',
    }).formatToParts(date);

    const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const year = getPart('year');
    const month = getPart('month');
    const day = getPart('day');
    let hour = getPart('hour');
    if (hour === '24') hour = '00';
    const minute = getPart('minute');
    const weekdayShort = getPart('weekday').toLowerCase();

    const dayMap: Record<string, string> = {
      mon: 'Lunes',
      tue: 'Martes',
      wed: 'Miércoles',
      thu: 'Jueves',
      fri: 'Viernes',
      sat: 'Sábado',
      sun: 'Domingo',
    };
    const dayName = dayMap[weekdayShort.slice(0, 3)] || 'Lunes';
    const isWeekend = dayName === 'Sábado' || dayName === 'Domingo';
    const timeHHMM = `${hour}:${minute}`;
    const minutesOfDay = Number(hour) * 60 + Number(minute);

    return {
      timezone,
      dateYmd: `${year}-${month}-${day}`,
      timeHHMM,
      minutesOfDay,
      dayName,
      isWeekend,
    };
  } catch {
    // Fallback determinístico en UTC-4 (America/Caracas sin DST) si Intl falla en el runtime
    const ve = new Date(date.getTime() - 4 * 60 * 60 * 1000);
    const year = ve.getUTCFullYear();
    const month = String(ve.getUTCMonth() + 1).padStart(2, '0');
    const day = String(ve.getUTCDate()).padStart(2, '0');
    const hour = String(ve.getUTCHours()).padStart(2, '0');
    const minute = String(ve.getUTCMinutes()).padStart(2, '0');
    const dow = ve.getUTCDay();
    const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    return {
      timezone: 'America/Caracas',
      dateYmd: `${year}-${month}-${day}`,
      timeHHMM: `${hour}:${minute}`,
      minutesOfDay: ve.getUTCHours() * 60 + ve.getUTCMinutes(),
      dayName: dayNames[dow] || 'Lunes',
      isWeekend: dow === 0 || dow === 6,
    };
  }
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = String(hhmm || '00:00').slice(0, 5).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function buildInstitutionScopeKey(
  institutionId?: string | null,
  institutionName?: string | null
): string {
  const normId = String(institutionId || '').trim().toLowerCase();
  const normName = String(institutionName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return `${normId}::${normName}`;
}

export async function triggerMilestonePush(
  tipo: 'receso' | 'salida',
  options: {
    trigger: 'auto' | 'manual';
    mensajePersonalizado?: string;
    author?: {
      idUsuario?: number | null;
      emailOCedula?: string | null;
      rol?: string | null;
      ipOrigen?: string | null;
      userAgent?: string | null;
    };
  }
): Promise<{
  success: boolean;
  tipo: 'receso' | 'salida';
  trigger: 'auto' | 'manual';
  date: string;
  sentAt: string;
  sent: number;
  failed: number;
  targetRepresentantes: number;
  targetDevices: number;
  expiredRemoved: number;
  duracionMs: number;
  message: string;
}> {
  const activeLapso = await db.getActiveLapso();
  if (!activeLapso) {
    throw new db.NoActiveLapsoError(db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR);
  }

  const clock = getSchoolClockInTimezone();
  const [config, targets] = await Promise.all([
    db.getConfiguracion(),
    db.getMilestonePushTargets(),
  ]);
  const institutionId = config.institutionId || config.codigoPlantel || '';
  const institutionName = config.nombreInstitucion;

  if (options.trigger === 'auto') {
    const claim = await db.tryClaimAutoMilestoneDispatch({
      date: clock.dateYmd,
      tipo,
      sentAt: new Date().toISOString(),
      targetReps: targets.targetRepresentantes,
      institutionId: institutionId || null,
      institutionName,
    });
    if (!claim.claimed) {
      return {
        success: true,
        tipo,
        trigger: 'auto',
        date: clock.dateYmd,
        sentAt: new Date().toISOString(),
        sent: 0,
        failed: 0,
        targetRepresentantes: targets.targetRepresentantes,
        targetDevices: targets.targetDevices,
        expiredRemoved: 0,
        duracionMs: 0,
        message: 'Hito diario ya despachado hoy para esta institución.',
      };
    }
  }

  // Registrar en la bandeja persistente de todos los representantes elegibles (tengan o no push activo)
  if (targets.eligibleRepresentanteIds.length > 0) {
    try {
      const details = buildMilestoneNotificationDetails({
        tipo,
        nombreInstitucion: config.nombreInstitucion,
        horaRecesoInicio: config.horaRecesoInicio,
        horaRecesoFin: config.horaRecesoFin,
        horaSalida: config.horaSalida,
        mensajePersonalizado: options.mensajePersonalizado,
      });
      await db.createNotificacionesRepresentanteBatch(
        targets.eligibleRepresentanteIds.map((repId) => ({
          idRepresentante: repId,
          tipo,
          titulo: details.title,
          mensaje: details.body,
          fechaEvento: clock.dateYmd,
          horaEvento: clock.timeHHMM,
        }))
      );
    } catch (inboxErr) {
      console.warn('[ScheduleNotifier] Error guardando hito en bandeja de notificaciones:', inboxErr);
    }
  }

  let sent = 0;
  let failed = 0;
  let expiredRemoved = 0;
  let fallidosRed = 0;
  let duracionMs = 0;

  if (targets.subscriptions.length > 0) {
    const dispatchRes = await dispatchMilestonePushNotifications({
      tipo,
      nombreInstitucion: config.nombreInstitucion,
      horaRecesoInicio: config.horaRecesoInicio,
      horaRecesoFin: config.horaRecesoFin,
      horaSalida: config.horaSalida,
      mensajePersonalizado: options.mensajePersonalizado,
      trigger: options.trigger,
      subscriptions: targets.subscriptions,
      author: options.author,
    });
    sent = dispatchRes.sent;
    failed = dispatchRes.failed;
    expiredRemoved = dispatchRes.metrics.eliminados410;
    fallidosRed = dispatchRes.metrics.fallidosRed;
    duracionMs = dispatchRes.metrics.duracionMs;
  }

  const sentAt = new Date().toISOString();
  await db.updateMilestoneDispatchResult(
    {
      date: clock.dateYmd,
      tipo,
      sentAt,
      sent,
      failed,
      targetReps: targets.targetRepresentantes,
      trigger: options.trigger,
      institutionId: institutionId || null,
      institutionName,
    },
    {
      idUsuario: options.author?.idUsuario ?? null,
      emailOCedula: options.author?.emailOCedula ?? 'sistema@eduasist.edu',
      rol: options.author?.rol ?? 'sistema',
      accion:
        tipo === 'receso'
          ? options.trigger === 'auto'
            ? 'PUSH_AUTO_RECESO_ENVIADO'
            : 'PUSH_MANUAL_RECESO_ENVIADO'
          : options.trigger === 'auto'
          ? 'PUSH_AUTO_SALIDA_ENVIADO'
          : 'PUSH_MANUAL_SALIDA_ENVIADO',
      entidad: 'push_notifications',
      idEntidad: `${tipo}:${clock.dateYmd}`,
      ipOrigen: options.author?.ipOrigen ?? null,
      userAgent: options.author?.userAgent ?? null,
      detalles: {
        tipo,
        trigger: options.trigger,
        institutionId: institutionId || null,
        institutionName,
        horaConfigurada: tipo === 'receso' ? config.horaRecesoInicio : config.horaSalida,
        targetRepresentantes: targets.targetRepresentantes,
        totalObjetivos: targets.targetDevices,
        enviadosExitosos: sent,
        eliminados410: expiredRemoved,
        fallidosRed,
        duracionMs,
      },
    }
  );

  // Difusión pública opcional en canal único de Telegram (sin PII, fuera de write lock)
  void announceMilestoneToTelegram({
    tipo,
    trigger: options.trigger,
    institutionId,
    institutionName,
    nombreInstitucion: config.nombreInstitucion,
    horaRecesoInicio: config.horaRecesoInicio,
    horaRecesoFin: config.horaRecesoFin,
    horaSalida: config.horaSalida,
    mensajePersonalizado: options.mensajePersonalizado,
  });

  const label = tipo === 'receso' ? 'Aviso de Receso' : 'Aviso de Salida';
  const message =
    targets.targetDevices === 0
      ? `${label} registrado. Actualmente no hay dispositivos de representantes suscritos en secciones activas.`
      : sent > 0
      ? `${label} enviado a ${sent} dispositivo(s) de ${targets.targetRepresentantes} representante(s).`
      : `Se intentó enviar ${label} a ${targets.targetDevices} dispositivo(s), pero falló la entrega.`;

  return {
    success: targets.targetDevices === 0 || sent > 0,
    tipo,
    trigger: options.trigger,
    date: clock.dateYmd,
    sentAt,
    sent,
    failed,
    targetRepresentantes: targets.targetRepresentantes,
    targetDevices: targets.targetDevices,
    expiredRemoved,
    duracionMs,
    message,
  };
}

export async function enqueueManualMilestonePush(
  tipo: 'receso' | 'salida',
  options: {
    mensajePersonalizado?: string;
    author?: {
      idUsuario?: number | null;
      emailOCedula?: string | null;
      rol?: string | null;
      ipOrigen?: string | null;
      userAgent?: string | null;
    };
  }
): Promise<{
  success: boolean;
  queued: boolean;
  tipo: 'receso' | 'salida';
  trigger: 'manual';
  date: string;
  sentAt: string;
  sent: number;
  failed: number;
  targetRepresentantes: number;
  targetDevices: number;
  expiredRemoved: number;
  message: string;
}> {
  const activeLapso = await db.getActiveLapso();
  if (!activeLapso) {
    throw new db.NoActiveLapsoError(db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR);
  }

  const clock = getSchoolClockInTimezone();
  const targets = await db.getMilestonePushTargets();

  if (targets.targetDevices === 0) {
    const syncRes = await triggerMilestonePush(tipo, {
      trigger: 'manual',
      mensajePersonalizado: options.mensajePersonalizado,
      author: options.author,
    });
    return {
      ...syncRes,
      trigger: 'manual',
      queued: false,
    };
  }

  const dispatch = await runBoundedPushDispatch(`hito_manual_${tipo}`, 12_000, () =>
    triggerMilestonePush(tipo, {
      trigger: 'manual',
      mensajePersonalizado: options.mensajePersonalizado,
      author: options.author,
    })
  );

  if (dispatch.completed && dispatch.result) {
    return {
      ...dispatch.result,
      trigger: 'manual',
      queued: false,
    };
  }

  if (dispatch.error) {
    throw new Error(dispatch.error);
  }

  const label = tipo === 'receso' ? 'Aviso de Receso' : 'Aviso de Salida';
  return {
    success: true,
    queued: true,
    tipo,
    trigger: 'manual',
    date: clock.dateYmd,
    sentAt: new Date().toISOString(),
    sent: 0,
    failed: 0,
    targetRepresentantes: targets.targetRepresentantes,
    targetDevices: targets.targetDevices,
    expiredRemoved: 0,
    message: `${label} en curso para ${targets.targetDevices} dispositivo(s) de ${targets.targetRepresentantes} representante(s).`,
  };
}

export async function recordSalidaInboxNotifications(
  payload: Awaited<ReturnType<typeof db.getSalidasPushDispatchPayload>>,
  clock: { dateYmd: string; timeHHMM: string }
): Promise<void> {
  if (!payload.targets.length) return;
  const activeLapso = await db.getActiveLapso();
  if (!activeLapso) return;
  try {
    await db.createNotificacionesRepresentanteBatch(
      payload.targets.map((target) => {
        const { title, body } = buildDepartureNotificationDetails({
          nombreSalida: payload.salida.nombre,
          horaSalida: payload.salida.horaSalida,
          alcanceNombre: payload.salida.nombreNivel || 'Toda la institución',
          nombreInstitucion: payload.nombreInstitucion,
          studentNames: target.estudiantes.map((e) => e.nombre),
        });
        return {
          idRepresentante: target.idRepresentante,
          tipo: 'salida' as const,
          titulo: title,
          mensaje: body,
          fechaEvento: clock.dateYmd,
          horaEvento: clock.timeHHMM,
          metadata: {
            idSalida: payload.salida.idSalida,
            nombreSalida: payload.salida.nombre,
            alcance: payload.salida.nombreNivel || 'Toda la institución',
          },
        };
      })
    );
  } catch (inboxErr) {
    console.warn('[ScheduleNotifier] Error guardando salida en bandeja de notificaciones:', inboxErr);
  }
}

export async function executeSalidaPushNotification(
  idSalida: number,
  motivo: 'auto' | 'manual',
  clockOverride?: { dateYmd: string; timeHHMM: string },
  author?: PushAuditAuthor,
  preloadedPayload?: Awaited<ReturnType<typeof db.getSalidasPushDispatchPayload>>,
  skipInboxPersist: boolean = false
) {
  const activeLapso = await db.getActiveLapso();
  if (!activeLapso) {
    throw new db.NoActiveLapsoError(db.NO_ACTIVE_LAPSO_NOTIFICATION_ERROR);
  }

  const clock = clockOverride || getSchoolClockInTimezone();
  const payload = preloadedPayload || (await db.getSalidasPushDispatchPayload(idSalida));

  if (motivo === 'auto') {
    const claimed = await db.tryClaimAutoSalidaNotification(
      payload.salida.idSalida,
      clock.dateYmd,
      clock.timeHHMM
    );
    if (!claimed) {
      return {
        salida: payload.salida,
        sent: 0,
        failed: 0,
        totalDispositivos: 0,
        totalRepresentantes: 0,
        expiredRemoved: 0,
        fallidosRed: 0,
        duracionMs: 0,
      };
    }
  }

  if (!skipInboxPersist) {
    await recordSalidaInboxNotifications(payload, clock);
  }

  let sent = 0;
  let failed = 0;
  let expiredRemoved = 0;
  let fallidosRed = 0;
  let duracionMs = 0;
  let lastError: string | undefined;

  if (payload.subscriptions.length > 0 && payload.targets.length > 0) {
    const pushRes = await dispatchDeparturePushNotificationsDirect({
      idSalida: payload.salida.idSalida,
      nombreSalida: payload.salida.nombre,
      horaSalida: payload.salida.horaSalida,
      alcanceNombre: payload.salida.nombreNivel || 'Toda la institución',
      nombreInstitucion: payload.nombreInstitucion,
      fecha: clock.dateYmd,
      motivo,
      targets: payload.targets,
      subscriptions: payload.subscriptions,
      author,
    });
    sent = pushRes.sent;
    failed = pushRes.failed;
    expiredRemoved = pushRes.metrics.eliminados410;
    fallidosRed = pushRes.metrics.fallidosRed;
    duracionMs = pushRes.metrics.duracionMs;
    lastError = pushRes.lastError;
  }

  await db.markSalidaNotified(payload.salida.idSalida, clock.dateYmd, clock.timeHHMM, motivo);

  // Difusión pública opcional en canal único de Telegram (sin PII, fuera de write lock)
  void announceSalidaRuleToTelegram({
    institutionId: payload.institutionId,
    institutionName: payload.institutionName,
    nombreInstitucion: payload.nombreInstitucion,
    nombreSalida: payload.salida.nombre,
    horaSalida: payload.salida.horaSalida,
    alcanceNombre: payload.salida.nombreNivel || 'Toda la institución',
    fecha: clock.dateYmd,
    motivo,
  });

  return {
    salida: {
      ...payload.salida,
      ultimaNotificacionFecha: clock.dateYmd,
      ultimaNotificacionHora: clock.timeHHMM,
      ...(motivo === 'auto'
        ? {
            ultimaNotificacionAutoFecha: clock.dateYmd,
            ultimaNotificacionAutoHora: clock.timeHHMM,
          }
        : {}),
    },
    sent,
    failed,
    totalDispositivos: payload.subscriptions.length,
    totalRepresentantes: payload.targets.length,
    expiredRemoved,
    fallidosRed,
    duracionMs,
    lastError,
  };
}

let isCheckingMilestones = false;
let schedulerStarted = false;
let lastVacationSkipLogDate: string | null = null;
let lastTrafficMilestoneEvalMs = 0;
const TRAFFIC_MILESTONE_DEBOUNCE_MS = 25_000;
const inFlightAutoMilestoneKeys = new Set<string>();

export function maybeTriggerMilestoneCheckFromTraffic(): void {
  if (isCheckingMilestones) return;
  const now = Date.now();
  if (now - lastTrafficMilestoneEvalMs < TRAFFIC_MILESTONE_DEBOUNCE_MS) return;
  lastTrafficMilestoneEvalMs = now;

  const clock = getSchoolClockInTimezone();
  if (clock.isWeekend) return;
  // Evaluar en horario escolar amplio (06:00 a 22:30) para evitar trabajo innecesario de madrugada
  if (clock.minutesOfDay < 6 * 60 || clock.minutesOfDay > 22 * 60 + 30) return;

  void checkAndDispatchDailyMilestones().catch(() => {});
}

export async function checkAndDispatchDailyMilestones(): Promise<void> {
  if (isCheckingMilestones) return;
  isCheckingMilestones = true;

  try {
    const clock = getSchoolClockInTimezone();
    if (clock.isWeekend) return;

    const activeLapso = await db.getActiveLapso();
    if (!activeLapso) {
      if (lastVacationSkipLogDate !== clock.dateYmd) {
        lastVacationSkipLogDate = clock.dateYmd;
        console.log(
          `[ScheduleNotifier] Período de vacaciones o receso escolar (${clock.dateYmd}): sin lapso activo. Notificaciones automáticas pausadas.`
        );
      }
      return;
    }

    const nonWorkingCheck = await db.verificarDiaNoLaborable(clock.dateYmd);
    if (nonWorkingCheck.esNoLaborable) return;

    const [config, activeSalidas] = await Promise.all([
      db.getConfiguracion(),
      db.getSalidas(true),
    ]);
    const institutionId = config.institutionId || config.codigoPlantel || '';
    const institutionName = config.nombreInstitucion;
    const institutionScopeKey = buildInstitutionScopeKey(institutionId, institutionName);

    // Ventana tolerante ante reinicios breves de instancia en Cloud Run dentro de la jornada escolar, manteniendo control estricto de envío diario único
    const RECESO_WINDOW_MINUTES = 180;
    const SALIDA_WINDOW_MINUTES = 240;

    if (config.alertaRecesoActiva) {
      const recesoMin = hhmmToMinutes(config.horaRecesoInicio);
      const salidaGlobalMin = hhmmToMinutes(config.horaSalida);
      const recesoEndLimit =
        salidaGlobalMin > recesoMin
          ? Math.min(recesoMin + RECESO_WINDOW_MINUTES, salidaGlobalMin)
          : recesoMin + RECESO_WINDOW_MINUTES;

      const recesoKey = `${clock.dateYmd}:receso:${institutionScopeKey}`;
      if (
        recesoMin > 0 &&
        clock.minutesOfDay >= recesoMin &&
        clock.minutesOfDay <= recesoEndLimit &&
        !inFlightAutoMilestoneKeys.has(recesoKey)
      ) {
        const alreadySent = await db.hasMilestoneDispatchedToday(
          clock.dateYmd,
          'receso',
          'auto',
          { institutionId, institutionName }
        );
        if (!alreadySent) {
          inFlightAutoMilestoneKeys.add(recesoKey);
          try {
            const res = await triggerMilestonePush('receso', { trigger: 'auto' });
            console.log(
              `[ScheduleNotifier] Auto Receso (${clock.dateYmd} ${clock.timeHHMM}): sent=${res.sent}, targets=${res.targetDevices}`
            );
          } finally {
            inFlightAutoMilestoneKeys.delete(recesoKey);
          }
        }
      }
    }

    // Evaluar reglas específicas de salidas institucionales (por nivel o toda la institución)
    for (const s of activeSalidas) {
      if (!s.notificarPush) continue;
      if (s.ultimaNotificacionAutoFecha === clock.dateYmd) continue;

      const salidaRuleKey = `${clock.dateYmd}:salidaRule:${s.idSalida}:${institutionScopeKey}`;
      if (inFlightAutoMilestoneKeys.has(salidaRuleKey)) continue;

      const salidaMins = hhmmToMinutes(s.horaSalida);
      const salidaMaxMins = Math.min(23 * 60 + 59, salidaMins + SALIDA_WINDOW_MINUTES);
      if (
        salidaMins > 0 &&
        clock.minutesOfDay >= salidaMins &&
        clock.minutesOfDay <= salidaMaxMins
      ) {
        inFlightAutoMilestoneKeys.add(salidaRuleKey);
        try {
          const result = await executeSalidaPushNotification(s.idSalida, 'auto', clock, {
            emailOCedula: 'sistema@eduasist.edu',
            rol: 'sistema',
          });
          await db.logAuditEvent({
            emailOCedula: 'sistema@eduasist.edu',
            rol: 'sistema',
            accion: 'SALIDA_PUSH_AUTOMATICA_ENVIADA',
            entidad: 'salidas_institucionales',
            idEntidad: s.idSalida,
            detalles: {
              nombre: s.nombre,
              horaSalida: s.horaSalida,
              fecha: clock.dateYmd,
              institutionId: institutionId || null,
              institutionName,
              totalObjetivos: result.totalDispositivos,
              enviadosExitosos: result.sent,
              eliminados410: result.expiredRemoved,
              fallidosRed: result.fallidosRed,
              duracionMs: result.duracionMs,
            },
          });
        } finally {
          inFlightAutoMilestoneKeys.delete(salidaRuleKey);
        }
      }
    }

    // Evaluar salida global solo si no existe ya una regla institucional global (idAno === null) cubriendo esa hora
    if (config.alertaSalidaActiva) {
      const globalSalidaCoveredByRule = activeSalidas.some(
        (s) =>
          s.notificarPush &&
          s.idAno === null &&
          s.horaSalida.slice(0, 5) === config.horaSalida.slice(0, 5)
      );
      const salidaKey = `${clock.dateYmd}:salida:${institutionScopeKey}`;
      if (!globalSalidaCoveredByRule && !inFlightAutoMilestoneKeys.has(salidaKey)) {
        const salidaMin = hhmmToMinutes(config.horaSalida);
        const salidaMaxMin = Math.min(23 * 60 + 59, salidaMin + SALIDA_WINDOW_MINUTES);
        if (
          salidaMin > 0 &&
          clock.minutesOfDay >= salidaMin &&
          clock.minutesOfDay <= salidaMaxMin
        ) {
          const alreadySent = await db.hasMilestoneDispatchedToday(
            clock.dateYmd,
            'salida',
            'auto',
            { institutionId, institutionName }
          );
          if (!alreadySent) {
            inFlightAutoMilestoneKeys.add(salidaKey);
            try {
              const res = await triggerMilestonePush('salida', { trigger: 'auto' });
              console.log(
                `[ScheduleNotifier] Auto Salida (${clock.dateYmd} ${clock.timeHHMM}): sent=${res.sent}, targets=${res.targetDevices}`
              );
            } finally {
              inFlightAutoMilestoneKeys.delete(salidaKey);
            }
          }
        }
      }
    }
  } catch (err) {
    console.error('[ScheduleNotifier] Error verificando hitos horarios diarios:', err);
  } finally {
    isCheckingMilestones = false;
  }
}

export function startInstitutionalMilestoneScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const timer = setInterval(() => {
    void checkAndDispatchDailyMilestones();
  }, 30_000);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  // Verificación inicial rápida (2s después de arrancar el servidor)
  const bootTimer = setTimeout(() => {
    void checkAndDispatchDailyMilestones();
  }, 2_000);
  if (typeof bootTimer.unref === 'function') {
    bootTimer.unref();
  }
}
