import type { RolUsuario } from '../types.ts';

export const DEFAULT_CARGO_BY_ROL: Record<RolUsuario | 'representante', string> = {
  director: 'Director',
  coordinador: 'Coordinador',
  coordinador_seccional: 'Coordinador Seccional',
  docente: 'Docente',
  docente_suplente: 'Docente Suplente',
  representante: 'Representante',
};

export function getDefaultCargoForRol(rol: RolUsuario | 'representante'): string {
  return DEFAULT_CARGO_BY_ROL[rol] || 'Docente';
}

export function resolveUserCargo(
  cargo: string | null | undefined,
  rol: RolUsuario | 'representante'
): string {
  const trimmed = typeof cargo === 'string' ? cargo.trim() : '';
  return trimmed.length > 0 ? trimmed : getDefaultCargoForRol(rol);
}

export function sortStudentsByCedula<T extends { cedula: string }>(students: T[]): T[] {
  return [...students].sort((a, b) => {
    const numA = parseInt(a.cedula.replace(/\D/g, '') || '0', 10);
    const numB = parseInt(b.cedula.replace(/\D/g, '') || '0', 10);
    return numA - numB;
  });
}

export function getAcademicYearRank(nombreNivel: string): number | null {
  const normalized = String(nombreNivel || '').trim().toLowerCase();
  if (!normalized) return null;
  if (/preescolar|maternal|inicial/.test(normalized)) return 0;
  const numMatch = normalized.match(/\b(\d{1,2})\s*(?:er|do|ro|to|vo|no|mo|°|º)?\b/);
  if (numMatch) {
    const num = Number(numMatch[1]);
    if (Number.isFinite(num) && num >= 0 && num <= 20) {
      return num;
    }
  }
  return null;
}

export function compareAcademicYears(
  a: { idAno: number; nombreNivel: string },
  b: { idAno: number; nombreNivel: string }
): number {
  const rankA = getAcademicYearRank(a.nombreNivel);
  const rankB = getAcademicYearRank(b.nombreNivel);
  if (rankA !== null && rankB !== null && rankA !== rankB) {
    return rankA - rankB;
  }
  return a.idAno - b.idAno;
}

export function formatCedula(cedula: string): string {
  const digits = cedula.replace(/\D/g, '');
  if (!digits) return cedula;
  // Format with thousand separators: V-12.345.678
  const formatted = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return cedula.toUpperCase().startsWith('V') || cedula.toUpperCase().startsWith('E')
    ? `${cedula[0].toUpperCase()}-${formatted}`
    : `V-${formatted}`;
}

export function formatTime(timeStr: string): string {
  if (!timeStr) return '--:--:--';
  return timeStr;
}

export function formatDateEs(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateStr;
}

export const SCHOOL_TIMEZONE = 'America/Caracas';
const CARACAS_FIXED_OFFSET_MS = -4 * 60 * 60 * 1000;

function getCaracasOffsetFallbackDate(date: Date = new Date()): Date {
  return new Date(date.getTime() + CARACAS_FIXED_OFFSET_MS);
}

export function normalizeIsoWithTimezone(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return new Date().toISOString();

  // Si ya incluye zona horaria explícita (Z o ±HH:MM / ±HHMM), validar y preservar
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      return trimmed;
    }
  }

  // Si viene como YYYY-MM-DD HH:mm:ss o YYYY-MM-DDTHH:mm:ss sin sufijo TZ, asumir UTC explícito
  const normalizedNoTz = trimmed.includes(' ') && !trimmed.includes('T')
    ? trimmed.replace(' ', 'T')
    : trimmed;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(normalizedNoTz)) {
    const withZ = `${normalizedNoTz}Z`;
    const parsed = new Date(withZ);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }

  const parsedFallback = new Date(trimmed);
  if (!Number.isNaN(parsedFallback.getTime())) {
    return parsedFallback.toISOString();
  }

  return new Date().toISOString();
}

export function formatIsoToCaracasYmd(isoDate: string): string {
  const normalized = normalizeIsoWithTimezone(isoDate);
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return getLocalTodayDateString();
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    const ve = getCaracasOffsetFallbackDate(date);
    const y = ve.getUTCFullYear();
    const m = String(ve.getUTCMonth() + 1).padStart(2, '0');
    const d = String(ve.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
}

export function getLocalTodayDateString(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch (_) {
    const ve = getCaracasOffsetFallbackDate();
    const year = ve.getUTCFullYear();
    const month = String(ve.getUTCMonth() + 1).padStart(2, '0');
    const day = String(ve.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}

export function getLocalTodayDayName(dateStr?: string): string {
  const targetDate = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ? dateStr
    : getLocalTodayDateString();
  const dayIndex = new Date(`${targetDate}T12:00:00Z`).getUTCDay();
  const daysMap: Record<number, string> = {
    0: 'Domingo',
    1: 'Lunes',
    2: 'Martes',
    3: 'Miércoles',
    4: 'Jueves',
    5: 'Viernes',
    6: 'Sábado',
  };
  return daysMap[dayIndex] || 'Lunes';
}

export function getLocalNowTimeHHMM(): string {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: SCHOOL_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      hourCycle: 'h23',
    }).formatToParts(now);
    let hour = parts.find((p) => p.type === 'hour')?.value || '00';
    if (hour === '24') hour = '00';
    const minute = parts.find((p) => p.type === 'minute')?.value || '00';
    return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
  } catch (_) {
    const ve = getCaracasOffsetFallbackDate(now);
    return `${String(ve.getUTCHours()).padStart(2, '0')}:${String(ve.getUTCMinutes()).padStart(2, '0')}`;
  }
}

export function formatDateTimeCaracas(isoDate: string): string {
  if (!isoDate) return '';
  const date = new Date(normalizeIsoWithTimezone(isoDate));
  if (Number.isNaN(date.getTime())) return isoDate;
  try {
    return date.toLocaleString('es-VE', {
      timeZone: SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    const ve = getCaracasOffsetFallbackDate(date);
    const d = String(ve.getUTCDate()).padStart(2, '0');
    const m = String(ve.getUTCMonth() + 1).padStart(2, '0');
    const y = ve.getUTCFullYear();
    const h24 = ve.getUTCHours();
    const min = String(ve.getUTCMinutes()).padStart(2, '0');
    const sec = String(ve.getUTCSeconds()).padStart(2, '0');
    const suffix = h24 >= 12 ? 'p. m.' : 'a. m.';
    const h12 = String(h24 % 12 || 12).padStart(2, '0');
    return `${d}/${m}/${y}, ${h12}:${min}:${sec} ${suffix}`;
  }
}

export function formatTime12hCaracas(isoDate: string): string {
  if (!isoDate) return '';
  const date = new Date(normalizeIsoWithTimezone(isoDate));
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleTimeString('es-VE', {
      timeZone: SCHOOL_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    const ve = getCaracasOffsetFallbackDate(date);
    const h24 = ve.getUTCHours();
    const min = String(ve.getUTCMinutes()).padStart(2, '0');
    const suffix = h24 >= 12 ? 'p. m.' : 'a. m.';
    const h12 = String(h24 % 12 || 12).padStart(2, '0');
    return `${h12}:${min} ${suffix}`;
  }
}

export function formatSchoolWallTime12h(timeStr?: string | null): string {
  const raw = String(timeStr || '').trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return raw;
  const h24 = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h24) || !Number.isFinite(m) || h24 < 0 || h24 > 23 || m < 0 || m > 59) {
    return raw;
  }
  const hh = String(h24).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const anchored = new Date(`2026-01-01T${hh}:${mm}:00-04:00`);
  if (!Number.isNaN(anchored.getTime())) {
    try {
      return anchored.toLocaleTimeString('es-VE', {
        timeZone: SCHOOL_TIMEZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      // Fallback abajo
    }
  }
  const suffix = h24 >= 12 ? 'p. m.' : 'a. m.';
  const h12 = String(h24 % 12 || 12).padStart(2, '0');
  return `${h12}:${mm} ${suffix}`;
}

export function formatSchoolTimeRange12h(rangeStr?: string | null): string {
  const raw = String(rangeStr || '').trim();
  if (!raw) return '';
  const parts = raw.split(/\s*[-–—]\s*/);
  if (parts.length === 2) {
    return `${formatSchoolWallTime12h(parts[0])} - ${formatSchoolWallTime12h(parts[1])}`;
  }
  return formatSchoolWallTime12h(raw);
}

export function getLocalNowTimeHHMMSS(): string {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: SCHOOL_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      hourCycle: 'h23',
    }).formatToParts(now);
    let hour = parts.find((p) => p.type === 'hour')?.value || '00';
    if (hour === '24') hour = '00';
    const minute = parts.find((p) => p.type === 'minute')?.value || '00';
    const second = parts.find((p) => p.type === 'second')?.value || '00';
    return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}:${second.padStart(2, '0')}`;
  } catch (_) {
    const ve = getCaracasOffsetFallbackDate(now);
    return `${String(ve.getUTCHours()).padStart(2, '0')}:${String(ve.getUTCMinutes()).padStart(2, '0')}:${String(ve.getUTCSeconds()).padStart(2, '0')}`;
  }
}

export function formatDateCaracas(isoDate: string): string {
  if (!isoDate) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoDate.trim())) {
    return formatDateEs(isoDate.trim());
  }
  const date = new Date(normalizeIsoWithTimezone(isoDate));
  if (Number.isNaN(date.getTime())) return isoDate;
  try {
    return date.toLocaleDateString('es-VE', {
      timeZone: SCHOOL_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return formatDateEs(formatIsoToCaracasYmd(isoDate));
  }
}

