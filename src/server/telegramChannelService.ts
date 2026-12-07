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

export interface TelegramAnnouncementResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
  error?: string;
}

export function getTelegramChannelConfigStatus(): {
  configured: boolean;
  missing: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'>;
} {
  const missing: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'> = [];
  if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) {
    missing.push('TELEGRAM_BOT_TOKEN');
  }
  if (!process.env.TELEGRAM_CHANNEL_ID?.trim()) {
    missing.push('TELEGRAM_CHANNEL_ID');
  }
  return {
    configured: missing.length === 0,
    missing,
  };
}

function getNowCaracasDisplay(): string {
  return formatDateTimeCaracas(new Date().toISOString());
}

/**
 * Envía un aviso general a un único canal institucional de Telegram.
 * Nunca lanza excepciones ni bloquea el flujo principal del sistema.
 * Nota: Nunca ejecutar dentro de `withWriteLock`.
 */
export async function sendTelegramChannelAnnouncement(
  message: string
): Promise<TelegramAnnouncementResult> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const channelId = process.env.TELEGRAM_CHANNEL_ID?.trim();

  if (!token || !channelId) {
    return {
      ok: false,
      skipped: true,
      reason: 'TELEGRAM_NOT_CONFIGURED',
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
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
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
    const errMsg = isAbort
      ? `Timeout tras ${TELEGRAM_REQUEST_TIMEOUT_MS} ms al conectar con Telegram.`
      : err?.message || 'Error de red comunicando con Telegram.';
    console.error(`[TelegramChannel] Error enviando aviso al canal: ${errMsg}`);
    return {
      ok: false,
      error: errMsg,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function announceAttendancePassToTelegram(params: {
  nombreInstitucion?: string;
  nombreNivel: string;
  secciones: string[];
  nombreMateria: string;
  docenteNombre: string;
  esSuplencia?: boolean;
  fecha: string;
}): Promise<TelegramAnnouncementResult> {
  const seccionesLabel =
    params.secciones.length > 0
      ? params.secciones.map((s) => `Sec. ${s}`).join(', ')
      : 'Sección general';
  const fechaVe = formatDateEs(params.fecha);
  const horaVe = formatSchoolWallTime12h(getLocalNowTimeHHMM());
  const rolDocente = params.esSuplencia ? 'Docente suplente' : 'Docente';
  const institucion = params.nombreInstitucion?.trim() || 'EduAsist';

  const lines = [
    `📋 PASE DE ASISTENCIA REGISTRADO`,
    `🏫 ${institucion}`,
    `🎓 Año/Nivel: ${params.nombreNivel} (${seccionesLabel})`,
    `📘 Materia: ${params.nombreMateria}`,
    `👩‍🏫 ${rolDocente}: ${params.docenteNombre}`,
    `📅 Fecha: ${fechaVe} • 🕒 ${horaVe} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'));
}

export async function announceHoraLibreToTelegram(params: {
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
  const institucion = params.nombreInstitucion?.trim() || 'EduAsist';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'));
}

export async function announceMilestoneToTelegram(params: {
  tipo: 'receso' | 'salida';
  trigger: 'auto' | 'manual';
  nombreInstitucion?: string;
  horaRecesoInicio: string;
  horaRecesoFin: string;
  horaSalida: string;
  mensajePersonalizado?: string;
}): Promise<TelegramAnnouncementResult> {
  const institucion = params.nombreInstitucion?.trim() || 'la institución';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'));
}

export async function announceSalidaRuleToTelegram(params: {
  nombreInstitucion?: string;
  nombreSalida: string;
  horaSalida: string;
  alcanceNombre: string;
  fecha: string;
  motivo: 'auto' | 'manual';
}): Promise<TelegramAnnouncementResult> {
  const institucion = params.nombreInstitucion?.trim() || 'la institución';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'));
}

export async function announceNonWorkingDayToTelegram(params: {
  nombreInstitucion?: string;
  fechaInicio: string;
  fechaFin: string;
  motivo: string;
  lapsoNombre?: string | null;
}): Promise<TelegramAnnouncementResult> {
  const institucion = params.nombreInstitucion?.trim() || 'EduAsist';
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

  return sendTelegramChannelAnnouncement(lines.join('\n'));
}

export async function sendTelegramTestAnnouncement(params?: {
  nombreInstitucion?: string;
  actorNombre?: string;
}): Promise<TelegramAnnouncementResult> {
  const institucion = params?.nombreInstitucion?.trim() || 'EduAsist';
  const lines = [
    `✅ PRUEBA DE CANAL INSTITUCIONAL`,
    `🏫 ${institucion}`,
    `📢 La cartelera general de avisos escolares en Telegram está conectada correctamente.`,
    ...(params?.actorNombre?.trim() ? [`👤 Solicitado por: ${params.actorNombre.trim()}`] : []),
    `🕒 Fecha y hora (Venezuela): ${getNowCaracasDisplay()} (${SCHOOL_TIMEZONE})`,
  ];

  return sendTelegramChannelAnnouncement(lines.join('\n'));
}
