import type {
  AnoEscolar,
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
  AutoResolveResult,
  SlotSuggestion,
  AuditLog,
  AuthMeResponse,
  LoginResponse,
  PaginatedResponse,
  LapsoEscolar,
  InstitutionalConfigSummary,
  MilestonePushStatusResponse,
  DiaNoLaborable,
  VerificarDiaNoLaborableResult,
  PromocionMasivaPayload,
  PromocionMasivaResult,
  EstadoPromocionesCicloResponse,
  NotificacionRepresentante,
  ResumenAsistenciaConsolidado,
  CierreAnioEscolarRequest,
  CierreAnioEscolarResponse,
  LimpiezaAntiguosRequest,
  LimpiezaAntiguosResponse,
  BackupLog,
  BackupPersistenceStatus,
  TipoBackupLog,
  OrigenBackupLog,
  EstadoBackupLog,
  HoraLibreNotificationResult,
  TelegramEventSwitches,
  TelegramAnnouncementSummary,
  TelegramLastStatus,
  TelegramAvailableInstitution,
} from '../types.ts';

export type { InstitutionalConfigSummary, MilestonePushStatusResponse };

const STAFF_AUTH_TOKEN_KEY = 'eduasist_auth_token';
const REP_AUTH_TOKEN_KEY = 'eduasist_rep_auth_token';
const LEGACY_AUTH_TOKEN_KEY = 'educontrol_auth_token';

type PortalAuthType = 'staff' | 'representante';

function getActivePortalHint(): PortalAuthType {
  try {
    if (
      typeof window !== 'undefined' &&
      window.location.hash.replace('#', '').trim().toLowerCase() === 'portal-representante'
    ) {
      return 'representante';
    }
  } catch {
    // Ignorar en entornos sin window
  }
  return 'staff';
}

function getStoredTokenWithPortal(path?: string): {
  token: string | null;
  portal?: PortalAuthType;
} {
  try {
    if (typeof window === 'undefined') return { token: null };
    const isRepEndpoint = Boolean(
      path && (path.startsWith('/portal/representante') || path.startsWith('/push/'))
    );
    const repToken = window.localStorage?.getItem(REP_AUTH_TOKEN_KEY) || null;
    const staffToken =
      window.sessionStorage?.getItem(STAFF_AUTH_TOKEN_KEY) ||
      window.sessionStorage?.getItem(LEGACY_AUTH_TOKEN_KEY) ||
      null;

    if (isRepEndpoint || getActivePortalHint() === 'representante') {
      if (repToken) return { token: repToken, portal: 'representante' };
      return { token: null, portal: 'representante' };
    }

    if (staffToken) return { token: staffToken, portal: 'staff' };
    if (repToken) return { token: repToken, portal: 'representante' };
  } catch {
    // Ignorar en entornos con storage restringido
  }
  return { token: null };
}

function setStoredToken(token: string | null, portalType?: PortalAuthType): void {
  try {
    if (typeof window === 'undefined') return;

    if (!token) {
      // Nunca eliminar eduasist_push_rep_binding ni suscripciones Web Push al cerrar o expirar sesión
      if (portalType !== 'representante' && window.sessionStorage) {
        window.sessionStorage.removeItem(STAFF_AUTH_TOKEN_KEY);
        window.sessionStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
      }
      if (portalType !== 'staff' && window.localStorage) {
        window.localStorage.removeItem(REP_AUTH_TOKEN_KEY);
      }
      return;
    }

    if (portalType === 'representante') {
      if (window.localStorage) {
        window.localStorage.setItem(REP_AUTH_TOKEN_KEY, token);
      }
      if (window.sessionStorage) {
        window.sessionStorage.removeItem(STAFF_AUTH_TOKEN_KEY);
        window.sessionStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
      }
      return;
    }

    // Por defecto (staff): sessionStorage por pestaña sin borrar el token persistente del representante en otras pestañas
    if (window.sessionStorage) {
      window.sessionStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
      window.sessionStorage.setItem(STAFF_AUTH_TOKEN_KEY, token);
    }
  } catch {
    // Ignorar en entornos con storage restringido
  }
}

export function clearStoredAuthTokens(portalType?: PortalAuthType): void {
  setStoredToken(null, portalType);
}

function buildAuthHeaders(
  headersInit?: HeadersInit,
  body?: BodyInit | null,
  tokenOverride?: string | null
): Headers {
  const token = tokenOverride !== undefined ? tokenOverride : getStoredTokenWithPortal().token;
  const headers = new Headers(headersInit || {});
  if (!headers.has('Content-Type') && body && !(body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

function notifyUnauthorized(detail?: {
  code?: string;
  message?: string;
  status?: number;
  portal?: PortalAuthType;
}): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('eduasist:unauthorized', { detail }));
    }
  } catch {
    // Ignorar en entornos sin window
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const stored = getStoredTokenWithPortal(path);
  const headers = buildAuthHeaders(options.headers, options.body, stored.token);
  const method = (options.method || 'GET').toUpperCase();

  const executeRequest = () =>
    fetch(`/api${path}`, {
      ...options,
      cache: options.cache ?? (method === 'GET' ? 'no-store' : undefined),
      headers,
      credentials: 'include',
    });

  let res: Response;
  try {
    res = await executeRequest();
  } catch (networkErr: any) {
    if (
      method === 'GET' &&
      !options.signal?.aborted &&
      networkErr?.name !== 'AbortError'
    ) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (!options.signal?.aborted) {
        res = await executeRequest();
      } else {
        throw networkErr;
      }
    } else {
      throw networkErr;
    }
  }

  if (res.ok) {
    const refreshedToken = res.headers.get('X-Eduasist-Refreshed-Token');
    if (refreshedToken) {
      setStoredToken(refreshedToken, 'representante');
    }
  }

  const text = await res.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (
    (res.status === 401 && path !== '/auth/login') ||
    (res.status === 403 && data?.code === 'USER_INACTIVE')
  ) {
    const targetPortal =
      data?.code === 'SESSION_IDLE_TIMEOUT'
        ? 'staff'
        : stored.portal || getActivePortalHint();
    setStoredToken(null, targetPortal);
    if (path !== '/auth/me') {
      notifyUnauthorized({
        code: data?.code,
        message: data?.error || data?.mensaje,
        status: res.status,
        portal: targetPortal,
      });
    }
  }

  if (!res.ok) {
    const err = new Error(data?.error || data?.mensaje || `Error HTTP ${res.status}`) as Error & {
      status?: number;
      code?: string;
      warnings?: string[];
    };
    err.status = res.status;
    err.code = data?.code;
    if (Array.isArray(data?.warnings)) {
      err.warnings = data.warnings;
    }
    throw err;
  }

  return data as T;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  });
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

// -------------------------------------------------------------
// 0. AUTENTICACIÓN LOCAL POR CREDENCIALES & AUDITORÍA
// -------------------------------------------------------------
export async function loginWithCredentials(
  usuario: string,
  password: string,
  preferredPortal?: 'staff' | 'representante'
): Promise<LoginResponse> {
  const res = await apiFetch<LoginResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      usuario: usuario.trim(),
      password,
      ...(preferredPortal ? { preferredPortal } : {}),
    }),
  });

  if (preferredPortal && res.type !== preferredPortal) {
    setStoredToken(null);
    const err = new Error(
      preferredPortal === 'staff'
        ? 'Las cuentas de representantes deben ingresar exclusivamente a través del Portal de Representantes.'
        : 'Las cuentas del personal institucional deben ingresar exclusivamente a través del Panel Institucional.'
    ) as Error & { status?: number; code?: string };
    err.status = 403;
    err.code = 'PORTAL_MISMATCH';
    throw err;
  }

  if (res.token) {
    setStoredToken(res.token, res.type);
  }

  return res;
}

export async function fetchAuthMe(): Promise<AuthMeResponse> {
  const storedBefore = getStoredTokenWithPortal('/auth/me');
  try {
    const res = await apiFetch<AuthMeResponse>('/auth/me');
    if (!res.authenticated) {
      const targetPortal =
        res.code === 'SESSION_IDLE_TIMEOUT'
          ? 'staff'
          : storedBefore.portal || getActivePortalHint();
      setStoredToken(null, targetPortal);
    } else if (res.token && res.type) {
      setStoredToken(res.token, res.type);
    }
    return res;
  } catch {
    return { authenticated: false };
  }
}

export async function sendStaffHeartbeat(): Promise<{
  ok: boolean;
  idleTimeoutMs: number;
  maxSessionMs: number;
  serverTime: number;
}> {
  return apiFetch('/auth/heartbeat', { method: 'POST' });
}

export async function logoutSession(
  reason?: 'manual' | 'idle_timeout',
  portalType?: PortalAuthType
): Promise<void> {
  const targetPortal = portalType || getStoredTokenWithPortal().portal;
  try {
    await apiFetch('/auth/logout', {
      method: 'POST',
      body:
        reason || targetPortal
          ? JSON.stringify({
              ...(reason ? { reason } : {}),
              ...(targetPortal ? { portalType: targetPortal } : {}),
            })
          : undefined,
    });
  } catch {
    // Continuar con la limpieza local incluso si la red falla
  } finally {
    setStoredToken(null, targetPortal);
  }
}

export async function fetchAuditLogs(filters?: {
  page?: number;
  limit?: number;
  accion?: string;
  entidad?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
}): Promise<PaginatedResponse<AuditLog>> {
  return apiFetch<PaginatedResponse<AuditLog>>(
    `/auditoria${buildQuery({
      page: filters?.page,
      limit: filters?.limit,
      accion: filters?.accion,
      entidad: filters?.entidad,
      search: filters?.search,
      startDate: filters?.startDate,
      endDate: filters?.endDate,
    })}`
  );
}

// -------------------------------------------------------------
// 1. CONFIGURACIÓN INSTITUCIONAL GLOBAL & RECESOS
// -------------------------------------------------------------
export async function fetchConfiguracion(): Promise<
  InstitutionalConfigSummary & { raw: ConfiguracionInstitucional[] }
> {
  return apiFetch('/configuracion');
}

export async function updateConfiguracion(
  clave: string,
  valor: string,
  descripcion?: string
): Promise<ConfiguracionInstitucional> {
  return apiFetch('/configuracion', {
    method: 'PUT',
    body: JSON.stringify({ clave, valor, descripcion }),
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
  return apiFetch('/configuracion/horarios', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function fetchRecesos(soloActivos: boolean = false): Promise<RecesoInstitucional[]> {
  return apiFetch(`/recesos${buildQuery({ soloActivos: soloActivos ? 'true' : undefined })}`);
}

export async function createReceso(data: {
  nombre: string;
  horaInicio: string;
  horaFin: string;
  activo?: boolean;
  descripcion?: string;
}): Promise<RecesoInstitucional> {
  return apiFetch('/recesos', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateReceso(
  idReceso: number,
  data: Partial<RecesoInstitucional>
): Promise<RecesoInstitucional> {
  return apiFetch(`/recesos/${idReceso}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function toggleReceso(idReceso: number): Promise<RecesoInstitucional> {
  return apiFetch(`/recesos/${idReceso}/toggle`, { method: 'PATCH' });
}

export async function deleteReceso(idReceso: number): Promise<void> {
  await apiFetch(`/recesos/${idReceso}`, { method: 'DELETE' });
}

export async function fetchEntradas(soloActivos: boolean = false): Promise<EntradaInstitucional[]> {
  return apiFetch(`/entradas${buildQuery({ soloActivos: soloActivos ? 'true' : undefined })}`);
}

export async function createEntrada(data: {
  nombre: string;
  horaEntrada: string;
  idAno?: number | null;
  activo?: boolean;
  notificarPush?: boolean;
  descripcion?: string;
}): Promise<EntradaInstitucional> {
  return apiFetch('/entradas', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateEntrada(
  idEntrada: number,
  data: Partial<EntradaInstitucional>
): Promise<EntradaInstitucional> {
  return apiFetch(`/entradas/${idEntrada}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function toggleEntrada(idEntrada: number): Promise<EntradaInstitucional> {
  return apiFetch(`/entradas/${idEntrada}/toggle`, { method: 'PATCH' });
}

export async function deleteEntrada(idEntrada: number): Promise<void> {
  await apiFetch(`/entradas/${idEntrada}`, { method: 'DELETE' });
}

export async function notifyEntradaPush(idEntrada: number): Promise<{
  success: boolean;
  queued?: boolean;
  sent: number;
  failed: number;
  totalDispositivos: number;
  totalRepresentantes: number;
  expiredRemoved: number;
  entrada: EntradaInstitucional;
  mensaje: string;
}> {
  return apiFetch(`/entradas/${idEntrada}/notificar`, { method: 'POST' });
}

export async function fetchSalidas(soloActivos: boolean = false): Promise<SalidaInstitucional[]> {
  return apiFetch(`/salidas${buildQuery({ soloActivos: soloActivos ? 'true' : undefined })}`);
}

export async function createSalida(data: {
  nombre: string;
  horaSalida: string;
  idAno?: number | null;
  activo?: boolean;
  notificarPush?: boolean;
  descripcion?: string;
}): Promise<SalidaInstitucional> {
  return apiFetch('/salidas', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateSalida(
  idSalida: number,
  data: Partial<SalidaInstitucional>
): Promise<SalidaInstitucional> {
  return apiFetch(`/salidas/${idSalida}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function toggleSalida(idSalida: number): Promise<SalidaInstitucional> {
  return apiFetch(`/salidas/${idSalida}/toggle`, { method: 'PATCH' });
}

export async function deleteSalida(idSalida: number): Promise<void> {
  await apiFetch(`/salidas/${idSalida}`, { method: 'DELETE' });
}

export async function notifySalidaPush(idSalida: number): Promise<{
  success: boolean;
  queued?: boolean;
  sent: number;
  failed: number;
  totalDispositivos: number;
  totalRepresentantes: number;
  expiredRemoved: number;
  salida: SalidaInstitucional;
  mensaje: string;
}> {
  return apiFetch(`/salidas/${idSalida}/notificar`, { method: 'POST' });
}

// -------------------------------------------------------------
// 1.1 LAPSOS ESCOLARES (PERÍODOS ACADÉMICOS OFICIALES)
// -------------------------------------------------------------
export async function fetchLapsos(filters?: {
  anioEscolar?: string;
  soloActivos?: boolean;
}): Promise<LapsoEscolar[]> {
  return apiFetch(
    `/lapsos${buildQuery({
      anioEscolar: filters?.anioEscolar,
      soloActivos: filters?.soloActivos ? 'true' : undefined,
    })}`
  );
}

export async function fetchLapsoActivo(): Promise<{
  lapsoActivo: LapsoEscolar | null;
  lapsos: LapsoEscolar[];
}> {
  return apiFetch('/lapsos/activo');
}

export async function createLapso(data: {
  nombre: string;
  numeroLapso: 1 | 2 | 3;
  fechaInicio: string;
  fechaFin: string;
  anioEscolar: string;
  activo?: boolean;
}): Promise<LapsoEscolar> {
  return apiFetch('/lapsos', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateLapso(
  id: number,
  data: Partial<{
    nombre: string;
    numeroLapso: 1 | 2 | 3;
    fechaInicio: string;
    fechaFin: string;
    anioEscolar: string;
    activo: boolean;
  }>
): Promise<LapsoEscolar> {
  return apiFetch(`/lapsos/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function activateLapso(id: number, activo: boolean = true): Promise<LapsoEscolar> {
  return apiFetch(`/lapsos/${id}/activar`, {
    method: 'PATCH',
    body: JSON.stringify({ activo }),
  });
}

export async function closeLapso(id: number): Promise<LapsoEscolar> {
  return apiFetch(`/lapsos/${id}/cerrar`, {
    method: 'POST',
  });
}

export async function deleteLapso(id: number): Promise<void> {
  await apiFetch(`/lapsos/${id}`, { method: 'DELETE' });
}

// -------------------------------------------------------------
// 2. PERSONAL INSTITUCIONAL (USERS)
// -------------------------------------------------------------
export async function fetchUsers(rol?: RolUsuario): Promise<Usuario[]> {
  return apiFetch(`/users${buildQuery({ rol })}`);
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
  password?: string;
  activo?: boolean;
  anosAsignados?: number[];
}): Promise<Usuario> {
  return apiFetch('/users', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateUser(
  id: number,
  data: Partial<Usuario> & { password?: string }
): Promise<Usuario> {
  return apiFetch(`/users/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteUser(id: number): Promise<void> {
  await apiFetch(`/users/${id}`, { method: 'DELETE' });
}

// -------------------------------------------------------------
// 3. AÑOS ESCOLARES, SECCIONES & MATERIAS
// -------------------------------------------------------------
export async function fetchAnosEscolares(): Promise<AnoEscolar[]> {
  return apiFetch('/anos');
}

export async function createAnoEscolar(nombreNivel: string, activo: boolean = true): Promise<AnoEscolar> {
  return apiFetch('/anos', {
    method: 'POST',
    body: JSON.stringify({ nombreNivel, activo }),
  });
}

export async function updateAnoEscolar(
  id: number,
  nombreNivel: string,
  activo?: boolean
): Promise<AnoEscolar> {
  return apiFetch(`/anos/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ nombreNivel, activo }),
  });
}

export async function deleteAnoEscolar(id: number): Promise<void> {
  await apiFetch(`/anos/${id}`, { method: 'DELETE' });
}

export async function fetchSecciones(idAno?: number): Promise<Seccion[]> {
  return apiFetch(`/secciones${buildQuery({ idAno })}`);
}

export async function createSeccion(idAno: number, nombreSeccion: string): Promise<Seccion> {
  return apiFetch('/secciones', {
    method: 'POST',
    body: JSON.stringify({ idAno, nombreSeccion }),
  });
}

export async function updateSeccion(id: number, nombreSeccion: string, idAno?: number): Promise<Seccion> {
  return apiFetch(`/secciones/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ nombreSeccion, idAno }),
  });
}

export async function deleteSeccion(id: number): Promise<void> {
  await apiFetch(`/secciones/${id}`, { method: 'DELETE' });
}

export async function fetchMaterias(idAno?: number): Promise<Materia[]> {
  return apiFetch(`/materias${buildQuery({ idAno })}`);
}

export async function createMateria(idAno: number, nombreMateria: string): Promise<Materia> {
  return apiFetch('/materias', {
    method: 'POST',
    body: JSON.stringify({ idAno, nombreMateria }),
  });
}

export async function updateMateria(id: number, nombreMateria: string, idAno?: number): Promise<Materia> {
  return apiFetch(`/materias/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ nombreMateria, idAno }),
  });
}

export async function deleteMateria(id: number): Promise<void> {
  await apiFetch(`/materias/${id}`, { method: 'DELETE' });
}

export async function fetchDocenteMaterias(
  idUsuario?: number,
  idMateria?: number
): Promise<DocenteMateria[]> {
  return apiFetch(`/docente-materias${buildQuery({ idUsuario, idMateria })}`);
}

export async function assignDocenteMateria(
  idUsuario: number,
  idMateria: number
): Promise<DocenteMateria> {
  return apiFetch('/docente-materias', {
    method: 'POST',
    body: JSON.stringify({ idUsuario, idMateria }),
  });
}

export async function assignDocenteMateriasBatch(
  idUsuario: number,
  idMaterias: number[]
): Promise<{ success: boolean; count: number; assignments: DocenteMateria[] }> {
  return apiFetch('/docente-materias/batch', {
    method: 'POST',
    body: JSON.stringify({ idUsuario, idMaterias }),
  });
}

export async function replaceDocenteMaterias(
  idDocente: number,
  idMaterias: number[]
): Promise<{
  success: boolean;
  count: number;
  addedCount: number;
  removedCount: number;
  assignments: DocenteMateria[];
}> {
  return apiFetch(`/docente-materias/docente/${idDocente}`, {
    method: 'PUT',
    body: JSON.stringify({ idMaterias }),
  });
}

export async function removeDocenteMateria(id: number): Promise<void> {
  await apiFetch(`/docente-materias/${id}`, { method: 'DELETE' });
}

// -------------------------------------------------------------
// 3B. SUPLENCIAS DOCENTES
// -------------------------------------------------------------
export async function fetchSuplencias(filters?: {
  idSuplente?: number;
  idDocenteTitular?: number;
  idMateria?: number;
  idAno?: number;
  soloVigentes?: boolean;
  fecha?: string;
}): Promise<SuplenciaDocente[]> {
  return apiFetch(
    `/suplencias${buildQuery({
      idSuplente: filters?.idSuplente,
      idDocenteTitular: filters?.idDocenteTitular,
      idMateria: filters?.idMateria,
      idAno: filters?.idAno,
      soloVigentes: filters?.soloVigentes ? 'true' : undefined,
      fecha: filters?.fecha,
    })}`
  );
}

export async function createSuplencia(data: {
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
  return apiFetch('/suplencias', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateSuplencia(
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
  return apiFetch(`/suplencias/${idSuplencia}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function toggleSuplencia(idSuplencia: number): Promise<SuplenciaDocente> {
  return apiFetch(`/suplencias/${idSuplencia}/toggle`, { method: 'PATCH' });
}

export async function deleteSuplencia(idSuplencia: number): Promise<void> {
  await apiFetch(`/suplencias/${idSuplencia}`, { method: 'DELETE' });
}

// -------------------------------------------------------------
// 4. REPRESENTANTES & ESTUDIANTES
// -------------------------------------------------------------
export async function fetchRepresentantes(): Promise<Representante[]> {
  return apiFetch('/representantes');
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
  return apiFetch('/representantes', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateRepresentante(
  id: number,
  data: Partial<Representante> & {
    password?: string;
    currentPassword?: string;
    newPassword?: string;
  }
): Promise<Representante> {
  return apiFetch(`/representantes/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function updateRepresentanteCredenciales(
  id: number,
  data: { email?: string; usuario?: string | null; password?: string; activo?: boolean }
): Promise<{ success: boolean; message: string; representante: Representante }> {
  return apiFetch(`/representantes/${id}/credenciales`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteRepresentante(id: number): Promise<void> {
  await apiFetch(`/representantes/${id}`, { method: 'DELETE' });
}

export async function fetchEstudiantes(filters?: {
  idAno?: number;
  idSeccion?: number;
  idRepresentante?: number;
}): Promise<Estudiante[]> {
  return apiFetch(
    `/estudiantes${buildQuery({
      idAno: filters?.idAno,
      idSeccion: filters?.idSeccion,
      idRepresentante: filters?.idRepresentante,
    })}`
  );
}

export async function createEstudiante(data: {
  cedula: string;
  nombres: string;
  apellidos: string;
  idAnoActual: number;
  idSeccion?: number;
  idRepresentante: number;
}): Promise<Estudiante> {
  return apiFetch('/estudiantes', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateEstudiante(
  idEstudiante: number,
  data: Partial<Estudiante>
): Promise<Estudiante> {
  return apiFetch(`/estudiantes/${idEstudiante}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteEstudiante(idEstudiante: number): Promise<void> {
  await apiFetch(`/estudiantes/${idEstudiante}`, { method: 'DELETE' });
}

// -------------------------------------------------------------
// 5. ASISTENCIA
// -------------------------------------------------------------
export async function fetchAsistencia(filters?: {
  fecha?: string;
  mes?: string;
  estado?: EstadoAsistencia;
  idMateria?: number;
  idMaterias?: number[];
  idEstudiante?: number;
  idRepresentante?: number;
  idSeccion?: number;
  idAno?: number;
  lapsoId?: number;
}): Promise<RegistroAsistencia[]> {
  return apiFetch(
    `/asistencia${buildQuery({
      fecha: filters?.fecha,
      mes: filters?.mes,
      estado: filters?.estado,
      idMateria: filters?.idMateria,
      idMaterias: filters?.idMaterias?.length ? filters.idMaterias.join(',') : undefined,
      idEstudiante: filters?.idEstudiante,
      idRepresentante: filters?.idRepresentante,
      idSeccion: filters?.idSeccion,
      idAno: filters?.idAno,
      lapsoId: filters?.lapsoId,
    })}`
  );
}

export async function fetchAsistenciaGeneral(filters?: {
  page?: number;
  limit?: number;
  idAno?: number;
  idSeccion?: number;
  idMateria?: number;
  lapsoId?: number;
  fecha?: string;
  mes?: string;
  startDate?: string;
  endDate?: string;
  estado?: EstadoAsistencia;
  idEstudiante?: number;
  search?: string;
}): Promise<PaginatedResponse<RegistroAsistencia>> {
  return apiFetch<PaginatedResponse<RegistroAsistencia>>(
    `/asistencia/general${buildQuery({
      page: filters?.page,
      limit: filters?.limit,
      idAno: filters?.idAno,
      idSeccion: filters?.idSeccion,
      idMateria: filters?.idMateria,
      lapsoId: filters?.lapsoId,
      fecha: filters?.fecha,
      mes: filters?.mes,
      startDate: filters?.startDate,
      endDate: filters?.endDate,
      estado: filters?.estado,
      idEstudiante: filters?.idEstudiante,
      search: filters?.search,
    })}`
  );
}

export async function submitAsistenciaBatch(
  idMateria: number,
  fecha: string,
  records: Array<{ idEstudiante: number; estado: EstadoAsistencia; horaEntrada?: string }>
): Promise<{
  success: boolean;
  count: number;
  updatedCount?: number;
  skippedCount?: number;
  skippedStudents?: Array<{
    idEstudiante: number;
    nombreCompleto: string;
    estadoActual: EstadoAsistencia;
  }>;
}> {
  return apiFetch('/asistencia/batch', {
    method: 'POST',
    body: JSON.stringify({ idMateria, fecha, records }),
  });
}

export async function updateAsistenciaJustificacion(
  idAsistencia: number,
  data: {
    estado: EstadoAsistencia;
    motivoJustificacion: string;
    numeroJustificante?: string | null;
    fechaRecepcionDocumento?: string | null;
  }
): Promise<{ success: boolean; mensaje: string; registro: RegistroAsistencia }> {
  return apiFetch(`/asistencia/${idAsistencia}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function fetchPortalRepresentante(
  idRepresentante: number
): Promise<PortalRepresentanteData> {
  return apiFetch(`/portal/representante/${idRepresentante}`);
}

// -------------------------------------------------------------
// 6. HORARIOS ESCOLARES & SISTEMA ANTICONFLICTOS
// -------------------------------------------------------------
export async function fetchHorarios(filters?: {
  idAno?: number;
  idSeccion?: number;
  diaSemana?: string;
  idMateria?: number;
  idDocente?: number;
}): Promise<Horario[]> {
  return apiFetch(
    `/horarios${buildQuery({
      idAno: filters?.idAno,
      idSeccion: filters?.idSeccion,
      diaSemana: filters?.diaSemana,
      idMateria: filters?.idMateria,
      idDocente: filters?.idDocente,
    })}`
  );
}

export async function validateHorarioConflict(data: {
  idHorario?: number;
  idAno: number;
  idSeccion: number;
  idMateria: number;
  diaSemana: string;
  horaInicio: string;
  horaFin: string;
  aula?: string;
}): Promise<ConflictoHorarioResult> {
  return apiFetch('/horarios/validate-conflict', {
    method: 'POST',
    body: JSON.stringify(data),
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
  return apiFetch('/horarios', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateHorario(
  idHorario: number,
  data: Partial<Horario> & { forceIgnoreConflict?: boolean }
): Promise<Horario> {
  return apiFetch(`/horarios/${idHorario}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteHorario(idHorario: number): Promise<void> {
  await apiFetch(`/horarios/${idHorario}`, { method: 'DELETE' });
}

export async function autoResolveHorarios(): Promise<AutoResolveResult> {
  return apiFetch('/horarios/auto-resolve', { method: 'POST' });
}

export async function fetchSuggestedSlots(data: {
  idAno: number;
  idSeccion: number;
  idMateria: number;
  diaSemana?: string;
  duracionMinutos?: number;
  aula?: string;
  idHorarioExcluir?: number;
}): Promise<SlotSuggestion[]> {
  return apiFetch('/horarios/suggest-slots', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// -------------------------------------------------------------
// 7. RESPALDO Y RESTAURACIÓN (ROL EXCLUSIVO: DIRECTOR)
// -------------------------------------------------------------
export async function fetchBackupStats() {
  return apiFetch<{
    nombreInstitucion?: string;
    anoLectivo?: string;
    anosEscolares: number;
    secciones: number;
    materias: number;
    estudiantes: number;
    representantes: number;
    asistencias: number;
    resumenesAsistencia?: number;
    horarios: number;
    lapsosEscolares?: number;
    suscripcionesPush?: number;
    usuariosPersonal: number;
    logsAuditoria: number;
    logsBackups?: number;
  }>('/backup/stats');
}

export async function fetchBackupStatus(): Promise<BackupPersistenceStatus> {
  return apiFetch<BackupPersistenceStatus>('/backup/status');
}

export async function fetchBackupLogs(params?: {
  page?: number;
  limit?: number;
  tipo?: TipoBackupLog;
  origen?: OrigenBackupLog;
  estado?: EstadoBackupLog;
  search?: string;
}): Promise<PaginatedResponse<BackupLog>> {
  return apiFetch<PaginatedResponse<BackupLog>>(
    `/backup/logs${buildQuery({
      page: params?.page,
      limit: params?.limit,
      tipo: params?.tipo,
      origen: params?.origen,
      estado: params?.estado,
      search: params?.search,
    })}`
  );
}

export async function downloadBackupByLogId(
  logId: number,
  fallbackFilename?: string | null
): Promise<string> {
  const headers = buildAuthHeaders();

  const res = await fetch(`/api/backup/logs/${logId}/download`, {
    method: 'GET',
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let message = `Error HTTP ${res.status}`;
    let code: string | undefined;
    try {
      const errData = await res.json();
      message = errData?.error || errData?.mensaje || message;
      code = errData?.code;
    } catch {
      // Ignorar si no es JSON
    }
    if (res.status === 401 || (res.status === 403 && code === 'USER_INACTIVE')) {
      setStoredToken(null);
      notifyUnauthorized({ code, message, status: res.status });
    }
    throw new Error(message);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^";\n]+)"?/i);
  const filename = match?.[1] || fallbackFilename || `backup_${logId}.json`;

  const blob = await res.blob();
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(blobUrl);
  }
  return filename;
}

export async function exportDatabaseBackup(): Promise<any> {
  return apiFetch('/backup/export');
}

export async function restoreDatabaseBackup(backupData: any): Promise<{
  success: boolean;
  mensaje: string;
  tablasRestauradas: number;
  nombreInstitucion?: string;
  anoLectivo?: string;
}> {
  return apiFetch('/backup/restore', {
    method: 'POST',
    body: JSON.stringify(backupData),
  });
}

export async function resetDatabaseToMaster(): Promise<{
  success: boolean;
  mensaje: string;
}> {
  return apiFetch('/backup/reset', {
    method: 'POST',
    body: JSON.stringify({ confirmacion: 'CONFIRMAR' }),
  });
}

// -------------------------------------------------------------
// 8. NOTIFICACIONES WEB PUSH EN TIEMPO REAL
// -------------------------------------------------------------
export async function fetchVapidPublicKey(): Promise<{ publicKey: string; fingerprint?: string }> {
  return apiFetch('/push/vapid-public-key');
}

export async function fetchPushStatus(endpoint?: string): Promise<{
  activeDevices: number;
  currentEndpointActive?: boolean;
  otherAccountsOnEndpoint?: number;
  vapidMismatchDetected?: boolean;
  vapidKeyHash?: string | null;
  lastAuthFailureAt?: string | null;
}> {
  return apiFetch(`/push/status${buildQuery({ endpoint })}`);
}

export async function subscribeToPushNotifications(subscription: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}): Promise<{ success: boolean; idSubscription: number }> {
  return apiFetch('/push/subscribe', {
    method: 'POST',
    body: JSON.stringify(subscription),
  });
}

export async function rotatePushSubscription(payload: {
  oldEndpoint: string;
  oldKeys: { p256dh: string; auth: string };
  newSubscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
}): Promise<{ success: boolean; idSubscription?: number }> {
  return apiFetch('/push/rotate', {
    method: 'POST',
    headers: { 'X-Requested-With': 'EduAsist-Client' },
    body: JSON.stringify(payload),
  });
}

export async function unsubscribeFromPushNotifications(endpoint: string): Promise<{
  success: boolean;
  removed: boolean;
  remainingOnEndpoint?: number;
}> {
  return apiFetch('/push/unsubscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint }),
  });
}

export async function sendTestPushNotification(currentEndpoint?: string): Promise<{
  success: boolean;
  sent: number;
  failed: number;
  totalDevices: number;
  expiredRemoved: number;
  expiredEndpoints?: string[];
  currentEndpointExpired?: boolean;
  message: string;
}> {
  return apiFetch('/push/test', {
    method: 'POST',
    body: JSON.stringify(currentEndpoint ? { currentEndpoint } : {}),
  });
}

export async function fetchMilestonePushStatus(): Promise<MilestonePushStatusResponse> {
  return apiFetch('/push/milestones/status');
}

export interface MilestonePushTriggerResponse {
  success: boolean;
  queued?: boolean;
  tipo: 'entrada' | 'receso' | 'salida';
  trigger: 'auto' | 'manual';
  date: string;
  sentAt: string;
  sent: number;
  failed: number;
  targetRepresentantes: number;
  targetDevices: number;
  eligibleRepresentantes?: number;
  inboxCreated?: number;
  expiredRemoved: number;
  telegram?: TelegramAnnouncementSummary;
  message: string;
}

export async function triggerMilestonePush(data: {
  tipo: 'entrada' | 'receso' | 'salida';
  mensajePersonalizado?: string;
}): Promise<MilestonePushTriggerResponse> {
  return apiFetch('/push/milestones/trigger', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function triggerEntradaInstitucional(data?: {
  mensajePersonalizado?: string;
}): Promise<MilestonePushTriggerResponse> {
  return apiFetch('/entrada-institucional/disparar', {
    method: 'POST',
    body: JSON.stringify(data || {}),
  });
}

export async function notifyHoraLibre(data: {
  idAno: number;
  idSeccion: number;
  idMateria: number;
  idHorario?: number | null;
  idDocenteTitular?: number | null;
  horaBloque?: string | null;
  descripcion?: string | null;
}): Promise<HoraLibreNotificationResult> {
  return apiFetch('/notificaciones/hora-libre', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// -------------------------------------------------------------
// 9. PROMOCIÓN MASIVA DE ESTUDIANTES
// -------------------------------------------------------------
export async function fetchEstadoPromocionesCiclo(): Promise<EstadoPromocionesCicloResponse> {
  return apiFetch('/estudiantes/promover/estado');
}

export async function promoverEstudiantes(
  payload: PromocionMasivaPayload
): Promise<PromocionMasivaResult> {
  return apiFetch('/estudiantes/promover', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// -------------------------------------------------------------
// 10. CALENDARIO DE DÍAS NO LABORABLES Y FERIADOS
// -------------------------------------------------------------
export async function fetchDiasNoLaborables(): Promise<DiaNoLaborable[]> {
  return apiFetch('/calendario/no-laborables');
}

export async function createDiaNoLaborable(data: {
  fechaInicio: string;
  fechaFin: string;
  motivo: string;
  lapsoId?: number | null;
}): Promise<DiaNoLaborable> {
  return apiFetch('/calendario/no-laborables', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function deleteDiaNoLaborable(id: number): Promise<{ success: boolean }> {
  return apiFetch(`/calendario/no-laborables/${id}`, {
    method: 'DELETE',
  });
}

export async function verificarDiaNoLaborable(
  fecha: string
): Promise<VerificarDiaNoLaborableResult> {
  return apiFetch(`/calendario/verificar${buildQuery({ fecha })}`);
}

// -------------------------------------------------------------
// 11. BANDEJA DE NOTIFICACIONES DEL REPRESENTANTE
// -------------------------------------------------------------
export async function fetchRepresentanteNotificaciones(
  idRepresentante: number,
  options?: { unread?: boolean; limit?: number }
): Promise<{ notificaciones: NotificacionRepresentante[]; unreadCount: number }> {
  return apiFetch(
    `/portal/representante/${idRepresentante}/notificaciones${buildQuery({
      unread: options?.unread ? 'true' : undefined,
      limit: options?.limit,
    })}`
  );
}

export async function markNotificacionLeida(
  idRepresentante: number,
  idNotificacion: number
): Promise<{ success: boolean; notificacion: NotificacionRepresentante }> {
  return apiFetch(
    `/portal/representante/${idRepresentante}/notificaciones/${idNotificacion}/leer`,
    { method: 'PATCH' }
  );
}

export async function markTodasNotificacionesLeidas(
  idRepresentante: number
): Promise<{ success: boolean; updatedCount: number }> {
  return apiFetch(`/portal/representante/${idRepresentante}/notificaciones/leer-todas`, {
    method: 'PATCH',
  });
}

// -------------------------------------------------------------
// 12. CIERRE DE AÑO LECTIVO, COMPACTACIÓN Y RETENCIÓN DE DATOS
// -------------------------------------------------------------
export async function fetchResumenesAsistencia(filters?: {
  estudianteId?: number;
  anioLectivo?: string;
  lapsoId?: number;
}): Promise<ResumenAsistenciaConsolidado[]> {
  return apiFetch<ResumenAsistenciaConsolidado[]>(
    `/mantenimiento/resumenes-asistencia${buildQuery({
      estudianteId: filters?.estudianteId,
      anioLectivo: filters?.anioLectivo,
      lapsoId: filters?.lapsoId,
    })}`
  );
}

export async function ejecutarCierreAnioEscolar(
  payload: CierreAnioEscolarRequest
): Promise<CierreAnioEscolarResponse> {
  return apiFetch<CierreAnioEscolarResponse>('/mantenimiento/cierre-anio-escolar', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function limpiarDatosAntiguos(
  payload: LimpiezaAntiguosRequest
): Promise<LimpiezaAntiguosResponse> {
  return apiFetch<LimpiezaAntiguosResponse>('/mantenimiento/limpiar-antiguos', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// -------------------------------------------------------------
// 13. CANAL INSTITUCIONAL DE TELEGRAM (CARTELERA PÚBLICA)
// -------------------------------------------------------------
export interface TelegramChannelStatus {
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

export interface TelegramConfigUpdatePayload {
  enabled?: boolean;
  botToken?: string;
  channelId?: string;
  events?: Partial<TelegramEventSwitches>;
  clearCredentials?: boolean;
  useEnvDefaults?: boolean;
}

export interface TelegramConfigUpdateResponse {
  success: boolean;
  status: TelegramChannelStatus;
  message: string;
}

export interface TelegramTestResponse {
  ok: boolean;
  configured: boolean;
  notificationsEnabled?: boolean;
  missing?: Array<'TELEGRAM_BOT_TOKEN' | 'TELEGRAM_CHANNEL_ID'>;
  status?: TelegramChannelStatus;
  message?: string;
  error?: string;
}

export interface TelegramBroadcastPayload {
  title?: string;
  message: string;
}

export interface TelegramBroadcastResponse {
  ok: boolean;
  configured: boolean;
  notificationsEnabled?: boolean;
  status?: TelegramChannelStatus;
  message?: string;
  error?: string;
}

export async function fetchTelegramConfig(): Promise<TelegramChannelStatus> {
  return apiFetch<TelegramChannelStatus>('/telegram/config');
}

export async function fetchTelegramStatus(): Promise<TelegramChannelStatus> {
  return apiFetch<TelegramChannelStatus>('/telegram/config');
}

export async function updateTelegramConfig(
  payload: TelegramConfigUpdatePayload
): Promise<TelegramConfigUpdateResponse> {
  return apiFetch<TelegramConfigUpdateResponse>('/telegram/config', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function clearTelegramConfig(): Promise<TelegramConfigUpdateResponse> {
  return apiFetch<TelegramConfigUpdateResponse>('/telegram/config', {
    method: 'DELETE',
  });
}

export async function testTelegramChannel(): Promise<TelegramTestResponse> {
  return apiFetch<TelegramTestResponse>('/telegram/test', {
    method: 'POST',
  });
}

export async function sendTelegramBroadcast(
  payload: TelegramBroadcastPayload
): Promise<TelegramBroadcastResponse> {
  return apiFetch<TelegramBroadcastResponse>('/telegram/broadcast', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
