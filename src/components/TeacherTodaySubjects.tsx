import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  BookOpen,
  CalendarCheck,
  CalendarOff,
  CheckCircle2,
  ChevronRight,
  Clock,
  RefreshCw,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type {
  AnoEscolar,
  DocenteMateria,
  Estudiante,
  Horario,
  LapsoEscolar,
  Materia,
  RegistroAsistencia,
  Seccion,
  SuplenciaDocente,
  Usuario,
  VerificarDiaNoLaborableResult,
} from '../types.ts';
import {
  fetchAsistencia,
  fetchHorarios,
  fetchLapsoActivo,
  verificarDiaNoLaborable,
} from '../lib/api.ts';
import {
  formatDateEs,
  getLocalNowTimeHHMM,
  getLocalTodayDateString,
  getLocalTodayDayName,
} from '../lib/utils.ts';
import { ReloadTableButton } from './ReloadTableButton.tsx';

interface TeacherTodaySubjectsProps {
  currentUser: Usuario;
  anos: AnoEscolar[];
  secciones: Seccion[];
  materias: Materia[];
  docenteMaterias: DocenteMateria[];
  suplencias?: SuplenciaDocente[];
  estudiantes: Estudiante[];
  activeLapso?: LapsoEscolar | null;
  lapsoLoaded?: boolean;
  onRefreshData?: () => Promise<void> | void;
  onSelectClassForAttendance: (params: {
    materiaId?: number;
    seccionId?: number;
    anoId?: number;
    fecha: string;
  }) => void;
  onViewFullSchedule?: () => void;
}

export const TeacherTodaySubjects: React.FC<TeacherTodaySubjectsProps> = ({
  currentUser,
  anos,
  secciones,
  materias,
  docenteMaterias,
  suplencias = [],
  estudiantes,
  activeLapso: propActiveLapso,
  lapsoLoaded: propLapsoLoaded = false,
  onRefreshData,
  onSelectClassForAttendance,
  onViewFullSchedule,
}) => {
  const [todayDate, setTodayDate] = useState<string>(() => getLocalTodayDateString());
  const [nowHHMM, setNowHHMM] = useState<string>(() => getLocalNowTimeHHMM());

  const [todayBlocks, setTodayBlocks] = useState<Horario[]>([]);
  const [todayAttendance, setTodayAttendance] = useState<RegistroAsistencia[]>([]);
  const [nonWorkingInfo, setNonWorkingInfo] = useState<VerificarDiaNoLaborableResult | null>(null);
  const [localActiveLapso, setLocalActiveLapso] = useState<LapsoEscolar | null>(null);
  const [localLapsoLoaded, setLocalLapsoLoaded] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef<number>(0);

  const isSuplente = currentUser?.rol === 'docente_suplente';
  const todayDayName = useMemo(() => getLocalTodayDayName(todayDate), [todayDate]);

  const activeSuplenciasHoy = useMemo(() => {
    if (!isSuplente || !currentUser?.id) return [];
    return suplencias.filter((s) => {
      if (s.idSuplente !== currentUser.id || !s.activo) return false;
      if (s.fechaInicio && todayDate < s.fechaInicio) return false;
      if (s.fechaFin && todayDate > s.fechaFin) return false;
      return true;
    });
  }, [isSuplente, currentUser?.id, suplencias, todayDate]);

  const expandedSuplenciasHoy = useMemo(() => {
    if (!isSuplente) return [];
    const entries: Array<{
      sup: SuplenciaDocente;
      idMateria: number;
      idAno: number;
      nombreMateria: string;
      nombreNivel: string;
    }> = [];
    const secById = new Map(secciones.map((s) => [s.idSeccion, s]));
    const matById = new Map(materias.map((m) => [m.idMateria, m]));
    const anoById = new Map(anos.map((a) => [a.idAno, a]));

    for (const sup of activeSuplenciasHoy) {
      const seccionObj = sup.idSeccion != null ? secById.get(sup.idSeccion) : undefined;
      if (sup.alcanceCompleto || sup.idMateria == null) {
        const summary =
          sup.materiasTitularResumen && sup.materiasTitularResumen.length > 0
            ? sup.materiasTitularResumen
            : docenteMaterias
                .filter((dm) => dm.idUsuario === sup.idDocenteTitular)
                .map((dm) => {
                  const m = matById.get(dm.idMateria);
                  const aId = dm.idAno ?? m?.idAno ?? 0;
                  return {
                    idMateria: dm.idMateria,
                    nombreMateria: dm.nombreMateria || m?.nombreMateria || `Materia #${dm.idMateria}`,
                    idAno: aId,
                    nombreNivel: dm.nombreNivel || m?.nombreNivel || anoById.get(aId)?.nombreNivel || 'Año Escolar',
                  };
                });

        const seenMatIds = new Set<number>();
        for (const item of summary) {
          if (!item.idMateria || seenMatIds.has(item.idMateria)) continue;
          if (seccionObj && item.idAno !== seccionObj.idAno) continue;
          seenMatIds.add(item.idMateria);
          entries.push({
            sup,
            idMateria: item.idMateria,
            idAno: item.idAno,
            nombreMateria: item.nombreMateria,
            nombreNivel: item.nombreNivel || anoById.get(item.idAno)?.nombreNivel || 'Año Escolar',
          });
        }
      } else {
        const m = matById.get(sup.idMateria);
        const aId = sup.idAno ?? m?.idAno ?? 0;
        entries.push({
          sup,
          idMateria: sup.idMateria,
          idAno: aId,
          nombreMateria: sup.nombreMateria || m?.nombreMateria || `Materia #${sup.idMateria}`,
          nombreNivel: sup.nombreNivel || m?.nombreNivel || anoById.get(aId)?.nombreNivel || 'Año Escolar',
        });
      }
    }
    return entries;
  }, [isSuplente, activeSuplenciasHoy, secciones, materias, anos, docenteMaterias]);

  // Actualizar reloj local cada 30 segundos para reflejar bloque en curso y cambio de día
  useEffect(() => {
    const interval = setInterval(() => {
      const nextDate = getLocalTodayDateString();
      if (nextDate !== todayDate) setTodayDate(nextDate);
      setNowHHMM(getLocalNowTimeHHMM());
    }, 30000);
    return () => clearInterval(interval);
  }, [todayDate]);

  const loadTodayDashboard = useCallback(async (isManualRefresh = false) => {
    if (!currentUser?.id) return;
    const seq = ++reqSeqRef.current;
    if (isManualRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const [horariosData, dayCheck, lapsoRes] = await Promise.all([
        fetchHorarios(
          isSuplente
            ? { diaSemana: todayDayName }
            : { idDocente: currentUser.id, diaSemana: todayDayName }
        ),
        verificarDiaNoLaborable(todayDate).catch(() => null),
        fetchLapsoActivo().catch(() => ({ lapsoActivo: null, lapsos: [] })),
      ]);

      if (seq !== reqSeqRef.current) return;

      const sorted = [...horariosData].sort((a, b) =>
        a.horaInicio.localeCompare(b.horaInicio)
      );
      setTodayBlocks(sorted);
      setNonWorkingInfo(dayCheck);
      setLocalActiveLapso(lapsoRes.lapsoActivo ?? null);
      setLocalLapsoLoaded(true);

      const idMateriasHoy = Array.from(
        new Set([
          ...sorted.map((h) => h.idMateria),
          ...expandedSuplenciasHoy.map((e) => e.idMateria),
        ])
      );
      if (idMateriasHoy.length > 0) {
        const asistenciaData = await fetchAsistencia({
          fecha: todayDate,
          idMaterias: idMateriasHoy,
        });
        if (seq !== reqSeqRef.current) return;
        setTodayAttendance(asistenciaData);
      } else {
        setTodayAttendance([]);
      }
    } catch (err: any) {
      if (seq !== reqSeqRef.current) return;
      setError(err?.message || 'No se pudieron cargar tus materias del día.');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [currentUser?.id, isSuplente, todayDayName, todayDate, expandedSuplenciasHoy]);

  const handleReloadDashboard = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await Promise.all([loadTodayDashboard(true), Promise.resolve(onRefreshData?.())]);
    } catch (err: any) {
      setError(err?.message || 'No se pudieron recargar tus materias desde el servidor.');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadTodayDashboard(false);
  }, [loadTodayDashboard]);

  // Total de materias asignadas al docente (por si no tiene bloques hoy)
  const totalAssignedSubjects = useMemo(
    () =>
      isSuplente
        ? new Set(expandedSuplenciasHoy.map((e) => e.idMateria)).size || activeSuplenciasHoy.length
        : docenteMaterias.filter((dm) => dm.idUsuario === currentUser.id).length,
    [isSuplente, expandedSuplenciasHoy, activeSuplenciasHoy.length, docenteMaterias, currentUser.id]
  );

  // Construir tarjetas enriquecidas con estado de asistencia real por materia + sección + fecha
  const enrichedBlocks = useMemo(() => {
    return todayBlocks.map((block) => {
      const materiaObj = materias.find((m) => m.idMateria === block.idMateria);
      const anoObj = anos.find((a) => a.idAno === block.idAno);
      const secObj = secciones.find((s) => s.idSeccion === block.idSeccion);

      const sectionStudents = estudiantes.filter(
        (e) =>
          e.estadoAcademico !== 'EGRESADO' &&
          e.estadoAcademico !== 'RETIRADO' &&
          e.idAnoActual === block.idAno &&
          e.idSeccion === block.idSeccion
      );
      const sectionStudentIds = new Set(sectionStudents.map((e) => e.idEstudiante));

      const recordedStudents = new Set<number>();
      for (const rec of todayAttendance) {
        if (rec.idMateria === block.idMateria && sectionStudentIds.has(rec.idEstudiante)) {
          recordedStudents.add(rec.idEstudiante);
        }
      }

      const totalStudents = sectionStudents.length;
      const recordedCount = recordedStudents.size;
      const status: 'registrada' | 'parcial' | 'pendiente' =
        totalStudents > 0 && recordedCount >= totalStudents
          ? 'registrada'
          : recordedCount > 0
          ? 'parcial'
          : 'pendiente';

      const isNow = nowHHMM >= block.horaInicio && nowHHMM < block.horaFin;

      return {
        block,
        materiaNombre: block.nombreMateria || materiaObj?.nombreMateria || 'Materia asignada',
        nivelNombre: block.nombreNivel || anoObj?.nombreNivel || 'Año Escolar',
        seccionNombre: block.nombreSeccion || secObj?.nombreSeccion || '--',
        totalStudents,
        recordedCount,
        status,
        isNow,
      };
    });
  }, [todayBlocks, materias, anos, secciones, estudiantes, todayAttendance, nowHHMM]);

  const counts = useMemo(() => {
    const total = enrichedBlocks.length;
    const registradas = enrichedBlocks.filter((b) => b.status === 'registrada').length;
    const pendientes = total - registradas;
    return { total, registradas, pendientes };
  }, [enrichedBlocks]);

  const effectiveActiveLapso = propLapsoLoaded ? propActiveLapso ?? null : localActiveLapso;
  const effectiveLapsoLoaded = Boolean(propLapsoLoaded || localLapsoLoaded);
  const isVacationNoLapso = effectiveLapsoLoaded && !effectiveActiveLapso;

  const isWeekend = todayDayName === 'Sábado' || todayDayName === 'Domingo';
  const isNonWorking = Boolean(nonWorkingInfo?.esNoLaborable) || isWeekend;
  const isPaused = isNonWorking || isVacationNoLapso;
  const nonWorkingReason =
    nonWorkingInfo?.motivo ||
    (isWeekend ? `Fin de semana (${todayDayName})` : 'Día no laborable en el calendario escolar');

  return (
    <section
      aria-label="Mis materias asignadas de hoy"
      className="bg-white dark:bg-[#121212] p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs space-y-4"
    >
      {/* Cabecera */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start space-x-3">
          <div className="w-11 h-11 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200/80 dark:border-indigo-900 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900 dark:text-[#F4F4F5] tracking-tight">
                {isSuplente ? 'Mis Suplencias Asignadas de Hoy' : 'Mis Materias de Hoy'}
              </h2>
              {isSuplente && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 flex items-center gap-1">
                  <UserCheck className="w-3 h-3" />
                  Docente Suplente
                </span>
              )}
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-900">
                {todayDayName} • {formatDateEs(todayDate)}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isSuplente
                ? 'Visualiza las materias que estás sustituyendo hoy y toca una tarjeta para pasar asistencia en reemplazo del docente titular.'
                : 'Toca cualquier clase programada para abrir directamente su pase de asistencia con el grupo seleccionado.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isPaused && counts.total > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] font-bold">
              <span className="px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-mono tabular-nums">
                {counts.registradas} listas
              </span>
              <span className="px-2.5 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 font-mono tabular-nums">
                {counts.pendientes} pendientes
              </span>
            </div>
          )}

          <ReloadTableButton
            size="md"
            onReload={handleReloadDashboard}
            loading={loading || refreshing}
          />
        </div>
      </div>

      {/* Aviso de Período de Vacaciones / Sin Lapso Activo */}
      {!loading && isVacationNoLapso && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start space-x-3">
            <CalendarOff className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
                Período de vacaciones o receso escolar (sin lapso activo)
              </p>
              <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90 mt-0.5">
                El pase de asistencia y las notificaciones a representantes permanecen pausados hasta que se inicie o active el siguiente lapso o año escolar.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSelectClassForAttendance({ fecha: todayDate })}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarCheck className="w-3.5 h-3.5" />
              <span>Consultar Historial</span>
            </button>
            {onViewFullSchedule && (
              <button
                type="button"
                onClick={onViewFullSchedule}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#181818] text-slate-700 dark:text-slate-200 border border-amber-200 dark:border-[#27272A] hover:bg-slate-50 dark:hover:bg-[#202024] cursor-pointer"
              >
                Ver Horario Completo
              </button>
            )}
          </div>
        </div>
      )}

      {/* Aviso de Fin de Semana / Día No Laborable */}
      {!loading && isNonWorking && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start space-x-3">
            <CalendarOff className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
                No hay actividades escolares programadas hoy ({todayDayName})
              </p>
              <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90 mt-0.5">
                Motivo: <strong>{nonWorkingReason}</strong>. Puedes consultar manualmente otras fechas o revisar tu horario semanal completo.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSelectClassForAttendance({ fecha: todayDate })}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarCheck className="w-3.5 h-3.5" />
              <span>Consultar Asistencia</span>
            </button>
            {onViewFullSchedule && (
              <button
                type="button"
                onClick={onViewFullSchedule}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#181818] text-slate-700 dark:text-slate-200 border border-amber-200 dark:border-[#27272A] hover:bg-slate-50 dark:hover:bg-[#202024] cursor-pointer"
              >
                Ver Horario Completo
              </button>
            )}
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Contenido principal: Loading / Lista de Tarjetas / Estado Vacío */}
      {loading && todayBlocks.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-28 rounded-2xl bg-slate-100 dark:bg-[#181818] animate-pulse border border-slate-200/70 dark:border-[#27272A]"
            />
          ))}
        </div>
      ) : enrichedBlocks.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {enrichedBlocks.map(
            ({
              block,
              materiaNombre,
              nivelNombre,
              seccionNombre,
              totalStudents,
              recordedCount,
              status,
              isNow,
            }) => {
              const statusBadge = isVacationNoLapso
                ? {
                    label: 'Pausado (Receso)',
                    cls: 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800',
                    icon: <CalendarOff className="w-3 h-3" />,
                  }
                : isNonWorking
                ? {
                    label: 'No laborable',
                    cls: 'bg-slate-100 dark:bg-[#27272A] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-[#3F3F46]',
                    icon: <CalendarOff className="w-3 h-3" />,
                  }
                : status === 'registrada'
                ? {
                    label: `Registrada (${recordedCount}/${totalStudents})`,
                    cls: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
                    icon: <CheckCircle2 className="w-3 h-3" />,
                  }
                : status === 'parcial'
                ? {
                    label: `Parcial (${recordedCount}/${totalStudents})`,
                    cls: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
                    icon: <Clock className="w-3 h-3" />,
                  }
                : {
                    label: totalStudents > 0 ? `Pendiente (${totalStudents} alum.)` : 'Pendiente',
                    cls: 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
                    icon: <Clock className="w-3 h-3" />,
                  };

              return (
                <button
                  key={block.idHorario}
                  type="button"
                  onClick={() =>
                    onSelectClassForAttendance({
                      materiaId: block.idMateria,
                      seccionId: block.idSeccion,
                      anoId: block.idAno,
                      fecha: todayDate,
                    })
                  }
                  className={`group text-left w-full p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-3 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                    isNow && !isPaused
                      ? 'bg-indigo-50/60 dark:bg-indigo-950/25 border-indigo-400 dark:border-indigo-600 shadow-sm'
                      : 'bg-slate-50/80 dark:bg-[#181818] hover:bg-white dark:hover:bg-[#1E1E22] border-slate-200/90 dark:border-[#27272A] hover:border-indigo-300 dark:hover:border-indigo-700 hover:shadow-sm'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold bg-white dark:bg-[#121212] text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-[#27272A]">
                        <Clock className="w-3 h-3 text-indigo-500" />
                        {block.horaInicio} – {block.horaFin}
                      </span>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold border ${statusBadge.cls}`}
                      >
                        {statusBadge.icon}
                        <span>{statusBadge.label}</span>
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center gap-1.5">
                        <h3 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5] group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors leading-snug">
                          {materiaNombre}
                        </h3>
                        {isNow && !isPaused && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-extrabold bg-indigo-600 text-white shrink-0">
                            <Sparkles className="w-2.5 h-2.5" />
                            Ahora
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 mt-0.5">
                        {nivelNombre} • Sección{' '}
                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">
                          {seccionNombre}
                        </span>
                      </p>
                      {isSuplente && (block.docenteTitularNombre || block.docenteNombre) && (
                        <div className="mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[10px] font-bold">
                          <UserCheck className="w-3 h-3 shrink-0" />
                          <span>
                            Supliendo a: {block.docenteTitularNombre || block.docenteNombre}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-slate-200/70 dark:border-[#27272A] text-[11px]">
                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 font-medium">
                      <BookOpen className="w-3 h-3 shrink-0" />
                      <span>{block.diaSemana}</span>
                    </span>

                    <span className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-400 group-hover:translate-x-0.5 transition-transform">
                      <span>{isPaused ? 'Consultar' : 'Pasar asistencia'}</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </button>
              );
            }
          )}
        </div>
      ) : !isPaused ? (
        <div className="p-6 rounded-2xl bg-slate-50 dark:bg-[#181818] border border-dashed border-slate-200 dark:border-[#27272A] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-bold text-slate-800 dark:text-[#F4F4F5]">
              {isSuplente
                ? `No tienes bloques horarios de suplencia programados para hoy (${todayDayName})`
                : `No tienes clases programadas para hoy (${todayDayName})`}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isSuplente
                ? totalAssignedSubjects > 0
                  ? `Tienes ${totalAssignedSubjects} suplencia(s) activa(s) asignada(s). Puedes pasar asistencia directamente seleccionando una abajo o yendo al Pase de Asistencia.`
                  : 'Aún no tienes suplencias vigentes asignadas por la coordinación o dirección.'
                : totalAssignedSubjects > 0
                ? `Tienes ${totalAssignedSubjects} materia(s) asignada(s) en tu carga académica, pero sin bloques agendados para los días ${todayDayName}.`
                : 'Aún no tienes materias asignadas en el horario escolar.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSelectClassForAttendance({ fecha: todayDate })}
              className="px-4 py-2.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <CalendarCheck className="w-4 h-4" />
              <span>Ir al Pase de Asistencia</span>
            </button>
            {onViewFullSchedule && (
              <button
                type="button"
                onClick={onViewFullSchedule}
                className="px-4 py-2.5 rounded-xl text-xs font-bold bg-white dark:bg-[#121212] hover:bg-slate-100 dark:hover:bg-[#202024] text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-[#27272A] cursor-pointer"
              >
                Ver Horario Completo
              </button>
            )}
          </div>
        </div>
      ) : null}

      {/* Lista directa de suplencias vigentes para Docente Suplente (útil si el bloque no coincide con el horario de hoy o tiene múltiples) */}
      {!loading && isSuplente && expandedSuplenciasHoy.length > 0 && (
        <div className="pt-3 border-t border-slate-200/80 dark:border-[#27272A] space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5" />
              <span>Materias por Suplencia Vigente ({expandedSuplenciasHoy.length})</span>
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {expandedSuplenciasHoy.map((entry) => (
              <button
                key={`sup-card-${entry.sup.idSuplencia}-${entry.idMateria}`}
                type="button"
                onClick={() =>
                  onSelectClassForAttendance({
                    materiaId: entry.idMateria,
                    seccionId: entry.sup.idSeccion ?? 0,
                    anoId: entry.idAno,
                    fecha: todayDate,
                  })
                }
                className="text-left p-3.5 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 hover:bg-amber-50 dark:hover:bg-amber-950/35 border border-amber-200/80 dark:border-amber-800/60 transition-colors cursor-pointer flex items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <p className="text-xs font-bold text-slate-900 dark:text-[#F4F4F5] truncate">
                      {entry.nombreMateria}
                    </p>
                    {entry.sup.alcanceCompleto && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 text-[9px] font-bold shrink-0">
                        Total
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                    {entry.nombreNivel} •{' '}
                    {entry.sup.nombreSeccion ? `Sección ${entry.sup.nombreSeccion}` : 'Todas las secciones'}
                  </p>
                  <p className="text-[10px] font-bold text-amber-800 dark:text-amber-300 truncate">
                    Titular: {entry.sup.titularNombre} {entry.sup.titularApellidos}
                    {entry.sup.motivo ? ` — ${entry.sup.motivo}` : ''}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
