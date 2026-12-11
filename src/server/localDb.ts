import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import {
  getFirestoreEnvConfig,
  hasFirebaseCredentialsConfigured,
  readDatabaseStateFromFirestore,
  sanitizeFirestoreErrorMessage,
  writeDatabaseStateToFirestore,
} from './firestoreStore.ts';
import { assertNoNumbersInName } from '../lib/validation.ts';
import {
  compareAcademicYears,
  formatIsoToCaracasYmd,
  getDefaultCargoForRol,
  getLocalNowTimeHHMM,
  getLocalNowTimeHHMMSS,
  getLocalTodayDateString,
  normalizeIsoWithTimezone,
  resolveUserCargo,
} from '../lib/utils.ts';
import type {
  AnoEscolar,
  LapsoEscolar,
  Seccion,
  Materia,
  DocenteMateria,
  SuplenciaDocente,
  Representante,
  Estudiante,
  Usuario,
  RegistroAsistencia,
  PortalRepresentanteData,
  EstadoAsistencia,
  RolUsuario,
  Horario,
  ConfiguracionInstitucional,
  RecesoInstitucional,
  EntradaInstitucional,
  SalidaInstitucional,
  ConflictoHorarioResult,
  ConflictoHorarioItem,
  AutoResolveResult,
  SlotSuggestion,
  AuditLog,
  PaginatedResponse,
  LapsoBreakdownStats,
  InstitutionalConfigSummary,
  MilestoneDispatchRecord,
  DiaNoLaborable,
  VerificarDiaNoLaborableResult,
  PromocionMasivaPayload,
  PromocionMasivaResult,
  PromocionCicloAuditItem,
  EstadoPromocionesCicloResponse,
  NotificacionRepresentante,
  TipoNotificacionRepresentante,
  EstadoAcademicoEstudiante,
  ResumenAsistenciaConsolidado,
  CierreAnioEscolarRequest,
  CierreAnioEscolarResponse,
  LimpiezaAntiguosRequest,
  LimpiezaAntiguosResponse,
  BackupLog,
  TipoBackupLog,
  OrigenBackupLog,
  EstadoBackupLog,
  TelegramInstitutionalConfig,
  TelegramEventSwitches,
  TelegramLastStatus,
  TelegramAvailableInstitution,
} from '../types.ts';

// ---------------------------------------------------------------------------
// Persistencia Atómica en Archivo JSON Local (Server-Side Repository)
// ---------------------------------------------------------------------------
const FALLBACK_DATA_DIR = path.resolve(process.cwd(), 'data');
const LAST_RESORT_TMP_DATA_DIR = '/tmp/eduasist-data';
let cachedResolvedDataDir: string | null = null;
let resolvedDataDirSource: 'env' | 'ephemeral_fallback' = 'ephemeral_fallback';
let isPersistentDataDirActive = false;
let dataDirFallbackReason: string | null = null;

function verifyDirectoryReadWrite(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
  const probePath = path.join(
    dir,
    `.write-test.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  );
  const fd = fs.openSync(probePath, 'w', 0o600);
  try {
    fs.writeFileSync(fd, 'ok', 'utf-8');
  } finally {
    fs.closeSync(fd);
    try {
      fs.unlinkSync(probePath);
    } catch {
      // Ignorar si no se pudo limpiar el archivo de prueba temporal
    }
  }
}

export function resolveWritableDataDir(): string {
  if (cachedResolvedDataDir) {
    return cachedResolvedDataDir;
  }

  const rawEnvDir = process.env.EDUASIST_DATA_DIR?.trim();
  if (rawEnvDir) {
    const candidateDir = path.resolve(rawEnvDir);
    try {
      verifyDirectoryReadWrite(candidateDir);
      cachedResolvedDataDir = candidateDir;
      resolvedDataDirSource = 'env';
      isPersistentDataDirActive = true;
      dataDirFallbackReason = null;
      return cachedResolvedDataDir;
    } catch (err: any) {
      const reason = err?.code ? `${err.code}: ${err.message}` : String(err?.message || err);
      dataDirFallbackReason = reason;
      console.warn(
        `[EduAsist Storage] No se pudo escribir en EDUASIST_DATA_DIR ("${candidateDir}") [${reason}], usando fallback local ./data (${FALLBACK_DATA_DIR}).`
      );
    }
  }

  try {
    verifyDirectoryReadWrite(FALLBACK_DATA_DIR);
    cachedResolvedDataDir = FALLBACK_DATA_DIR;
    resolvedDataDirSource = 'ephemeral_fallback';
    isPersistentDataDirActive = false;
    return cachedResolvedDataDir;
  } catch (fallbackErr: any) {
    const fallbackReason = fallbackErr?.code
      ? `${fallbackErr.code}: ${fallbackErr.message}`
      : String(fallbackErr?.message || fallbackErr);
    console.warn(
      `[EduAsist Storage] No se pudo escribir en fallback local ./data ("${FALLBACK_DATA_DIR}") [${fallbackReason}], usando respaldo temporal ${LAST_RESORT_TMP_DATA_DIR}.`
    );
  }

  try {
    verifyDirectoryReadWrite(LAST_RESORT_TMP_DATA_DIR);
    cachedResolvedDataDir = LAST_RESORT_TMP_DATA_DIR;
    resolvedDataDirSource = 'ephemeral_fallback';
    isPersistentDataDirActive = false;
    return cachedResolvedDataDir;
  } catch (tmpErr) {
    console.error(
      '[EduAsist Storage] Error crítico: no se pudo validar escritura en ningún directorio; manteniendo ./data.',
      tmpErr
    );
    cachedResolvedDataDir = FALLBACK_DATA_DIR;
    resolvedDataDirSource = 'ephemeral_fallback';
    isPersistentDataDirActive = false;
    return cachedResolvedDataDir;
  }
}

export function isPersistentDataDirWritable(): boolean {
  resolveWritableDataDir();
  return isPersistentDataDirActive;
}

const DB_DIR = resolveWritableDataDir();
const BACKUPS_DIR = path.join(DB_DIR, 'backups');
const DB_FILE = path.join(DB_DIR, 'eduasist-db.json');
const LEGACY_DB_FILE = path.join(DB_DIR, 'educontrol-db.json');
const SEED_BACKUP_FILE = path.resolve(
  process.cwd(),
  'src/server/seeds/backup_educontrol_2026-11-07_1794081780485_32e75f23.json'
);

export function getDataDir(): string {
  return resolveWritableDataDir();
}

export interface StoredUser extends Usuario {
  passwordHash: string;
}

export interface StoredRepresentante extends Representante {
  passwordHash: string;
}

export interface PushSubscriptionRecord {
  idSubscription: number;
  idRepresentante: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
  activa: boolean;
  createdAt: string;
  lastUsed?: string | null;
  vapidKeyHash?: string | null;
  lastAuthFailureAt?: string | null;
}

export interface PushRotationHistoryRecord {
  endpoint: string;
  p256dhHash: string;
  authHash: string;
  idRepresentante: number;
  userAgent?: string | null;
  reason: 'expired_410' | 'rotated';
  recordedAt: string;
}

export interface PersistedVapidKeysRecord {
  publicKey: string;
  privateKey: string;
  subject: string;
  updatedAt: string;
}

export interface DatabaseState {
  configuracionInstitucional: ConfiguracionInstitucional[];
  recesosInstitucionales: RecesoInstitucional[];
  entradasInstitucionales: EntradaInstitucional[];
  salidasInstitucionales: SalidaInstitucional[];
  lapsosEscolares: LapsoEscolar[];
  anosEscolares: AnoEscolar[];
  secciones: Seccion[];
  materias: Materia[];
  docenteMaterias: DocenteMateria[];
  suplenciasDocentes: SuplenciaDocente[];
  representantes: StoredRepresentante[];
  estudiantes: Estudiante[];
  asistencia: RegistroAsistencia[];
  horarios: Horario[];
  users: StoredUser[];
  auditLogs: AuditLog[];
  pushSubscriptions: PushSubscriptionRecord[];
  pushRotationHistory?: PushRotationHistoryRecord[];
  milestoneDispatches: MilestoneDispatchRecord[];
  diasNoLaborables: DiaNoLaborable[];
  notificacionesRepresentante: NotificacionRepresentante[];
  resumenesAsistencia: ResumenAsistenciaConsolidado[];
  backupLogs: BackupLog[];
  telegramConfig?: TelegramInstitutionalConfig;
  vapidKeys?: PersistedVapidKeysRecord;
}

let cachedDb: DatabaseState | null = null;
let cachedDbMtimeMs: number | null = null;
let initPromise: Promise<DatabaseState> | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();
let pendingRoutineAuditLogs: AuditLogInput[] = [];
let routineAuditFlushTimer: ReturnType<typeof setTimeout> | null = null;
let startupDiagnosticLogged = false;
let lastInitializationMode:
  | 'firestore_existing'
  | 'firestore_seeded'
  | 'existing_db'
  | 'recovered_from_backup'
  | 'legacy_migrated'
  | 'master_seed'
  | null = null;
let recoveredBackupFile: string | null = null;
let firestoreConnected = false;
let firestoreLastError: string | null = null;
let firestoreLastSyncAt: string | null = null;
let firestoreStateByteSize: number | null = null;

export function isFirestorePersistenceActive(): boolean {
  return firestoreConnected;
}

function isBcryptHash(val: unknown): val is string {
  return (
    typeof val === 'string' &&
    (val.startsWith('$2a$') || val.startsWith('$2b$') || val.startsWith('$2y$')) &&
    val.length >= 50
  );
}

function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

function normalizeInstitutionToken(value?: string | null): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function resolveInstitutionIdentityInDb(db: DatabaseState): {
  institutionId: string;
  institutionName: string;
} {
  const sorted = [...db.configuracionInstitucional].sort((a, b) => a.idConfig - b.idConfig);
  const findCfg = (clave: string) =>
    sorted.find((c) => c.clave === clave)?.valor?.trim() || '';
  const institutionId =
    process.env.EDUASIST_INSTITUTION_ID?.trim() || findCfg('codigo_plantel') || '';
  const institutionName =
    findCfg('nombre_institucion') || 'Liceo Nacional Bolivariano Gran Mariscal de Ayacucho';
  return { institutionId, institutionName };
}

function numericCedulaValue(cedula: string): number {
  const digits = String(cedula || '').replace(/\D/g, '');
  return digits ? Number(digits) : Number.MAX_SAFE_INTEGER;
}

function normalizeCedulaCompare(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function timeOverlaps(s1: string, e1: string, s2: string, e2: string): boolean {
  return timeToMinutes(s1) < timeToMinutes(e2) && timeToMinutes(s2) < timeToMinutes(e1);
}

function nextNumericId<T>(items: T[], getId: (item: T) => number): number {
  let maxId = 0;
  for (const item of items) {
    const val = Number(getId(item) || 0);
    if (val > maxId) maxId = val;
  }
  return maxId + 1;
}

function normalizeAnosAsignados(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<number>();
  for (const item of raw) {
    const n = Number(item);
    if (Number.isInteger(n) && n > 0) unique.add(n);
  }
  return Array.from(unique).sort((a, b) => a - b);
}

export function isSuplenciaVigente(s: SuplenciaDocente, fechaYmd?: string): boolean {
  if (s.activo === false) return false;
  const targetDate = fechaYmd || getLocalTodayDateString();
  if (s.fechaInicio && targetDate < s.fechaInicio) return false;
  if (s.fechaFin && targetDate > s.fechaFin) return false;
  return true;
}

export function sanitizeUser(u: StoredUser): Usuario {
  const { passwordHash: _ignored, ...safe } = u;
  return {
    ...safe,
    usuario: safe.usuario ?? null,
    cargo: resolveUserCargo(safe.cargo, safe.rol),
    activo: typeof safe.activo === 'boolean' ? safe.activo : true,
    ...(safe.rol === 'coordinador_seccional' || safe.rol === 'docente'
      ? { anosAsignados: normalizeAnosAsignados(safe.anosAsignados) }
      : { anosAsignados: undefined }),
  };
}

export function sanitizeRepresentante(r: StoredRepresentante): Representante {
  const { passwordHash: _ignored, ...safe } = r;
  return {
    ...safe,
    usuario: safe.usuario ?? null,
    activo: typeof safe.activo === 'boolean' ? safe.activo : true,
  };
}

function getDefaultAdminSeedPassword(): string {
  return process.env.EDUASIST_MASTER_ADMIN_PASSWORD?.trim() || 'admin1234';
}

function getDefaultTeacherSeedPassword(): string {
  return process.env.EDUASIST_DEFAULT_TEACHER_PASSWORD?.trim() || 'docente123';
}

function getDefaultRepSeedPassword(): string {
  return process.env.EDUASIST_DEFAULT_REP_PASSWORD?.trim() || 'rep123';
}

function isMasterAdminUser(u: Pick<Usuario, 'nombre' | 'email' | 'cedula' | 'usuario'>): boolean {
  const nombreLower = (u.nombre || '').trim().toLowerCase();
  const emailLower = (u.email || '').trim().toLowerCase();
  const cedulaLower = (u.cedula || '').trim().toLowerCase();
  const usuarioLower = (u.usuario || '').trim().toLowerCase();
  return (
    nombreLower === 'admin' ||
    usuarioLower === 'admin' ||
    emailLower === 'admin@eduasist.edu' ||
    emailLower === 'admin@educontrol.edu' ||
    cedulaLower === 'admin'
  );
}

function deduplicateConfigEntries(rawList: unknown): ConfiguracionInstitucional[] {
  if (!Array.isArray(rawList)) return [];
  const byKey = new Map<string, ConfiguracionInstitucional>();
  for (let idx = 0; idx < rawList.length; idx++) {
    const item = rawList[idx] as Partial<ConfiguracionInstitucional> | null;
    if (!item || typeof item !== 'object') continue;
    const clave = String(item.clave || '').trim();
    if (!clave || clave === 'lapso_activo') continue;
    const candidate: ConfiguracionInstitucional = {
      idConfig: Number(item.idConfig) || idx + 1,
      clave,
      valor: String(item.valor ?? '').trim(),
      descripcion: item.descripcion != null ? String(item.descripcion) : null,
      updatedAt:
        item.updatedAt instanceof Date
          ? item.updatedAt.toISOString()
          : item.updatedAt
          ? String(item.updatedAt)
          : new Date().toISOString(),
    };
    const prev = byKey.get(clave);
    if (!prev) {
      byKey.set(clave, candidate);
      continue;
    }
    const prevTime =
      prev.updatedAt instanceof Date
        ? prev.updatedAt.getTime()
        : Date.parse(String(prev.updatedAt || '')) || 0;
    const nextTime =
      candidate.updatedAt instanceof Date
        ? candidate.updatedAt.getTime()
        : Date.parse(String(candidate.updatedAt || '')) || 0;
    // Conservar la entrada más reciente (o de mayor idConfig en empate)
    if (nextTime > prevTime || (nextTime === prevTime && candidate.idConfig >= prev.idConfig)) {
      byKey.set(clave, candidate);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.idConfig - b.idConfig);
}

const DEFAULT_PLANTEL_INSTITUTION_NAME = 'Liceo Nacional Bolivariano Gran Mariscal de Ayacucho';

function normalizeTelegramEvents(raw?: Partial<TelegramEventSwitches> | null): TelegramEventSwitches {
  return {
    entrada: raw?.entrada !== false,
    asistenciaSeccion: raw?.asistenciaSeccion !== false,
    horaLibre: raw?.horaLibre !== false,
    receso: raw?.receso !== false,
    salida: raw?.salida !== false,
    diasFeriados: raw?.diasFeriados !== false,
  };
}

function normalizeTelegramConfig(
  raw?: Partial<TelegramInstitutionalConfig> | Record<string, unknown> | null,
  plantelIdentity?: { institutionId: string; institutionName: string }
): TelegramInstitutionalConfig {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<TelegramInstitutionalConfig>;
  const hasEnvCreds = Boolean(
    process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHANNEL_ID?.trim()
  );
  const enabled = typeof src.enabled === 'boolean' ? src.enabled : hasEnvCreds;
  const rawLastStatus = String(src.lastStatus || '');
  const lastStatus: TelegramLastStatus =
    rawLastStatus === 'ok' || rawLastStatus === 'error' || rawLastStatus === 'disabled'
      ? (rawLastStatus as TelegramLastStatus)
      : enabled
      ? 'ok'
      : 'disabled';
  const plantelName = plantelIdentity?.institutionName?.trim() || DEFAULT_PLANTEL_INSTITUTION_NAME;
  const plantelId = plantelIdentity?.institutionId?.trim() || '';

  const rawUpdatedAtIso =
    typeof src.updatedAt === 'string' && src.updatedAt.trim()
      ? normalizeIsoWithTimezone(src.updatedAt)
      : null;

  return {
    enabled,
    institutionFilterId: plantelId,
    institutionDisplayName: plantelName,
    channelId: typeof src.channelId === 'string' ? src.channelId.trim() : '',
    events: normalizeTelegramEvents(src.events),
    lastSentAt:
      typeof src.lastSentAt === 'string' && src.lastSentAt.trim()
        ? normalizeIsoWithTimezone(src.lastSentAt)
        : null,
    lastStatus: enabled ? lastStatus : 'disabled',
    lastError:
      typeof src.lastError === 'string' && src.lastError.trim() ? src.lastError.trim() : null,
    updatedAt: rawUpdatedAtIso || new Date().toISOString(),
  };
}

async function normalizeAndEnsureIntegrity(raw: Partial<DatabaseState>): Promise<DatabaseState> {
  const state: DatabaseState = {
    configuracionInstitucional: deduplicateConfigEntries(raw.configuracionInstitucional),
    recesosInstitucionales: Array.isArray(raw.recesosInstitucionales) ? raw.recesosInstitucionales : [],
    entradasInstitucionales: Array.isArray(raw.entradasInstitucionales)
      ? raw.entradasInstitucionales.map((e, idx) => ({
          idEntrada: Number(e.idEntrada) || idx + 1,
          nombre: String(e.nombre || 'Hora de Entrada Oficial').trim(),
          horaEntrada: String(e.horaEntrada || '07:00').trim().slice(0, 5),
          idAno: e.idAno != null && Number(e.idAno) > 0 ? Number(e.idAno) : null,
          activo: typeof e.activo === 'boolean' ? e.activo : true,
          notificarPush: typeof e.notificarPush === 'boolean' ? e.notificarPush : true,
          descripcion: e.descripcion ? String(e.descripcion).trim() : null,
          ultimaNotificacionFecha: e.ultimaNotificacionFecha ? String(e.ultimaNotificacionFecha).trim() : null,
          ultimaNotificacionHora: e.ultimaNotificacionHora ? String(e.ultimaNotificacionHora).trim() : null,
          ultimaNotificacionAutoFecha: e.ultimaNotificacionAutoFecha
            ? String(e.ultimaNotificacionAutoFecha).trim()
            : null,
          ultimaNotificacionAutoHora: e.ultimaNotificacionAutoHora
            ? String(e.ultimaNotificacionAutoHora).trim()
            : null,
        }))
      : [],
    salidasInstitucionales: Array.isArray(raw.salidasInstitucionales)
      ? raw.salidasInstitucionales.map((s, idx) => ({
          idSalida: Number(s.idSalida) || idx + 1,
          nombre: String(s.nombre || 'Hora de Salida Oficial').trim(),
          horaSalida: String(s.horaSalida || '12:00').trim().slice(0, 5),
          idAno: s.idAno != null && Number(s.idAno) > 0 ? Number(s.idAno) : null,
          activo: typeof s.activo === 'boolean' ? s.activo : true,
          notificarPush: typeof s.notificarPush === 'boolean' ? s.notificarPush : true,
          descripcion: s.descripcion ? String(s.descripcion).trim() : null,
          ultimaNotificacionFecha: s.ultimaNotificacionFecha ? String(s.ultimaNotificacionFecha).trim() : null,
          ultimaNotificacionHora: s.ultimaNotificacionHora ? String(s.ultimaNotificacionHora).trim() : null,
          ultimaNotificacionAutoFecha: s.ultimaNotificacionAutoFecha
            ? String(s.ultimaNotificacionAutoFecha).trim()
            : null,
          ultimaNotificacionAutoHora: s.ultimaNotificacionAutoHora
            ? String(s.ultimaNotificacionAutoHora).trim()
            : null,
        }))
      : [],
    lapsosEscolares: Array.isArray(raw.lapsosEscolares) ? raw.lapsosEscolares : [],
    anosEscolares: Array.isArray(raw.anosEscolares) ? raw.anosEscolares : [],
    secciones: Array.isArray(raw.secciones) ? raw.secciones : [],
    materias: Array.isArray(raw.materias) ? raw.materias : [],
    docenteMaterias: Array.isArray(raw.docenteMaterias) ? raw.docenteMaterias : [],
    suplenciasDocentes: Array.isArray(raw.suplenciasDocentes)
      ? raw.suplenciasDocentes.map((s, idx) => {
          const idMateriaVal =
            s.idMateria != null && Number(s.idMateria) > 0 ? Number(s.idMateria) : null;
          const alcanceCompleto =
            typeof s.alcanceCompleto === 'boolean'
              ? s.alcanceCompleto
              : idMateriaVal === null;
          return {
            idSuplencia: Number(s.idSuplencia) || idx + 1,
            idSuplente: Number(s.idSuplente),
            idDocenteTitular: Number(s.idDocenteTitular),
            alcanceCompleto,
            idDocenteMateria:
              !alcanceCompleto && s.idDocenteMateria != null && Number(s.idDocenteMateria) > 0
                ? Number(s.idDocenteMateria)
                : null,
            idMateria: alcanceCompleto ? null : idMateriaVal,
            idAno: s.idAno != null && Number(s.idAno) > 0 ? Number(s.idAno) : null,
            idSeccion: s.idSeccion != null && Number(s.idSeccion) > 0 ? Number(s.idSeccion) : null,
            activo: typeof s.activo === 'boolean' ? s.activo : true,
            fechaInicio: s.fechaInicio ? String(s.fechaInicio).trim() : null,
            fechaFin: s.fechaFin ? String(s.fechaFin).trim() : null,
            motivo: s.motivo ? String(s.motivo).trim() : null,
            createdAt: s.createdAt || new Date().toISOString(),
          };
        })
      : [],
    representantes: Array.isArray(raw.representantes) ? (raw.representantes as StoredRepresentante[]) : [],
    estudiantes: Array.isArray(raw.estudiantes)
      ? raw.estudiantes.map((e) => {
          const estadoNorm: EstadoAcademicoEstudiante =
            e.estadoAcademico === 'EGRESADO'
              ? 'EGRESADO'
              : e.estadoAcademico === 'RETIRADO'
              ? 'RETIRADO'
              : 'ACTIVO';
          return {
            ...e,
            idAnoActual: estadoNorm === 'ACTIVO' && e.idAnoActual != null ? Number(e.idAnoActual) : null,
            idSeccion: estadoNorm === 'ACTIVO' && e.idSeccion != null ? Number(e.idSeccion) : null,
            estadoAcademico: estadoNorm,
          };
        })
      : [],
    asistencia: Array.isArray(raw.asistencia) ? raw.asistencia : [],
    horarios: Array.isArray(raw.horarios) ? raw.horarios : [],
    users: Array.isArray(raw.users) ? (raw.users as StoredUser[]) : [],
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
    pushSubscriptions: Array.isArray(raw.pushSubscriptions)
      ? raw.pushSubscriptions.map((p) => ({
          ...p,
          vapidKeyHash: p.vapidKeyHash ?? null,
          lastAuthFailureAt: p.lastAuthFailureAt ?? null,
        }))
      : [],
    pushRotationHistory: Array.isArray(raw.pushRotationHistory)
      ? raw.pushRotationHistory
          .filter((h) => {
            if (!h || typeof h.endpoint !== 'string' || !h.p256dhHash || !h.authHash) return false;
            const recordedMs = Date.parse(h.recordedAt || '');
            return !Number.isNaN(recordedMs) && Date.now() - recordedMs <= 30 * 86_400_000;
          })
          .slice(0, 500)
      : [],
    milestoneDispatches: Array.isArray(raw.milestoneDispatches) ? raw.milestoneDispatches : [],
    diasNoLaborables: Array.isArray(raw.diasNoLaborables)
      ? raw.diasNoLaborables.map((d, idx) => ({
          id: Number(d.id) || idx + 1,
          fechaInicio: String(d.fechaInicio || '').trim(),
          fechaFin: String(d.fechaFin || d.fechaInicio || '').trim(),
          motivo: String(d.motivo || 'Día No Laborable').trim(),
          lapsoId: d.lapsoId != null && Number(d.lapsoId) > 0 ? Number(d.lapsoId) : null,
          createdAt: d.createdAt || new Date().toISOString(),
        }))
      : [],
    notificacionesRepresentante: Array.isArray(raw.notificacionesRepresentante)
      ? raw.notificacionesRepresentante.map((n, idx) => ({
          idNotificacion: Number(n.idNotificacion) || idx + 1,
          idRepresentante: Number(n.idRepresentante),
          tipo: (['entrada', 'asistencia', 'justificacion', 'receso', 'salida', 'hora_libre'].includes(String(n.tipo))
            ? n.tipo
            : 'asistencia') as TipoNotificacionRepresentante,
          titulo: String(n.titulo || 'Notificación Escolar'),
          mensaje: String(n.mensaje || ''),
          fechaEvento: String(n.fechaEvento || ''),
          horaEvento: String(n.horaEvento || ''),
          leida: Boolean(n.leida),
          leidaAt: n.leidaAt ? normalizeIsoWithTimezone(n.leidaAt) : null,
          createdAt: normalizeIsoWithTimezone(n.createdAt),
          metadata: n.metadata,
        }))
      : [],
    resumenesAsistencia: Array.isArray(raw.resumenesAsistencia)
      ? raw.resumenesAsistencia.map((r, idx) => ({
          idResumen: Number(r.idResumen) || idx + 1,
          estudianteId: Number(r.estudianteId),
          ...(r.estudianteCedula ? { estudianteCedula: String(r.estudianteCedula) } : {}),
          ...(r.estudianteNombre ? { estudianteNombre: String(r.estudianteNombre) } : {}),
          ...(r.estadoAcademico ? { estadoAcademico: r.estadoAcademico } : {}),
          anioEscolarId: r.anioEscolarId != null && Number(r.anioEscolarId) > 0 ? Number(r.anioEscolarId) : null,
          ...(r.nombreNivel ? { nombreNivel: String(r.nombreNivel) } : {}),
          anioLectivo: String(r.anioLectivo || '').trim(),
          lapsoId: r.lapsoId != null && Number(r.lapsoId) > 0 ? Number(r.lapsoId) : null,
          lapsoNombre: r.lapsoNombre ?? null,
          totalRegistros: Math.max(0, Number(r.totalRegistros) || 0),
          presentes: Math.max(0, Number(r.presentes) || 0),
          ausentes: Math.max(0, Number(r.ausentes) || 0),
          tardes: Math.max(0, Number(r.tardes) || 0),
          justificados: Math.max(0, Number(r.justificados) || 0),
          reposoMedico: Math.max(0, Number(r.reposoMedico) || 0),
          porcentajeAsistencia: Math.min(100, Math.max(0, Number(r.porcentajeAsistencia) || 0)),
          fechaCompactacion: normalizeIsoWithTimezone(String(r.fechaCompactacion || '')),
        }))
      : [],
    backupLogs: Array.isArray(raw.backupLogs)
      ? raw.backupLogs.map((b, idx) => ({
          id: Number(b.id) || idx + 1,
          fechaHora: normalizeIsoWithTimezone(String(b.fechaHora || '')),
          usuarioId: b.usuarioId != null && Number(b.usuarioId) > 0 ? Number(b.usuarioId) : null,
          usuarioNombre: String(b.usuarioNombre || 'Dirección General'),
          usuarioEmail: b.usuarioEmail ? String(b.usuarioEmail) : null,
          tipo: (b.tipo === 'cierre_anio' ? 'cierre_anio' : 'completo') as TipoBackupLog,
          origen: (b.origen === 'previo_cierre' ? 'previo_cierre' : 'manual') as OrigenBackupLog,
          estado: (b.estado === 'fallido' ? 'fallido' : 'exitoso') as EstadoBackupLog,
          tamanoBytes: Math.max(0, Number(b.tamanoBytes) || 0),
          totalRegistros: Math.max(0, Number(b.totalRegistros) || 0),
          checksum: b.checksum ? String(b.checksum) : null,
          archivoNombre: b.archivoNombre ? String(b.archivoNombre) : null,
          nombreInstitucion: b.nombreInstitucion ? String(b.nombreInstitucion) : null,
          detalleError: b.detalleError ? String(b.detalleError) : null,
        }))
      : [],
  };

  // Garantizar hashes bcrypt y campos usuario/activo en personal institucional
  for (let i = 0; i < state.users.length; i++) {
    const u = state.users[i];
    const rawHash: unknown = u.passwordHash;
    let hash: string;
    if (isBcryptHash(rawHash)) {
      hash = rawHash;
    } else {
      const plain =
        typeof rawHash === 'string' && rawHash.trim().length > 0
          ? rawHash.trim()
          : u.rol === 'director' || u.rol === 'coordinador' || u.rol === 'coordinador_seccional'
          ? getDefaultAdminSeedPassword()
          : getDefaultTeacherSeedPassword();
      hash = await bcrypt.hash(plain, 10);
    }
    let normalizedUserEmail = normalizeEmail(u.email);
    if (normalizedUserEmail.endsWith('@educontrol.edu')) {
      const migratedEmail = normalizedUserEmail.replace(/@educontrol\.edu$/, '@eduasist.edu');
      const alreadyExists = state.users.some(
        (other, idx) => idx !== i && normalizeEmail(other.email) === migratedEmail
      );
      if (!alreadyExists) {
        normalizedUserEmail = migratedEmail;
      }
    }
    const defaultUsuario =
      u.usuario && String(u.usuario).trim()
        ? String(u.usuario).trim()
        : normalizedUserEmail === 'admin@eduasist.edu' || normalizedUserEmail === 'admin@educontrol.edu'
        ? 'admin'
        : null;
    state.users[i] = {
      ...u,
      email: normalizedUserEmail,
      usuario: defaultUsuario,
      cargo: resolveUserCargo(u.cargo, u.rol),
      activo: typeof u.activo === 'boolean' ? u.activo : true,
      passwordHash: hash,
      ...(u.rol === 'coordinador_seccional' || u.rol === 'docente'
        ? { anosAsignados: normalizeAnosAsignados(u.anosAsignados) }
        : { anosAsignados: undefined }),
    };
  }

  // Garantizar usuario maestro admin@eduasist.edu si faltase
  const hasAdmin = state.users.some(
    (u) => u.email === 'admin@eduasist.edu' || u.email === 'admin@educontrol.edu' || u.usuario?.toLowerCase() === 'admin'
  );
  if (!hasAdmin) {
    const adminHash = await bcrypt.hash(getDefaultAdminSeedPassword(), 10);
    state.users.push({
      id: nextNumericId(state.users, (u) => u.id),
      uid: 'usr_admin_master',
      usuario: 'admin',
      email: 'admin@eduasist.edu',
      nombre: 'Admin',
      apellidos: 'Principal',
      cedula: 'admin',
      telefono: '0414-0000000',
      rol: 'director',
      cargo: 'Director',
      activo: true,
      passwordHash: adminHash,
      createdAt: new Date().toISOString(),
    });
  }

  // Garantizar hashes bcrypt y campos usuario/activo en representantes
  let cachedDefaultRepHash: string | null = null;
  for (let i = 0; i < state.representantes.length; i++) {
    const r = state.representantes[i];
    const rawHash: unknown = r.passwordHash;
    let hash: string;
    if (isBcryptHash(rawHash)) {
      hash = rawHash;
    } else if (typeof rawHash === 'string' && rawHash.trim().length > 0) {
      hash = await bcrypt.hash(rawHash.trim(), 10);
    } else {
      if (!cachedDefaultRepHash) {
        cachedDefaultRepHash = await bcrypt.hash(getDefaultRepSeedPassword(), 10);
      }
      hash = cachedDefaultRepHash;
    }
    state.representantes[i] = {
      ...r,
      email: normalizeEmail(r.email),
      usuario: r.usuario && String(r.usuario).trim() ? String(r.usuario).trim() : null,
      activo: typeof r.activo === 'boolean' ? r.activo : true,
      passwordHash: hash,
    };
  }

  // Garantizar configuración institucional básica (año lectivo, nombre oficial y código DEA)
  {
    const nowIso = new Date().toISOString();
    const hasKey = (clave: string) =>
      state.configuracionInstitucional.some((c) => c.clave === clave && String(c.valor || '').trim().length > 0);
    if (!hasKey('ano_lectivo')) {
      upsertConfigEntry(state, 'ano_lectivo', '2025 - 2026', 'Año lectivo escolar', nowIso);
    }
    if (!hasKey('nombre_institucion')) {
      upsertConfigEntry(
        state,
        'nombre_institucion',
        'Liceo Nacional Bolivariano Gran Mariscal de Ayacucho',
        'Nombre oficial del plantel',
        nowIso
      );
    }
    if (!hasKey('codigo_plantel') && state.configuracionInstitucional.length <= 2) {
      upsertConfigEntry(state, 'codigo_plantel', 'S0424D0101', 'Código DEA oficial', nowIso);
    }
  }

  {
    const plantelIdentity = resolveInstitutionIdentityInDb(state);
    state.telegramConfig = normalizeTelegramConfig(raw.telegramConfig, plantelIdentity);
  }

  if (
    raw.vapidKeys &&
    typeof raw.vapidKeys.publicKey === 'string' &&
    raw.vapidKeys.publicKey.trim() &&
    typeof raw.vapidKeys.privateKey === 'string' &&
    raw.vapidKeys.privateKey.trim()
  ) {
    state.vapidKeys = {
      publicKey: raw.vapidKeys.publicKey.trim(),
      privateKey: raw.vapidKeys.privateKey.trim(),
      subject: String(raw.vapidKeys.subject || 'mailto:notificaciones@eduasist.edu').trim(),
      updatedAt: String(raw.vapidKeys.updatedAt || new Date().toISOString()),
    };
  }

  // Garantizar configuración inicial de los 3 lapsos escolares oficiales si está vacía
  const anoLectivoConfig =
    state.configuracionInstitucional.find((c) => c.clave === 'ano_lectivo')?.valor || '2025 - 2026';

  if (state.lapsosEscolares.length === 0) {
    const nowIso = new Date().toISOString();
    const today = getLocalTodayDateString();
    // Determinar año base a partir de las asistencias existentes o fecha actual (ciclo Septiembre - Julio)
    const latestAsistDate = state.asistencia.reduce(
      (max, a) => (a.fecha > max ? a.fecha : max),
      ''
    );
    const refDate = latestAsistDate || today;
    const refYear = Number(refDate.slice(0, 4)) || 2026;
    const refMonth = Number(refDate.slice(5, 7)) || 9;
    const startYear = refMonth >= 8 ? refYear : refYear - 1;
    const endYear = startYear + 1;

    const defaults: LapsoEscolar[] = [
      {
        id: 1,
        nombre: 'Primer Lapso',
        numeroLapso: 1,
        fechaInicio: `${startYear}-09-14`,
        fechaFin: `${startYear}-12-18`,
        anioEscolar: anoLectivoConfig,
        activo: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: 2,
        nombre: 'Segundo Lapso',
        numeroLapso: 2,
        fechaInicio: `${endYear}-01-07`,
        fechaFin: `${endYear}-03-27`,
        anioEscolar: anoLectivoConfig,
        activo: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: 3,
        nombre: 'Tercer Lapso',
        numeroLapso: 3,
        fechaInicio: `${endYear}-04-06`,
        fechaFin: `${endYear}-07-17`,
        anioEscolar: anoLectivoConfig,
        activo: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];

    const matchingToday = defaults.find((l) => l.fechaInicio <= today && today <= l.fechaFin);
    if (matchingToday) {
      matchingToday.activo = true;
    } else {
      defaults[0].activo = true;
    }
    state.lapsosEscolares = defaults;
  } else {
    state.lapsosEscolares = state.lapsosEscolares.map((l, index) => ({
      id: Number(l.id) || index + 1,
      nombre: String(l.nombre || `Lapso ${l.numeroLapso || index + 1}`).trim(),
      numeroLapso: ([1, 2, 3].includes(Number(l.numeroLapso)) ? Number(l.numeroLapso) : 1) as 1 | 2 | 3,
      fechaInicio: String(l.fechaInicio).trim(),
      fechaFin: String(l.fechaFin).trim(),
      anioEscolar: String(l.anioEscolar || anoLectivoConfig).trim(),
      activo: Boolean(l.activo),
      createdAt: l.createdAt || new Date().toISOString(),
      updatedAt: l.updatedAt || new Date().toISOString(),
    }));
  }

  // Vincular cada registro de asistencia con su lapso_id correspondiente según su fecha
  syncAsistenciaLapsoIds(state);

  return state;
}

function findLapsoByDate(lapsos: LapsoEscolar[], fecha: string): LapsoEscolar | null {
  if (!fecha || lapsos.length === 0) return null;
  const activeMatches = lapsos.filter((l) => l.activo && l.fechaInicio <= fecha && fecha <= l.fechaFin);
  if (activeMatches.length > 0) return activeMatches[0];
  const anyMatches = lapsos
    .filter((l) => l.fechaInicio <= fecha && fecha <= l.fechaFin)
    .sort((a, b) => a.numeroLapso - b.numeroLapso);
  return anyMatches[0] || null;
}

function syncAsistenciaLapsoIds(state: DatabaseState): void {
  const validLapsoIds = new Set(state.lapsosEscolares.map((l) => l.id));
  for (let i = 0; i < state.asistencia.length; i++) {
    const rec = state.asistencia[i];
    const matched = findLapsoByDate(state.lapsosEscolares, rec.fecha);
    if (matched) {
      rec.lapsoId = matched.id;
    } else if (rec.lapsoId != null && !validLapsoIds.has(rec.lapsoId)) {
      rec.lapsoId = null;
    } else if (rec.lapsoId === undefined) {
      rec.lapsoId = null;
    }
  }
}

async function persistLocalFileAtomic(state: DatabaseState): Promise<void> {
  await fs.promises.mkdir(DB_DIR, { recursive: true });
  const tmpFile = path.join(DB_DIR, `eduasist-db.${process.pid}.${Date.now()}.tmp`);
  // Formato compacto en disco para minimizar tamaño y tiempo de serialización en escrituras frecuentes
  const serialized = JSON.stringify(state);
  let fh: fs.promises.FileHandle | null = null;
  try {
    fh = await fs.promises.open(tmpFile, 'w');
    await fh.writeFile(serialized, 'utf-8');
    await fh.sync();
    await fh.close();
    fh = null;
    await fs.promises.rename(tmpFile, DB_FILE);
    try {
      const stat = await fs.promises.stat(DB_FILE);
      cachedDbMtimeMs = stat.mtimeMs;
    } catch {
      cachedDbMtimeMs = null;
    }
  } catch (err) {
    if (fh) {
      await fh.close().catch(() => {});
    }
    await fs.promises.unlink(tmpFile).catch(() => {});
    throw err;
  }
}

async function persistDbAtomic(state: DatabaseState): Promise<void> {
  if (hasFirebaseCredentialsConfigured()) {
    try {
      const fsWrite = await writeDatabaseStateToFirestore(state);
      firestoreConnected = true;
      firestoreLastError = null;
      firestoreLastSyncAt = fsWrite.updatedAt;
      firestoreStateByteSize = fsWrite.byteSize;
      // Mantener espejo local no bloqueante en disco si es escribible
      try {
        await persistLocalFileAtomic(state);
      } catch (diskErr) {
        console.warn(
          '[LocalDB] No se pudo actualizar espejo local en disco (Firestore sincronizado correctamente):',
          diskErr
        );
      }
      return;
    } catch (fsErr) {
      const safeErr = sanitizeFirestoreErrorMessage(fsErr);
      firestoreConnected = false;
      firestoreLastError = safeErr;
      console.error(
        `[Firestore] Error escribiendo en Firestore (${safeErr}); guardando contingencia en disco local (${DB_DIR}).`
      );
      await persistLocalFileAtomic(state);
      return;
    }
  }

  await persistLocalFileAtomic(state);
}

const AUXILIARY_FILES_TO_SKIP_IN_RECOVERY = new Set([
  'staff-sessions.json',
  'telegram-config.json',
  'vapid-keys.json',
  '.jwt-secret',
]);

function logLocalDiskPersistenceDiagnostics(): void {
  if (startupDiagnosticLogged) return;
  startupDiagnosticLogged = true;
  console.log(
    `[LocalDB] Ruta efectiva de almacenamiento local (resolvedDataDir): ${DB_DIR} (Origen: ${
      isPersistentDataDirActive
        ? 'process.env.EDUASIST_DATA_DIR'
        : dataDirFallbackReason
        ? `fallback local tras error en EDUASIST_DATA_DIR (${dataDirFallbackReason})`
        : 'fallback efímero ./data'
    }).`
  );
  if (!isPersistentDataDirActive) {
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[LocalDB] ADVERTENCIA DE PRODUCCIÓN: Ni Firebase Firestore ni EDUASIST_DATA_DIR persistente están activos. El almacenamiento actual usa disco efímero; tras un Publish o reemplazo de contenedor, los datos pueden sufrir rollback al estado semilla.'
      );
    } else {
      console.info(
        `[LocalDB] Modo local de prueba: Firebase no configurado; operando con almacenamiento local en ${DB_DIR}.`
      );
    }
  }
}

async function listSortedJsonCandidatesInDir(dir: string): Promise<Array<{ filePath: string; mtimeMs: number }>> {
  const candidates: Array<{ filePath: string; mtimeMs: number }> = [];
  try {
    if (!fs.existsSync(dir)) return candidates;
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      if (
        entry.name === path.basename(DB_FILE) ||
        entry.name === path.basename(LEGACY_DB_FILE) ||
        AUXILIARY_FILES_TO_SKIP_IN_RECOVERY.has(entry.name) ||
        entry.name.includes('.corrupt.') ||
        entry.name.includes('.tmp') ||
        entry.name.startsWith('cierre-')
      ) {
        continue;
      }
      const filePath = path.join(dir, entry.name);
      const stat = await fs.promises.stat(filePath).catch(() => null);
      if (stat && stat.size > 0) {
        candidates.push({ filePath, mtimeMs: stat.mtimeMs });
      }
    }
  } catch {
    // Ignorar error de lectura de directorio
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates;
}

async function tryRecoverFullBackupFromDisk(): Promise<{
  data: Partial<DatabaseState>;
  sourceFile: string;
  mtimeMs: number;
  verifiedChecksum: boolean;
} | null> {
  // Priorizar estrictamente ${resolvedDataDir}/backups antes de buscar respaldos sueltos en resolvedDataDir
  const prioritizedDirs = [BACKUPS_DIR, DB_DIR];
  for (const dir of prioritizedDirs) {
    const candidates = await listSortedJsonCandidatesInDir(dir);
    for (const candidate of candidates) {
      try {
        const raw = await fs.promises.readFile(candidate.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        const dataObj = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        if (!dataObj || !Array.isArray(dataObj.users) || !Array.isArray(dataObj.estudiantes)) {
          continue;
        }
        let verifiedChecksum = false;
        const providedChecksum = String(parsed?.metadata?.checksumSha256 || '').trim().toLowerCase();
        if (parsed?.data && providedChecksum) {
          if (!/^[a-f0-9]{64}$/.test(providedChecksum)) {
            console.warn(
              `[LocalDB] Respaldo omitido en recuperación automática por checksum inválido: ${candidate.filePath}`
            );
            continue;
          }
          const expectedChecksum = computeBackupChecksum(parsed.data);
          const checksumOk = crypto.timingSafeEqual(
            Buffer.from(providedChecksum, 'hex'),
            Buffer.from(expectedChecksum, 'hex')
          );
          if (!checksumOk) {
            console.warn(
              `[LocalDB] Respaldo omitido en recuperación automática por discrepancia SHA-256: ${candidate.filePath}`
            );
            continue;
          }
          verifiedChecksum = true;
        }
        console.warn(
          `[LocalDB] Recuperando base de datos desde respaldo válido en disco: ${candidate.filePath}`
        );
        return {
          data: dataObj as Partial<DatabaseState>,
          sourceFile: candidate.filePath,
          mtimeMs: candidate.mtimeMs,
          verifiedChecksum,
        };
      } catch {
        // Ignorar candidato inválido y probar el siguiente respaldo más reciente
      }
    }
  }
  return null;
}

async function loadOrInitializeDb(): Promise<DatabaseState> {
  if (cachedDb && !initPromise) {
    if (firestoreConnected || hasFirebaseCredentialsConfigured()) {
      return cachedDb;
    }
    const currentCached = cachedDb;
    try {
      const stat = await fs.promises.stat(DB_FILE);
      if (cachedDbMtimeMs !== null && stat.mtimeMs === cachedDbMtimeMs) {
        return currentCached;
      }
      // Recargar si el archivo fue modificado externamente en disco
      cachedDb = null;
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        cachedDb = null;
      } else {
        return currentCached;
      }
    }
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const fsConfig = getFirestoreEnvConfig();
    if (fsConfig.configured && fsConfig.keyParseError) {
      firestoreConnected = false;
      firestoreLastError = sanitizeFirestoreErrorMessage(fsConfig.keyParseError);
      console.warn(
        `[Firestore] ADVERTENCIA: ${firestoreLastError} Activando fallback seguro a disco local (${DB_DIR}).`
      );
    } else if (fsConfig.configured) {
      console.log(
        `[Firestore] Conectando a Firebase Firestore (${fsConfig.projectId} -> ${fsConfig.collectionName}/${fsConfig.documentId}, DB: ${fsConfig.databaseId})...`
      );
      try {
        const fsRead = await readDatabaseStateFromFirestore();
        if (fsRead.exists && fsRead.state) {
          cachedDb = await normalizeAndEnsureIntegrity(fsRead.state as Partial<DatabaseState>);
          firestoreConnected = true;
          firestoreLastError = null;
          firestoreLastSyncAt = fsRead.updatedAt;
          firestoreStateByteSize = fsRead.byteSize;
          lastInitializationMode = 'firestore_existing';
          try {
            await persistLocalFileAtomic(cachedDb);
          } catch {
            // Espejo local opcional
          }
          console.log(
            `[Firestore] Base de datos activa cargada desde Firestore (${cachedDb.users.length} personal, ${cachedDb.representantes.length} representantes, ${cachedDb.estudiantes.length} estudiantes, ${fsRead.byteSize} bytes).`
          );
          return cachedDb;
        }

        // Si Firestore aún no tiene documento inicial, sembrar desde la semilla maestra y guardar en Firestore
        let seedData: Partial<DatabaseState> = {};
        try {
          if (fs.existsSync(SEED_BACKUP_FILE)) {
            const seedText = await fs.promises.readFile(SEED_BACKUP_FILE, 'utf-8');
            const seedJson = JSON.parse(seedText);
            if (seedJson?.data) {
              seedData = seedJson.data;
            }
          }
        } catch (err) {
          console.error('[Firestore] No se pudo leer el archivo semilla JSON:', err);
        }

        cachedDb = await normalizeAndEnsureIntegrity(seedData);
        const fsWrite = await writeDatabaseStateToFirestore(cachedDb);
        firestoreConnected = true;
        firestoreLastError = null;
        firestoreLastSyncAt = fsWrite.updatedAt;
        firestoreStateByteSize = fsWrite.byteSize;
        lastInitializationMode = 'firestore_seeded';
        try {
          await persistLocalFileAtomic(cachedDb);
        } catch {
          // Espejo local opcional
        }
        console.log(
          `[Firestore] Documento inicial ausente en Firestore; sembrado desde semilla maestra y persistido en ${fsConfig.collectionName}/${fsConfig.documentId} (${cachedDb.users.length} personal, ${cachedDb.representantes.length} representantes, ${cachedDb.estudiantes.length} estudiantes).`
        );
        return cachedDb;
      } catch (fsErr) {
        const safeErr = sanitizeFirestoreErrorMessage(fsErr);
        firestoreConnected = false;
        firestoreLastError = safeErr;
        console.error(
          `[Firestore] ADVERTENCIA: Fallo al conectar con Firestore (${safeErr}). Activando fallback seguro a disco local (${DB_DIR}).`
        );
      }
    } else if (
      fsConfig.envChecklist.hasProjectId ||
      fsConfig.envChecklist.hasClientEmail ||
      fsConfig.envChecklist.hasPrivateKey
    ) {
      const missingVars: string[] = [];
      if (!fsConfig.envChecklist.hasProjectId) missingVars.push('FIREBASE_PROJECT_ID');
      if (!fsConfig.envChecklist.hasClientEmail) missingVars.push('FIREBASE_CLIENT_EMAIL');
      if (!fsConfig.envChecklist.hasPrivateKey) missingVars.push('FIREBASE_PRIVATE_KEY');
      firestoreLastError = `Faltan variables de Firebase en el entorno: ${missingVars.join(', ')}.`;
      console.warn(`[Firestore] ADVERTENCIA: ${firestoreLastError}`);
    }

    logLocalDiskPersistenceDiagnostics();

    let corruptQuarantined = false;

    if (fs.existsSync(DB_FILE)) {
      try {
        const stat = await fs.promises.stat(DB_FILE);
        const rawText = await fs.promises.readFile(DB_FILE, 'utf-8');
        const parsed = JSON.parse(rawText) as Partial<DatabaseState>;
        cachedDb = await normalizeAndEnsureIntegrity(parsed);
        cachedDbMtimeMs = stat.mtimeMs;
        lastInitializationMode = lastInitializationMode || 'existing_db';
        return cachedDb;
      } catch (err) {
        console.error('[LocalDB] ERROR CRÍTICO leyendo/normalizando DB_FILE existente:', err);
        const quarantinePath = path.join(DB_DIR, `eduasist-db.corrupt.${Date.now()}.json`);
        try {
          await fs.promises.rename(DB_FILE, quarantinePath);
          corruptQuarantined = true;
          console.error(`[LocalDB] Archivo dañado puesto en cuarentena en: ${quarantinePath}`);
        } catch (quarantineErr) {
          try {
            await fs.promises.copyFile(DB_FILE, quarantinePath);
            corruptQuarantined = true;
            console.error(`[LocalDB] Copia de respaldo del archivo dañado guardada en: ${quarantinePath}`);
          } catch (copyErr) {
            console.error('[LocalDB] No se pudo respaldar el archivo dañado antes de recuperar:', quarantineErr, copyErr);
          }
        }
      }
    }

    // Siempre intentar recuperar el respaldo más reciente de ${resolvedDataDir}/backups antes de usar la semilla
    const recovered = await tryRecoverFullBackupFromDisk();
    if (recovered) {
      cachedDb = await normalizeAndEnsureIntegrity(recovered.data);
      appendAuditLogInMemory(cachedDb, {
        idUsuario: null,
        emailOCedula: 'sistema@eduasist.edu',
        rol: 'director',
        accion: 'AUTO_RECUPERACION_DESDE_RESPALDO',
        entidad: 'DATABASE',
        idEntidad: 'auto_recovery',
        detalles: {
          motivo: corruptQuarantined ? 'archivo_principal_corrupto' : 'db_principal_ausente',
          archivoRespaldo: path.basename(recovered.sourceFile),
          rutaRespaldo: recovered.sourceFile,
          directorioDatos: DB_DIR,
          origenDirectorio: resolvedDataDirSource,
          checksumVerificado: recovered.verifiedChecksum,
          fechaRespaldo: new Date(recovered.mtimeMs).toISOString(),
        },
      });
      await persistLocalFileAtomic(cachedDb);
      lastInitializationMode = 'recovered_from_backup';
      recoveredBackupFile = path.basename(recovered.sourceFile);
      console.warn(
        `[LocalDB] Base de datos restaurada automáticamente desde respaldo "${recovered.sourceFile}" (${cachedDb.users.length} personal, ${cachedDb.representantes.length} representantes, ${cachedDb.estudiantes.length} estudiantes).`
      );
      return cachedDb;
    }

    if (fs.existsSync(LEGACY_DB_FILE)) {
      try {
        const legacyText = await fs.promises.readFile(LEGACY_DB_FILE, 'utf-8');
        const parsed = JSON.parse(legacyText) as Partial<DatabaseState>;
        cachedDb = await normalizeAndEnsureIntegrity(parsed);
        await persistLocalFileAtomic(cachedDb);
        lastInitializationMode = 'legacy_migrated';
        return cachedDb;
      } catch (err) {
        console.warn('[LocalDB] Archivo legado ilegible:', err);
      }
    }

    let seedData: Partial<DatabaseState> = {};
    try {
      if (fs.existsSync(SEED_BACKUP_FILE)) {
        const seedText = await fs.promises.readFile(SEED_BACKUP_FILE, 'utf-8');
        const seedJson = JSON.parse(seedText);
        if (seedJson?.data) {
          seedData = seedJson.data;
        }
      }
    } catch (err) {
      console.error('[LocalDB] No se pudo leer el archivo semilla JSON:', err);
    }

    cachedDb = await normalizeAndEnsureIntegrity(seedData);
    await persistLocalFileAtomic(cachedDb);
    lastInitializationMode = 'master_seed';
    console.log(
      `[LocalDB] Base de datos inicializada desde semilla maestra en ${DB_FILE} (${cachedDb.users.length} personal, ${cachedDb.representantes.length} representantes, ${cachedDb.estudiantes.length} estudiantes).`
    );
    return cachedDb;
  })().finally(() => {
    initPromise = null;
  });

  return initPromise;
}

export async function initializeDatabaseOnBoot(): Promise<void> {
  await loadOrInitializeDb();
}

export async function getPersistenceRuntimeDiagnostics(): Promise<{
  persistenceMode: 'firestore' | 'local_persistent' | 'local_ephemeral';
  isFirestoreConnected: boolean;
  hasFirebaseCredentials: boolean;
  firestoreCollectionPath: string | null;
  firestoreProjectId: string | null;
  firestoreDatabaseId: string | null;
  firestoreLastSyncAt: string | null;
  firestoreStateByteSize: number | null;
  firestoreError: string | null;
  firebaseEnvChecklist: {
    hasProjectId: boolean;
    hasClientEmail: boolean;
    hasPrivateKey: boolean;
    hasValidPrivateKey: boolean;
    hasExplicitDatabaseId: boolean;
    projectIdPreview: string | null;
    databaseId: string;
  };
  isPersistentDataDirConfigured: boolean;
  dataDirSource: 'env' | 'ephemeral_fallback';
  resolvedDataDir: string;
  backupsDir: string;
  dbFileExists: boolean;
  backupsOnDiskCount: number;
  latestBackupOnDisk: {
    filename: string;
    updatedAt: string;
    sizeBytes: number;
  } | null;
  lastInitializationMode:
    | 'firestore_existing'
    | 'firestore_seeded'
    | 'existing_db'
    | 'recovered_from_backup'
    | 'legacy_migrated'
    | 'master_seed'
    | null;
  recoveredBackupFile: string | null;
  hasPersistedVapidKeysInDb: boolean;
}> {
  const fsConfig = getFirestoreEnvConfig();
  const candidates = await listSortedJsonCandidatesInDir(BACKUPS_DIR);
  let latestBackupOnDisk: { filename: string; updatedAt: string; sizeBytes: number } | null = null;
  if (candidates.length > 0) {
    const newest = candidates[0];
    const stat = await fs.promises.stat(newest.filePath).catch(() => null);
    if (stat) {
      latestBackupOnDisk = {
        filename: path.basename(newest.filePath),
        updatedAt: new Date(stat.mtimeMs).toISOString(),
        sizeBytes: stat.size,
      };
    }
  }
  const persistenceMode: 'firestore' | 'local_persistent' | 'local_ephemeral' = firestoreConnected
    ? 'firestore'
    : isPersistentDataDirActive
    ? 'local_persistent'
    : 'local_ephemeral';

  return {
    persistenceMode,
    isFirestoreConnected: firestoreConnected,
    hasFirebaseCredentials: fsConfig.configured,
    firestoreCollectionPath: fsConfig.configured ? `${fsConfig.collectionName}/${fsConfig.documentId}` : null,
    firestoreProjectId: fsConfig.configured ? fsConfig.projectId : null,
    firestoreDatabaseId: fsConfig.configured ? fsConfig.databaseId : null,
    firestoreLastSyncAt,
    firestoreStateByteSize,
    firestoreError: firestoreLastError,
    firebaseEnvChecklist: fsConfig.envChecklist,
    isPersistentDataDirConfigured: isPersistentDataDirActive,
    dataDirSource: resolvedDataDirSource,
    resolvedDataDir: DB_DIR,
    backupsDir: BACKUPS_DIR,
    dbFileExists: fs.existsSync(DB_FILE),
    backupsOnDiskCount: candidates.length,
    latestBackupOnDisk,
    lastInitializationMode,
    recoveredBackupFile,
    hasPersistedVapidKeysInDb: Boolean(
      cachedDb?.vapidKeys?.publicKey && cachedDb?.vapidKeys?.privateKey
    ),
  };
}

async function withWriteLock<T>(fn: (db: DatabaseState) => Promise<T> | T): Promise<T> {
  const run = async () => {
    const currentDb = await loadOrInitializeDb();
    const draftDb = structuredClone(currentDb);
    if (pendingRoutineAuditLogs.length > 0) {
      const queued = pendingRoutineAuditLogs.splice(0, pendingRoutineAuditLogs.length);
      for (const item of queued) {
        appendAuditLogInMemory(draftDb, item);
      }
    }
    if (routineAuditFlushTimer) {
      clearTimeout(routineAuditFlushTimer);
      routineAuditFlushTimer = null;
    }
    const result = await fn(draftDb);
    await persistDbAtomic(draftDb);
    cachedDb = draftDb;
    return result;
  };
  const next = writeQueue.then(run, run);
  writeQueue = next.catch(() => {});
  return next;
}

async function readDb(): Promise<DatabaseState> {
  return loadOrInitializeDb();
}

// ---------------------------------------------------------------------------
// 0. AUTENTICACIÓN LOCAL POR CREDENCIALES (BCRYPT + ROLES + ACTIVO)
// ---------------------------------------------------------------------------
export type AuthAttemptResult =
  | {
      ok: true;
      type: 'staff';
      redirectPortal: 'staff';
      user: Usuario;
    }
  | {
      ok: true;
      type: 'representante';
      redirectPortal: 'representante';
      representante: Representante;
    }
  | {
      ok: false;
      code: 'INVALID_CREDENTIALS' | 'USER_INACTIVE' | 'PORTAL_MISMATCH';
      error: string;
    };

function matchesUserIdentifier(u: StoredUser, identLower: string, identDigits: string): boolean {
  const emailMatch = (u.email || '').trim().toLowerCase() === identLower;
  const usuarioMatch = !!u.usuario && u.usuario.trim().toLowerCase() === identLower;
  const cedulaClean = (u.cedula || '').trim().toLowerCase();
  const cedulaMatch = !!cedulaClean && cedulaClean === identLower;
  const cedulaDigits = (u.cedula || '').replace(/\D/g, '');
  const digitsMatch = !!identDigits && !!cedulaDigits && cedulaDigits === identDigits;
  return emailMatch || usuarioMatch || cedulaMatch || digitsMatch;
}

function matchesRepIdentifier(r: StoredRepresentante, identLower: string, identDigits: string): boolean {
  const emailMatch = (r.email || '').trim().toLowerCase() === identLower;
  const usuarioMatch = !!r.usuario && r.usuario.trim().toLowerCase() === identLower;
  const cedulaClean = (r.cedula || '').trim().toLowerCase();
  const cedulaMatch = !!cedulaClean && cedulaClean === identLower;
  const cedulaDigits = (r.cedula || '').replace(/\D/g, '');
  const digitsMatch = !!identDigits && !!cedulaDigits && cedulaDigits === identDigits;
  return emailMatch || usuarioMatch || cedulaMatch || digitsMatch;
}

export async function authenticateCredentials(
  identifier: string,
  passwordPlain: string,
  preferredPortal?: 'staff' | 'representante'
): Promise<AuthAttemptResult> {
  const db = await readDb();
  const identLower = String(identifier || '').trim().toLowerCase();
  const identDigits = String(identifier || '').replace(/\D/g, '');

  if (!identLower || !passwordPlain) {
    return {
      ok: false,
      code: 'INVALID_CREDENTIALS',
      error: 'Debe ingresar su usuario/correo y contraseña.',
    };
  }

  const checkStaff = async (): Promise<AuthAttemptResult | null> => {
    const candidates = db.users.filter((u) => matchesUserIdentifier(u, identLower, identDigits));
    for (const candidate of candidates) {
      if (!isBcryptHash(candidate.passwordHash)) continue;
      const validPassword = await bcrypt.compare(passwordPlain, candidate.passwordHash);
      if (validPassword) {
        if (candidate.activo === false) {
          return {
            ok: false,
            code: 'USER_INACTIVE',
            error: 'Esta cuenta institucional se encuentra inactiva. Contacte a la Dirección del plantel.',
          };
        }
        return {
          ok: true,
          type: 'staff',
          redirectPortal: 'staff',
          user: sanitizeUser(candidate),
        };
      }
    }
    return null;
  };

  const checkRep = async (): Promise<AuthAttemptResult | null> => {
    const candidates = db.representantes.filter((r) => matchesRepIdentifier(r, identLower, identDigits));
    for (const candidate of candidates) {
      if (!isBcryptHash(candidate.passwordHash)) continue;
      const validPassword = await bcrypt.compare(passwordPlain, candidate.passwordHash);
      if (validPassword) {
        if (candidate.activo === false) {
          return {
            ok: false,
            code: 'USER_INACTIVE',
            error: 'Esta cuenta de representante se encuentra inactiva. Contacte al Coordinador o Director.',
          };
        }
        return {
          ok: true,
          type: 'representante',
          redirectPortal: 'representante',
          representante: sanitizeRepresentante(candidate),
        };
      }
    }
    return null;
  };

  // Separación estricta de portales:
  // - Panel Institucional ('staff'): solo permite usuarios de la tabla `users` (Director, Coordinador, Docente).
  // - Portal de Representantes ('representante'): solo permite usuarios de la tabla `representantes`.
  if (preferredPortal === 'staff') {
    const staffRes = await checkStaff();
    if (staffRes) {
      return staffRes;
    }

    const repRes = await checkRep();
    if (repRes) {
      return {
        ok: false,
        code: 'PORTAL_MISMATCH',
        error: 'Las cuentas de representantes deben ingresar exclusivamente a través del Portal de Representantes.',
      };
    }

    return {
      ok: false,
      code: 'INVALID_CREDENTIALS',
      error: 'Usuario o contraseña incorrectos. Verifique sus credenciales e intente nuevamente.',
    };
  }

  if (preferredPortal === 'representante') {
    const repRes = await checkRep();
    if (repRes) {
      return repRes;
    }

    const staffRes = await checkStaff();
    if (staffRes) {
      return {
        ok: false,
        code: 'PORTAL_MISMATCH',
        error: 'Las cuentas del personal institucional deben ingresar exclusivamente a través del Panel Institucional.',
      };
    }

    return {
      ok: false,
      code: 'INVALID_CREDENTIALS',
      error: 'Usuario o contraseña incorrectos. Verifique sus credenciales e intente nuevamente.',
    };
  }

  // Sin portal especificado: mantener compatibilidad ordenada
  let inactiveHit: AuthAttemptResult | null = null;
  for (const fn of [checkStaff, checkRep]) {
    const res = await fn();
    if (res) {
      if (res.ok) return res;
      if (res.code === 'USER_INACTIVE' && !inactiveHit) {
        inactiveHit = res;
      }
    }
  }

  if (inactiveHit) {
    return inactiveHit;
  }

  return {
    ok: false,
    code: 'INVALID_CREDENTIALS',
    error: 'Usuario o contraseña incorrectos. Verifique sus credenciales e intente nuevamente.',
  };
}

// ---------------------------------------------------------------------------
// 1. USUARIOS DEL PERSONAL (USERS)
// ---------------------------------------------------------------------------
export async function getUserById(id: number): Promise<Usuario | null> {
  const db = await readDb();
  const found = db.users.find((u) => u.id === Number(id));
  return found ? sanitizeUser(found) : null;
}

export async function getUserByEmailOrCedula(emailOrCedula: string): Promise<Usuario | null> {
  const db = await readDb();
  const identLower = String(emailOrCedula || '').trim().toLowerCase();
  const identDigits = String(emailOrCedula || '').replace(/\D/g, '');
  const altIdent = identLower.endsWith('@educontrol.edu')
    ? identLower.replace(/@educontrol\.edu$/, '@eduasist.edu')
    : identLower;
  const found = db.users.find(
    (u) => matchesUserIdentifier(u, identLower, identDigits) || (altIdent !== identLower && matchesUserIdentifier(u, altIdent, identDigits))
  );
  return found ? sanitizeUser(found) : null;
}

export async function getUsers(
  rol?: RolUsuario,
  viewer?: { id: number; rol: RolUsuario }
): Promise<Usuario[]> {
  const db = await readDb();
  let list = db.users.map(sanitizeUser);
  if (rol) {
    list = list.filter((u) => u.rol === rol);
  }
  if (viewer?.rol === 'docente' || viewer?.rol === 'docente_suplente') {
    list = list.map((u) =>
      u.id === viewer.id
        ? u
        : {
            ...u,
            email: '',
            usuario: null,
            cedula: null,
            telefono: null,
          }
    );
  }
  return list.sort((a, b) => a.id - b.id);
}

export async function createUser(data: {
  usuario?: string;
  email: string;
  nombre: string;
  apellidos: string;
  cedula?: string;
  telefono?: string;
  rol: RolUsuario;
  cargo?: string | null;
  anosAsignados?: number[];
  password?: string;
  activo?: boolean;
}): Promise<Usuario> {
  assertNoNumbersInName(data.nombre, 'Nombre');
  assertNoNumbersInName(data.apellidos, 'Apellidos');

  return withWriteLock(async (db) => {
    const emailNorm = normalizeEmail(data.email);
    const usuarioClean = data.usuario?.trim() || null;

    if (db.users.some((u) => u.email.toLowerCase() === emailNorm)) {
      throw new Error(`Ya existe un miembro del personal registrado con el correo ${emailNorm}.`);
    }
    if (
      usuarioClean &&
      db.users.some((u) => u.usuario && u.usuario.toLowerCase() === usuarioClean.toLowerCase())
    ) {
      throw new Error(`El nombre de usuario "${usuarioClean}" ya está en uso.`);
    }

    const validAnosSet = new Set(db.anosEscolares.map((a) => a.idAno));
    const anosAsignadosClean =
      data.rol === 'coordinador_seccional' || data.rol === 'docente'
        ? normalizeAnosAsignados(data.anosAsignados).filter((idAno) => {
            if (!validAnosSet.has(idAno)) {
              throw new Error(
                `El año escolar #${idAno} asignado al ${
                  data.rol === 'docente' ? 'docente' : 'coordinador seccional'
                } no existe.`
              );
            }
            return true;
          })
        : undefined;

    const plainPass =
      data.password && data.password.trim().length > 0
        ? data.password.trim()
        : data.rol === 'director' || data.rol === 'coordinador' || data.rol === 'coordinador_seccional'
        ? getDefaultAdminSeedPassword()
        : getDefaultTeacherSeedPassword();
    const passwordHash = await bcrypt.hash(plainPass, 10);

    const newUser: StoredUser = {
      id: nextNumericId(db.users, (u) => u.id),
      uid: `usr_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      usuario: usuarioClean,
      email: emailNorm,
      nombre: data.nombre.trim(),
      apellidos: data.apellidos.trim(),
      cedula: data.cedula?.trim() || null,
      telefono: data.telefono?.trim() || null,
      rol: data.rol,
      cargo: resolveUserCargo(data.cargo, data.rol),
      activo: typeof data.activo === 'boolean' ? data.activo : true,
      ...(anosAsignadosClean !== undefined ? { anosAsignados: anosAsignadosClean } : {}),
      passwordHash,
      createdAt: new Date().toISOString(),
    };

    db.users.push(newUser);
    return sanitizeUser(newUser);
  });
}

export async function updateUser(
  id: number,
  data: {
    usuario?: string | null;
    email?: string;
    nombre?: string;
    apellidos?: string;
    cedula?: string | null;
    telefono?: string | null;
    rol?: RolUsuario;
    cargo?: string | null;
    anosAsignados?: number[];
    password?: string;
    activo?: boolean;
  }
): Promise<Usuario> {
  if (data.nombre) assertNoNumbersInName(data.nombre, 'Nombre');
  if (data.apellidos) assertNoNumbersInName(data.apellidos, 'Apellidos');

  return withWriteLock(async (db) => {
    const idx = db.users.findIndex((u) => u.id === Number(id));
    if (idx === -1) throw new Error('Usuario no encontrado.');

    const target = db.users[idx];
    const activeOtherDirectors = db.users.filter(
      (u) => u.rol === 'director' && u.activo !== false && u.id !== target.id
    ).length;

    if (isMasterAdminUser(target) && activeOtherDirectors === 0) {
      throw new Error(
        'Operación denegada: El usuario maestro Admin solo puede ser editado si existe al menos otro Director activo en la institución.'
      );
    }

    if (
      target.rol === 'director' &&
      activeOtherDirectors === 0 &&
      ((data.rol && data.rol !== 'director') || data.activo === false)
    ) {
      throw new Error(
        'Operación denegada: No puede degradar ni desactivar al único Director activo en la institución.'
      );
    }

    const nextEmail = data.email ? normalizeEmail(data.email) : target.email;
    if (nextEmail !== target.email && db.users.some((u) => u.id !== target.id && u.email.toLowerCase() === nextEmail)) {
      throw new Error(`El correo ${nextEmail} ya pertenece a otro usuario del personal.`);
    }

    const nextUsuario =
      data.usuario !== undefined
        ? (data.usuario && data.usuario.trim() ? data.usuario.trim() : null)
        : target.usuario ?? null;

    if (
      nextUsuario &&
      db.users.some(
        (u) => u.id !== target.id && u.usuario && u.usuario.toLowerCase() === nextUsuario.toLowerCase()
      )
    ) {
      throw new Error(`El nombre de usuario "${nextUsuario}" ya está en uso.`);
    }

    let nextHash = target.passwordHash;
    if (data.password && data.password.trim().length > 0) {
      nextHash = await bcrypt.hash(data.password.trim(), 10);
    }

    const nextRol = data.rol || target.rol;
    const oldDefaultCargo = getDefaultCargoForRol(target.rol);
    const currentCargo = resolveUserCargo(target.cargo, target.rol);
    let nextCargo: string;
    if (data.cargo !== undefined) {
      nextCargo = resolveUserCargo(data.cargo, nextRol);
    } else if (
      nextRol !== target.rol &&
      currentCargo.toLowerCase() === oldDefaultCargo.toLowerCase()
    ) {
      nextCargo = getDefaultCargoForRol(nextRol);
    } else {
      nextCargo = resolveUserCargo(target.cargo, nextRol);
    }

    const validAnosSet = new Set(db.anosEscolares.map((a) => a.idAno));
    let nextAnosAsignados: number[] | undefined;
    if (nextRol === 'coordinador_seccional' || nextRol === 'docente') {
      const candidate =
        data.anosAsignados !== undefined ? data.anosAsignados : target.anosAsignados || [];
      nextAnosAsignados = normalizeAnosAsignados(candidate).filter((idAno) => {
        if (!validAnosSet.has(idAno)) {
          throw new Error(
            `El año escolar #${idAno} asignado al ${
              nextRol === 'docente' ? 'docente' : 'coordinador seccional'
            } no existe.`
          );
        }
        return true;
      });
    } else {
      nextAnosAsignados = undefined;
    }

    const updated: StoredUser = {
      ...target,
      usuario: nextUsuario,
      email: nextEmail,
      nombre: data.nombre ? data.nombre.trim() : target.nombre,
      apellidos: data.apellidos ? data.apellidos.trim() : target.apellidos,
      cedula: data.cedula !== undefined ? (data.cedula?.trim() || null) : target.cedula,
      telefono: data.telefono !== undefined ? (data.telefono?.trim() || null) : target.telefono,
      rol: nextRol,
      cargo: nextCargo,
      activo: data.activo !== undefined ? Boolean(data.activo) : target.activo,
      anosAsignados: nextAnosAsignados,
      passwordHash: nextHash,
    };

    if (target.rol === 'docente' && nextRol !== 'docente') {
      const removedAsignacionIds = new Set(
        db.docenteMaterias
          .filter((dm) => dm.idUsuario === target.id)
          .map((dm) => dm.idAsignacion)
      );
      db.docenteMaterias = db.docenteMaterias.filter((dm) => dm.idUsuario !== target.id);
      db.suplenciasDocentes = db.suplenciasDocentes.filter(
        (s) =>
          s.idDocenteTitular !== target.id &&
          !(s.idDocenteMateria != null && removedAsignacionIds.has(s.idDocenteMateria))
      );
    } else if (nextRol === 'docente' && nextAnosAsignados && nextAnosAsignados.length > 0) {
      const allowedAnoSet = new Set(nextAnosAsignados);
      const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
      const removedAsignacionIds = new Set<number>();
      db.docenteMaterias = db.docenteMaterias.filter((dm) => {
        if (dm.idUsuario !== target.id) return true;
        const mat = matMap.get(dm.idMateria);
        if (mat && allowedAnoSet.has(mat.idAno)) return true;
        removedAsignacionIds.add(dm.idAsignacion);
        return false;
      });
      if (removedAsignacionIds.size > 0) {
        db.suplenciasDocentes = db.suplenciasDocentes.filter(
          (s) => !(s.idDocenteMateria != null && removedAsignacionIds.has(s.idDocenteMateria))
        );
      }
    }
    if (target.rol === 'docente_suplente' && nextRol !== 'docente_suplente') {
      db.suplenciasDocentes = db.suplenciasDocentes.filter((s) => s.idSuplente !== target.id);
    }

    db.users[idx] = updated;
    return sanitizeUser(updated);
  });
}

export async function deleteUser(id: number): Promise<void> {
  return withWriteLock((db) => {
    const idx = db.users.findIndex((u) => u.id === Number(id));
    if (idx === -1) throw new Error('Usuario no encontrado.');

    const target = db.users[idx];
    const activeOtherDirectors = db.users.filter(
      (u) => u.rol === 'director' && u.activo !== false && u.id !== target.id
    ).length;

    if (isMasterAdminUser(target) && activeOtherDirectors === 0) {
      throw new Error(
        'Operación denegada: El usuario maestro Admin solo puede ser eliminado si existe al menos otro Director activo en la institución.'
      );
    }
    if (target.rol === 'director' && activeOtherDirectors === 0) {
      throw new Error(
        'Operación denegada: No se puede eliminar al único Director activo en la institución.'
      );
    }

    db.users.splice(idx, 1);
    db.docenteMaterias = db.docenteMaterias.filter((dm) => dm.idUsuario !== Number(id));
    db.suplenciasDocentes = db.suplenciasDocentes.filter(
      (s) => s.idSuplente !== Number(id) && s.idDocenteTitular !== Number(id)
    );
  });
}

// ---------------------------------------------------------------------------
// 2. CONFIGURACIÓN & RECESOS
// ---------------------------------------------------------------------------
function buildConfiguracionSummary(
  db: DatabaseState
): InstitutionalConfigSummary & { raw: ConfiguracionInstitucional[] } {
  const raw = [...db.configuracionInstitucional]
    .filter((c) => c.clave !== 'lapso_activo')
    .sort((a, b) => a.idConfig - b.idConfig);
  const findVal = (clave: string, fallback: string) =>
    raw.find((c) => c.clave === clave)?.valor || fallback;
  const findBool = (clave: string, fallback: boolean) => {
    const entry = raw.find((c) => c.clave === clave);
    if (!entry) return fallback;
    return entry.valor !== 'false' && entry.valor !== '0';
  };
  const codigoPlantel = findVal('codigo_plantel', '');
  const institutionId = process.env.EDUASIST_INSTITUTION_ID?.trim() || codigoPlantel;
  return {
    anoLectivo: findVal('ano_lectivo', '2025 - 2026'),
    nombreInstitucion: findVal(
      'nombre_institucion',
      'Liceo Nacional Bolivariano Gran Mariscal de Ayacucho'
    ),
    codigoPlantel,
    institutionId,
    horaEntrada: findVal('hora_entrada', '07:00').slice(0, 5),
    horaRecesoInicio: findVal('hora_receso_inicio', '09:15').slice(0, 5),
    horaRecesoFin: findVal('hora_receso_fin', '09:45').slice(0, 5),
    horaSalida: findVal('hora_salida', '13:00').slice(0, 5),
    alertaEntradaActiva: findBool('alerta_entrada_activa', false),
    alertaRecesoActiva: findBool('alerta_receso_activa', true),
    alertaSalidaActiva: findBool('alerta_salida_activa', true),
    raw,
  };
}

export async function getConfiguracion(): Promise<
  InstitutionalConfigSummary & { raw: ConfiguracionInstitucional[] }
> {
  const db = await readDb();
  return buildConfiguracionSummary(db);
}

function upsertConfigEntry(
  db: DatabaseState,
  clave: string,
  valor: string,
  descripcion?: string,
  timestampIso?: string
): ConfiguracionInstitucional {
  const cleanKey = clave.trim();
  const nowIso = timestampIso || new Date().toISOString();
  const matchingIndices: number[] = [];
  db.configuracionInstitucional.forEach((c, idx) => {
    if (c.clave === cleanKey) matchingIndices.push(idx);
  });

  if (matchingIndices.length > 0) {
    const primaryIdx = matchingIndices[0];
    const updated: ConfiguracionInstitucional = {
      ...db.configuracionInstitucional[primaryIdx],
      valor: String(valor).trim(),
      ...(descripcion !== undefined ? { descripcion } : {}),
      updatedAt: nowIso,
    };
    db.configuracionInstitucional[primaryIdx] = updated;
    if (matchingIndices.length > 1) {
      const dropSet = new Set(matchingIndices.slice(1));
      db.configuracionInstitucional = db.configuracionInstitucional.filter((_, idx) => !dropSet.has(idx));
    }
    return updated;
  }
  const created: ConfiguracionInstitucional = {
    idConfig: nextNumericId(db.configuracionInstitucional, (c) => c.idConfig),
    clave: cleanKey,
    valor: String(valor).trim(),
    descripcion: descripcion || null,
    updatedAt: nowIso,
  };
  db.configuracionInstitucional.push(created);
  return created;
}

export async function setConfiguracion(
  clave: string,
  valor: string,
  descripcion?: string
): Promise<ConfiguracionInstitucional> {
  return withWriteLock((db) => {
    const updated = upsertConfigEntry(db, clave, valor, descripcion);
    const cleanKey = clave.trim();
    if (cleanKey === 'nombre_institucion' || cleanKey === 'codigo_plantel') {
      const identity = resolveInstitutionIdentityInDb(db);
      const currentTg = normalizeTelegramConfig(db.telegramConfig, identity);
      db.telegramConfig = {
        ...currentTg,
        institutionDisplayName: identity.institutionName,
        institutionFilterId: identity.institutionId,
        updatedAt:
          updated.updatedAt instanceof Date
            ? updated.updatedAt.toISOString()
            : updated.updatedAt || new Date().toISOString(),
      };
    }
    return updated;
  });
}

export async function updateHorariosConfiguracion(data: {
  horaEntrada?: string;
  horaRecesoInicio: string;
  horaRecesoFin: string;
  horaSalida: string;
  alertaEntradaActiva?: boolean;
  alertaRecesoActiva: boolean;
  alertaSalidaActiva: boolean;
}): Promise<InstitutionalConfigSummary> {
  return withWriteLock((db) => {
    if (data.horaEntrada !== undefined) {
      upsertConfigEntry(
        db,
        'hora_entrada',
        data.horaEntrada.slice(0, 5),
        'Hora oficial de entrada institucional'
      );
    }
    upsertConfigEntry(
      db,
      'hora_receso_inicio',
      data.horaRecesoInicio.slice(0, 5),
      'Hora de inicio del receso escolar institucional'
    );
    upsertConfigEntry(
      db,
      'hora_receso_fin',
      data.horaRecesoFin.slice(0, 5),
      'Hora de finalización del receso escolar institucional'
    );
    upsertConfigEntry(
      db,
      'hora_salida',
      data.horaSalida.slice(0, 5),
      'Hora oficial de salida institucional'
    );
    if (data.alertaEntradaActiva !== undefined) {
      upsertConfigEntry(
        db,
        'alerta_entrada_activa',
        String(Boolean(data.alertaEntradaActiva)),
        'Activar notificación push automática de entrada'
      );
    }
    upsertConfigEntry(
      db,
      'alerta_receso_activa',
      String(Boolean(data.alertaRecesoActiva)),
      'Activar notificación push automática de receso'
    );
    upsertConfigEntry(
      db,
      'alerta_salida_activa',
      String(Boolean(data.alertaSalidaActiva)),
      'Activar notificación push automática de salida'
    );
    return buildConfiguracionSummary(db);
  });
}

export async function getTelegramConfigFromDb(): Promise<TelegramInstitutionalConfig> {
  const db = await readDb();
  const identity = resolveInstitutionIdentityInDb(db);
  return normalizeTelegramConfig(db.telegramConfig, identity);
}

export async function updateTelegramConfigInDb(patch: {
  enabled?: boolean;
  institutionFilterId?: string;
  institutionDisplayName?: string;
  channelId?: string;
  events?: Partial<TelegramEventSwitches>;
  lastStatus?: TelegramLastStatus;
  lastError?: string | null;
}): Promise<TelegramInstitutionalConfig> {
  return withWriteLock((db) => {
    const identity = resolveInstitutionIdentityInDb(db);
    const current = normalizeTelegramConfig(db.telegramConfig, identity);
    const nextEnabled =
      patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
    const nextEvents = normalizeTelegramEvents({
      ...current.events,
      ...(patch.events || {}),
    });
    const next: TelegramInstitutionalConfig = {
      enabled: nextEnabled,
      institutionFilterId: identity.institutionId,
      institutionDisplayName: identity.institutionName,
      channelId:
        patch.channelId !== undefined ? patch.channelId.trim() : current.channelId,
      events: nextEvents,
      lastSentAt: current.lastSentAt,
      lastStatus:
        patch.lastStatus !== undefined
          ? patch.lastStatus
          : !nextEnabled
          ? 'disabled'
          : current.lastStatus === 'disabled'
          ? 'ok'
          : current.lastStatus,
      lastError: patch.lastError !== undefined ? patch.lastError : current.lastError,
      updatedAt: new Date().toISOString(),
    };
    db.telegramConfig = next;
    return next;
  });
}

const TELEGRAM_TELEMETRY_THROTTLE_MS = 5 * 60 * 1000;

export async function recordTelegramSendResultInDb(result: {
  status: TelegramLastStatus;
  sentAt?: string | null;
  error?: string | null;
  force?: boolean;
}): Promise<void> {
  try {
    if (!result.force && result.status === 'ok' && !result.error) {
      const currentDb = await readDb();
      const identity = resolveInstitutionIdentityInDb(currentDb);
      const current = normalizeTelegramConfig(currentDb.telegramConfig, identity);
      if (current.lastStatus === 'ok' && !current.lastError && current.lastSentAt) {
        const lastMs = Date.parse(current.lastSentAt);
        if (!Number.isNaN(lastMs) && Date.now() - lastMs < TELEGRAM_TELEMETRY_THROTTLE_MS) {
          return;
        }
      }
    }

    await withWriteLock((db) => {
      const identity = resolveInstitutionIdentityInDb(db);
      const current = normalizeTelegramConfig(db.telegramConfig, identity);
      db.telegramConfig = {
        ...current,
        lastSentAt: result.sentAt ? result.sentAt : current.lastSentAt,
        lastStatus: result.status,
        lastError: result.error !== undefined ? result.error : null,
        updatedAt: new Date().toISOString(),
      };
    });
  } catch (err) {
    console.warn('[LocalDB] No se pudo registrar telemetría de envío Telegram:', err);
  }
}

export async function getAvailableInstitutionsForTelegram(): Promise<{
  currentPlantelId: string;
  currentPlantelName: string;
  availableInstitutions: TelegramAvailableInstitution[];
}> {
  const db = await readDb();
  const identity = resolveInstitutionIdentityInDb(db);
  const seen = new Map<string, TelegramAvailableInstitution>();

  const addInstitution = (
    id: string,
    name: string,
    source: TelegramAvailableInstitution['source']
  ) => {
    const cleanName = String(name || '').trim();
    if (!cleanName) return;
    const key = normalizeInstitutionToken(cleanName);
    if (!seen.has(key)) {
      seen.set(key, {
        id: String(id || '').trim(),
        name: cleanName,
        source,
      });
    } else if (id && !seen.get(key)!.id) {
      seen.get(key)!.id = String(id).trim();
    }
  };

  addInstitution(identity.institutionId, identity.institutionName, 'plantel');

  for (const log of db.backupLogs || []) {
    if (log?.nombreInstitucion) {
      addInstitution('', log.nombreInstitucion, 'respaldo');
    }
  }
  for (const m of db.milestoneDispatches || []) {
    if (m?.institutionName) {
      addInstitution(m.institutionId || '', m.institutionName, 'respaldo');
    }
  }

  return {
    currentPlantelId: identity.institutionId,
    currentPlantelName: identity.institutionName,
    availableInstitutions: Array.from(seen.values()),
  };
}

export async function getRecesos(soloActivos: boolean = false): Promise<RecesoInstitucional[]> {
  const db = await readDb();
  let list = [...db.recesosInstitucionales];
  if (soloActivos) {
    list = list.filter((r) => r.activo);
  }
  return list.sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
}

export async function createReceso(data: {
  nombre: string;
  horaInicio: string;
  horaFin: string;
  activo?: boolean;
  descripcion?: string | null;
}): Promise<RecesoInstitucional> {
  return withWriteLock((db) => {
    const nuevo: RecesoInstitucional = {
      idReceso: nextNumericId(db.recesosInstitucionales, (r) => r.idReceso),
      nombre: data.nombre.trim(),
      horaInicio: data.horaInicio.trim(),
      horaFin: data.horaFin.trim(),
      activo: data.activo !== undefined ? Boolean(data.activo) : true,
      descripcion: data.descripcion?.trim() || null,
    };
    db.recesosInstitucionales.push(nuevo);
    return nuevo;
  });
}

export async function updateReceso(
  idReceso: number,
  data: Partial<RecesoInstitucional>
): Promise<RecesoInstitucional> {
  return withWriteLock((db) => {
    const idx = db.recesosInstitucionales.findIndex((r) => r.idReceso === Number(idReceso));
    if (idx === -1) throw new Error('Receso no encontrado.');
    const updated: RecesoInstitucional = {
      ...db.recesosInstitucionales[idx],
      ...(data.nombre !== undefined ? { nombre: data.nombre.trim() } : {}),
      ...(data.horaInicio !== undefined ? { horaInicio: data.horaInicio.trim() } : {}),
      ...(data.horaFin !== undefined ? { horaFin: data.horaFin.trim() } : {}),
      ...(data.activo !== undefined ? { activo: Boolean(data.activo) } : {}),
      ...(data.descripcion !== undefined ? { descripcion: data.descripcion } : {}),
    };
    db.recesosInstitucionales[idx] = updated;
    return updated;
  });
}

export async function toggleReceso(idReceso: number): Promise<RecesoInstitucional> {
  return withWriteLock((db) => {
    const idx = db.recesosInstitucionales.findIndex((r) => r.idReceso === Number(idReceso));
    if (idx === -1) throw new Error('Receso no encontrado.');
    db.recesosInstitucionales[idx] = {
      ...db.recesosInstitucionales[idx],
      activo: !db.recesosInstitucionales[idx].activo,
    };
    return db.recesosInstitucionales[idx];
  });
}

export async function deleteReceso(idReceso: number): Promise<void> {
  return withWriteLock((db) => {
    db.recesosInstitucionales = db.recesosInstitucionales.filter((r) => r.idReceso !== Number(idReceso));
  });
}

// ---------------------------------------------------------------------------
// 2.0.0 HORA DE ENTRADA INSTITUCIONAL
// ---------------------------------------------------------------------------
export async function getEntradas(soloActivos: boolean = false): Promise<EntradaInstitucional[]> {
  const db = await readDb();
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  let list = db.entradasInstitucionales.map((e) => ({
    ...e,
    idAno: e.idAno != null && Number(e.idAno) > 0 ? Number(e.idAno) : null,
    nombreNivel: e.idAno ? anoMap.get(Number(e.idAno)) || 'Año Escolar' : 'Toda la institución',
  }));
  if (soloActivos) {
    list = list.filter((e) => e.activo);
  }
  return list.sort((a, b) => a.horaEntrada.localeCompare(b.horaEntrada));
}

export async function createEntrada(data: {
  nombre: string;
  horaEntrada: string;
  idAno?: number | null;
  activo?: boolean;
  notificarPush?: boolean;
  descripcion?: string | null;
}): Promise<EntradaInstitucional> {
  return withWriteLock((db) => {
    const cleanIdAno = data.idAno && Number(data.idAno) > 0 ? Number(data.idAno) : null;
    if (cleanIdAno && !db.anosEscolares.some((a) => a.idAno === cleanIdAno)) {
      throw new Error('El Año Escolar seleccionado no existe.');
    }
    const nueva: EntradaInstitucional = {
      idEntrada: nextNumericId(db.entradasInstitucionales, (e) => e.idEntrada),
      nombre: data.nombre.trim(),
      horaEntrada: data.horaEntrada.trim().slice(0, 5),
      idAno: cleanIdAno,
      activo: data.activo !== undefined ? Boolean(data.activo) : true,
      notificarPush: data.notificarPush !== undefined ? Boolean(data.notificarPush) : true,
      descripcion: data.descripcion?.trim() || null,
      ultimaNotificacionFecha: null,
      ultimaNotificacionHora: null,
      ultimaNotificacionAutoFecha: null,
      ultimaNotificacionAutoHora: null,
    };
    db.entradasInstitucionales.push(nueva);
    const anoName = cleanIdAno
      ? db.anosEscolares.find((a) => a.idAno === cleanIdAno)?.nombreNivel || 'Año Escolar'
      : 'Toda la institución';
    return { ...nueva, nombreNivel: anoName };
  });
}

export async function updateEntrada(
  idEntrada: number,
  data: Partial<EntradaInstitucional>
): Promise<EntradaInstitucional> {
  return withWriteLock((db) => {
    const idx = db.entradasInstitucionales.findIndex((e) => e.idEntrada === Number(idEntrada));
    if (idx === -1) throw new Error('Configuración de hora de entrada no encontrada.');
    const curr = db.entradasInstitucionales[idx];
    let nextIdAno = curr.idAno ?? null;
    if (data.idAno !== undefined) {
      nextIdAno = data.idAno && Number(data.idAno) > 0 ? Number(data.idAno) : null;
      if (nextIdAno && !db.anosEscolares.some((a) => a.idAno === nextIdAno)) {
        throw new Error('El Año Escolar seleccionado no existe.');
      }
    }
    const updated: EntradaInstitucional = {
      ...curr,
      ...(data.nombre !== undefined ? { nombre: data.nombre.trim() } : {}),
      ...(data.horaEntrada !== undefined ? { horaEntrada: data.horaEntrada.trim().slice(0, 5) } : {}),
      idAno: nextIdAno,
      ...(data.activo !== undefined ? { activo: Boolean(data.activo) } : {}),
      ...(data.notificarPush !== undefined ? { notificarPush: Boolean(data.notificarPush) } : {}),
      ...(data.descripcion !== undefined ? { descripcion: data.descripcion?.trim() || null } : {}),
    };
    db.entradasInstitucionales[idx] = updated;
    const anoName = nextIdAno
      ? db.anosEscolares.find((a) => a.idAno === nextIdAno)?.nombreNivel || 'Año Escolar'
      : 'Toda la institución';
    return { ...updated, nombreNivel: anoName };
  });
}

export async function toggleEntrada(idEntrada: number): Promise<EntradaInstitucional> {
  return withWriteLock((db) => {
    const idx = db.entradasInstitucionales.findIndex((e) => e.idEntrada === Number(idEntrada));
    if (idx === -1) throw new Error('Configuración de hora de entrada no encontrada.');
    db.entradasInstitucionales[idx] = {
      ...db.entradasInstitucionales[idx],
      activo: !db.entradasInstitucionales[idx].activo,
    };
    const item = db.entradasInstitucionales[idx];
    const anoName = item.idAno
      ? db.anosEscolares.find((a) => a.idAno === item.idAno)?.nombreNivel || 'Año Escolar'
      : 'Toda la institución';
    return { ...item, nombreNivel: anoName };
  });
}

export async function deleteEntrada(idEntrada: number): Promise<void> {
  return withWriteLock((db) => {
    db.entradasInstitucionales = db.entradasInstitucionales.filter(
      (e) => e.idEntrada !== Number(idEntrada)
    );
  });
}

export async function markEntradaNotified(
  idEntrada: number,
  fechaYmd: string,
  horaHhmm: string,
  trigger: 'auto' | 'manual' = 'manual'
): Promise<void> {
  await withWriteLock((db) => {
    const idx = db.entradasInstitucionales.findIndex((e) => e.idEntrada === Number(idEntrada));
    if (idx !== -1) {
      db.entradasInstitucionales[idx] = {
        ...db.entradasInstitucionales[idx],
        ultimaNotificacionFecha: fechaYmd,
        ultimaNotificacionHora: horaHhmm,
        ...(trigger === 'auto'
          ? {
              ultimaNotificacionAutoFecha: fechaYmd,
              ultimaNotificacionAutoHora: horaHhmm,
            }
          : {}),
      };
    }
  });
}

export async function tryClaimAutoEntradaNotification(
  idEntrada: number,
  fechaYmd: string,
  horaHhmm: string
): Promise<boolean> {
  return withWriteLock((db) => {
    const idx = db.entradasInstitucionales.findIndex((e) => e.idEntrada === Number(idEntrada));
    if (idx === -1) return false;
    const current = db.entradasInstitucionales[idx];
    if (!current.activo || !current.notificarPush) return false;
    if (current.ultimaNotificacionAutoFecha === fechaYmd) return false;
    db.entradasInstitucionales[idx] = {
      ...current,
      ultimaNotificacionAutoFecha: fechaYmd,
      ultimaNotificacionAutoHora: horaHhmm,
    };
    return true;
  });
}

// ---------------------------------------------------------------------------
// 2.0.1 HORA DE SALIDA INSTITUCIONAL
// ---------------------------------------------------------------------------
export async function getSalidas(soloActivos: boolean = false): Promise<SalidaInstitucional[]> {
  const db = await readDb();
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  let list = db.salidasInstitucionales.map((s) => ({
    ...s,
    idAno: s.idAno != null && Number(s.idAno) > 0 ? Number(s.idAno) : null,
    nombreNivel: s.idAno ? anoMap.get(Number(s.idAno)) || 'Año Escolar' : 'Toda la institución',
  }));
  if (soloActivos) {
    list = list.filter((s) => s.activo);
  }
  return list.sort((a, b) => a.horaSalida.localeCompare(b.horaSalida));
}

export async function createSalida(data: {
  nombre: string;
  horaSalida: string;
  idAno?: number | null;
  activo?: boolean;
  notificarPush?: boolean;
  descripcion?: string | null;
}): Promise<SalidaInstitucional> {
  return withWriteLock((db) => {
    const cleanIdAno = data.idAno && Number(data.idAno) > 0 ? Number(data.idAno) : null;
    if (cleanIdAno && !db.anosEscolares.some((a) => a.idAno === cleanIdAno)) {
      throw new Error('El Año Escolar seleccionado no existe.');
    }
    const nueva: SalidaInstitucional = {
      idSalida: nextNumericId(db.salidasInstitucionales, (s) => s.idSalida),
      nombre: data.nombre.trim(),
      horaSalida: data.horaSalida.trim().slice(0, 5),
      idAno: cleanIdAno,
      activo: data.activo !== undefined ? Boolean(data.activo) : true,
      notificarPush: data.notificarPush !== undefined ? Boolean(data.notificarPush) : true,
      descripcion: data.descripcion?.trim() || null,
      ultimaNotificacionFecha: null,
      ultimaNotificacionHora: null,
      ultimaNotificacionAutoFecha: null,
      ultimaNotificacionAutoHora: null,
    };
    db.salidasInstitucionales.push(nueva);
    const anoName = cleanIdAno
      ? db.anosEscolares.find((a) => a.idAno === cleanIdAno)?.nombreNivel || 'Año Escolar'
      : 'Toda la institución';
    return { ...nueva, nombreNivel: anoName };
  });
}

export async function updateSalida(
  idSalida: number,
  data: Partial<SalidaInstitucional>
): Promise<SalidaInstitucional> {
  return withWriteLock((db) => {
    const idx = db.salidasInstitucionales.findIndex((s) => s.idSalida === Number(idSalida));
    if (idx === -1) throw new Error('Configuración de hora de salida no encontrada.');
    const curr = db.salidasInstitucionales[idx];
    let nextIdAno = curr.idAno ?? null;
    if (data.idAno !== undefined) {
      nextIdAno = data.idAno && Number(data.idAno) > 0 ? Number(data.idAno) : null;
      if (nextIdAno && !db.anosEscolares.some((a) => a.idAno === nextIdAno)) {
        throw new Error('El Año Escolar seleccionado no existe.');
      }
    }
    const updated: SalidaInstitucional = {
      ...curr,
      ...(data.nombre !== undefined ? { nombre: data.nombre.trim() } : {}),
      ...(data.horaSalida !== undefined ? { horaSalida: data.horaSalida.trim().slice(0, 5) } : {}),
      idAno: nextIdAno,
      ...(data.activo !== undefined ? { activo: Boolean(data.activo) } : {}),
      ...(data.notificarPush !== undefined ? { notificarPush: Boolean(data.notificarPush) } : {}),
      ...(data.descripcion !== undefined ? { descripcion: data.descripcion?.trim() || null } : {}),
    };
    db.salidasInstitucionales[idx] = updated;
    const anoName = nextIdAno
      ? db.anosEscolares.find((a) => a.idAno === nextIdAno)?.nombreNivel || 'Año Escolar'
      : 'Toda la institución';
    return { ...updated, nombreNivel: anoName };
  });
}

export async function toggleSalida(idSalida: number): Promise<SalidaInstitucional> {
  return withWriteLock((db) => {
    const idx = db.salidasInstitucionales.findIndex((s) => s.idSalida === Number(idSalida));
    if (idx === -1) throw new Error('Configuración de hora de salida no encontrada.');
    db.salidasInstitucionales[idx] = {
      ...db.salidasInstitucionales[idx],
      activo: !db.salidasInstitucionales[idx].activo,
    };
    const item = db.salidasInstitucionales[idx];
    const anoName = item.idAno
      ? db.anosEscolares.find((a) => a.idAno === item.idAno)?.nombreNivel || 'Año Escolar'
      : 'Toda la institución';
    return { ...item, nombreNivel: anoName };
  });
}

export async function deleteSalida(idSalida: number): Promise<void> {
  return withWriteLock((db) => {
    db.salidasInstitucionales = db.salidasInstitucionales.filter(
      (s) => s.idSalida !== Number(idSalida)
    );
  });
}

export async function markSalidaNotified(
  idSalida: number,
  fechaYmd: string,
  horaHhmm: string,
  trigger: 'auto' | 'manual' = 'manual'
): Promise<void> {
  await withWriteLock((db) => {
    const idx = db.salidasInstitucionales.findIndex((s) => s.idSalida === Number(idSalida));
    if (idx !== -1) {
      db.salidasInstitucionales[idx] = {
        ...db.salidasInstitucionales[idx],
        ultimaNotificacionFecha: fechaYmd,
        ultimaNotificacionHora: horaHhmm,
        ...(trigger === 'auto'
          ? {
              ultimaNotificacionAutoFecha: fechaYmd,
              ultimaNotificacionAutoHora: horaHhmm,
            }
          : {}),
      };
    }
  });
}

export async function tryClaimAutoSalidaNotification(
  idSalida: number,
  fechaYmd: string,
  horaHhmm: string
): Promise<boolean> {
  return withWriteLock((db) => {
    const idx = db.salidasInstitucionales.findIndex((s) => s.idSalida === Number(idSalida));
    if (idx === -1) return false;
    const current = db.salidasInstitucionales[idx];
    if (!current.activo || !current.notificarPush) return false;
    if (current.ultimaNotificacionAutoFecha === fechaYmd) return false;
    db.salidasInstitucionales[idx] = {
      ...current,
      ultimaNotificacionAutoFecha: fechaYmd,
      ultimaNotificacionAutoHora: horaHhmm,
    };
    return true;
  });
}

// ---------------------------------------------------------------------------
// 2.1 LAPSOS ESCOLARES (PERÍODOS ACADÉMICOS OFICIALES)
// ---------------------------------------------------------------------------
function validateLapsoConsistency(
  existingLapsos: LapsoEscolar[],
  candidate: {
    id?: number;
    nombre: string;
    numeroLapso: 1 | 2 | 3;
    fechaInicio: string;
    fechaFin: string;
    anioEscolar: string;
  }
): void {
  if (candidate.fechaInicio > candidate.fechaFin) {
    throw new Error('La fecha de inicio no puede ser posterior a la fecha de cierre del lapso.');
  }

  const sameAnio = candidate.anioEscolar.trim().toLowerCase();
  const others = existingLapsos.filter((l) => l.id !== candidate.id);

  for (const other of others) {
    const otherSameAnio = other.anioEscolar.trim().toLowerCase() === sameAnio;

    // 1. Verificar duplicado de número de lapso dentro del mismo año escolar
    if (otherSameAnio && other.numeroLapso === candidate.numeroLapso) {
      throw new Error(
        `Ya existe el Lapso ${candidate.numeroLapso} ("${other.nombre}") configurado para el año escolar ${candidate.anioEscolar}.`
      );
    }

    // 2. Verificar solapamiento de rangos de fechas (aInicio <= bFin && bInicio <= aFin)
    const overlaps =
      candidate.fechaInicio <= other.fechaFin && other.fechaInicio <= candidate.fechaFin;
    if (overlaps) {
      throw new Error(
        `El rango de fechas (${candidate.fechaInicio} al ${candidate.fechaFin}) se solapa con "${other.nombre}" (${other.fechaInicio} al ${other.fechaFin}).`
      );
    }

    // 3. Verificar coherencia cronológica dentro del mismo año escolar
    if (otherSameAnio) {
      if (candidate.numeroLapso < other.numeroLapso && candidate.fechaInicio > other.fechaInicio) {
        throw new Error(
          `El ${candidate.nombre} (Lapso ${candidate.numeroLapso}) debe iniciar antes que el "${other.nombre}" (${other.fechaInicio}).`
        );
      }
      if (candidate.numeroLapso > other.numeroLapso && candidate.fechaInicio < other.fechaInicio) {
        throw new Error(
          `El ${candidate.nombre} (Lapso ${candidate.numeroLapso}) no puede iniciar antes que el "${other.nombre}" (${other.fechaInicio}).`
        );
      }
    }
  }
}

export async function getLapsos(filters?: {
  anioEscolar?: string;
  soloActivos?: boolean;
}): Promise<LapsoEscolar[]> {
  const db = await readDb();
  let list = [...db.lapsosEscolares];
  if (filters?.anioEscolar) {
    const target = filters.anioEscolar.trim().toLowerCase();
    list = list.filter((l) => l.anioEscolar.trim().toLowerCase() === target);
  }
  if (filters?.soloActivos) {
    list = list.filter((l) => l.activo);
  }
  return list.sort((a, b) => {
    const anioCmp = a.anioEscolar.localeCompare(b.anioEscolar);
    if (anioCmp !== 0) return anioCmp;
    if (a.numeroLapso !== b.numeroLapso) return a.numeroLapso - b.numeroLapso;
    return a.fechaInicio.localeCompare(b.fechaInicio);
  });
}

export async function getLapsoById(id: number): Promise<LapsoEscolar | null> {
  const db = await readDb();
  return db.lapsosEscolares.find((l) => l.id === Number(id)) || null;
}

export const NO_ACTIVE_LAPSO_ERROR_CODE = 'NO_ACTIVE_LAPSO_VACATION';
export const NO_ACTIVE_LAPSO_ATTENDANCE_ERROR =
  'Período de vacaciones o receso escolar: no hay un lapso escolar activo para registrar o modificar asistencia.';
export const NO_ACTIVE_LAPSO_NOTIFICATION_ERROR =
  'Período de vacaciones o receso escolar: las notificaciones Web Push y de bandeja interna permanecen pausadas hasta iniciar o activar el siguiente lapso o año escolar.';

export class NoActiveLapsoError extends Error {
  status = 409;
  code = NO_ACTIVE_LAPSO_ERROR_CODE;
  constructor(message = NO_ACTIVE_LAPSO_ATTENDANCE_ERROR) {
    super(message);
    this.name = 'NoActiveLapsoError';
  }
}

export function getActiveLapsoInMemory(db: DatabaseState): LapsoEscolar | null {
  return db.lapsosEscolares.find((l) => l.activo) || null;
}

export async function getActiveLapso(): Promise<LapsoEscolar | null> {
  const db = await readDb();
  return getActiveLapsoInMemory(db);
}

export async function createLapso(data: {
  nombre: string;
  numeroLapso: 1 | 2 | 3;
  fechaInicio: string;
  fechaFin: string;
  anioEscolar: string;
  activo?: boolean;
}): Promise<LapsoEscolar> {
  return withWriteLock((db) => {
    const cleanData = {
      nombre: data.nombre.trim(),
      numeroLapso: data.numeroLapso,
      fechaInicio: data.fechaInicio.trim(),
      fechaFin: data.fechaFin.trim(),
      anioEscolar: data.anioEscolar.trim(),
    };

    validateLapsoConsistency(db.lapsosEscolares, cleanData);

    const nowIso = new Date().toISOString();
    const shouldActivate = Boolean(data.activo);

    if (shouldActivate) {
      db.lapsosEscolares = db.lapsosEscolares.map((l) => ({
        ...l,
        activo: false,
      }));
    }

    const created: LapsoEscolar = {
      id: nextNumericId(db.lapsosEscolares, (l) => l.id),
      ...cleanData,
      activo: shouldActivate,
      cerradoAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    db.lapsosEscolares.push(created);
    syncAsistenciaLapsoIds(db);
    return created;
  });
}

export async function updateLapso(
  id: number,
  data: {
    nombre?: string;
    numeroLapso?: 1 | 2 | 3;
    fechaInicio?: string;
    fechaFin?: string;
    anioEscolar?: string;
    activo?: boolean;
  }
): Promise<LapsoEscolar> {
  return withWriteLock((db) => {
    const idx = db.lapsosEscolares.findIndex((l) => l.id === Number(id));
    if (idx === -1) throw new Error('Lapso escolar no encontrado.');

    const current = db.lapsosEscolares[idx];
    const nextCandidate = {
      id: current.id,
      nombre: data.nombre !== undefined ? data.nombre.trim() : current.nombre,
      numeroLapso: (data.numeroLapso !== undefined ? data.numeroLapso : current.numeroLapso) as 1 | 2 | 3,
      fechaInicio: data.fechaInicio !== undefined ? data.fechaInicio.trim() : current.fechaInicio,
      fechaFin: data.fechaFin !== undefined ? data.fechaFin.trim() : current.fechaFin,
      anioEscolar: data.anioEscolar !== undefined ? data.anioEscolar.trim() : current.anioEscolar,
    };

    validateLapsoConsistency(db.lapsosEscolares, nextCandidate);

    const nextActivo = data.activo !== undefined ? Boolean(data.activo) : current.activo;
    const nowIso = new Date().toISOString();

    if (nextActivo) {
      db.lapsosEscolares = db.lapsosEscolares.map((l) =>
        l.id === current.id ? l : { ...l, activo: false }
      );
    }

    const nextCerradoAt = nextActivo
      ? null
      : current.activo && !nextActivo
      ? nowIso
      : current.cerradoAt ?? null;

    const updated: LapsoEscolar = {
      ...current,
      ...nextCandidate,
      activo: nextActivo,
      cerradoAt: nextCerradoAt,
      updatedAt: nowIso,
    };

    db.lapsosEscolares[idx] = updated;
    syncAsistenciaLapsoIds(db);
    return updated;
  });
}

export async function activateLapso(id: number, activo: boolean = true): Promise<LapsoEscolar> {
  return updateLapso(id, { activo });
}

export async function closeLapso(
  id: number,
  authorInfo?: Partial<AuditLogInput>
): Promise<LapsoEscolar> {
  return withWriteLock((db) => {
    const idx = db.lapsosEscolares.findIndex((l) => l.id === Number(id));
    if (idx === -1) throw new Error('Lapso escolar no encontrado.');

    const current = db.lapsosEscolares[idx];
    if (!current.activo) {
      throw new Error(`El lapso "${current.nombre}" ya se encuentra cerrado o inactivo.`);
    }

    const nowIso = new Date().toISOString();
    const closed: LapsoEscolar = {
      ...current,
      activo: false,
      cerradoAt: nowIso,
      updatedAt: nowIso,
    };

    // Solo cierra el lapso indicado; no activa ni inicia automáticamente ningún otro lapso.
    db.lapsosEscolares[idx] = closed;
    syncAsistenciaLapsoIds(db);

    appendAuditLogInMemory(db, {
      idUsuario: authorInfo?.idUsuario ?? null,
      emailOCedula: authorInfo?.emailOCedula ?? null,
      rol: authorInfo?.rol ?? null,
      ipOrigen: authorInfo?.ipOrigen ?? null,
      userAgent: authorInfo?.userAgent ?? null,
      accion: 'LAPSO_ESCOLAR_CERRADO',
      entidad: 'lapsos_escolares',
      idEntidad: closed.id,
      detalles: {
        id: closed.id,
        nombre: closed.nombre,
        numeroLapso: closed.numeroLapso,
        anioEscolar: closed.anioEscolar,
        activo: false,
        cerradoAt: nowIso,
        siguienteLapsoIniciado: false,
      },
    });

    return closed;
  });
}

export async function deleteLapso(id: number): Promise<void> {
  return withWriteLock((db) => {
    const idx = db.lapsosEscolares.findIndex((l) => l.id === Number(id));
    if (idx === -1) throw new Error('Lapso escolar no encontrado.');
    db.lapsosEscolares.splice(idx, 1);
    syncAsistenciaLapsoIds(db);
  });
}

// ---------------------------------------------------------------------------
// 2.2 CALENDARIO DE DÍAS NO LABORABLES Y FERIADOS
// ---------------------------------------------------------------------------
function getWeekendDayLabel(fechaYmd: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaYmd)) return null;
  const parsed = new Date(`${fechaYmd}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  const dow = parsed.getUTCDay();
  if (dow === 6) return 'Sábado';
  if (dow === 0) return 'Domingo';
  return null;
}

export function evaluateDiaNoLaborable(
  dias: DiaNoLaborable[],
  fechaYmd: string,
  lapsoMap?: Map<number, LapsoEscolar>
): VerificarDiaNoLaborableResult {
  const weekendDay = getWeekendDayLabel(fechaYmd);
  const matched = dias.find((d) => d.fechaInicio <= fechaYmd && fechaYmd <= d.fechaFin) || null;
  if (matched) {
    return {
      fecha: fechaYmd,
      esNoLaborable: true,
      esFinDeSemana: Boolean(weekendDay),
      motivo: matched.motivo,
      registro: {
        ...matched,
        lapsoNombre:
          matched.lapsoId && lapsoMap ? lapsoMap.get(matched.lapsoId)?.nombre ?? null : null,
      },
    };
  }
  if (weekendDay) {
    return {
      fecha: fechaYmd,
      esNoLaborable: true,
      esFinDeSemana: true,
      motivo: `Fin de semana (${weekendDay} sin actividad escolar)`,
      registro: null,
    };
  }
  return {
    fecha: fechaYmd,
    esNoLaborable: false,
    esFinDeSemana: false,
    motivo: null,
    registro: null,
  };
}

export function countBusinessDaysInRange(
  startYmd: string,
  endYmd: string,
  diasNoLaborables: DiaNoLaborable[]
): { diasHabiles: number; diasNoLaborablesExcluidos: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startYmd) || !/^\d{4}-\d{2}-\d{2}$/.test(endYmd) || startYmd > endYmd) {
    return { diasHabiles: 0, diasNoLaborablesExcluidos: 0 };
  }
  const start = new Date(`${startYmd}T12:00:00Z`);
  const end = new Date(`${endYmd}T12:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { diasHabiles: 0, diasNoLaborablesExcluidos: 0 };
  }

  let diasHabiles = 0;
  let diasNoLaborablesExcluidos = 0;
  const cursor = new Date(start.getTime());
  let guard = 0;
  while (cursor <= end && guard < 1500) {
    guard++;
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const ymd = cursor.toISOString().slice(0, 10);
      const isHoliday = diasNoLaborables.some(
        (d) => d.fechaInicio <= ymd && ymd <= d.fechaFin
      );
      if (isHoliday) {
        diasNoLaborablesExcluidos++;
      } else {
        diasHabiles++;
      }
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { diasHabiles, diasNoLaborablesExcluidos };
}

export async function verificarDiaNoLaborable(fecha: string): Promise<VerificarDiaNoLaborableResult> {
  const db = await readDb();
  const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
  return evaluateDiaNoLaborable(db.diasNoLaborables, fecha, lapsoMap);
}

export async function getDiasNoLaborables(): Promise<DiaNoLaborable[]> {
  const db = await readDb();
  const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
  return [...db.diasNoLaborables]
    .sort((a, b) => a.fechaInicio.localeCompare(b.fechaInicio) || a.id - b.id)
    .map((d) => ({
      ...d,
      lapsoNombre: d.lapsoId ? lapsoMap.get(d.lapsoId)?.nombre ?? null : null,
    }));
}

export async function createDiaNoLaborable(data: {
  fechaInicio: string;
  fechaFin: string;
  motivo: string;
  lapsoId?: number | null;
}): Promise<DiaNoLaborable> {
  return withWriteLock((db) => {
    const fechaInicio = data.fechaInicio.trim();
    const fechaFin = data.fechaFin.trim();
    if (fechaInicio > fechaFin) {
      throw new Error('La fecha de inicio no puede ser posterior a la fecha final.');
    }

    const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
    let resolvedLapsoId: number | null =
      data.lapsoId != null && Number(data.lapsoId) > 0 ? Number(data.lapsoId) : null;

    if (resolvedLapsoId && !lapsoMap.has(resolvedLapsoId)) {
      throw new Error('El lapso escolar seleccionado no existe.');
    }
    if (!resolvedLapsoId) {
      const autoLapso = findLapsoByDate(db.lapsosEscolares, fechaInicio);
      resolvedLapsoId = autoLapso ? autoLapso.id : null;
    }

    const overlap = db.diasNoLaborables.find(
      (d) => fechaInicio <= d.fechaFin && d.fechaInicio <= fechaFin
    );
    if (overlap) {
      throw new Error(
        `El rango seleccionado se solapa con el registro "${overlap.motivo}" (${overlap.fechaInicio} al ${overlap.fechaFin}).`
      );
    }

    const created: DiaNoLaborable = {
      id: nextNumericId(db.diasNoLaborables, (d) => d.id),
      fechaInicio,
      fechaFin,
      motivo: data.motivo.trim(),
      lapsoId: resolvedLapsoId,
      createdAt: new Date().toISOString(),
    };
    db.diasNoLaborables.push(created);

    return {
      ...created,
      lapsoNombre: created.lapsoId ? lapsoMap.get(created.lapsoId)?.nombre ?? null : null,
    };
  });
}

export async function deleteDiaNoLaborable(id: number): Promise<DiaNoLaborable> {
  return withWriteLock((db) => {
    const idx = db.diasNoLaborables.findIndex((d) => d.id === Number(id));
    if (idx === -1) {
      throw new Error('Registro de día no laborable no encontrado.');
    }
    const [removed] = db.diasNoLaborables.splice(idx, 1);
    return removed;
  });
}

// ---------------------------------------------------------------------------
// 3. AÑOS ESCOLARES, SECCIONES, MATERIAS & ASIGNACIONES
// ---------------------------------------------------------------------------
export function resolveUserAllowedAnosInDb(
  db: DatabaseState,
  user?: Pick<Usuario, 'id' | 'rol' | 'anosAsignados'> | null
): number[] | undefined {
  if (!user) return undefined;
  if (user.rol === 'director' || user.rol === 'coordinador') {
    return undefined;
  }

  const validAnosSet = new Set(db.anosEscolares.map((a) => a.idAno));
  const freshUser = db.users.find((u) => u.id === user.id);

  if (user.rol === 'coordinador_seccional') {
    const rawAnos = freshUser?.anosAsignados ?? user.anosAsignados;
    return normalizeAnosAsignados(rawAnos).filter((id) => validAnosSet.has(id));
  }

  if (user.rol === 'docente') {
    const rawExplicit = freshUser?.anosAsignados ?? user.anosAsignados;
    const explicitAnos = normalizeAnosAsignados(rawExplicit).filter((id) => validAnosSet.has(id));
    if (explicitAnos.length > 0) {
      return explicitAnos;
    }
    const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
    const derived = new Set<number>();
    for (const dm of db.docenteMaterias) {
      if (dm.idUsuario !== user.id) continue;
      const mat = matMap.get(dm.idMateria);
      if (mat && validAnosSet.has(mat.idAno)) {
        derived.add(mat.idAno);
      }
    }
    return Array.from(derived).sort((a, b) => a - b);
  }

  if (user.rol === 'docente_suplente') {
    if (freshUser && freshUser.activo === false) {
      return [];
    }
    const derived = new Set<number>();
    for (const s of db.suplenciasDocentes) {
      if (s.idSuplente !== user.id || s.activo === false) continue;
      const scope = resolveSuplenciaScopeInDb(s, db);
      for (const anoId of scope.anoIds) {
        if (validAnosSet.has(anoId)) derived.add(anoId);
      }
    }
    return Array.from(derived).sort((a, b) => a - b);
  }

  return undefined;
}

export async function getUserAllowedAnosScope(
  user?: Pick<Usuario, 'id' | 'rol' | 'anosAsignados'> | null
): Promise<number[] | undefined> {
  if (!user) return undefined;
  if (user.rol === 'director' || user.rol === 'coordinador') {
    return undefined;
  }
  const db = await readDb();
  return resolveUserAllowedAnosInDb(db, user);
}

export async function getAnosEscolares(allowedAnos?: number[]): Promise<AnoEscolar[]> {
  const db = await readDb();
  let list = [...db.anosEscolares];
  if (allowedAnos !== undefined) {
    const allowedSet = new Set(allowedAnos.map(Number));
    list = list.filter((a) => allowedSet.has(a.idAno));
  }
  return list.sort((a, b) => a.idAno - b.idAno);
}

export async function createAnoEscolar(nombreNivel: string, activo: boolean = true): Promise<AnoEscolar> {
  return withWriteLock((db) => {
    const nuevo: AnoEscolar = {
      idAno: nextNumericId(db.anosEscolares, (a) => a.idAno),
      nombreNivel: nombreNivel.trim(),
      activo: Boolean(activo),
    };
    db.anosEscolares.push(nuevo);
    return nuevo;
  });
}

export async function updateAnoEscolar(
  idAno: number,
  nombreNivel: string,
  activo?: boolean
): Promise<AnoEscolar> {
  return withWriteLock((db) => {
    const idx = db.anosEscolares.findIndex((a) => a.idAno === Number(idAno));
    if (idx === -1) throw new Error('Año escolar no encontrado.');
    db.anosEscolares[idx] = {
      ...db.anosEscolares[idx],
      nombreNivel: nombreNivel.trim(),
      ...(activo !== undefined ? { activo: Boolean(activo) } : {}),
    };
    return db.anosEscolares[idx];
  });
}

export async function deleteAnoEscolar(idAno: number): Promise<void> {
  return withWriteLock((db) => {
    const targetId = Number(idAno);
    const linkedStudents = db.estudiantes.filter((e) => e.idAnoActual === targetId).length;
    if (linkedStudents > 0) {
      throw new Error(
        `No se puede eliminar el año escolar porque tiene ${linkedStudents} estudiante(s) activo(s) vinculado(s). Promueva o reubique a los estudiantes primero.`
      );
    }
    const removedMateriaIds = new Set(
      db.materias.filter((m) => m.idAno === targetId).map((m) => m.idMateria)
    );
    const linkedAsistencias = db.asistencia.filter((a) =>
      removedMateriaIds.has(a.idMateria)
    ).length;
    if (linkedAsistencias > 0) {
      throw new Error(
        `No se puede eliminar el año escolar porque existen ${linkedAsistencias} registro(s) de asistencia vinculados a sus materias. Ejecute el Cierre de Año Escolar antes de eliminarlo.`
      );
    }

    db.anosEscolares = db.anosEscolares.filter((a) => a.idAno !== targetId);
    db.secciones = db.secciones.filter((s) => s.idAno !== targetId);
    db.materias = db.materias.filter((m) => m.idAno !== targetId);
    db.docenteMaterias = db.docenteMaterias.filter((dm) => !removedMateriaIds.has(dm.idMateria));
    db.horarios = db.horarios.filter((h) => h.idAno !== targetId);
    db.suplenciasDocentes = db.suplenciasDocentes.filter(
      (s) => s.idAno !== targetId && !(s.idMateria != null && removedMateriaIds.has(s.idMateria))
    );
    for (const u of db.users) {
      if (
        (u.rol === 'coordinador_seccional' || u.rol === 'docente') &&
        Array.isArray(u.anosAsignados)
      ) {
        u.anosAsignados = u.anosAsignados.filter((id) => id !== targetId);
      }
    }
  });
}

export async function getSecciones(idAno?: number, allowedAnos?: number[]): Promise<Seccion[]> {
  const db = await readDb();
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  let list = db.secciones.map((s) => ({
    ...s,
    nombreNivel: anoMap.get(s.idAno),
    totalEstudiantes: db.estudiantes.filter((e) => e.idSeccion === s.idSeccion).length,
  }));
  if (allowedAnos !== undefined) {
    const allowedSet = new Set(allowedAnos.map(Number));
    list = list.filter((s) => allowedSet.has(s.idAno));
  }
  if (idAno) list = list.filter((s) => s.idAno === Number(idAno));
  return list.sort((a, b) => a.idAno - b.idAno || a.nombreSeccion.localeCompare(b.nombreSeccion));
}

export async function getSeccionById(idSeccion: number): Promise<Seccion | null> {
  const db = await readDb();
  return db.secciones.find((s) => s.idSeccion === Number(idSeccion)) || null;
}

export async function createSeccion(idAno: number, nombreSeccion: string): Promise<Seccion> {
  return withWriteLock((db) => {
    const nuevo: Seccion = {
      idSeccion: nextNumericId(db.secciones, (s) => s.idSeccion),
      idAno: Number(idAno),
      nombreSeccion: nombreSeccion.trim(),
    };
    db.secciones.push(nuevo);
    return nuevo;
  });
}

export async function updateSeccion(
  idSeccion: number,
  nombreSeccion: string,
  idAno?: number
): Promise<Seccion> {
  return withWriteLock((db) => {
    const idx = db.secciones.findIndex((s) => s.idSeccion === Number(idSeccion));
    if (idx === -1) throw new Error('Sección no encontrada.');
    db.secciones[idx] = {
      ...db.secciones[idx],
      nombreSeccion: nombreSeccion.trim(),
      ...(idAno !== undefined ? { idAno: Number(idAno) } : {}),
    };
    return db.secciones[idx];
  });
}

export async function deleteSeccion(idSeccion: number): Promise<void> {
  return withWriteLock((db) => {
    const targetId = Number(idSeccion);
    const linkedStudents = db.estudiantes.filter((e) => e.idSeccion === targetId).length;
    if (linkedStudents > 0) {
      throw new Error(
        `No se puede eliminar la sección porque tiene ${linkedStudents} estudiante(s) asignado(s). Reasigne los estudiantes a otra sección primero.`
      );
    }
    db.secciones = db.secciones.filter((s) => s.idSeccion !== targetId);
    db.horarios = db.horarios.filter((h) => h.idSeccion !== targetId);
    db.suplenciasDocentes = db.suplenciasDocentes.filter((s) => s.idSeccion !== targetId);
  });
}

export async function getMaterias(
  idAno?: number,
  includeTeacherEmail: boolean = true,
  allowedAnos?: number[]
): Promise<Materia[]> {
  const db = await readDb();
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const userMap = new Map(db.users.map((u) => [u.id, u]));

  let list = db.materias.map((m) => {
    const assigns = db.docenteMaterias.filter((dm) => dm.idMateria === m.idMateria);
    const seenTeachers = new Set<number>();
    const docentesAsignados: NonNullable<Materia['docentesAsignados']> = [];
    for (const assign of assigns) {
      if (seenTeachers.has(assign.idUsuario)) continue;
      const teacher = userMap.get(assign.idUsuario);
      if (!teacher) continue;
      seenTeachers.add(assign.idUsuario);
      docentesAsignados.push({
        idUsuario: teacher.id,
        nombre: teacher.nombre,
        apellidos: teacher.apellidos,
        email: includeTeacherEmail ? teacher.email : '',
      });
    }
    return {
      ...m,
      nombreNivel: anoMap.get(m.idAno),
      docenteAsignado: docentesAsignados[0] ?? null,
      docentesAsignados,
    };
  });

  if (allowedAnos !== undefined) {
    const allowedSet = new Set(allowedAnos.map(Number));
    list = list.filter((m) => allowedSet.has(m.idAno));
  }
  if (idAno) list = list.filter((m) => m.idAno === Number(idAno));
  return list.sort((a, b) => a.idAno - b.idAno || a.nombreMateria.localeCompare(b.nombreMateria));
}

export async function getMateriaById(idMateria: number): Promise<Materia | null> {
  const db = await readDb();
  return db.materias.find((m) => m.idMateria === Number(idMateria)) || null;
}

export async function createMateria(idAno: number, nombreMateria: string): Promise<Materia> {
  return withWriteLock((db) => {
    const nuevo: Materia = {
      idMateria: nextNumericId(db.materias, (m) => m.idMateria),
      idAno: Number(idAno),
      nombreMateria: nombreMateria.trim(),
    };
    db.materias.push(nuevo);
    return nuevo;
  });
}

export async function updateMateria(
  idMateria: number,
  nombreMateria: string,
  idAno?: number
): Promise<Materia> {
  return withWriteLock((db) => {
    const idx = db.materias.findIndex((m) => m.idMateria === Number(idMateria));
    if (idx === -1) throw new Error('Materia no encontrada.');
    db.materias[idx] = {
      ...db.materias[idx],
      nombreMateria: nombreMateria.trim(),
      ...(idAno !== undefined ? { idAno: Number(idAno) } : {}),
    };
    return db.materias[idx];
  });
}

export async function deleteMateria(idMateria: number): Promise<void> {
  return withWriteLock((db) => {
    const targetId = Number(idMateria);
    const linkedAsistencias = db.asistencia.filter((a) => a.idMateria === targetId).length;
    if (linkedAsistencias > 0) {
      throw new Error(
        `No se puede eliminar la materia porque posee ${linkedAsistencias} registro(s) de asistencia históricos. Renómbrela o ejecute el Cierre de Año Escolar antes de eliminarla.`
      );
    }
    db.materias = db.materias.filter((m) => m.idMateria !== targetId);
    db.docenteMaterias = db.docenteMaterias.filter((dm) => dm.idMateria !== targetId);
    db.horarios = db.horarios.filter((h) => h.idMateria !== targetId);
    db.suplenciasDocentes = db.suplenciasDocentes.filter((s) => s.idMateria !== targetId);
  });
}

export async function getDocenteMaterias(
  idUsuario?: number,
  idMateria?: number,
  allowedAnos?: number[]
): Promise<DocenteMateria[]> {
  const db = await readDb();
  const userMap = new Map(db.users.map((u) => [u.id, u]));
  const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));

  let list = db.docenteMaterias.map((dm) => {
    const u = userMap.get(dm.idUsuario);
    const m = matMap.get(dm.idMateria);
    return {
      ...dm,
      usuarioNombre: u?.nombre,
      usuarioApellidos: u?.apellidos,
      usuarioRol: u?.rol,
      nombreMateria: m?.nombreMateria,
      idAno: m?.idAno,
      nombreNivel: m ? anoMap.get(m.idAno) : undefined,
    };
  });

  if (allowedAnos !== undefined) {
    const allowedSet = new Set(allowedAnos.map(Number));
    list = list.filter((dm) => dm.idAno != null && allowedSet.has(dm.idAno));
  }
  if (idUsuario) list = list.filter((dm) => dm.idUsuario === Number(idUsuario));
  if (idMateria) list = list.filter((dm) => dm.idMateria === Number(idMateria));
  return list;
}

export async function isDocenteAssignedToMateria(
  idUsuario: number,
  idMateria: number
): Promise<boolean> {
  const db = await readDb();
  return db.docenteMaterias.some(
    (dm) => dm.idUsuario === Number(idUsuario) && dm.idMateria === Number(idMateria)
  );
}

export async function assignDocenteMateria(
  idUsuario: number,
  idMateria: number
): Promise<DocenteMateria> {
  return withWriteLock((db) => {
    const user = db.users.find((u) => u.id === Number(idUsuario));
    if (!user) {
      throw new Error('El usuario seleccionado no existe.');
    }
    if (user.rol === 'docente_suplente') {
      throw new Error(
        'Un Docente Suplente no requiere ni admite asignaciones en Docente-Materia; gestione su alcance exclusivamente en el Panel de Suplencias.'
      );
    }
    if (user.rol !== 'docente') {
      throw new Error('Solo se pueden asignar materias de pensum a usuarios con rol Docente titular.');
    }
    const materia = db.materias.find((m) => m.idMateria === Number(idMateria));
    if (!materia) {
      throw new Error('La materia seleccionada no existe.');
    }

    const teacherExplicitAnos = normalizeAnosAsignados(user.anosAsignados);
    if (teacherExplicitAnos.length > 0 && !teacherExplicitAnos.includes(materia.idAno)) {
      const anoNombre =
        db.anosEscolares.find((a) => a.idAno === materia.idAno)?.nombreNivel ||
        `Año #${materia.idAno}`;
      throw new Error(
        `No se puede asignar "${materia.nombreMateria}" (${anoNombre}) porque el docente está restringido a otros años escolares.`
      );
    }

    const existing = db.docenteMaterias.find(
      (dm) => dm.idUsuario === Number(idUsuario) && dm.idMateria === Number(idMateria)
    );
    if (existing) return existing;
    const created: DocenteMateria = {
      idAsignacion: nextNumericId(db.docenteMaterias, (d) => d.idAsignacion),
      idUsuario: Number(idUsuario),
      idMateria: Number(idMateria),
    };
    db.docenteMaterias.push(created);
    return created;
  });
}

export async function assignDocenteMateriasBatch(
  idUsuario: number,
  idMaterias: number[]
): Promise<{ success: boolean; count: number; assignments: DocenteMateria[] }> {
  return withWriteLock((db) => {
    const targetUserId = Number(idUsuario);
    const user = db.users.find((u) => u.id === targetUserId);
    if (!user) {
      throw new Error('El usuario seleccionado no existe.');
    }
    if (user.rol === 'docente_suplente') {
      throw new Error(
        'Un Docente Suplente no requiere ni admite asignaciones en Docente-Materia; gestione su alcance exclusivamente en el Panel de Suplencias.'
      );
    }
    if (user.rol !== 'docente') {
      throw new Error('Solo se pueden asignar materias de pensum a usuarios con rol Docente titular.');
    }

    const teacherExplicitAnos = normalizeAnosAsignados(user.anosAsignados);
    const teacherAnoSet = teacherExplicitAnos.length > 0 ? new Set(teacherExplicitAnos) : null;
    const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));

    const uniqueMateriaIds = Array.from(
      new Set(idMaterias.map(Number).filter((id) => Number.isInteger(id) && id > 0))
    );
    // Validar todas las materias antes de aplicar cualquier mutación
    for (const idMat of uniqueMateriaIds) {
      const mat = matMap.get(idMat);
      if (!mat) {
        throw new Error(`La materia ID ${idMat} no existe.`);
      }
      if (teacherAnoSet && !teacherAnoSet.has(mat.idAno)) {
        throw new Error(
          `No se puede asignar "${mat.nombreMateria}" porque está fuera de los años escolares asignados al docente.`
        );
      }
    }

    const created: DocenteMateria[] = [];
    for (const idMat of uniqueMateriaIds) {
      const exists = db.docenteMaterias.find(
        (dm) => dm.idUsuario === targetUserId && dm.idMateria === idMat
      );
      if (exists) {
        created.push(exists);
      } else {
        const entry: DocenteMateria = {
          idAsignacion: nextNumericId(db.docenteMaterias, (d) => d.idAsignacion),
          idUsuario: targetUserId,
          idMateria: idMat,
        };
        db.docenteMaterias.push(entry);
        created.push(entry);
      }
    }
    return { success: true, count: created.length, assignments: created };
  });
}

export async function replaceDocenteMaterias(
  idUsuario: number,
  idMaterias: number[],
  allowedAnos?: number[]
): Promise<{
  success: boolean;
  count: number;
  addedCount: number;
  removedCount: number;
  assignments: DocenteMateria[];
}> {
  return withWriteLock((db) => {
    const targetUserId = Number(idUsuario);
    const user = db.users.find((u) => u.id === targetUserId);
    if (!user) {
      throw new Error('El usuario seleccionado no existe.');
    }
    if (user.rol === 'docente_suplente') {
      throw new Error(
        'Un Docente Suplente no requiere ni admite asignaciones en Docente-Materia; gestione su alcance exclusivamente en el Panel de Suplencias.'
      );
    }
    if (user.rol !== 'docente') {
      throw new Error('Solo se pueden asignar materias de pensum a usuarios con rol Docente titular.');
    }

    const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
    const allowedSet = allowedAnos !== undefined ? new Set(allowedAnos.map(Number)) : null;
    const teacherExplicitAnos = normalizeAnosAsignados(user.anosAsignados);
    const teacherAnoSet = teacherExplicitAnos.length > 0 ? new Set(teacherExplicitAnos) : null;

    const uniqueMateriaIds = Array.from(
      new Set(idMaterias.map(Number).filter((id) => Number.isInteger(id) && id > 0))
    );
    for (const idMat of uniqueMateriaIds) {
      const mat = matMap.get(idMat);
      if (!mat) {
        throw new Error(`La materia ID ${idMat} no existe.`);
      }
      if (allowedSet && !allowedSet.has(mat.idAno)) {
        throw new Error(
          `Acceso denegado: la materia "${mat.nombreMateria}" está fuera de sus años escolares asignados.`
        );
      }
      if (teacherAnoSet && !teacherAnoSet.has(mat.idAno)) {
        throw new Error(
          `No se puede asignar "${mat.nombreMateria}" porque está fuera de los años escolares asignados al docente.`
        );
      }
    }

    const targetSet = new Set(uniqueMateriaIds);
    const toRemove = db.docenteMaterias.filter((dm) => {
      if (dm.idUsuario !== targetUserId) return false;
      if (allowedSet) {
        const mat = matMap.get(dm.idMateria);
        if (!mat || !allowedSet.has(mat.idAno)) return false;
      }
      return !targetSet.has(dm.idMateria);
    });

    const removedAsignacionIds = new Set(toRemove.map((dm) => dm.idAsignacion));
    if (removedAsignacionIds.size > 0) {
      db.docenteMaterias = db.docenteMaterias.filter(
        (dm) => !removedAsignacionIds.has(dm.idAsignacion)
      );
      db.suplenciasDocentes = db.suplenciasDocentes.filter(
        (s) => !(s.idDocenteMateria != null && removedAsignacionIds.has(s.idDocenteMateria))
      );
    }

    const keptIds = new Set(
      db.docenteMaterias
        .filter((dm) => dm.idUsuario === targetUserId)
        .map((dm) => dm.idMateria)
    );

    let addedCount = 0;
    let nextId = nextNumericId(db.docenteMaterias, (d) => d.idAsignacion);
    for (const idMat of uniqueMateriaIds) {
      if (!keptIds.has(idMat)) {
        db.docenteMaterias.push({
          idAsignacion: nextId++,
          idUsuario: targetUserId,
          idMateria: idMat,
        });
        addedCount++;
      }
    }

    const finalAssignments = db.docenteMaterias.filter((dm) => {
      if (dm.idUsuario !== targetUserId) return false;
      if (allowedSet) {
        const mat = matMap.get(dm.idMateria);
        return Boolean(mat && allowedSet.has(mat.idAno));
      }
      return true;
    });

    return {
      success: true,
      count: finalAssignments.length,
      addedCount,
      removedCount: toRemove.length,
      assignments: finalAssignments,
    };
  });
}

export async function removeDocenteMateria(idAsignacion: number): Promise<DocenteMateria | null> {
  return withWriteLock((db) => {
    const idx = db.docenteMaterias.findIndex((dm) => dm.idAsignacion === Number(idAsignacion));
    if (idx === -1) return null;
    const [removed] = db.docenteMaterias.splice(idx, 1);
    db.suplenciasDocentes = db.suplenciasDocentes.filter(
      (s) => s.idDocenteMateria !== removed.idAsignacion
    );
    return removed;
  });
}

// ---------------------------------------------------------------------------
// 3B. SUPLENCIAS DOCENTES
// ---------------------------------------------------------------------------
export function resolveSuplenciaScopeInDb(
  s: SuplenciaDocente,
  db: DatabaseState
): {
  alcanceCompleto: boolean;
  materiaIds: number[];
  anoIds: number[];
  materiasDetalle: Array<{
    idMateria: number;
    nombreMateria: string;
    idAno: number;
    nombreNivel?: string;
  }>;
} {
  const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const seccion = s.idSeccion ? db.secciones.find((sec) => sec.idSeccion === s.idSeccion) : undefined;
  const isFullTitular = Boolean(s.alcanceCompleto || s.idMateria == null);

  if (isFullTitular) {
    const titularAssignments = db.docenteMaterias.filter(
      (dm) => dm.idUsuario === s.idDocenteTitular
    );
    const seenMatIds = new Set<number>();
    const materiasDetalle: Array<{
      idMateria: number;
      nombreMateria: string;
      idAno: number;
      nombreNivel?: string;
    }> = [];

    for (const dm of titularAssignments) {
      if (seenMatIds.has(dm.idMateria)) continue;
      const mat = matMap.get(dm.idMateria);
      if (!mat) continue;
      if (seccion && mat.idAno !== seccion.idAno) continue;
      seenMatIds.add(mat.idMateria);
      materiasDetalle.push({
        idMateria: mat.idMateria,
        nombreMateria: mat.nombreMateria,
        idAno: mat.idAno,
        nombreNivel: anoMap.get(mat.idAno),
      });
    }

    const materiaIds = materiasDetalle.map((m) => m.idMateria);
    const anoIds = Array.from(new Set(materiasDetalle.map((m) => m.idAno)));
    return { alcanceCompleto: true, materiaIds, anoIds, materiasDetalle };
  }

  const mat = s.idMateria != null ? matMap.get(s.idMateria) : undefined;
  const materiasDetalle = mat
    ? [
        {
          idMateria: mat.idMateria,
          nombreMateria: mat.nombreMateria,
          idAno: mat.idAno,
          nombreNivel: anoMap.get(mat.idAno),
        },
      ]
    : [];
  const materiaIds = s.idMateria != null ? [s.idMateria] : [];
  const anoIds = mat ? [mat.idAno] : s.idAno != null ? [s.idAno] : [];
  return { alcanceCompleto: false, materiaIds, anoIds, materiasDetalle };
}

function enrichSuplenciaInDb(
  s: SuplenciaDocente,
  db: DatabaseState,
  includeEmails: boolean = true
): SuplenciaDocente {
  const suplente = db.users.find((u) => u.id === s.idSuplente);
  const titular = db.users.find((u) => u.id === s.idDocenteTitular);
  const seccion = s.idSeccion ? db.secciones.find((sec) => sec.idSeccion === s.idSeccion) : undefined;
  const scope = resolveSuplenciaScopeInDb(s, db);

  let nombreMateria: string | undefined;
  let nombreNivel: string | undefined;
  let resolvedIdAno = s.idAno ?? null;

  if (scope.alcanceCompleto) {
    nombreMateria =
      scope.materiasDetalle.length > 0
        ? `Todas las materias del titular (${scope.materiasDetalle.length})`
        : 'Todas las materias del titular (sin carga asignada)';
    if (seccion) {
      const secAno = db.anosEscolares.find((a) => a.idAno === seccion.idAno);
      nombreNivel = secAno?.nombreNivel;
      resolvedIdAno = seccion.idAno;
    } else if (scope.anoIds.length === 1) {
      const ano = db.anosEscolares.find((a) => a.idAno === scope.anoIds[0]);
      nombreNivel = ano?.nombreNivel;
      resolvedIdAno = scope.anoIds[0];
    } else if (scope.anoIds.length > 1) {
      nombreNivel = `${scope.anoIds.length} años escolares`;
      resolvedIdAno = null;
    } else {
      nombreNivel = 'Según carga del titular';
      resolvedIdAno = null;
    }
  } else {
    const materia = s.idMateria != null ? db.materias.find((m) => m.idMateria === s.idMateria) : undefined;
    const anoId = materia?.idAno ?? s.idAno ?? null;
    const ano = anoId != null ? db.anosEscolares.find((a) => a.idAno === anoId) : undefined;
    nombreMateria = materia?.nombreMateria;
    nombreNivel = ano?.nombreNivel;
    resolvedIdAno = anoId;
  }

  return {
    ...s,
    alcanceCompleto: scope.alcanceCompleto,
    idMateria: scope.alcanceCompleto ? null : s.idMateria ?? null,
    idAno: resolvedIdAno,
    suplenteNombre: suplente?.nombre,
    suplenteApellidos: suplente?.apellidos,
    suplenteEmail: includeEmails ? suplente?.email : '',
    titularNombre: titular?.nombre,
    titularApellidos: titular?.apellidos,
    titularEmail: includeEmails ? titular?.email : '',
    nombreMateria,
    nombreNivel,
    nombreSeccion: seccion?.nombreSeccion ?? null,
    materiasTitularResumen: scope.materiasDetalle,
  };
}

export async function getSuplenciasDocentes(filters?: {
  idSuplente?: number;
  idDocenteTitular?: number;
  idMateria?: number;
  idAno?: number;
  allowedAnos?: number[];
  soloVigentes?: boolean;
  fecha?: string;
  includeEmails?: boolean;
}): Promise<SuplenciaDocente[]> {
  const db = await readDb();
  const includeEmails = filters?.includeEmails !== false;
  let list = db.suplenciasDocentes;

  if (filters?.allowedAnos !== undefined) {
    const allowedSet = new Set(filters.allowedAnos.map(Number));
    list = list.filter((s) => {
      const scope = resolveSuplenciaScopeInDb(s, db);
      return scope.anoIds.some((anoId) => allowedSet.has(anoId));
    });
  }
  if (filters?.idSuplente) {
    list = list.filter((s) => s.idSuplente === Number(filters.idSuplente));
  }
  if (filters?.idDocenteTitular) {
    list = list.filter((s) => s.idDocenteTitular === Number(filters.idDocenteTitular));
  }
  if (filters?.idMateria) {
    const targetMat = Number(filters.idMateria);
    list = list.filter((s) => resolveSuplenciaScopeInDb(s, db).materiaIds.includes(targetMat));
  }
  if (filters?.idAno) {
    const targetAno = Number(filters.idAno);
    list = list.filter((s) => resolveSuplenciaScopeInDb(s, db).anoIds.includes(targetAno));
  }
  if (filters?.soloVigentes) {
    list = list.filter((s) => isSuplenciaVigente(s, filters.fecha));
  }

  return list
    .map((s) => enrichSuplenciaInDb(s, db, includeEmails))
    .sort((a, b) => b.idSuplencia - a.idSuplencia);
}

export async function getSuplenciaById(idSuplencia: number): Promise<SuplenciaDocente | null> {
  const db = await readDb();
  const found = db.suplenciasDocentes.find((s) => s.idSuplencia === Number(idSuplencia));
  return found ? enrichSuplenciaInDb(found, db, true) : null;
}

export async function getActiveSuplenciasForUser(
  idSuplente: number,
  fechaYmd?: string,
  idMateria?: number
): Promise<SuplenciaDocente[]> {
  const db = await readDb();
  const suplenteUser = db.users.find((u) => u.id === Number(idSuplente));
  if (!suplenteUser || suplenteUser.activo === false || suplenteUser.rol !== 'docente_suplente') {
    return [];
  }
  return db.suplenciasDocentes
    .filter((s) => {
      if (s.idSuplente !== Number(idSuplente) || !isSuplenciaVigente(s, fechaYmd)) {
        return false;
      }
      if (idMateria !== undefined) {
        const scope = resolveSuplenciaScopeInDb(s, db);
        return scope.materiaIds.includes(Number(idMateria));
      }
      return true;
    })
    .map((s) => enrichSuplenciaInDb(s, db, false));
}

export async function createSuplenciaDocente(data: {
  idSuplente: number;
  idDocenteTitular: number;
  alcanceCompleto?: boolean;
  idDocenteMateria?: number | null;
  idMateria?: number | null;
  idSeccion?: number | null;
  activo?: boolean;
  fechaInicio?: string | null;
  fechaFin?: string | null;
  motivo?: string | null;
}): Promise<SuplenciaDocente> {
  return withWriteLock((db) => {
    const suplente = db.users.find((u) => u.id === Number(data.idSuplente));
    if (!suplente) throw new Error('Docente suplente no encontrado.');
    if (suplente.rol !== 'docente_suplente') {
      throw new Error('El usuario seleccionado debe tener rol "Docente Suplente".');
    }
    if (suplente.activo === false) {
      throw new Error('El docente suplente seleccionado se encuentra inactivo.');
    }

    const titular = db.users.find((u) => u.id === Number(data.idDocenteTitular));
    if (!titular) throw new Error('Docente titular no encontrado.');
    if (titular.rol !== 'docente') {
      throw new Error('El docente a sustituir debe tener rol "Docente" titular.');
    }
    if (titular.id === suplente.id) {
      throw new Error('El docente suplente no puede ser el mismo usuario que el docente titular.');
    }

    const isFullTitular = Boolean(data.alcanceCompleto || data.idMateria == null);
    let resolvedIdSeccion: number | null =
      data.idSeccion != null && Number(data.idSeccion) > 0 ? Number(data.idSeccion) : null;
    const seccionObj =
      resolvedIdSeccion !== null
        ? db.secciones.find((s) => s.idSeccion === resolvedIdSeccion)
        : undefined;
    if (resolvedIdSeccion !== null && !seccionObj) {
      throw new Error('La sección seleccionada no existe.');
    }

    if (isFullTitular) {
      const titularAssignments = db.docenteMaterias.filter((d) => d.idUsuario === titular.id);
      if (titularAssignments.length === 0) {
        throw new Error(
          'El docente titular seleccionado no tiene materias asignadas aún. Asígnele al menos una materia o seleccione una materia específica.'
        );
      }
      if (seccionObj) {
        const hasMatInSecAno = titularAssignments.some((dm) => {
          const m = db.materias.find((mat) => mat.idMateria === dm.idMateria);
          return m?.idAno === seccionObj.idAno;
        });
        if (!hasMatInSecAno) {
          throw new Error(
            'El docente titular no tiene materias asignadas en el año escolar de la sección seleccionada.'
          );
        }
      }

      const duplicateFull = db.suplenciasDocentes.find(
        (s) =>
          s.activo &&
          s.idSuplente === suplente.id &&
          s.idDocenteTitular === titular.id &&
          Boolean(s.alcanceCompleto || s.idMateria == null) &&
          (s.idSeccion ?? null) === resolvedIdSeccion
      );
      if (duplicateFull && (data.activo ?? true)) {
        throw new Error(
          'Ya existe una suplencia activa que cubre todas las materias de este docente titular para la sección indicada.'
        );
      }

      const created: SuplenciaDocente = {
        idSuplencia: nextNumericId(db.suplenciasDocentes, (s) => s.idSuplencia),
        idSuplente: suplente.id,
        idDocenteTitular: titular.id,
        idDocenteMateria: null,
        alcanceCompleto: true,
        idMateria: null,
        idAno: seccionObj ? seccionObj.idAno : null,
        idSeccion: resolvedIdSeccion,
        activo: typeof data.activo === 'boolean' ? data.activo : true,
        fechaInicio: data.fechaInicio ? data.fechaInicio.trim() : null,
        fechaFin: data.fechaFin ? data.fechaFin.trim() : null,
        motivo: data.motivo ? data.motivo.trim() : null,
        createdAt: new Date().toISOString(),
      };
      db.suplenciasDocentes.push(created);
      return enrichSuplenciaInDb(created, db, true);
    }

    const materia = db.materias.find((m) => m.idMateria === Number(data.idMateria));
    if (!materia) throw new Error('La materia seleccionada no existe.');

    let resolvedIdDocenteMateria: number | null =
      data.idDocenteMateria != null ? Number(data.idDocenteMateria) : null;
    if (resolvedIdDocenteMateria) {
      const dm = db.docenteMaterias.find((d) => d.idAsignacion === resolvedIdDocenteMateria);
      if (!dm || dm.idUsuario !== titular.id || dm.idMateria !== materia.idMateria) {
        throw new Error('La asignación titular-materia indicada no coincide con el docente y materia.');
      }
    } else {
      const matchedDm = db.docenteMaterias.find(
        (d) => d.idUsuario === titular.id && d.idMateria === materia.idMateria
      );
      resolvedIdDocenteMateria = matchedDm ? matchedDm.idAsignacion : null;
    }

    if (seccionObj && seccionObj.idAno !== materia.idAno) {
      throw new Error('La sección seleccionada no pertenece al año escolar de la materia.');
    }

    const duplicate = db.suplenciasDocentes.find(
      (s) =>
        s.activo &&
        !s.alcanceCompleto &&
        s.idSuplente === suplente.id &&
        s.idMateria === materia.idMateria &&
        (s.idSeccion ?? null) === resolvedIdSeccion
    );
    if (duplicate && (data.activo ?? true)) {
      throw new Error(
        'Ya existe una suplencia activa para este docente suplente en la misma materia y sección.'
      );
    }

    const created: SuplenciaDocente = {
      idSuplencia: nextNumericId(db.suplenciasDocentes, (s) => s.idSuplencia),
      idSuplente: suplente.id,
      idDocenteTitular: titular.id,
      idDocenteMateria: resolvedIdDocenteMateria,
      alcanceCompleto: false,
      idMateria: materia.idMateria,
      idAno: materia.idAno,
      idSeccion: resolvedIdSeccion,
      activo: typeof data.activo === 'boolean' ? data.activo : true,
      fechaInicio: data.fechaInicio ? data.fechaInicio.trim() : null,
      fechaFin: data.fechaFin ? data.fechaFin.trim() : null,
      motivo: data.motivo ? data.motivo.trim() : null,
      createdAt: new Date().toISOString(),
    };

    db.suplenciasDocentes.push(created);
    return enrichSuplenciaInDb(created, db, true);
  });
}

export async function updateSuplenciaDocente(
  idSuplencia: number,
  data: {
    idDocenteTitular?: number;
    alcanceCompleto?: boolean;
    idDocenteMateria?: number | null;
    idMateria?: number | null;
    idSeccion?: number | null;
    activo?: boolean;
    fechaInicio?: string | null;
    fechaFin?: string | null;
    motivo?: string | null;
  }
): Promise<SuplenciaDocente> {
  return withWriteLock((db) => {
    const idx = db.suplenciasDocentes.findIndex((s) => s.idSuplencia === Number(idSuplencia));
    if (idx === -1) throw new Error('Suplencia no encontrada.');
    const curr = db.suplenciasDocentes[idx];

    const nextTitularId = data.idDocenteTitular ?? curr.idDocenteTitular;
    if (nextTitularId === curr.idSuplente) {
      throw new Error('El docente suplente no puede ser el mismo usuario que el docente titular.');
    }
    const titular = db.users.find((u) => u.id === Number(nextTitularId));
    if (!titular) throw new Error('Docente titular no encontrado.');
    if (titular.rol !== 'docente') {
      throw new Error('El docente a sustituir debe tener rol "Docente" titular.');
    }

    const nextSeccionId =
      data.idSeccion !== undefined
        ? data.idSeccion != null && Number(data.idSeccion) > 0
          ? Number(data.idSeccion)
          : null
        : curr.idSeccion ?? null;

    const seccionObj =
      nextSeccionId !== null ? db.secciones.find((s) => s.idSeccion === nextSeccionId) : undefined;
    if (nextSeccionId !== null && !seccionObj) {
      throw new Error('La sección indicada no existe.');
    }

    const nextFechaInicio = data.fechaInicio !== undefined ? data.fechaInicio : curr.fechaInicio ?? null;
    const nextFechaFin = data.fechaFin !== undefined ? data.fechaFin : curr.fechaFin ?? null;
    if (nextFechaInicio && nextFechaFin && nextFechaInicio > nextFechaFin) {
      throw new Error('La fecha de inicio no puede ser posterior a la fecha de fin.');
    }

    const nextAlcanceCompleto =
      data.alcanceCompleto !== undefined
        ? Boolean(data.alcanceCompleto)
        : Boolean(curr.alcanceCompleto || curr.idMateria == null);

    if (nextAlcanceCompleto) {
      const titularAssignments = db.docenteMaterias.filter((d) => d.idUsuario === nextTitularId);
      if (titularAssignments.length === 0) {
        throw new Error(
          'El docente titular seleccionado no tiene materias asignadas aún para cubrir todas sus materias.'
        );
      }
      if (seccionObj) {
        const hasMatInSecAno = titularAssignments.some((dm) => {
          const m = db.materias.find((mat) => mat.idMateria === dm.idMateria);
          return m?.idAno === seccionObj.idAno;
        });
        if (!hasMatInSecAno) {
          throw new Error(
            'El docente titular no tiene materias asignadas en el año escolar de la sección indicada.'
          );
        }
      }

      const updated: SuplenciaDocente = {
        ...curr,
        idDocenteTitular: nextTitularId,
        idDocenteMateria: null,
        alcanceCompleto: true,
        idMateria: null,
        idAno: seccionObj ? seccionObj.idAno : null,
        idSeccion: nextSeccionId,
        activo: data.activo !== undefined ? Boolean(data.activo) : curr.activo,
        fechaInicio: nextFechaInicio,
        fechaFin: nextFechaFin,
        motivo: data.motivo !== undefined ? (data.motivo ? data.motivo.trim() : null) : curr.motivo ?? null,
      };
      db.suplenciasDocentes[idx] = updated;
      return enrichSuplenciaInDb(updated, db, true);
    }

    const nextMateriaId = data.idMateria ?? curr.idMateria;
    if (!nextMateriaId) {
      throw new Error('Debe seleccionar una materia válida.');
    }
    const materia = db.materias.find((m) => m.idMateria === Number(nextMateriaId));
    if (!materia) throw new Error('Materia no encontrada.');

    if (seccionObj && seccionObj.idAno !== materia.idAno) {
      throw new Error('La sección indicada no pertenece al año escolar de la materia.');
    }

    const matchedDm = db.docenteMaterias.find(
      (d) => d.idUsuario === nextTitularId && d.idMateria === nextMateriaId
    );

    const updated: SuplenciaDocente = {
      ...curr,
      idDocenteTitular: nextTitularId,
      idDocenteMateria:
        data.idDocenteMateria !== undefined
          ? data.idDocenteMateria
          : matchedDm
          ? matchedDm.idAsignacion
          : null,
      alcanceCompleto: false,
      idMateria: nextMateriaId,
      idAno: materia.idAno,
      idSeccion: nextSeccionId,
      activo: data.activo !== undefined ? Boolean(data.activo) : curr.activo,
      fechaInicio: nextFechaInicio,
      fechaFin: nextFechaFin,
      motivo: data.motivo !== undefined ? (data.motivo ? data.motivo.trim() : null) : curr.motivo ?? null,
    };

    db.suplenciasDocentes[idx] = updated;
    return enrichSuplenciaInDb(updated, db, true);
  });
}

export async function toggleSuplenciaDocente(idSuplencia: number): Promise<SuplenciaDocente> {
  return withWriteLock((db) => {
    const idx = db.suplenciasDocentes.findIndex((s) => s.idSuplencia === Number(idSuplencia));
    if (idx === -1) throw new Error('Suplencia no encontrada.');
    db.suplenciasDocentes[idx] = {
      ...db.suplenciasDocentes[idx],
      activo: !db.suplenciasDocentes[idx].activo,
    };
    return enrichSuplenciaInDb(db.suplenciasDocentes[idx], db, true);
  });
}

export async function deleteSuplenciaDocente(idSuplencia: number): Promise<SuplenciaDocente> {
  return withWriteLock((db) => {
    const idx = db.suplenciasDocentes.findIndex((s) => s.idSuplencia === Number(idSuplencia));
    if (idx === -1) throw new Error('Suplencia no encontrada.');
    const [removed] = db.suplenciasDocentes.splice(idx, 1);
    return removed;
  });
}

// ---------------------------------------------------------------------------
// 4. REPRESENTANTES & ESTUDIANTES
// ---------------------------------------------------------------------------
export async function getRepresentantes(allowedAnos?: number[]): Promise<Representante[]> {
  const db = await readDb();
  let list = db.representantes.map(sanitizeRepresentante);
  if (allowedAnos !== undefined) {
    const allowedSet = new Set(allowedAnos.map(Number));
    const repIdsInScope = new Set(
      db.estudiantes
        .filter((e) => e.idAnoActual != null && allowedSet.has(e.idAnoActual))
        .map((e) => e.idRepresentante)
    );
    list = list.filter((r) => repIdsInScope.has(r.idRepresentante));
  }
  return list.sort((a, b) => a.apellidos.localeCompare(b.apellidos));
}

export async function getRepresentanteById(id: number): Promise<Representante | null> {
  const db = await readDb();
  const found = db.representantes.find((r) => r.idRepresentante === Number(id));
  return found ? sanitizeRepresentante(found) : null;
}

export async function createRepresentante(data: {
  usuario?: string;
  cedula: string;
  nombres: string;
  apellidos: string;
  telefono?: string;
  email: string;
  password?: string;
  activo?: boolean;
}): Promise<Representante> {
  assertNoNumbersInName(data.nombres, 'Nombres del representante');
  assertNoNumbersInName(data.apellidos, 'Apellidos del representante');

  return withWriteLock(async (db) => {
    const cedulaClean = data.cedula.trim();
    const emailNorm = normalizeEmail(data.email);
    const usuarioClean = data.usuario?.trim() || null;

    if (db.representantes.some((r) => r.cedula.trim().toLowerCase() === cedulaClean.toLowerCase())) {
      throw new Error(`Ya existe un representante registrado con la cédula ${cedulaClean}.`);
    }
    if (
      usuarioClean &&
      db.representantes.some(
        (r) => r.usuario && r.usuario.toLowerCase() === usuarioClean.toLowerCase()
      )
    ) {
      throw new Error(`El nombre de usuario "${usuarioClean}" ya está en uso.`);
    }

    const plainPass =
      data.password && data.password.trim().length > 0
        ? data.password.trim()
        : getDefaultRepSeedPassword();
    const passwordHash = await bcrypt.hash(plainPass, 10);

    const nuevo: StoredRepresentante = {
      idRepresentante: nextNumericId(db.representantes, (r) => r.idRepresentante),
      usuario: usuarioClean,
      cedula: cedulaClean,
      nombres: data.nombres.trim(),
      apellidos: data.apellidos.trim(),
      telefono: data.telefono?.trim() || null,
      email: emailNorm,
      activo: typeof data.activo === 'boolean' ? data.activo : true,
      passwordHash,
    };

    db.representantes.push(nuevo);
    return sanitizeRepresentante(nuevo);
  });
}

export async function updateRepresentante(
  id: number,
  data: {
    usuario?: string | null;
    cedula?: string;
    nombres?: string;
    apellidos?: string;
    telefono?: string | null;
    email?: string;
    activo?: boolean;
    password?: string;
    currentPassword?: string;
    newPassword?: string;
  },
  isSelfService: boolean = false
): Promise<Representante> {
  if (!isSelfService) {
    if (data.nombres) assertNoNumbersInName(data.nombres, 'Nombres del representante');
    if (data.apellidos) assertNoNumbersInName(data.apellidos, 'Apellidos del representante');
  }

  return withWriteLock(async (db) => {
    const idx = db.representantes.findIndex((r) => r.idRepresentante === Number(id));
    if (idx === -1) throw new Error('Representante no encontrado.');

    const target = db.representantes[idx];
    let nextHash = target.passwordHash;

    if (isSelfService) {
      if (data.newPassword && data.newPassword.trim().length > 0) {
        if (!data.currentPassword || !(await bcrypt.compare(data.currentPassword, target.passwordHash))) {
          throw new Error('La contraseña actual ingresada es incorrecta.');
        }
        nextHash = await bcrypt.hash(data.newPassword.trim(), 10);
      }

      const updatedSelf: StoredRepresentante = {
        ...target,
        telefono: data.telefono !== undefined ? (data.telefono?.trim() || null) : target.telefono,
        passwordHash: nextHash,
      };
      db.representantes[idx] = updatedSelf;
      return sanitizeRepresentante(updatedSelf);
    }

    const nextUsuario =
      data.usuario !== undefined
        ? (data.usuario && data.usuario.trim() ? data.usuario.trim() : null)
        : target.usuario ?? null;

    if (
      nextUsuario &&
      db.representantes.some(
        (r) =>
          r.idRepresentante !== target.idRepresentante &&
          r.usuario &&
          r.usuario.toLowerCase() === nextUsuario.toLowerCase()
      )
    ) {
      throw new Error(`El nombre de usuario "${nextUsuario}" ya está en uso.`);
    }

    if (data.password && data.password.trim().length > 0) {
      nextHash = await bcrypt.hash(data.password.trim(), 10);
    }

    const updated: StoredRepresentante = {
      ...target,
      usuario: nextUsuario,
      cedula: data.cedula ? data.cedula.trim() : target.cedula,
      nombres: data.nombres ? data.nombres.trim() : target.nombres,
      apellidos: data.apellidos ? data.apellidos.trim() : target.apellidos,
      telefono: data.telefono !== undefined ? (data.telefono?.trim() || null) : target.telefono,
      email: data.email ? normalizeEmail(data.email) : target.email,
      activo: data.activo !== undefined ? Boolean(data.activo) : target.activo,
      passwordHash: nextHash,
    };

    db.representantes[idx] = updated;
    return sanitizeRepresentante(updated);
  });
}

export async function updateRepresentanteCredenciales(
  id: number,
  data: { email?: string; usuario?: string | null; password?: string; activo?: boolean }
): Promise<{ success: boolean; message: string; representante: Representante }> {
  const updated = await updateRepresentante(id, data, false);
  return {
    success: true,
    message: `Credenciales de acceso actualizadas para ${updated.nombres} ${updated.apellidos}.`,
    representante: updated,
  };
}

export async function deleteRepresentante(id: number): Promise<void> {
  return withWriteLock((db) => {
    const linked = db.estudiantes.filter((e) => e.idRepresentante === Number(id));
    if (linked.length > 0) {
      throw new Error(
        `No se puede eliminar este representante porque tiene ${linked.length} estudiante(s) vinculado(s).`
      );
    }
    db.representantes = db.representantes.filter((r) => r.idRepresentante !== Number(id));
    db.pushSubscriptions = db.pushSubscriptions.filter((p) => p.idRepresentante !== Number(id));
    db.notificacionesRepresentante = db.notificacionesRepresentante.filter(
      (n) => n.idRepresentante !== Number(id)
    );
  });
}

export async function getEstudiantes(
  filters?: {
    idAno?: number;
    idSeccion?: number;
    idRepresentante?: number;
    idDocenteScope?: number;
    idSuplenteScope?: number;
    fechaSuplencia?: string;
    allowedAnos?: number[];
  },
  includeRepContact: boolean = true
): Promise<Estudiante[]> {
  const db = await readDb();

  let allowedAnoSeccionPairs: Set<string> | null = null;
  let allowedFallbackAnos: Set<number> | null = null;

  if (filters?.idDocenteScope) {
    const allowedAnosScopeSet =
      filters.allowedAnos !== undefined ? new Set(filters.allowedAnos.map(Number)) : null;
    const assignedMateriaIds = new Set(
      db.docenteMaterias
        .filter((dm) => dm.idUsuario === Number(filters.idDocenteScope))
        .map((dm) => dm.idMateria)
    );
    if (assignedMateriaIds.size === 0) {
      return [];
    }

    allowedAnoSeccionPairs = new Set<string>();
    allowedFallbackAnos = new Set<number>();
    const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));

    for (const idMat of assignedMateriaIds) {
      const mat = matMap.get(idMat);
      if (!mat) continue;
      if (allowedAnosScopeSet && !allowedAnosScopeSet.has(mat.idAno)) continue;
      const horariosMateria = db.horarios.filter(
        (h) => h.idMateria === idMat && (!allowedAnosScopeSet || allowedAnosScopeSet.has(h.idAno))
      );
      if (horariosMateria.length > 0) {
        for (const h of horariosMateria) {
          allowedAnoSeccionPairs.add(`${h.idAno}-${h.idSeccion}`);
        }
      } else {
        allowedFallbackAnos.add(mat.idAno);
      }
    }
  } else if (filters?.idSuplenteScope) {
    const suplenteUser = db.users.find((u) => u.id === Number(filters.idSuplenteScope));
    if (!suplenteUser || suplenteUser.activo === false || suplenteUser.rol !== 'docente_suplente') {
      return [];
    }
    const activeSups = db.suplenciasDocentes.filter(
      (s) => s.idSuplente === Number(filters.idSuplenteScope) && isSuplenciaVigente(s, filters.fechaSuplencia)
    );
    if (activeSups.length === 0) {
      return [];
    }

    allowedAnoSeccionPairs = new Set<string>();
    allowedFallbackAnos = new Set<number>();

    for (const s of activeSups) {
      const scope = resolveSuplenciaScopeInDb(s, db);
      if (s.idSeccion != null) {
        const secObj = db.secciones.find((sec) => sec.idSeccion === s.idSeccion);
        if (secObj) {
          allowedAnoSeccionPairs.add(`${secObj.idAno}-${s.idSeccion}`);
        } else if (s.idAno != null) {
          allowedAnoSeccionPairs.add(`${s.idAno}-${s.idSeccion}`);
        }
      } else {
        for (const matDetalle of scope.materiasDetalle) {
          const horariosMateria = db.horarios.filter((h) => h.idMateria === matDetalle.idMateria);
          if (horariosMateria.length > 0) {
            for (const h of horariosMateria) {
              allowedAnoSeccionPairs.add(`${h.idAno}-${h.idSeccion}`);
            }
          } else {
            allowedFallbackAnos.add(matDetalle.idAno);
          }
        }
      }
    }
  }

  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const secMap = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
  const repMap = new Map(db.representantes.map((r) => [r.idRepresentante, r]));

  let list = db.estudiantes.map((e) => {
    const rep = repMap.get(e.idRepresentante);
    const estadoNorm: EstadoAcademicoEstudiante =
      e.estadoAcademico === 'EGRESADO'
        ? 'EGRESADO'
        : e.estadoAcademico === 'RETIRADO'
        ? 'RETIRADO'
        : 'ACTIVO';
    const isInactive = estadoNorm !== 'ACTIVO';
    return {
      ...e,
      estadoAcademico: estadoNorm,
      nombreNivel:
        estadoNorm === 'EGRESADO'
          ? 'Egresado'
          : estadoNorm === 'RETIRADO'
          ? 'Retirado'
          : e.idAnoActual != null
          ? anoMap.get(e.idAnoActual) || 'Año Escolar'
          : 'Sin Asignar',
      nombreSeccion: isInactive
        ? null
        : e.idSeccion
        ? secMap.get(e.idSeccion) || null
        : null,
      ...(includeRepContact && rep
        ? {
            representanteNombres: rep.nombres,
            representanteApellidos: rep.apellidos,
            representanteCedula: rep.cedula,
            representanteTelefono: rep.telefono,
            representanteEmail: rep.email,
          }
        : {}),
    };
  });

  if (allowedAnoSeccionPairs && allowedFallbackAnos) {
    list = list.filter((e) => {
      if (e.estadoAcademico !== 'ACTIVO' || e.idAnoActual == null) return false;
      if (allowedFallbackAnos!.has(e.idAnoActual)) return true;
      if (e.idSeccion != null && allowedAnoSeccionPairs!.has(`${e.idAnoActual}-${e.idSeccion}`)) {
        return true;
      }
      return false;
    });
  }

  if (filters?.allowedAnos !== undefined) {
    const allowedSet = new Set(filters.allowedAnos.map(Number));
    list = list.filter((e) => e.idAnoActual != null && allowedSet.has(e.idAnoActual));
  }
  if (filters?.idAno) list = list.filter((e) => e.idAnoActual === Number(filters.idAno));
  if (filters?.idSeccion) list = list.filter((e) => e.idSeccion === Number(filters.idSeccion));
  if (filters?.idRepresentante) list = list.filter((e) => e.idRepresentante === Number(filters.idRepresentante));

  return list.sort(
    (a, b) =>
      (a.idAnoActual ?? 9999) - (b.idAnoActual ?? 9999) ||
      numericCedulaValue(a.cedula) - numericCedulaValue(b.cedula)
  );
}

export async function getEstudianteById(idEstudiante: number): Promise<Estudiante | null> {
  const db = await readDb();
  return db.estudiantes.find((e) => e.idEstudiante === Number(idEstudiante)) || null;
}

export async function createEstudiante(data: {
  cedula: string;
  nombres: string;
  apellidos: string;
  idAnoActual: number;
  idSeccion?: number | null;
  idRepresentante: number;
}): Promise<Estudiante> {
  assertNoNumbersInName(data.nombres, 'Nombres del estudiante');
  assertNoNumbersInName(data.apellidos, 'Apellidos del estudiante');

  return withWriteLock((db) => {
    const cedulaClean = data.cedula.trim();
    const cedulaNorm = normalizeCedulaCompare(cedulaClean);
    if (
      cedulaNorm &&
      db.estudiantes.some((e) => normalizeCedulaCompare(e.cedula) === cedulaNorm)
    ) {
      throw new Error(`Ya existe un estudiante registrado con la cédula ${cedulaClean}.`);
    }

    const idAno = Number(data.idAnoActual);
    if (!db.anosEscolares.some((a) => a.idAno === idAno)) {
      throw new Error('El año escolar seleccionado no existe.');
    }
    if (!db.representantes.some((r) => r.idRepresentante === Number(data.idRepresentante))) {
      throw new Error('El representante seleccionado no existe.');
    }
    let resolvedSeccion: number | null = null;
    if (data.idSeccion != null && Number(data.idSeccion) > 0) {
      const sec = db.secciones.find((s) => s.idSeccion === Number(data.idSeccion));
      if (!sec) {
        throw new Error('La sección seleccionada no existe.');
      }
      if (sec.idAno !== idAno) {
        throw new Error('La sección seleccionada no pertenece al año escolar indicado.');
      }
      resolvedSeccion = sec.idSeccion;
    }

    const nuevo: Estudiante = {
      idEstudiante: nextNumericId(db.estudiantes, (e) => e.idEstudiante),
      cedula: cedulaClean,
      nombres: data.nombres.trim(),
      apellidos: data.apellidos.trim(),
      idAnoActual: idAno,
      idSeccion: resolvedSeccion,
      idRepresentante: Number(data.idRepresentante),
      estadoAcademico: 'ACTIVO',
    };
    db.estudiantes.push(nuevo);
    return nuevo;
  });
}

export async function updateEstudiante(
  idEstudiante: number,
  data: Partial<Estudiante>
): Promise<Estudiante> {
  if (data.nombres) assertNoNumbersInName(data.nombres, 'Nombres del estudiante');
  if (data.apellidos) assertNoNumbersInName(data.apellidos, 'Apellidos del estudiante');

  return withWriteLock((db) => {
    const idx = db.estudiantes.findIndex((e) => e.idEstudiante === Number(idEstudiante));
    if (idx === -1) throw new Error('Estudiante no encontrado.');
    const current = db.estudiantes[idx];

    if (data.cedula !== undefined) {
      const nextCedulaClean = data.cedula.trim();
      const nextCedulaNorm = normalizeCedulaCompare(nextCedulaClean);
      if (
        nextCedulaNorm &&
        db.estudiantes.some(
          (e) =>
            e.idEstudiante !== current.idEstudiante &&
            normalizeCedulaCompare(e.cedula) === nextCedulaNorm
        )
      ) {
        throw new Error(
          `Ya existe otro estudiante registrado con la cédula ${nextCedulaClean}.`
        );
      }
    }

    if (
      data.idRepresentante !== undefined &&
      !db.representantes.some((r) => r.idRepresentante === Number(data.idRepresentante))
    ) {
      throw new Error('El representante seleccionado no existe.');
    }

    const nextAnoActual: number | null =
      data.idAnoActual !== undefined
        ? data.idAnoActual === null || Number(data.idAnoActual) <= 0
          ? null
          : Number(data.idAnoActual)
        : current.idAnoActual ?? null;

    let nextEstado: EstadoAcademicoEstudiante;
    if (data.estadoAcademico !== undefined) {
      nextEstado = data.estadoAcademico;
    } else if (nextAnoActual === null) {
      nextEstado = current.estadoAcademico === 'RETIRADO' ? 'RETIRADO' : 'EGRESADO';
    } else {
      nextEstado =
        current.estadoAcademico === 'EGRESADO' || current.estadoAcademico === 'RETIRADO'
          ? 'ACTIVO'
          : current.estadoAcademico || 'ACTIVO';
    }

    const isInactive = nextEstado === 'EGRESADO' || nextEstado === 'RETIRADO';
    const resolvedAno: number | null = isInactive ? null : nextAnoActual;
    let resolvedSeccion: number | null = isInactive
      ? null
      : data.idSeccion !== undefined
      ? data.idSeccion === null || Number(data.idSeccion) <= 0
        ? null
        : Number(data.idSeccion)
      : current.idSeccion ?? null;

    if (!isInactive) {
      if (resolvedAno == null || !db.anosEscolares.some((a) => a.idAno === resolvedAno)) {
        throw new Error('Debe asignar un año escolar válido para estudiantes en estado ACTIVO.');
      }
      if (resolvedSeccion != null) {
        const sec = db.secciones.find((s) => s.idSeccion === resolvedSeccion);
        if (!sec) {
          throw new Error('La sección seleccionada no existe.');
        }
        if (sec.idAno !== resolvedAno) {
          if (data.idSeccion !== undefined) {
            throw new Error('La sección seleccionada no pertenece al año escolar indicado.');
          }
          resolvedSeccion = null;
        }
      }
    }

    const updated: Estudiante = {
      ...current,
      ...(data.cedula ? { cedula: data.cedula.trim() } : {}),
      ...(data.nombres ? { nombres: data.nombres.trim() } : {}),
      ...(data.apellidos ? { apellidos: data.apellidos.trim() } : {}),
      idAnoActual: resolvedAno,
      idSeccion: resolvedSeccion,
      ...(data.idRepresentante !== undefined ? { idRepresentante: Number(data.idRepresentante) } : {}),
      estadoAcademico: nextEstado,
    };
    db.estudiantes[idx] = updated;
    return updated;
  });
}

export async function deleteEstudiante(idEstudiante: number): Promise<void> {
  const targetId = Number(idEstudiante);
  return withWriteLock((db) => {
    db.estudiantes = db.estudiantes.filter((e) => e.idEstudiante !== targetId);
    db.asistencia = db.asistencia.filter((a) => a.idEstudiante !== targetId);
    // Preservar y anonimizar resúmenes históricos compactados para mantener integridad estadística sin PII
    db.resumenesAsistencia = db.resumenesAsistencia.map((r) =>
      r.estudianteId === targetId
        ? {
            ...r,
            estudianteCedula: 'HISTORICO',
            estudianteNombre: `Estudiante Archivado (#${targetId})`,
            estadoAcademico: 'RETIRADO',
          }
        : r
    );
  });
}

export class PromotionConfirmationError extends Error {
  code = 'PROMOTION_DOUBLE_CONFIRM_REQUIRED';
  statusCode = 409;
  warnings: string[];

  constructor(warnings: string[]) {
    super(warnings[0] || 'Se requiere confirmación doble para ejecutar esta promoción.');
    this.name = 'PromotionConfirmationError';
    this.warnings = warnings;
  }
}

function getCicloLectivoActual(db: DatabaseState): string {
  return (
    db.configuracionInstitucional.find((c) => c.clave === 'ano_lectivo')?.valor?.trim() ||
    '2025 - 2026'
  );
}

function extractCyclePromotions(db: DatabaseState, cicloActual: string): PromocionCicloAuditItem[] {
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const secMap = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
  const items: PromocionCicloAuditItem[] = [];

  for (const log of db.auditLogs) {
    if (log.accion !== 'PROMOCION_MASIVA_ESTUDIANTES') continue;
    const d =
      log.detalles && typeof log.detalles === 'object' && !Array.isArray(log.detalles)
        ? (log.detalles as Record<string, any>)
        : null;
    if (!d) continue;
    const logCiclo = typeof d.cicloLectivo === 'string' ? d.cicloLectivo.trim() : '';
    if (logCiclo && normalizeAnioLabel(logCiclo) !== normalizeAnioLabel(cicloActual)) continue;
    if (!logCiclo) continue;

    const anioOrigenId = Number(d.anioOrigenId || 0);
    if (!anioOrigenId) continue;
    const parsedSecOrigen = d.seccionOrigenId != null ? Number(d.seccionOrigenId) : null;
    const seccionOrigenId =
      parsedSecOrigen != null && Number.isSafeInteger(parsedSecOrigen) && parsedSecOrigen > 0
        ? parsedSecOrigen
        : null;
    const anioDestinoId: number | 'EGRESADO' =
      d.anioDestinoId === 'EGRESADO' ? 'EGRESADO' : Number(d.anioDestinoId || 0);
    const parsedSecDest = d.seccionDestinoId != null ? Number(d.seccionDestinoId) : null;
    const seccionDestinoId =
      parsedSecDest != null && Number.isSafeInteger(parsedSecDest) && parsedSecDest > 0
        ? parsedSecDest
        : null;

    const estudiantesIds = Array.isArray(d.estudiantesIds)
      ? Array.from(
          new Set(
            d.estudiantesIds
              .map((id: unknown) => Number(id))
              .filter((id: number) => Number.isSafeInteger(id) && id > 0)
          )
        )
      : undefined;

    items.push({
      idLog: log.idLog,
      fecha: log.createdAt,
      cicloLectivo: logCiclo,
      anioOrigenId,
      anioOrigenNombre:
        (typeof d.anioOrigenNombre === 'string' && d.anioOrigenNombre) ||
        anoMap.get(anioOrigenId) ||
        `Año #${anioOrigenId}`,
      seccionOrigenId,
      seccionOrigenNombre:
        seccionOrigenId == null
          ? null
          : (typeof d.seccionOrigenNombre === 'string' && d.seccionOrigenNombre) ||
            secMap.get(seccionOrigenId) ||
            `Sección #${seccionOrigenId}`,
      anioDestinoId,
      seccionDestinoId,
      destinoLabel: String(d.destinoLabel || ''),
      promovidosCount: Number(d.promovidosCount || 0),
      estudiantesIds,
      usuario: log.emailOCedula || 'Sistema',
      confirmarDoble: Boolean(d.confirmarDoble),
    });
  }

  return items;
}

export async function getEstadoPromocionesCiclo(): Promise<EstadoPromocionesCicloResponse> {
  const db = await readDb();
  const cicloActual = getCicloLectivoActual(db);
  const promociones = extractCyclePromotions(db, cicloActual);

  const origenesSet = new Set<string>();
  const destinosAnosSet = new Set<number>();
  const destinosKeysSet = new Set<string>();
  const estudiantesPromovidosSet = new Set<number>();

  for (const p of promociones) {
    if (p.anioOrigenId) {
      origenesSet.add(`${p.anioOrigenId}-${p.seccionOrigenId ?? 'null'}`);
    }
    if (p.anioDestinoId !== 'EGRESADO') {
      destinosAnosSet.add(p.anioDestinoId);
      if (p.seccionDestinoId) {
        destinosKeysSet.add(`${p.anioDestinoId}-${p.seccionDestinoId}`);
      }
    }
    if (Array.isArray(p.estudiantesIds)) {
      for (const id of p.estudiantesIds) {
        estudiantesPromovidosSet.add(id);
      }
    }
  }

  const activeLapso = db.lapsosEscolares.find((l) => l.activo) || null;

  return {
    cicloActual,
    promociones: promociones.slice(0, 50),
    origenesPromovidosKeys: Array.from(origenesSet),
    destinosConPromocionesAnos: Array.from(destinosAnosSet),
    destinosConPromocionesKeys: Array.from(destinosKeysSet),
    estudiantesPromovidosCicloIds: Array.from(estudiantesPromovidosSet),
    lapsoActivo: activeLapso
      ? {
          id: activeLapso.id,
          nombre: activeLapso.nombre,
          anioEscolar: activeLapso.anioEscolar,
        }
      : null,
  };
}

export async function promoverEstudiantesMasivo(
  payload: PromocionMasivaPayload,
  authorInfo?: Partial<AuditLogInput>
): Promise<PromocionMasivaResult> {
  return withWriteLock((db) => {
    const origenAno = db.anosEscolares.find((a) => a.idAno === Number(payload.anioOrigenId));
    if (!origenAno) {
      throw new Error('El año escolar de origen especificado no existe.');
    }

    let origenSeccion: Seccion | null = null;
    if (payload.seccionOrigenId !== null) {
      const secId = Number(payload.seccionOrigenId);
      if (!Number.isSafeInteger(secId) || secId <= 0) {
        throw new Error(
          'Debe seleccionar estrictamente 1 año y 1 sección de origen (o Sin sección asignada). No está permitido promover múltiples secciones a la vez.'
        );
      }
      origenSeccion =
        db.secciones.find(
          (s) => s.idSeccion === secId && s.idAno === origenAno.idAno
        ) || null;
      if (!origenSeccion) {
        throw new Error('La sección de origen no pertenece al año escolar seleccionado.');
      }
    }

    const isEgreso = payload.anioDestinoId === 'EGRESADO';
    let destinoAno: AnoEscolar | null = null;
    let destinoSeccion: Seccion | null = null;

    if (!isEgreso) {
      destinoAno = db.anosEscolares.find((a) => a.idAno === Number(payload.anioDestinoId)) || null;
      if (!destinoAno) {
        throw new Error('El año escolar de destino especificado no existe.');
      }
      if (destinoAno.activo === false) {
        throw new Error(
          `No se pueden promover estudiantes hacia un año escolar inactivo (${destinoAno.nombreNivel}).`
        );
      }
      destinoSeccion = payload.seccionDestinoId
        ? db.secciones.find(
            (s) => s.idSeccion === Number(payload.seccionDestinoId) && s.idAno === destinoAno!.idAno
          ) || null
        : null;
      if (!destinoSeccion) {
        throw new Error('Debe seleccionar una única sección válida dentro del año escolar destino.');
      }
      if (
        origenAno.idAno === destinoAno.idAno &&
        (origenSeccion?.idSeccion ?? null) === destinoSeccion.idSeccion
      ) {
        throw new Error('El año y sección de destino deben ser diferentes al origen.');
      }
    }

    const uniqueIds = Array.from(
      new Set(
        (Array.isArray(payload.estudiantesIds) ? payload.estudiantesIds : [])
          .map((id) => Number(id))
          .filter((id) => Number.isSafeInteger(id) && id > 0)
      )
    );
    if (uniqueIds.length === 0) {
      throw new Error('Debe seleccionar al menos un estudiante válido para promover.');
    }
    if (uniqueIds.length > 500) {
      throw new Error('No se pueden promover más de 500 estudiantes en un solo lote.');
    }
    const idSet = new Set(uniqueIds);

    // Validación atómica previa de pertenencia y estado antes de emitir advertencias de confirmación
    const indicesToUpdate: number[] = [];
    const selectedStudents: Estudiante[] = [];
    for (let i = 0; i < db.estudiantes.length; i++) {
      const est = db.estudiantes[i];
      if (!idSet.has(est.idEstudiante)) continue;
      if (
        est.estadoAcademico === 'EGRESADO' ||
        est.estadoAcademico === 'RETIRADO' ||
        est.idAnoActual !== origenAno.idAno
      ) {
        throw new Error(
          `El estudiante ${est.apellidos}, ${est.nombres} no pertenece al año escolar de origen seleccionado o no está activo.`
        );
      }
      if (origenSeccion) {
        if (est.idSeccion !== origenSeccion.idSeccion) {
          throw new Error(
            `El estudiante ${est.apellidos}, ${est.nombres} no pertenece a la sección de origen "${origenSeccion.nombreSeccion}".`
          );
        }
      } else if (est.idSeccion != null && est.idSeccion > 0) {
        throw new Error(
          `El estudiante ${est.apellidos}, ${est.nombres} ya tiene una sección asignada y no corresponde al grupo "Sin sección".`
        );
      }
      indicesToUpdate.push(i);
      selectedStudents.push(est);
    }

    if (indicesToUpdate.length !== uniqueIds.length) {
      throw new Error('Uno o más estudiantes seleccionados no existen en el sistema.');
    }

    // Verificación de Lapso Activo, Orden Inverso Obligatorio y Prevención de Cascada en el mismo ciclo
    const cicloActual = getCicloLectivoActual(db);
    const cyclePromotions = extractCyclePromotions(db, cicloActual);
    const warnings: string[] = [];

    const activeLapso = db.lapsosEscolares.find((l) => l.activo);
    if (activeLapso) {
      warnings.push(
        `Hay un lapso escolar activo actualmente ("${activeLapso.nombre}" — ${activeLapso.anioEscolar}). Se recomienda ejecutar la promoción masiva al finalizar o cerrar el lapso vigente.`
      );
    }

    if (origenAno.activo === false) {
      warnings.push(
        `El año escolar de origen (${origenAno.nombreNivel}) se encuentra marcado como inactivo.`
      );
    }

    const origenSecDesc = origenSeccion
      ? `Sección "${origenSeccion.nombreSeccion}"`
      : 'Sin sección asignada';

    const higherPendingYears = [...db.anosEscolares]
      .filter((a) => a.activo !== false && compareAcademicYears(a, origenAno) > 0)
      .sort((a, b) => compareAcademicYears(b, a))
      .filter((a) =>
        db.estudiantes.some(
          (e) => e.estadoAcademico === 'ACTIVO' && e.idAnoActual === a.idAno
        )
      );

    if (higherPendingYears.length > 0) {
      const names = higherPendingYears.map((a) => a.nombreNivel).join(', ');
      warnings.push(
        `Orden inverso recomendado: ${names} aún tiene(n) estudiantes activos sin promover. Inicie siempre desde el último año hacia 1er Año para evitar promociones múltiples en cascada.`
      );
    }

    const origenAlreadyPromoted = cyclePromotions.some(
      (p) =>
        p.anioOrigenId === origenAno.idAno &&
        (p.seccionOrigenId ?? null) === (origenSeccion?.idSeccion ?? null)
    );
    if (origenAlreadyPromoted) {
      warnings.push(
        `El grupo de origen (${origenAno.nombreNivel} — ${origenSecDesc}) ya ejecutó una promoción durante el ciclo ${cicloActual}.`
      );
    }

    if (origenSeccion) {
      const origenAlreadyReceived = cyclePromotions.some(
        (p) =>
          p.anioDestinoId === origenAno.idAno &&
          (p.seccionDestinoId === origenSeccion!.idSeccion || p.seccionDestinoId == null)
      );
      if (origenAlreadyReceived) {
        warnings.push(
          `Riesgo de doble promoción en cascada: ${origenAno.nombreNivel} — ${origenSecDesc} ya recibió alumnos promovidos en este mismo ciclo (${cicloActual}).`
        );
      }
    }

    // Validación por estudiante individual: evitar doble promoción del mismo alumno en el ciclo actual
    const promotedStudentIdsInCycle = new Set<number>();
    for (const p of cyclePromotions) {
      if (Array.isArray(p.estudiantesIds)) {
        for (const id of p.estudiantesIds) {
          promotedStudentIdsInCycle.add(id);
        }
      }
    }
    const alreadyPromotedStudents = selectedStudents.filter((s) =>
      promotedStudentIdsInCycle.has(s.idEstudiante)
    );
    if (alreadyPromotedStudents.length > 0) {
      const previewNames = alreadyPromotedStudents
        .slice(0, 3)
        .map((s) => `${s.apellidos}, ${s.nombres}`)
        .join('; ');
      const extra =
        alreadyPromotedStudents.length > 3
          ? ` y ${alreadyPromotedStudents.length - 3} más`
          : '';
      warnings.push(
        `${alreadyPromotedStudents.length} estudiante(s) seleccionado(s) ya fueron promovidos previamente en el ciclo ${cicloActual} (${previewNames}${extra}). Riesgo de doble promoción.`
      );
    }

    if (!isEgreso && destinoAno && destinoSeccion) {
      if (compareAcademicYears(destinoAno, origenAno) < 0) {
        warnings.push(
          `El año de destino (${destinoAno.nombreNivel}) es inferior al año de origen (${origenAno.nombreNivel}).`
        );
      }

      const destAlreadyReceived = cyclePromotions.some(
        (p) =>
          p.anioDestinoId === destinoAno!.idAno &&
          p.seccionDestinoId === destinoSeccion!.idSeccion
      );
      if (destAlreadyReceived) {
        warnings.push(
          `La sección de destino (${destinoAno.nombreNivel} — Sección "${destinoSeccion.nombreSeccion}") ya recibió alumnos promovidos en este ciclo (${cicloActual}).`
        );
      }

      const destActiveCount = db.estudiantes.filter(
        (e) =>
          e.estadoAcademico === 'ACTIVO' &&
          e.idAnoActual === destinoAno!.idAno &&
          e.idSeccion === destinoSeccion!.idSeccion
      ).length;
      if (destActiveCount > 0) {
        warnings.push(
          `La sección de destino (${destinoAno.nombreNivel} — Sección "${destinoSeccion.nombreSeccion}") aún contiene ${destActiveCount} estudiante(s) activo(s) sin promover.`
        );
      }
    }

    if (warnings.length > 0 && !payload.confirmarDoble) {
      throw new PromotionConfirmationError(warnings);
    }

    const promotedIds: number[] = [];
    for (const idx of indicesToUpdate) {
      const current = db.estudiantes[idx];
      if (isEgreso) {
        db.estudiantes[idx] = {
          ...current,
          idAnoActual: null,
          idSeccion: null,
          estadoAcademico: 'EGRESADO',
        };
      } else {
        db.estudiantes[idx] = {
          ...current,
          idAnoActual: destinoAno!.idAno,
          idSeccion: destinoSeccion!.idSeccion,
          estadoAcademico: 'ACTIVO',
        };
      }
      promotedIds.push(current.idEstudiante);
    }

    const destinoLabel = isEgreso
      ? 'EGRESADO (Culminación de Estudios)'
      : `${destinoAno!.nombreNivel} — Sección "${destinoSeccion!.nombreSeccion}"`;

    const seccionOrigenNombre = origenSeccion
      ? origenSeccion.nombreSeccion
      : 'Sin sección asignada';

    appendAuditLogInMemory(db, {
      idUsuario: authorInfo?.idUsuario ?? null,
      emailOCedula: authorInfo?.emailOCedula ?? null,
      rol: authorInfo?.rol ?? null,
      ipOrigen: authorInfo?.ipOrigen ?? null,
      userAgent: authorInfo?.userAgent ?? null,
      accion: 'PROMOCION_MASIVA_ESTUDIANTES',
      entidad: 'estudiantes',
      idEntidad: String(payload.anioDestinoId),
      detalles: {
        cicloLectivo: cicloActual,
        anioOrigenId: origenAno.idAno,
        anioOrigenNombre: origenAno.nombreNivel,
        seccionOrigenId: origenSeccion ? origenSeccion.idSeccion : null,
        seccionOrigenNombre: origenSeccion ? origenSeccion.nombreSeccion : null,
        anioDestinoId: payload.anioDestinoId,
        seccionDestinoId: destinoSeccion ? destinoSeccion.idSeccion : null,
        destinoLabel,
        promovidosCount: promotedIds.length,
        estudiantesIds: promotedIds,
        confirmarDoble: Boolean(payload.confirmarDoble),
        advertenciasAplicadas: warnings,
      },
    });

    return {
      success: true,
      promovidosCount: promotedIds.length,
      estadoDestino: isEgreso ? 'EGRESADO' : 'ACTIVO',
      destinoLabel,
      estudiantesPromovidos: promotedIds,
      cicloLectivo: cicloActual,
      anioOrigenNombre: origenAno.nombreNivel,
      seccionOrigenNombre,
      advertenciasAplicadas: warnings,
      message: isEgreso
        ? `${promotedIds.length} estudiante(s) de ${origenAno.nombreNivel} (${origenSecDesc}) promovido(s) a estado EGRESADO preservando su historial académico.`
        : `${promotedIds.length} estudiante(s) de ${origenAno.nombreNivel} (${origenSecDesc}) promovido(s) exitosamente a ${destinoLabel}.`,
    };
  });
}

// ---------------------------------------------------------------------------
// 5. ASISTENCIA
// ---------------------------------------------------------------------------
function resolveAttendanceLapso(
  record: RegistroAsistencia,
  lapsoById: Map<number, LapsoEscolar>,
  lapsos: LapsoEscolar[]
): LapsoEscolar | null {
  if (record.lapsoId != null && lapsoById.has(record.lapsoId)) {
    return lapsoById.get(record.lapsoId)!;
  }
  return findLapsoByDate(lapsos, record.fecha);
}

function matchesTargetLapso(
  resolvedLapsoId: number | null | undefined,
  fecha: string,
  targetLapso: LapsoEscolar
): boolean {
  if (resolvedLapsoId != null) {
    return resolvedLapsoId === targetLapso.id;
  }
  return fecha >= targetLapso.fechaInicio && fecha <= targetLapso.fechaFin;
}

export async function getAsistenciaById(idAsistencia: number): Promise<{
  registro: RegistroAsistencia;
  idAno: number | null;
} | null> {
  const db = await readDb();
  const rec = db.asistencia.find((a) => a.idAsistencia === Number(idAsistencia));
  if (!rec) return null;
  const mat = db.materias.find((m) => m.idMateria === rec.idMateria);
  const est = db.estudiantes.find((e) => e.idEstudiante === rec.idEstudiante);
  return {
    registro: rec,
    idAno: mat?.idAno ?? est?.idAnoActual ?? null,
  };
}

export async function getAsistencia(filter: {
  fecha?: string;
  mes?: string;
  startDate?: string;
  endDate?: string;
  estado?: EstadoAsistencia;
  idMateria?: number;
  idMaterias?: number[];
  idEstudiante?: number;
  idRepresentante?: number;
  idSeccion?: number;
  idAno?: number;
  lapsoId?: number;
  allowedAnos?: number[];
  suplenciaRestrictions?: Array<{
    idMateria: number;
    idAno: number;
    idSeccion?: number | null;
    fechaInicio?: string | null;
    fechaFin?: string | null;
  }>;
}): Promise<RegistroAsistencia[]> {
  if (filter.idMaterias && filter.idMaterias.length === 0) {
    return [];
  }
  if (filter.suplenciaRestrictions && filter.suplenciaRestrictions.length === 0) {
    return [];
  }

  const db = await readDb();
  const estMap = new Map(db.estudiantes.map((e) => [e.idEstudiante, e]));
  const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const secMap = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
  const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
  const targetLapso = filter.lapsoId ? lapsoMap.get(Number(filter.lapsoId)) || null : null;
  const idMateriasSet =
    filter.idMaterias && filter.idMaterias.length > 0
      ? new Set(filter.idMaterias.map((id) => Number(id)))
      : null;

  let list = db.asistencia.map((a) => {
    const est = estMap.get(a.idEstudiante);
    const mat = matMap.get(a.idMateria);
    const resolvedAnoId = mat?.idAno ?? est?.idAnoActual ?? null;
    const resolvedLapso = resolveAttendanceLapso(a, lapsoMap, db.lapsosEscolares);
    return {
      ...a,
      lapsoId: resolvedLapso?.id ?? a.lapsoId ?? null,
      lapsoNombre: resolvedLapso?.nombre ?? null,
      numeroLapso: resolvedLapso?.numeroLapso ?? null,
      estudianteCedula: est?.cedula ?? 'N/D',
      estudianteNombres: est?.nombres ?? `Estudiante #${a.idEstudiante}`,
      estudianteApellidos: est?.apellidos ?? '',
      nombreMateria: mat?.nombreMateria ?? `Materia eliminada (#${a.idMateria})`,
      nombreNivel: resolvedAnoId != null ? anoMap.get(resolvedAnoId) : undefined,
      nombreSeccion: est?.idSeccion ? secMap.get(est.idSeccion) || null : null,
      idRepresentante: est?.idRepresentante,
      _estIdAno: resolvedAnoId,
      _estIdSeccion: est?.idSeccion ?? null,
    };
  });

  if (filter.allowedAnos !== undefined) {
    const allowedSet = new Set(filter.allowedAnos.map(Number));
    list = list.filter((a) => a._estIdAno != null && allowedSet.has(a._estIdAno));
  }
  if (filter.suplenciaRestrictions) {
    list = list.filter((a) =>
      filter.suplenciaRestrictions!.some((sup) => {
        if (sup.idMateria !== a.idMateria || sup.idAno !== a._estIdAno) return false;
        if (sup.idSeccion != null && sup.idSeccion !== a._estIdSeccion) return false;
        if (sup.fechaInicio && a.fecha < sup.fechaInicio) return false;
        if (sup.fechaFin && a.fecha > sup.fechaFin) return false;
        return true;
      })
    );
  }
  if (filter.lapsoId) {
    if (!targetLapso) {
      return [];
    }
    list = list.filter((a) => matchesTargetLapso(a.lapsoId, a.fecha, targetLapso));
  }

  if (filter.fecha) {
    list = list.filter((a) => a.fecha === filter.fecha);
  } else if (filter.mes) {
    list = list.filter((a) => a.fecha.startsWith(filter.mes!));
  } else {
    if (filter.startDate) list = list.filter((a) => a.fecha >= filter.startDate!);
    if (filter.endDate) list = list.filter((a) => a.fecha <= filter.endDate!);
  }
  if (filter.estado) list = list.filter((a) => a.estado === filter.estado);
  if (filter.idMateria) list = list.filter((a) => a.idMateria === Number(filter.idMateria));
  if (idMateriasSet) list = list.filter((a) => idMateriasSet.has(a.idMateria));
  if (filter.idEstudiante) list = list.filter((a) => a.idEstudiante === Number(filter.idEstudiante));
  if (filter.idRepresentante) list = list.filter((a) => a.idRepresentante === Number(filter.idRepresentante));
  if (filter.idSeccion) list = list.filter((a) => a._estIdSeccion === Number(filter.idSeccion));
  if (filter.idAno) list = list.filter((a) => a._estIdAno === Number(filter.idAno));

  return list
    .sort((a, b) => {
      if (!filter.fecha && a.fecha !== b.fecha) {
        return b.fecha.localeCompare(a.fecha);
      }
      return numericCedulaValue(a.estudianteCedula || '') - numericCedulaValue(b.estudianteCedula || '');
    })
    .map(({ _estIdAno: _1, _estIdSeccion: _2, ...rest }) => rest);
}

/**
 * Consulta paginada en servidor con soporte de índices en memoria por fecha/fechaModificacion,
 * filtros granulares (fecha, mes, startDate/endDate, lapsoId, estado, búsqueda) y desglose por lapsos.
 */
export async function getAsistenciaPaginated(filter: {
  page?: number;
  limit?: number;
  fecha?: string;
  mes?: string;
  startDate?: string;
  endDate?: string;
  estado?: EstadoAsistencia;
  idMateria?: number;
  idEstudiante?: number;
  idSeccion?: number;
  idAno?: number;
  lapsoId?: number;
  search?: string;
  allowedAnos?: number[];
}): Promise<PaginatedResponse<RegistroAsistencia>> {
  const db = await readDb();
  const page = Math.max(1, Number(filter.page) || 1);
  const limit = Math.min(Math.max(1, Number(filter.limit) || 25), 500);
  const offset = (page - 1) * limit;
  const allowedSet =
    filter.allowedAnos !== undefined ? new Set(filter.allowedAnos.map(Number)) : null;

  const estMap = new Map(db.estudiantes.map((e) => [e.idEstudiante, e]));
  const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const secMap = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
  const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
  const targetLapso = filter.lapsoId ? lapsoMap.get(Number(filter.lapsoId)) || null : null;

  const searchLower = filter.search ? filter.search.trim().toLowerCase() : '';

  const sortedLapsos = [...db.lapsosEscolares].sort((a, b) => a.numeroLapso - b.numeroLapso);
  const breakdownAcc = new Map<
    number,
    {
      lapso: LapsoEscolar;
      total: number;
      presentes: number;
      tardes: number;
      ausentes: number;
      justificadosYReposos: number;
    }
  >();
  for (const lapso of sortedLapsos) {
    breakdownAcc.set(lapso.id, {
      lapso,
      total: 0,
      presentes: 0,
      tardes: 0,
      ausentes: 0,
      justificadosYReposos: 0,
    });
  }

  // Filtrado en un solo recorrido calculando desglose por lapsos y totales filtrados
  const matchedRaw: RegistroAsistencia[] = [];
  let presentes = 0;
  let tardes = 0;
  let ausentes = 0;
  let justificadosYReposos = 0;

  for (const a of db.asistencia) {
    if (filter.estado && a.estado !== filter.estado) continue;
    if (filter.idMateria && a.idMateria !== Number(filter.idMateria)) continue;
    if (filter.idEstudiante && a.idEstudiante !== Number(filter.idEstudiante)) continue;

    const est = estMap.get(a.idEstudiante);
    const mat = matMap.get(a.idMateria);
    const resolvedAnoId = mat?.idAno ?? est?.idAnoActual ?? null;

    if (allowedSet && (resolvedAnoId == null || !allowedSet.has(resolvedAnoId))) continue;
    if (filter.idSeccion && est?.idSeccion !== Number(filter.idSeccion)) continue;
    if (filter.idAno && resolvedAnoId !== Number(filter.idAno)) continue;

    if (searchLower) {
      const fullName = `${est?.nombres || ''} ${est?.apellidos || ''}`.toLowerCase();
      const reverseName = `${est?.apellidos || ''}, ${est?.nombres || ''}`.toLowerCase();
      const cedula = (est?.cedula || '').toLowerCase();
      const motivo = (a.motivoJustificacion || '').toLowerCase();
      const numJust = (a.numeroJustificante || '').toLowerCase();
      if (
        !fullName.includes(searchLower) &&
        !reverseName.includes(searchLower) &&
        !cedula.includes(searchLower) &&
        !motivo.includes(searchLower) &&
        !numJust.includes(searchLower)
      ) {
        continue;
      }
    }

    const resolvedLapso = resolveAttendanceLapso(a, lapsoMap, db.lapsosEscolares);
    if (resolvedLapso && breakdownAcc.has(resolvedLapso.id)) {
      const b = breakdownAcc.get(resolvedLapso.id)!;
      b.total++;
      if (a.estado === 'Presente') b.presentes++;
      else if (a.estado === 'Tarde') b.tardes++;
      else if (a.estado === 'Ausente') b.ausentes++;
      else if (a.estado === 'Justificado' || a.estado === 'Reposo Médico') b.justificadosYReposos++;
    }

    // Aplicar filtro de lapso y/o fecha sobre matchedRaw
    if (filter.lapsoId) {
      if (!targetLapso) continue;
      if (!matchesTargetLapso(resolvedLapso?.id ?? a.lapsoId, a.fecha, targetLapso)) continue;
    }

    if (filter.fecha) {
      if (a.fecha !== filter.fecha) continue;
    } else if (filter.mes) {
      if (!a.fecha.startsWith(filter.mes)) continue;
    } else {
      if (filter.startDate && a.fecha < filter.startDate) continue;
      if (filter.endDate && a.fecha > filter.endDate) continue;
    }

    if (a.estado === 'Presente') presentes++;
    else if (a.estado === 'Tarde') tardes++;
    else if (a.estado === 'Ausente') ausentes++;
    else if (a.estado === 'Justificado' || a.estado === 'Reposo Médico') justificadosYReposos++;

    matchedRaw.push(a);
  }

  // Ordenar por fecha / fechaModificacion descendente (más reciente primero)
  matchedRaw.sort((a, b) => {
    if (a.fecha !== b.fecha) return b.fecha.localeCompare(a.fecha);
    const modA = a.fechaModificacion || '';
    const modB = b.fechaModificacion || '';
    if (modA !== modB) return modB.localeCompare(modA);
    return b.idAsistencia - a.idAsistencia;
  });

  const totalCount = matchedRaw.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));

  // LIMIT & OFFSET únicamente sobre el bloque solicitado
  const pageSlice = matchedRaw.slice(offset, offset + limit).map((a) => {
    const est = estMap.get(a.idEstudiante);
    const mat = matMap.get(a.idMateria);
    const resolvedAnoId = mat?.idAno ?? est?.idAnoActual ?? null;
    const resolvedLapso = resolveAttendanceLapso(a, lapsoMap, db.lapsosEscolares);
    return {
      ...a,
      lapsoId: resolvedLapso?.id ?? a.lapsoId ?? null,
      lapsoNombre: resolvedLapso?.nombre ?? null,
      numeroLapso: resolvedLapso?.numeroLapso ?? null,
      estudianteCedula: est?.cedula ?? 'N/D',
      estudianteNombres: est?.nombres ?? `Estudiante #${a.idEstudiante}`,
      estudianteApellidos: est?.apellidos ?? '',
      nombreMateria: mat?.nombreMateria ?? `Materia eliminada (#${a.idMateria})`,
      nombreNivel: resolvedAnoId != null ? anoMap.get(resolvedAnoId) : undefined,
      nombreSeccion: est?.idSeccion ? secMap.get(est.idSeccion) || null : null,
      idRepresentante: est?.idRepresentante,
    };
  });

  const lapsoBreakdown: LapsoBreakdownStats[] = Array.from(breakdownAcc.values()).map(
    ({ lapso, total, presentes: p, tardes: t, ausentes: au, justificadosYReposos: jr }) => {
      const bizDays = countBusinessDaysInRange(
        lapso.fechaInicio,
        lapso.fechaFin,
        db.diasNoLaborables
      );
      return {
        lapsoId: lapso.id,
        nombre: lapso.nombre,
        numeroLapso: lapso.numeroLapso,
        fechaInicio: lapso.fechaInicio,
        fechaFin: lapso.fechaFin,
        anioEscolar: lapso.anioEscolar,
        activo: lapso.activo,
        total,
        presentes: p,
        tardes: t,
        ausentes: au,
        justificadosYReposos: jr,
        porcentajeAsistencia: total > 0 ? Math.round(((p + t + jr) / total) * 100) : 0,
        diasHabiles: bizDays.diasHabiles,
        diasNoLaborablesExcluidos: bizDays.diasNoLaborablesExcluidos,
      };
    }
  );

  // Calcular días hábiles del periodo filtrado excluyendo fines de semana y días no laborables
  let summaryRangeStart: string | null = null;
  let summaryRangeEnd: string | null = null;
  if (filter.fecha) {
    summaryRangeStart = filter.fecha;
    summaryRangeEnd = filter.fecha;
  } else if (filter.mes) {
    const [y, m] = filter.mes.split('-').map(Number);
    if (y && m) {
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      summaryRangeStart = `${filter.mes}-01`;
      summaryRangeEnd = `${filter.mes}-${String(lastDay).padStart(2, '0')}`;
    }
  } else if (filter.startDate && filter.endDate) {
    summaryRangeStart = filter.startDate;
    summaryRangeEnd = filter.endDate;
  } else if (targetLapso) {
    summaryRangeStart = targetLapso.fechaInicio;
    summaryRangeEnd = targetLapso.fechaFin;
  }

  let summaryBizDays: { diasHabiles: number; diasNoLaborablesExcluidos: number };
  if (summaryRangeStart && summaryRangeEnd) {
    summaryBizDays = countBusinessDaysInRange(
      summaryRangeStart,
      summaryRangeEnd,
      db.diasNoLaborables
    );
  } else {
    summaryBizDays = lapsoBreakdown.reduce(
      (acc, item) => ({
        diasHabiles: acc.diasHabiles + (item.diasHabiles || 0),
        diasNoLaborablesExcluidos:
          acc.diasNoLaborablesExcluidos + (item.diasNoLaborablesExcluidos || 0),
      }),
      { diasHabiles: 0, diasNoLaborablesExcluidos: 0 }
    );
  }

  return {
    data: pageSlice,
    pagination: {
      page,
      limit,
      totalCount,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
    summary: {
      total: totalCount,
      presentes,
      tardes,
      ausentes,
      justificadosYReposos,
      porcentajeAsistencia:
        totalCount > 0
          ? Math.round(((presentes + tardes + justificadosYReposos) / totalCount) * 100)
          : 0,
      diasHabiles: summaryBizDays.diasHabiles,
      diasNoLaborablesExcluidos: summaryBizDays.diasNoLaborablesExcluidos,
    },
    lapsoBreakdown,
    lapsoFiltro: targetLapso,
  };
}

export type AttendanceNotificationFormatter = (params: {
  estudianteNombreCompleto: string;
  nombreMateria: string;
  estado: string;
  fecha: string;
  horaEntrada: string;
  motivoJustificacion?: string | null;
}) => { title: string; body: string };

export interface RegistrarAsistenciaBatchResult {
  records: RegistroAsistencia[];
  changedRecords: RegistroAsistencia[];
  updatedCount: number;
  skippedCount: number;
  skippedStudents: Array<{
    idEstudiante: number;
    nombreCompleto: string;
    estadoActual: EstadoAsistencia;
  }>;
  telegramSummary?: {
    institutionId: string;
    institutionName: string;
    nombreInstitucion: string;
    nombreNivel: string;
    secciones: string[];
    nombreMateria: string;
    docenteNombre: string;
    esSuplencia: boolean;
  };
}

export async function registrarAsistenciaBatch(
  idMateria: number,
  fecha: string,
  records: Array<{ idEstudiante: number; estado: EstadoAsistencia; horaEntrada?: string }>,
  options?: {
    actorId?: number;
    actorNombre?: string;
    actorRol?: RolUsuario;
    suplenciaInfo?: {
      idSuplencia: number;
      idSuplente: number;
      suplenteNombre: string;
      idDocenteTitular: number;
      docenteTitularNombre: string;
      motivo?: string | null;
    } | null;
    auditAuthor?: {
      idUsuario?: number | null;
      emailOCedula?: string | null;
      rol?: string | null;
      ipOrigen?: string | null;
      userAgent?: string | null;
    };
    buildNotification?: AttendanceNotificationFormatter;
  }
): Promise<RegistrarAsistenciaBatchResult> {
  return withWriteLock((db) => {
    const todayStr = getLocalTodayDateString();
    if (fecha > todayStr) {
      throw new Error(
        `No se puede registrar asistencia para una fecha futura (${fecha}). La fecha máxima permitida hoy es ${todayStr}.`
      );
    }

    const activeLapso = getActiveLapsoInMemory(db);
    if (!activeLapso) {
      throw new NoActiveLapsoError(NO_ACTIVE_LAPSO_ATTENDANCE_ERROR);
    }

    const matchedLapso = findLapsoByDate(db.lapsosEscolares, fecha);
    if (matchedLapso && !matchedLapso.activo) {
      throw new Error(
        `No se puede registrar asistencia en un período cerrado o inactivo (${matchedLapso.nombre}: ${matchedLapso.fechaInicio} al ${matchedLapso.fechaFin}).`
      );
    }
    if (fecha < activeLapso.fechaInicio || fecha > activeLapso.fechaFin) {
      throw new Error(
        `La fecha ${fecha} está fuera del rango vigente del ${activeLapso.nombre} (${activeLapso.fechaInicio} al ${activeLapso.fechaFin}).`
      );
    }

    const holidayCheck = evaluateDiaNoLaborable(db.diasNoLaborables, fecha);
    if (holidayCheck.esNoLaborable) {
      throw new Error(`Sin actividades escolares: ${holidayCheck.motivo}`);
    }

    const now = new Date();
    const serverTime = getLocalNowTimeHHMMSS();
    const nowIso = now.toISOString();
    const results: RegistroAsistencia[] = [];
    const changedRecords: RegistroAsistencia[] = [];
    const skippedStudents: RegistrarAsistenciaBatchResult['skippedStudents'] = [];
    let updatedCount = 0;
    let skippedCount = 0;

    const estMap = new Map(db.estudiantes.map((e) => [e.idEstudiante, e]));
    const canJustify =
      options?.actorRol === 'director' ||
      options?.actorRol === 'coordinador' ||
      options?.actorRol === 'coordinador_seccional';
    const isTeacherRole =
      options?.actorRol === 'docente' || options?.actorRol === 'docente_suplente';
    const lapsoId = matchedLapso ? matchedLapso.id : activeLapso.id;
    let nextAsistenciaId = nextNumericId(db.asistencia, (a) => a.idAsistencia);

    for (const r of records) {
      const rawHora = String(r.horaEntrada || '').trim();
      const hora = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(rawHora)
        ? rawHora.length === 5
          ? `${rawHora}:00`
          : rawHora
        : serverTime;
      const existingIdx = db.asistencia.findIndex(
        (a) =>
          a.idEstudiante === Number(r.idEstudiante) &&
          a.idMateria === Number(idMateria) &&
          a.fecha === fecha
      );

      const isSpecialStatus = r.estado === 'Justificado' || r.estado === 'Reposo Médico';

      if (existingIdx !== -1) {
        const existing = db.asistencia[existingIdx];
        const hasCoordinationLockRole =
          existing.modificadoPorRol === 'director' ||
          existing.modificadoPorRol === 'coordinador' ||
          existing.modificadoPorRol === 'coordinador_seccional';
        const isLockedByCoordination =
          existing.estado === 'Reposo Médico' ||
          (existing.estado === 'Justificado' &&
            (hasCoordinationLockRole ||
              Boolean(existing.numeroJustificante) ||
              Boolean(existing.fechaRecepcionDocumento) ||
              Boolean(existing.motivoJustificacion)));

        // Un docente (titular o suplente) no puede sobrescribir un Reposo Médico ni un Justificado validado por Coordinación
        if (isTeacherRole && isLockedByCoordination) {
          results.push(existing);
          if (r.estado !== existing.estado) {
            skippedCount++;
            const est = estMap.get(existing.idEstudiante);
            skippedStudents.push({
              idEstudiante: existing.idEstudiante,
              nombreCompleto: est
                ? `${est.nombres} ${est.apellidos}`.trim()
                : `Estudiante #${existing.idEstudiante}`,
              estadoActual: existing.estado,
            });
          }
          continue;
        }

        const clearingSpecialLeave =
          canJustify && isLockedByCoordination && !isSpecialStatus;
        const clearingSelfJustified =
          isTeacherRole && !isLockedByCoordination && existing.estado === 'Justificado' && !isSpecialStatus;
        const shouldStampModifier =
          clearingSpecialLeave ||
          (isSpecialStatus && existing.estado !== r.estado && (canJustify || isTeacherRole));

        db.asistencia[existingIdx] = {
          ...existing,
          lapsoId,
          estado: r.estado,
          horaEntrada: hora,
          ...(clearingSpecialLeave
            ? {
                motivoJustificacion: null,
                numeroJustificante: null,
                fechaRecepcionDocumento: null,
              }
            : {}),
          ...(clearingSelfJustified
            ? {
                modificadoPorId: null,
                modificadoPorNombre: null,
                modificadoPorRol: null,
                fechaModificacion: null,
              }
            : {}),
          ...(shouldStampModifier
            ? {
                modificadoPorId: options?.actorId ?? null,
                modificadoPorNombre: options?.actorNombre ?? null,
                modificadoPorRol: options?.actorRol ?? null,
                fechaModificacion: nowIso,
              }
            : {}),
        };
        results.push(db.asistencia[existingIdx]);
        changedRecords.push(db.asistencia[existingIdx]);
        updatedCount++;
      } else {
        const shouldStampModifier = isSpecialStatus && (canJustify || isTeacherRole);
        const created: RegistroAsistencia = {
          idAsistencia: nextAsistenciaId++,
          idEstudiante: Number(r.idEstudiante),
          idMateria: Number(idMateria),
          lapsoId,
          fecha,
          horaEntrada: hora,
          estado: r.estado,
          ...(shouldStampModifier
            ? {
                modificadoPorId: options?.actorId ?? null,
                modificadoPorNombre: options?.actorNombre ?? null,
                modificadoPorRol: options?.actorRol ?? null,
                fechaModificacion: nowIso,
              }
            : {}),
        };
        db.asistencia.push(created);
        results.push(created);
        changedRecords.push(created);
        updatedCount++;
      }
    }

    // Consolidar bitácora de auditoría dentro de la misma transacción atómica
    if (options?.auditAuthor) {
      const resumenEstados = changedRecords.reduce<Record<string, number>>((acc, item) => {
        acc[item.estado] = (acc[item.estado] || 0) + 1;
        return acc;
      }, {});

      appendAuditLogInMemory(db, {
        ...options.auditAuthor,
        accion: options.suplenciaInfo ? 'ASISTENCIA_REGISTRADA_SUPLENCIA' : 'ASISTENCIA_REGISTRADA_BATCH',
        entidad: 'asistencia',
        idEntidad: idMateria,
        detalles: {
          idMateria,
          fecha,
          totalEstudiantes: records.length,
          actualizados: updatedCount,
          omitidosBloqueoCoordinacion: skippedCount,
          resumenEstados,
          responsableId: options.actorId ?? null,
          responsableNombre: options.actorNombre || 'Sistema',
          responsableRol: options.actorRol ?? null,
          ...(options.suplenciaInfo
            ? {
                esSuplencia: true,
                idSuplencia: options.suplenciaInfo.idSuplencia,
                idSuplente: options.suplenciaInfo.idSuplente,
                suplenteNombre: options.suplenciaInfo.suplenteNombre,
                idDocenteTitular: options.suplenciaInfo.idDocenteTitular,
                docenteTitularNombre: options.suplenciaInfo.docenteTitularNombre,
                motivoSuplencia: options.suplenciaInfo.motivo ?? null,
              }
            : {}),
        },
      });
    }

    // Consolidar bandeja persistente de representantes dentro de la misma transacción atómica (solo registros efectivamente actualizados/creados)
    if (options?.buildNotification && changedRecords.length > 0) {
      const mat = db.materias.find((m) => m.idMateria === Number(idMateria));
      const nombreMateria = mat?.nombreMateria || 'Asignatura';
      const activeRepIds = new Set(
        db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
      );

      const inboxItems: Array<{
        idRepresentante: number;
        tipo: TipoNotificacionRepresentante;
        titulo: string;
        mensaje: string;
        fechaEvento: string;
        horaEvento: string;
        metadata?: NotificacionRepresentante['metadata'];
      }> = [];

      for (const rec of changedRecords) {
        const est = estMap.get(Number(rec.idEstudiante));
        if (!est || !activeRepIds.has(est.idRepresentante)) continue;
        const estudianteNombre = `${est.nombres} ${est.apellidos}`.trim();
        const { title, body } = options.buildNotification({
          estudianteNombreCompleto: estudianteNombre,
          nombreMateria,
          estado: rec.estado,
          fecha,
          horaEntrada: rec.horaEntrada || '',
          motivoJustificacion: rec.motivoJustificacion ?? null,
        });
        inboxItems.push({
          idRepresentante: est.idRepresentante,
          tipo:
            rec.estado === 'Justificado' || rec.estado === 'Reposo Médico'
              ? 'justificacion'
              : 'asistencia',
          titulo: title,
          mensaje: body,
          fechaEvento: fecha,
          horaEvento: (rec.horaEntrada || '').slice(0, 5) || getLocalNowTimeHHMM(),
          metadata: {
            idEstudiante: est.idEstudiante,
            estudianteNombre,
            idMateria: Number(idMateria),
            nombreMateria,
            estado: rec.estado as EstadoAsistencia,
          },
        });
      }

      if (inboxItems.length > 0) {
        appendNotificacionesBatchInMemory(db, inboxItems);
      }
    }

    const matForSummary = db.materias.find((m) => m.idMateria === Number(idMateria));
    const anoForSummary = matForSummary
      ? db.anosEscolares.find((a) => a.idAno === matForSummary.idAno)
      : undefined;
    const secMapForSummary = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
    const seccionesSet = new Set<string>();
    for (const rec of changedRecords) {
      const est = estMap.get(Number(rec.idEstudiante));
      if (est?.idSeccion) {
        const secName = secMapForSummary.get(est.idSeccion);
        if (secName) seccionesSet.add(secName);
      }
    }
    const identity = resolveInstitutionIdentityInDb(db);

    return {
      records: results,
      changedRecords,
      updatedCount,
      skippedCount,
      skippedStudents,
      telegramSummary: {
        institutionId: identity.institutionId,
        institutionName: identity.institutionName,
        nombreInstitucion: identity.institutionName,
        nombreNivel: anoForSummary?.nombreNivel || 'Año Escolar',
        secciones: Array.from(seccionesSet).sort((a, b) => a.localeCompare(b)),
        nombreMateria: matForSummary?.nombreMateria || 'Asignatura',
        docenteNombre: options?.actorNombre || 'Docente',
        esSuplencia: Boolean(options?.suplenciaInfo),
      },
    };
  });
}

export async function updateAsistenciaJustificacion(
  idAsistencia: number,
  data: {
    estado: EstadoAsistencia;
    motivoJustificacion: string;
    numeroJustificante?: string | null;
    fechaRecepcionDocumento?: string | null;
  },
  actor: {
    id: number;
    nombre: string;
    rol: RolUsuario;
  },
  options?: {
    auditAuthor?: {
      idUsuario?: number | null;
      emailOCedula?: string | null;
      rol?: string | null;
      ipOrigen?: string | null;
      userAgent?: string | null;
    };
    buildNotification?: AttendanceNotificationFormatter;
  }
): Promise<{ registro: RegistroAsistencia; previousEstado: EstadoAsistencia } | null> {
  return withWriteLock((db) => {
    if (!getActiveLapsoInMemory(db)) {
      throw new NoActiveLapsoError(NO_ACTIVE_LAPSO_ATTENDANCE_ERROR);
    }

    const idx = db.asistencia.findIndex((a) => a.idAsistencia === Number(idAsistencia));
    if (idx === -1) return null;

    const current = db.asistencia[idx];
    const previousEstado = current.estado;
    const matchedLapso = findLapsoByDate(db.lapsosEscolares, current.fecha);

    const updatedRecord: RegistroAsistencia = {
      ...current,
      lapsoId: matchedLapso ? matchedLapso.id : current.lapsoId ?? null,
      estado: data.estado,
      motivoJustificacion: data.motivoJustificacion.trim(),
      numeroJustificante: data.numeroJustificante?.trim() ? data.numeroJustificante.trim() : null,
      fechaRecepcionDocumento: data.fechaRecepcionDocumento?.trim()
        ? data.fechaRecepcionDocumento.trim()
        : getLocalTodayDateString(),
      modificadoPorId: actor.id,
      modificadoPorNombre: actor.nombre,
      modificadoPorRol: actor.rol,
      fechaModificacion: new Date().toISOString(),
    };

    db.asistencia[idx] = updatedRecord;

    const est = db.estudiantes.find((e) => e.idEstudiante === updatedRecord.idEstudiante);
    const mat = db.materias.find((m) => m.idMateria === updatedRecord.idMateria);
    const ano = mat ? db.anosEscolares.find((a) => a.idAno === mat.idAno) : undefined;
    const sec = est?.idSeccion ? db.secciones.find((s) => s.idSeccion === est.idSeccion) : undefined;

    const enriched: RegistroAsistencia = {
      ...updatedRecord,
      lapsoNombre: matchedLapso?.nombre ?? null,
      numeroLapso: matchedLapso?.numeroLapso ?? null,
      estudianteCedula: est?.cedula,
      estudianteNombres: est?.nombres,
      estudianteApellidos: est?.apellidos,
      nombreMateria: mat?.nombreMateria,
      nombreNivel: ano?.nombreNivel,
      nombreSeccion: sec?.nombreSeccion || null,
      idRepresentante: est?.idRepresentante,
    };

    if (options?.auditAuthor) {
      appendAuditLogInMemory(db, {
        ...options.auditAuthor,
        accion: 'ASISTENCIA_JUSTIFICACION_MODIFICADA',
        entidad: 'asistencia',
        idEntidad: idAsistencia,
        detalles: {
          idAsistencia,
          idEstudiante: enriched.idEstudiante,
          estudiante: `${enriched.estudianteApellidos || ''}, ${enriched.estudianteNombres || ''}`.trim(),
          fechaClase: enriched.fecha,
          materia: enriched.nombreMateria,
          estadoAnterior: previousEstado,
          estadoNuevo: enriched.estado,
          motivoJustificacion: enriched.motivoJustificacion,
          numeroJustificante: enriched.numeroJustificante,
          fechaRecepcionDocumento: enriched.fechaRecepcionDocumento,
          coordinadorResponsable: actor.nombre,
          rolResponsable: actor.rol,
        },
      });
    }

    if (options?.buildNotification && est) {
      const rep = db.representantes.find(
        (r) => r.idRepresentante === est.idRepresentante && r.activo !== false
      );
      if (rep) {
        const estudianteNombre = `${est.nombres} ${est.apellidos}`.trim();
        const nombreMateria = mat?.nombreMateria || 'Asignatura';
        const { title, body } = options.buildNotification({
          estudianteNombreCompleto: estudianteNombre,
          nombreMateria,
          estado: updatedRecord.estado,
          fecha: updatedRecord.fecha,
          horaEntrada: updatedRecord.horaEntrada || '',
          motivoJustificacion: updatedRecord.motivoJustificacion,
        });
        appendNotificacionesBatchInMemory(db, [
          {
            idRepresentante: rep.idRepresentante,
            tipo: 'justificacion',
            titulo: title,
            mensaje: body,
            fechaEvento: updatedRecord.fecha,
            horaEvento: (updatedRecord.horaEntrada || '').slice(0, 5) || getLocalNowTimeHHMM(),
            metadata: {
              idEstudiante: est.idEstudiante,
              estudianteNombre,
              idMateria: updatedRecord.idMateria,
              nombreMateria,
              estado: updatedRecord.estado,
            },
          },
        ]);
      }
    }

    return {
      previousEstado,
      registro: enriched,
    };
  });
}

// ---------------------------------------------------------------------------
// 6. HORARIOS ESCOLARES & SISTEMA ANTICONFLICTOS
// ---------------------------------------------------------------------------
export async function getHorarioById(idHorario: number): Promise<Horario | null> {
  const db = await readDb();
  return db.horarios.find((h) => h.idHorario === Number(idHorario)) || null;
}

export async function getHorarios(filter?: {
  idAno?: number;
  idSeccion?: number;
  diaSemana?: string;
  idMateria?: number;
  idDocente?: number;
  allowedAnos?: number[];
  idSuplenteScope?: number;
  fechaSuplencia?: string;
}): Promise<Horario[]> {
  const db = await readDb();
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const secMap = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
  const matMap = new Map(db.materias.map((m) => [m.idMateria, m.nombreMateria]));
  const userMap = new Map(db.users.map((u) => [u.id, u]));
  const assignments = await getDocenteMaterias();

  let activeSups: Array<{
    sup: SuplenciaDocente;
    scope: ReturnType<typeof resolveSuplenciaScopeInDb>;
  }> = [];
  if (filter?.idSuplenteScope) {
    const suplenteUser = db.users.find((u) => u.id === Number(filter.idSuplenteScope));
    if (!suplenteUser || suplenteUser.activo === false || suplenteUser.rol !== 'docente_suplente') {
      return [];
    }
    const rawSups = db.suplenciasDocentes.filter(
      (s) => s.idSuplente === Number(filter.idSuplenteScope) && isSuplenciaVigente(s, filter.fechaSuplencia)
    );
    if (rawSups.length === 0) {
      return [];
    }
    activeSups = rawSups.map((sup) => ({ sup, scope: resolveSuplenciaScopeInDb(sup, db) }));
  }

  let list: Horario[] = db.horarios.map((h) => {
    const assigns = assignments.filter((a) => a.idMateria === h.idMateria);
    const uniqueAssigns: typeof assigns = [];
    const seenDocentes = new Set<number>();
    for (const a of assigns) {
      if (a.idUsuario && !seenDocentes.has(a.idUsuario)) {
        seenDocentes.add(a.idUsuario);
        uniqueAssigns.push(a);
      }
    }
    const primaryAssign = uniqueAssigns[0];
    const docentesIds = uniqueAssigns.map((a) => a.idUsuario);
    const joinedDocenteNames = uniqueAssigns
      .map((a) => `${a.usuarioNombre || ''} ${a.usuarioApellidos || ''}`.trim())
      .filter(Boolean)
      .join(' / ');

    const matchedEntry =
      filter?.idSuplenteScope
        ? activeSups.find(
            ({ sup, scope }) =>
              scope.materiaIds.includes(h.idMateria) &&
              scope.anoIds.includes(h.idAno) &&
              (sup.idSeccion == null || sup.idSeccion === h.idSeccion)
          )
        : undefined;
    const matchedSup = matchedEntry?.sup;
    const titularUser = matchedSup ? userMap.get(matchedSup.idDocenteTitular) : undefined;
    const titularNombreCompleto = titularUser
      ? `${titularUser.nombre} ${titularUser.apellidos}`
      : joinedDocenteNames || 'Sin asignar';

    return {
      ...h,
      nombreNivel: anoMap.get(h.idAno),
      nombreSeccion: secMap.get(h.idSeccion),
      nombreMateria: matMap.get(h.idMateria),
      idDocente: primaryAssign?.idUsuario || null,
      docentesIds,
      docenteNombre: primaryAssign?.usuarioNombre || 'Sin asignar',
      docenteApellidos: primaryAssign?.usuarioApellidos || '',
      nombreDocente: joinedDocenteNames || 'Sin asignar',
      ...(matchedSup
        ? {
            esSuplencia: true,
            idSuplencia: matchedSup.idSuplencia,
            docenteTitularNombre: titularNombreCompleto,
            motivoSuplencia: matchedSup.motivo ?? null,
          }
        : {}),
    };
  });

  if (filter?.idSuplenteScope) {
    list = list.filter((h) => h.esSuplencia === true);
  }
  if (filter?.allowedAnos !== undefined) {
    const allowedSet = new Set(filter.allowedAnos.map(Number));
    list = list.filter((h) => allowedSet.has(h.idAno));
  }
  if (filter?.idAno) list = list.filter((h) => h.idAno === Number(filter.idAno));
  if (filter?.idSeccion) list = list.filter((h) => h.idSeccion === Number(filter.idSeccion));
  if (filter?.diaSemana) list = list.filter((h) => h.diaSemana === filter.diaSemana);
  if (filter?.idMateria) list = list.filter((h) => h.idMateria === Number(filter.idMateria));
  if (filter?.idDocente) {
    const targetDocId = Number(filter.idDocente);
    list = list.filter(
      (h) => h.idDocente === targetDocId || (h.docentesIds?.includes(targetDocId) ?? false)
    );
  }

  return list.sort((a, b) => a.idAno - b.idAno || a.idSeccion - b.idSeccion || a.horaInicio.localeCompare(b.horaInicio));
}

function getCaracasCurrentWeekDatesByDay(): Record<string, string> {
  const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];
  const todayYmd = getLocalTodayDateString();
  const baseDate = new Date(`${todayYmd}T12:00:00Z`);
  const dow = baseDate.getUTCDay(); // 0=Dom, 1=Lun .. 6=Sab
  const mondayOffset = dow === 6 ? 2 : dow === 0 ? 1 : 1 - dow;
  const monday = new Date(baseDate.getTime());
  monday.setUTCDate(monday.getUTCDate() + mondayOffset);

  const map: Record<string, string> = {};
  for (let i = 0; i < DIAS.length; i++) {
    const d = new Date(monday.getTime());
    d.setUTCDate(monday.getUTCDate() + i);
    map[DIAS[i]] = d.toISOString().slice(0, 10);
  }
  return map;
}

function minutesToHHMM(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMinutes)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function detectHorarioConflictInDb(
  db: DatabaseState,
  data: {
    idHorario?: number;
    idAno: number;
    idSeccion: number;
    idMateria: number;
    diaSemana: string;
    horaInicio: string;
    horaFin: string;
    aula?: string | null;
  }
): ConflictoHorarioResult {
  const conflicts: ConflictoHorarioItem[] = [];
  const { idHorario, idAno, idSeccion, idMateria, diaSemana, horaInicio, horaFin } = data;

  const activeRecesos = db.recesosInstitucionales
    .filter((r) => r.activo)
    .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
  for (const receso of activeRecesos) {
    if (timeOverlaps(horaInicio, horaFin, receso.horaInicio, receso.horaFin)) {
      conflicts.push({
        type: 'receso',
        message: `El bloque (${horaInicio} - ${horaFin}) coincide con el ${receso.nombre} institucional (${receso.horaInicio} - ${receso.horaFin}).`,
        details: { horarioExistente: `${receso.horaInicio} - ${receso.horaFin}` },
      });
    }
  }

  const activeEntradas = db.entradasInstitucionales
    .filter((e) => e.activo)
    .sort((a, b) => a.horaEntrada.localeCompare(b.horaEntrada));
  for (const entrada of activeEntradas) {
    const entradaIdAno =
      entrada.idAno != null && Number(entrada.idAno) > 0 ? Number(entrada.idAno) : null;
    if (entradaIdAno && entradaIdAno !== Number(idAno)) continue;
    if (timeToMinutes(horaInicio) < timeToMinutes(entrada.horaEntrada)) {
      conflicts.push({
        type: 'entrada',
        message: `El bloque (${horaInicio} - ${horaFin}) inicia antes de la ${entrada.nombre} (${entrada.horaEntrada}).`,
        details: { horarioExistente: `Entrada: ${entrada.horaEntrada}` },
      });
    }
  }

  const activeSalidas = db.salidasInstitucionales
    .filter((s) => s.activo)
    .sort((a, b) => a.horaSalida.localeCompare(b.horaSalida));
  for (const salida of activeSalidas) {
    const salidaIdAno = salida.idAno != null && Number(salida.idAno) > 0 ? Number(salida.idAno) : null;
    if (salidaIdAno && salidaIdAno !== Number(idAno)) continue;
    if (timeToMinutes(horaFin) > timeToMinutes(salida.horaSalida)) {
      conflicts.push({
        type: 'salida',
        message: `El bloque (${horaInicio} - ${horaFin}) supera la ${salida.nombre} (${salida.horaSalida}).`,
        details: { horarioExistente: `Salida: ${salida.horaSalida}` },
      });
    }
  }

  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const secMap = new Map(db.secciones.map((s) => [s.idSeccion, s.nombreSeccion]));
  const matMap = new Map(db.materias.map((m) => [m.idMateria, m.nombreMateria]));
  const userMap = new Map(db.users.map((u) => [u.id, u]));

  const otherSchedules = db.horarios
    .filter((h) => h.diaSemana === diaSemana && (!idHorario || h.idHorario !== Number(idHorario)))
    .map((h) => ({
      ...h,
      nombreNivel: anoMap.get(h.idAno),
      nombreSeccion: secMap.get(h.idSeccion),
      nombreMateria: matMap.get(h.idMateria),
    }));

  for (const s of otherSchedules) {
    if (s.idAno === Number(idAno) && s.idSeccion === Number(idSeccion)) {
      if (timeOverlaps(horaInicio, horaFin, s.horaInicio, s.horaFin)) {
        conflicts.push({
          type: 'seccion',
          message: `Conflicto de Sección: ${s.nombreNivel} - Sección ${s.nombreSeccion} ya tiene programada la materia "${s.nombreMateria}" de ${s.horaInicio} a ${s.horaFin}.`,
          details: {
            seccion: `${s.nombreNivel} (${s.nombreSeccion})`,
            materia: s.nombreMateria,
            horarioExistente: `${s.horaInicio} - ${s.horaFin}`,
          },
        });
      }
    }
  }

  const assignedTeachers = db.docenteMaterias.filter((a) => a.idMateria === Number(idMateria) && a.idUsuario);
  const seenTeacherIds = new Set<number>();
  for (const currentMateriaAssignment of assignedTeachers) {
    const teacherId = currentMateriaAssignment.idUsuario;
    if (seenTeacherIds.has(teacherId)) continue;
    seenTeacherIds.add(teacherId);

    const teacher = userMap.get(teacherId);
    const teacherName = teacher ? `${teacher.nombre} ${teacher.apellidos}` : `Docente #${teacherId}`;
    const teacherMateriaIds = new Set(
      db.docenteMaterias.filter((a) => a.idUsuario === teacherId).map((a) => a.idMateria)
    );

    for (const s of otherSchedules) {
      if (teacherMateriaIds.has(s.idMateria)) {
        if (timeOverlaps(horaInicio, horaFin, s.horaInicio, s.horaFin)) {
          conflicts.push({
            type: 'docente',
            message: `Conflicto de Docente: El/La profesor(a) ${teacherName} ya imparte clase en ${s.nombreNivel} (Sección ${s.nombreSeccion}) para "${s.nombreMateria}" de ${s.horaInicio} a ${s.horaFin}.`,
            details: {
              profesor: teacherName,
              seccion: `${s.nombreNivel} (${s.nombreSeccion})`,
              materia: s.nombreMateria,
              horarioExistente: `${s.horaInicio} - ${s.horaFin}`,
            },
          });
        }
      }
    }
  }

  return { hasConflict: conflicts.length > 0, conflicts };
}

function assertValidHorarioEntitiesInDb(
  db: DatabaseState,
  data: {
    idAno: number;
    idSeccion: number;
    idMateria: number;
    horaInicio: string;
    horaFin: string;
  }
): void {
  const targetAno = Number(data.idAno);
  const targetSeccion = Number(data.idSeccion);
  const targetMateria = Number(data.idMateria);

  if (!db.anosEscolares.some((a) => a.idAno === targetAno)) {
    throw new Error(`El año escolar #${targetAno} no existe.`);
  }
  const seccion = db.secciones.find((s) => s.idSeccion === targetSeccion);
  if (!seccion) {
    throw new Error(`La sección #${targetSeccion} no existe.`);
  }
  if (seccion.idAno !== targetAno) {
    throw new Error(
      `Inconsistencia de horario: La sección "${seccion.nombreSeccion}" no pertenece al año escolar seleccionado.`
    );
  }
  const materia = db.materias.find((m) => m.idMateria === targetMateria);
  if (!materia) {
    throw new Error(`La materia #${targetMateria} no existe.`);
  }
  if (materia.idAno !== targetAno) {
    throw new Error(
      `Inconsistencia de horario: La materia "${materia.nombreMateria}" no pertenece al año escolar seleccionado.`
    );
  }
  if (timeToMinutes(data.horaFin) <= timeToMinutes(data.horaInicio)) {
    throw new Error('La hora de culminación debe ser posterior a la hora de inicio.');
  }
}

export async function detectHorarioConflict(data: {
  idHorario?: number;
  idAno: number;
  idSeccion: number;
  idMateria: number;
  diaSemana: string;
  horaInicio: string;
  horaFin: string;
  aula?: string | null;
}): Promise<ConflictoHorarioResult> {
  const db = await readDb();
  assertValidHorarioEntitiesInDb(db, data);
  return detectHorarioConflictInDb(db, data);
}

export async function suggestConflictFreeSlots(data: {
  idAno: number;
  idSeccion: number;
  idMateria: number;
  diaSemana?: string;
  duracionMinutos?: number;
  aula?: string | null;
  idHorarioExcluir?: number;
}): Promise<SlotSuggestion[]> {
  const db = await readDb();
  assertValidHorarioEntitiesInDb(db, {
    idAno: data.idAno,
    idSeccion: data.idSeccion,
    idMateria: data.idMateria,
    horaInicio: '07:00',
    horaFin: '07:45',
  });
  const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];
  const blockDuration =
    data.duracionMinutos && Number.isFinite(Number(data.duracionMinutos))
      ? Math.max(15, Math.min(240, Math.round(Number(data.duracionMinutos))))
      : 45;

  const targetAno = Number(data.idAno);
  const targetSeccion = Number(data.idSeccion);
  const targetMateria = Number(data.idMateria);
  const excludeId = data.idHorarioExcluir ? Number(data.idHorarioExcluir) : undefined;

  const activeEntradas = db.entradasInstitucionales
    .filter((e) => e.activo)
    .filter((e) => {
      const eAno = e.idAno != null && Number(e.idAno) > 0 ? Number(e.idAno) : null;
      return eAno === null || eAno === targetAno;
    });

  const applicableEntradaMin =
    activeEntradas.length > 0
      ? Math.max(...activeEntradas.map((e) => timeToMinutes(e.horaEntrada)))
      : null;

  const activeSalidas = db.salidasInstitucionales
    .filter((s) => s.activo)
    .filter((s) => {
      const sAno = s.idAno != null && Number(s.idAno) > 0 ? Number(s.idAno) : null;
      return sAno === null || sAno === targetAno;
    });

  const applicableSalidaMin =
    activeSalidas.length > 0
      ? Math.min(...activeSalidas.map((s) => timeToMinutes(s.horaSalida)))
      : null;

  const anoSchedules = db.horarios.filter((h) => h.idAno === targetAno);
  const minExistingStart = anoSchedules.reduce(
    (min, h) => Math.min(min, timeToMinutes(h.horaInicio)),
    7 * 60
  );
  const maxExistingEnd = anoSchedules.reduce(
    (max, h) => Math.max(max, timeToMinutes(h.horaFin)),
    0
  );

  const defaultDayStartMin = Math.min(7 * 60, minExistingStart > 0 ? minExistingStart : 7 * 60);
  const dayStartMin =
    applicableEntradaMin !== null && applicableEntradaMin > 0
      ? applicableEntradaMin
      : defaultDayStartMin;
  const rawDayEndMin =
    applicableSalidaMin !== null && applicableSalidaMin > dayStartMin
      ? applicableSalidaMin
      : Math.max(12 * 60 + 30, maxExistingEnd || 12 * 60 + 30);
  const dayEndMin = Math.min(20 * 60, Math.max(dayStartMin + blockDuration, rawDayEndMin));

  const activeRecesos = db.recesosInstitucionales
    .filter((r) => r.activo)
    .map((r) => ({
      start: timeToMinutes(r.horaInicio),
      end: timeToMinutes(r.horaFin),
    }))
    .filter((r) => r.end > r.start);

  const teacherIds = new Set(
    db.docenteMaterias
      .filter((dm) => dm.idMateria === targetMateria && dm.idUsuario)
      .map((dm) => dm.idUsuario)
  );
  const teacherMateriaIds = new Set(
    db.docenteMaterias
      .filter((dm) => teacherIds.has(dm.idUsuario))
      .map((dm) => dm.idMateria)
  );

  const weekDates = getCaracasCurrentWeekDatesByDay();
  const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
  const dayHolidayStatus = new Map<string, VerificarDiaNoLaborableResult>();
  for (const dia of DIAS) {
    dayHolidayStatus.set(dia, evaluateDiaNoLaborable(db.diasNoLaborables, weekDates[dia], lapsoMap));
  }

  const preferredDay = data.diaSemana && DIAS.includes(data.diaSemana) ? data.diaSemana : null;
  const remainingDays = DIAS.filter((d) => d !== preferredDay).sort((a, b) => {
    const aNonWorking = dayHolidayStatus.get(a)?.esNoLaborable ? 1 : 0;
    const bNonWorking = dayHolidayStatus.get(b)?.esNoLaborable ? 1 : 0;
    return aNonWorking - bNonWorking;
  });
  const orderedDays = preferredDay ? [preferredDay, ...remainingDays] : remainingDays;

  const suggestions: SlotSuggestion[] = [];

  for (const dia of orderedDays) {
    const dayBlocked: Array<{ start: number; end: number }> = [...activeRecesos];

    for (const h of db.horarios) {
      if (h.diaSemana !== dia) continue;
      if (excludeId && h.idHorario === excludeId) continue;
      const isSameSection = h.idAno === targetAno && h.idSeccion === targetSeccion;
      const isSameTeacher = teacherMateriaIds.has(h.idMateria);
      if (isSameSection || isSameTeacher) {
        const sMin = timeToMinutes(h.horaInicio);
        const eMin = timeToMinutes(h.horaFin);
        if (eMin > sMin) {
          dayBlocked.push({ start: sMin, end: eMin });
        }
      }
    }

    const clipped = dayBlocked
      .map((b) => ({
        start: Math.max(dayStartMin, b.start),
        end: Math.min(dayEndMin, b.end),
      }))
      .filter((b) => b.end > b.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);

    const merged: Array<{ start: number; end: number }> = [];
    for (const interval of clipped) {
      const last = merged[merged.length - 1];
      if (!last || interval.start > last.end) {
        merged.push({ ...interval });
      } else {
        last.end = Math.max(last.end, interval.end);
      }
    }

    const freeGaps: Array<{ start: number; end: number }> = [];
    let cursor = dayStartMin;
    for (const b of merged) {
      if (b.start - cursor >= blockDuration) {
        freeGaps.push({ start: cursor, end: b.start });
      }
      cursor = Math.max(cursor, b.end);
    }
    if (dayEndMin - cursor >= blockDuration) {
      freeGaps.push({ start: cursor, end: dayEndMin });
    }

    const holidayInfo = dayHolidayStatus.get(dia);
    const isPreferred = preferredDay === dia;
    let addedForDay = 0;
    const maxForThisDay = isPreferred ? 6 : 3;

    for (const gap of freeGaps) {
      let slotStart = gap.start;
      while (slotStart + blockDuration <= gap.end) {
        const slotEnd = slotStart + blockDuration;
        const inicio = minutesToHHMM(slotStart);
        const fin = minutesToHHMM(slotEnd);

        const check = detectHorarioConflictInDb(db, {
          idHorario: excludeId,
          idAno: targetAno,
          idSeccion: targetSeccion,
          idMateria: targetMateria,
          diaSemana: dia,
          horaInicio: inicio,
          horaFin: fin,
        });

        if (!check.hasConflict) {
          suggestions.push({
            diaSemana: dia,
            horaInicio: inicio,
            horaFin: fin,
            aula: null,
            bloqueTexto: `${dia} ${inicio} - ${fin}`,
            fechaReferencia: weekDates[dia],
            esNoLaborable: Boolean(holidayInfo?.esNoLaborable),
            motivoNoLaborable: holidayInfo?.motivo ?? null,
            esDiaSeleccionado: isPreferred,
          });
          addedForDay++;
          if (suggestions.length >= 12 || addedForDay >= maxForThisDay) {
            break;
          }
        }
        slotStart = slotEnd;
      }
      if (suggestions.length >= 12 || addedForDay >= maxForThisDay) {
        break;
      }
    }

    if (suggestions.length >= 12) {
      break;
    }
  }

  return suggestions;
}

export async function autoResolveHorarioConflicts(): Promise<AutoResolveResult> {
  return withWriteLock((db) => {
    const allHorarios = db.horarios;
    if (allHorarios.length === 0) {
      return {
        success: true,
        totalBlocks: 0,
        initialConflicts: 0,
        finalConflicts: 0,
        message: 'No hay horarios registrados en el sistema.',
      };
    }

    const materiaTeachersMap = new Map<number, number[]>();
    for (const a of db.docenteMaterias) {
      if (!a.idUsuario) continue;
      const list = materiaTeachersMap.get(a.idMateria) || [];
      if (!list.includes(a.idUsuario)) {
        list.push(a.idUsuario);
        materiaTeachersMap.set(a.idMateria, list);
      }
    }

    const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];
    const activeRecesos = db.recesosInstitucionales
      .filter((r) => r.activo)
      .map((r) => ({
        startMin: timeToMinutes(r.horaInicio),
        endMin: timeToMinutes(r.horaFin),
      }))
      .filter((r) => r.endMin > r.startMin)
      .sort((a, b) => a.startMin - b.startMin);

    const activeEntradas = db.entradasInstitucionales
      .filter((e) => e.activo)
      .map((e) => ({
        idAno: e.idAno ?? null,
        entradaMin: timeToMinutes(e.horaEntrada),
      }));
    const globalEntradaCandidates = activeEntradas
      .filter((e) => e.idAno === null)
      .map((e) => e.entradaMin);
    const globalEntradaMin =
      globalEntradaCandidates.length > 0 ? Math.max(...globalEntradaCandidates) : 7 * 60;

    const activeSalidas = db.salidasInstitucionales
      .filter((s) => s.activo)
      .map((s) => ({
        idAno: s.idAno ?? null,
        salidaMin: timeToMinutes(s.horaSalida),
      }));
    const globalSalidaMin = activeSalidas
      .filter((s) => s.idAno === null)
      .reduce((min, s) => Math.min(min, s.salidaMin), 13 * 60);
    const maxHorarioEnd = allHorarios.reduce(
      (max, h) => Math.max(max, timeToMinutes(h.horaFin)),
      12 * 60
    );
    const startOfDayMin = globalEntradaMin > 0 && globalEntradaMin < 12 * 60 ? globalEntradaMin : 7 * 60;
    const endOfDayMin = Math.max(
      startOfDayMin + 45,
      Math.min(globalSalidaMin > startOfDayMin ? globalSalidaMin : 13 * 60, Math.max(maxHorarioEnd, 12 * 60 + 30))
    );

    const minsToHHMM = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

    const BLOQUES: Array<{ inicio: string; fin: string; startMin: number; endMin: number }> = [];
    let cursorMin = startOfDayMin;
    while (cursorMin + 45 <= endOfDayMin && BLOQUES.length < 12) {
      const slotEnd = cursorMin + 45;
      const hitReceso = activeRecesos.find(
        (r) => cursorMin < r.endMin && r.startMin < slotEnd
      );
      if (hitReceso) {
        cursorMin = Math.max(cursorMin + 15, hitReceso.endMin);
        continue;
      }
      BLOQUES.push({
        inicio: minsToHHMM(cursorMin),
        fin: minsToHHMM(slotEnd),
        startMin: cursorMin,
        endMin: slotEnd,
      });
      cursorMin = slotEnd;
    }

    if (BLOQUES.length === 0) {
      BLOQUES.push(
        { inicio: '07:00', fin: '07:45', startMin: 420, endMin: 465 },
        { inicio: '07:45', fin: '08:30', startMin: 465, endMin: 510 },
        { inicio: '08:30', fin: '09:15', startMin: 510, endMin: 555 },
        { inicio: '09:45', fin: '10:30', startMin: 585, endMin: 630 },
        { inicio: '10:30', fin: '11:15', startMin: 630, endMin: 675 },
        { inicio: '11:15', fin: '12:00', startMin: 675, endMin: 720 }
      );
    }

    const blocksPerDay = BLOQUES.length;
    const totalSlots = DIAS.length * blocksPerDay;

    function getSlotIdx(dia: string, inicio: string): number {
      const dIdx = Math.max(0, DIAS.indexOf(dia));
      let bIdx = BLOQUES.findIndex((b) => b.inicio === inicio);
      if (bIdx < 0) {
        const targetMin = timeToMinutes(inicio);
        let bestDist = Infinity;
        bIdx = 0;
        for (let i = 0; i < BLOQUES.length; i++) {
          const dist = Math.abs(BLOQUES[i].startMin - targetMin);
          if (dist < bestDist) {
            bestDist = dist;
            bIdx = i;
          }
        }
      }
      return dIdx * blocksPerDay + bIdx;
    }

    interface Block {
      idHorario: number;
      idAno: number;
      idSeccion: number;
      idMateria: number;
      teacherIds: number[];
      originalAula: string | null;
      slotIdx: number;
    }

    const blocks: Block[] = allHorarios.map((h) => ({
      idHorario: h.idHorario,
      idAno: h.idAno,
      idSeccion: h.idSeccion,
      idMateria: h.idMateria,
      teacherIds: materiaTeachersMap.get(h.idMateria) || [],
      originalAula: h.aula ? h.aula.trim() : null,
      slotIdx: getSlotIdx(h.diaSemana, h.horaInicio),
    }));

    const slotTeacherCounts: Map<number, number>[] = Array.from({ length: totalSlots }, () => new Map());
    const slotEntradaPenaltyByAno = new Map<string, number>();
    const slotSalidaPenaltyByAno = new Map<string, number>();

    for (const e of activeEntradas) {
      for (let bIdx = 0; bIdx < blocksPerDay; bIdx++) {
        if (BLOQUES[bIdx].startMin < e.entradaMin) {
          slotEntradaPenaltyByAno.set(`${e.idAno ?? 'all'}:${bIdx}`, 100);
        }
      }
    }

    for (const s of activeSalidas) {
      for (let bIdx = 0; bIdx < blocksPerDay; bIdx++) {
        if (BLOQUES[bIdx].endMin > s.salidaMin) {
          slotSalidaPenaltyByAno.set(`${s.idAno ?? 'all'}:${bIdx}`, 100);
        }
      }
    }

    const getSalidaPenaltyForBlock = (block: Block, sIdx: number): number => {
      const bIdx = sIdx % blocksPerDay;
      return (
        (slotEntradaPenaltyByAno.get(`${block.idAno}:${bIdx}`) || 0) +
        (slotEntradaPenaltyByAno.get(`all:${bIdx}`) || 0) +
        (slotSalidaPenaltyByAno.get(`${block.idAno}:${bIdx}`) || 0) +
        (slotSalidaPenaltyByAno.get(`all:${bIdx}`) || 0)
      );
    };

    for (const b of blocks) {
      const tc = slotTeacherCounts[b.slotIdx];
      for (const tid of b.teacherIds) {
        tc.set(tid, (tc.get(tid) || 0) + 1);
      }
    }

    function slotScore(s: number): number {
      let score = 0;
      for (const count of slotTeacherCounts[s].values()) {
        if (count > 1) score += (count - 1) * 10;
      }
      return score;
    }

    let totalScore = 0;
    for (let s = 0; s < totalSlots; s++) totalScore += slotScore(s);
    for (const b of blocks) totalScore += getSalidaPenaltyForBlock(b, b.slotIdx);
    const initialConflicts = totalScore;

    if (totalScore === 0) {
      return {
        success: true,
        totalBlocks: blocks.length,
        initialConflicts: 0,
        finalConflicts: 0,
        message: 'La malla horaria escolar ya se encuentra 100% libre de conflictos.',
      };
    }

    const sectionMap = new Map<number, Block[]>();
    for (const b of blocks) {
      if (!sectionMap.has(b.idSeccion)) sectionMap.set(b.idSeccion, []);
      sectionMap.get(b.idSeccion)!.push(b);
    }

    const sectionIds = Array.from(sectionMap.keys());
    let iters = 0;
    const maxIters = 60000;
    let temp = 1.0;

    while (totalScore > 0 && iters < maxIters) {
      iters++;
      if (iters % 2000 === 0) temp = Math.max(0.001, temp * 0.95);

      const secId = sectionIds[Math.floor(Math.random() * sectionIds.length)];
      const secBlocks = sectionMap.get(secId)!;

      const idxA = Math.floor(Math.random() * secBlocks.length);
      const idxB = Math.floor(Math.random() * secBlocks.length);
      if (idxA === idxB) continue;

      const bA = secBlocks[idxA];
      const bB = secBlocks[idxB];
      const sA = bA.slotIdx;
      const sB = bB.slotIdx;
      if (sA === sB) continue;

      const pre =
        slotScore(sA) +
        slotScore(sB) +
        getSalidaPenaltyForBlock(bA, sA) +
        getSalidaPenaltyForBlock(bB, sB);

      for (const tid of bA.teacherIds) {
        slotTeacherCounts[sA].set(tid, (slotTeacherCounts[sA].get(tid) || 1) - 1);
      }
      for (const tid of bB.teacherIds) {
        slotTeacherCounts[sB].set(tid, (slotTeacherCounts[sB].get(tid) || 1) - 1);
      }

      for (const tid of bA.teacherIds) {
        slotTeacherCounts[sB].set(tid, (slotTeacherCounts[sB].get(tid) || 0) + 1);
      }
      for (const tid of bB.teacherIds) {
        slotTeacherCounts[sA].set(tid, (slotTeacherCounts[sA].get(tid) || 0) + 1);
      }

      const post =
        slotScore(sA) +
        slotScore(sB) +
        getSalidaPenaltyForBlock(bA, sB) +
        getSalidaPenaltyForBlock(bB, sA);
      const delta = post - pre;

      if (delta <= 0 || Math.random() < Math.exp(-delta / temp)) {
        bA.slotIdx = sB;
        bB.slotIdx = sA;
        totalScore += delta;
      } else {
        for (const tid of bA.teacherIds) {
          slotTeacherCounts[sB].set(tid, (slotTeacherCounts[sB].get(tid) || 1) - 1);
        }
        for (const tid of bB.teacherIds) {
          slotTeacherCounts[sA].set(tid, (slotTeacherCounts[sA].get(tid) || 1) - 1);
        }

        for (const tid of bA.teacherIds) {
          slotTeacherCounts[sA].set(tid, (slotTeacherCounts[sA].get(tid) || 0) + 1);
        }
        for (const tid of bB.teacherIds) {
          slotTeacherCounts[sB].set(tid, (slotTeacherCounts[sB].get(tid) || 0) + 1);
        }
      }
    }

    if (totalScore < initialConflicts) {
      db.horarios = blocks.map((b, i) => {
        const dIdx = Math.min(DIAS.length - 1, Math.floor(b.slotIdx / blocksPerDay));
        const bIdx = b.slotIdx % blocksPerDay;
        return {
          idHorario: b.idHorario || i + 1,
          idAno: b.idAno,
          idSeccion: b.idSeccion,
          idMateria: b.idMateria,
          diaSemana: DIAS[dIdx],
          horaInicio: BLOQUES[bIdx].inicio,
          horaFin: BLOQUES[bIdx].fin,
          aula: b.originalAula,
        };
      });
    }

    return {
      success: true,
      totalBlocks: blocks.length,
      initialConflicts,
      finalConflicts: totalScore,
      message:
        totalScore === 0
          ? 'Todos los choques y conflictos de horarios, secciones, docentes, entrada, recesos y salidas fueron resueltos con éxito (0 conflictos).'
          : `Se optimizó la malla horaria reduciendo los conflictos de ${initialConflicts} a ${totalScore}.`,
    };
  });
}

export async function createHorario(data: {
  idAno: number;
  idSeccion: number;
  idMateria: number;
  diaSemana: string;
  horaInicio: string;
  horaFin: string;
  aula?: string;
  forceIgnoreConflict?: boolean;
}): Promise<Horario> {
  return withWriteLock((db) => {
    assertValidHorarioEntitiesInDb(db, data);

    if (!data.forceIgnoreConflict) {
      const check = detectHorarioConflictInDb(db, {
        idAno: data.idAno,
        idSeccion: data.idSeccion,
        idMateria: data.idMateria,
        diaSemana: data.diaSemana,
        horaInicio: data.horaInicio,
        horaFin: data.horaFin,
        aula: data.aula,
      });
      if (check.hasConflict) {
        const errorMsg = check.conflicts.map((c) => c.message).join(' | ');
        throw new Error(`Conflicto de Horario Detectado: ${errorMsg}`);
      }
    }

    const created: Horario = {
      idHorario: nextNumericId(db.horarios, (h) => h.idHorario),
      idAno: Number(data.idAno),
      idSeccion: Number(data.idSeccion),
      idMateria: Number(data.idMateria),
      diaSemana: data.diaSemana,
      horaInicio: data.horaInicio,
      horaFin: data.horaFin,
      aula: data.aula ? data.aula.trim() : null,
    };
    db.horarios.push(created);
    return created;
  });
}

export async function updateHorario(
  idHorario: number,
  data: Partial<Horario> & { forceIgnoreConflict?: boolean }
): Promise<Horario> {
  return withWriteLock((db) => {
    const idx = db.horarios.findIndex((h) => h.idHorario === Number(idHorario));
    if (idx === -1) throw new Error('Horario no encontrado');
    const curr = db.horarios[idx];

    const targetAno = data.idAno ?? curr.idAno;
    const targetSeccion = data.idSeccion ?? curr.idSeccion;
    const targetMateria = data.idMateria ?? curr.idMateria;
    const targetDia = data.diaSemana ?? curr.diaSemana;
    const targetInicio = data.horaInicio ?? curr.horaInicio;
    const targetFin = data.horaFin ?? curr.horaFin;
    const targetAula = data.aula !== undefined ? data.aula : curr.aula;

    assertValidHorarioEntitiesInDb(db, {
      idAno: targetAno,
      idSeccion: targetSeccion,
      idMateria: targetMateria,
      horaInicio: targetInicio,
      horaFin: targetFin,
    });

    if (!data.forceIgnoreConflict) {
      const check = detectHorarioConflictInDb(db, {
        idHorario: Number(idHorario),
        idAno: targetAno,
        idSeccion: targetSeccion,
        idMateria: targetMateria,
        diaSemana: targetDia,
        horaInicio: targetInicio,
        horaFin: targetFin,
        aula: targetAula,
      });
      if (check.hasConflict) {
        const errorMsg = check.conflicts.map((c) => c.message).join(' | ');
        throw new Error(`Conflicto de Horario Detectado: ${errorMsg}`);
      }
    }

    db.horarios[idx] = {
      ...curr,
      idAno: Number(targetAno),
      idSeccion: Number(targetSeccion),
      idMateria: Number(targetMateria),
      diaSemana: targetDia,
      horaInicio: targetInicio,
      horaFin: targetFin,
      aula: targetAula ? targetAula.trim() : null,
    };
    return db.horarios[idx];
  });
}

export async function deleteHorario(idHorario: number): Promise<void> {
  return withWriteLock((db) => {
    db.horarios = db.horarios.filter((h) => h.idHorario !== Number(idHorario));
  });
}

// ---------------------------------------------------------------------------
// 7. PORTAL DEL REPRESENTANTE
// ---------------------------------------------------------------------------
export async function getPortalRepresentanteData(
  idRepresentante: number
): Promise<PortalRepresentanteData | null> {
  const rep = await getRepresentanteById(idRepresentante);
  if (!rep) return null;

  const [config, recesos, entradasAll, salidasAll, lapsos, misEstudiantes, allHorarios] = await Promise.all([
    getConfiguracion(),
    getRecesos(true),
    getEntradas(true),
    getSalidas(true),
    getLapsos(),
    getEstudiantes({ idRepresentante }, false),
    getHorarios(),
  ]);

  const studentAnoIds = new Set(
    misEstudiantes
      .filter((e) => e.estadoAcademico !== 'EGRESADO' && e.estadoAcademico !== 'RETIRADO')
      .map((e) => e.idAnoActual)
      .filter((id): id is number => id != null)
  );
  const entradas = entradasAll.filter((e) => !e.idAno || studentAnoIds.has(e.idAno));
  const salidas = salidasAll.filter((s) => !s.idAno || studentAnoIds.has(s.idAno));

  const asistenciasAll = await getAsistencia({ idRepresentante });
  const lapsoActivo = lapsos.find((l) => l.activo) || null;

  const estudiantesConDetalles = misEstudiantes.map((est) => {
    const isInactive = est.estadoAcademico === 'EGRESADO' || est.estadoAcademico === 'RETIRADO';
    const studentHorarios =
      !isInactive && est.idAnoActual && est.idSeccion
        ? allHorarios.filter((h) => h.idAno === est.idAnoActual && h.idSeccion === est.idSeccion)
        : [];
    return {
      idEstudiante: est.idEstudiante,
      cedula: est.cedula,
      nombres: est.nombres,
      apellidos: est.apellidos,
      idAnoActual: est.idAnoActual,
      idSeccion: est.idSeccion,
      estadoAcademico: est.estadoAcademico || 'ACTIVO',
      nombreNivel:
        est.estadoAcademico === 'EGRESADO'
          ? 'Egresado'
          : est.estadoAcademico === 'RETIRADO'
          ? 'Retirado'
          : est.nombreNivel || 'Año Escolar',
      nombreSeccion: est.nombreSeccion,
      horarios: studentHorarios,
    };
  });

  const studentIdSet = new Set(misEstudiantes.map((e) => e.idEstudiante));
  const [inboxResult, allResumenes] = await Promise.all([
    getNotificacionesRepresentante(idRepresentante, { limit: 60 }),
    getResumenesAsistencia(),
  ]);
  const resumenesHistoricos = allResumenes.filter((r) => studentIdSet.has(r.estudianteId));

  return {
    representante: rep,
    configuracion: {
      anoLectivo: config.anoLectivo,
      nombreInstitucion: config.nombreInstitucion,
    },
    lapsos,
    lapsoActivo,
    recesos,
    entradas,
    salidas,
    notificaciones: inboxResult.notificaciones,
    notificacionesNoLeidas: inboxResult.unreadCount,
    estudiantes: estudiantesConDetalles,
    asistencias: asistenciasAll
      .sort((a, b) => b.fecha.localeCompare(a.fecha) || b.horaEntrada.localeCompare(a.horaEntrada))
      .map((a) => ({
        idAsistencia: a.idAsistencia,
        idEstudiante: a.idEstudiante,
        lapsoId: a.lapsoId ?? null,
        lapsoNombre: a.lapsoNombre ?? null,
        numeroLapso: a.numeroLapso ?? null,
        fecha: a.fecha,
        horaEntrada: a.horaEntrada,
        estado: a.estado,
        nombreMateria: a.nombreMateria || 'Asignatura',
        motivoJustificacion: a.motivoJustificacion ?? null,
        numeroJustificante: a.numeroJustificante ?? null,
        fechaRecepcionDocumento: a.fechaRecepcionDocumento ?? null,
        modificadoPorNombre: a.modificadoPorNombre ?? null,
        fechaModificacion: a.fechaModificacion ?? null,
      })),
    resumenesHistoricos,
  };
}

// ---------------------------------------------------------------------------
// 8. AUDITORÍA, RESPALDOS & RESTAURACIÓN
// ---------------------------------------------------------------------------
export interface AuditLogInput {
  idUsuario?: number | null;
  emailOCedula?: string | null;
  rol?: string | null;
  accion: string;
  entidad: string;
  idEntidad?: string | number | null;
  ipOrigen?: string | null;
  userAgent?: string | null;
  detalles?: Record<string, any> | string | null;
}

// Acciones operativas de rutina elegibles para limpieza por antigüedad o poda prioritaria al superar el tope.
// Todo evento crítico (cierres, respaldos, restauraciones, promociones, justificaciones, bajas, cambios de rol) queda protegido.
const ROUTINE_AUDIT_ACTIONS = new Set([
  'PUSH_LOTE_DESPACHADO',
  'PUSH_HITO_MANUAL',
  'PUSH_HITO_AUTO',
  'PUSH_PRUEBA_ENVIADA',
  'PUSH_SUSCRIPCION_REGISTRADA',
  'PUSH_SUSCRIPCION_ROTADA',
  'PUSH_AUTO_ENTRADA_ENVIADO',
  'PUSH_MANUAL_ENTRADA_ENVIADO',
  'PUSH_AUTO_RECESO_ENVIADO',
  'PUSH_MANUAL_RECESO_ENVIADO',
  'PUSH_AUTO_SALIDA_ENVIADO',
  'PUSH_MANUAL_SALIDA_ENVIADO',
  'SALIDA_NOTIFICADA_PUSH',
  'SALIDA_PUSH_AUTOMATICA_ENVIADA',
  'SALIDA_PUSH_MANUAL_ENVIADA',
  'LOGIN_EXITOSO',
  'LOGIN_EXITOSO_PERSONAL',
  'LOGIN_EXITOSO_REPRESENTANTE',
  'LOGOUT_SESION',
]);

function appendAuditLogInMemory(db: DatabaseState, entry: AuditLogInput): AuditLog {
  const logEntry: AuditLog = {
    idLog: nextNumericId(db.auditLogs, (l) => l.idLog),
    idUsuario: entry.idUsuario ?? null,
    emailOCedula: entry.emailOCedula ? String(entry.emailOCedula).trim() : null,
    rol: entry.rol ? String(entry.rol).trim() : null,
    accion: entry.accion.trim(),
    entidad: entry.entidad.trim(),
    idEntidad: entry.idEntidad != null ? String(entry.idEntidad).trim() : null,
    ipOrigen: entry.ipOrigen ? String(entry.ipOrigen).trim() : null,
    userAgent: entry.userAgent ? String(entry.userAgent).trim().slice(0, 500) : null,
    detalles: entry.detalles ?? null,
    createdAt: new Date().toISOString(),
  };
  db.auditLogs.unshift(logEntry);

  // Al alcanzar el límite de 2000 registros, podar únicamente eventos de rutina antiguos y proteger siempre eventos críticos
  while (db.auditLogs.length > 2000) {
    let removeIdx = -1;
    for (let i = db.auditLogs.length - 1; i >= 0; i--) {
      const actionKey = String(db.auditLogs[i].accion || '').trim().toUpperCase();
      if (ROUTINE_AUDIT_ACTIONS.has(actionKey)) {
        removeIdx = i;
        break;
      }
    }
    if (removeIdx !== -1) {
      db.auditLogs.splice(removeIdx, 1);
    } else {
      break;
    }
  }
  return logEntry;
}

export async function flushPendingAuditLogs(): Promise<void> {
  if (pendingRoutineAuditLogs.length === 0) return;
  try {
    await withWriteLock(() => {
      // withWriteLock ya vacía pendingRoutineAuditLogs automáticamente al construir draftDb
    });
  } catch (err) {
    console.error('[LocalDB] Error flushing buffered audit logs:', err);
  }
}

export async function logAuditEvent(entry: AuditLogInput): Promise<AuditLog | null> {
  try {
    const actionKey = String(entry.accion || '').trim().toUpperCase();
    if (ROUTINE_AUDIT_ACTIONS.has(actionKey)) {
      pendingRoutineAuditLogs.push(entry);
      if (pendingRoutineAuditLogs.length >= 25) {
        await flushPendingAuditLogs();
      } else if (!routineAuditFlushTimer) {
        routineAuditFlushTimer = setTimeout(() => {
          routineAuditFlushTimer = null;
          void flushPendingAuditLogs();
        }, 2500);
        routineAuditFlushTimer.unref?.();
      }
      return null;
    }
    return await withWriteLock((db) => appendAuditLogInMemory(db, entry));
  } catch (err) {
    console.error('[LocalDB] Error logging audit event:', err);
    return null;
  }
}

export async function getAuditLogs(
  limit: number = 100,
  filtro?: { accion?: string; entidad?: string }
): Promise<AuditLog[]> {
  const res = await getAuditLogsPaginated({
    page: 1,
    limit: Math.min(Number(limit) || 100, 500),
    accion: filtro?.accion,
    entidad: filtro?.entidad,
  });
  return res.data;
}

export async function getAuditLogsPaginated(params: {
  page?: number;
  limit?: number;
  accion?: string;
  entidad?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  allowedAnos?: number[];
  actorIdScope?: number;
}): Promise<PaginatedResponse<AuditLog>> {
  const db = await readDb();
  const page = Math.max(1, Number(params.page) || 1);
  const limit = Math.min(Math.max(1, Number(params.limit) || 25), 500);
  const offset = (page - 1) * limit;

  const accionFilter = params.accion ? params.accion.trim().toLowerCase() : '';
  const entidadFilter = params.entidad ? params.entidad.trim().toLowerCase() : '';
  const searchLower = params.search ? params.search.trim().toLowerCase() : '';
  const allowedSet =
    params.allowedAnos !== undefined ? new Set(params.allowedAnos.map(Number)) : null;

  const matMap = allowedSet ? new Map(db.materias.map((m) => [m.idMateria, m])) : null;
  const secMap = allowedSet ? new Map(db.secciones.map((s) => [s.idSeccion, s])) : null;
  const estMap = allowedSet ? new Map(db.estudiantes.map((e) => [e.idEstudiante, e])) : null;
  const asistMap = allowedSet ? new Map(db.asistencia.map((a) => [a.idAsistencia, a])) : null;

  const isLogInAllowedAnos = (log: AuditLog): boolean => {
    if (!allowedSet) return true;
    const ent = String(log.entidad || '').toLowerCase();
    // Nunca exponer logs globales de seguridad/sistema/respaldo/usuarios al coordinador seccional
    if (['auth', 'session', 'database', 'backup_logs', 'users', 'configuracion', 'system_push'].includes(ent)) {
      return false;
    }
    if (params.actorIdScope && log.idUsuario === params.actorIdScope) {
      return true;
    }
    const det =
      log.detalles && typeof log.detalles === 'object'
        ? (log.detalles as Record<string, unknown>)
        : null;
    if (det) {
      if (det.idAno != null && allowedSet.has(Number(det.idAno))) return true;
      if (det.anioOrigenId != null && allowedSet.has(Number(det.anioOrigenId))) return true;
      if (det.anioDestinoId != null && allowedSet.has(Number(det.anioDestinoId))) return true;
      if (det.idMateria != null) {
        const mat = matMap!.get(Number(det.idMateria));
        if (mat && allowedSet.has(mat.idAno)) return true;
      }
      if (det.idSeccion != null) {
        const sec = secMap!.get(Number(det.idSeccion));
        if (sec && allowedSet.has(sec.idAno)) return true;
      }
      if (det.idEstudiante != null) {
        const est = estMap!.get(Number(det.idEstudiante));
        if (est?.idAnoActual != null && allowedSet.has(est.idAnoActual)) return true;
      }
      if (det.idAsistencia != null) {
        const asis = asistMap!.get(Number(det.idAsistencia));
        const mat = asis ? matMap!.get(asis.idMateria) : undefined;
        if (mat && allowedSet.has(mat.idAno)) return true;
      }
    }
    if (ent === 'materias' && log.idEntidad) {
      const mat = matMap!.get(Number(log.idEntidad));
      if (mat && allowedSet.has(mat.idAno)) return true;
    }
    if (ent === 'secciones' && log.idEntidad) {
      const sec = secMap!.get(Number(log.idEntidad));
      if (sec && allowedSet.has(sec.idAno)) return true;
    }
    if (ent === 'estudiantes' && log.idEntidad) {
      const est = estMap!.get(Number(log.idEntidad));
      if (est?.idAnoActual != null && allowedSet.has(est.idAnoActual)) return true;
    }
    if (ent === 'asistencia' && log.idEntidad) {
      const mat = matMap!.get(Number(log.idEntidad));
      if (mat && allowedSet.has(mat.idAno)) return true;
      const asis = asistMap!.get(Number(log.idEntidad));
      const mat2 = asis ? matMap!.get(asis.idMateria) : undefined;
      if (mat2 && allowedSet.has(mat2.idAno)) return true;
    }
    return false;
  };

  // db.auditLogs se inserta con unshift() manteniendo orden descendente por createdAt
  const matched: AuditLog[] = [];
  for (const log of db.auditLogs) {
    if (!isLogInAllowedAnos(log)) continue;
    if (accionFilter && !log.accion.toLowerCase().includes(accionFilter)) continue;
    if (entidadFilter && log.entidad.toLowerCase() !== entidadFilter) continue;

    if (params.startDate || params.endDate) {
      const logDay = formatIsoToCaracasYmd(String(log.createdAt || ''));
      if (params.startDate && logDay < params.startDate) continue;
      if (params.endDate && logDay > params.endDate) continue;
    }

    if (searchLower) {
      const matches =
        log.accion.toLowerCase().includes(searchLower) ||
        (log.emailOCedula || '').toLowerCase().includes(searchLower) ||
        log.entidad.toLowerCase().includes(searchLower) ||
        (log.ipOrigen || '').toLowerCase().includes(searchLower);
      if (!matches) continue;
    }

    matched.push(log);
  }

  // Asegurar orden descendente por createdAt ante restauraciones o importaciones
  matched.sort((a, b) => {
    const cmp = String(b.createdAt).localeCompare(String(a.createdAt));
    return cmp !== 0 ? cmp : b.idLog - a.idLog;
  });

  const totalCount = matched.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const data = matched.slice(offset, offset + limit);

  return {
    data,
    pagination: {
      page,
      limit,
      totalCount,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

export async function getDatabaseStats() {
  const db = await readDb();
  const config = buildConfiguracionSummary(db);
  return {
    nombreInstitucion: config.nombreInstitucion,
    anoLectivo: config.anoLectivo,
    anosEscolares: db.anosEscolares.length,
    lapsosEscolares: db.lapsosEscolares.length,
    secciones: db.secciones.length,
    materias: db.materias.length,
    suplenciasDocentes: db.suplenciasDocentes.length,
    estudiantes: db.estudiantes.length,
    representantes: db.representantes.length,
    asistencias: db.asistencia.length,
    resumenesAsistencia: db.resumenesAsistencia.length,
    horarios: db.horarios.length,
    entradasInstitucionales: db.entradasInstitucionales.length,
    salidasInstitucionales: db.salidasInstitucionales.length,
    diasNoLaborables: db.diasNoLaborables.length,
    usuariosPersonal: db.users.length,
    suscripcionesPush: db.pushSubscriptions.length,
    logsAuditoria: db.auditLogs.length,
    logsBackups: db.backupLogs.length,
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function computeBackupChecksum(data: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(stableStringify(data), 'utf8').digest('hex');
}

function resolveBackupAuthorName(
  db: DatabaseState,
  authorInfo?: { id?: number | null; email?: string | null; nombre?: string | null }
): string {
  if (authorInfo?.nombre && authorInfo.nombre.trim()) {
    return authorInfo.nombre.trim();
  }
  const matchedUser =
    authorInfo?.id != null
      ? db.users.find((u) => u.id === Number(authorInfo.id))
      : authorInfo?.email
      ? db.users.find((u) => u.email.toLowerCase() === authorInfo.email!.toLowerCase())
      : undefined;
  if (matchedUser) {
    return `${matchedUser.nombre} ${matchedUser.apellidos}`.trim() || matchedUser.email;
  }
  return authorInfo?.email || 'Dirección General';
}

interface BackupLogInput {
  fechaHora?: string;
  usuarioId?: number | null;
  usuarioNombre?: string | null;
  usuarioEmail?: string | null;
  tipo: TipoBackupLog;
  origen: OrigenBackupLog;
  estado: EstadoBackupLog;
  tamanoBytes: number;
  totalRegistros: number;
  checksum?: string | null;
  archivoNombre?: string | null;
  nombreInstitucion?: string | null;
  detalleError?: string | null;
}

function appendBackupLogInMemory(db: DatabaseState, entry: BackupLogInput): BackupLog {
  const newLog: BackupLog = {
    id: nextNumericId(db.backupLogs, (b) => b.id),
    fechaHora: entry.fechaHora || new Date().toISOString(),
    usuarioId: entry.usuarioId ?? null,
    usuarioNombre: resolveBackupAuthorName(db, {
      id: entry.usuarioId ?? null,
      email: entry.usuarioEmail ?? null,
      nombre: entry.usuarioNombre ?? null,
    }),
    usuarioEmail: entry.usuarioEmail ?? null,
    tipo: entry.tipo,
    origen: entry.origen,
    estado: entry.estado,
    tamanoBytes: Math.max(0, Number(entry.tamanoBytes) || 0),
    totalRegistros: Math.max(0, Number(entry.totalRegistros) || 0),
    checksum: entry.checksum ?? null,
    archivoNombre: entry.archivoNombre ?? null,
    nombreInstitucion: entry.nombreInstitucion ?? null,
    detalleError: entry.detalleError ?? null,
  };
  db.backupLogs.unshift(newLog);
  if (db.backupLogs.length > 500) {
    db.backupLogs = db.backupLogs.slice(0, 500);
  }
  return newLog;
}

export async function recordBackupLogOutcome(params: {
  usuarioId?: number | null;
  usuarioNombre?: string | null;
  usuarioEmail?: string | null;
  rol?: string | null;
  ipOrigen?: string | null;
  userAgent?: string | null;
  tipo: TipoBackupLog;
  origen: OrigenBackupLog;
  estado: EstadoBackupLog;
  tamanoBytes?: number;
  totalRegistros?: number;
  checksum?: string | null;
  archivoNombre?: string | null;
  detalleError?: string | null;
}): Promise<BackupLog | null> {
  try {
    return await withWriteLock((db) => {
      const entry = appendBackupLogInMemory(db, {
        usuarioId: params.usuarioId ?? null,
        usuarioNombre: params.usuarioNombre ?? null,
        usuarioEmail: params.usuarioEmail ?? null,
        tipo: params.tipo,
        origen: params.origen,
        estado: params.estado,
        tamanoBytes: params.tamanoBytes ?? 0,
        totalRegistros: params.totalRegistros ?? 0,
        checksum: params.checksum ?? null,
        archivoNombre: params.archivoNombre ?? null,
        detalleError: params.detalleError ?? null,
      });

      appendAuditLogInMemory(db, {
        idUsuario: params.usuarioId ?? null,
        emailOCedula: params.usuarioEmail ?? null,
        rol: params.rol ?? 'director',
        ipOrigen: params.ipOrigen ?? null,
        userAgent: params.userAgent ?? null,
        accion:
          params.estado === 'fallido'
            ? params.tipo === 'cierre_anio'
              ? 'BACKUP_CIERRE_FALLIDO'
              : 'BACKUP_BASE_DATOS_FALLIDO'
            : params.tipo === 'cierre_anio'
            ? 'BACKUP_CIERRE_REGISTRADO'
            : 'BACKUP_BASE_DATOS_EXPORTADO',
        entidad: 'backup_logs',
        idEntidad: String(entry.id),
        detalles: {
          tipo: entry.tipo,
          origen: entry.origen,
          estado: entry.estado,
          archivoNombre: entry.archivoNombre,
          tamanoBytes: entry.tamanoBytes,
          totalRegistros: entry.totalRegistros,
          detalleError: entry.detalleError,
        },
      });

      return entry;
    });
  } catch (err) {
    console.error('[LocalDB] Error recording backup log:', err);
    return null;
  }
}

export async function getBackupLogsPaginated(params: {
  page?: number;
  limit?: number;
  tipo?: TipoBackupLog;
  origen?: OrigenBackupLog;
  estado?: EstadoBackupLog;
  search?: string;
}): Promise<PaginatedResponse<BackupLog>> {
  const db = await readDb();
  const page = Math.max(1, Number(params.page) || 1);
  const limit = Math.min(Math.max(1, Number(params.limit) || 15), 100);
  const offset = (page - 1) * limit;
  const searchLower = params.search ? params.search.trim().toLowerCase() : '';

  const existingDiskFiles = new Set<string>();
  try {
    if (fs.existsSync(BACKUPS_DIR)) {
      const entries = await fs.promises.readdir(BACKUPS_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && FULL_BACKUP_FILENAME_RE.test(entry.name)) {
          existingDiskFiles.add(entry.name);
        }
      }
    }
  } catch {
    // Ignorar error de lectura de directorio; descargableEnServidor quedará en false
  }

  const matched: BackupLog[] = [];
  for (const log of db.backupLogs) {
    if (params.tipo && log.tipo !== params.tipo) continue;
    if (params.origen && log.origen !== params.origen) continue;
    if (params.estado && log.estado !== params.estado) continue;

    if (searchLower) {
      const hit =
        log.usuarioNombre.toLowerCase().includes(searchLower) ||
        (log.usuarioEmail || '').toLowerCase().includes(searchLower) ||
        (log.archivoNombre || '').toLowerCase().includes(searchLower) ||
        (log.checksum || '').toLowerCase().includes(searchLower) ||
        (log.detalleError || '').toLowerCase().includes(searchLower);
      if (!hit) continue;
    }

    matched.push({
      ...log,
      descargableEnServidor: Boolean(
        log.estado === 'exitoso' &&
          log.archivoNombre &&
          FULL_BACKUP_FILENAME_RE.test(log.archivoNombre) &&
          existingDiskFiles.has(log.archivoNombre)
      ),
    });
  }

  matched.sort((a, b) => {
    const cmp = String(b.fechaHora).localeCompare(String(a.fechaHora));
    return cmp !== 0 ? cmp : b.id - a.id;
  });

  const totalCount = matched.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const data = matched.slice(offset, offset + limit);

  return {
    data,
    pagination: {
      page,
      limit,
      totalCount,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

export async function readBackupFileByLogId(
  logId: number
): Promise<{ filename: string; content: string; log: BackupLog }> {
  const db = await readDb();
  const log = db.backupLogs.find((b) => b.id === Number(logId));
  if (!log) {
    const err = new Error('Registro de respaldo no encontrado en el historial.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 404;
    throw err;
  }
  if (!log.archivoNombre || !FULL_BACKUP_FILENAME_RE.test(log.archivoNombre)) {
    const err = new Error(
      'Este respaldo fue descargado directamente en el navegador y no posee copia archivada en disco del servidor.'
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const resolved = resolveConfinedBackupPath(log.archivoNombre);
  if (!fs.existsSync(resolved)) {
    const err = new Error(
      'El archivo de respaldo ya no se encuentra disponible en el disco del servidor.'
    ) as Error & { statusCode?: number };
    err.statusCode = 404;
    throw err;
  }

  const content = await fs.promises.readFile(resolved, 'utf-8');
  return { filename: log.archivoNombre, content, log };
}

function buildFullBackupPackageInMemory(
  db: DatabaseState,
  options?: {
    archivoSugerido?: string;
    authorInfo?: {
      id?: number;
      email?: string;
      nombre?: string;
      rol?: string;
    };
  }
) {
  const nowIso = new Date().toISOString();
  const archivoSugerido =
    options?.archivoSugerido || `backup_eduasist_${getLocalTodayDateString()}_${Date.now()}.json`;

  const configSummary = buildConfiguracionSummary(db);
  const cleanConfiguracion = deduplicateConfigEntries(db.configuracionInstitucional);
  if (!cleanConfiguracion.some((c) => c.clave === 'ano_lectivo' && String(c.valor || '').trim())) {
    cleanConfiguracion.push({
      idConfig: nextNumericId(cleanConfiguracion, (c) => c.idConfig),
      clave: 'ano_lectivo',
      valor: configSummary.anoLectivo,
      descripcion: 'Año lectivo escolar vigente',
      updatedAt: nowIso,
    });
  }
  if (!cleanConfiguracion.some((c) => c.clave === 'nombre_institucion' && String(c.valor || '').trim())) {
    cleanConfiguracion.push({
      idConfig: nextNumericId(cleanConfiguracion, (c) => c.idConfig),
      clave: 'nombre_institucion',
      valor: configSummary.nombreInstitucion,
      descripcion: 'Nombre oficial del plantel',
      updatedAt: nowIso,
    });
  }

  const data = structuredClone({
    configuracionInstitucional: cleanConfiguracion,
    recesosInstitucionales: db.recesosInstitucionales,
    entradasInstitucionales: db.entradasInstitucionales,
    salidasInstitucionales: db.salidasInstitucionales,
    lapsosEscolares: db.lapsosEscolares,
    diasNoLaborables: db.diasNoLaborables,
    anosEscolares: db.anosEscolares,
    secciones: db.secciones,
    materias: db.materias,
    docenteMaterias: db.docenteMaterias,
    suplenciasDocentes: db.suplenciasDocentes,
    representantes: db.representantes,
    estudiantes: db.estudiantes,
    asistencia: db.asistencia,
    resumenesAsistencia: db.resumenesAsistencia,
    horarios: db.horarios,
    users: db.users,
    notificacionesRepresentante: db.notificacionesRepresentante,
    auditLogs: db.auditLogs,
    backupLogs: db.backupLogs,
    pushSubscriptions: db.pushSubscriptions,
    milestoneDispatches: db.milestoneDispatches,
    telegramConfig: normalizeTelegramConfig(
      db.telegramConfig,
      resolveInstitutionIdentityInDb(db)
    ),
  });
  const checksumSha256 = computeBackupChecksum(data);

  const resumenConteos = {
    configuracion: data.configuracionInstitucional.length,
    recesos: data.recesosInstitucionales.length,
    entradas: data.entradasInstitucionales.length,
    salidas: data.salidasInstitucionales.length,
    lapsosEscolares: data.lapsosEscolares.length,
    diasNoLaborables: data.diasNoLaborables.length,
    anosEscolares: data.anosEscolares.length,
    secciones: data.secciones.length,
    materias: data.materias.length,
    asignacionesDocentes: data.docenteMaterias.length,
    suplenciasDocentes: data.suplenciasDocentes.length,
    representantes: data.representantes.length,
    estudiantes: data.estudiantes.length,
    asistencias: data.asistencia.length,
    resumenesAsistencia: data.resumenesAsistencia.length,
    horarios: data.horarios.length,
    usuariosPersonal: data.users.length,
    notificacionesRepresentante: data.notificacionesRepresentante.length,
    logsAuditoria: data.auditLogs.length,
    logsBackups: data.backupLogs.length,
    suscripcionesPush: data.pushSubscriptions.length,
    hitosDespachados: data.milestoneDispatches.length,
  };

  const totalRegistros = Object.values(resumenConteos).reduce((acc, n) => acc + n, 0);

  const backupPayload = {
    metadata: {
      sistema: 'EduAsist - Sistema de Control de Asistencia Escolar',
      version: '1.1.0',
      fechaGeneracion: nowIso,
      archivoSugerido,
      nombreInstitucion: configSummary.nombreInstitucion,
      anoLectivo: configSummary.anoLectivo,
      generadoPor: {
        id: options?.authorInfo?.id,
        email: options?.authorInfo?.email || 'director@eduasist.edu',
        rol: options?.authorInfo?.rol || 'director',
      },
      checksumSha256,
      resumenConteos,
    },
    data,
  };

  const serialized = JSON.stringify(backupPayload, null, 2);
  const tamanoBytes = Buffer.byteLength(serialized, 'utf8');

  return {
    nowIso,
    archivoSugerido,
    configSummary,
    checksumSha256,
    resumenConteos,
    totalRegistros,
    backupPayload,
    serialized,
    tamanoBytes,
  };
}

async function archiveBackupFileAtomically(
  archivoSugerido: string,
  serialized: string,
  maxKeep: number = 10
): Promise<boolean> {
  try {
    const targetPath = resolveConfinedBackupPath(archivoSugerido);
    await fs.promises.mkdir(BACKUPS_DIR, { recursive: true });
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    let fh: fs.promises.FileHandle | null = null;
    try {
      fh = await fs.promises.open(tmpPath, 'w');
      await fh.writeFile(serialized, 'utf-8');
      await fh.sync();
      await fh.close();
      fh = null;
      await fs.promises.rename(tmpPath, targetPath);
    } catch (writeErr) {
      if (fh) await fh.close().catch(() => {});
      await fs.promises.unlink(tmpPath).catch(() => {});
      throw writeErr;
    }

    const entries = await fs.promises.readdir(BACKUPS_DIR, { withFileTypes: true });
    const fullFiles: Array<{ name: string; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (entry.isFile() && FULL_BACKUP_FILENAME_RE.test(entry.name)) {
        const stat = await fs.promises.stat(path.join(BACKUPS_DIR, entry.name)).catch(() => null);
        if (stat) fullFiles.push({ name: entry.name, mtimeMs: stat.mtimeMs });
      }
    }
    fullFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const old of fullFiles.slice(maxKeep)) {
      await fs.promises.unlink(resolveConfinedBackupPath(old.name)).catch(() => {});
    }
    return true;
  } catch (diskErr) {
    console.warn('[LocalDB] No se pudo archivar respaldo completo en BACKUPS_DIR:', diskErr);
    return false;
  }
}

export async function createFullDatabaseBackup(authorInfo?: {
  id?: number;
  email?: string;
  nombre?: string;
  rol?: string;
  ipOrigen?: string | null;
  userAgent?: string | null;
}) {
  return withWriteLock(async (db) => {
    const built = buildFullBackupPackageInMemory(db, { authorInfo });

    // Persistir copia completa en BACKUPS_DIR con rotación atómica para descarga y auto-recuperación
    await archiveBackupFileAtomically(built.archivoSugerido, built.serialized, 10);

    const backupLogEntry = appendBackupLogInMemory(db, {
      fechaHora: built.nowIso,
      usuarioId: authorInfo?.id ?? null,
      usuarioNombre: resolveBackupAuthorName(db, authorInfo),
      usuarioEmail: authorInfo?.email ?? null,
      tipo: 'completo',
      origen: 'manual',
      estado: 'exitoso',
      tamanoBytes: built.tamanoBytes,
      totalRegistros: built.totalRegistros,
      checksum: built.checksumSha256,
      archivoNombre: built.archivoSugerido,
      nombreInstitucion: built.configSummary.nombreInstitucion,
    });

    appendAuditLogInMemory(db, {
      idUsuario: authorInfo?.id ?? null,
      emailOCedula: authorInfo?.email ?? null,
      rol: authorInfo?.rol ?? 'director',
      ipOrigen: authorInfo?.ipOrigen ?? null,
      userAgent: authorInfo?.userAgent ?? null,
      accion: 'BACKUP_BASE_DATOS_EXPORTADO',
      entidad: 'DATABASE',
      idEntidad: 'full_backup',
      detalles: {
        backupLogId: backupLogEntry.id,
        archivoNombre: built.archivoSugerido,
        nombreInstitucion: built.configSummary.nombreInstitucion,
        anoLectivo: built.configSummary.anoLectivo,
        tamanoBytes: built.tamanoBytes,
        totalRegistros: built.totalRegistros,
        checksumSha256: built.checksumSha256,
        conteos: built.resumenConteos,
      },
    });

    return built.backupPayload;
  });
}

export async function restoreFullDatabaseBackup(
  backupPayload: any,
  operatorContext?: {
    id?: number;
    email?: string;
    rol?: string;
    ipOrigen?: string | null;
    userAgent?: string | null;
  }
) {
  if (!backupPayload || !backupPayload.data || typeof backupPayload.data !== 'object') {
    throw new Error('Archivo de respaldo inválido o estructura de datos corrupta.');
  }

  const providedChecksum = String(backupPayload.metadata?.checksumSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedChecksum)) {
    throw new Error(
      'Integridad no verificable: el archivo de respaldo no contiene un checksum SHA-256 válido.'
    );
  }

  const expectedChecksum = computeBackupChecksum(backupPayload.data);
  const checksumMatches = crypto.timingSafeEqual(
    Buffer.from(providedChecksum, 'hex'),
    Buffer.from(expectedChecksum, 'hex')
  );
  if (!checksumMatches) {
    throw new Error(
      'Integridad comprometida: el checksum SHA-256 del respaldo no coincide con su contenido.'
    );
  }

  return withWriteLock(async (db) => {
    const operatingDirector =
      operatorContext?.id != null
        ? db.users.find((u) => u.id === Number(operatorContext.id))
        : operatorContext?.email
        ? db.users.find((u) => u.email.toLowerCase() === operatorContext.email!.toLowerCase())
        : undefined;

    // Respaldo preventivo automático previo a la restauración en ${resolvedDataDir}/backups
    const preRestoreSnapshot = buildFullBackupPackageInMemory(db, {
      archivoSugerido: `backup_eduasist_previo_restauracion_${getLocalTodayDateString()}_${Date.now()}.json`,
      authorInfo: {
        id: operatingDirector?.id ?? operatorContext?.id,
        email: operatingDirector?.email ?? operatorContext?.email,
        rol: operatingDirector?.rol ?? operatorContext?.rol ?? 'director',
      },
    });
    const archivedPreRestore = await archiveBackupFileAtomically(
      preRestoreSnapshot.archivoSugerido,
      preRestoreSnapshot.serialized,
      10
    );
    if (archivedPreRestore) {
      appendBackupLogInMemory(db, {
        fechaHora: preRestoreSnapshot.nowIso,
        usuarioId: operatingDirector?.id ?? operatorContext?.id ?? null,
        usuarioNombre: resolveBackupAuthorName(db, {
          id: operatingDirector?.id ?? operatorContext?.id,
          email: operatingDirector?.email ?? operatorContext?.email,
        }),
        usuarioEmail: operatingDirector?.email ?? operatorContext?.email ?? null,
        tipo: 'completo',
        origen: 'manual',
        estado: 'exitoso',
        tamanoBytes: preRestoreSnapshot.tamanoBytes,
        totalRegistros: preRestoreSnapshot.totalRegistros,
        checksum: preRestoreSnapshot.checksumSha256,
        archivoNombre: preRestoreSnapshot.archivoSugerido,
        nombreInstitucion: preRestoreSnapshot.configSummary.nombreInstitucion,
      });
    }

    // Política explícita de colecciones auxiliares:
    // - Si el respaldo trae la colección, se restaura filtrando huérfanos contra representantes vigentes.
    // - backupLogs actuales del servidor se fusionan para no perder trazabilidad de copias locales en disco.
    const backupData = backupPayload.data;
    const restoredRepIds = new Set(
      Array.isArray(backupData.representantes)
        ? backupData.representantes.map((r: any) => Number(r.idRepresentante))
        : []
    );
    const mergedBackupLogsMap = new Map<string, BackupLog>();
    for (const item of [...db.backupLogs, ...(Array.isArray(backupData.backupLogs) ? backupData.backupLogs : [])]) {
      if (!item) continue;
      const key = `${item.fechaHora}|${item.archivoNombre || item.id}`;
      if (!mergedBackupLogsMap.has(key)) {
        mergedBackupLogsMap.set(key, item);
      }
    }

    const rawBackupConfigList = deduplicateConfigEntries(backupData.configuracionInstitucional);
    const hasBackupNombre = rawBackupConfigList.some(
      (c) => c.clave === 'nombre_institucion' && String(c.valor || '').trim().length > 0
    );
    const hasBackupAno = rawBackupConfigList.some(
      (c) => c.clave === 'ano_lectivo' && String(c.valor || '').trim().length > 0
    );
    const metadataNombreInstitucion =
      typeof backupPayload.metadata?.nombreInstitucion === 'string'
        ? backupPayload.metadata.nombreInstitucion.trim()
        : '';
    const metadataAnoLectivo =
      typeof backupPayload.metadata?.anoLectivo === 'string'
        ? backupPayload.metadata.anoLectivo.trim()
        : '';

    if (!hasBackupNombre && metadataNombreInstitucion) {
      rawBackupConfigList.push({
        idConfig: nextNumericId(rawBackupConfigList, (c) => c.idConfig),
        clave: 'nombre_institucion',
        valor: metadataNombreInstitucion,
        descripcion: 'Nombre oficial del plantel',
        updatedAt: new Date().toISOString(),
      });
    }
    if (!hasBackupAno && metadataAnoLectivo) {
      rawBackupConfigList.push({
        idConfig: nextNumericId(rawBackupConfigList, (c) => c.idConfig),
        clave: 'ano_lectivo',
        valor: metadataAnoLectivo,
        descripcion: 'Año lectivo escolar vigente',
        updatedAt: new Date().toISOString(),
      });
    }

    const normalized = await normalizeAndEnsureIntegrity({
      ...backupData,
      configuracionInstitucional: rawBackupConfigList,
      auditLogs: Array.isArray(backupData.auditLogs) ? backupData.auditLogs : db.auditLogs,
      backupLogs: Array.from(mergedBackupLogsMap.values()).slice(0, 500),
      pushSubscriptions: Array.isArray(backupData.pushSubscriptions)
        ? backupData.pushSubscriptions.filter((p: any) => restoredRepIds.has(Number(p.idRepresentante)))
        : db.pushSubscriptions.filter((p) => restoredRepIds.has(p.idRepresentante)),
      pushRotationHistory: Array.isArray(backupData.pushRotationHistory)
        ? backupData.pushRotationHistory.filter((h: any) => restoredRepIds.has(Number(h.idRepresentante)))
        : [],
      milestoneDispatches: Array.isArray(backupData.milestoneDispatches)
        ? backupData.milestoneDispatches
        : db.milestoneDispatches,
      notificacionesRepresentante: Array.isArray(backupData.notificacionesRepresentante)
        ? backupData.notificacionesRepresentante.filter((n: any) => restoredRepIds.has(Number(n.idRepresentante)))
        : db.notificacionesRepresentante.filter((n) => restoredRepIds.has(n.idRepresentante)),
      resumenesAsistencia: Array.isArray(backupData.resumenesAsistencia)
        ? backupData.resumenesAsistencia
        : [],
      telegramConfig:
        backupData.telegramConfig && typeof backupData.telegramConfig === 'object'
          ? (backupData.telegramConfig as TelegramInstitutionalConfig)
          : db.telegramConfig,
      vapidKeys: db.vapidKeys,
    });

    // Preservar al Director activo que ejecuta la restauración para evitar pérdida de acceso o sesión vigente
    if (operatingDirector && operatingDirector.rol === 'director') {
      const idxById = normalized.users.findIndex((u) => u.id === operatingDirector.id);
      const idxByEmail = normalized.users.findIndex(
        (u) => u.email.toLowerCase() === operatingDirector.email.toLowerCase()
      );

      if (idxById !== -1 && normalized.users[idxById].email.toLowerCase() === operatingDirector.email.toLowerCase()) {
        normalized.users[idxById] = {
          ...normalized.users[idxById],
          rol: 'director',
          activo: true,
        };
      } else if (idxByEmail !== -1 && idxById === -1) {
        normalized.users[idxByEmail] = {
          ...normalized.users[idxByEmail],
          id: operatingDirector.id,
          rol: 'director',
          activo: true,
        };
      } else {
        // Si el ID estaba ocupado por otro usuario distinto, reubicar al usuario en colisión manteniendo sus relaciones
        if (idxById !== -1) {
          const collidingUser = normalized.users[idxById];
          const reassignedId = nextNumericId(normalized.users, (u) => u.id);
          normalized.users[idxById] = { ...collidingUser, id: reassignedId };
          normalized.docenteMaterias = normalized.docenteMaterias.map((dm) =>
            dm.idUsuario === collidingUser.id ? { ...dm, idUsuario: reassignedId } : dm
          );
          normalized.suplenciasDocentes = normalized.suplenciasDocentes.map((s) => ({
            ...s,
            idSuplente: s.idSuplente === collidingUser.id ? reassignedId : s.idSuplente,
            idDocenteTitular:
              s.idDocenteTitular === collidingUser.id ? reassignedId : s.idDocenteTitular,
          }));
        }
        const remainingByEmailIdx = normalized.users.findIndex(
          (u) => u.email.toLowerCase() === operatingDirector.email.toLowerCase()
        );
        if (remainingByEmailIdx !== -1) {
          normalized.users.splice(remainingByEmailIdx, 1);
        }
        normalized.users.unshift({
          ...operatingDirector,
          rol: 'director',
          activo: true,
        });
      }
    }

    Object.assign(db, normalized);

    const restoredConfig = buildConfiguracionSummary(db);
    const tablasRestauradas = Object.keys(backupPayload.data).length;
    appendAuditLogInMemory(db, {
      idUsuario: operatorContext?.id ?? operatingDirector?.id ?? null,
      emailOCedula: operatorContext?.email ?? operatingDirector?.email ?? null,
      rol: operatorContext?.rol ?? operatingDirector?.rol ?? 'director',
      ipOrigen: operatorContext?.ipOrigen ?? null,
      userAgent: operatorContext?.userAgent ?? null,
      accion: 'RESTAURACION_BASE_DATOS_EJECUTADA',
      entidad: 'DATABASE',
      idEntidad: 'full_restore',
      detalles: {
        tablasRestauradas,
        nombreInstitucion: restoredConfig.nombreInstitucion,
        anoLectivo: restoredConfig.anoLectivo,
        checksumSha256: expectedChecksum,
        directorPreservado: operatingDirector?.email || null,
      },
    });

    return {
      success: true,
      mensaje: 'Base de datos restaurada correctamente desde la copia de seguridad verificada.',
      tablasRestauradas,
      nombreInstitucion: restoredConfig.nombreInstitucion,
      anoLectivo: restoredConfig.anoLectivo,
    };
  });
}

export async function resetDatabaseToMasterSeed() {
  pendingRoutineAuditLogs = [];
  if (routineAuditFlushTimer) {
    clearTimeout(routineAuditFlushTimer);
    routineAuditFlushTimer = null;
  }
  return withWriteLock(async (db) => {
    const adminHash = await bcrypt.hash(getDefaultAdminSeedPassword(), 10);
    db.asistencia = [];
    db.resumenesAsistencia = [];
    db.horarios = [];
    db.docenteMaterias = [];
    db.suplenciasDocentes = [];
    db.estudiantes = [];
    db.representantes = [];
    db.pushSubscriptions = [];
    db.pushRotationHistory = [];
    db.notificacionesRepresentante = [];
    db.users = [
      {
        id: 1,
        uid: 'usr_admin_master',
        usuario: 'admin',
        email: 'admin@eduasist.edu',
        nombre: 'Admin',
        apellidos: 'Principal',
        cedula: 'admin',
        telefono: '0414-0000000',
        rol: 'director',
        activo: true,
        passwordHash: adminHash,
        createdAt: new Date().toISOString(),
      },
    ];

    return {
      success: true,
      mensaje:
        'Sistema reiniciado a la semilla oficial con el usuario maestro Director (usuario: admin / admin@eduasist.edu).',
    };
  });
}

// ---------------------------------------------------------------------------
// 9. SUSCRIPCIONES WEB PUSH Y LLAVES VAPID PERSISTENTES
// ---------------------------------------------------------------------------
export async function getPersistedVapidKeysInDb(): Promise<PersistedVapidKeysRecord | null> {
  const db = await readDb();
  if (db.vapidKeys?.publicKey && db.vapidKeys?.privateKey) {
    return db.vapidKeys;
  }
  return null;
}

export async function savePersistedVapidKeysInDb(record: {
  publicKey: string;
  privateKey: string;
  subject: string;
}): Promise<PersistedVapidKeysRecord> {
  return withWriteLock((db) => {
    if (db.vapidKeys?.publicKey && db.vapidKeys?.privateKey) {
      return db.vapidKeys;
    }
    const saved: PersistedVapidKeysRecord = {
      publicKey: record.publicKey.trim(),
      privateKey: record.privateKey.trim(),
      subject: record.subject.trim() || 'mailto:notificaciones@eduasist.edu',
      updatedAt: new Date().toISOString(),
    };
    db.vapidKeys = saved;
    return saved;
  });
}

const MAX_PUSH_ROTATION_HISTORY = 500;
const PUSH_ROTATION_HISTORY_TTL_MS = 30 * 86_400_000;

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(String(val || ''), 'utf8').digest('hex');
}

function recordPushRotationHistoryInMemory(
  db: DatabaseState,
  records: PushSubscriptionRecord[],
  reason: 'expired_410' | 'rotated'
): void {
  if (!records.length) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoffMs = nowMs - PUSH_ROTATION_HISTORY_TTL_MS;

  const existing = (db.pushRotationHistory || []).filter((h) => {
    const t = Date.parse(h.recordedAt || '');
    return !Number.isNaN(t) && t >= cutoffMs;
  });

  const existingMap = new Map<string, PushRotationHistoryRecord>();
  for (const item of existing) {
    existingMap.set(`${item.idRepresentante}::${item.endpoint}`, item);
  }

  for (const sub of records) {
    if (!sub.endpoint || !sub.p256dh || !sub.auth) continue;
    const key = `${sub.idRepresentante}::${sub.endpoint}`;
    existingMap.delete(key);
    existingMap.set(key, {
      endpoint: sub.endpoint,
      p256dhHash: sha256Hex(sub.p256dh),
      authHash: sha256Hex(sub.auth),
      idRepresentante: Number(sub.idRepresentante),
      userAgent: sub.userAgent || null,
      reason,
      recordedAt: nowIso,
    });
  }

  const ordered = Array.from(existingMap.values()).sort((a, b) =>
    b.recordedAt.localeCompare(a.recordedAt)
  );
  db.pushRotationHistory = ordered.slice(0, MAX_PUSH_ROTATION_HISTORY);
}

export async function upsertPushSubscription(params: {
  idRepresentante: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
  vapidKeyHash?: string | null;
}): Promise<PushSubscriptionRecord> {
  return withWriteLock((db) => {
    const repId = Number(params.idRepresentante);
    const nowIso = new Date().toISOString();
    const resolvedVapidHash = params.vapidKeyHash ?? null;

    // Si existen otras cuentas compartiendo el mismo endpoint físico, sincronizar llaves vigentes sin robar su idRepresentante
    for (let i = 0; i < db.pushSubscriptions.length; i++) {
      const existing = db.pushSubscriptions[i];
      if (existing.endpoint === params.endpoint && existing.idRepresentante !== repId) {
        const keysChanged = existing.p256dh !== params.p256dh || existing.auth !== params.auth;
        const hashChanged = resolvedVapidHash && existing.vapidKeyHash !== resolvedVapidHash;
        if (keysChanged || hashChanged || existing.lastAuthFailureAt) {
          db.pushSubscriptions[i] = {
            ...existing,
            p256dh: params.p256dh,
            auth: params.auth,
            userAgent: params.userAgent || existing.userAgent || null,
            vapidKeyHash: resolvedVapidHash ?? existing.vapidKeyHash ?? null,
            lastAuthFailureAt: null,
          };
        }
      }
    }

    const idx = db.pushSubscriptions.findIndex(
      (s) => s.endpoint === params.endpoint && s.idRepresentante === repId
    );
    if (idx !== -1) {
      db.pushSubscriptions[idx] = {
        ...db.pushSubscriptions[idx],
        p256dh: params.p256dh,
        auth: params.auth,
        userAgent: params.userAgent || null,
        activa: true,
        lastUsed: nowIso,
        vapidKeyHash: resolvedVapidHash ?? db.pushSubscriptions[idx].vapidKeyHash ?? null,
        lastAuthFailureAt: null,
      };
      return db.pushSubscriptions[idx];
    }
    const created: PushSubscriptionRecord = {
      idSubscription: nextNumericId(db.pushSubscriptions, (s) => s.idSubscription),
      idRepresentante: repId,
      endpoint: params.endpoint,
      p256dh: params.p256dh,
      auth: params.auth,
      userAgent: params.userAgent || null,
      activa: true,
      createdAt: nowIso,
      lastUsed: nowIso,
      vapidKeyHash: resolvedVapidHash,
      lastAuthFailureAt: null,
    };
    db.pushSubscriptions.push(created);
    return created;
  });
}

export async function deactivatePushSubscriptionForRep(
  endpoint: string,
  idRepresentante: number
): Promise<boolean> {
  return withWriteLock((db) => {
    const before = db.pushSubscriptions.length;
    db.pushSubscriptions = db.pushSubscriptions.filter(
      (s) => !(s.endpoint === endpoint && s.idRepresentante === Number(idRepresentante))
    );
    return db.pushSubscriptions.length < before;
  });
}

export async function countActiveSubscriptionsForEndpoint(
  endpoint: string,
  excludeRepId?: number
): Promise<number> {
  const db = await readDb();
  return db.pushSubscriptions.filter(
    (s) =>
      s.activa &&
      s.endpoint === endpoint &&
      (excludeRepId === undefined || s.idRepresentante !== Number(excludeRepId))
  ).length;
}

export async function getPushSubscriptionStatusForRep(
  idRepresentante: number,
  endpoint?: string | null,
  activeVapidKeyHash?: string | null
): Promise<{
  activeDevices: number;
  currentEndpointActive: boolean;
  otherAccountsOnEndpoint: number;
  vapidMismatchDetected: boolean;
  vapidKeyHash: string | null;
  lastAuthFailureAt: string | null;
}> {
  const db = await readDb();
  const repId = Number(idRepresentante);
  const activeForRep = db.pushSubscriptions.filter(
    (s) => s.activa && s.idRepresentante === repId
  );
  const cleanEndpoint = endpoint?.trim() || '';
  const matchingActiveSub = cleanEndpoint
    ? activeForRep.find((s) => s.endpoint === cleanEndpoint)
    : undefined;
  const currentEndpointActive = Boolean(matchingActiveSub);
  const otherAccountsOnEndpoint = cleanEndpoint
    ? new Set(
        db.pushSubscriptions
          .filter((s) => s.activa && s.endpoint === cleanEndpoint && s.idRepresentante !== repId)
          .map((s) => s.idRepresentante)
      ).size
    : 0;

  const hasAuthFailure = Boolean(matchingActiveSub?.lastAuthFailureAt);
  const hasKeyHashMismatch = Boolean(
    matchingActiveSub &&
      activeVapidKeyHash &&
      matchingActiveSub.vapidKeyHash &&
      matchingActiveSub.vapidKeyHash !== activeVapidKeyHash
  );
  const vapidMismatchDetected = Boolean(hasAuthFailure || hasKeyHashMismatch);

  return {
    activeDevices: activeForRep.length,
    currentEndpointActive,
    otherAccountsOnEndpoint,
    vapidMismatchDetected,
    vapidKeyHash: activeVapidKeyHash || null,
    lastAuthFailureAt: matchingActiveSub?.lastAuthFailureAt ?? null,
  };
}

export async function deletePushSubscriptionsByEndpoints(endpoints: string[]): Promise<void> {
  if (!endpoints.length) return;
  const set = new Set(endpoints);
  await withWriteLock((db) => {
    db.pushSubscriptions = db.pushSubscriptions.filter((s) => !set.has(s.endpoint));
  });
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(String(a || ''), 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(String(b || ''), 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export async function rotatePushSubscriptionByPreviousKeys(params: {
  oldEndpoint: string;
  oldP256dh: string;
  oldAuth: string;
  newEndpoint: string;
  newP256dh: string;
  newAuth: string;
  userAgent?: string | null;
  expectedRepId?: number;
  vapidKeyHash?: string | null;
}): Promise<{ rotated: boolean; idRepresentante?: number; idSubscription?: number; rotatedCount?: number }> {
  return withWriteLock((db) => {
    const activeRepIds = new Set(
      db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
    );
    const matchingRecords = db.pushSubscriptions.filter(
      (s) =>
        s.endpoint === params.oldEndpoint &&
        s.activa &&
        activeRepIds.has(s.idRepresentante) &&
        timingSafeEqualStr(s.p256dh, params.oldP256dh) &&
        timingSafeEqualStr(s.auth, params.oldAuth)
    );

    const nowIso = new Date().toISOString();

    if (matchingRecords.length > 0) {
      // Guardar el endpoint anterior en el historial de rotación por si otros clientes/pestañas reintentan
      recordPushRotationHistoryInMemory(db, matchingRecords, 'rotated');

      // Si hay sesión de representante autenticada y existen registros que coinciden en llaves previas,
      // priorizamos el registro del representante autenticado pero mantenemos actualizados los demás del mismo dispositivo físico.
      const primaryRecord =
        params.expectedRepId !== undefined
          ? matchingRecords.find((r) => r.idRepresentante === Number(params.expectedRepId)) ||
            matchingRecords[0]
          : matchingRecords[0];

      const rotatedIds = new Set(matchingRecords.map((r) => r.idSubscription));
      const rotatedRepIds = new Set(matchingRecords.map((r) => r.idRepresentante));

      // Evitar duplicados (idRepresentante, newEndpoint) si ya existía otra entrada para ese nuevo endpoint
      db.pushSubscriptions = db.pushSubscriptions.filter(
        (s) =>
          rotatedIds.has(s.idSubscription) ||
          !(s.endpoint === params.newEndpoint && rotatedRepIds.has(s.idRepresentante))
      );

      let rotatedCount = 0;
      for (let i = 0; i < db.pushSubscriptions.length; i++) {
        const s = db.pushSubscriptions[i];
        if (!rotatedIds.has(s.idSubscription)) continue;
        db.pushSubscriptions[i] = {
          ...s,
          endpoint: params.newEndpoint,
          p256dh: params.newP256dh,
          auth: params.newAuth,
          userAgent: params.userAgent || s.userAgent || null,
          activa: true,
          lastUsed: nowIso,
          vapidKeyHash: params.vapidKeyHash ?? s.vapidKeyHash ?? null,
          lastAuthFailureAt: null,
        };
        rotatedCount += 1;
      }

      if (rotatedCount === 0) {
        return { rotated: false };
      }

      return {
        rotated: true,
        idRepresentante: primaryRecord.idRepresentante,
        idSubscription: primaryRecord.idSubscription,
        rotatedCount,
      };
    }

    // Respaldo ante condición de carrera 410 Gone: validar contra historial reciente de endpoints expirados/rotados
    const cutoffMs = Date.now() - PUSH_ROTATION_HISTORY_TTL_MS;
    const oldP256dhHash = sha256Hex(params.oldP256dh);
    const oldAuthHash = sha256Hex(params.oldAuth);

    const historyMatches = (db.pushRotationHistory || []).filter((h) => {
      if (h.endpoint !== params.oldEndpoint) return false;
      if (!activeRepIds.has(h.idRepresentante)) return false;
      const recordedMs = Date.parse(h.recordedAt || '');
      if (Number.isNaN(recordedMs) || recordedMs < cutoffMs) return false;
      return (
        timingSafeEqualStr(h.p256dhHash, oldP256dhHash) &&
        timingSafeEqualStr(h.authHash, oldAuthHash)
      );
    });

    if (historyMatches.length === 0) {
      return { rotated: false };
    }

    const primaryHistory =
      params.expectedRepId !== undefined
        ? historyMatches.find((h) => h.idRepresentante === Number(params.expectedRepId)) ||
          historyMatches[0]
        : historyMatches[0];

    let primaryIdSubscription: number | undefined;
    let rotatedCount = 0;
    const seenReps = new Set<number>();

    for (const h of historyMatches) {
      if (seenReps.has(h.idRepresentante)) continue;
      seenReps.add(h.idRepresentante);

      const existingIdx = db.pushSubscriptions.findIndex(
        (s) => s.endpoint === params.newEndpoint && s.idRepresentante === h.idRepresentante
      );
      if (existingIdx !== -1) {
        db.pushSubscriptions[existingIdx] = {
          ...db.pushSubscriptions[existingIdx],
          p256dh: params.newP256dh,
          auth: params.newAuth,
          userAgent: params.userAgent || db.pushSubscriptions[existingIdx].userAgent || h.userAgent || null,
          activa: true,
          lastUsed: nowIso,
          vapidKeyHash: params.vapidKeyHash ?? db.pushSubscriptions[existingIdx].vapidKeyHash ?? null,
          lastAuthFailureAt: null,
        };
        if (h.idRepresentante === primaryHistory.idRepresentante) {
          primaryIdSubscription = db.pushSubscriptions[existingIdx].idSubscription;
        }
      } else {
        const created: PushSubscriptionRecord = {
          idSubscription: nextNumericId(db.pushSubscriptions, (s) => s.idSubscription),
          idRepresentante: h.idRepresentante,
          endpoint: params.newEndpoint,
          p256dh: params.newP256dh,
          auth: params.newAuth,
          userAgent: params.userAgent || h.userAgent || null,
          activa: true,
          createdAt: nowIso,
          lastUsed: nowIso,
          vapidKeyHash: params.vapidKeyHash ?? null,
          lastAuthFailureAt: null,
        };
        db.pushSubscriptions.push(created);
        if (h.idRepresentante === primaryHistory.idRepresentante) {
          primaryIdSubscription = created.idSubscription;
        }
      }
      rotatedCount += 1;
    }

    return {
      rotated: rotatedCount > 0,
      idRepresentante: primaryHistory.idRepresentante,
      idSubscription: primaryIdSubscription,
      rotatedCount,
    };
  });
}

export async function markPushSubscriptionsUsed(endpoints: string[]): Promise<void> {
  if (!endpoints.length) return;
  const set = new Set(endpoints);
  const nowIso = new Date().toISOString();
  await withWriteLock((db) => {
    for (let i = 0; i < db.pushSubscriptions.length; i++) {
      if (set.has(db.pushSubscriptions[i].endpoint)) {
        db.pushSubscriptions[i] = {
          ...db.pushSubscriptions[i],
          lastUsed: nowIso,
        };
      }
    }
  });
}

export async function finalizePushDispatchBatch(params: {
  expiredEndpoints?: string[];
  succeededEndpoints?: string[];
  authFailedEndpoints?: string[];
  vapidKeyHash?: string | null;
  auditEntry?: AuditLogInput | null;
}): Promise<void> {
  const expiredSet = new Set(params.expiredEndpoints || []);
  const succeededSet = new Set(params.succeededEndpoints || []);
  const authFailedSet = new Set(params.authFailedEndpoints || []);
  const hasExpired = expiredSet.size > 0;
  const hasSucceeded = succeededSet.size > 0;
  const hasAuthFailed = authFailedSet.size > 0;
  const hasAudit = Boolean(params.auditEntry);

  if (!hasExpired && !hasSucceeded && !hasAuthFailed && !hasAudit) return;

  const nowIso = new Date().toISOString();
  await withWriteLock((db) => {
    if (hasExpired) {
      const removedSubs = db.pushSubscriptions.filter((s) => expiredSet.has(s.endpoint));
      recordPushRotationHistoryInMemory(db, removedSubs, 'expired_410');
      db.pushSubscriptions = db.pushSubscriptions.filter((s) => !expiredSet.has(s.endpoint));
    }
    if (hasSucceeded || hasAuthFailed) {
      for (let i = 0; i < db.pushSubscriptions.length; i++) {
        const current = db.pushSubscriptions[i];
        if (succeededSet.has(current.endpoint)) {
          db.pushSubscriptions[i] = {
            ...current,
            lastUsed: nowIso,
            lastAuthFailureAt: null,
            ...(params.vapidKeyHash ? { vapidKeyHash: params.vapidKeyHash } : {}),
          };
        } else if (authFailedSet.has(current.endpoint)) {
          db.pushSubscriptions[i] = {
            ...current,
            lastAuthFailureAt: nowIso,
          };
        }
      }
    }
    if (params.auditEntry) {
      appendAuditLogInMemory(db, params.auditEntry);
    }
  });
}

export async function getPushSubscriptionsCountForRep(idRepresentante: number): Promise<number> {
  const db = await readDb();
  return db.pushSubscriptions.filter(
    (s) => s.idRepresentante === Number(idRepresentante) && s.activa
  ).length;
}

export async function getPushSubscriptionsForRep(
  idRepresentante: number
): Promise<PushSubscriptionRecord[]> {
  const db = await readDb();
  return db.pushSubscriptions.filter(
    (s) => s.idRepresentante === Number(idRepresentante) && s.activa
  );
}

export async function getPushDispatchPayloadForBatch(
  idMateria: number,
  records: Array<{
    idEstudiante: number;
    estado: string;
    horaEntrada?: string;
    motivoJustificacion?: string | null;
  }>
) {
  const db = await readDb();
  const mat = db.materias.find((m) => m.idMateria === Number(idMateria));
  const estMap = new Map(db.estudiantes.map((e) => [e.idEstudiante, e]));
  const activeRepIds = new Set(
    db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
  );

  const resolvedRecords = records
    .map((r) => {
      const est = estMap.get(Number(r.idEstudiante));
      if (!est || !activeRepIds.has(est.idRepresentante)) return null;
      return {
        idEstudiante: est.idEstudiante,
        estado: r.estado,
        horaEntrada: r.horaEntrada,
        motivoJustificacion: r.motivoJustificacion ?? null,
        idRepresentante: est.idRepresentante,
        estudianteNombre: `${est.nombres} ${est.apellidos}`.trim(),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const repIds = new Set(resolvedRecords.map((r) => r.idRepresentante));
  const rawSubs = db.pushSubscriptions.filter((s) => s.activa && repIds.has(s.idRepresentante));
  const subscriptions = Array.from(
    new Map(
      rawSubs.map((s) => [
        `${s.idRepresentante}::${s.endpoint}`,
        {
          idRepresentante: s.idRepresentante,
          endpoint: s.endpoint,
          p256dh: s.p256dh,
          auth: s.auth,
        },
      ])
    ).values()
  );

  return {
    idMateria: Number(idMateria),
    nombreMateria: mat?.nombreMateria || 'Asignatura',
    records: resolvedRecords,
    subscriptions,
  };
}

export async function getEntradasPushDispatchPayload(idEntrada: number) {
  const db = await readDb();
  const entradaRaw = db.entradasInstitucionales.find((e) => e.idEntrada === Number(idEntrada));
  if (!entradaRaw) {
    throw new Error('Configuración de hora de entrada no encontrada.');
  }

  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const activeRepIds = new Set(
    db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
  );
  const nombreNivel = entradaRaw.idAno
    ? anoMap.get(Number(entradaRaw.idAno)) || 'Año Escolar'
    : 'Toda la institución';

  const entrada: EntradaInstitucional = {
    ...entradaRaw,
    idAno: entradaRaw.idAno != null && Number(entradaRaw.idAno) > 0 ? Number(entradaRaw.idAno) : null,
    nombreNivel,
  };

  const matchingEstudiantes = db.estudiantes.filter(
    (est) =>
      est.estadoAcademico !== 'EGRESADO' &&
      est.estadoAcademico !== 'RETIRADO' &&
      est.idAnoActual != null &&
      activeRepIds.has(est.idRepresentante) &&
      (!entrada.idAno || est.idAnoActual === entrada.idAno)
  );

  const groupedByRep = new Map<
    number,
    {
      idRepresentante: number;
      estudiantes: Array<{ idEstudiante: number; nombre: string }>;
    }
  >();

  for (const est of matchingEstudiantes) {
    if (!est.idRepresentante) continue;
    let bucket = groupedByRep.get(est.idRepresentante);
    if (!bucket) {
      bucket = { idRepresentante: est.idRepresentante, estudiantes: [] };
      groupedByRep.set(est.idRepresentante, bucket);
    }
    bucket.estudiantes.push({
      idEstudiante: est.idEstudiante,
      nombre: `${est.nombres} ${est.apellidos}`.trim(),
    });
  }

  const targets = Array.from(groupedByRep.values());
  const repIds = new Set(targets.map((t) => t.idRepresentante));

  const rawSubs = db.pushSubscriptions.filter((s) => s.activa && repIds.has(s.idRepresentante));
  const subscriptions = Array.from(
    new Map(
      rawSubs.map((s) => [
        `${s.idRepresentante}::${s.endpoint}`,
        {
          idRepresentante: s.idRepresentante,
          endpoint: s.endpoint,
          p256dh: s.p256dh,
          auth: s.auth,
        },
      ])
    ).values()
  );

  const identity = resolveInstitutionIdentityInDb(db);

  return {
    entrada,
    institutionId: identity.institutionId,
    institutionName: identity.institutionName,
    nombreInstitucion: identity.institutionName,
    targets,
    subscriptions,
  };
}

export async function getSalidasPushDispatchPayload(idSalida: number) {
  const db = await readDb();
  const salidaRaw = db.salidasInstitucionales.find((s) => s.idSalida === Number(idSalida));
  if (!salidaRaw) {
    throw new Error('Configuración de hora de salida no encontrada.');
  }

  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const activeRepIds = new Set(
    db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
  );
  const nombreNivel = salidaRaw.idAno
    ? anoMap.get(Number(salidaRaw.idAno)) || 'Año Escolar'
    : 'Toda la institución';

  const salida: SalidaInstitucional = {
    ...salidaRaw,
    idAno: salidaRaw.idAno != null && Number(salidaRaw.idAno) > 0 ? Number(salidaRaw.idAno) : null,
    nombreNivel,
  };

  const matchingEstudiantes = db.estudiantes.filter(
    (est) =>
      est.estadoAcademico !== 'EGRESADO' &&
      est.estadoAcademico !== 'RETIRADO' &&
      est.idAnoActual != null &&
      activeRepIds.has(est.idRepresentante) &&
      (!salida.idAno || est.idAnoActual === salida.idAno)
  );

  const groupedByRep = new Map<
    number,
    {
      idRepresentante: number;
      estudiantes: Array<{ idEstudiante: number; nombre: string }>;
    }
  >();

  for (const est of matchingEstudiantes) {
    if (!est.idRepresentante) continue;
    let bucket = groupedByRep.get(est.idRepresentante);
    if (!bucket) {
      bucket = { idRepresentante: est.idRepresentante, estudiantes: [] };
      groupedByRep.set(est.idRepresentante, bucket);
    }
    bucket.estudiantes.push({
      idEstudiante: est.idEstudiante,
      nombre: `${est.nombres} ${est.apellidos}`.trim(),
    });
  }

  const targets = Array.from(groupedByRep.values());
  const repIds = new Set(targets.map((t) => t.idRepresentante));

  const rawSubs = db.pushSubscriptions.filter((s) => s.activa && repIds.has(s.idRepresentante));
  const subscriptions = Array.from(
    new Map(
      rawSubs.map((s) => [
        `${s.idRepresentante}::${s.endpoint}`,
        {
          idRepresentante: s.idRepresentante,
          endpoint: s.endpoint,
          p256dh: s.p256dh,
          auth: s.auth,
        },
      ])
    ).values()
  );

  const identity = resolveInstitutionIdentityInDb(db);

  return {
    salida,
    institutionId: identity.institutionId,
    institutionName: identity.institutionName,
    nombreInstitucion: identity.institutionName,
    targets,
    subscriptions,
  };
}

function findActiveSuplenciaForClassInDb(
  db: DatabaseState,
  params: {
    idMateria: number;
    idAno: number;
    idSeccion: number;
    idDocenteTitular?: number | null;
    fecha: string;
  }
): SuplenciaDocente | null {
  for (const sup of db.suplenciasDocentes) {
    if (!isSuplenciaVigente(sup, params.fecha)) continue;
    const suplenteUser = db.users.find(
      (u) => u.id === sup.idSuplente && u.rol === 'docente_suplente' && u.activo !== false
    );
    if (!suplenteUser) continue;
    if (params.idDocenteTitular && sup.idDocenteTitular !== params.idDocenteTitular) continue;
    if (sup.idSeccion != null && sup.idSeccion !== params.idSeccion) continue;

    const scope = resolveSuplenciaScopeInDb(sup, db);
    if (scope.materiaIds.includes(params.idMateria)) {
      return enrichSuplenciaInDb(sup, db, false);
    }
  }
  return null;
}

function formatStudentListText(nombres: string[]): string {
  if (nombres.length === 0) return 'su representado';
  if (nombres.length === 1) return nombres[0];
  if (nombres.length === 2) return `${nombres[0]} y ${nombres[1]}`;
  return `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
}

export async function notificarHoraLibreInDb(params: {
  idAno: number;
  idSeccion: number;
  idMateria: number;
  idHorario?: number | null;
  idDocenteTitular?: number | null;
  horaBloque?: string | null;
  descripcion?: string | null;
  author: Omit<AuditLogInput, 'accion' | 'entidad' | 'idEntidad' | 'detalles'>;
  actorNombre: string;
}) {
  return withWriteLock((db) => {
    if (!getActiveLapsoInMemory(db)) {
      throw new NoActiveLapsoError(NO_ACTIVE_LAPSO_NOTIFICATION_ERROR);
    }

    const idAno = Number(params.idAno);
    const idSeccion = Number(params.idSeccion);
    const idMateria = Number(params.idMateria);

    const ano = db.anosEscolares.find((a) => a.idAno === idAno);
    if (!ano) {
      throw new Error('Año escolar no encontrado.');
    }

    const seccion = db.secciones.find((s) => s.idSeccion === idSeccion);
    if (!seccion || seccion.idAno !== idAno) {
      throw new Error('La sección seleccionada no pertenece al año escolar indicado.');
    }

    const materia = db.materias.find((m) => m.idMateria === idMateria);
    if (!materia || materia.idAno !== idAno) {
      throw new Error('La asignatura seleccionada no pertenece al año escolar indicado.');
    }

    const horario =
      params.idHorario != null
        ? db.horarios.find((h) => h.idHorario === Number(params.idHorario))
        : null;
    const horaBloque =
      (params.horaBloque || '').trim() ||
      (horario ? `${horario.horaInicio.slice(0, 5)} - ${horario.horaFin.slice(0, 5)}` : '');

    // Resolver docente titular asociado
    let resolvedTitularId = params.idDocenteTitular ? Number(params.idDocenteTitular) : null;
    let docenteTitularNombre = '';
    if (resolvedTitularId) {
      const titular = db.users.find((u) => u.id === resolvedTitularId);
      if (titular) {
        docenteTitularNombre = `${titular.nombre} ${titular.apellidos}`.trim();
      }
    }
    if (!docenteTitularNombre) {
      const assignedIds = db.docenteMaterias
        .filter((dm) => dm.idMateria === idMateria)
        .map((dm) => dm.idUsuario);
      const assignedUsers = db.users.filter((u) => assignedIds.includes(u.id) && u.activo !== false);
      if (assignedUsers.length > 0) {
        if (!resolvedTitularId) resolvedTitularId = assignedUsers[0].id;
        docenteTitularNombre = assignedUsers
          .map((u) => `${u.nombre} ${u.apellidos}`.trim())
          .join(' / ');
      } else {
        docenteTitularNombre = 'Docente titular asignado';
      }
    }

    const fecha = getLocalTodayDateString();
    const horaEvento = getLocalNowTimeHHMM();

    // Regla clave de negocio: solo procede hora libre si NO existe suplente activo para esa clase
    const activeSuplencia = findActiveSuplenciaForClassInDb(db, {
      idMateria,
      idAno,
      idSeccion,
      idDocenteTitular: resolvedTitularId,
      fecha,
    });
    if (activeSuplencia) {
      const err: any = new Error(
        `No corresponde notificar hora libre: existe un docente suplente activo (${activeSuplencia.suplenteNombre || ''} ${activeSuplencia.suplenteApellidos || ''}) asignado para cubrir esta clase.`.replace(/\s+/g, ' ').trim()
      );
      err.status = 409;
      err.code = 'ACTIVE_SUBSTITUTE_EXISTS';
      throw err;
    }

    const defaultDesc =
      'Hora libre: el docente no está dando la clase programada y no tiene suplente activo asignado.';
    const descripcion = (params.descripcion || '').trim() || defaultDesc;

    const activeRepIds = new Set(
      db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
    );
    const matchingEstudiantes = db.estudiantes.filter(
      (est) =>
        est.estadoAcademico !== 'EGRESADO' &&
        est.estadoAcademico !== 'RETIRADO' &&
        est.idAnoActual === idAno &&
        est.idSeccion === idSeccion &&
        activeRepIds.has(est.idRepresentante)
    );

    const groupedByRep = new Map<
      number,
      {
        idRepresentante: number;
        estudiantes: Array<{ idEstudiante: number; nombre: string }>;
      }
    >();

    for (const est of matchingEstudiantes) {
      let bucket = groupedByRep.get(est.idRepresentante);
      if (!bucket) {
        bucket = { idRepresentante: est.idRepresentante, estudiantes: [] };
        groupedByRep.set(est.idRepresentante, bucket);
      }
      bucket.estudiantes.push({
        idEstudiante: est.idEstudiante,
        nombre: `${est.nombres} ${est.apellidos}`.trim(),
      });
    }

    const targets = Array.from(groupedByRep.values());
    const alcance = `${ano.nombreNivel} - Sección ${seccion.nombreSeccion}`;
    const titulo = `Hora Libre • ${alcance}`;

    const inboxItems: NotificacionRepresentanteInput[] = targets.map((target) => {
      const studentNames = formatStudentListText(target.estudiantes.map((e) => e.nombre));
      const baseMsg = `Se informa que ${studentNames} (${alcance}) se encuentra en hora libre en ${materia.nombreMateria}${horaBloque ? ` (${horaBloque})` : ''} porque ${docenteTitularNombre} no está impartiendo la clase programada y no cuenta con suplente activo.`;
      const mensaje =
        descripcion !== defaultDesc ? `${baseMsg} Detalle: ${descripcion}` : baseMsg;

      return {
        idRepresentante: target.idRepresentante,
        tipo: 'hora_libre',
        titulo,
        mensaje,
        fechaEvento: fecha,
        horaEvento,
        metadata: {
          idAno,
          nombreNivel: ano.nombreNivel,
          idSeccion,
          nombreSeccion: seccion.nombreSeccion,
          idMateria,
          nombreMateria: materia.nombreMateria,
          ...(horario ? { idHorario: horario.idHorario } : {}),
          docenteTitularNombre,
          motivo: descripcion,
          alcance,
        },
      };
    });

    const createdInbox = appendNotificacionesBatchInMemory(db, inboxItems);

    appendAuditLogInMemory(db, {
      ...params.author,
      accion: 'HORA_LIBRE_NOTIFICADA',
      entidad: 'notificaciones_hora_libre',
      idEntidad: `${idAno}-${idSeccion}-${idMateria}`,
      detalles: {
        tipoEvento: 'hora_libre',
        descripcionEvento: `Hora libre: ${docenteTitularNombre} no está dando la clase programada de ${materia.nombreMateria} (${alcance}) y no tiene suplente activo.`,
        motivo: descripcion,
        idAno,
        nombreNivel: ano.nombreNivel,
        idSeccion,
        nombreSeccion: seccion.nombreSeccion,
        idMateria,
        nombreMateria: materia.nombreMateria,
        idHorario: horario?.idHorario ?? null,
        horaBloque: horaBloque || null,
        idDocenteTitular: resolvedTitularId,
        docenteTitularNombre,
        fecha,
        horaEvento,
        totalEstudiantes: matchingEstudiantes.length,
        totalRepresentantes: targets.length,
        notificacionesBandejaCreadas: createdInbox.length,
        ejecutadoPorNombre: params.actorNombre,
        ejecutadoPorRol: params.author.rol ?? null,
      },
    });

    const repIds = new Set(targets.map((t) => t.idRepresentante));
    const rawSubs = db.pushSubscriptions.filter((s) => s.activa && repIds.has(s.idRepresentante));
    const subscriptions = Array.from(
      new Map(
        rawSubs.map((s) => [
          `${s.idRepresentante}::${s.endpoint}`,
          {
            idRepresentante: s.idRepresentante,
            endpoint: s.endpoint,
            p256dh: s.p256dh,
            auth: s.auth,
          },
        ])
      ).values()
    );

    const identity = resolveInstitutionIdentityInDb(db);

    return {
      fecha,
      horaEvento,
      idAno,
      nombreNivel: ano.nombreNivel,
      idSeccion,
      nombreSeccion: seccion.nombreSeccion,
      idMateria,
      nombreMateria: materia.nombreMateria,
      horaBloque: horaBloque || null,
      docenteTitularNombre,
      descripcion,
      institutionId: identity.institutionId,
      institutionName: identity.institutionName,
      nombreInstitucion: identity.institutionName,
      totalEstudiantes: matchingEstudiantes.length,
      targets,
      subscriptions,
    };
  });
}

export async function getEligibleRepresentantesForMilestones(): Promise<number[]> {
  const db = await readDb();
  const activeAnoIds = new Set(
    db.anosEscolares.filter((a) => a.activo !== false).map((a) => a.idAno)
  );
  const activeRepIds = new Set(
    db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
  );

  const eligibleRepIds = new Set<number>();
  for (const est of db.estudiantes) {
    if (!est.idRepresentante || !activeRepIds.has(est.idRepresentante)) continue;
    if (est.estadoAcademico === 'EGRESADO' || est.estadoAcademico === 'RETIRADO' || est.idAnoActual == null) continue;
    if (activeAnoIds.size === 0 || activeAnoIds.has(est.idAnoActual)) {
      eligibleRepIds.add(est.idRepresentante);
    }
  }
  return Array.from(eligibleRepIds);
}

export async function getMilestonePushTargets(): Promise<{
  targetRepresentantes: number;
  targetDevices: number;
  eligibleRepresentanteIds: number[];
  subscriptions: Array<{
    idRepresentante: number;
    endpoint: string;
    p256dh: string;
    auth: string;
  }>;
}> {
  const db = await readDb();
  const eligibleRepIdsList = await getEligibleRepresentantesForMilestones();
  const eligibleRepIds = new Set(eligibleRepIdsList);

  const rawSubs = db.pushSubscriptions.filter(
    (s) => s.activa && eligibleRepIds.has(s.idRepresentante)
  );
  const uniqueSubs = Array.from(
    new Map(
      rawSubs.map((s) => [
        `${s.idRepresentante}::${s.endpoint}`,
        {
          idRepresentante: s.idRepresentante,
          endpoint: s.endpoint,
          p256dh: s.p256dh,
          auth: s.auth,
        },
      ])
    ).values()
  );

  const uniqueSubscribedReps = new Set(uniqueSubs.map((s) => s.idRepresentante));
  const uniquePhysicalDevices = new Set(uniqueSubs.map((s) => s.endpoint));

  return {
    targetRepresentantes: uniqueSubscribedReps.size,
    targetDevices: uniquePhysicalDevices.size,
    eligibleRepresentanteIds: eligibleRepIdsList,
    subscriptions: uniqueSubs,
  };
}

function hasMilestoneDispatchInDb(
  db: DatabaseState,
  date: string,
  tipo: 'entrada' | 'receso' | 'salida',
  trigger: 'auto' | 'manual',
  institution?: { institutionId?: string | null; institutionName?: string | null }
): boolean {
  const targetId = normalizeInstitutionToken(institution?.institutionId);
  const targetName = normalizeInstitutionToken(institution?.institutionName);
  return db.milestoneDispatches.some((d) => {
    if (d.date !== date || d.tipo !== tipo || d.trigger !== trigger) return false;
    const recId = normalizeInstitutionToken(d.institutionId);
    const recName = normalizeInstitutionToken(d.institutionName);
    if (!recId && !recName) return true;
    if (targetId && recId && recId !== targetId) return false;
    if (targetName && recName && recName !== targetName) return false;
    return true;
  });
}

export async function recordMilestoneDispatch(
  entry: MilestoneDispatchRecord,
  auditEntry?: AuditLogInput | null
): Promise<void> {
  await withWriteLock((db) => {
    db.milestoneDispatches.unshift(entry);
    if (db.milestoneDispatches.length > 100) {
      db.milestoneDispatches = db.milestoneDispatches.slice(0, 100);
    }
    if (auditEntry) {
      appendAuditLogInMemory(db, auditEntry);
    }
  });
}

export async function tryClaimAutoMilestoneDispatch(params: {
  date: string;
  tipo: 'entrada' | 'receso' | 'salida';
  sentAt: string;
  targetReps: number;
  institutionId?: string | null;
  institutionName?: string | null;
}): Promise<{ claimed: boolean }> {
  return withWriteLock((db) => {
    const already = hasMilestoneDispatchInDb(db, params.date, params.tipo, 'auto', {
      institutionId: params.institutionId,
      institutionName: params.institutionName,
    });
    if (already) return { claimed: false };

    const claimEntry: MilestoneDispatchRecord = {
      date: params.date,
      tipo: params.tipo,
      sentAt: params.sentAt,
      sent: 0,
      failed: 0,
      targetReps: params.targetReps,
      trigger: 'auto',
      institutionId: params.institutionId || null,
      institutionName: params.institutionName || null,
    };
    db.milestoneDispatches.unshift(claimEntry);
    if (db.milestoneDispatches.length > 100) {
      db.milestoneDispatches = db.milestoneDispatches.slice(0, 100);
    }
    return { claimed: true };
  });
}

export async function updateMilestoneDispatchResult(
  entry: MilestoneDispatchRecord,
  auditEntry?: AuditLogInput | null
): Promise<void> {
  await withWriteLock((db) => {
    if (entry.trigger === 'auto') {
      const targetId = normalizeInstitutionToken(entry.institutionId);
      const targetName = normalizeInstitutionToken(entry.institutionName);
      const existingIdx = db.milestoneDispatches.findIndex((d) => {
        if (d.date !== entry.date || d.tipo !== entry.tipo || d.trigger !== 'auto') return false;
        const recId = normalizeInstitutionToken(d.institutionId);
        const recName = normalizeInstitutionToken(d.institutionName);
        if (!recId && !recName) return true;
        if (targetId && recId && recId !== targetId) return false;
        if (targetName && recName && recName !== targetName) return false;
        return true;
      });
      if (existingIdx !== -1) {
        db.milestoneDispatches[existingIdx] = {
          ...db.milestoneDispatches[existingIdx],
          ...entry,
        };
      } else {
        db.milestoneDispatches.unshift(entry);
        if (db.milestoneDispatches.length > 100) {
          db.milestoneDispatches = db.milestoneDispatches.slice(0, 100);
        }
      }
    } else {
      db.milestoneDispatches.unshift(entry);
      if (db.milestoneDispatches.length > 100) {
        db.milestoneDispatches = db.milestoneDispatches.slice(0, 100);
      }
    }

    if (auditEntry) {
      appendAuditLogInMemory(db, auditEntry);
    }
  });
}

export async function hasMilestoneDispatchedToday(
  date: string,
  tipo: 'entrada' | 'receso' | 'salida',
  trigger: 'auto' | 'manual',
  institution?: { institutionId?: string | null; institutionName?: string | null }
): Promise<boolean> {
  const db = await readDb();
  return hasMilestoneDispatchInDb(db, date, tipo, trigger, institution);
}

export async function getMilestoneDispatches(
  limit: number = 20
): Promise<MilestoneDispatchRecord[]> {
  const db = await readDb();
  return db.milestoneDispatches.slice(0, Math.max(1, limit));
}

// ---------------------------------------------------------------------------
// 10. BANDEJA DE NOTIFICACIONES PERSISTENTES PARA REPRESENTANTES
// ---------------------------------------------------------------------------
const MAX_NOTIFICATIONS_PER_REP = 100;
const MAX_NOTIFICATIONS_GLOBAL = 12000;
const PROTECTED_RECENT_NOTIFS_PER_REP = 15;

export interface NotificacionRepresentanteInput {
  idRepresentante: number;
  tipo: TipoNotificacionRepresentante;
  titulo: string;
  mensaje: string;
  fechaEvento: string;
  horaEvento: string;
  metadata?: NotificacionRepresentante['metadata'];
}

function compareNotificacionesNewestFirst(
  a: NotificacionRepresentante,
  b: NotificacionRepresentante
): number {
  const aMs = Date.parse(a.createdAt || '');
  const bMs = Date.parse(b.createdAt || '');
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && bMs !== aMs) {
    return bMs - aMs;
  }
  return b.createdAt.localeCompare(a.createdAt) || b.idNotificacion - a.idNotificacion;
}

function appendNotificacionesBatchInMemory(
  db: DatabaseState,
  items: NotificacionRepresentanteInput[]
): NotificacionRepresentante[] {
  if (!items || items.length === 0) return [];
  const activeRepIds = new Set(
    db.representantes.filter((r) => r.activo !== false).map((r) => r.idRepresentante)
  );
  const nowIso = new Date().toISOString();
  let nextId = nextNumericId(db.notificacionesRepresentante, (n) => n.idNotificacion);
  const createdList: NotificacionRepresentante[] = [];

  for (const item of items) {
    const repId = Number(item.idRepresentante);
    if (!activeRepIds.has(repId)) continue;

    const created: NotificacionRepresentante = {
      idNotificacion: nextId++,
      idRepresentante: repId,
      tipo: item.tipo,
      titulo: String(item.titulo || 'Notificación Escolar').trim(),
      mensaje: String(item.mensaje || '').trim(),
      fechaEvento: String(item.fechaEvento || '').trim(),
      horaEvento: String(item.horaEvento || '').trim(),
      leida: false,
      leidaAt: null,
      createdAt: nowIso,
      ...(item.metadata ? { metadata: item.metadata } : {}),
    };
    db.notificacionesRepresentante.unshift(created);
    createdList.push(created);
  }

  if (createdList.length > 0) {
    // Conservar máximo MAX_NOTIFICATIONS_PER_REP por representante (ordenando más recientes primero)
    // y garantizar un piso protegido de notificaciones recientes por cada representante activo antes de podar globalmente.
    const byRep = new Map<number, NotificacionRepresentante[]>();
    for (const n of db.notificacionesRepresentante) {
      const list = byRep.get(n.idRepresentante) || [];
      list.push(n);
      byRep.set(n.idRepresentante, list);
    }

    const perRepTrimmedByRep = new Map<number, NotificacionRepresentante[]>();
    let perRepTotal = 0;

    for (const [repId, itemsForRep] of byRep.entries()) {
      const sortedRep = [...itemsForRep].sort(compareNotificacionesNewestFirst);
      let keptForRep: NotificacionRepresentante[];
      if (sortedRep.length <= MAX_NOTIFICATIONS_PER_REP) {
        keptForRep = sortedRep;
      } else {
        const unread = sortedRep.filter((n) => !n.leida);
        const read = sortedRep.filter((n) => n.leida);
        const keptUnread = unread.slice(0, MAX_NOTIFICATIONS_PER_REP);
        const remaining = Math.max(0, MAX_NOTIFICATIONS_PER_REP - keptUnread.length);
        keptForRep = [...keptUnread, ...read.slice(0, remaining)].sort(
          compareNotificacionesNewestFirst
        );
      }
      perRepTrimmedByRep.set(repId, keptForRep);
      perRepTotal += keptForRep.length;
    }

    if (perRepTotal > MAX_NOTIFICATIONS_GLOBAL) {
      const protectedIds = new Set<number>();
      const protectedList: NotificacionRepresentante[] = [];
      const overflowUnread: NotificacionRepresentante[] = [];
      const overflowRead: NotificacionRepresentante[] = [];

      // Paso 1: Proteger las más recientes (priorizando no leídas) por cada representante activo
      for (const [repId, repItems] of perRepTrimmedByRep.entries()) {
        if (!activeRepIds.has(repId)) {
          for (const item of repItems) {
            if (item.leida) overflowRead.push(item);
            else overflowUnread.push(item);
          }
          continue;
        }
        const unread = repItems.filter((n) => !n.leida);
        const read = repItems.filter((n) => n.leida);
        const floorItems = [
          ...unread.slice(0, PROTECTED_RECENT_NOTIFS_PER_REP),
          ...read.slice(0, Math.max(0, PROTECTED_RECENT_NOTIFS_PER_REP - unread.length)),
        ];
        for (const item of floorItems) {
          protectedIds.add(item.idNotificacion);
          protectedList.push(item);
        }
        for (const item of repItems) {
          if (protectedIds.has(item.idNotificacion)) continue;
          if (item.leida) overflowRead.push(item);
          else overflowUnread.push(item);
        }
      }

      if (protectedList.length >= MAX_NOTIFICATIONS_GLOBAL) {
        const pUnread = protectedList.filter((n) => !n.leida).sort(compareNotificacionesNewestFirst);
        const pRead = protectedList.filter((n) => n.leida).sort(compareNotificacionesNewestFirst);
        const keptUnread = pUnread.slice(0, MAX_NOTIFICATIONS_GLOBAL);
        const rem = Math.max(0, MAX_NOTIFICATIONS_GLOBAL - keptUnread.length);
        db.notificacionesRepresentante = [...keptUnread, ...pRead.slice(0, rem)].sort(
          compareNotificacionesNewestFirst
        );
      } else {
        const remainingBudget = MAX_NOTIFICATIONS_GLOBAL - protectedList.length;
        overflowUnread.sort(compareNotificacionesNewestFirst);
        // Eviccionar primero las notificaciones leídas más antiguas
        overflowRead.sort((a, b) => {
          const aRef = a.leidaAt || a.createdAt;
          const bRef = b.leidaAt || b.createdAt;
          return bRef.localeCompare(aRef) || b.idNotificacion - a.idNotificacion;
        });
        const keptOverflowUnread = overflowUnread.slice(0, remainingBudget);
        const remainingForRead = Math.max(0, remainingBudget - keptOverflowUnread.length);
        const keptOverflowRead = overflowRead.slice(0, remainingForRead);
        db.notificacionesRepresentante = [
          ...protectedList,
          ...keptOverflowUnread,
          ...keptOverflowRead,
        ].sort(compareNotificacionesNewestFirst);
      }
    } else {
      const merged: NotificacionRepresentante[] = [];
      for (const repItems of perRepTrimmedByRep.values()) {
        merged.push(...repItems);
      }
      db.notificacionesRepresentante = merged.sort(compareNotificacionesNewestFirst);
    }
  }

  return createdList;
}

export async function createNotificacionesRepresentanteBatch(
  items: NotificacionRepresentanteInput[]
): Promise<NotificacionRepresentante[]> {
  if (!items || items.length === 0) return [];

  return withWriteLock((db) => appendNotificacionesBatchInMemory(db, items));
}

export async function getNotificacionesRepresentante(
  idRepresentante: number,
  options?: { onlyUnread?: boolean; limit?: number }
): Promise<{ notificaciones: NotificacionRepresentante[]; unreadCount: number }> {
  const db = await readDb();
  const repId = Number(idRepresentante);
  const allForRep = db.notificacionesRepresentante
    .filter((n) => n.idRepresentante === repId)
    .sort(compareNotificacionesNewestFirst);

  const unreadCount = allForRep.reduce((acc, n) => acc + (n.leida ? 0 : 1), 0);
  const filtered = options?.onlyUnread ? allForRep.filter((n) => !n.leida) : allForRep;
  const limit = Math.min(100, Math.max(1, Number(options?.limit ?? 60)));

  return {
    notificaciones: filtered.slice(0, limit),
    unreadCount,
  };
}

export async function markNotificacionLeida(
  idRepresentante: number,
  idNotificacion: number
): Promise<NotificacionRepresentante | null> {
  return withWriteLock((db) => {
    const idx = db.notificacionesRepresentante.findIndex(
      (n) =>
        n.idNotificacion === Number(idNotificacion) &&
        n.idRepresentante === Number(idRepresentante)
    );
    if (idx === -1) return null;

    if (!db.notificacionesRepresentante[idx].leida) {
      db.notificacionesRepresentante[idx] = {
        ...db.notificacionesRepresentante[idx],
        leida: true,
        leidaAt: new Date().toISOString(),
      };
    }
    return db.notificacionesRepresentante[idx];
  });
}

export async function markTodasNotificacionesLeidas(
  idRepresentante: number
): Promise<{ updatedCount: number }> {
  return withWriteLock((db) => {
    const repId = Number(idRepresentante);
    const nowIso = new Date().toISOString();
    let updatedCount = 0;

    for (let i = 0; i < db.notificacionesRepresentante.length; i++) {
      const item = db.notificacionesRepresentante[i];
      if (item.idRepresentante === repId && !item.leida) {
        db.notificacionesRepresentante[i] = {
          ...item,
          leida: true,
          leidaAt: nowIso,
        };
        updatedCount++;
      }
    }

    return { updatedCount };
  });
}

// ---------------------------------------------------------------------------
// 11. COMPACTACIÓN, CIERRE DE AÑO LECTIVO Y POLÍTICAS DE RETENCIÓN
// ---------------------------------------------------------------------------
function normalizeAnioLabel(val: string): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s*[-–—/]\s*/g, '-')
    .replace(/\s+/g, ' ');
}

function formatCanonicalAnioLabel(val: string): string {
  const trimmed = String(val || '').trim();
  const match = trimmed.match(/^(\d{4})\s*[-–—/]\s*(\d{4})$/);
  if (match) {
    return `${match[1]} - ${match[2]}`;
  }
  return trimmed;
}

function inferAnioLectivoFromDate(
  fechaYmd: string,
  lapsos: LapsoEscolar[],
  fallbackAnio: string
): { anioLectivo: string; lapso: LapsoEscolar | null } {
  const matched = findLapsoByDate(lapsos, fechaYmd);
  if (matched) {
    return { anioLectivo: matched.anioEscolar, lapso: matched };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(fechaYmd)) {
    const year = Number(fechaYmd.slice(0, 4));
    const month = Number(fechaYmd.slice(5, 7));
    if (year > 2000 && month >= 1 && month <= 12) {
      // Calendario escolar venezolano: inicia en septiembre (mes >= 9); agosto corresponde al cierre del ciclo saliente.
      const startYear = month >= 9 ? year : year - 1;
      return { anioLectivo: `${startYear} - ${startYear + 1}`, lapso: null };
    }
  }
  return { anioLectivo: fallbackAnio, lapso: null };
}

function isStudentInactive(est: Estudiante | undefined): boolean {
  return est?.estadoAcademico === 'EGRESADO' || est?.estadoAcademico === 'RETIRADO';
}

export async function getResumenesAsistencia(filters?: {
  anioLectivo?: string;
  estudianteId?: number;
  lapsoId?: number;
  allowedAnos?: number[];
}): Promise<ResumenAsistenciaConsolidado[]> {
  const db = await readDb();
  const estMap = new Map(db.estudiantes.map((e) => [e.idEstudiante, e]));
  const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
  const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));
  const allowedSet =
    filters?.allowedAnos !== undefined ? new Set(filters.allowedAnos.map(Number)) : null;

  let list = db.resumenesAsistencia.map((r) => {
    const est = estMap.get(r.estudianteId);
    const lapso = r.lapsoId ? lapsoMap.get(r.lapsoId) : undefined;
    const nivel =
      r.nombreNivel ||
      (r.anioEscolarId ? anoMap.get(r.anioEscolarId) : undefined) ||
      (est?.estadoAcademico === 'EGRESADO'
        ? 'Egresado'
        : est?.estadoAcademico === 'RETIRADO'
        ? 'Retirado'
        : 'Histórico');
    return {
      ...r,
      estudianteCedula: r.estudianteCedula || est?.cedula,
      estudianteNombre:
        r.estudianteNombre || (est ? `${est.apellidos}, ${est.nombres}` : `Estudiante #${r.estudianteId}`),
      estadoAcademico: r.estadoAcademico || est?.estadoAcademico || 'RETIRADO',
      nombreNivel: nivel,
      lapsoNombre: r.lapsoNombre ?? lapso?.nombre ?? null,
    };
  });

  if (allowedSet) {
    list = list.filter((r) => r.anioEscolarId != null && allowedSet.has(Number(r.anioEscolarId)));
  }
  if (filters?.anioLectivo) {
    const target = normalizeAnioLabel(filters.anioLectivo);
    list = list.filter((r) => normalizeAnioLabel(r.anioLectivo) === target);
  }
  if (filters?.estudianteId) {
    list = list.filter((r) => r.estudianteId === Number(filters.estudianteId));
  }
  if (filters?.lapsoId) {
    list = list.filter((r) => r.lapsoId === Number(filters.lapsoId));
  }

  return list.sort(
    (a, b) =>
      b.anioLectivo.localeCompare(a.anioLectivo) ||
      (a.lapsoId ?? 0) - (b.lapsoId ?? 0) ||
      (a.estudianteNombre || '').localeCompare(b.estudianteNombre || '')
  );
}

const FULL_BACKUP_FILENAME_RE = /^backup_eduasist_[a-zA-Z0-9._-]+\.json$/;

function resolveConfinedBackupPath(filename: string): string {
  const safeName = String(filename || '').trim();
  if (
    !safeName ||
    safeName.includes('..') ||
    safeName.includes('/') ||
    safeName.includes('\\') ||
    !FULL_BACKUP_FILENAME_RE.test(safeName)
  ) {
    throw new Error('Nombre de archivo de respaldo inválido.');
  }
  const baseDir = path.resolve(BACKUPS_DIR);
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Ruta de archivo de respaldo fuera del directorio permitido.');
  }
  return resolved;
}

export async function ejecutarCierreAnioEscolar(
  params: CierreAnioEscolarRequest,
  authorInfo?: {
    id?: number;
    email?: string;
    nombre?: string;
    rol?: string;
    ipOrigen?: string | null;
    userAgent?: string | null;
  }
): Promise<CierreAnioEscolarResponse> {
  const runComputation = async (
    db: DatabaseState,
    mutate: boolean
  ): Promise<CierreAnioEscolarResponse> => {
    const nowIso = new Date().toISOString();
    const anoLectivoActual =
      db.configuracionInstitucional.find((c) => c.clave === 'ano_lectivo')?.valor || '2025 - 2026';
    const nuevoAnoLectivo = params.nuevoAnoLectivo?.trim()
      ? formatCanonicalAnioLabel(params.nuevoAnoLectivo)
      : undefined;
    const isSameAsActiveYear = Boolean(
      nuevoAnoLectivo && normalizeAnioLabel(nuevoAnoLectivo) === normalizeAnioLabel(anoLectivoActual)
    );
    if (mutate && isSameAsActiveYear) {
      throw new Error(
        `El nuevo año lectivo indicado ("${nuevoAnoLectivo}") coincide con el año lectivo activo actual ("${anoLectivoActual}"). Indique un período distinto para ejecutar el cierre.`
      );
    }

    const isClosingActiveYear = Boolean(nuevoAnoLectivo && !isSameAsActiveYear);
    const anoLectivoDespues = isClosingActiveYear ? nuevoAnoLectivo! : anoLectivoActual;

    const incluirInactivos = params.incluirInactivosAniosAnteriores !== false;
    const incluirLapsosCerrados = params.incluirLapsosCerrados !== false;
    const selectedLapsoIds = new Set(
      (params.lapsoIds || []).map((id) => Number(id)).filter((id) => id > 0)
    );
    const targetAnioNorm = params.anioLectivo ? normalizeAnioLabel(params.anioLectivo) : null;

    const estMap = new Map(db.estudiantes.map((e) => [e.idEstudiante, e]));
    const matMap = new Map(db.materias.map((m) => [m.idMateria, m]));
    const anoMap = new Map(db.anosEscolares.map((a) => [a.idAno, a.nombreNivel]));
    const lapsoMap = new Map(db.lapsosEscolares.map((l) => [l.id, l]));

    if (selectedLapsoIds.size > 0 && !isClosingActiveYear) {
      for (const lapsoId of selectedLapsoIds) {
        const lapsoSel = lapsoMap.get(lapsoId);
        if (lapsoSel?.activo) {
          throw new Error(
            `El lapso "${lapsoSel.nombre}" (${lapsoSel.anioEscolar}) aún se encuentra activo. Desactívelo o indique un nuevo año lectivo para cerrar el período.`
          );
        }
      }
    }

    // Advertencias preventivas previas al cierre del año escolar vigente
    const advertencias: string[] = [];
    if (isClosingActiveYear) {
      const activeStudentsCount = db.estudiantes.filter((e) => !isStudentInactive(e)).length;
      if (activeStudentsCount > 0) {
        advertencias.push(
          `Aún hay ${activeStudentsCount} estudiante(s) con estado ACTIVO sin promover o egresar para el ciclo saliente.`
        );
      }
      const activeLapsosCount = db.lapsosEscolares.filter((l) => l.activo).length;
      if (activeLapsosCount > 0) {
        advertencias.push(
          `Al confirmar el cierre se desactivará(n) ${activeLapsosCount} lapso(s) activo(s); deberá crear y activar los nuevos lapsos para ${anoLectivoDespues}.`
        );
      }
      const openSuplenciasCount = db.suplenciasDocentes.filter(
        (s) => s.activo !== false && !s.fechaFin
      ).length;
      if (openSuplenciasCount > 0) {
        advertencias.push(
          `Se cerrará(n) automáticamente ${openSuplenciasCount} suplencia(s) docente(s) activa(s) sin fecha de finalización al concluir el ciclo.`
        );
      }
    }

    const anosDisponiblesSet = new Set<string>([anoLectivoActual]);
    for (const l of db.lapsosEscolares) {
      if (l.anioEscolar) anosDisponiblesSet.add(l.anioEscolar);
    }
    for (const r of db.resumenesAsistencia) {
      if (r.anioLectivo) anosDisponiblesSet.add(r.anioLectivo);
    }

    const candidates: Array<{
      rec: RegistroAsistencia;
      est: Estudiante | undefined;
      anioLectivo: string;
      lapso: LapsoEscolar | null;
      anioEscolarId: number | null;
    }> = [];

    for (const rec of db.asistencia) {
      const est = estMap.get(rec.idEstudiante);
      const mat = matMap.get(rec.idMateria);
      const lapsoById = rec.lapsoId != null ? lapsoMap.get(rec.lapsoId) || null : null;
      const inferred = inferAnioLectivoFromDate(rec.fecha, db.lapsosEscolares, anoLectivoActual);
      const lapso = lapsoById || inferred.lapso;
      const recAnioLectivo = lapso?.anioEscolar || inferred.anioLectivo;
      if (recAnioLectivo) anosDisponiblesSet.add(recAnioLectivo);

      const recAnioNorm = normalizeAnioLabel(recAnioLectivo);
      const isCurrentActiveYear = recAnioNorm === normalizeAnioLabel(anoLectivoActual);
      const isClosingTargetYear =
        isClosingActiveYear &&
        isCurrentActiveYear &&
        (!targetAnioNorm || recAnioNorm === targetAnioNorm);

      // Guardián estricto: nunca tocar registros del año lectivo activo si no se está cerrando hacia un nuevo año lectivo
      if (isCurrentActiveYear && !isClosingTargetYear) {
        continue;
      }

      // Tampoco depurar registros de un lapso marcado como activo salvo que se esté cerrando ese año hacia uno nuevo
      if (lapso?.activo && !isClosingTargetYear) {
        continue;
      }

      if (targetAnioNorm && recAnioNorm !== targetAnioNorm) {
        continue;
      }

      if (selectedLapsoIds.size > 0 && (!lapso || !selectedLapsoIds.has(lapso.id))) {
        continue;
      }

      const inactiveEst = isStudentInactive(est);
      const isClosedLapso = lapso ? !lapso.activo || isClosingTargetYear : !isCurrentActiveYear;

      const qualifiesByInactive = incluirInactivos && inactiveEst;
      const qualifiesByClosedPeriod =
        incluirLapsosCerrados &&
        isClosedLapso &&
        (selectedLapsoIds.size > 0 || !isCurrentActiveYear || isClosingTargetYear);

      if (!qualifiesByInactive && !qualifiesByClosedPeriod) {
        continue;
      }

      candidates.push({
        rec,
        est,
        anioLectivo: recAnioLectivo,
        lapso,
        anioEscolarId: mat?.idAno ?? est?.idAnoActual ?? null,
      });
    }

    // Agrupar candidatos para generar resúmenes consolidados por (estudianteId, anioLectivo, lapsoId)
    interface Bucket {
      estudianteId: number;
      est?: Estudiante;
      anioEscolarId: number | null;
      anioCountMap: Map<number, number>;
      anioLectivo: string;
      lapsoId: number | null;
      lapsoNombre: string | null;
      presentes: number;
      ausentes: number;
      tardes: number;
      justificados: number;
      reposoMedico: number;
      totalRegistros: number;
    }

    const buckets = new Map<string, Bucket>();
    const studentIdsInvolved = new Set<number>();
    const inactiveStudentIdsInvolved = new Set<number>();
    const lapsoIdsInvolved = new Set<number>();
    const purgedIds = new Set<number>();

    for (const item of candidates) {
      const { rec, est, anioLectivo, lapso, anioEscolarId } = item;
      const lapsoId = lapso?.id ?? rec.lapsoId ?? null;
      const key = `${rec.idEstudiante}::${normalizeAnioLabel(anioLectivo)}::${lapsoId ?? 'null'}`;

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          estudianteId: rec.idEstudiante,
          est,
          anioEscolarId,
          anioCountMap: new Map<number, number>(),
          anioLectivo,
          lapsoId,
          lapsoNombre: lapso?.nombre ?? null,
          presentes: 0,
          ausentes: 0,
          tardes: 0,
          justificados: 0,
          reposoMedico: 0,
          totalRegistros: 0,
        };
        buckets.set(key, bucket);
      }

      if (anioEscolarId != null) {
        bucket.anioCountMap.set(anioEscolarId, (bucket.anioCountMap.get(anioEscolarId) || 0) + 1);
      }

      bucket.totalRegistros++;
      if (rec.estado === 'Presente') bucket.presentes++;
      else if (rec.estado === 'Ausente') bucket.ausentes++;
      else if (rec.estado === 'Tarde') bucket.tardes++;
      else if (rec.estado === 'Justificado') bucket.justificados++;
      else if (rec.estado === 'Reposo Médico') bucket.reposoMedico++;

      studentIdsInvolved.add(rec.idEstudiante);
      if (isStudentInactive(est)) {
        inactiveStudentIdsInvolved.add(rec.idEstudiante);
      }
      if (lapsoId != null) {
        lapsoIdsInvolved.add(lapsoId);
      }
      purgedIds.add(rec.idAsistencia);
    }

    let nextResumenId = nextNumericId(db.resumenesAsistencia, (r) => r.idResumen);
    let resumenesNuevosCount = 0;
    let resumenesActualizadosCount = 0;
    const generatedSummaries: ResumenAsistenciaConsolidado[] = [];
    const pendingUpdates: Array<{ existingIdx: number | undefined; record: ResumenAsistenciaConsolidado }> = [];
    const existingIndexByKey = new Map<string, number>();

    db.resumenesAsistencia.forEach((r, idx) => {
      const k = `${r.estudianteId}::${normalizeAnioLabel(r.anioLectivo)}::${r.lapsoId ?? 'null'}`;
      existingIndexByKey.set(k, idx);
    });

    for (const [key, b] of buckets.entries()) {
      const existingIdx = existingIndexByKey.get(key);
      const prev = existingIdx !== undefined ? db.resumenesAsistencia[existingIdx] : null;
      const totalRegistros = (prev?.totalRegistros || 0) + b.totalRegistros;
      const presentes = (prev?.presentes || 0) + b.presentes;
      const ausentes = (prev?.ausentes || 0) + b.ausentes;
      const tardes = (prev?.tardes || 0) + b.tardes;
      const justificados = (prev?.justificados || 0) + b.justificados;
      const reposoMedico = (prev?.reposoMedico || 0) + b.reposoMedico;
      const porcentajeAsistencia =
        totalRegistros > 0
          ? Math.round(((presentes + tardes + justificados + reposoMedico) / totalRegistros) * 1000) /
            10
          : 0;

      // Elegir el anioEscolarId predominante entre los registros del bloque si hubo materias mixtas
      let resolvedAnioEscolarId = b.anioEscolarId;
      if (b.anioCountMap.size > 0) {
        let bestCount = -1;
        for (const [anoId, cnt] of b.anioCountMap.entries()) {
          if (cnt > bestCount) {
            bestCount = cnt;
            resolvedAnioEscolarId = anoId;
          }
        }
      }

      const finalAnioEscolarId = resolvedAnioEscolarId ?? prev?.anioEscolarId ?? null;

      const summaryRecord: ResumenAsistenciaConsolidado = {
        idResumen: prev ? prev.idResumen : nextResumenId++,
        estudianteId: b.estudianteId,
        estudianteCedula: b.est?.cedula ?? prev?.estudianteCedula,
        estudianteNombre: b.est
          ? `${b.est.apellidos}, ${b.est.nombres}`
          : prev?.estudianteNombre || `Estudiante #${b.estudianteId}`,
        estadoAcademico: b.est?.estadoAcademico || prev?.estadoAcademico || 'RETIRADO',
        anioEscolarId: finalAnioEscolarId,
        nombreNivel:
          (finalAnioEscolarId ? anoMap.get(finalAnioEscolarId) : undefined) ||
          (b.est?.estadoAcademico === 'EGRESADO'
            ? 'Egresado'
            : b.est?.estadoAcademico === 'RETIRADO'
            ? 'Retirado'
            : prev?.nombreNivel || 'Histórico'),
        anioLectivo: b.anioLectivo,
        lapsoId: b.lapsoId,
        lapsoNombre: b.lapsoNombre ?? prev?.lapsoNombre ?? null,
        totalRegistros,
        presentes,
        ausentes,
        tardes,
        justificados,
        reposoMedico,
        porcentajeAsistencia,
        fechaCompactacion: nowIso,
      };

      if (prev) {
        resumenesActualizadosCount++;
      } else {
        resumenesNuevosCount++;
      }

      pendingUpdates.push({ existingIdx, record: summaryRecord });
      generatedSummaries.push(summaryRecord);
    }

    const totalAsistenciasAntes = db.asistencia.length;
    const asistenciasADepurar = purgedIds.size;
    const asistenciasConservadas = totalAsistenciasAntes - asistenciasADepurar;

    if (mutate) {
      // 0. Respaldo preventivo automático previo al cierre de año / compactación en ${resolvedDataDir}/backups
      const preClosureSnapshot = buildFullBackupPackageInMemory(db, {
        archivoSugerido: `backup_eduasist_previo_cierre_${getLocalTodayDateString()}_${Date.now()}.json`,
        authorInfo,
      });
      const archivedPreClosure = await archiveBackupFileAtomically(
        preClosureSnapshot.archivoSugerido,
        preClosureSnapshot.serialized,
        10
      );
      if (archivedPreClosure) {
        appendBackupLogInMemory(db, {
          fechaHora: preClosureSnapshot.nowIso,
          usuarioId: authorInfo?.id ?? null,
          usuarioNombre: resolveBackupAuthorName(db, authorInfo),
          usuarioEmail: authorInfo?.email ?? null,
          tipo: 'cierre_anio',
          origen: 'previo_cierre',
          estado: 'exitoso',
          tamanoBytes: preClosureSnapshot.tamanoBytes,
          totalRegistros: preClosureSnapshot.totalRegistros,
          checksum: preClosureSnapshot.checksumSha256,
          archivoNombre: preClosureSnapshot.archivoSugerido,
          nombreInstitucion: preClosureSnapshot.configSummary.nombreInstitucion,
        });
      }

      // 1. Consolidar resúmenes directamente en db.resumenesAsistencia y limpiar asistencias compactadas
      for (const item of pendingUpdates) {
        if (item.existingIdx !== undefined) {
          db.resumenesAsistencia[item.existingIdx] = item.record;
        } else {
          db.resumenesAsistencia.push(item.record);
        }
      }

      if (purgedIds.size > 0) {
        db.asistencia = db.asistencia.filter((a) => !purgedIds.has(a.idAsistencia));
      }

      // 2. Si se especificó un nuevo año lectivo, desactivar TODOS los lapsos activos, cerrar suplencias indefinidas y actualizar configuración
      let closedLapsosCount = 0;
      let closedSuplenciasCount = 0;
      if (isClosingActiveYear && nuevoAnoLectivo) {
        db.lapsosEscolares = db.lapsosEscolares.map((l) => {
          if (l.activo) {
            closedLapsosCount++;
            return { ...l, activo: false, updatedAt: nowIso };
          }
          return l;
        });

        const todayYmd = getLocalTodayDateString();
        db.suplenciasDocentes = db.suplenciasDocentes.map((s) => {
          if (s.activo !== false && !s.fechaFin) {
            closedSuplenciasCount++;
            return { ...s, activo: false, fechaFin: todayYmd, updatedAt: nowIso };
          }
          return s;
        });

        upsertConfigEntry(
          db,
          'ano_lectivo',
          nuevoAnoLectivo,
          'Año lectivo escolar vigente'
        );
      }

      // 3. Registrar evento atómicamente en db.auditLogs
      appendAuditLogInMemory(db, {
        idUsuario: authorInfo?.id ?? null,
        emailOCedula: authorInfo?.email ?? null,
        rol: authorInfo?.rol ?? 'director',
        ipOrigen: authorInfo?.ipOrigen ?? null,
        userAgent: authorInfo?.userAgent ?? null,
        accion: 'CIERRE_ANIO_ESCOLAR_COMPACTACION',
        entidad: 'resumenes_asistencia',
        idEntidad: anoLectivoDespues,
        detalles: {
          anoLectivoAntes: anoLectivoActual,
          anoLectivoDespues,
          asistenciasCompactadas: asistenciasADepurar,
          asistenciasDepuradas: asistenciasADepurar,
          asistenciasConservadas,
          resumenesGenerados: generatedSummaries.length,
          resumenesNuevos: resumenesNuevosCount,
          resumenesActualizados: resumenesActualizadosCount,
          estudiantesAfectados: studentIdsInvolved.size,
          estudiantesInactivosAfectados: inactiveStudentIdsInvolved.size,
          lapsosAfectados: lapsoIdsInvolved.size,
          lapsosCerrados: closedLapsosCount,
          suplenciasCerradas: closedSuplenciasCount,
        },
      });
    }

    const lapsosDisponibles = [...db.lapsosEscolares].sort(
      (a, b) => b.anioEscolar.localeCompare(a.anioEscolar) || a.numeroLapso - b.numeroLapso
    );

    const mensaje = !mutate
      ? asistenciasADepurar > 0
        ? `Vista previa lista: se compactarán ${asistenciasADepurar} registro(s) en ${generatedSummaries.length} resumen(es) consolidado(s), conservando ${asistenciasConservadas} registro(s) activos.`
        : isClosingActiveYear
        ? `Vista previa: se cerrará el año lectivo ${anoLectivoActual} y se activará ${anoLectivoDespues} (sin registros históricos elegibles para depurar).`
        : 'No se encontraron registros históricos elegibles para compactar con los filtros actuales. Los registros del año lectivo activo permanecen protegidos.'
      : isClosingActiveYear
      ? asistenciasADepurar > 0
        ? `Cierre del año lectivo ${anoLectivoActual} → ${anoLectivoDespues} completado: ${asistenciasADepurar} asistencia(s) compactadas en ${generatedSummaries.length} resumen(es) consolidado(s). Se conservaron ${asistenciasConservadas} registro(s) vigentes.`
        : `Cierre de año lectivo completado: se activó ${anoLectivoDespues} (sin registros históricos pendientes por compactar). Se conservaron ${asistenciasConservadas} registro(s) vigentes.`
      : `Compactación completada: ${asistenciasADepurar} asistencia(s) consolidadas en ${generatedSummaries.length} resumen(es) histórico(s). Se conservaron ${asistenciasConservadas} registro(s) vigentes.`;

    return {
      success: true,
      dryRun: !mutate,
      mensaje,
      metricas: {
        anoLectivoActivoActual: anoLectivoActual,
        anoLectivoActivoDespues: anoLectivoDespues,
        totalAsistenciasAntes,
        asistenciasACompactar: asistenciasADepurar,
        asistenciasADepurar,
        asistenciasConservadas,
        resumenesGeneradosCount: generatedSummaries.length,
        resumenesNuevosCount,
        resumenesActualizadosCount,
        estudiantesAfectadosCount: studentIdsInvolved.size,
        estudiantesInactivosAfectadosCount: inactiveStudentIdsInvolved.size,
        lapsosAfectadosCount: lapsoIdsInvolved.size,
      },
      anosDisponibles: Array.from(anosDisponiblesSet).sort((a, b) => b.localeCompare(a)),
      lapsosDisponibles,
      resumenesGenerados: generatedSummaries,
      ...(advertencias.length > 0 ? { advertencias } : {}),
    };
  };

  if (params.dryRun) {
    const db = await readDb();
    return runComputation(db, false);
  }

  if (!params.confirmado) {
    throw new Error('Debe confirmar explícitamente la operación antes de ejecutar la compactación.');
  }

  return withWriteLock((db) => runComputation(db, true));
}

export async function limpiarDatosAntiguos(
  params: LimpiezaAntiguosRequest = {},
  authorInfo?: {
    idUsuario?: number | null;
    emailOCedula?: string | null;
    rol?: string | null;
    ipOrigen?: string | null;
    userAgent?: string | null;
  }
): Promise<LimpiezaAntiguosResponse> {
  const diasRetencionPush = Math.min(3650, Math.max(7, Number(params.diasRetencionPush ?? 90)));
  const diasRetencionLogs = Math.min(3650, Math.max(30, Number(params.diasRetencionLogs ?? 180)));
  const diasRetencionNotificaciones = Math.min(
    3650,
    Math.max(7, Number(params.diasRetencionNotificaciones ?? 90))
  );
  const diasRetencionHitos = Math.min(3650, Math.max(7, Number(params.diasRetencionHitos ?? 90)));
  const limpiarPush = params.limpiarPush !== false;
  const limpiarLogs = params.limpiarLogs !== false;
  const limpiarNotificaciones = params.limpiarNotificaciones !== false;
  const limpiarHitos = params.limpiarHitos !== false;
  const dryRun = Boolean(params.dryRun);

  if (!dryRun && params.confirmado !== true) {
    throw new Error(
      'Debe confirmar explícitamente la limpieza de datos antiguos (confirmado: true) antes de ejecutar.'
    );
  }

  const evaluateCleanup = (db: DatabaseState, mutate: boolean): LimpiezaAntiguosResponse => {
    const nowMs = Date.now();
    const pushCutoffMs = nowMs - diasRetencionPush * 86_400_000;
    const logsCutoffMs = nowMs - diasRetencionLogs * 86_400_000;
    const notifCutoffMs = nowMs - diasRetencionNotificaciones * 86_400_000;
    const hitosCutoffMs = nowMs - diasRetencionHitos * 86_400_000;

    const pushTotalAntes = db.pushSubscriptions.length;
    const logsTotalAntes = db.auditLogs.length;
    const notificacionesTotalAntes = db.notificacionesRepresentante.length;
    const hitosTotalAntes = db.milestoneDispatches.length;

    const repActiveMap = new Map(db.representantes.map((r) => [r.idRepresentante, r.activo !== false]));
    const repHasActiveStudent = new Map<number, boolean>();
    for (const est of db.estudiantes) {
      if (!isStudentInactive(est)) {
        repHasActiveStudent.set(est.idRepresentante, true);
      } else if (!repHasActiveStudent.has(est.idRepresentante)) {
        repHasActiveStudent.set(est.idRepresentante, false);
      }
    }

    const pushToKeep: PushSubscriptionRecord[] = [];
    let pushEliminadas = 0;

    const extremeActivePushCutoffMs = nowMs - Math.max(diasRetencionPush, 365) * 86_400_000;

    for (const sub of db.pushSubscriptions) {
      if (!limpiarPush) {
        pushToKeep.push(sub);
        continue;
      }
      const refDateStr = sub.lastUsed || sub.createdAt;
      const refMs = refDateStr ? Date.parse(refDateStr) : NaN;
      const isRepActive = repActiveMap.get(sub.idRepresentante) === true;
      const hasActiveChild = repHasActiveStudent.get(sub.idRepresentante) === true;
      const isOwnerAbandonedStale =
        (!isRepActive || !hasActiveChild) && !Number.isNaN(refMs) && refMs < pushCutoffMs;
      const isInactiveStale = !sub.activa && !Number.isNaN(refMs) && refMs < pushCutoffMs;
      const isExtremeAbandonedActive =
        Boolean(sub.activa) && !Number.isNaN(refMs) && refMs < extremeActivePushCutoffMs;

      // Proteger suscripciones activas de familias activas; purgar inactivas vencidas, cuentas sin alumnos activos vencidas o abandono >=365d
      if (isInactiveStale || isOwnerAbandonedStale || isExtremeAbandonedActive) {
        pushEliminadas++;
      } else {
        pushToKeep.push(sub);
      }
    }

    const logsToKeep: AuditLog[] = [];
    let logsEliminados = 0;
    const desgloseLogsPorAccion: Record<string, number> = {};

    for (const log of db.auditLogs) {
      if (!limpiarLogs) {
        logsToKeep.push(log);
        continue;
      }
      const actionKey = String(log.accion || '').trim().toUpperCase();
      const createdMs = log.createdAt ? Date.parse(log.createdAt) : NaN;
      const isRoutine = ROUTINE_AUDIT_ACTIONS.has(actionKey);
      const isOlderThanThreshold = !Number.isNaN(createdMs) && createdMs < logsCutoffMs;

      if (isRoutine && isOlderThanThreshold) {
        logsEliminados++;
        desgloseLogsPorAccion[actionKey] = (desgloseLogsPorAccion[actionKey] || 0) + 1;
      } else {
        logsToKeep.push(log);
      }
    }

    // Limpieza opcional de notificaciones ya leídas por el representante y que superen el umbral
    const notificacionesToKeep: NotificacionRepresentante[] = [];
    let notificacionesEliminadas = 0;
    for (const notif of db.notificacionesRepresentante) {
      if (!limpiarNotificaciones || !notif.leida) {
        notificacionesToKeep.push(notif);
        continue;
      }
      const refStr = notif.leidaAt || notif.createdAt;
      const refMs = refStr ? Date.parse(refStr) : NaN;
      const isOlderThanThreshold = !Number.isNaN(refMs) && refMs < notifCutoffMs;
      if (isOlderThanThreshold) {
        notificacionesEliminadas++;
      } else {
        notificacionesToKeep.push(notif);
      }
    }

    // Limpieza opcional de historial antiguo de hitos despachados (con zona horaria Venezuela en fallback de fecha)
    const hitosToKeep: MilestoneDispatchRecord[] = [];
    let hitosEliminados = 0;
    for (const hito of db.milestoneDispatches) {
      if (!limpiarHitos) {
        hitosToKeep.push(hito);
        continue;
      }
      const refStr =
        hito.sentAt ||
        (/^\d{4}-\d{2}-\d{2}$/.test(String(hito.date || ''))
          ? `${hito.date}T23:59:59-04:00`
          : hito.date);
      const refMs = refStr ? Date.parse(refStr) : NaN;
      const isOlderThanThreshold = !Number.isNaN(refMs) && refMs < hitosCutoffMs;
      if (isOlderThanThreshold) {
        hitosEliminados++;
      } else {
        hitosToKeep.push(hito);
      }
    }

    const pushConservadas = pushTotalAntes - pushEliminadas;
    const logsConservados = logsTotalAntes - logsEliminados;
    const notificacionesConservadas = notificacionesTotalAntes - notificacionesEliminadas;
    const hitosConservados = hitosTotalAntes - hitosEliminados;

    if (mutate) {
      if (limpiarPush) {
        db.pushSubscriptions = pushToKeep;
      }
      if (limpiarLogs) {
        db.auditLogs = logsToKeep;
      }
      if (limpiarNotificaciones) {
        db.notificacionesRepresentante = notificacionesToKeep;
      }
      if (limpiarHitos) {
        db.milestoneDispatches = hitosToKeep;
      }

      if (authorInfo) {
        appendAuditLogInMemory(db, {
          ...authorInfo,
          accion: 'LIMPIEZA_RETENCION_DATOS',
          entidad: 'DATABASE',
          idEntidad: 'retention_cleanup',
          detalles: {
            diasRetencionPush,
            diasRetencionLogs,
            diasRetencionNotificaciones,
            diasRetencionHitos,
            pushEliminadas,
            pushConservadas,
            logsEliminados,
            logsConservados,
            notificacionesEliminadas,
            notificacionesConservadas,
            hitosEliminados,
            hitosConservados,
            desgloseLogsPorAccion,
          },
        });
      }
    }

    const mensaje = dryRun
      ? `Vista previa de retención: se detectaron ${pushEliminadas} suscripción(es) push obsoleta(s) (>${diasRetencionPush}d), ${logsEliminados} log(s) de rutina antiguo(s) (>${diasRetencionLogs}d), ${notificacionesEliminadas} notificación(es) leída(s) (>${diasRetencionNotificaciones}d) y ${hitosEliminados} hito(s) antiguo(s) listos para depurar.`
      : `Limpieza ejecutada: ${pushEliminadas} suscripción(es) push, ${logsEliminados} log(s) de rutina, ${notificacionesEliminadas} notificación(es) leída(s) y ${hitosEliminados} hito(s) antiguo(s) depurados. Eventos críticos y registros vigentes conservados.`;

    return {
      success: true,
      dryRun,
      diasRetencionPush,
      diasRetencionLogs,
      diasRetencionNotificaciones,
      diasRetencionHitos,
      pushTotalAntes,
      pushEliminadas,
      pushConservadas,
      logsTotalAntes,
      logsEliminados,
      logsConservados,
      notificacionesTotalAntes,
      notificacionesEliminadas,
      notificacionesConservadas,
      hitosTotalAntes,
      hitosEliminados,
      hitosConservados,
      desgloseLogsPorAccion,
      mensaje,
    };
  };

  if (dryRun) {
    const db = await readDb();
    return evaluateCleanup(db, false);
  }

  return withWriteLock((db) => evaluateCleanup(db, true));
}

