export type EstadoAsistencia = 'Presente' | 'Tarde' | 'Ausente' | 'Justificado' | 'Reposo Médico';

export type RolUsuario =
  | 'director'
  | 'coordinador'
  | 'coordinador_seccional'
  | 'docente'
  | 'docente_suplente';

export interface Usuario {
  id: number;
  uid: string;
  usuario?: string | null;
  email: string;
  nombre: string;
  apellidos: string;
  cedula?: string | null;
  telefono?: string | null;
  rol: RolUsuario;
  cargo?: string | null;
  activo?: boolean;
  createdAt?: string | Date | null;
  materiasAsignadas?: Materia[];
  anosAsignados?: number[];
}

export interface ConfiguracionInstitucional {
  idConfig: number;
  clave: string;
  valor: string;
  descripcion?: string | null;
  updatedAt?: string | Date | null;
}

export interface InstitutionalConfigSummary {
  anoLectivo: string;
  nombreInstitucion: string;
  codigoPlantel?: string;
  institutionId?: string;
  horaEntrada?: string;
  horaRecesoInicio: string;
  horaRecesoFin: string;
  horaSalida: string;
  alertaEntradaActiva?: boolean;
  alertaRecesoActiva: boolean;
  alertaSalidaActiva: boolean;
  raw?: ConfiguracionInstitucional[];
}

export interface TelegramEventSwitches {
  entrada: boolean;
  asistenciaSeccion: boolean;
  horaLibre: boolean;
  receso: boolean;
  salida: boolean;
  diasFeriados: boolean;
}

export interface TelegramAnnouncementSummary {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  statusCode?: number;
  error?: string;
}

export type TelegramLastStatus = 'ok' | 'error' | 'disabled';

export interface TelegramInstitutionalConfig {
  enabled: boolean;
  institutionFilterId: string;
  institutionDisplayName: string;
  channelId: string;
  events: TelegramEventSwitches;
  lastSentAt: string | null;
  lastStatus: TelegramLastStatus;
  lastError: string | null;
  updatedAt: string;
}

export interface TelegramAvailableInstitution {
  id: string;
  name: string;
  source: 'plantel' | 'respaldo' | 'predeterminado';
}

export type MilestoneTipo = 'entrada' | 'receso' | 'salida';

export interface MilestoneDispatchRecord {
  date: string;
  tipo: MilestoneTipo;
  sentAt: string;
  sent: number;
  failed: number;
  targetReps: number;
  trigger: 'auto' | 'manual';
  institutionId?: string | null;
  institutionName?: string | null;
}

export interface MilestonePushStatusResponse {
  targetDevices: number;
  targetRepresentantes: number;
  serverSchoolTime: string;
  serverSchoolDate: string;
  timezone: string;
  recentHistory: MilestoneDispatchRecord[];
}

export interface RecesoInstitucional {
  idReceso: number;
  nombre: string;
  horaInicio: string;
  horaFin: string;
  activo: boolean;
  descripcion?: string | null;
}

export interface SalidaInstitucional {
  idSalida: number;
  nombre: string;
  horaSalida: string;
  idAno?: number | null;
  nombreNivel?: string | null;
  activo: boolean;
  notificarPush: boolean;
  descripcion?: string | null;
  ultimaNotificacionFecha?: string | null;
  ultimaNotificacionHora?: string | null;
  ultimaNotificacionAutoFecha?: string | null;
  ultimaNotificacionAutoHora?: string | null;
}

export interface EntradaInstitucional {
  idEntrada: number;
  nombre: string;
  horaEntrada: string;
  idAno?: number | null;
  nombreNivel?: string | null;
  activo: boolean;
  notificarPush: boolean;
  descripcion?: string | null;
  ultimaNotificacionFecha?: string | null;
  ultimaNotificacionHora?: string | null;
  ultimaNotificacionAutoFecha?: string | null;
  ultimaNotificacionAutoHora?: string | null;
}

export interface AnoEscolar {
  idAno: number;
  nombreNivel: string;
  activo: boolean;
  secciones?: Seccion[];
}

export interface LapsoEscolar {
  id: number;
  nombre: string; // ej. "Primer Lapso", "Segundo Lapso", "Tercer Lapso"
  numeroLapso: 1 | 2 | 3;
  fechaInicio: string; // YYYY-MM-DD
  fechaFin: string; // YYYY-MM-DD
  anioEscolar: string; // ej. "2025 - 2026"
  activo: boolean;
  cerradoAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface Seccion {
  idSeccion: number;
  idAno: number;
  nombreSeccion: string;
  nombreNivel?: string;
  totalEstudiantes?: number;
}

export interface Materia {
  idMateria: number;
  idAno: number;
  nombreMateria: string;
  nombreNivel?: string;
  docenteAsignado?: {
    idUsuario: number;
    nombre: string;
    apellidos: string;
    email: string;
  } | null;
  docentesAsignados?: Array<{
    idUsuario: number;
    nombre: string;
    apellidos: string;
    email: string;
  }>;
}

export interface DocenteMateria {
  idAsignacion: number;
  idUsuario: number;
  idMateria: number;
  usuarioNombre?: string;
  usuarioApellidos?: string;
  usuarioRol?: RolUsuario;
  nombreMateria?: string;
  nombreNivel?: string;
  idAno?: number;
}

export interface SuplenciaDocente {
  idSuplencia: number;
  idSuplente: number;
  idDocenteTitular: number;
  idDocenteMateria?: number | null;
  alcanceCompleto?: boolean;
  idMateria?: number | null;
  idAno?: number | null;
  idSeccion?: number | null;
  activo: boolean;
  fechaInicio?: string | null;
  fechaFin?: string | null;
  motivo?: string | null;
  createdAt?: string;
  suplenteNombre?: string;
  suplenteApellidos?: string;
  suplenteEmail?: string;
  titularNombre?: string;
  titularApellidos?: string;
  titularEmail?: string;
  nombreMateria?: string;
  nombreNivel?: string;
  nombreSeccion?: string | null;
  materiasTitularResumen?: Array<{
    idMateria: number;
    nombreMateria: string;
    idAno: number;
    nombreNivel?: string;
  }>;
}

export interface Horario {
  idHorario: number;
  idAno: number;
  idSeccion: number;
  idMateria: number;
  diaSemana: string; // 'Lunes' | 'Martes' | 'Miércoles' | 'Jueves' | 'Viernes'
  horaInicio: string; // '07:00'
  horaFin: string; // '08:30'
  aula?: string | null;
  nombreNivel?: string;
  nombreSeccion?: string;
  nombreMateria?: string;
  idDocente?: number | null;
  docentesIds?: number[];
  docenteNombre?: string;
  docenteApellidos?: string;
  nombreDocente?: string;
  esSuplencia?: boolean;
  idSuplencia?: number | null;
  docenteTitularNombre?: string | null;
  motivoSuplencia?: string | null;
}

export interface ConflictoHorarioItem {
  type: 'docente' | 'aula' | 'seccion' | 'receso' | 'entrada' | 'salida';
  message: string;
  details?: {
    profesor?: string;
    aula?: string;
    seccion?: string;
    materia?: string;
    horarioExistente?: string;
  };
}

export interface ConflictoHorarioResult {
  hasConflict: boolean;
  conflicts: ConflictoHorarioItem[];
}

export interface Representante {
  idRepresentante: number;
  usuario?: string | null;
  cedula: string;
  nombres: string;
  apellidos: string;
  telefono?: string | null;
  email: string;
  activo?: boolean;
}

export type EstadoAcademicoEstudiante = 'ACTIVO' | 'EGRESADO' | 'RETIRADO';

export interface Estudiante {
  idEstudiante: number;
  cedula: string;
  nombres: string;
  apellidos: string;
  idAnoActual: number | null;
  idSeccion?: number | null;
  idRepresentante: number;
  estadoAcademico?: EstadoAcademicoEstudiante;
  nombreNivel?: string;
  nombreSeccion?: string | null;
  representanteNombres?: string;
  representanteApellidos?: string;
  representanteCedula?: string;
  representanteTelefono?: string | null;
  representanteEmail?: string;
}

export interface DiaNoLaborable {
  id: number;
  fechaInicio: string; // YYYY-MM-DD
  fechaFin: string; // YYYY-MM-DD
  motivo: string;
  lapsoId?: number | null;
  lapsoNombre?: string | null;
  createdAt?: string | null;
}

export interface VerificarDiaNoLaborableResult {
  fecha: string;
  esNoLaborable: boolean;
  esFinDeSemana: boolean;
  motivo: string | null;
  registro?: DiaNoLaborable | null;
}

export interface PromocionMasivaPayload {
  anioOrigenId: number;
  seccionOrigenId: number | null;
  anioDestinoId: number | 'EGRESADO';
  seccionDestinoId?: number | null;
  estudiantesIds: number[];
  confirmarDoble?: boolean;
}

export interface PromocionMasivaResult {
  success: boolean;
  promovidosCount: number;
  estadoDestino: EstadoAcademicoEstudiante;
  destinoLabel: string;
  estudiantesPromovidos: number[];
  cicloLectivo: string;
  anioOrigenNombre: string;
  seccionOrigenNombre: string;
  advertenciasAplicadas?: string[];
  message: string;
}

export interface PromocionCicloAuditItem {
  idLog: number;
  fecha: string;
  cicloLectivo: string;
  anioOrigenId: number;
  anioOrigenNombre: string;
  seccionOrigenId: number | null;
  seccionOrigenNombre: string | null;
  anioDestinoId: number | 'EGRESADO';
  seccionDestinoId: number | null;
  destinoLabel: string;
  promovidosCount: number;
  estudiantesIds?: number[];
  usuario: string;
  confirmarDoble?: boolean;
}

export interface EstadoPromocionesCicloResponse {
  cicloActual: string;
  promociones: PromocionCicloAuditItem[];
  origenesPromovidosKeys: string[];
  destinosConPromocionesAnos: number[];
  destinosConPromocionesKeys: string[];
  estudiantesPromovidosCicloIds: number[];
  lapsoActivo?: { id: number; nombre: string; anioEscolar: string } | null;
}

export interface RegistroAsistencia {
  idAsistencia: number;
  idEstudiante: number;
  idMateria: number;
  lapsoId?: number | null;
  lapsoNombre?: string | null;
  numeroLapso?: number | null;
  fecha: string;
  horaEntrada: string;
  estado: EstadoAsistencia;
  motivoJustificacion?: string | null;
  numeroJustificante?: string | null;
  fechaRecepcionDocumento?: string | null;
  modificadoPorId?: number | null;
  modificadoPorNombre?: string | null;
  modificadoPorRol?: RolUsuario | null;
  fechaModificacion?: string | null;
  estudianteCedula?: string;
  estudianteNombres?: string;
  estudianteApellidos?: string;
  nombreMateria?: string;
  nombreNivel?: string;
  nombreSeccion?: string | null;
  idRepresentante?: number;
}

export type TipoNotificacionRepresentante =
  | 'entrada'
  | 'asistencia'
  | 'justificacion'
  | 'receso'
  | 'salida'
  | 'hora_libre';

export interface NotificacionRepresentante {
  idNotificacion: number;
  idRepresentante: number;
  tipo: TipoNotificacionRepresentante;
  titulo: string;
  mensaje: string;
  fechaEvento: string;
  horaEvento: string;
  leida: boolean;
  leidaAt?: string | null;
  createdAt: string;
  metadata?: {
    idEstudiante?: number;
    estudianteNombre?: string;
    idMateria?: number;
    nombreMateria?: string;
    estado?: EstadoAsistencia;
    idEntrada?: number;
    nombreEntrada?: string;
    idSalida?: number;
    nombreSalida?: string;
    alcance?: string;
    idAno?: number;
    nombreNivel?: string;
    idSeccion?: number;
    nombreSeccion?: string;
    idHorario?: number;
    docenteTitularNombre?: string;
    motivo?: string;
  };
}

export interface HoraLibreNotificationResult {
  success: boolean;
  queued: boolean;
  fecha: string;
  horaEvento: string;
  idAno: number;
  nombreNivel: string;
  idSeccion: number;
  nombreSeccion: string;
  idMateria: number;
  nombreMateria: string;
  horaBloque?: string | null;
  docenteTitularNombre: string;
  descripcion: string;
  totalEstudiantes: number;
  totalRepresentantes: number;
  totalDispositivos: number;
  sent: number;
  failed: number;
  expiredRemoved: number;
  mensaje: string;
}

export interface PortalRepresentanteData {
  representante: Representante;
  configuracion: {
    anoLectivo: string;
    nombreInstitucion: string;
  };
  lapsos?: LapsoEscolar[];
  lapsoActivo?: LapsoEscolar | null;
  recesos: RecesoInstitucional[];
  entradas?: EntradaInstitucional[];
  salidas?: SalidaInstitucional[];
  notificaciones?: NotificacionRepresentante[];
  notificacionesNoLeidas?: number;
  estudiantes: Array<{
    idEstudiante: number;
    cedula: string;
    nombres: string;
    apellidos: string;
    idAnoActual: number | null;
    idSeccion?: number | null;
    estadoAcademico?: EstadoAcademicoEstudiante;
    nombreNivel: string;
    nombreSeccion?: string | null;
    horarios?: Horario[];
  }>;
  asistencias: Array<{
    idAsistencia: number;
    idEstudiante: number;
    lapsoId?: number | null;
    lapsoNombre?: string | null;
    numeroLapso?: number | null;
    fecha: string;
    horaEntrada: string;
    estado: EstadoAsistencia;
    nombreMateria: string;
    motivoJustificacion?: string | null;
    numeroJustificante?: string | null;
    fechaRecepcionDocumento?: string | null;
    modificadoPorNombre?: string | null;
    fechaModificacion?: string | null;
  }>;
  resumenesHistoricos?: ResumenAsistenciaConsolidado[];
}

export interface AutoResolveResult {
  success: boolean;
  totalBlocks: number;
  initialConflicts: number;
  finalConflicts: number;
  message: string;
}

export interface SlotSuggestion {
  diaSemana: string;
  horaInicio: string;
  horaFin: string;
  aula?: string | null;
  bloqueTexto: string;
  fechaReferencia?: string;
  esNoLaborable?: boolean;
  motivoNoLaborable?: string | null;
  esDiaSeleccionado?: boolean;
}

export interface AuditLog {
  idLog: number;
  idUsuario?: number | null;
  emailOCedula?: string | null;
  rol?: string | null;
  accion: string;
  entidad: string;
  idEntidad?: string | null;
  ipOrigen?: string | null;
  userAgent?: string | null;
  detalles?: Record<string, any> | string | null;
  createdAt: string;
}

export interface AuthTokenPayload {
  userId: number;
  emailOrCedula: string;
  rol?: RolUsuario | 'representante';
  type: 'staff' | 'representante';
  sid?: string;
  iat?: number;
  exp?: number;
}

export interface AuthMeResponse {
  authenticated: boolean;
  type?: 'staff' | 'representante';
  redirectPortal?: 'staff' | 'representante';
  token?: string;
  user?: Usuario;
  representante?: Representante;
  idleTimeoutMs?: number;
  maxSessionMs?: number;
  code?: string;
  error?: string;
}

export interface LoginResponse {
  authenticated: boolean;
  type: 'staff' | 'representante';
  redirectPortal: 'staff' | 'representante';
  token?: string;
  user?: Usuario;
  representante?: Representante;
  idleTimeoutMs?: number;
  maxSessionMs?: number;
  mensaje?: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  totalCount: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface AttendanceSummaryStats {
  total: number;
  presentes: number;
  tardes: number;
  ausentes: number;
  justificadosYReposos: number;
  porcentajeAsistencia: number;
  diasHabiles?: number;
  diasNoLaborablesExcluidos?: number;
}

export interface LapsoBreakdownStats extends AttendanceSummaryStats {
  lapsoId: number | null;
  nombre: string;
  numeroLapso: number | null;
  fechaInicio?: string;
  fechaFin?: string;
  anioEscolar?: string;
  activo?: boolean;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: PaginationMeta;
  summary?: AttendanceSummaryStats;
  lapsoBreakdown?: LapsoBreakdownStats[];
  lapsoFiltro?: LapsoEscolar | null;
}

export interface ResumenAsistenciaConsolidado {
  idResumen: number;
  estudianteId: number;
  estudianteCedula?: string;
  estudianteNombre?: string;
  estadoAcademico?: EstadoAcademicoEstudiante;
  anioEscolarId: number | null;
  nombreNivel?: string;
  anioLectivo: string;
  lapsoId: number | null;
  lapsoNombre?: string | null;
  totalRegistros: number;
  presentes: number;
  ausentes: number;
  tardes: number;
  justificados: number;
  reposoMedico: number;
  porcentajeAsistencia: number;
  fechaCompactacion: string;
}

export interface CierreAnioEscolarRequest {
  anioLectivo?: string;
  lapsoIds?: number[];
  incluirInactivosAniosAnteriores?: boolean;
  incluirLapsosCerrados?: boolean;
  nuevoAnoLectivo?: string;
  dryRun?: boolean;
  confirmado?: boolean;
}

export interface CierreAnioEscolarMetricas {
  anoLectivoActivoActual: string;
  anoLectivoActivoDespues: string;
  totalAsistenciasAntes: number;
  asistenciasACompactar: number;
  asistenciasADepurar: number;
  asistenciasConservadas: number;
  resumenesGeneradosCount: number;
  resumenesNuevosCount: number;
  resumenesActualizadosCount: number;
  estudiantesAfectadosCount: number;
  estudiantesInactivosAfectadosCount: number;
  lapsosAfectadosCount: number;
}

export interface CierreAnioEscolarResponse {
  success: boolean;
  dryRun: boolean;
  mensaje: string;
  metricas: CierreAnioEscolarMetricas;
  anosDisponibles: string[];
  lapsosDisponibles: LapsoEscolar[];
  resumenesGenerados: ResumenAsistenciaConsolidado[];
  advertencias?: string[];
}

export interface LimpiezaAntiguosRequest {
  diasRetencionPush?: number;
  diasRetencionLogs?: number;
  diasRetencionNotificaciones?: number;
  diasRetencionHitos?: number;
  limpiarPush?: boolean;
  limpiarLogs?: boolean;
  limpiarNotificaciones?: boolean;
  limpiarHitos?: boolean;
  dryRun?: boolean;
  confirmado?: boolean;
}

export interface LimpiezaAntiguosResponse {
  success: boolean;
  dryRun: boolean;
  diasRetencionPush: number;
  diasRetencionLogs: number;
  diasRetencionNotificaciones?: number;
  diasRetencionHitos?: number;
  pushTotalAntes: number;
  pushEliminadas: number;
  pushConservadas: number;
  logsTotalAntes: number;
  logsEliminados: number;
  logsConservados: number;
  notificacionesTotalAntes?: number;
  notificacionesEliminadas?: number;
  notificacionesConservadas?: number;
  hitosTotalAntes?: number;
  hitosEliminados?: number;
  hitosConservados?: number;
  desgloseLogsPorAccion: Record<string, number>;
  mensaje: string;
}

export type TipoBackupLog = 'completo' | 'cierre_anio';
export type OrigenBackupLog = 'manual' | 'previo_cierre';
export type EstadoBackupLog = 'exitoso' | 'fallido';

export interface BackupLog {
  id: number;
  fechaHora: string;
  usuarioId?: number | null;
  usuarioNombre: string;
  usuarioEmail?: string | null;
  tipo: TipoBackupLog;
  origen: OrigenBackupLog;
  estado: EstadoBackupLog;
  tamanoBytes: number;
  totalRegistros: number;
  checksum?: string | null;
  archivoNombre?: string | null;
  nombreInstitucion?: string | null;
  descargableEnServidor?: boolean;
  detalleError?: string | null;
}

export interface BackupPersistenceStatus {
  persistenceMode: 'firestore' | 'local_persistent' | 'local_ephemeral';
  isFirestoreConnected: boolean;
  hasFirebaseCredentials: boolean;
  firestoreCollectionPath: string | null;
  firestoreProjectId: string | null;
  firestoreDatabaseId: string | null;
  firestoreLastSyncAt: string | null;
  firestoreStateByteSize: number | null;
  firestoreError: string | null;
  firebaseEnvChecklist?: {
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
  hasFixedJwtSecret: boolean;
  hasFixedVapidKeys: boolean;
  hasPersistedVapidKeysInDb?: boolean;
  hasFixedTelegramEnv: boolean;
  nodeEnv: string;
}
