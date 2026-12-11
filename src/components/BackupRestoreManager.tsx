import React, { useState, useEffect, useRef } from 'react';
import {
  Database,
  Download,
  Upload,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  FileJson,
  RotateCcw,
  Server,
  Users,
  Calendar,
  Layers,
  Clock,
  Key,
  Archive,
  History,
  Search,
  ChevronLeft,
  ChevronRight,
  HardDriveDownload,
  X,
  Building2,
  AlertTriangle,
  HardDrive,
  Cloud,
} from 'lucide-react';
import type {
  Usuario,
  BackupLog,
  BackupPersistenceStatus,
  TipoBackupLog,
  EstadoBackupLog,
  PaginationMeta,
} from '../types.ts';
import {
  fetchBackupStats,
  fetchBackupStatus,
  fetchBackupLogs,
  downloadBackupByLogId,
  exportDatabaseBackup,
  restoreDatabaseBackup,
  resetDatabaseToMaster,
} from '../lib/api.ts';
import { DataLifecycleManager } from './DataLifecycleManager.tsx';
import { ReloadTableButton } from './ReloadTableButton.tsx';
import { getLocalTodayDateString } from '../lib/utils.ts';

interface BackupRestoreManagerProps {
  currentUser: Usuario | null;
  onRefreshData?: () => Promise<void> | void;
}

export const BackupRestoreManager: React.FC<BackupRestoreManagerProps> = ({
  currentUser,
  onRefreshData,
}) => {
  const isDirector = currentUser?.rol === 'director';
  const [activeSubTab, setActiveSubTab] = useState<'respaldos' | 'historial' | 'mantenimiento'>('respaldos');

  const [stats, setStats] = useState<{
    anosEscolares: number;
    secciones: number;
    materias: number;
    estudiantes: number;
    representantes: number;
    asistencias: number;
    resumenesAsistencia?: number;
    horarios: number;
    suscripcionesPush?: number;
    usuariosPersonal: number;
    logsAuditoria: number;
    logsBackups?: number;
    nombreInstitucion?: string;
    anoLectivo?: string;
  } | null>(null);

  const [persistenceStatus, setPersistenceStatus] = useState<BackupPersistenceStatus | null>(null);
  const [loadingStats, setLoadingStats] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [restoring, setRestoring] = useState<boolean>(false);
  const [resetting, setResetting] = useState<boolean>(false);

  // Backup Logs state
  const [backupLogs, setBackupLogs] = useState<BackupLog[]>([]);
  const [logsPagination, setLogsPagination] = useState<PaginationMeta | null>(null);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [logsPage, setLogsPage] = useState<number>(1);
  const [logsTipoFilter, setLogsTipoFilter] = useState<'' | TipoBackupLog>('');
  const [logsEstadoFilter, setLogsEstadoFilter] = useState<'' | EstadoBackupLog>('');
  const [logsSearchInput, setLogsSearchInput] = useState<string>('');
  const [logsSearchQuery, setLogsSearchQuery] = useState<string>('');
  const [downloadingLogId, setDownloadingLogId] = useState<number | null>(null);
  const statsSeqRef = useRef<number>(0);
  const logsSeqRef = useRef<number>(0);

  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // File upload state for restore
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileContent, setFileContent] = useState<any>(null);
  const [showRestoreModal, setShowRestoreModal] = useState<boolean>(false);

  // Reset seed confirmation state
  const [showResetModal, setShowResetModal] = useState<boolean>(false);
  const [resetConfirmText, setResetConfirmText] = useState<string>('');

  const [restoreModalError, setRestoreModalError] = useState<string | null>(null);
  const [resetModalError, setResetModalError] = useState<string | null>(null);

  const formatBytes = (bytes: number): string => {
    const val = Math.max(0, Number(bytes) || 0);
    if (val < 1024) return `${val} B`;
    if (val < 1024 * 1024) return `${(val / 1024).toFixed(1)} KB`;
    return `${(val / (1024 * 1024)).toFixed(2)} MB`;
  };

  const formatDateTime = (iso: string): string => {
    try {
      return new Date(iso).toLocaleString('es-VE', {
        timeZone: 'America/Caracas',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  const loadStats = async () => {
    if (!currentUser || currentUser.rol !== 'director') return;
    const seq = ++statsSeqRef.current;
    setLoadingStats(true);
    try {
      const [data, statusData] = await Promise.all([
        fetchBackupStats(),
        fetchBackupStatus().catch(() => null),
      ]);
      if (seq !== statsSeqRef.current) return;
      setStats(data);
      if (statusData) {
        setPersistenceStatus(statusData);
      }
    } catch (err: any) {
      if (seq !== statsSeqRef.current) return;
      console.warn('Notice loading backup stats:', err?.message);
      if (err?.message?.includes('no encontrado') || err?.message?.includes('autenticado')) {
        setStatusMessage({
          type: 'error',
          text: 'Sesión no válida o desincronizada. Por favor, vuelva a identificarse como Director para gestionar respaldos.',
        });
        if (onRefreshData) {
          void Promise.resolve(onRefreshData()).catch(() => {});
        }
      } else {
        setStatusMessage({
          type: 'error',
          text: err.message || 'Error al conectar con el servicio de estadísticas.',
        });
      }
    } finally {
      if (seq === statsSeqRef.current) {
        setLoadingStats(false);
      }
    }
  };

  const loadBackupLogs = async (overridePage?: number) => {
    if (!currentUser || currentUser.rol !== 'director') return;
    const seq = ++logsSeqRef.current;
    setLoadingLogs(true);
    try {
      const res = await fetchBackupLogs({
        page: overridePage ?? logsPage,
        limit: 10,
        tipo: logsTipoFilter || undefined,
        estado: logsEstadoFilter || undefined,
        search: logsSearchQuery || undefined,
      });
      if (seq !== logsSeqRef.current) return;
      setBackupLogs(res.data);
      setLogsPagination(res.pagination);
    } catch (err: any) {
      if (seq !== logsSeqRef.current) return;
      console.warn('Notice loading backup logs:', err?.message);
      setStatusMessage({
        type: 'error',
        text: err?.message || 'No se pudo cargar el historial de respaldos.',
      });
    } finally {
      if (seq === logsSeqRef.current) {
        setLoadingLogs(false);
      }
    }
  };

  useEffect(() => {
    if (isDirector) {
      loadStats();
    }
  }, [isDirector]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setLogsSearchQuery(logsSearchInput.trim());
      setLogsPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [logsSearchInput]);

  useEffect(() => {
    if (isDirector && activeSubTab === 'historial') {
      loadBackupLogs();
    }
  }, [isDirector, activeSubTab, logsPage, logsTipoFilter, logsEstadoFilter, logsSearchQuery]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showRestoreModal && !restoring) {
        setShowRestoreModal(false);
        setRestoreModalError(null);
        setSelectedFile(null);
        setFileContent(null);
      } else if (showResetModal && !resetting) {
        setShowResetModal(false);
        setResetModalError(null);
        setResetConfirmText('');
      }
    };
    if (showRestoreModal || showResetModal) {
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }
  }, [showRestoreModal, restoring, showResetModal, resetting]);

  // Si no es director, denegar acceso inmediatamente
  if (!isDirector) {
    return (
      <div className="bg-white dark:bg-[#121212] p-8 rounded-3xl border border-rose-200 dark:border-rose-900 shadow-sm text-center max-w-2xl mx-auto my-8 space-y-4">
        <div className="w-14 h-14 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 rounded-2xl flex items-center justify-center mx-auto">
          <ShieldAlert className="w-8 h-8" />
        </div>
        <h3 className="text-lg font-black text-rose-900 dark:text-rose-200">
          Acceso Restringido
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          El módulo de <strong>Copia de Seguridad y Restauración de Base de Datos</strong> es de uso
          estricto y exclusivo para la <strong>Dirección General</strong> del plantel educativo.
          Cualquier intento de acceso o ejecución no autorizada es registrado en la bitácora de auditoría.
        </p>
      </div>
    );
  }

  // 1. Exportar Respaldo
  const handleExportBackup = async () => {
    setExporting(true);
    setStatusMessage(null);
    try {
      const backupData = await exportDatabaseBackup();
      const blob = new Blob([JSON.stringify(backupData, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const blobUrl = URL.createObjectURL(blob);
      const downloadAnchor = document.createElement('a');
      const filename =
        backupData?.metadata?.archivoSugerido ||
        `backup_eduasist_${getLocalTodayDateString()}_${Date.now()}.json`;
      downloadAnchor.setAttribute('href', blobUrl);
      downloadAnchor.setAttribute('download', filename);
      document.body.appendChild(downloadAnchor);
      try {
        downloadAnchor.click();
      } finally {
        downloadAnchor.remove();
        URL.revokeObjectURL(blobUrl);
      }

      const instName =
        backupData?.metadata?.nombreInstitucion || stats?.nombreInstitucion || '';
      setStatusMessage({
        type: 'success',
        text: `Copia de seguridad oficial descargada con éxito (${filename})${
          instName ? ` para "${instName}"` : ''
        } y registrada en el historial.`,
      });
      loadStats();
      if (activeSubTab === 'historial') {
        loadBackupLogs(1);
      }
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Error al exportar copia de seguridad.',
      });
      loadStats();
      if (activeSubTab === 'historial') {
        loadBackupLogs(1);
      }
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadBackupLog = async (log: BackupLog) => {
    setDownloadingLogId(log.id);
    setStatusMessage(null);
    try {
      const downloadedName = await downloadBackupByLogId(log.id, log.archivoNombre);
      setStatusMessage({
        type: 'success',
        text: `Respaldo archivado descargado correctamente (${downloadedName}).`,
      });
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'No se pudo descargar el archivo de respaldo desde el servidor.',
      });
    } finally {
      setDownloadingLogId(null);
    }
  };

  // 2. Manejo de archivo seleccionado para restauración
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.name.endsWith('.json')) {
      setStatusMessage({
        type: 'error',
        text: 'Por favor seleccione un archivo de respaldo en formato JSON válido.',
      });
      return;
    }

    setSelectedFile(file);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if (!parsed || !parsed.data) {
          throw new Error('Estructura de respaldo inválida. Falta el nodo principal "data".');
        }
        setFileContent(parsed);
        setRestoreModalError(null);
        setShowRestoreModal(true);
      } catch (err: any) {
        setStatusMessage({
          type: 'error',
          text: 'El archivo seleccionado no contiene un JSON de respaldo válido: ' + err.message,
        });
        setSelectedFile(null);
        setFileContent(null);
      }
    };
    reader.readAsText(file);
  };

  // 3. Ejecutar Restauración
  const handleConfirmRestore = async () => {
    if (!fileContent) return;
    setRestoring(true);
    setRestoreModalError(null);
    setStatusMessage(null);
    try {
      const result = await restoreDatabaseBackup(fileContent);
      setStatusMessage({
        type: 'success',
        text: `Restauración exitosa${
          result.nombreInstitucion ? ` (${result.nombreInstitucion})` : ''
        }: ${result.mensaje} (${result.tablasRestauradas} tablas sincronizadas).`,
      });
      setShowRestoreModal(false);
      setRestoreModalError(null);
      setSelectedFile(null);
      setFileContent(null);
      if (onRefreshData) await onRefreshData();
      await loadStats();
      if (activeSubTab === 'historial') await loadBackupLogs(1);
    } catch (err: any) {
      setRestoreModalError(err.message || 'Error durante la restauración de la base de datos.');
    } finally {
      setRestoring(false);
    }
  };

  // 4. Reiniciar a Semilla Maestra
  const handleResetToMasterSeed = async () => {
    setResetModalError(null);
    if (resetConfirmText.trim().toUpperCase() !== 'CONFIRMAR') {
      setResetModalError('Debe escribir la palabra CONFIRMAR exactamente para proceder con el reinicio.');
      return;
    }

    setResetting(true);
    setStatusMessage(null);
    try {
      const result = await resetDatabaseToMaster();
      setStatusMessage({
        type: 'success',
        text: result.mensaje + ' Acceso principal garantizado para el Director maestro (usuario: admin / correo: admin@eduasist.edu).',
      });
      setShowResetModal(false);
      setResetModalError(null);
      setResetConfirmText('');
      if (onRefreshData) await onRefreshData();
      await loadStats();
      if (activeSubTab === 'historial') await loadBackupLogs(1);
    } catch (err: any) {
      setResetModalError(err.message || 'Error al reiniciar la base de datos a la semilla maestra.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start space-x-3.5">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 flex items-center justify-center text-rose-600 dark:text-rose-400 shrink-0">
            <Database className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h2 className="text-xl font-bold text-slate-900 dark:text-[#F4F4F5] tracking-tight">
                Módulo de Respaldo & Restauración de Base de Datos
              </h2>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-900">
                <ShieldCheck className="w-3.5 h-3.5 text-rose-500" />
                Rol Exclusivo: Director
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Exportación de snapshots JSON completos, restauración controlada y gestión del usuario maestro inicial.
            </p>
          </div>
        </div>

        <ReloadTableButton
          size="md"
          label="Recargar métricas"
          onReload={loadStats}
          loading={loadingStats}
          className="self-start md:self-auto"
        />
      </div>

      {/* Sub-tab Switcher (Respaldos vs Historial vs Cierre de Año & Retención) */}
      <div className="bg-white dark:bg-[#121212] p-1.5 rounded-2xl border border-slate-200 dark:border-[#27272A] inline-flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setActiveSubTab('respaldos')}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
            activeSubTab === 'respaldos'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
          }`}
        >
          <Database className="w-4 h-4" />
          <span>Respaldo & Restauración JSON</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('historial')}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
            activeSubTab === 'historial'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
          }`}
        >
          <History className="w-4 h-4" />
          <span>Historial de Respaldos</span>
          {typeof stats?.logsBackups === 'number' && (
            <span
              className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] ${
                activeSubTab === 'historial'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-slate-300'
              }`}
            >
              {stats.logsBackups}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('mantenimiento')}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
            activeSubTab === 'mantenimiento'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
          }`}
        >
          <Archive className="w-4 h-4" />
          <span>Cierre de Año, Compactación & Retención</span>
        </button>
      </div>

      {/* Persistence Runtime Warning / Status Banner */}
      {persistenceStatus && persistenceStatus.persistenceMode === 'firestore' && (
        <div className="bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800/80 rounded-2xl p-4 sm:p-5 space-y-3 shadow-xs">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-900/50 border border-emerald-300 dark:border-emerald-700 flex items-center justify-center text-emerald-700 dark:text-emerald-300 shrink-0">
                <Cloud className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-black text-emerald-950 dark:text-emerald-200">
                    Persistencia Activa en Firebase Firestore (Sin rollback entre Publish)
                  </h3>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-600 text-white">
                    <CheckCircle2 className="w-3 h-3" />
                    Conectado
                  </span>
                </div>
                <p className="text-xs text-emerald-900/90 dark:text-emerald-200/90 leading-relaxed">
                  Los datos académicos, asistencias, horarios y configuraciones se sincronizan automáticamente en{' '}
                  <code className="font-mono font-bold px-1 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/60">
                    {persistenceStatus.firestoreCollectionPath || 'eduasist_db/state'}
                  </code>
                  {persistenceStatus.firestoreProjectId && (
                    <>
                      {' '}
                      (proyecto <code className="font-mono font-semibold">{persistenceStatus.firestoreProjectId}</code>
                      {persistenceStatus.firestoreDatabaseId && persistenceStatus.firestoreDatabaseId !== '(default)'
                        ? ` · DB ${persistenceStatus.firestoreDatabaseId}`
                        : ''}
                      )
                    </>
                  )}
                  . Al reiniciar o ejecutar Publish, el sistema cargará siempre desde Firestore.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-white/85 dark:bg-[#181818] text-emerald-900 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                    <Database className="w-3.5 h-3.5" />
                    Inicio:{' '}
                    {persistenceStatus.lastInitializationMode === 'firestore_seeded'
                      ? 'Semilla inicial guardada en Firestore'
                      : 'Cargado desde Firestore'}
                    {typeof persistenceStatus.firestoreStateByteSize === 'number' &&
                      ` · ${formatBytes(persistenceStatus.firestoreStateByteSize)}`}
                  </span>
                  {persistenceStatus.firestoreLastSyncAt && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-white/85 dark:bg-[#181818] text-emerald-900 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <Clock className="w-3.5 h-3.5" />
                      Última sincronización: {formatDateTime(persistenceStatus.firestoreLastSyncAt)}
                    </span>
                  )}
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                      persistenceStatus.hasFixedJwtSecret
                        ? 'bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                    }`}
                  >
                    <Key className="w-3.5 h-3.5" />
                    JWT_SECRET: {persistenceStatus.hasFixedJwtSecret ? 'Fijo en entorno' : 'No fijado en entorno'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                      persistenceStatus.hasFixedVapidKeys || persistenceStatus.hasPersistedVapidKeysInDb
                        ? 'bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                    }`}
                  >
                    <Server className="w-3.5 h-3.5" />
                    Llaves VAPID Push:{' '}
                    {persistenceStatus.hasFixedVapidKeys
                      ? 'Fijas en entorno'
                      : persistenceStatus.hasPersistedVapidKeysInDb
                      ? 'Persistidas en Firestore'
                      : 'Pendiente de inicializar'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                      persistenceStatus.hasFixedTelegramEnv
                        ? 'bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-white/85 dark:bg-[#181818] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#27272A]'
                    }`}
                  >
                    Telegram env: {persistenceStatus.hasFixedTelegramEnv ? 'Fijo en entorno' : 'Opcional / Panel'}
                  </span>
                </div>
                {persistenceStatus.firebaseEnvChecklist && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <CheckCircle2 className="w-3 h-3" />
                      FIREBASE_PROJECT_ID: {persistenceStatus.firebaseEnvChecklist.projectIdPreview || 'OK'}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <CheckCircle2 className="w-3 h-3" />
                      FIREBASE_CLIENT_EMAIL: OK
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <CheckCircle2 className="w-3 h-3" />
                      FIREBASE_PRIVATE_KEY: Válida (PEM)
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      FIREBASE_DATABASE_ID: {persistenceStatus.firebaseEnvChecklist.databaseId}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {persistenceStatus && persistenceStatus.persistenceMode === 'local_ephemeral' && (
        <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800/80 rounded-2xl p-4 sm:p-5 space-y-3 shadow-xs">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/50 border border-amber-300 dark:border-amber-700 flex items-center justify-center text-amber-700 dark:text-amber-300 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-sm font-black text-amber-950 dark:text-amber-200">
                  Modo Local Temporal en Disco Efímero (riesgo de rollback tras Publish)
                </h3>
                <p className="text-xs text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                  {persistenceStatus.firestoreError ? (
                    <>
                      {persistenceStatus.hasFirebaseCredentials
                        ? 'Se detectaron variables de Firebase pero falló la conexión con Firestore ('
                        : 'Configuración incompleta de Firebase Firestore ('}
                      <code className="font-mono">{persistenceStatus.firestoreError}</code>), por lo que el sistema activó el respaldo seguro en{' '}
                      <code className="font-mono font-semibold">./data</code>.
                    </>
                  ) : (
                    <>
                      Las credenciales de Firebase Firestore (<code className="font-mono font-bold px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60">FIREBASE_PROJECT_ID</code>,{' '}
                      <code className="font-mono font-bold px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60">FIREBASE_CLIENT_EMAIL</code>,{' '}
                      <code className="font-mono font-bold px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60">FIREBASE_PRIVATE_KEY</code>) no están configuradas, por lo que la base de datos opera en modo local temporal (<code className="font-mono font-semibold">./data</code>).{' '}
                      <strong>Configure Firebase Firestore o descargue un respaldo JSON antes de ejecutar Publish.</strong>
                    </>
                  )}
                </p>
                {persistenceStatus.firebaseEnvChecklist && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        persistenceStatus.firebaseEnvChecklist.hasProjectId
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                      }`}
                    >
                      FIREBASE_PROJECT_ID:{' '}
                      {persistenceStatus.firebaseEnvChecklist.hasProjectId
                        ? persistenceStatus.firebaseEnvChecklist.projectIdPreview || 'Detectada'
                        : 'Faltante'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        persistenceStatus.firebaseEnvChecklist.hasClientEmail
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                      }`}
                    >
                      FIREBASE_CLIENT_EMAIL:{' '}
                      {persistenceStatus.firebaseEnvChecklist.hasClientEmail ? 'Detectada' : 'Faltante'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                        persistenceStatus.firebaseEnvChecklist.hasValidPrivateKey
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                      }`}
                    >
                      FIREBASE_PRIVATE_KEY:{' '}
                      {!persistenceStatus.firebaseEnvChecklist.hasPrivateKey
                        ? 'Faltante'
                        : persistenceStatus.firebaseEnvChecklist.hasValidPrivateKey
                        ? 'Válida (PEM)'
                        : 'Formato PEM inválido'}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white/80 dark:bg-[#181818] text-slate-700 dark:text-slate-300 border border-amber-300/70 dark:border-amber-800/70">
                      FIREBASE_DATABASE_ID: {persistenceStatus.firebaseEnvChecklist.databaseId}
                    </span>
                  </div>
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-amber-100/90 dark:bg-amber-900/50 text-amber-900 dark:text-amber-200 border border-amber-300/80 dark:border-amber-700/70">
                    <HardDrive className="w-3.5 h-3.5" />
                    Persistencia: Modo local temporal (./data)
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                      persistenceStatus.hasFixedJwtSecret
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-white/80 dark:bg-[#181818] text-amber-900 dark:text-amber-300 border-amber-300/80 dark:border-amber-700/70'
                    }`}
                  >
                    <Key className="w-3.5 h-3.5" />
                    JWT_SECRET: {persistenceStatus.hasFixedJwtSecret ? 'Fijo en entorno' : 'Generado en disco efímero'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border ${
                      persistenceStatus.hasFixedVapidKeys
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                        : 'bg-white/80 dark:bg-[#181818] text-amber-900 dark:text-amber-300 border-amber-300/80 dark:border-amber-700/70'
                    }`}
                  >
                    <Server className="w-3.5 h-3.5" />
                    Llaves VAPID Push: {persistenceStatus.hasFixedVapidKeys ? 'Fijas en entorno' : 'Generadas en disco efímero'}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExportBackup}
              disabled={exporting}
              className="shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white shadow-xs transition-colors cursor-pointer self-start"
            >
              <Download className="w-4 h-4" />
              <span>{exporting ? 'Generando respaldo...' : 'Descargar respaldo antes de Publish'}</span>
            </button>
          </div>
        </div>
      )}

      {persistenceStatus && persistenceStatus.persistenceMode === 'local_persistent' && (
        <div className="bg-emerald-50/80 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/70 rounded-xl px-4 py-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 font-semibold">
              <HardDrive className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                Almacenamiento local persistente configurado (<code className="font-mono font-bold">EDUASIST_DATA_DIR</code>)
                {persistenceStatus.backupsOnDiskCount > 0 &&
                  ` · ${persistenceStatus.backupsOnDiskCount} respaldo(s) en disco`}
                {persistenceStatus.lastInitializationMode === 'recovered_from_backup' &&
                  persistenceStatus.recoveredBackupFile &&
                  ` · Recuperado automáticamente desde ${persistenceStatus.recoveredBackupFile}`}
                {persistenceStatus.firestoreError &&
                  ` · Aviso Firestore: ${persistenceStatus.firestoreError}`}
              </span>
            </div>
            <div className="flex flex-wrap gap-2 text-[11px] font-semibold">
              <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-[#181818] border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                JWT_SECRET: {persistenceStatus.hasFixedJwtSecret ? 'Fijo' : 'En volumen'}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-[#181818] border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300">
                VAPID: {persistenceStatus.hasFixedVapidKeys ? 'Fijo' : 'En volumen'}
              </span>
            </div>
          </div>
          {persistenceStatus.firebaseEnvChecklist && (
            <div className="flex flex-wrap gap-1.5">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                  persistenceStatus.firebaseEnvChecklist.hasProjectId
                    ? 'bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                }`}
              >
                FIREBASE_PROJECT_ID:{' '}
                {persistenceStatus.firebaseEnvChecklist.hasProjectId
                  ? persistenceStatus.firebaseEnvChecklist.projectIdPreview || 'Detectada'
                  : 'Faltante'}
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                  persistenceStatus.firebaseEnvChecklist.hasClientEmail
                    ? 'bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                }`}
              >
                FIREBASE_CLIENT_EMAIL:{' '}
                {persistenceStatus.firebaseEnvChecklist.hasClientEmail ? 'Detectada' : 'Faltante'}
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                  persistenceStatus.firebaseEnvChecklist.hasValidPrivateKey
                    ? 'bg-white/85 dark:bg-[#181818] text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                }`}
              >
                FIREBASE_PRIVATE_KEY:{' '}
                {!persistenceStatus.firebaseEnvChecklist.hasPrivateKey
                  ? 'Faltante'
                  : persistenceStatus.firebaseEnvChecklist.hasValidPrivateKey
                  ? 'Válida (PEM)'
                  : 'Formato PEM inválido'}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-semibold bg-white/85 dark:bg-[#181818] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]">
                FIREBASE_DATABASE_ID: {persistenceStatus.firebaseEnvChecklist.databaseId}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Status Alert Banner */}
      {statusMessage && (
        <div
          className={`p-4 rounded-xl text-xs font-semibold flex items-center justify-between gap-2.5 ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
              : statusMessage.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-900'
              : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800'
          }`}
        >
          <div className="flex items-center space-x-2.5 min-w-0">
            {statusMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
            )}
            <span>{statusMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            aria-label="Cerrar aviso"
            className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Database Statistics Card (scoped to Respaldos tab so Historial & Mantenimiento appear above the fold) */}
      {activeSubTab === 'respaldos' && (
        <div className="bg-white dark:bg-[#121212] p-5 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-[#27272A]">
            <div className="flex items-center space-x-2">
              <Server className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h3 className="font-bold text-xs uppercase tracking-wider text-slate-700 dark:text-[#F4F4F5]">
                Estado y Conteos en Tiempo Real (Sistema Institucional)
              </h3>
            </div>
            <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 font-bold bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">
              Conexión Activa
            </span>
          </div>

          {stats ? (
            <div className="space-y-3">
              {(stats.nombreInstitucion || stats.anoLectivo) && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/60">
                  <div className="flex items-center gap-2 min-w-0">
                    <Building2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 shrink-0">
                      Institución a respaldar:
                    </span>
                    <span className="text-xs font-black text-indigo-950 dark:text-indigo-200 truncate">
                      {stats.nombreInstitucion || 'Sin nombre configurado'}
                    </span>
                  </div>
                  {stats.anoLectivo && (
                    <span className="text-[11px] font-mono font-bold text-indigo-700 dark:text-indigo-300 bg-white dark:bg-[#121212] px-2.5 py-0.5 rounded-md border border-indigo-200/70 dark:border-indigo-900 self-start sm:self-auto shrink-0">
                      Año Lectivo: {stats.anoLectivo}
                    </span>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Estudiantes</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.estudiantes}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Representantes</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.representantes}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Materias / Pensum</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.materias}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Asistencias</span>
                <p className="font-mono text-lg font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                  {stats.asistencias}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Horarios</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.horarios}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Personal</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.usuariosPersonal}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Años Escolares</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.anosEscolares}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Secciones</span>
                <p className="font-mono text-lg font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                  {stats.secciones}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Bitácora Auditoría</span>
                <p className="font-mono text-lg font-black text-purple-600 dark:text-purple-400 mt-0.5">
                  {stats.logsAuditoria}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Resúmenes Históricos</span>
                <p className="font-mono text-lg font-black text-indigo-600 dark:text-indigo-400 mt-0.5">
                  {stats.resumenesAsistencia ?? 0}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Suscripciones Push</span>
                <p className="font-mono text-lg font-black text-amber-600 dark:text-amber-400 mt-0.5">
                  {stats.suscripcionesPush ?? 0}
                </p>
              </div>
              <div className="bg-slate-50 dark:bg-[#181818] p-3 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
                <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">Respaldos Registrados</span>
                <p className="font-mono text-lg font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                  {stats.logsBackups ?? 0}
                </p>
              </div>
              </div>
            </div>
          ) : (
            <div className="p-4 text-center text-xs text-slate-500 dark:text-zinc-400">Cargando conteos institucionales...</div>
          )}
        </div>
      )}

      {activeSubTab === 'mantenimiento' ? (
        <DataLifecycleManager
          currentUser={currentUser}
          onDataChanged={async () => {
            if (onRefreshData) await onRefreshData();
            await loadStats();
          }}
        />
      ) : activeSubTab === 'historial' ? (
        <div className="bg-white dark:bg-[#121212] p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs space-y-5">
          {/* Header & Toolbar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-[#27272A]">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <History className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                  Historial de Respaldos Realizados
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Trazabilidad persistente de exportaciones completas y respaldos automáticos previos al cierre de año escolar.
                </p>
              </div>
            </div>

            <ReloadTableButton
              size="md"
              label="Recargar tabla"
              onReload={() => loadBackupLogs()}
              loading={loadingLogs}
              className="self-start lg:self-auto"
            />
          </div>

          {/* Filter Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative sm:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={logsSearchInput}
                onChange={(e) => setLogsSearchInput(e.target.value)}
                placeholder="Buscar por responsable, archivo, checksum o error..."
                className="w-full pl-9 pr-3.5 py-2.5 rounded-xl text-xs bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-slate-900 dark:text-[#F4F4F5] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <select
              value={logsTipoFilter}
              onChange={(e) => {
                setLogsTipoFilter(e.target.value as '' | TipoBackupLog);
                setLogsPage(1);
              }}
              aria-label="Filtrar por tipo de respaldo"
              className="w-full px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="">Todos los tipos</option>
              <option value="completo">Respaldo Completo</option>
              <option value="cierre_anio">Cierre de Año Escolar</option>
            </select>

            <select
              value={logsEstadoFilter}
              onChange={(e) => {
                setLogsEstadoFilter(e.target.value as '' | EstadoBackupLog);
                setLogsPage(1);
              }}
              aria-label="Filtrar por estado de respaldo"
              className="w-full px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="">Todos los estados</option>
              <option value="exitoso">Exitoso</option>
              <option value="fallido">Fallido</option>
            </select>
          </div>

          {/* Content: Loading / Empty / Desktop Table + Mobile Cards */}
          {loadingLogs && backupLogs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Cargando historial de respaldos...
            </div>
          ) : backupLogs.length === 0 ? (
            <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-[#27272A] text-center space-y-2">
              <FileJson className="w-8 h-8 text-slate-400 mx-auto" />
              <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                No se encontraron registros de backups con los filtros actuales.
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Cada exportación manual o respaldo previo a un cierre de año aparecerá automáticamente aquí.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200 dark:border-[#27272A]">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#181818] border-b border-slate-200 dark:border-[#27272A] text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-3.5">Fecha y Hora</th>
                      <th className="py-3 px-3.5">Responsable</th>
                      <th className="py-3 px-3.5">Tipo / Origen</th>
                      <th className="py-3 px-3.5">Estado</th>
                      <th className="py-3 px-3.5">Tamaño / Registros</th>
                      <th className="py-3 px-3.5">Archivo / Integridad</th>
                      <th className="py-3 px-3.5 text-right">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#27272A] text-xs">
                    {backupLogs.map((log) => (
                      <tr
                        key={log.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-[#181818]/70 transition-colors"
                      >
                        <td className="py-3 px-3.5 whitespace-nowrap font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          {formatDateTime(log.fechaHora)}
                        </td>
                        <td className="py-3 px-3.5">
                          <div className="font-semibold text-slate-900 dark:text-[#F4F4F5]">
                            {log.usuarioNombre}
                          </div>
                          {log.usuarioEmail && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {log.usuarioEmail}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <div className="flex flex-col gap-1 items-start">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                log.tipo === 'cierre_anio'
                                  ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900'
                                  : 'bg-slate-100 dark:bg-[#202024] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]'
                              }`}
                            >
                              {log.tipo === 'cierre_anio' ? 'Cierre de Año' : 'Respaldo Completo'}
                            </span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              Origen: {log.origen === 'previo_cierre' ? 'Previo al cierre' : 'Manual'}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          {log.estado === 'exitoso' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                              <CheckCircle2 className="w-3 h-3" />
                              Exitoso
                            </span>
                          ) : (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                                <AlertCircle className="w-3 h-3" />
                                Fallido
                              </span>
                              {log.detalleError && (
                                <p className="text-[10px] text-rose-600 dark:text-rose-400 max-w-[200px] whitespace-normal">
                                  {log.detalleError}
                                </p>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap font-mono text-[11px]">
                          <div className="font-bold text-slate-900 dark:text-[#F4F4F5]">
                            {formatBytes(log.tamanoBytes)}
                          </div>
                          <div className="text-slate-500 dark:text-slate-400">
                            {log.totalRegistros.toLocaleString()} registros
                          </div>
                        </td>
                        <td className="py-3 px-3.5">
                          {log.nombreInstitucion && (
                            <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 truncate max-w-[220px]" title={log.nombreInstitucion}>
                              {log.nombreInstitucion}
                            </div>
                          )}
                          <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 truncate max-w-[220px]" title={log.archivoNombre || ''}>
                            {log.archivoNombre || '—'}
                          </div>
                          {log.checksum && (
                            <div className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400" title={log.checksum}>
                              SHA-256: {log.checksum.slice(0, 14)}...
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          {log.descargableEnServidor ? (
                            <button
                              type="button"
                              onClick={() => handleDownloadBackupLog(log)}
                              disabled={downloadingLogId === log.id}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <HardDriveDownload className="w-3.5 h-3.5" />
                              <span>{downloadingLogId === log.id ? 'Descargando...' : 'Descargar'}</span>
                            </button>
                          ) : (
                            <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                              {log.estado === 'fallido' ? 'Sin archivo' : 'Descarga directa'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card List */}
              <div className="md:hidden space-y-3">
                {backupLogs.map((log) => (
                  <div
                    key={log.id}
                    className="p-4 rounded-xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {formatDateTime(log.fechaHora)}
                        </span>
                        <h4 className="font-bold text-xs text-slate-900 dark:text-[#F4F4F5] mt-0.5">
                          {log.usuarioNombre}
                        </h4>
                        {log.usuarioEmail && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {log.usuarioEmail}
                          </p>
                        )}
                      </div>
                      {log.estado === 'exitoso' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                          <CheckCircle2 className="w-3 h-3" />
                          Exitoso
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 shrink-0">
                          <AlertCircle className="w-3 h-3" />
                          Fallido
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold ${
                          log.tipo === 'cierre_anio'
                            ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-900'
                            : 'bg-white dark:bg-[#121212] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]'
                        }`}
                      >
                        {log.tipo === 'cierre_anio' ? 'Cierre de Año' : 'Respaldo Completo'}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {log.origen === 'previo_cierre' ? 'Previo al cierre' : 'Manual'}
                      </span>
                      <span className="font-mono font-bold text-slate-800 dark:text-slate-200 ml-auto">
                        {formatBytes(log.tamanoBytes)} · {log.totalRegistros.toLocaleString()} reg.
                      </span>
                    </div>

                    {(log.archivoNombre || log.nombreInstitucion) && (
                      <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 break-all bg-white dark:bg-[#121212] px-2.5 py-1.5 rounded-lg border border-slate-200/70 dark:border-[#27272A]">
                        {log.nombreInstitucion && (
                          <span className="block font-sans font-bold text-indigo-700 dark:text-indigo-300 mb-0.5">
                            {log.nombreInstitucion}
                          </span>
                        )}
                        {log.archivoNombre}
                        {log.checksum && (
                          <span className="block text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">
                            SHA-256: {log.checksum.slice(0, 18)}...
                          </span>
                        )}
                      </div>
                    )}

                    {log.detalleError && (
                      <p className="text-[11px] text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900">
                        {log.detalleError}
                      </p>
                    )}

                    {log.descargableEnServidor && (
                      <button
                        type="button"
                        onClick={() => handleDownloadBackupLog(log)}
                        disabled={downloadingLogId === log.id}
                        className="w-full py-2 px-3 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <HardDriveDownload className="w-3.5 h-3.5" />
                        <span>
                          {downloadingLogId === log.id
                            ? 'Descargando respaldo...'
                            : 'Descargar Respaldo del Servidor'}
                        </span>
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {/* Pagination */}
              {logsPagination && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-[#27272A]">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Mostrando página{' '}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {logsPagination.page}
                    </strong>{' '}
                    de{' '}
                    <strong className="text-slate-800 dark:text-slate-200">
                      {logsPagination.totalPages}
                    </strong>{' '}
                    ({logsPagination.totalCount} registro{logsPagination.totalCount === 1 ? '' : 's'})
                  </p>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setLogsPage((p) => Math.max(1, p - 1))}
                      disabled={!logsPagination.hasPrevPage || loadingLogs}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#202024] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A] flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span>Anterior</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogsPage((p) => p + 1)}
                      disabled={!logsPagination.hasNextPage || loadingLogs}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#202024] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A] flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <span>Siguiente</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <>
      {/* Main Operations Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Card 1: Generar Copia de Seguridad */}
        <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs flex flex-col justify-between space-y-5">
          <div className="space-y-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                Exportar Copia de Seguridad Completa
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Genera un snapshot integral en formato JSON con la totalidad de registros relacionales:
                pensum, horarios, historial de asistencias, docentes, estudiantes, representantes y configuración.
              </p>
            </div>
            <ul className="text-[11px] text-slate-600 dark:text-slate-400 space-y-1 list-disc list-inside">
              <li>Formato estándar JSON serializado y portable.</li>
              <li>Incluye metadatos de integridad y fecha oficial de generación.</li>
              <li>Protección y trazabilidad registrada en la bitácora de auditoría.</li>
            </ul>
          </div>

          <button
            type="button"
            onClick={handleExportBackup}
            disabled={exporting}
            className="w-full py-3 px-4 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs flex items-center justify-center space-x-2 transition-all cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{exporting ? 'Generando Respaldo...' : 'Descargar Copia de Seguridad (.json)'}</span>
          </button>
        </div>

        {/* Card 2: Restaurar desde Respaldo */}
        <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs flex flex-col justify-between space-y-5">
          <div className="space-y-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                Restaurar Base de Datos desde Archivo JSON
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Permite cargar un archivo de respaldo exportado previamente para restaurar el estado íntegro
                del sistema. Se validarán las relaciones y se preservará al Director activo para evitar pérdida de acceso.
              </p>
            </div>
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3 rounded-xl text-[11px] text-amber-900 dark:text-amber-300 flex items-start space-x-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                <strong>Atención:</strong> Esta acción sustituirá los registros actuales por los del archivo
                suministrado. Se recomienda descargar una copia previa.
              </span>
            </div>
          </div>

          <div>
            <label className="block w-full cursor-pointer">
              <span className="sr-only">Seleccionar archivo de respaldo</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                disabled={restoring}
                className="block w-full text-xs text-slate-500 dark:text-slate-400 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-amber-500 file:text-white hover:file:bg-amber-600 file:cursor-pointer cursor-pointer border border-dashed border-slate-300 dark:border-[#27272A] rounded-xl p-2 bg-slate-50 dark:bg-[#181818]"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Card 3: Reiniciar a Semilla Maestra Oficial (Usuario Maestro Admin) */}
      <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-rose-200 dark:border-rose-950 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start space-x-3.5">
            <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <RotateCcw className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">
                Restablecer a Semilla Maestra Inicial
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Inicializa la base de datos con el <strong>Director General maestro</strong> autenticado mediante credenciales locales (<code className="bg-slate-100 dark:bg-[#181818] px-1.5 py-0.5 rounded text-rose-600 font-mono">admin</code> / <code className="bg-slate-100 dark:bg-[#181818] px-1.5 py-0.5 rounded text-rose-600 font-mono">admin@eduasist.edu</code>).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setResetModalError(null);
              setResetConfirmText('');
              setShowResetModal(true);
            }}
            className="px-4 py-2.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition-colors shrink-0 cursor-pointer"
          >
            Restablecer a Semilla Maestra
          </button>
        </div>
      </div>
        </>
      )}

      {/* Modal de Confirmación de Restauración */}
      {showRestoreModal && fileContent && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-modal-title"
          onClick={() => {
            if (!restoring) {
              setShowRestoreModal(false);
              setRestoreModalError(null);
              setSelectedFile(null);
              setFileContent(null);
            }
          }}
        >
          <div
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto border border-slate-200 dark:border-[#27272A] shadow-2xl p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center space-x-3 text-amber-600 dark:text-amber-400">
                <AlertCircle className="w-6 h-6 shrink-0" />
                <h3 id="restore-modal-title" className="font-black text-base text-slate-900 dark:text-[#F4F4F5]">
                  Confirmar Restauración de Base de Datos
                </h3>
              </div>
              <button
                type="button"
                disabled={restoring}
                onClick={() => {
                  setShowRestoreModal(false);
                  setRestoreModalError(null);
                  setSelectedFile(null);
                  setFileContent(null);
                }}
                aria-label="Cerrar modal"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Está a punto de restaurar la base de datos desde el archivo{' '}
              <strong className="text-slate-900 dark:text-[#F4F4F5]">{selectedFile?.name}</strong>.
              El contenido a sincronizar incluye:
            </p>

            <div className="bg-slate-50 dark:bg-[#181818] p-3.5 rounded-2xl border border-slate-200 dark:border-[#27272A] font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
              <p className="font-sans font-bold text-indigo-700 dark:text-indigo-300">
                • Institución:{' '}
                {fileContent.metadata?.nombreInstitucion ||
                  fileContent.data?.configuracionInstitucional?.find(
                    (c: any) => c?.clave === 'nombre_institucion',
                  )?.valor ||
                  'Sin nombre configurado'}
              </p>
              <p>
                • Año Lectivo:{' '}
                {fileContent.metadata?.anoLectivo ||
                  fileContent.data?.configuracionInstitucional?.find(
                    (c: any) => c?.clave === 'ano_lectivo',
                  )?.valor ||
                  'No especificado'}
              </p>
              <p>• Estudiantes: {fileContent.data?.estudiantes?.length || 0}</p>
              <p>• Asistencias: {fileContent.data?.asistencia?.length || 0}</p>
              <p>• Materias / Pensum: {fileContent.data?.materias?.length || 0}</p>
              <p>• Horarios: {fileContent.data?.horarios?.length || 0}</p>
              <p>• Personal / Staff: {fileContent.data?.users?.length || 0}</p>
              {fileContent.metadata?.checksumSha256 ? (
                <p className="pt-1 text-emerald-600 dark:text-emerald-400 break-all">
                  • Integridad SHA-256: {String(fileContent.metadata.checksumSha256).slice(0, 16)}...
                </p>
              ) : (
                <p className="pt-1 text-rose-600 dark:text-rose-400">
                  • Advertencia: Archivo sin checksum SHA-256 (será rechazado por el servidor).
                </p>
              )}
            </div>

            {restoreModalError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{restoreModalError}</span>
              </div>
            )}

            <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <button
                type="button"
                onClick={() => {
                  setShowRestoreModal(false);
                  setRestoreModalError(null);
                  setSelectedFile(null);
                  setFileContent(null);
                }}
                disabled={restoring}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                disabled={restoring || !fileContent?.metadata?.checksumSha256}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs flex items-center space-x-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <span>{restoring ? 'Restaurando...' : 'Sí, Ejecutar Restauración'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmación de Reinicio a Semilla Maestra */}
      {showResetModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-modal-title"
          onClick={() => {
            if (!resetting) {
              setShowResetModal(false);
              setResetModalError(null);
              setResetConfirmText('');
            }
          }}
        >
          <div
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto border border-rose-200 dark:border-rose-900 shadow-2xl p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center space-x-3 text-rose-600 dark:text-rose-400">
                <ShieldAlert className="w-6 h-6 shrink-0" />
                <h3 id="reset-modal-title" className="font-black text-base text-slate-900 dark:text-[#F4F4F5]">
                  Restablecer a Semilla Maestra Inicial
                </h3>
              </div>
              <button
                type="button"
                disabled={resetting}
                onClick={() => {
                  setShowResetModal(false);
                  setResetModalError(null);
                  setResetConfirmText('');
                }}
                aria-label="Cerrar modal"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Esta operación reiniciará las tablas institucionales y mantendrá como{' '}
              <strong>único usuario maestro Director</strong> la cuenta local{' '}
              <strong className="text-rose-600">admin@eduasist.edu</strong> (usuario: <code className="font-mono">admin</code>).
            </p>

            {resetModalError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{resetModalError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                Escriba <span className="text-rose-600 font-mono">CONFIRMAR</span> para proceder:
              </label>
              <input
                type="text"
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="CONFIRMAR"
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <button
                type="button"
                onClick={() => {
                  setShowResetModal(false);
                  setResetModalError(null);
                  setResetConfirmText('');
                }}
                disabled={resetting}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleResetToMasterSeed}
                disabled={resetting || resetConfirmText.trim().toUpperCase() !== 'CONFIRMAR'}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs flex items-center space-x-2 cursor-pointer disabled:opacity-40"
              >
                <span>{resetting ? 'Reiniciando...' : 'Confirmar Reinicio'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
