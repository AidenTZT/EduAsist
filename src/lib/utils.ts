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

export function getLocalTodayDateString(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch (_) {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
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
  try {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Caracas',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date());
    return formatted.slice(0, 5);
  } catch (_) {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }
}

export function formatDateTimeCaracas(isoDate: string): string {
  if (!isoDate) return '';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  try {
    return date.toLocaleString('es-VE', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  } catch {
    return isoDate;
  }
}

export function getLocalNowTimeHHMMSS(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Caracas',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date());
    return formatted.slice(0, 8);
  } catch (_) {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
  }
}

export function formatDateCaracas(isoDate: string): string {
  if (!isoDate) return '';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  try {
    return date.toLocaleDateString('es-VE', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return isoDate;
  }
}
