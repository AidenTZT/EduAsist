import fs from 'fs';
import path from 'path';
import * as db from './localDb.ts';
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
const TELEGRAM_CONFIG_FILE = path.join(db.getDataDir(), 'telegram-config.json');
const DEFAULT_AUTHORIZED_TELEGRAM_INSTITUTION_NAME = 'Liceo Bolivariano Vuelvan Caras';

export interface TelegramInstitutionContext {
  institutionId?: string | null;
  institutionName?: string | null;
}

interface StoredTelegramConfig {
  enabled: boolean;
  /** undefined = heredar de process.env; "" = limpiado explícitamente desde panel; string = configurado desde panel */
  botToken?: string;
  /** undefined = heredar de process.env; "" = limpiado explícitamente desde panel; string = configurado desde panel */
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
  source: 'panel' | 'env' | 'none';
  envFallbackAvailable: boolean;
  missing: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'>;
}

interface ResolvedTelegramRuntimeConfig {
  status: TelegramChannelConfigStatus;
  botToken: string;
  channelId: string;
}

export interface TelegramAnnouncementResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
  error?: string;
}

let cachedFileConfig: StoredTelegramConfig | null | undefined = undefined;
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

async function readStoredTelegramConfig(): Promise<StoredTelegramConfig | null> {
  if (cachedFileConfig !== undefined) {
    return cachedFileConfig;
  }

  try {
    const raw = await fs.promises.readFile(TELEGRAM_CONFIG_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredTelegramConfig> | null;
    if (parsed && typeof parsed === 'object') {
      cachedFileConfig = {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        ...(typeof parsed.botToken === 'string' ? { botToken: parsed.botToken.trim() } : {}),
        ...(typeof parsed.channelId === 'string' ? { channelId: parsed.channelId.trim() } : {}),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      };
      return cachedFileConfig;
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      console.warn('[TelegramChannel] No se pudo leer telegram-config.json; usando valores por defecto.');
    }
  }

  cachedFileConfig = null;
  return null;
}

async function writeStoredTelegramConfig(next: StoredTelegramConfig | null): Promise<void> {
  const dir = path.dirname(TELEGRAM_CONFIG_FILE);
  await fs.promises.mkdir(dir, { recursive: true });

  if (next === null) {
    try {
      await fs.promises.unlink(TELEGRAM_CONFIG_FILE);
    } catch (err: any) {
      if (err?.code !== 'ENOENT') throw err;
    }
    cachedFileConfig = null;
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
}

function buildEffectiveConfig(fileCfg: StoredTelegramConfig | null): ResolvedTelegramRuntimeConfig {
  const envToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const envChannelId = process.env.TELEGRAM_CHANNEL_ID?.trim() || '';
  const envFallbackAvailable = Boolean(envToken && envChannelId);

  const botToken =
    fileCfg && fileCfg.botToken !== undefined ? fileCfg.botToken.trim() : envToken;
  const channelId =
    fileCfg && fileCfg.channelId !== undefined ? fileCfg.channelId.trim() : envChannelId;

  const hasBotToken = Boolean(botToken);
  const hasChannelId = Boolean(channelId);
  const missing: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'> = [];
  if (!hasBotToken) missing.push('TELEGRAM_BOT_TOKEN');
  if (!hasChannelId) missing.push('TELEGRAM_CHANNEL_ID');

  const configured = hasBotToken && hasChannelId;

  // Regla obligatoria: si falta el bot o el canal de Telegram, las notificaciones quedan desactivadas
  const enabled = configured ? (fileCfg ? fileCfg.enabled !== false : true) : false;
  const notificationsEnabled = configured && enabled;

  const hasPanelOverrides = Boolean(
    fileCfg &&
      ((fileCfg.botToken !== undefined && fileCfg.botToken !== '') ||
        (fileCfg.channelId !== undefined && fileCfg.channelId !== ''))
  );
  const source: TelegramChannelConfigStatus['source'] = !configured
    ? 'none'
    : hasPanelOverrides
    ? 'panel'
    : 'env';

  return {
    botToken,
    channelId,
    status: {
      configured,
      notificationsEnabled,
      enabled,
      hasBotToken,
      hasChannelId,
      maskedBotToken: hasBotToken ? maskBotToken(botToken) : null,
      channelId,
      source,
      envFallbackAvailable,
      missing,
    },
  };
}

async function resolveEffectiveTelegramConfig(): Promise<ResolvedTelegramRuntimeConfig> {
  const fileCfg = await readStoredTelegramConfig();
  return buildEffectiveConfig(fileCfg);
}

export async function getTelegramChannelConfigStatus(): Promise<TelegramChannelConfigStatus> {
  const resolved = await resolveEffectiveTelegramConfig();
  return resolved.status;
}

export async function updateTelegramChannelConfig(input: {
  enabled?: boolean;
  botToken?: string;
  channelId?: string;
  clearCredentials?: boolean;
  useEnvDefaults?: boolean;
}): Promise<{
  status: TelegramChannelConfigStatus;
  tokenUpdated: boolean;
}> {
  const run = async () => {
    const current = await readStoredTelegramConfig();

    if (input.useEnvDefaults) {
      await writeStoredTelegramConfig(null);
      const resolved = await resolveEffectiveTelegramConfig();
      return {
        status: resolved.status,
        tokenUpdated: false,
      };
    }

    if (input.clearCredentials) {
      const cleared: StoredTelegramConfig = {
        enabled: false,
        botToken: '',
        channelId: '',
        updatedAt: new Date().toISOString(),
      };
      await writeStoredTelegramConfig(cleared);
      return {
        status: buildEffectiveConfig(cleared).status,
        tokenUpdated: true,
      };
    }

    const cleanTokenInput =
      typeof input.botToken === 'string' ? input.botToken.trim() : undefined;
    const cleanChannelInput =
      typeof input.channelId === 'string' ? input.channelId.trim() : undefined;

    let nextBotToken = current?.botToken;
    let tokenUpdated = false;
    if (cleanTokenInput && cleanTokenInput.length > 0) {
      nextBotToken = cleanTokenInput;
      tokenUpdated = true;
    }

    let nextChannelId = current?.channelId;
    if (cleanChannelInput !== undefined) {
      // Si el usuario envía vacío explícitamente, desactiva/limpia el canal
      nextChannelId = cleanChannelInput;
    }

    const tentative: StoredTelegramConfig = {
      enabled:
        input.enabled !== undefined
          ? Boolean(input.enabled)
          : current
          ? current.enabled
          : true,
      ...(nextBotToken !== undefined ? { botToken: nextBotToken } : {}),
      ...(nextChannelId !== undefined ? { channelId: nextChannelId } : {}),
      updatedAt: new Date().toISOString(),
    };

    // Si no tiene ambos (bot + canal), desactivar automáticamente las notificaciones
    const preview = buildEffectiveConfig(tentative);
    if (!preview.status.configured) {
      tentative.enabled = false;
    }

    await writeStoredTelegramConfig(tentative);
    return {
      status: buildEffectiveConfig(tentative).status,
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

function normalizeInstitutionValue(value?: string | null): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function getAuthorizedTelegramInstitutionFilter(): {
  institutionId: string;
  institutionName: string;
  source: 'env' | 'default';
} {
  const envId = process.env.TELEGRAM_INSTITUTION_ID?.trim() || '';
  const envName = process.env.TELEGRAM_INSTITUTION_NAME?.trim() || '';

  if (envId || envName) {
    return {
      institutionId: envId,
      institutionName: envName,
      source: 'env',
    };
  }

  return {
    institutionId: '',
    institutionName: DEFAULT_AUTHORIZED_TELEGRAM_INSTITUTION_NAME,
    source: 'default',
  };
}

async function checkInstitutionAuthorizedForTelegram(
  context?: TelegramInstitutionContext
): Promise<TelegramAnnouncementResult | null> {
  const filter = getAuthorizedTelegramInstitutionFilter();

  let actualId = String(context?.institutionId || '').trim();
  let actualName = String(context?.institutionName || '').trim();

  if (!actualId && !actualName) {
    try {
      const cfg = await db.getConfiguracion();
      actualId = String(cfg.institutionId || cfg.codigoPlantel || '').trim();
      actualName = String(cfg.nombreInstitucion || '').trim();
    } catch {
      // Si no se puede resolver la institución, denegar por seguridad
    }
  }

  const normExpectedId = normalizeInstitutionValue(filter.institutionId);
  const normExpectedName = normalizeInstitutionValue(filter.institutionName);
  const normActualId = normalizeInstitutionValue(actualId);
  const normActualName = normalizeInstitutionValue(actualName);

  const idMatches =
    !normExpectedId || (Boolean(normActualId) && normActualId === normExpectedId);
  const nameMatches =
    !normExpectedName || (Boolean(normActualName) && normActualName === normExpectedName);

  if (!idMatches || !nameMatches) {
    const expectedParts = [
      filter.institutionName ? `nombre="${filter.institutionName}"` : '',
      filter.institutionId ? `id="${filter.institutionId}"` : '',
    ]
      .filter(Boolean)
      .join(', ');
    console.info(
      `[TelegramChannel] Envío omitido silenciosamente: la institución emisora ("${
        actualName || 'Sin nombre'
      }"${
        actualId ? ` [${actualId}]` : ''
      }) no coincide con la institución autorizada (${expectedParts}, origen=${filter.source}).`
    );
    return {
      ok: false,
      skipped: true,
      reason: 'INSTITUTION_NOT_AUTHORIZED',
    };
  }

  return null;
}

/**
 * Envía un aviso general a un único canal institucional de Telegram.
 * Nunca lanza excepciones ni bloquea el flujo principal del sistema.
 * Si falta el bot o el canal, las notificaciones están desactivadas, o la institución
 * emisora no coincide con la autorizada, omite el envío.
 * Nota: Nunca ejecutar dentro de `withWriteLock`.
 */
export async function sendTelegramChannelAnnouncement(
  message: string,
  context?: TelegramInstitutionContext
): Promise<TelegramAnnouncementResult> {
  const { status, botToken, channelId } = await resolveEffectiveTelegramConfig();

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

  const authSkip = await checkInstitutionAuthorizedForTelegram(context);
  if (authSkip) {
    return authSkip;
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
      return {
        ok: false,
        statusCode: response.status,
        error: description,
      };
    }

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
    return {
      ok: false,
      error: safeMsg,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function canBroadcastTelegramNow(
  context?: TelegramInstitutionContext
): Promise<TelegramAnnouncementResult | null> {
  const status = await getTelegramChannelConfigStatus();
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
  return checkInstitutionAuthorizedForTelegram(context);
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
  const context: TelegramInstitutionContext = {
    institutionId: params.institutionId,
    institutionName: params.institutionName ?? params.nombreInstitucion,
  };
  const skip = await canBroadcastTelegramNow(context);
  if (skip) return skip;

  const seccionesLabel =
    params.secciones.length > 0
      ? params.secciones.map((s) => `Sec. ${s}`).join(', ')
      : 'Sección general';
  const fechaVe = formatDateEs(params.fecha);
  const horaVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const rolDocente = params.esSuplencia ? 'Docente suplente' : 'Docente';
  const institucion = (params.institutionName ?? params.nombreInstitucion)?.trim() || 'EduAsist';

  const lines = [
    `📋 PASE DE ASISTENCIA REGISTRADO`,
    `🏫 ${institucion}`,
    `🎓 Año/Nivel: ${params.nombreNivel} (${seccionesLabel})`,
    `📘 Materia: ${params.nombreMateria}`,
    `👩‍🏫 ${rolDocente}: ${params.docenteNombre}`,
    `📅 Fecha: ${fechaVe} • 🕒 ${horaVe} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), context);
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
  const context: TelegramInstitutionContext = {
    institutionId: params.institutionId,
    institutionName: params.institutionName ?? params.nombreInstitucion,
  };
  const skip = await canBroadcastTelegramNow(context);
  if (skip) return skip;

  const institucion = (params.institutionName ?? params.nombreInstitucion)?.trim() || 'EduAsist';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'), context);
}

export async function announceMilestoneToTelegram(params: {
  tipo: 'receso' | 'salida';
  trigger: 'auto' | 'manual';
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  horaRecesoInicio: string;
  horaRecesoFin: string;
  horaSalida: string;
  mensajePersonalizado?: string;
}): Promise<TelegramAnnouncementResult> {
  const context: TelegramInstitutionContext = {
    institutionId: params.institutionId,
    institutionName: params.institutionName ?? params.nombreInstitucion,
  };
  const skip = await canBroadcastTelegramNow(context);
  if (skip) return skip;

  const institucion =
    (params.institutionName ?? params.nombreInstitucion)?.trim() || 'la institución';
  const isReceso = params.tipo === 'receso';
  const fechaVe = formatDateEs(getLocalTodayDateString());
  const horaActualVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const recInicioVe = formatSchoolWallTime12h(params.horaRecesoInicio || '09:15');
  const recFinVe = formatSchoolWallTime12h(params.horaRecesoFin || '09:45');
  const salidaHoraVe = formatSchoolWallTime12h(params.horaSalida || '13:00');
  const modoLabel = params.trigger === 'auto' ? 'Automático' : 'Manual';

  const header = isReceso ? '☕ INICIO DE RECESO ESCOLAR' : '🚪 HORA DE SALIDA INSTITUCIONAL';
  const detalleHorario = isReceso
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

  return sendTelegramChannelAnnouncement(lines.join('\n'), context);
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
  const context: TelegramInstitutionContext = {
    institutionId: params.institutionId,
    institutionName: params.institutionName ?? params.nombreInstitucion,
  };
  const skip = await canBroadcastTelegramNow(context);
  if (skip) return skip;

  const institucion =
    (params.institutionName ?? params.nombreInstitucion)?.trim() || 'la institución';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'), context);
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
  const context: TelegramInstitutionContext = {
    institutionId: params.institutionId,
    institutionName: params.institutionName ?? params.nombreInstitucion,
  };
  const skip = await canBroadcastTelegramNow(context);
  if (skip) return skip;

  const institucion = (params.institutionName ?? params.nombreInstitucion)?.trim() || 'EduAsist';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'), context);
}

export async function sendTelegramTestAnnouncement(params?: {
  institutionId?: string | null;
  institutionName?: string | null;
  nombreInstitucion?: string;
  actorNombre?: string;
}): Promise<TelegramAnnouncementResult> {
  const context: TelegramInstitutionContext = {
    institutionId: params?.institutionId,
    institutionName: params?.institutionName ?? params?.nombreInstitucion,
  };
  const institucion = (params?.institutionName ?? params?.nombreInstitucion)?.trim() || 'EduAsist';
  const lines = [
    `✅ PRUEBA DE CANAL INSTITUCIONAL`,
    `🏫 ${institucion}`,
    `📢 La cartelera general de avisos escolares en Telegram está conectada correctamente.`,
    ...(params?.actorNombre?.trim() ? [`👤 Solicitado por: ${params.actorNombre.trim()}`] : []),
    `🕒 Fecha y hora (Venezuela): ${getNowCaracasDisplay()} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'), context);
}
