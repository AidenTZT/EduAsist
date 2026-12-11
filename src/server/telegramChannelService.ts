import fs from 'fs';
import path from 'path';
import * as db from './localDb.ts';
import type {
  TelegramAvailableInstitution,
  TelegramEventSwitches,
  TelegramInstitutionalConfig,
  TelegramLastStatus,
} from '../types.ts';
import {
  SCHOOL_TIMEZONE,
  formatDateEs,
  formatDateTimeCaracas,
  formatSchoolTimeRange12h,
  formatSchoolWallTime12h,
  getLocalNowTimeHHMM,
  getLocalTodayDateString,
} from '../lib/utils.ts';

const TELEGRAM_REQUEST_TIMEOUT_MS = 5000;
const TELEGRAM_MAX_TEXT_LENGTH = 4096;
const TELEGRAM_CONFIG_FILE = path.join(db.resolveWritableDataDir(), 'telegram-config.json');
const DEFAULT_PLANTEL_INSTITUTION_NAME = 'Liceo Nacional Bolivariano Gran Mariscal de Ayacucho';

export type TelegramEventType = keyof TelegramEventSwitches;

interface StoredTelegramSecretFile {
  enabled?: boolean;
  /** undefined = heredar de process.env; "" = limpiado explícitamente desde panel; string = configurado desde panel */
  botToken?: string;
  channelId?: string;
  updatedAt: string;
}

export interface TelegramChannelConfigStatus {
  configured: boolean;
  notificationsEnabled: boolean;
  enabled: boolean;
  hasBotToken: boolean;
  hasChannelId: boolean;
  maskedBotToken: string | null;
  channelId: string;
  configChannelId: string;
  source: 'panel' | 'env' | 'none';
  envFallbackAvailable: boolean;
  missing: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'>;
  institutionFilterId: string;
  institutionDisplayName: string;
  events: TelegramEventSwitches;
  lastSentAt: string | null;
  lastStatus: TelegramLastStatus;
  lastError: string | null;
  updatedAt: string;
  currentPlantelId: string;
  currentPlantelName: string;
  availableInstitutions: TelegramAvailableInstitution[];
}

interface ResolvedTelegramRuntimeConfig {
  status: TelegramChannelConfigStatus;
  botToken: string;
  channelId: string;
  dbConfig: TelegramInstitutionalConfig;
}

export interface TelegramAnnouncementResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
  error?: string;
}

let cachedFileConfig: StoredTelegramSecretFile | null | undefined = undefined;
let cachedFileConfigMtimeMs: number | null = null;
let configWriteQueue: Promise<unknown> = Promise.resolve();

function maskBotToken(token: string): string | null {
  const clean = String(token || '').trim();
  if (!clean) return null;
  const colonIdx = clean.indexOf(':');
  if (colonIdx > 0 && clean.length - colonIdx > 6) {
    const botId = clean.slice(0, colonIdx);
    return `${botId}:••••••••••••${clean.slice(-4)}`;
  }
  if (clean.length <= 8) return '••••••••';
  return `••••••••••••${clean.slice(-4)}`;
}

async function readStoredSecretFile(): Promise<StoredTelegramSecretFile | null> {
  try {
    const st = await fs.promises.stat(TELEGRAM_CONFIG_FILE);
    if (cachedFileConfig !== undefined && cachedFileConfigMtimeMs === st.mtimeMs) {
      return cachedFileConfig;
    }

    const raw = await fs.promises.readFile(TELEGRAM_CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredTelegramSecretFile> | null;
    if (parsed && typeof parsed === 'object') {
      cachedFileConfig = {
        ...(typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : {}),
        ...(typeof parsed.botToken === 'string' ? { botToken: parsed.botToken.trim() } : {}),
        ...(typeof parsed.channelId === 'string' ? { channelId: parsed.channelId.trim() } : {}),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
      cachedFileConfigMtimeMs = st.mtimeMs;
      return cachedFileConfig;
    }
    cachedFileConfigMtimeMs = st.mtimeMs;
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      cachedFileConfig = null;
      cachedFileConfigMtimeMs = null;
      return null;
    }
    console.warn('[TelegramChannel] No se pudo leer telegram-config.json; usando valores por defecto.');
  }

  cachedFileConfig = null;
  cachedFileConfigMtimeMs = null;
  return null;
}

async function writeStoredSecretFile(next: StoredTelegramSecretFile | null): Promise<void> {
  const dir = path.dirname(TELEGRAM_CONFIG_FILE);
  await fs.promises.mkdir(dir, { recursive: true });

  if (next === null) {
    try {
      await fs.promises.unlink(TELEGRAM_CONFIG_FILE);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
    cachedFileConfig = null;
    cachedFileConfigMtimeMs = null;
    return;
  }

  const tmpPath = `${TELEGRAM_CONFIG_FILE}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(next, null, 2);
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(tmpPath, 'w', 0o600);
    await fh.writeFile(payload, 'utf8');
    await fh.sync();
  } finally {
    if (fh) await fh.close();
  }

  await fs.promises.rename(tmpPath, TELEGRAM_CONFIG_FILE);
  try {
    await fs.promises.chmod(TELEGRAM_CONFIG_FILE, 0o600);
  } catch {
    // Algunos sistemas de archivos no soportan chmod estricto
  }
  cachedFileConfig = next;
  try {
    const st = await fs.promises.stat(TELEGRAM_CONFIG_FILE);
    cachedFileConfigMtimeMs = st.mtimeMs;
  } catch {
    cachedFileConfigMtimeMs = null;
  }
}

async function resolveEffectiveTelegramConfig(): Promise<ResolvedTelegramRuntimeConfig> {
  const [fileCfg, dbConfig, institutionsInfo] = await Promise.all([
    readStoredSecretFile(),
    db.getTelegramConfigFromDb(),
    db.getAvailableInstitutionsForTelegram(),
  ]);

  const envToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const envChannelId = process.env.TELEGRAM_CHANNEL_ID?.trim() || '';
  const envFallbackAvailable = Boolean(envToken && envChannelId);

  const botToken =
    fileCfg && fileCfg.botToken !== undefined ? fileCfg.botToken.trim() : envToken;

  // Prioridad de canal: override en localDb -> archivo legacy -> variable de entorno
  const dbChannelOverride = dbConfig.channelId.trim();
  const legacyFileChannel =
    fileCfg && fileCfg.channelId !== undefined ? fileCfg.channelId.trim() : undefined;
  const channelId = dbChannelOverride
    ? dbChannelOverride
    : legacyFileChannel !== undefined
    ? legacyFileChannel
    : envChannelId;

  const hasBotToken = Boolean(botToken);
  const hasChannelId = Boolean(channelId);
  const missing: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'> = [];
  if (!hasBotToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (!hasChannelId) missing.push('TELEGRAM_CHANNEL_ID');

  const configured = hasBotToken && hasChannelId;
  const enabled = configured ? dbConfig.enabled : false;
  const notificationsEnabled = configured && enabled;

  const hasPanelOverrides = Boolean(
    dbChannelOverride ||
      (fileCfg &&
        ((fileCfg.botToken !== undefined && fileCfg.botToken !== '') ||
          (fileCfg.channelId !== undefined && fileCfg.channelId !== '')))
  );
  const source: TelegramChannelConfigStatus['source'] = !configured
    ? 'none'
    : hasPanelOverrides
    ? 'panel'
    : 'env';

  const lastStatus: TelegramLastStatus = !notificationsEnabled
    ? 'disabled'
    : dbConfig.lastStatus === 'disabled'
    ? 'ok'
    : dbConfig.lastStatus;

  return {
    botToken,
    channelId,
    dbConfig,
    status: {
      configured,
      notificationsEnabled,
      enabled,
      hasBotToken,
      hasChannelId,
      maskedBotToken: hasBotToken ? maskBotToken(botToken) : null,
      channelId,
      configChannelId: dbChannelOverride,
      source,
      envFallbackAvailable,
      missing,
      institutionFilterId: institutionsInfo.currentPlantelId,
      institutionDisplayName: institutionsInfo.currentPlantelName,
      events: dbConfig.events,
      lastSentAt: dbConfig.lastSentAt,
      lastStatus,
      lastError: dbConfig.lastError,
      updatedAt: dbConfig.updatedAt,
      currentPlantelId: institutionsInfo.currentPlantelId,
      currentPlantelName: institutionsInfo.currentPlantelName,
      availableInstitutions: institutionsInfo.availableInstitutions,
    },
  };
}

export function hasConfiguredEnvTelegramCreds(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHANNEL_ID?.trim());
}

export async function getTelegramChannelConfigStatus(): Promise<TelegramChannelConfigStatus> {
  const resolved = await resolveEffectiveTelegramConfig();
  return resolved.status;
}

export async function updateTelegramChannelConfig(input: {
  enabled?: boolean;
  botToken?: string;
  channelId?: string;
  events?: Partial<TelegramEventSwitches>;
  clearCredentials?: boolean;
  useEnvDefaults?: boolean;
}): Promise<{
  status: TelegramChannelConfigStatus;
  tokenUpdated: boolean;
}> {
  const run = async () => {
    const currentFile = await readStoredSecretFile();

    if (input.useEnvDefaults) {
      await writeStoredSecretFile(null);
      const envToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
      const envChannel = process.env.TELEGRAM_CHANNEL_ID?.trim() || '';
      await db.updateTelegramConfigInDb({
        enabled: Boolean(envToken && envChannel),
        channelId: '',
        lastError: null,
      });
      const resolved = await resolveEffectiveTelegramConfig();
      return {
        status: resolved.status,
        tokenUpdated: false,
      };
    }

    if (input.clearCredentials) {
      const cleared: StoredTelegramSecretFile = {
        enabled: false,
        botToken: '',
        channelId: '',
        updatedAt: new Date().toISOString(),
      };
      await writeStoredSecretFile(cleared);
      await db.updateTelegramConfigInDb({
        enabled: false,
        channelId: '',
        lastStatus: 'disabled',
        lastError: null,
      });
      const resolved = await resolveEffectiveTelegramConfig();
      return {
        status: resolved.status,
        tokenUpdated: true,
      };
    }

    const cleanTokenInput =
      typeof input.botToken === 'string' ? input.botToken.trim() : undefined;
    const cleanChannelInput =
      typeof input.channelId === 'string' ? input.channelId.trim() : undefined;

    let tokenUpdated = false;
    if (cleanTokenInput && cleanTokenInput.length > 0) {
      await writeStoredSecretFile({
        ...(currentFile || {}),
        botToken: cleanTokenInput,
        ...(cleanChannelInput !== undefined ? { channelId: cleanChannelInput } : {}),
        updatedAt: new Date().toISOString(),
      });
      tokenUpdated = true;
    } else if (cleanChannelInput !== undefined && currentFile?.channelId !== undefined) {
      await writeStoredSecretFile({
        ...currentFile,
        channelId: cleanChannelInput,
        updatedAt: new Date().toISOString(),
      });
    }

    const currentResolved = await resolveEffectiveTelegramConfig();
    const effectiveBotPresent = Boolean(
      (cleanTokenInput && cleanTokenInput.length > 0) || currentResolved.botToken
    );
    const effectiveChannelPresent = Boolean(
      cleanChannelInput !== undefined ? cleanChannelInput : currentResolved.channelId
    );
    const willBeConfigured = effectiveBotPresent && effectiveChannelPresent;

    const requestedEnabled =
      input.enabled !== undefined ? Boolean(input.enabled) : currentResolved.dbConfig.enabled;
    const finalEnabled = willBeConfigured ? requestedEnabled : false;

    await db.updateTelegramConfigInDb({
      enabled: finalEnabled,
      ...(cleanChannelInput !== undefined ? { channelId: cleanChannelInput } : {}),
      ...(input.events !== undefined ? { events: input.events } : {}),
      lastStatus: finalEnabled
        ? currentResolved.dbConfig.lastStatus === 'disabled'
          ? 'ok'
          : currentResolved.dbConfig.lastStatus
        : 'disabled',
    });

    const nextResolved = await resolveEffectiveTelegramConfig();
    return {
      status: nextResolved.status,
      tokenUpdated,
    };
  };

  const task = configWriteQueue.then(run, run);
  configWriteQueue = task.catch(() => {});
  return task;
}

function getNowCaracasDisplay(): string {
  return formatDateTimeCaracas(new Date().toISOString());
}

function resolveHeaderInstitutionName(
  currentPlantelName?: string | null,
  fallbackName?: string | null
): string {
  return (
    currentPlantelName?.trim() ||
    fallbackName?.trim() ||
    DEFAULT_PLANTEL_INSTITUTION_NAME
  );
}

/**
 * Envía un aviso general a un único canal institucional de Telegram.
 * Nunca lanza excepciones ni bloquea el flujo principal del sistema.
 * Si falta el bot o el canal, las notificaciones están desactivadas o el tipo de evento
 * está apagado, omite el envío silenciosamente.
 * Nota: Nunca ejecutar dentro de `withWriteLock`.
 */
export async function sendTelegramChannelAnnouncement(
  message: string,
  options?: { eventType?: TelegramEventType; forceTelemetryWrite?: boolean }
): Promise<TelegramAnnouncementResult> {
  const { status, botToken, channelId, dbConfig } = await resolveEffectiveTelegramConfig();

  if (!status.configured) {
    return {
      ok: false,
      skipped: true,
      reason: 'TELEGRAM_NOT_CONFIGURED',
    };
  }

  if (!status.notificationsEnabled) {
    return {
      ok: false,
      skipped: true,
      reason: 'TELEGRAM_DISABLED',
    };
  }

  if (options?.eventType && dbConfig.events[options.eventType] === false) {
    console.info(
      `[TelegramChannel] Envío omitido: el tipo de evento "${options.eventType}" está desactivado en la configuración.`
    );
    return {
      ok: false,
      skipped: true,
      reason: 'EVENT_DISABLED',
    };
  }

  const text = String(message || '').trim().slice(0, TELEGRAM_MAX_TEXT_LENGTH);
  if (!text) {
    return {
      ok: false,
      skipped: true,
      reason: 'EMPTY_MESSAGE',
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, TELEGRAM_REQUEST_TIMEOUT_MS);
  if (typeof timeoutId.unref === 'function') {
    timeoutId.unref();
  }

  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chat_id: channelId,
        text,
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      let description = `HTTP ${response.status}`;
      try {
        const errJson = (await response.json()) as { description?: string };
        if (errJson?.description) {
          description = `HTTP ${response.status}: ${errJson.description}`;
        }
      } catch {
        // Ignorar si el cuerpo de error no es JSON
      }
      console.warn(`[TelegramChannel] Telegram rechazó el aviso (${description}).`);
      await db.recordTelegramSendResultInDb({
        status: 'error',
        sentAt: new Date().toISOString(),
        error: description,
        force: true,
      });
      return {
        ok: false,
        statusCode: response.status,
        error: description,
      };
    }

    await db.recordTelegramSendResultInDb({
      status: 'ok',
      sentAt: new Date().toISOString(),
      error: null,
      force: Boolean(options?.forceTelemetryWrite),
    });

    return {
      ok: true,
      statusCode: response.status,
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    const rawMsg = isAbort
      ? `Timeout tras ${TELEGRAM_REQUEST_TIMEOUT_MS} ms al conectar con Telegram.`
      : err?.message || 'Error de red comunicando con Telegram.';
    const safeMsg = botToken ? String(rawMsg).split(botToken).join('[REDACTED]') : String(rawMsg);
    console.error(`[TelegramChannel] Error enviando aviso al canal: ${safeMsg}`);
    await db.recordTelegramSendResultInDb({
      status: 'error',
      sentAt: new Date().toISOString(),
      error: safeMsg,
      force: true,
    });
    return {
      ok: false,
      error: safeMsg,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function canBroadcastTelegramNow(
  eventType?: TelegramEventType
): Promise<{
  skip?: TelegramAnnouncementResult;
  dbConfig: TelegramInstitutionalConfig;
  currentPlantelName: string;
}> {
  const { status, dbConfig } = await resolveEffectiveTelegramConfig();
  if (!status.configured) {
    return {
      dbConfig,
      currentPlantelName: status.currentPlantelName,
      skip: {
        ok: false,
        skipped: true,
        reason: 'TELEGRAM_NOT_CONFIGURED',
      },
    };
  }
  if (!status.notificationsEnabled) {
    return {
      dbConfig,
      currentPlantelName: status.currentPlantelName,
      skip: {
        ok: false,
        skipped: true,
        reason: 'TELEGRAM_DISABLED',
      },
    };
  }
  if (eventType && dbConfig.events[eventType] === false) {
    console.info(
      `[TelegramChannel] Envío omitido: el tipo de evento "${eventType}" está desactivado en la configuración.`
    );
    return {
      dbConfig,
      currentPlantelName: status.currentPlantelName,
      skip: {
        ok: false,
        skipped: true,
        reason: 'EVENT_DISABLED',
      },
    };
  }
  return {
    dbConfig,
    currentPlantelName: status.currentPlantelName,
  };
}

export async function announceAttendancePassToTelegram(params: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  nombreNivel: string;
  secciones: string[];
  nombreMateria: string;
  docenteNombre: string;
  esSuplencia?: boolean;
  fecha: string;
}): Promise<TelegramAnnouncementResult> {
  const gate = await canBroadcastTelegramNow('asistenciaSeccion');
  if (gate.skip) return gate.skip;

  const seccionesLabel =
    params.secciones.length > 0
      ? params.secciones.map((s) => `Sec. ${s}`).join(', ')
      : 'Sección general';
  const fechaVe = formatDateEs(params.fecha);
  const horaVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const rolDocente = params.esSuplencia ? 'Docente suplente' : 'Docente';
  const institucion = resolveHeaderInstitutionName(
    gate.currentPlantelName,
    params.institutionName ?? params.nombreInstitucion
  );

  const lines = [
    `📋 PASE DE ASISTENCIA REGISTRADO`,
    `🏫 ${institucion}`,
    `🎓 Año/Nivel: ${params.nombreNivel} (${seccionesLabel})`,
    `📘 Materia: ${params.nombreMateria}`,
    `👩‍🏫 ${rolDocente}: ${params.docenteNombre}`,
    `📅 Fecha: ${fechaVe} • 🕒 ${horaVe} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), {
    eventType: 'asistenciaSeccion',
  });
}

export async function announceHoraLibreToTelegram(params: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  nombreNivel: string;
  nombreSeccion: string;
  nombreMateria: string;
  horaBloque?: string | null;
  docenteTitularNombre: string;
  descripcion?: string | null;
  fecha: string;
  horaEvento: string;
}): Promise<TelegramAnnouncementResult> {
  const gate = await canBroadcastTelegramNow('horaLibre');
  if (gate.skip) return gate.skip;

  const institucion = resolveHeaderInstitutionName(
    gate.currentPlantelName,
    params.institutionName ?? params.nombreInstitucion
  );
  const fechaVe = formatDateEs(params.fecha);
  const horaVe = formatSchoolWallTime12h(params.horaEvento || getLocalNowTimeHHMM());
  const bloqueVe = params.horaBloque ? formatSchoolTimeRange12h(params.horaBloque) : '';

  const lines = [
    `⚠️ AVISO DE HORA LIBRE`,
    `🏫 ${institucion}`,
    `🎓 Sección: ${params.nombreNivel} - Sec. ${params.nombreSeccion}`,
    `📘 Materia: ${params.nombreMateria}${bloqueVe ? ` (${bloqueVe})` : ''}`,
    `👩‍🏫 Docente titular: ${params.docenteTitularNombre}`,
    ...(params.descripcion?.trim() ? [`📝 Detalle: ${params.descripcion.trim()}`] : []),
    `📅 Fecha: ${fechaVe} • 🕒 ${horaVe} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), {
    eventType: 'horaLibre',
  });
}

export async function announceMilestoneToTelegram(params: {
  tipo: 'entrada' | 'receso' | 'salida';
  trigger: 'auto' | 'manual';
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  horaEntrada?: string;
  horaRecesoInicio: string;
  horaRecesoFin: string;
  horaSalida: string;
  mensajePersonalizado?: string;
}): Promise<TelegramAnnouncementResult> {
  const eventType: TelegramEventType =
    params.tipo === 'entrada'
      ? 'entrada'
      : params.tipo === 'receso'
      ? 'receso'
      : 'salida';
  const gate = await canBroadcastTelegramNow(eventType);
  if (gate.skip) return gate.skip;

  const institucion = resolveHeaderInstitutionName(
    gate.currentPlantelName,
    params.institutionName ?? params.nombreInstitucion
  );
  const isEntrada = params.tipo === 'entrada';
  const isReceso = params.tipo === 'receso';
  const fechaVe = formatDateEs(getLocalTodayDateString());
  const horaActualVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const entradaHoraVe = formatSchoolWallTime12h(params.horaEntrada || '07:00');
  const recInicioVe = formatSchoolWallTime12h(params.horaRecesoInicio || '09:15');
  const recFinVe = formatSchoolWallTime12h(params.horaRecesoFin || '09:45');
  const salidaHoraVe = formatSchoolWallTime12h(params.horaSalida || '13:00');
  const modoLabel = params.trigger === 'auto' ? 'Automático' : 'Manual';

  const header = isEntrada
    ? '🏫 HORA DE ENTRADA INSTITUCIONAL'
    : isReceso
    ? '☕ INICIO DE RECESO ESCOLAR'
    : '🚪 HORA DE SALIDA INSTITUCIONAL';
  const detalleHorario = isEntrada
    ? `Hora oficial de entrada: ${entradaHoraVe}`
    : isReceso
    ? `Horario de receso: ${recInicioVe} - ${recFinVe}`
    : `Hora oficial de salida: ${salidaHoraVe}`;

  const lines = [
    header,
    `🏫 ${institucion}`,
    `🕒 ${detalleHorario}`,
    ...(params.mensajePersonalizado?.trim()
      ? [`📢 Aviso: ${params.mensajePersonalizado.trim()}`]
      : []),
    `📅 Fecha: ${fechaVe} • Emitido: ${horaActualVe} (${modoLabel} • ${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), { eventType });
}

export async function announceEntradaRuleToTelegram(params: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  nombreEntrada: string;
  horaEntrada: string;
  alcanceNombre: string;
  fecha: string;
  motivo: 'auto' | 'manual';
}): Promise<TelegramAnnouncementResult> {
  const gate = await canBroadcastTelegramNow('entrada');
  if (gate.skip) return gate.skip;

  const institucion = resolveHeaderInstitutionName(
    gate.currentPlantelName,
    params.institutionName ?? params.nombreInstitucion
  );
  const horaEntradaVe = formatSchoolWallTime12h(params.horaEntrada);
  const horaActualVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const fechaVe = formatDateEs(params.fecha || getLocalTodayDateString());
  const modoLabel = params.motivo === 'auto' ? 'Automático' : 'Manual';

  const lines = [
    `🏫 HORA DE ENTRADA ESCOLAR`,
    `🏫 ${institucion}`,
    `🏷️ Horario: ${params.nombreEntrada}`,
    `🎯 Alcance: ${params.alcanceNombre || 'Toda la institución'}`,
    `🕒 Hora programada: ${horaEntradaVe}`,
    `📅 Fecha: ${fechaVe} • Emitido: ${horaActualVe} (${modoLabel} • ${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), { eventType: 'entrada' });
}

export async function announceSalidaRuleToTelegram(params: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  nombreSalida: string;
  horaSalida: string;
  alcanceNombre: string;
  fecha: string;
  motivo: 'auto' | 'manual';
}): Promise<TelegramAnnouncementResult> {
  const gate = await canBroadcastTelegramNow('salida');
  if (gate.skip) return gate.skip;

  const institucion = resolveHeaderInstitutionName(
    gate.currentPlantelName,
    params.institutionName ?? params.nombreInstitucion
  );
  const horaSalidaVe = formatSchoolWallTime12h(params.horaSalida);
  const horaActualVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const fechaVe = formatDateEs(params.fecha || getLocalTodayDateString());
  const modoLabel = params.motivo === 'auto' ? 'Automático' : 'Manual';

  const lines = [
    `🚪 HORA DE SALIDA ESCOLAR`,
    `🏫 ${institucion}`,
    `🏷️ Horario: ${params.nombreSalida}`,
    `🎯 Alcance: ${params.alcanceNombre || 'Toda la institución'}`,
    `🕒 Hora programada: ${horaSalidaVe}`,
    `📅 Fecha: ${fechaVe} • Emitido: ${horaActualVe} (${modoLabel} • ${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), { eventType: 'salida' });
}

export async function announceNonWorkingDayToTelegram(params: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  fechaInicio: string;
  fechaFin: string;
  motivo: string;
  lapsoNombre?: string | null;
}): Promise<TelegramAnnouncementResult> {
  const gate = await canBroadcastTelegramNow('diasFeriados');
  if (gate.skip) return gate.skip;

  const institucion = resolveHeaderInstitutionName(
    gate.currentPlantelName,
    params.institutionName ?? params.nombreInstitucion
  );
  const inicioVe = formatDateEs(params.fechaInicio);
  const finVe = formatDateEs(params.fechaFin);
  const fechaTexto =
    params.fechaInicio === params.fechaFin ? inicioVe : `Del ${inicioVe} al ${finVe}`;
  const alcanceTexto = params.lapsoNombre?.trim()
    ? `Toda la institución (${params.lapsoNombre.trim()})`
    : 'Toda la institución';

  const lines = [
    `📢 AVISO DE DÍA FERIADO / NO LABORABLE`,
    `🏫 ${institucion}`,
    `📅 Fecha: ${fechaTexto}`,
    `📝 Motivo: ${params.motivo.trim()}`,
    `🎯 Alcance: ${alcanceTexto}`,
    `🕒 Registrado: ${getNowCaracasDisplay()} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), {
    eventType: 'diasFeriados',
  });
}

export async function sendTelegramTestAnnouncement(params?: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  actorNombre?: string;
}): Promise<TelegramAnnouncementResult> {
  const status = await getTelegramChannelConfigStatus();
  const institucion = resolveHeaderInstitutionName(
    status.currentPlantelName,
    params?.institutionName ?? params?.nombreInstitucion
  );
  const lines = [
    `✅ PRUEBA DE CANAL INSTITUCIONAL`,
    `🏫 ${institucion}`,
    `📢 La cartelera general de avisos escolares en Telegram está conectada correctamente.`,
    ...(params?.actorNombre?.trim() ? [`👤 Solicitado por: ${params.actorNombre.trim()}`] : []),
    `🕒 Fecha y hora (Venezuela): ${getNowCaracasDisplay()} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), { forceTelemetryWrite: true });
}

export async function sendTelegramCustomBroadcast(params: {
  institutionId?: string | null;
  institutionName?: string | null;
  title?: string;
  message: string;
  actorNombre?: string;
}): Promise<TelegramAnnouncementResult> {
  const status = await getTelegramChannelConfigStatus();
  const institucion = resolveHeaderInstitutionName(
    status.currentPlantelName,
    params.institutionName
  );
  const cleanTitle = params.title?.trim();
  const cleanBody = params.message.trim();

  const lines = [
    cleanTitle ? `📢 ${cleanTitle}` : `📢 COMUNICADO INSTITUCIONAL`,
    `🏫 ${institucion}`,
    '',
    cleanBody,
    '',
    ...(params.actorNombre?.trim() ? [`👤 Emitido por: ${params.actorNombre.trim()}`] : []),
    `🕒 Fecha y hora (Venezuela): ${getNowCaracasDisplay()} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), { forceTelemetryWrite: true });
}
