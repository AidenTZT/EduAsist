import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Archive,
  Trash2,
  ShieldCheck,
  ShieldAlert,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  CalendarClock,
  FileSpreadsheet,
  Search,
  Layers,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  X,
  FileDown,
} from 'lucide-react';
import type {
  Usuario,
  ResumenAsistenciaConsolidado,
  CierreAnioEscolarResponse,
  LimpiezaAntiguosResponse,
} from '../types.ts';
import {
  fetchResumenesAsistencia,
  fetchConfiguracion,
  ejecutarCierreAnioEscolar,
  limpiarDatosAntiguos,
} from '../lib/api.ts';
import { generateConsolidatedSummariesPDF } from '../lib/pdfGenerator.ts';
import { resolveUserCargo } from '../lib/utils.ts';
import { ReloadTableButton } from './ReloadTableButton.tsx';

interface DataLifecycleManagerProps {
  currentUser: Usuario | null;
  onDataChanged?: () => Promise<void> | void;
}

function normalizeAnioCanonical(val: string): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/\s*[-–—/]\s*/g, '-')
    .replace(/\s+/g, ' ');
}

export const DataLifecycleManager: React.FC<DataLifecycleManagerProps> = ({
  currentUser,
  onDataChanged,
}) => {
  const isDirector = currentUser?.rol === 'director';

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // =========================================================================
  // 1. ESTADO DE CIERRE DE AÑO LECTIVO Y COMPACTACIÓN
  // =========================================================================
  const [anioObjetivo, setAnioObjetivo] = useState<string>('');
  const [incluirInactivosAniosAnteriores, setIncluirInactivosAniosAnteriores] = useState<boolean>(true);
  const [incluirLapsosCerrados, setIncluirLapsosCerrados] = useState<boolean>(true);
  const [selectedLapsoIds, setSelectedLapsoIds] = useState<number[]>([]);
  const [nuevoAnoLectivo, setNuevoAnoLectivo] = useState<string>('');

  const [previewClosure, setPreviewClosure] = useState<CierreAnioEscolarResponse | null>(null);
  const [previewClosureKey, setPreviewClosureKey] = useState<string>('');
  const [loadingClosurePreview, setLoadingClosurePreview] = useState<boolean>(false);
  const [closurePreviewError, setClosurePreviewError] = useState<string | null>(null);
  const [executingClosure, setExecutingClosure] = useState<boolean>(false);
  const [showClosureModal, setShowClosureModal] = useState<boolean>(false);
  const [closureConfirmText, setClosureConfirmText] = useState<string>('');
  const [closureModalError, setClosureModalError] = useState<string | null>(null);

  const closureReqIdRef = useRef<number>(0);
  const resumenesSeqRef = useRef<number>(0);

  const closureParamsKey = useMemo(
    () =>
      JSON.stringify({
        anioObjetivo,
        selectedLapsoIds: [...selectedLapsoIds].sort((a, b) => a - b),
        incluirInactivosAniosAnteriores,
        incluirLapsosCerrados,
        nuevoAnoLectivo: nuevoAnoLectivo.trim(),
      }),
    [
      anioObjetivo,
      selectedLapsoIds,
      incluirInactivosAniosAnteriores,
      incluirLapsosCerrados,
      nuevoAnoLectivo,
    ]
  );

  const isClosurePreviewSynced = Boolean(
    previewClosure && previewClosureKey === closureParamsKey && !loadingClosurePreview
  );

  const isNuevoAnoSameAsActive = useMemo(() => {
    const trimmed = nuevoAnoLectivo.trim();
    const active = previewClosure?.metricas.anoLectivoActivoActual;
    if (!trimmed || !active) return false;
    return normalizeAnioCanonical(trimmed) === normalizeAnioCanonical(active);
  }, [nuevoAnoLectivo, previewClosure]);

  const nuevoAnoFormatError = useMemo(() => {
    const trimmed = nuevoAnoLectivo.trim();
    if (!trimmed) return null;
    const match = trimmed.match(/^(\d{4})\s*[-–—/]\s*(\d{4})$/);
    if (!match) {
      return 'Formato inválido. Use "YYYY - YYYY" (ej. 2026 - 2027).';
    }
    const startYear = Number(match[1]);
    const endYear = Number(match[2]);
    if (startYear < 2000 || startYear > 2100 || endYear <= startYear || endYear - startYear > 2) {
      return 'El año final debe ser posterior al año inicial (ej. 2026 - 2027).';
    }
    return null;
  }, [nuevoAnoLectivo]);

  // =========================================================================
  // 2. ESTADO DE RETENCIÓN Y LIMPIEZA DE DATOS ANTIGUOS
  // =========================================================================
  const [diasRetencionPush, setDiasRetencionPush] = useState<number>(90);
  const [diasRetencionLogs, setDiasRetencionLogs] = useState<number>(180);
  const [diasRetencionNotificaciones, setDiasRetencionNotificaciones] = useState<number>(90);
  const [diasRetencionHitos, setDiasRetencionHitos] = useState<number>(90);
  const [limpiarPush, setLimpiarPush] = useState<boolean>(true);
  const [limpiarLogs, setLimpiarLogs] = useState<boolean>(true);
  const [limpiarNotificaciones, setLimpiarNotificaciones] = useState<boolean>(true);
  const [limpiarHitos, setLimpiarHitos] = useState<boolean>(true);

  const [previewRetention, setPreviewRetention] = useState<LimpiezaAntiguosResponse | null>(null);
  const [previewRetentionKey, setPreviewRetentionKey] = useState<string>('');
  const [loadingRetentionPreview, setLoadingRetentionPreview] = useState<boolean>(false);
  const [retentionPreviewError, setRetentionPreviewError] = useState<string | null>(null);
  const [executingRetention, setExecutingRetention] = useState<boolean>(false);
  const [showRetentionModal, setShowRetentionModal] = useState<boolean>(false);
  const [retentionModalError, setRetentionModalError] = useState<string | null>(null);

  const retentionReqIdRef = useRef<number>(0);

  const retentionParamsKey = useMemo(
    () =>
      JSON.stringify({
        diasRetencionPush: Math.min(3650, Math.max(7, Number(diasRetencionPush) || 90)),
        diasRetencionLogs: Math.min(3650, Math.max(30, Number(diasRetencionLogs) || 180)),
        diasRetencionNotificaciones: Math.min(3650, Math.max(7, Number(diasRetencionNotificaciones) || 90)),
        diasRetencionHitos: Math.min(3650, Math.max(7, Number(diasRetencionHitos) || 90)),
        limpiarPush,
        limpiarLogs,
        limpiarNotificaciones,
        limpiarHitos,
      }),
    [
      diasRetencionPush,
      diasRetencionLogs,
      diasRetencionNotificaciones,
      diasRetencionHitos,
      limpiarPush,
      limpiarLogs,
      limpiarNotificaciones,
      limpiarHitos,
    ]
  );

  const isRetentionPreviewSynced = Boolean(
    previewRetention && previewRetentionKey === retentionParamsKey && !loadingRetentionPreview
  );

  // =========================================================================
  // 3. HISTÓRICO DE RESÚMENES CONSOLIDADOS
  // =========================================================================
  const [resumenes, setResumenes] = useState<ResumenAsistenciaConsolidado[]>([]);
  const [loadingResumenes, setLoadingResumenes] = useState<boolean>(false);
  const [exportingResumenesPDF, setExportingResumenesPDF] = useState<boolean>(false);
  const [resumenSearch, setResumenSearch] = useState<string>('');
  const [resumenAnioFilter, setResumenAnioFilter] = useState<string>('');
  const [resumenPage, setResumenPage] = useState<number>(1);

  const loadClosurePreview = useCallback(async () => {
    if (!isDirector) return;
    if (nuevoAnoFormatError) {
      setClosurePreviewError(null);
      setLoadingClosurePreview(false);
      return;
    }
    const reqId = ++closureReqIdRef.current;
    const keySnapshot = closureParamsKey;
    setLoadingClosurePreview(true);
    setClosurePreviewError(null);
    try {
      const res = await ejecutarCierreAnioEscolar({
        ...(anioObjetivo ? { anioLectivo: anioObjetivo } : {}),
        ...(selectedLapsoIds.length > 0 ? { lapsoIds: selectedLapsoIds } : {}),
        incluirInactivosAniosAnteriores,
        incluirLapsosCerrados,
        ...(nuevoAnoLectivo.trim() ? { nuevoAnoLectivo: nuevoAnoLectivo.trim() } : {}),
        dryRun: true,
        confirmado: false,
      });
      if (reqId === closureReqIdRef.current) {
        setPreviewClosure(res);
        setPreviewClosureKey(keySnapshot);
        setClosurePreviewError(null);
      }
    } catch (err: any) {
      if (reqId === closureReqIdRef.current) {
        setClosurePreviewError(err?.message || 'Error al calcular la vista previa de compactación.');
      }
    } finally {
      if (reqId === closureReqIdRef.current) {
        setLoadingClosurePreview(false);
      }
    }
  }, [
    isDirector,
    closureParamsKey,
    anioObjetivo,
    selectedLapsoIds,
    incluirInactivosAniosAnteriores,
    incluirLapsosCerrados,
    nuevoAnoLectivo,
    nuevoAnoFormatError,
  ]);

  const loadRetentionPreview = useCallback(async () => {
    if (!isDirector) return;
    const reqId = ++retentionReqIdRef.current;
    const keySnapshot = retentionParamsKey;
    setLoadingRetentionPreview(true);
    setRetentionPreviewError(null);
    try {
      const res = await limpiarDatosAntiguos({
        diasRetencionPush: Math.min(3650, Math.max(7, Number(diasRetencionPush) || 90)),
        diasRetencionLogs: Math.min(3650, Math.max(30, Number(diasRetencionLogs) || 180)),
        diasRetencionNotificaciones: Math.min(3650, Math.max(7, Number(diasRetencionNotificaciones) || 90)),
        diasRetencionHitos: Math.min(3650, Math.max(7, Number(diasRetencionHitos) || 90)),
        limpiarPush,
        limpiarLogs,
        limpiarNotificaciones,
        limpiarHitos,
        dryRun: true,
        confirmado: false,
      });
      if (reqId === retentionReqIdRef.current) {
        setPreviewRetention(res);
        setPreviewRetentionKey(keySnapshot);
        setRetentionPreviewError(null);
      }
    } catch (err: any) {
      if (reqId === retentionReqIdRef.current) {
        setRetentionPreviewError(err?.message || 'Error al analizar registros obsoletos.');
      }
    } finally {
      if (reqId === retentionReqIdRef.current) {
        setLoadingRetentionPreview(false);
      }
    }
  }, [
    isDirector,
    retentionParamsKey,
    diasRetencionPush,
    diasRetencionLogs,
    diasRetencionNotificaciones,
    diasRetencionHitos,
    limpiarPush,
    limpiarLogs,
    limpiarNotificaciones,
    limpiarHitos,
  ]);

  const loadResumenes = useCallback(async () => {
    if (!isDirector) return;
    const seq = ++resumenesSeqRef.current;
    setLoadingResumenes(true);
    try {
      const data = await fetchResumenesAsistencia();
      if (seq !== resumenesSeqRef.current) return;
      setResumenes(data);
    } catch (err: any) {
      if (seq !== resumenesSeqRef.current) return;
      setFeedback({
        type: 'error',
        text: err?.message || 'Error al cargar resúmenes consolidados de asistencia.',
      });
    } finally {
      if (seq === resumenesSeqRef.current) {
        setLoadingResumenes(false);
      }
    }
  }, [isDirector]);

  // Carga inicial de resúmenes consolidados
  useEffect(() => {
    if (!isDirector) return;
    loadResumenes();
  }, [isDirector, loadResumenes]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showClosureModal && !executingClosure) {
        setShowClosureModal(false);
        setClosureModalError(null);
        setClosureConfirmText('');
      } else if (showRetentionModal && !executingRetention) {
        setShowRetentionModal(false);
        setRetentionModalError(null);
      }
    };
    if (showClosureModal || showRetentionModal) {
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }
  }, [showClosureModal, executingClosure, showRetentionModal, executingRetention]);

  // Recalcular vista previa de cierre/compactación automáticamente (debounce 350ms) al cambiar parámetros
  useEffect(() => {
    if (!isDirector) return;
    const timer = window.setTimeout(() => {
      void loadClosurePreview();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [isDirector, closureParamsKey, loadClosurePreview]);

  // Recalcular vista previa de retención automáticamente (debounce 350ms) al cambiar parámetros
  useEffect(() => {
    if (!isDirector) return;
    const timer = window.setTimeout(() => {
      void loadRetentionPreview();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [isDirector, retentionParamsKey, loadRetentionPreview]);

  const closedLapsos = useMemo(() => {
    const all = previewClosure?.lapsosDisponibles || [];
    return all.filter((l) => !l.activo);
  }, [previewClosure]);

  const toggleLapsoSelection = (idLapso: number) => {
    setSelectedLapsoIds((prev) =>
      prev.includes(idLapso) ? prev.filter((id) => id !== idLapso) : [...prev, idLapso]
    );
  };

  const handleConfirmClosure = async () => {
    setClosureModalError(null);
    if (nuevoAnoFormatError) {
      setClosureModalError(nuevoAnoFormatError);
      return;
    }
    if (!isClosurePreviewSynced) {
      setClosureModalError('La vista previa está recalculándose o desactualizada. Espere a que coincida con los parámetros actuales.');
      return;
    }
    if (isNuevoAnoSameAsActive) {
      setClosureModalError('El nuevo año lectivo coincide con el año activo actual. Indique un período distinto o déjelo vacío.');
      return;
    }
    if (closureConfirmText.trim().toUpperCase() !== 'COMPACTAR') {
      setClosureModalError('Debe escribir la palabra COMPACTAR exactamente para confirmar el cierre y compactación.');
      return;
    }

    setExecutingClosure(true);
    setFeedback(null);
    try {
      const res = await ejecutarCierreAnioEscolar({
        ...(anioObjetivo ? { anioLectivo: anioObjetivo } : {}),
        ...(selectedLapsoIds.length > 0 ? { lapsoIds: selectedLapsoIds } : {}),
        incluirInactivosAniosAnteriores,
        incluirLapsosCerrados,
        ...(nuevoAnoLectivo.trim() ? { nuevoAnoLectivo: nuevoAnoLectivo.trim() } : {}),
        dryRun: false,
        confirmado: true,
      });

      setShowClosureModal(false);
      setClosureModalError(null);
      setClosureConfirmText('');
      setNuevoAnoLectivo('');
      setSelectedLapsoIds([]);

      const nuevoAnioAplicado =
        res.metricas.anoLectivoActivoDespues !== res.metricas.anoLectivoActivoActual
          ? ` Año lectivo activo actualizado a ${res.metricas.anoLectivoActivoDespues}.`
          : '';
      setFeedback({
        type: 'success',
        text: `${res.mensaje}${nuevoAnioAplicado}`,
      });

      await Promise.all([loadClosurePreview(), loadResumenes()]);
      await onDataChanged?.();
    } catch (err: any) {
      setClosureModalError(err?.message || 'Error al ejecutar el cierre de año lectivo y compactación.');
    } finally {
      setExecutingClosure(false);
    }
  };

  const handleConfirmRetentionCleanup = async () => {
    setRetentionModalError(null);
    if (!isRetentionPreviewSynced) {
      setRetentionModalError('La vista previa de retención aún no está sincronizada con los parámetros actuales.');
      return;
    }

    setExecutingRetention(true);
    setFeedback(null);
    try {
      const res = await limpiarDatosAntiguos({
        diasRetencionPush: Math.min(3650, Math.max(7, Number(diasRetencionPush) || 90)),
        diasRetencionLogs: Math.min(3650, Math.max(30, Number(diasRetencionLogs) || 180)),
        diasRetencionNotificaciones: Math.min(3650, Math.max(7, Number(diasRetencionNotificaciones) || 90)),
        diasRetencionHitos: Math.min(3650, Math.max(7, Number(diasRetencionHitos) || 90)),
        limpiarPush,
        limpiarLogs,
        limpiarNotificaciones,
        limpiarHitos,
        dryRun: false,
        confirmado: true,
      });
      setShowRetentionModal(false);
      setRetentionModalError(null);
      setFeedback({
        type: 'success',
        text: res.mensaje,
      });
      await loadRetentionPreview();
      await onDataChanged?.();
    } catch (err: any) {
      setRetentionModalError(err?.message || 'Error al ejecutar limpieza de datos antiguos.');
    } finally {
      setExecutingRetention(false);
    }
  };

  const resumenAniosUnicos = useMemo(() => {
    const set = new Set<string>();
    resumenes.forEach((r) => {
      if (r.anioLectivo) set.add(r.anioLectivo);
    });
    return Array.from(set).sort().reverse();
  }, [resumenes]);

  const filteredResumenes = useMemo(() => {
    const term = resumenSearch.trim().toLowerCase();
    return resumenes.filter((r) => {
      if (resumenAnioFilter && r.anioLectivo !== resumenAnioFilter) return false;
      if (!term) return true;
      const nombre = (r.estudianteNombre || '').toLowerCase();
      const cedula = (r.estudianteCedula || '').toLowerCase();
      const lapso = (r.lapsoNombre || '').toLowerCase();
      return nombre.includes(term) || cedula.includes(term) || lapso.includes(term);
    });
  }, [resumenes, resumenSearch, resumenAnioFilter]);

  const RESUMEN_PAGE_SIZE = 15;
  const totalResumenPages = Math.max(1, Math.ceil(filteredResumenes.length / RESUMEN_PAGE_SIZE));
  const safeResumenPage = Math.min(resumenPage, totalResumenPages);
  const paginatedResumenes = useMemo(() => {
    const start = (safeResumenPage - 1) * RESUMEN_PAGE_SIZE;
    return filteredResumenes.slice(start, start + RESUMEN_PAGE_SIZE);
  }, [filteredResumenes, safeResumenPage]);

  useEffect(() => {
    setResumenPage(1);
  }, [resumenSearch, resumenAnioFilter]);

  const handleExportResumenesPDF = async () => {
    if (filteredResumenes.length === 0) return;
    setExportingResumenesPDF(true);
    try {
      const cfg = await fetchConfiguracion().catch(() => ({
        nombreInstitucion: undefined,
        anoLectivo: undefined,
      }));
      generateConsolidatedSummariesPDF({
        resumenes: filteredResumenes,
        anioFiltroLabel: resumenAnioFilter || 'Todos los Años',
        busquedaFiltro: resumenSearch.trim() || undefined,
        generadoPor: {
          nombre: currentUser ? `${currentUser.nombre} ${currentUser.apellidos}` : 'Dirección General',
          rol: currentUser
            ? resolveUserCargo(currentUser.cargo, currentUser.rol)
            : 'Director',
        },
        config: {
          nombrePlantel: cfg.nombreInstitucion,
          anoLectivo: cfg.anoLectivo,
        },
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'No se pudo generar el PDF de Resúmenes Consolidados Históricos.',
      });
    } finally {
      setExportingResumenesPDF(false);
    }
  };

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
          Las herramientas de <strong>Cierre de Año Lectivo, Compactación y Limpieza de Retención</strong> son exclusivas de la Dirección General.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`p-4 rounded-xl text-xs font-semibold flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
              : feedback.type === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-900'
              : 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800'
          }`}
        >
          <div className="flex items-center space-x-2.5 min-w-0">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Cerrar aviso"
            className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* =================================================================== */}
      {/* SECCIÓN 1: CIERRE DE AÑO LECTIVO Y COMPACTACIÓN HISTÓRICA */}
      {/* =================================================================== */}
      <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-[#27272A]">
          <div className="flex items-start space-x-3">
            <div className="w-11 h-11 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-900 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <Archive className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-[#F4F4F5]">
                  Cierre de Año Lectivo y Compactación de Asistencias
                </h3>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                  <ShieldCheck className="w-3 h-3" />
                  Consolidación Atómica
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Consolida en resúmenes históricos los registros diarios de lapsos cerrados o de estudiantes{' '}
                <strong>EGRESADOS / RETIRADOS</strong> de períodos previos, protegiendo intactos los datos del año escolar activo.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadClosurePreview}
            disabled={loadingClosurePreview}
            className="self-start md:self-auto px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#202024] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingClosurePreview ? 'animate-spin' : ''}`} />
            <span>{loadingClosurePreview ? 'Sincronizando...' : 'Recalcular Vista Previa'}</span>
          </button>
        </div>

        {/* Parámetros de Compactación */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-3 bg-slate-50 dark:bg-[#181818] p-4 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Año Lectivo Objetivo (Opcional)
              </label>
              <select
                value={anioObjetivo}
                onChange={(e) => setAnioObjetivo(e.target.value)}
                className="w-full bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">Todos los períodos elegibles (Automático)</option>
                {(previewClosure?.anosDisponibles || []).map((anio) => (
                  <option key={anio} value={anio}>
                    Año Lectivo {anio}
                    {anio === previewClosure?.metricas.anoLectivoActivoActual ? ' (Activo Actual)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                Aperturar Nuevo Año Lectivo tras el Cierre (Opcional)
              </label>
              <input
                type="text"
                placeholder="Ej: 2027 - 2028 (dejar vacío para no cambiar)"
                value={nuevoAnoLectivo}
                onChange={(e) => setNuevoAnoLectivo(e.target.value)}
                onBlur={() => {
                  const m = nuevoAnoLectivo.trim().match(/^(\d{4})\s*[-–—/]\s*(\d{4})$/);
                  if (m) setNuevoAnoLectivo(`${m[1]} - ${m[2]}`);
                }}
                className="w-full bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-mono text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              {nuevoAnoFormatError ? (
                <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 mt-1">
                  {nuevoAnoFormatError}
                </p>
              ) : isNuevoAnoSameAsActive ? (
                <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 mt-1">
                  El período ingresado equivale al año lectivo activo actual ({previewClosure?.metricas.anoLectivoActivoActual}). Indique un nuevo período distinto.
                </p>
              ) : (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  Si ingresa un nuevo año lectivo, se desactivarán los lapsos salientes para cerrar oficialmente el ciclo actual.
                </p>
              )}
            </div>
          </div>

          <div className="space-y-3 bg-slate-50 dark:bg-[#181818] p-4 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
            <label className="flex items-start space-x-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={incluirInactivosAniosAnteriores}
                onChange={(e) => setIncluirInactivosAniosAnteriores(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300 leading-snug">
                <strong>Compactar alumnos Egresados o Retirados</strong> con registros en años escolares anteriores.
              </span>
            </label>

            <label className="flex items-start space-x-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={incluirLapsosCerrados}
                onChange={(e) => setIncluirLapsosCerrados(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-xs text-slate-700 dark:text-slate-300 leading-snug">
                <strong>Compactar lapsos cerrados / inactivos</strong> preservando los totales consolidados por estudiante.
              </span>
            </label>

            {closedLapsos.length > 0 && (
              <div className="pt-2 border-t border-slate-200/70 dark:border-[#27272A]">
                <span className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1.5">
                  Filtrar lapsos cerrados específicos (opcional):
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {closedLapsos.map((lapso) => {
                    const selected = selectedLapsoIds.includes(lapso.id);
                    return (
                      <button
                        key={lapso.id}
                        type="button"
                        onClick={() => toggleLapsoSelection(lapso.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                          selected
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white dark:bg-[#121212] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#27272A]'
                        }`}
                      >
                        {lapso.nombre} ({lapso.anioEscolar})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Estado de sincronización o error de Vista Previa */}
        {closurePreviewError ? (
          <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs font-semibold text-rose-800 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>{closurePreviewError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadClosurePreview()}
              className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reintentar</span>
            </button>
          </div>
        ) : !isClosurePreviewSynced && !nuevoAnoFormatError ? (
          <div className="px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>
              Sincronizando vista previa con los parámetros seleccionados... La ejecución se habilitará al finalizar el cálculo.
            </span>
          </div>
        ) : null}

        {/* Advertencias preventivas del cierre */}
        {previewClosure?.advertencias && previewClosure.advertencias.length > 0 && isClosurePreviewSynced && (
          <div className="p-3.5 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Advertencias Previas al Cierre del Ciclo Escolar:</span>
            </div>
            <ul className="text-[11px] text-amber-800 dark:text-amber-200 space-y-1 list-disc list-inside">
              {previewClosure.advertencias.map((adv, idx) => (
                <li key={idx}>{adv}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Métricas de Vista Previa */}
        {previewClosure && (
          <div
            className={`grid grid-cols-2 sm:grid-cols-4 gap-3 transition-opacity ${
              isClosurePreviewSynced ? 'opacity-100' : 'opacity-60'
            }`}
          >
            <div className="bg-indigo-50/70 dark:bg-indigo-950/30 p-3.5 rounded-xl border border-indigo-200/80 dark:border-indigo-900/60">
              <span className="text-[10px] font-bold uppercase text-indigo-700 dark:text-indigo-400">
                Asistencias a Compactar
              </span>
              <p className="font-mono text-xl font-black text-indigo-900 dark:text-indigo-200 mt-0.5 tabular-nums">
                {previewClosure.metricas.asistenciasACompactar}
              </p>
            </div>
            <div className="bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 rounded-xl border border-emerald-200/80 dark:border-emerald-900/60">
              <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
                Resúmenes a Generar
              </span>
              <p className="font-mono text-xl font-black text-emerald-900 dark:text-emerald-200 mt-0.5 tabular-nums">
                {previewClosure.metricas.resumenesGeneradosCount}
              </p>
            </div>
            <div className="bg-slate-50 dark:bg-[#181818] p-3.5 rounded-xl border border-slate-200/80 dark:border-[#27272A]">
              <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                Registros Protegidos
              </span>
              <p className="font-mono text-xl font-black text-slate-900 dark:text-[#F4F4F5] mt-0.5 tabular-nums">
                {previewClosure.metricas.asistenciasConservadas}
              </p>
            </div>
            <div className="bg-amber-50/70 dark:bg-amber-950/30 p-3.5 rounded-xl border border-amber-200/80 dark:border-amber-900/60">
              <span className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-400">
                Egresados / Retirados
              </span>
              <p className="font-mono text-xl font-black text-amber-900 dark:text-amber-200 mt-0.5 tabular-nums">
                {previewClosure.metricas.estudiantesInactivosAfectadosCount}
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-[#27272A]">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Año Lectivo Activo:{' '}
            <strong className="font-mono text-slate-900 dark:text-[#F4F4F5]">
              {previewClosure?.metricas.anoLectivoActivoActual || 'N/D'}
            </strong>
            {nuevoAnoLectivo.trim() && !isNuevoAnoSameAsActive && !nuevoAnoFormatError && (
              <>
                {' '}→ Nuevo:{' '}
                <strong className="font-mono text-indigo-600 dark:text-indigo-400">
                  {nuevoAnoLectivo.trim()}
                </strong>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setClosureConfirmText('');
                setClosureModalError(null);
                setShowClosureModal(true);
              }}
              disabled={
                executingClosure ||
                !isClosurePreviewSynced ||
                Boolean(closurePreviewError) ||
                Boolean(nuevoAnoFormatError) ||
                isNuevoAnoSameAsActive ||
                !previewClosure ||
                (previewClosure.metricas.asistenciasACompactar === 0 && !nuevoAnoLectivo.trim())
              }
              className="px-4 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Ejecutar Cierre y Compactación</span>
            </button>
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* SECCIÓN 2: POLÍTICAS DE RETENCIÓN Y LIMPIEZA SEGURA */}
      {/* =================================================================== */}
      <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-[#27272A]">
          <div className="flex items-start space-x-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
              <CalendarClock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-[#F4F4F5]">
                Políticas de Retención y Limpieza de Registros Auxiliares
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Depura suscripciones push caducadas/inactivas, notificaciones ya leídas, hitos diarios y eventos rutinarios antiguos en la bitácora de auditoría. Los eventos críticos y notificaciones no leídas se conservan siempre.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadRetentionPreview}
            disabled={loadingRetentionPreview}
            className="self-start md:self-auto px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#202024] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingRetentionPreview ? 'animate-spin' : ''}`} />
            <span>{loadingRetentionPreview ? 'Analizando...' : 'Analizar Registros Obsoletos'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Política Push */}
          <div className="bg-slate-50 dark:bg-[#181818] p-4 rounded-xl border border-slate-200/80 dark:border-[#27272A] space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={limpiarPush}
                  onChange={(e) => setLimpiarPush(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                  Depurar Suscripciones Push Obsoletas
                </span>
              </label>
              <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                {isRetentionPreviewSynced && previewRetention
                  ? `${previewRetention.pushEliminadas} por depurar`
                  : 'Calculando...'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-600 dark:text-slate-400">Antigüedad máxima (días):</span>
              <input
                type="number"
                min={7}
                max={3650}
                value={diasRetencionPush}
                onChange={(e) => setDiasRetencionPush(Number(e.target.value))}
                onBlur={() =>
                  setDiasRetencionPush((v) => Math.min(3650, Math.max(7, Math.round(Number(v) || 90))))
                }
                className="w-24 bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] text-right"
              />
            </div>

            {previewRetention && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Total: <strong className="font-mono">{previewRetention.pushTotalAntes}</strong> · Se conservan:{' '}
                <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                  {previewRetention.pushConservadas}
                </strong>
              </p>
            )}
          </div>

          {/* Política Logs Rutinarios */}
          <div className="bg-slate-50 dark:bg-[#181818] p-4 rounded-xl border border-slate-200/80 dark:border-[#27272A] space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={limpiarLogs}
                  onChange={(e) => setLimpiarLogs(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                  Depurar Bitácora Rutinaria Antigua
                </span>
              </label>
              <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                {isRetentionPreviewSynced && previewRetention
                  ? `${previewRetention.logsEliminados} por depurar`
                  : retentionPreviewError
                  ? 'Error'
                  : 'Calculando...'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-600 dark:text-slate-400">Antigüedad máxima (días):</span>
              <input
                type="number"
                min={30}
                max={3650}
                value={diasRetencionLogs}
                onChange={(e) => setDiasRetencionLogs(Number(e.target.value))}
                onBlur={() =>
                  setDiasRetencionLogs((v) => Math.min(3650, Math.max(30, Math.round(Number(v) || 180))))
                }
                className="w-24 bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] text-right"
              />
            </div>

            {previewRetention && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Total: <strong className="font-mono">{previewRetention.logsTotalAntes}</strong> · Se conservan:{' '}
                <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                  {previewRetention.logsConservados}
                </strong>
              </p>
            )}
          </div>

          {/* Política Notificaciones Leídas */}
          <div className="bg-slate-50 dark:bg-[#181818] p-4 rounded-xl border border-slate-200/80 dark:border-[#27272A] space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={limpiarNotificaciones}
                  onChange={(e) => setLimpiarNotificaciones(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                  Depurar Notificaciones Leídas Antiguas
                </span>
              </label>
              <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                {isRetentionPreviewSynced && previewRetention
                  ? `${previewRetention.notificacionesEliminadas ?? 0} por depurar`
                  : retentionPreviewError
                  ? 'Error'
                  : 'Calculando...'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-600 dark:text-slate-400">Antigüedad máxima (días):</span>
              <input
                type="number"
                min={7}
                max={3650}
                value={diasRetencionNotificaciones}
                onChange={(e) => setDiasRetencionNotificaciones(Number(e.target.value))}
                onBlur={() =>
                  setDiasRetencionNotificaciones((v) =>
                    Math.min(3650, Math.max(7, Math.round(Number(v) || 90)))
                  )
                }
                className="w-24 bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] text-right"
              />
            </div>

            {previewRetention && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Total: <strong className="font-mono">{previewRetention.notificacionesTotalAntes ?? 0}</strong> · Se conservan:{' '}
                <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                  {previewRetention.notificacionesConservadas ?? 0}
                </strong>
              </p>
            )}
          </div>

          {/* Política Hitos Diarios */}
          <div className="bg-slate-50 dark:bg-[#181818] p-4 rounded-xl border border-slate-200/80 dark:border-[#27272A] space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={limpiarHitos}
                  onChange={(e) => setLimpiarHitos(e.target.checked)}
                  className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <span className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                  Depurar Hitos Diarios Antiguos
                </span>
              </label>
              <span className="text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400">
                {isRetentionPreviewSynced && previewRetention
                  ? `${previewRetention.hitosEliminados ?? 0} por depurar`
                  : retentionPreviewError
                  ? 'Error'
                  : 'Calculando...'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-600 dark:text-slate-400">Antigüedad máxima (días):</span>
              <input
                type="number"
                min={7}
                max={3650}
                value={diasRetencionHitos}
                onChange={(e) => setDiasRetencionHitos(Number(e.target.value))}
                onBlur={() =>
                  setDiasRetencionHitos((v) => Math.min(3650, Math.max(7, Math.round(Number(v) || 90))))
                }
                className="w-24 bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] text-right"
              />
            </div>

            {previewRetention && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Total: <strong className="font-mono">{previewRetention.hitosTotalAntes ?? 0}</strong> · Se conservan:{' '}
                <strong className="font-mono text-emerald-600 dark:text-emerald-400">
                  {previewRetention.hitosConservados ?? 0}
                </strong>
              </p>
            )}
          </div>
        </div>

        {retentionPreviewError ? (
          <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs font-semibold text-rose-800 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>{retentionPreviewError}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadRetentionPreview()}
              className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reintentar</span>
            </button>
          </div>
        ) : !isRetentionPreviewSynced ? (
          <div className="px-3.5 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>
              Recalculando vista previa de retención según los nuevos umbrales...
            </span>
          </div>
        ) : null}

        {previewRetention && Object.keys(previewRetention.desgloseLogsPorAccion || {}).length > 0 && (
          <div className="bg-amber-50/50 dark:bg-amber-950/20 p-3.5 rounded-xl border border-amber-200/70 dark:border-amber-900/50 space-y-2">
            <span className="text-[11px] font-bold text-amber-800 dark:text-amber-300 uppercase tracking-wider">
              Desglose de logs rutinarios elegibles para depuración:
            </span>
            <div className="flex flex-wrap gap-2">
              {Object.entries(previewRetention.desgloseLogsPorAccion).map(([accion, count]) => (
                <span
                  key={accion}
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#181818] border border-amber-200 dark:border-amber-900/60 text-[11px] font-mono text-slate-700 dark:text-slate-300"
                >
                  {accion}: <strong>{count}</strong>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-[#27272A]">
          <button
            type="button"
            onClick={() => {
              setRetentionModalError(null);
              setShowRetentionModal(true);
            }}
            disabled={
              executingRetention ||
              !isRetentionPreviewSynced ||
              Boolean(retentionPreviewError) ||
              !previewRetention ||
              (previewRetention.pushEliminadas === 0 &&
                previewRetention.logsEliminados === 0 &&
                (previewRetention.notificacionesEliminadas ?? 0) === 0 &&
                (previewRetention.hitosEliminados ?? 0) === 0)
            }
            className="px-4 py-2.5 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-45"
          >
            <Trash2 className="w-4 h-4" />
            <span>Ejecutar Limpieza Segura</span>
          </button>
        </div>
      </div>

      {/* =================================================================== */}
      {/* SECCIÓN 3: HISTÓRICO DE RESÚMENES CONSOLIDADOS DE ASISTENCIA */}
      {/* =================================================================== */}
      <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center space-x-2.5">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-[#F4F4F5]">
                Resúmenes Consolidados Históricos ({filteredResumenes.length})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Totales compactados preservados por estudiante, año lectivo y lapso escolar.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Buscar estudiante o cédula..."
                value={resumenSearch}
                onChange={(e) => setResumenSearch(e.target.value)}
                className="bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <select
              value={resumenAnioFilter}
              onChange={(e) => setResumenAnioFilter(e.target.value)}
              className="bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              <option value="">Todos los Años</option>
              {resumenAniosUnicos.map((anio) => (
                <option key={anio} value={anio}>
                  {anio}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleExportResumenesPDF}
              disabled={exportingResumenesPDF || filteredResumenes.length === 0}
              className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              title="Exportar los resúmenes consolidados filtrados en formato PDF"
            >
              <FileDown className="w-3.5 h-3.5 shrink-0" />
              <span>{exportingResumenesPDF ? 'Generando PDF...' : 'Exportar PDF'}</span>
            </button>

            <ReloadTableButton
              onReload={async () => {
                setFeedback(null);
                await loadResumenes();
              }}
              loading={loadingResumenes}
            />
          </div>
        </div>

        {loadingResumenes && resumenes.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">Cargando resúmenes consolidados...</div>
        ) : filteredResumenes.length === 0 ? (
          <div className="py-10 text-center bg-slate-50 dark:bg-[#181818] rounded-xl border border-dashed border-slate-200 dark:border-[#27272A] space-y-2">
            <Layers className="w-7 h-7 text-slate-400 mx-auto" />
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Aún no existen resúmenes consolidados compactados para los filtros aplicados.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Card View (< md) */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-[#27272A] border border-slate-200 dark:border-[#27272A] rounded-xl overflow-hidden">
              {paginatedResumenes.map((r) => (
                <div key={`mob-dl-${r.idResumen}`} className="p-3.5 space-y-2 bg-white dark:bg-[#121212]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-xs text-slate-900 dark:text-[#F4F4F5] truncate">
                        {r.estudianteNombre || `ID #${r.estudianteId}`}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                        {r.estudianteCedula || '--'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${
                          r.estadoAcademico === 'EGRESADO'
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                            : r.estadoAcademico === 'RETIRADO'
                            ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                            : 'bg-slate-100 dark:bg-[#181818] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]'
                        }`}
                      >
                        {r.estadoAcademico || 'ACTIVO'}
                      </span>
                      <span className="font-mono text-xs font-black text-indigo-700 dark:text-indigo-300 tabular-nums">
                        {r.porcentajeAsistencia.toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  <div className="text-[11px] text-slate-600 dark:text-zinc-400">
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                      {r.anioLectivo}
                    </span>{' '}
                    • {r.lapsoNombre || r.nombreNivel || 'General'}
                  </div>

                  <div className="grid grid-cols-5 gap-1 text-center text-[10px]">
                    <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-[#181818] border border-slate-100 dark:border-[#27272A]">
                      <div className="font-mono font-bold text-slate-800 dark:text-[#F4F4F5] tabular-nums">{r.totalRegistros}</div>
                      <div className="text-slate-500 dark:text-zinc-400">Total</div>
                    </div>
                    <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-[#181818] border border-slate-100 dark:border-[#27272A]">
                      <div className="font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{r.presentes}</div>
                      <div className="text-slate-500 dark:text-zinc-400">Pres.</div>
                    </div>
                    <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-[#181818] border border-slate-100 dark:border-[#27272A]">
                      <div className="font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums">{r.tardes}</div>
                      <div className="text-slate-500 dark:text-zinc-400">Tarde</div>
                    </div>
                    <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-[#181818] border border-slate-100 dark:border-[#27272A]">
                      <div className="font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">{r.ausentes}</div>
                      <div className="text-slate-500 dark:text-zinc-400">Aus.</div>
                    </div>
                    <div className="p-1.5 rounded-lg bg-slate-50 dark:bg-[#181818] border border-slate-100 dark:border-[#27272A]">
                      <div className="font-mono font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">{r.justificados + r.reposoMedico}</div>
                      <div className="text-slate-500 dark:text-zinc-400">Justif.</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto border border-slate-200 dark:border-[#27272A] rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#181818] border-b border-slate-200 dark:border-[#27272A] text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3">Estudiante</th>
                    <th className="py-2.5 px-3">Estado</th>
                    <th className="py-2.5 px-3">Año Lectivo / Lapso</th>
                    <th className="py-2.5 px-3 text-center">Total</th>
                    <th className="py-2.5 px-3 text-center text-emerald-600 dark:text-emerald-400">Pres.</th>
                    <th className="py-2.5 px-3 text-center text-amber-600 dark:text-amber-400">Tardes</th>
                    <th className="py-2.5 px-3 text-center text-rose-600 dark:text-rose-400">Aus.</th>
                    <th className="py-2.5 px-3 text-center text-indigo-600 dark:text-indigo-400">Just./Rep.</th>
                    <th className="py-2.5 px-3 text-right">% Asist.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                  {paginatedResumenes.map((r) => (
                    <tr key={r.idResumen} className="hover:bg-slate-50/70 dark:hover:bg-[#181818]/70">
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 dark:text-[#F4F4F5]">
                          {r.estudianteNombre || `ID #${r.estudianteId}`}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {r.estudianteCedula || '--'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-md font-bold text-[10px] ${
                            r.estadoAcademico === 'EGRESADO'
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                              : r.estadoAcademico === 'RETIRADO'
                              ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                              : 'bg-slate-100 dark:bg-[#181818] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]'
                          }`}
                        >
                          {r.estadoAcademico || 'ACTIVO'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono font-bold text-slate-800 dark:text-slate-200">
                          {r.anioLectivo}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {r.lapsoNombre || r.nombreNivel || 'General'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold tabular-nums">
                        {r.totalRegistros}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                        {r.presentes}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                        {r.tardes}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                        {r.ausentes}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                        {r.justificados + r.reposoMedico}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-black text-slate-900 dark:text-[#F4F4F5] tabular-nums">
                        {r.porcentajeAsistencia.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {filteredResumenes.length > RESUMEN_PAGE_SIZE && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-[#27272A] text-xs">
                <p className="text-slate-500 dark:text-slate-400">
                  Página <strong className="text-slate-800 dark:text-slate-200">{safeResumenPage}</strong> de{' '}
                  <strong className="text-slate-800 dark:text-slate-200">{totalResumenPages}</strong> ({filteredResumenes.length} resúmenes)
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setResumenPage((p) => Math.max(1, p - 1))}
                    disabled={safeResumenPage <= 1}
                    className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#202024] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#27272A] flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Anterior</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setResumenPage((p) => Math.min(totalResumenPages, p + 1))}
                    disabled={safeResumenPage >= totalResumenPages}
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

      {/* =================================================================== */}
      {/* MODAL DE CONFIRMACIÓN DE CIERRE Y COMPACTACIÓN */}
      {/* =================================================================== */}
      {showClosureModal && previewClosure && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="closure-modal-title"
          onClick={() => {
            if (!executingClosure) {
              setShowClosureModal(false);
              setClosureModalError(null);
              setClosureConfirmText('');
            }
          }}
        >
          <div
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto border border-indigo-200 dark:border-indigo-900 shadow-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center space-x-3 text-indigo-600 dark:text-indigo-400">
                <Sparkles className="w-6 h-6 shrink-0" />
                <h3 id="closure-modal-title" className="font-black text-base text-slate-900 dark:text-[#F4F4F5]">
                  Confirmar Cierre y Compactación de Período
                </h3>
              </div>
              <button
                type="button"
                disabled={executingClosure}
                onClick={() => {
                  setShowClosureModal(false);
                  setClosureModalError(null);
                  setClosureConfirmText('');
                }}
                aria-label="Cerrar modal"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-400 space-y-2 leading-relaxed">
              <p>
                Esta operación consolidará los totales en el historial de resúmenes por estudiante y depurará los registros diarios seleccionados de forma atómica en la base de datos, dejando constancia en la bitácora de auditoría.
              </p>
              <div className="bg-slate-50 dark:bg-[#181818] p-3.5 rounded-2xl border border-slate-200 dark:border-[#27272A] font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
                <p>• Asistencias a compactar y depurar: {previewClosure.metricas.asistenciasACompactar}</p>
                <p>• Resúmenes históricos generados: {previewClosure.metricas.resumenesGeneradosCount}</p>
                <p>• Registros activos protegidos: {previewClosure.metricas.asistenciasConservadas}</p>
                {nuevoAnoLectivo.trim() && (
                  <p>• Nuevo año lectivo a activar: {nuevoAnoLectivo.trim()}</p>
                )}
              </div>
              {previewClosure.advertencias && previewClosure.advertencias.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 text-[11px] text-amber-800 dark:text-amber-200 space-y-1">
                  <p className="font-bold">Advertencias:</p>
                  <ul className="list-disc list-inside space-y-0.5">
                    {previewClosure.advertencias.map((adv, idx) => (
                      <li key={idx}>{adv}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {closureModalError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{closureModalError}</span>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                Escriba <span className="text-indigo-600 dark:text-indigo-400 font-mono">COMPACTAR</span> para confirmar:
              </label>
              <input
                type="text"
                value={closureConfirmText}
                onChange={(e) => setClosureConfirmText(e.target.value)}
                placeholder="COMPACTAR"
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <button
                type="button"
                onClick={() => {
                  setShowClosureModal(false);
                  setClosureModalError(null);
                  setClosureConfirmText('');
                }}
                disabled={executingClosure}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmClosure}
                disabled={
                  executingClosure ||
                  !isClosurePreviewSynced ||
                  Boolean(nuevoAnoFormatError) ||
                  isNuevoAnoSameAsActive ||
                  closureConfirmText.trim().toUpperCase() !== 'COMPACTAR'
                }
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs flex items-center space-x-2 cursor-pointer disabled:opacity-40"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{executingClosure ? 'Compactando...' : 'Confirmar y Compactar'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL DE CONFIRMACIÓN DE LIMPIEZA DE RETENCIÓN */}
      {/* =================================================================== */}
      {showRetentionModal && previewRetention && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="retention-modal-title"
          onClick={() => {
            if (!executingRetention) {
              setShowRetentionModal(false);
              setRetentionModalError(null);
            }
          }}
        >
          <div
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-amber-200 dark:border-amber-900 shadow-2xl p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center space-x-3 text-amber-600 dark:text-amber-400">
                <AlertCircle className="w-6 h-6 shrink-0" />
                <h3 id="retention-modal-title" className="font-black text-base text-slate-900 dark:text-[#F4F4F5]">
                  Confirmar Limpieza de Retención
                </h3>
              </div>
              <button
                type="button"
                disabled={executingRetention}
                onClick={() => {
                  setShowRetentionModal(false);
                  setRetentionModalError(null);
                }}
                aria-label="Cerrar modal"
                className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {retentionModalError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{retentionModalError}</span>
              </div>
            )}

            <div className="bg-slate-50 dark:bg-[#181818] p-3.5 rounded-2xl border border-slate-200 dark:border-[#27272A] font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
              <p>• Suscripciones Push a eliminar: {previewRetention.pushEliminadas}</p>
              <p>• Suscripciones Push protegidas: {previewRetention.pushConservadas}</p>
              <p>• Logs rutinarios a eliminar: {previewRetention.logsEliminados}</p>
              <p>• Logs críticos/recientes protegidos: {previewRetention.logsConservados}</p>
              <p>• Notificaciones leídas a eliminar: {previewRetention.notificacionesEliminadas ?? 0}</p>
              <p>• Notificaciones protegidas: {previewRetention.notificacionesConservadas ?? 0}</p>
              <p>• Hitos diarios a eliminar: {previewRetention.hitosEliminados ?? 0}</p>
              <p>• Hitos recientes protegidos: {previewRetention.hitosConservados ?? 0}</p>
            </div>

            <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <button
                type="button"
                onClick={() => {
                  setShowRetentionModal(false);
                  setRetentionModalError(null);
                }}
                disabled={executingRetention}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmRetentionCleanup}
                disabled={executingRetention || !isRetentionPreviewSynced}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs cursor-pointer disabled:opacity-45"
              >
                {executingRetention ? 'Depurando...' : 'Confirmar Limpieza'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
