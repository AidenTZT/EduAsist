import React, { useState, useEffect, useRef } from 'react';
import {
  CalendarCheck,
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  Save,
  RefreshCw,
  ArrowUpDown,
  Table,
  LayoutList,
  Layers,
  Lock,
  ShieldCheck,
  CalendarRange,
  CalendarOff,
  UserCheck,
} from 'lucide-react';
import type {
  AnoEscolar,
  Seccion,
  Materia,
  Estudiante,
  RegistroAsistencia,
  EstadoAsistencia,
  Usuario,
  DocenteMateria,
  SuplenciaDocente,
  LapsoEscolar,
  InstitutionalConfigSummary,
  RecesoInstitucional,
  VerificarDiaNoLaborableResult,
} from '../types.ts';
import {
  fetchAsistencia,
  fetchLapsoActivo,
  submitAsistenciaBatch,
  fetchConfiguracion,
  fetchRecesos,
  verificarDiaNoLaborable,
} from '../lib/api.ts';
import {
  formatCedula,
  getLocalNowTimeHHMMSS,
  getLocalTodayDateString,
  sortStudentsByCedula,
} from '../lib/utils.ts';
import { SchoolScheduleStatusBanner } from './SchoolScheduleStatusBanner.tsx';
import { QuickCardsView, type AttendanceRecordState } from './attendance/QuickCardsView.tsx';
import { FocusedStudentView } from './attendance/FocusedStudentView.tsx';
import { ReloadTableButton } from './ReloadTableButton.tsx';

type AttendanceViewMode = 'table' | 'cards' | 'focused';
const VIEW_MODE_STORAGE_KEY = 'eduasist_attendance_view_mode';

interface AttendanceManagerProps {
  anos: AnoEscolar[];
  secciones: Seccion[];
  materias: Materia[];
  docenteMaterias: DocenteMateria[];
  suplencias?: SuplenciaDocente[];
  estudiantes: Estudiante[];
  currentUser: Usuario | null;
  activeLapso?: LapsoEscolar | null;
  lapsoLoaded?: boolean;
  onOpenLapsosConfig?: () => void;
  onRefreshData: () => Promise<void> | void;
  preselectedTarget?: {
    idAno?: number;
    idSeccion?: number;
    idMateria?: number;
    fecha?: string;
    timestamp?: number;
  } | null;
}

export const AttendanceManager: React.FC<AttendanceManagerProps> = ({
  anos,
  secciones,
  materias,
  docenteMaterias,
  suplencias = [],
  estudiantes,
  currentUser,
  activeLapso: propActiveLapso,
  lapsoLoaded: propLapsoLoaded = false,
  onOpenLapsosConfig,
  onRefreshData,
  preselectedTarget,
}) => {
  const [selectedAnoId, setSelectedAnoId] = useState<number>(
    () => preselectedTarget?.idAno || anos[0]?.idAno || 1
  );
  const [selectedSeccionId, setSelectedSeccionId] = useState<number>(
    () => preselectedTarget?.idSeccion ?? 0
  );
  const [selectedMateriaId, setSelectedMateriaId] = useState<number>(
    () => preselectedTarget?.idMateria ?? 0
  );
  const [fecha, setFecha] = useState<string>(
    () => preselectedTarget?.fecha || getLocalTodayDateString()
  );

  // Modo de vista persistente en localStorage (Tarjetas en móvil por defecto, Tabla en escritorio)
  const [viewMode, setViewMode] = useState<AttendanceViewMode>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
        if (saved === 'table' || saved === 'cards' || saved === 'focused') {
          return saved;
        }
      }
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        return 'cards';
      }
    } catch {
      // Ignorar en entornos con almacenamiento restringido
    }
    return 'table';
  });
  const [focusedIndex, setFocusedIndex] = useState<number>(0);

  const handleChangeViewMode = (mode: AttendanceViewMode) => {
    setViewMode(mode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
      }
    } catch {
      // Ignorar en entornos con almacenamiento restringido
    }
  };

  // Attendance map: idEstudiante -> { estado, horaEntrada, isModified, lockedByCoordination, motivoJustificacion, numeroJustificante }
  const [attendanceMap, setAttendanceMap] = useState<Record<number, AttendanceRecordState>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [lapsos, setLapsos] = useState<LapsoEscolar[]>([]);
  const [localActiveLapso, setLocalActiveLapso] = useState<LapsoEscolar | null>(null);
  const [localLapsoLoaded, setLocalLapsoLoaded] = useState<boolean>(false);
  const [instConfig, setInstConfig] = useState<InstitutionalConfigSummary | null>(null);
  const [recesos, setRecesos] = useState<RecesoInstitucional[]>([]);
  const [nonWorkingDay, setNonWorkingDay] = useState<VerificarDiaNoLaborableResult | null>(null);

  useEffect(() => {
    if (!currentUser) return;
    fetchLapsoActivo()
      .then((res) => {
        setLocalActiveLapso(res.lapsoActivo);
        setLapsos(res.lapsos || []);
        setLocalLapsoLoaded(true);
      })
      .catch(() => {
        setLocalLapsoLoaded(true);
      });
    Promise.all([fetchConfiguracion(), fetchRecesos(true)])
      .then(([cfg, rec]) => {
        setInstConfig(cfg);
        setRecesos(rec);
      })
      .catch(() => {});
  }, [currentUser?.id]);

  const effectiveActiveLapso = propLapsoLoaded ? propActiveLapso ?? null : localActiveLapso;
  const effectiveLapsoLoaded = Boolean(propLapsoLoaded || localLapsoLoaded);
  const isVacationNoLapso = effectiveLapsoLoaded && !effectiveActiveLapso;

  useEffect(() => {
    if (!currentUser || !fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      setNonWorkingDay(null);
      return;
    }
    let mounted = true;
    verificarDiaNoLaborable(fecha)
      .then((res) => {
        if (mounted) setNonWorkingDay(res);
      })
      .catch(() => {
        if (mounted) setNonWorkingDay(null);
      });
    return () => {
      mounted = false;
    };
  }, [fecha, currentUser?.id]);

  const isNonWorkingDay = Boolean(nonWorkingDay?.esNoLaborable);
  const isAttendanceLocked = isNonWorkingDay || isVacationNoLapso;

  const detectedFechaLapso =
    lapsos.find((l) => fecha >= l.fechaInicio && fecha <= l.fechaFin) || effectiveActiveLapso;

  // RBAC: Acceso permitido a Docente, Docente Suplente, Coordinador Seccional, Coordinador y Director
  const canTakeAttendance =
    currentUser?.rol === 'director' ||
    currentUser?.rol === 'coordinador' ||
    currentUser?.rol === 'coordinador_seccional' ||
    currentUser?.rol === 'docente' ||
    currentUser?.rol === 'docente_suplente';
  const isDocenteTitular = currentUser?.rol === 'docente';
  const isDocenteSuplente = currentUser?.rol === 'docente_suplente';
  const isDocente = isDocenteTitular || isDocenteSuplente;
  const isCoordinadorSeccional = currentUser?.rol === 'coordinador_seccional';
  const isDirectorOrCoord =
    currentUser?.rol === 'director' ||
    currentUser?.rol === 'coordinador' ||
    isCoordinadorSeccional;

  const activeSuplenciasOnDate = React.useMemo(
    () =>
      isDocenteSuplente
        ? suplencias.filter((s) => {
            if (s.idSuplente !== currentUser?.id || !s.activo) return false;
            if (s.fechaInicio && fecha < s.fechaInicio) return false;
            if (s.fechaFin && fecha > s.fechaFin) return false;
            return true;
          })
        : [],
    [isDocenteSuplente, suplencias, currentUser?.id, fecha]
  );

  const expandedSuplenciasOnDate = React.useMemo(() => {
    if (!isDocenteSuplente) return [];
    const entries: Array<{ sup: SuplenciaDocente; idMateria: number; idAno: number }> = [];
    const secById = new Map(secciones.map((s) => [s.idSeccion, s]));
    const matById = new Map(materias.map((m) => [m.idMateria, m]));

    for (const sup of activeSuplenciasOnDate) {
      const seccionObj = sup.idSeccion != null ? secById.get(sup.idSeccion) : undefined;
      if (sup.alcanceCompleto || sup.idMateria == null) {
        const summary =
          sup.materiasTitularResumen && sup.materiasTitularResumen.length > 0
            ? sup.materiasTitularResumen
            : docenteMaterias
                .filter((dm) => dm.idUsuario === sup.idDocenteTitular)
                .map((dm) => {
                  const m = matById.get(dm.idMateria);
                  return {
                    idMateria: dm.idMateria,
                    idAno: dm.idAno ?? m?.idAno ?? 0,
                  };
                });
        for (const item of summary) {
          if (!item.idMateria || !item.idAno) continue;
          if (seccionObj && item.idAno !== seccionObj.idAno) continue;
          entries.push({ sup, idMateria: item.idMateria, idAno: item.idAno });
        }
      } else {
        const m = matById.get(sup.idMateria);
        const aId = sup.idAno ?? m?.idAno ?? 0;
        if (aId) {
          entries.push({ sup, idMateria: sup.idMateria, idAno: aId });
        }
      }
    }
    return entries;
  }, [isDocenteSuplente, activeSuplenciasOnDate, secciones, materias, docenteMaterias]);

  const assignedMateriaIds = React.useMemo(
    () =>
      isDocenteTitular
        ? docenteMaterias.filter((dm) => dm.idUsuario === currentUser?.id).map((dm) => dm.idMateria)
        : isDocenteSuplente
        ? Array.from(new Set(expandedSuplenciasOnDate.map((e) => e.idMateria)))
        : null,
    [isDocenteTitular, isDocenteSuplente, docenteMaterias, currentUser?.id, expandedSuplenciasOnDate]
  );

  const availableAnos = React.useMemo(() => {
    if (isDocenteSuplente) {
      const supAnoIds = new Set(expandedSuplenciasOnDate.map((e) => e.idAno));
      return anos.filter((a) => supAnoIds.has(a.idAno));
    }
    if (isDocenteTitular) {
      if (Array.isArray(currentUser?.anosAsignados) && currentUser.anosAsignados.length > 0) {
        const explicitAllowed = new Set(currentUser.anosAsignados);
        return anos.filter((a) => explicitAllowed.has(a.idAno));
      }
      const assignedMatSet = new Set(assignedMateriaIds || []);
      const allowedMatAnos = new Set(
        materias.filter((m) => assignedMatSet.has(m.idMateria)).map((m) => m.idAno)
      );
      return anos.filter((a) => allowedMatAnos.has(a.idAno));
    }
    if (isCoordinadorSeccional && Array.isArray(currentUser?.anosAsignados)) {
      const allowed = new Set(currentUser.anosAsignados);
      return anos.filter((a) => allowed.has(a.idAno));
    }
    return anos;
  }, [
    anos,
    isDocenteSuplente,
    isDocenteTitular,
    expandedSuplenciasOnDate,
    assignedMateriaIds,
    materias,
    isCoordinadorSeccional,
    currentUser?.anosAsignados,
  ]);

  // Sincronizar año por defecto cuando el catálogo cargue desde el backend
  useEffect(() => {
    if (availableAnos.length === 0) {
      if (selectedAnoId !== 0) setSelectedAnoId(0);
      return;
    }
    if (!availableAnos.some((a) => a.idAno === selectedAnoId)) {
      setSelectedAnoId(availableAnos[0].idAno);
      return;
    }
    if (isDocente && assignedMateriaIds && assignedMateriaIds.length > 0 && !preselectedTarget?.idAno) {
      const hasMatInCurrent = materias.some(
        (m) => m.idAno === selectedAnoId && assignedMateriaIds.includes(m.idMateria)
      );
      if (!hasMatInCurrent) {
        const firstMatchingMat = materias.find(
          (m) =>
            assignedMateriaIds.includes(m.idMateria) &&
            availableAnos.some((a) => a.idAno === m.idAno)
        );
        if (firstMatchingMat) {
          setSelectedAnoId(firstMatchingMat.idAno);
        }
      }
    }
  }, [availableAnos, selectedAnoId, isDocente, assignedMateriaIds, materias, preselectedTarget]);

  // Aplicar preselección directa desde "Mis Materias de Hoy" o "Horarios & En Clase Ahora"
  useEffect(() => {
    if (!preselectedTarget) return;
    if (preselectedTarget.idAno) {
      setSelectedAnoId(preselectedTarget.idAno);
    }
    if (preselectedTarget.idSeccion !== undefined) {
      setSelectedSeccionId(preselectedTarget.idSeccion);
    }
    if (preselectedTarget.idMateria) {
      setSelectedMateriaId(preselectedTarget.idMateria);
    }
    if (preselectedTarget.fecha) {
      setFecha(preselectedTarget.fecha);
    }
  }, [preselectedTarget]);

  // Filter materias by selected year AND RBAC restrictions
  const filteredMaterias = React.useMemo(() => {
    return materias.filter((m) => {
      const matchesYear = m.idAno === selectedAnoId;
      const isAssigned = !assignedMateriaIds || assignedMateriaIds.includes(m.idMateria);
      return matchesYear && isAssigned;
    });
  }, [materias, selectedAnoId, assignedMateriaIds]);

  // Filter secciones by selected year (and suplencia section scope when applicable)
  const matchingSuplenciasForSelection = React.useMemo(
    () =>
      isDocenteSuplente
        ? expandedSuplenciasOnDate
            .filter(
              (e) =>
                e.idAno === selectedAnoId &&
                (!selectedMateriaId || e.idMateria === selectedMateriaId)
            )
            .map((e) => e.sup)
        : [],
    [isDocenteSuplente, expandedSuplenciasOnDate, selectedAnoId, selectedMateriaId]
  );

  const suplenteAllowsAllSections =
    !isDocenteSuplente || matchingSuplenciasForSelection.some((s) => s.idSeccion == null);

  const filteredSecciones = React.useMemo(() => {
    return secciones.filter((s) => {
      if (s.idAno !== selectedAnoId) return false;
      if (!isDocenteSuplente || suplenteAllowsAllSections) return true;
      return matchingSuplenciasForSelection.some((sup) => sup.idSeccion === s.idSeccion);
    });
  }, [secciones, selectedAnoId, isDocenteSuplente, suplenteAllowsAllSections, matchingSuplenciasForSelection]);

  // Default selections
  useEffect(() => {
    if (filteredSecciones.length > 0) {
      const exists = filteredSecciones.some((s) => s.idSeccion === selectedSeccionId);
      if (!exists && (selectedSeccionId !== 0 || !suplenteAllowsAllSections)) {
        setSelectedSeccionId(filteredSecciones[0].idSeccion);
      }
    } else if (selectedSeccionId !== 0) {
      setSelectedSeccionId(0);
    }
  }, [selectedAnoId, filteredSecciones, suplenteAllowsAllSections, selectedSeccionId]);

  useEffect(() => {
    if (filteredMaterias.length > 0) {
      const exists = filteredMaterias.some((m) => m.idMateria === selectedMateriaId);
      if (!exists) {
        setSelectedMateriaId(filteredMaterias[0].idMateria);
      }
    } else if (selectedMateriaId !== 0) {
      setSelectedMateriaId(0);
    }
  }, [selectedAnoId, filteredMaterias, selectedMateriaId]);

  const currentActiveSuplencia = isDocenteSuplente
    ? expandedSuplenciasOnDate.find(
        (e) =>
          e.idMateria === selectedMateriaId &&
          e.idAno === selectedAnoId &&
          (e.sup.idSeccion == null || selectedSeccionId === 0 || e.sup.idSeccion === selectedSeccionId)
      )?.sup ||
      expandedSuplenciasOnDate.find((e) => e.idMateria === selectedMateriaId)?.sup ||
      null
    : null;

  // Filter active students by selected year AND section, sorted strictly by numeric Cédula
  const allowedSeccionIdSet =
    isDocenteSuplente && !suplenteAllowsAllSections
      ? new Set(filteredSecciones.map((s) => s.idSeccion))
      : null;

  const filteredStudents = estudiantes.filter((e) => {
    if (e.estadoAcademico === 'EGRESADO' || e.estadoAcademico === 'RETIRADO') return false;
    if (isDocente && !selectedMateriaId) return false;
    if (isDocenteSuplente && activeSuplenciasOnDate.length === 0) return false;
    const matchesAno = e.idAnoActual === selectedAnoId;
    const matchesSeccion =
      selectedSeccionId === 0
        ? !allowedSeccionIdSet || (e.idSeccion != null && allowedSeccionIdSet.has(e.idSeccion))
        : e.idSeccion === selectedSeccionId;
    return matchesAno && matchesSeccion;
  });

  const sortedStudents = sortStudentsByCedula(filteredStudents);

  const [reloadTick, setReloadTick] = useState<number>(0);
  const [reloadingTable, setReloadingTable] = useState<boolean>(false);
  const preserveStatusAfterReloadRef = useRef<boolean>(false);
  const attendanceSeqRef = useRef<number>(0);
  const lastContextKeyRef = useRef<string>('');

  // Load existing attendance
  useEffect(() => {
    if (!selectedMateriaId || !fecha || !currentUser) return;

    let isMounted = true;
    const seq = ++attendanceSeqRef.current;
    const contextKey = `${selectedAnoId}-${selectedSeccionId}-${selectedMateriaId}-${fecha}-${reloadTick}`;
    const isSameContext = lastContextKeyRef.current === contextKey;

    const loadDayAttendance = async () => {
      if (!currentUser) return;
      setLoading(true);
      if (preserveStatusAfterReloadRef.current) {
        preserveStatusAfterReloadRef.current = false;
      } else {
        setStatusMessage(null);
      }
      try {
        const records: RegistroAsistencia[] = await fetchAsistencia({
          idMateria: selectedMateriaId,
          fecha,
          idSeccion: selectedSeccionId || undefined,
        });

        if (!isMounted || seq !== attendanceSeqRef.current) return;

        const nowTime = getLocalNowTimeHHMMSS();

        setAttendanceMap((prev) => {
          const newMap: Record<
            number,
            {
              estado: EstadoAsistencia;
              horaEntrada: string;
              isModified: boolean;
              lockedByCoordination?: boolean;
              motivoJustificacion?: string | null;
              numeroJustificante?: string | null;
            }
          > = {};

          sortedStudents.forEach((student) => {
            if (isSameContext && prev[student.idEstudiante]?.isModified) {
              newMap[student.idEstudiante] = prev[student.idEstudiante];
              return;
            }
            const found = records.find((r) => r.idEstudiante === student.idEstudiante);
            if (found) {
              const hasCoordinationLockRole =
                found.modificadoPorRol === 'director' ||
                found.modificadoPorRol === 'coordinador' ||
                found.modificadoPorRol === 'coordinador_seccional';
              const isCoordinatedLeave =
                found.estado === 'Reposo Médico' ||
                (found.estado === 'Justificado' &&
                  (hasCoordinationLockRole ||
                    Boolean(found.numeroJustificante) ||
                    Boolean(found.fechaRecepcionDocumento) ||
                    Boolean(found.motivoJustificacion)));
              newMap[student.idEstudiante] = {
                estado: found.estado,
                horaEntrada: found.horaEntrada,
                isModified: false,
                lockedByCoordination: isDocente && isCoordinatedLeave,
                motivoJustificacion: found.motivoJustificacion ?? null,
                numeroJustificante: found.numeroJustificante ?? null,
              };
            } else {
              newMap[student.idEstudiante] = {
                estado: 'Presente',
                horaEntrada: nowTime,
                isModified: false,
                lockedByCoordination: false,
              };
            }
          });

          return newMap;
        });
        lastContextKeyRef.current = contextKey;
      } catch (err: any) {
        if (!isMounted || seq !== attendanceSeqRef.current) return;
        if (err?.message?.includes('Acceso no autenticado') || !currentUser) {
          return;
        }
        console.error('Error fetching attendance records:', err);
        setStatusMessage({
          type: 'error',
          text:
            err?.message ||
            'No se pudo recargar la asistencia desde el servidor. Se conservan los datos mostrados.',
        });
      } finally {
        if (isMounted && seq === attendanceSeqRef.current) {
          setLoading(false);
        }
      }
    };

    loadDayAttendance();

    return () => {
      isMounted = false;
    };
  }, [selectedMateriaId, selectedSeccionId, fecha, selectedAnoId, estudiantes, currentUser, reloadTick]);

  const handleReloadAttendance = async () => {
    setReloadingTable(true);
    setStatusMessage(null);
    try {
      const promises: Array<Promise<any>> = [
        Promise.resolve(onRefreshData()),
        fetchLapsoActivo()
          .then((res) => {
            setLocalActiveLapso(res.lapsoActivo);
            setLapsos(res.lapsos || []);
            setLocalLapsoLoaded(true);
          })
          .catch(() => {}),
      ];
      if (fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
        promises.push(
          verificarDiaNoLaborable(fecha)
            .then((res) => setNonWorkingDay(res))
            .catch(() => {})
        );
      }
      if (selectedMateriaId && fecha && currentUser) {
        const seq = ++attendanceSeqRef.current;
        promises.push(
          fetchAsistencia({
            idMateria: selectedMateriaId,
            fecha,
            idSeccion: selectedSeccionId || undefined,
          }).then((records) => {
            if (seq !== attendanceSeqRef.current) return;
            const nowTime = getLocalNowTimeHHMMSS();
            const newMap: Record<number, AttendanceRecordState> = {};
            sortedStudents.forEach((student) => {
              const found = records.find((r) => r.idEstudiante === student.idEstudiante);
              if (found) {
                const hasCoordinationLockRole =
                  found.modificadoPorRol === 'director' ||
                  found.modificadoPorRol === 'coordinador' ||
                  found.modificadoPorRol === 'coordinador_seccional';
                const isCoordinatedLeave =
                  found.estado === 'Reposo Médico' ||
                  (found.estado === 'Justificado' &&
                    (hasCoordinationLockRole ||
                      Boolean(found.numeroJustificante) ||
                      Boolean(found.fechaRecepcionDocumento) ||
                      Boolean(found.motivoJustificacion)));
                newMap[student.idEstudiante] = {
                  estado: found.estado,
                  horaEntrada: found.horaEntrada,
                  isModified: false,
                  lockedByCoordination: isDocente && isCoordinatedLeave,
                  motivoJustificacion: found.motivoJustificacion ?? null,
                  numeroJustificante: found.numeroJustificante ?? null,
                };
              } else {
                newMap[student.idEstudiante] = {
                  estado: 'Presente',
                  horaEntrada: nowTime,
                  isModified: false,
                  lockedByCoordination: false,
                };
              }
            });
            setAttendanceMap(newMap);
          })
        );
      }
      await Promise.all(promises);
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'No se pudo recargar la tabla de asistencia desde el servidor.',
      });
    } finally {
      setReloadingTable(false);
    }
  };

  useEffect(() => {
    setFocusedIndex(0);
  }, [selectedAnoId, selectedSeccionId, selectedMateriaId, fecha]);

  useEffect(() => {
    if (sortedStudents.length > 0 && focusedIndex >= sortedStudents.length) {
      setFocusedIndex(sortedStudents.length - 1);
    }
  }, [sortedStudents.length, focusedIndex]);

  const handleStatusChange = (idEstudiante: number, estado: EstadoAsistencia) => {
    if (isAttendanceLocked) return;
    if (attendanceMap[idEstudiante]?.lockedByCoordination) {
      return;
    }
    if (isDocente && estado === 'Reposo Médico') {
      return;
    }
    const isPastDate = fecha < getLocalTodayDateString();
    const nowTime = getLocalNowTimeHHMMSS();
    setAttendanceMap((prev) => {
      const existingHora = prev[idEstudiante]?.horaEntrada;
      return {
        ...prev,
        [idEstudiante]: {
          ...prev[idEstudiante],
          estado,
          horaEntrada: isPastDate && existingHora ? existingHora : nowTime,
          isModified: true,
        },
      };
    });
  };

  const handleCycleStatus = (idEstudiante: number) => {
    if (isAttendanceLocked) return;
    const current = attendanceMap[idEstudiante];
    if (current?.lockedByCoordination) {
      return;
    }
    const cycleOrder: EstadoAsistencia[] = ['Presente', 'Ausente', 'Tarde', 'Justificado'];
    const currentEstado = current?.estado || 'Presente';
    const currentIdx = cycleOrder.indexOf(currentEstado);
    const nextEstado = cycleOrder[(currentIdx + 1) % cycleOrder.length];
    handleStatusChange(idEstudiante, nextEstado);
  };

  const handleMarkAll = (estado: EstadoAsistencia) => {
    if (isAttendanceLocked) return;
    if (isDocente && estado === 'Reposo Médico') {
      return;
    }
    const isPastDate = fecha < getLocalTodayDateString();
    const nowTime = getLocalNowTimeHHMMSS();
    const updated = { ...attendanceMap };
    sortedStudents.forEach((s) => {
      if (updated[s.idEstudiante]?.lockedByCoordination) {
        return;
      }
      const existingHora = updated[s.idEstudiante]?.horaEntrada;
      updated[s.idEstudiante] = {
        ...updated[s.idEstudiante],
        estado,
        horaEntrada: isPastDate && existingHora ? existingHora : nowTime,
        isModified: true,
      };
    });
    setAttendanceMap(updated);
  };

  const handleSaveAttendance = async () => {
    if (loading || saving) return;
    if (isVacationNoLapso) {
      setStatusMessage({
        type: 'error',
        text: 'Período de vacaciones o receso escolar: no hay un lapso escolar activo para registrar asistencia.',
      });
      return;
    }
    if (isNonWorkingDay) {
      setStatusMessage({
        type: 'error',
        text: `Sin actividades escolares: ${nonWorkingDay?.motivo || 'Día no laborable'}`,
      });
      return;
    }
    if (!selectedMateriaId) {
      setStatusMessage({ type: 'error', text: 'Seleccione una materia válida' });
      return;
    }
    if (sortedStudents.length === 0) {
      setStatusMessage({ type: 'error', text: 'No hay estudiantes en el grupo seleccionado' });
      return;
    }

    setSaving(true);
    setStatusMessage(null);

    try {
      const recordsToSubmit = sortedStudents.map((s) => {
        const item = attendanceMap[s.idEstudiante] || {
          estado: 'Presente' as EstadoAsistencia,
          horaEntrada: getLocalNowTimeHHMMSS(),
        };
        return {
          idEstudiante: s.idEstudiante,
          estado: item.estado,
          horaEntrada: item.horaEntrada,
        };
      });

      const res = await submitAsistenciaBatch(selectedMateriaId, fecha, recordsToSubmit);
      const updatedCount = res.updatedCount ?? res.count;
      const skippedCount = res.skippedCount ?? 0;
      const skippedNames = (res.skippedStudents || [])
        .map((st) => `${st.nombreCompleto} (${st.estadoActual})`)
        .join(', ');

      setStatusMessage({
        type: 'success',
        text:
          skippedCount > 0
            ? `Asistencia asentada (${updatedCount} actualizado(s)). Se preservaron ${skippedCount} registro(s) bloqueado(s) por Coordinación: ${skippedNames}.`
            : `¡Asistencia asentada exitosamente en la base de datos institucional! (${updatedCount} estudiantes registrados)`,
      });

      preserveStatusAfterReloadRef.current = true;
      setReloadTick((t) => t + 1);
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err.message || 'Error al guardar la asistencia en la base de datos.',
      });
    } finally {
      setSaving(false);
    }
  };

  const counts = sortedStudents.reduce(
    (acc, st) => {
      const stEstado = attendanceMap[st.idEstudiante]?.estado || 'Presente';
      if (stEstado === 'Presente') acc.presentes += 1;
      else if (stEstado === 'Tarde') acc.tardes += 1;
      else if (stEstado === 'Ausente') acc.ausentes += 1;
      else if (stEstado === 'Justificado' || stEstado === 'Reposo Médico') acc.justificados += 1;
      return acc;
    },
    {
      total: sortedStudents.length,
      presentes: 0,
      tardes: 0,
      ausentes: 0,
      justificados: 0,
    }
  );

  if (!canTakeAttendance) {
    return (
      <div className="bg-white dark:bg-[#121212] rounded-3xl p-8 border border-rose-200 dark:border-rose-900/60 shadow-xl max-w-xl mx-auto my-8 text-center">
        <Lock className="w-10 h-10 text-rose-500 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-slate-900 dark:text-[#F4F4F5] mb-1">
          Acceso Restringido al Pase de Asistencia
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Esta vista está disponible únicamente para los roles Docente, Coordinador y Director.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Filter and Controls */}
      <div className="bg-white dark:bg-[#121212] p-5 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 rounded-xl">
              <CalendarCheck className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-[#F4F4F5]">Pase de Asistencia en Aula</h2>
                {isDocenteSuplente ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 flex items-center gap-1">
                    <UserCheck className="w-3 h-3" />
                    Suplencias asignadas
                  </span>
                ) : isDocente ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
                    <Lock className="w-3 h-3" />
                    Materias asignadas
                  </span>
                ) : (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3" />
                    {currentUser?.rol === 'director'
                      ? 'Dirección — Acceso Total'
                      : isCoordinadorSeccional
                      ? 'Coordinación Seccional — Años Asignados'
                      : 'Coordinación — Acceso Total'}
                  </span>
                )}
                {isVacationNoLapso ? (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 flex items-center gap-1">
                    <CalendarOff className="w-3 h-3" />
                    Sin lapso activo (Vacaciones / Receso)
                  </span>
                ) : (
                  detectedFechaLapso && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 flex items-center gap-1">
                      <CalendarRange className="w-3 h-3" />
                      {detectedFechaLapso.nombre}
                      {detectedFechaLapso.activo ? ' • Actual' : ''}
                    </span>
                  )
                )}
                <SchoolScheduleStatusBanner
                  variant="pill"
                  horaRecesoInicio={instConfig?.horaRecesoInicio}
                  horaRecesoFin={instConfig?.horaRecesoFin}
                  horaSalida={instConfig?.horaSalida}
                  recesos={recesos}
                />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Captura de hora oficial en tiempo real con optimización ergonómica táctil
              </p>
            </div>
          </div>

          {/* Quick Mark Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <ReloadTableButton
              onReload={handleReloadAttendance}
              loading={loading || reloadingTable}
            />
            <button
              type="button"
              onClick={() => handleMarkAll('Presente')}
              disabled={isAttendanceLocked}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 border border-emerald-200 dark:border-emerald-800 transition-colors flex items-center space-x-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Todos Presentes</span>
            </button>
            <button
              type="button"
              onClick={() => handleMarkAll('Ausente')}
              disabled={isAttendanceLocked}
              className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 border border-rose-200 dark:border-rose-800 transition-colors flex items-center space-x-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>Todos Ausentes</span>
            </button>
          </div>
        </div>

        {/* Filters (Grid 4 columns) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-5 pt-4 border-t border-slate-100 dark:border-[#27272A]">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Año Escolar
            </label>
            <select
              value={selectedAnoId}
              onChange={(e) => setSelectedAnoId(Number(e.target.value))}
              className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              {availableAnos.length === 0 ? (
                <option value={0}>Sin años escolares habilitados</option>
              ) : (
                availableAnos.map((ano) => (
                  <option key={ano.idAno} value={ano.idAno}>
                    {ano.nombreNivel}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Sección
            </label>
            <select
              value={selectedSeccionId}
              onChange={(e) => setSelectedSeccionId(Number(e.target.value))}
              className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              {suplenteAllowsAllSections && <option value={0}>Todas las Secciones</option>}
              {filteredSecciones.map((sec) => (
                <option key={sec.idSeccion} value={sec.idSeccion}>
                  Sección {sec.nombreSeccion}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Materia / Asignatura
            </label>
            <select
              value={selectedMateriaId}
              onChange={(e) => setSelectedMateriaId(Number(e.target.value))}
              className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            >
              {filteredMaterias.length === 0 ? (
                <option value={0}>
                  {isDocenteSuplente
                    ? 'Sin suplencias vigentes para este año/fecha'
                    : isDocente
                    ? 'Sin materias asignadas para este año'
                    : 'Sin materias registradas'}
                </option>
              ) : (
                filteredMaterias.map((m) => (
                  <option key={m.idMateria} value={m.idMateria}>
                    {m.nombreMateria}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Fecha de Asistencia
            </label>
            <input
              type="date"
              value={fecha}
              onChange={(e) => setFecha(e.target.value)}
              className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-800 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            />
          </div>
        </div>
      </div>

      {/* Summary KPI Badges */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        <div className="bg-white dark:bg-[#121212] p-3 rounded-xl border border-slate-200 dark:border-[#27272A]">
          <p className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">Estudiantes</p>
          <p className="text-xl font-extrabold text-slate-800 dark:text-[#F4F4F5] mt-0.5">{counts.total}</p>
        </div>
        <div className="bg-emerald-50/70 dark:bg-emerald-950/30 p-3 rounded-xl border border-emerald-200/80 dark:border-emerald-800/60">
          <p className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider">Presentes</p>
          <p className="text-xl font-extrabold text-emerald-800 dark:text-emerald-200 mt-0.5">{counts.presentes}</p>
        </div>
        <div className="bg-amber-50/70 dark:bg-amber-950/30 p-3 rounded-xl border border-amber-200/80 dark:border-amber-800/60">
          <p className="text-[10px] font-semibold text-amber-700 dark:text-amber-300 uppercase tracking-wider">Tardanzas</p>
          <p className="text-xl font-extrabold text-amber-800 dark:text-amber-200 mt-0.5">{counts.tardes}</p>
        </div>
        <div className="bg-rose-50/70 dark:bg-rose-950/30 p-3 rounded-xl border border-rose-200/80 dark:border-rose-800/60">
          <p className="text-[10px] font-semibold text-rose-700 dark:text-rose-300 uppercase tracking-wider">Ausentes</p>
          <p className="text-xl font-extrabold text-rose-800 dark:text-rose-200 mt-0.5">{counts.ausentes}</p>
        </div>
        <div className="bg-sky-50/70 dark:bg-sky-950/30 p-3 rounded-xl border border-sky-200/80 dark:border-sky-800/60">
          <p className="text-[10px] font-semibold text-sky-700 dark:text-sky-300 uppercase tracking-wider">Justif. / Reposos</p>
          <p className="text-xl font-extrabold text-sky-800 dark:text-sky-200 mt-0.5">{counts.justificados}</p>
        </div>
      </div>

      {isDocenteSuplente && currentActiveSuplencia && (
        <div className="p-3.5 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <UserCheck className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
          <div>
            <p className="font-bold">
              Suplencia activa en reemplazo de: {currentActiveSuplencia.titularNombre}{' '}
              {currentActiveSuplencia.titularApellidos}
              {currentActiveSuplencia.alcanceCompleto && (
                <span className="ml-2 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 text-[10px] font-bold">
                  Suplencia total al titular
                </span>
              )}
            </p>
            <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90 mt-0.5">
              Materia:{' '}
              <strong>
                {materias.find((m) => m.idMateria === selectedMateriaId)?.nombreMateria ||
                  currentActiveSuplencia.nombreMateria}
              </strong>{' '}
              (
              {anos.find((a) => a.idAno === selectedAnoId)?.nombreNivel ||
                currentActiveSuplencia.nombreNivel ||
                'Año Escolar'}
              {currentActiveSuplencia.nombreSeccion
                ? ` • Sección ${currentActiveSuplencia.nombreSeccion}`
                : ' • Todas las secciones'}
              ){currentActiveSuplencia.motivo ? ` — Motivo: ${currentActiveSuplencia.motivo}` : ''}.
              La auditoría registrará este pase de lista bajo su nombre y el docente titular sustituido.
            </p>
          </div>
        </div>
      )}

      {isDocente ? (
        <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 text-xs text-indigo-800 dark:text-indigo-200 flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
          <span>
            El pase de lista {isDocenteSuplente ? 'del docente suplente' : 'docente'} permite registrar{' '}
            <strong>Presente, Tarde, Ausente o Justificado</strong>. Los <strong>Reposos Médicos</strong> y justificantes con soporte formal validados por Coordinación o Dirección permanecen protegidos.
          </span>
        </div>
      ) : (
        isDirectorOrCoord && (
          <div className="p-3 rounded-xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200/80 dark:border-purple-800/60 text-xs text-purple-900 dark:text-purple-200 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 text-purple-600 dark:text-purple-400" />
            <span>
              <strong>
                Modo{' '}
                {currentUser?.rol === 'director'
                  ? 'Director'
                  : isCoordinadorSeccional
                  ? 'Coordinador Seccional'
                  : 'Coordinador'}
                :
              </strong>{' '}
              Puede registrar asistencia regular (<strong>Presente, Tarde, Ausente</strong>) o validar estados{' '}
              <strong>Justificado</strong>{' '}
              {isCoordinadorSeccional
                ? 'en los años escolares asignados a su coordinación seccional'
                : 'en cualquier año, sección y materia'}
              . Para adjuntar soportes detallados de <em>Reposo Médico</em>, utilice el módulo de{' '}
              <strong>Asistencia General &amp; Auditoría</strong>.
            </span>
          </div>
        )
      )}

      {/* Consolidated Vacation / Non-working day Lock Banner */}
      {(isVacationNoLapso || isNonWorkingDay) && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 shrink-0">
              <CalendarOff className="w-5 h-5" />
            </div>
            <div className="space-y-0.5">
              <p className="text-sm font-bold">
                {isVacationNoLapso
                  ? 'Período de vacaciones o receso escolar: sin lapso escolar activo'
                  : `Sin actividades escolares: ${nonWorkingDay?.motivo || 'Día no laborable'}`}
              </p>
              <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                {isVacationNoLapso ? (
                  <>
                    No se puede registrar asistencia ni emitir notificaciones a representantes hasta activar el próximo lapso o año escolar.
                    {isNonWorkingDay ? ` Además, la fecha (${fecha}) figura como: ${nonWorkingDay?.motivo || 'Día no laborable'}.` : ''}
                  </>
                ) : (
                  `El pase de asistencia y las alertas automáticas permanecen deshabilitados para la fecha seleccionada (${fecha}). Seleccione un día hábil para registrar asistencia.`
                )}
              </p>
            </div>
          </div>
          {isVacationNoLapso && onOpenLapsosConfig && (
            <button
              type="button"
              onClick={onOpenLapsosConfig}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shrink-0 self-start sm:self-center cursor-pointer transition-colors"
            >
              Configurar Lapsos
            </button>
          )}
        </div>
      )}

      {/* Status Alert Banner */}
      {statusMessage && (
        <div
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center space-x-2.5 border ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300'
          }`}
        >
          {statusMessage.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      {/* Main Content Area: Tactile Cards (Mobile-first) vs Table (Desktop) */}
      {loading && Object.keys(attendanceMap).length === 0 ? (
        <div className="bg-white dark:bg-[#121212] rounded-2xl p-12 text-center border border-slate-200 dark:border-[#27272A]">
          <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-600 dark:text-indigo-400" />
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Consultando asistencia en la base de datos institucional...
          </p>
        </div>
      ) : sortedStudents.length === 0 ? (
        <div className="bg-white dark:bg-[#121212] rounded-2xl p-12 text-center border border-slate-200 dark:border-[#27272A]">
          <AlertCircle className="w-8 h-8 text-slate-400 mx-auto mb-2" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            No hay estudiantes en esta selección
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Verifique los filtros de año o asigne estudiantes a la sección correspondiente.
          </p>
        </div>
      ) : (
        /* RESPONSIVE ATTENDANCE CONTAINER: CARDS ALWAYS ON MOBILE (< md), CARDS/TABLE ON DESKTOP (>= md) */
        <div className="space-y-4">
          {/* Cabecera del listado de estudiantes + Selector Segmented Control de Modo de Vista */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-[#121212] p-3.5 rounded-2xl border border-slate-200 dark:border-[#27272A]">
            <div className="flex items-center justify-between sm:justify-start gap-2 text-xs font-bold text-slate-600 dark:text-zinc-300">
              <span className="flex items-center gap-1.5">
                <ArrowUpDown className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>Nómina por Cédula</span>
              </span>
              <span aria-hidden="true" className="text-slate-300 dark:text-zinc-700">·</span>
              <span className="font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                {sortedStudents.length} estudiantes
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2">
              <ReloadTableButton
                onReload={handleReloadAttendance}
                loading={loading || reloadingTable}
              />
              {/* Conmutador Segmentado (Segmented Control) accesible en móvil, tablet y escritorio */}
              <div
                role="tablist"
                aria-label="Modo de vista del pase de asistencia"
                className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#000000] border border-slate-200 dark:border-[#27272A]"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'table'}
                  onClick={() => handleChangeViewMode('table')}
                  className={`min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                    viewMode === 'table'
                      ? 'bg-white dark:bg-[#181818] text-indigo-700 dark:text-indigo-300 shadow-xs border border-slate-200/80 dark:border-[#27272A]'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent'
                  }`}
                >
                  <Table className="w-3.5 h-3.5 shrink-0" />
                  <span>Tabla</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'cards'}
                  onClick={() => handleChangeViewMode('cards')}
                  className={`min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                    viewMode === 'cards'
                      ? 'bg-white dark:bg-[#181818] text-indigo-700 dark:text-indigo-300 shadow-xs border border-slate-200/80 dark:border-[#27272A]'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent'
                  }`}
                >
                  <LayoutList className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">Tarjetas</span>
                  <span className="hidden sm:inline">Tarjetas Rápidas</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'focused'}
                  onClick={() => handleChangeViewMode('focused')}
                  className={`min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                    viewMode === 'focused'
                      ? 'bg-white dark:bg-[#181818] text-indigo-700 dark:text-indigo-300 shadow-xs border border-slate-200/80 dark:border-[#27272A]'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">1 a 1</span>
                  <span className="hidden sm:inline">Enfocada (1 a 1)</span>
                </button>
              </div>
            </div>
          </div>

          <div className={isAttendanceLocked ? 'pointer-events-none opacity-55 select-none space-y-4' : 'space-y-4'}>
          {/* 1. VISTA TARJETAS RÁPIDAS (Tap-to-Cycle anti-aglomeración) */}
          {viewMode === 'cards' && (
            <QuickCardsView
              students={sortedStudents}
              attendanceMap={attendanceMap}
              isDocente={isDocente}
              onCycleStatus={handleCycleStatus}
            />
          )}

          {/* 2. VISTA ENFOCADA (1 A 1 - Carrusel paso a paso) */}
          {viewMode === 'focused' && (
            <FocusedStudentView
              students={sortedStudents}
              attendanceMap={attendanceMap}
              isDocente={isDocente}
              currentIndex={focusedIndex}
              onIndexChange={setFocusedIndex}
              onSelectStatus={handleStatusChange}
            />
          )}

          {/* 3. VISTA TABLA (Predeterminada, conserva exactamente el diseño original) */}
          {viewMode === 'table' && (
            <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#27272A] text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider bg-slate-50/50 dark:bg-[#181818]">
                      <th className="py-3 px-4 w-12 text-center">#</th>
                      <th className="sticky left-0 z-20 bg-slate-50 dark:bg-[#181818] py-3 px-4 min-w-[200px] border-r border-slate-200 dark:border-[#27272A] shadow-[4px_0_6px_-2px_rgba(0,0,0,0.06)] dark:shadow-[4px_0_6px_-2px_rgba(0,0,0,0.5)]">
                        Estudiante / Cédula
                      </th>
                      <th className="py-3 px-4 w-28 text-center">Sección</th>
                      <th className="py-3 px-4 w-32 text-center">Hora Entrada</th>
                      <th className="py-3 px-4 text-center w-72">Estado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                    {sortedStudents.map((student, index) => {
                      const state = attendanceMap[student.idEstudiante] || {
                        estado: 'Presente' as EstadoAsistencia,
                        horaEntrada: '--:--:--',
                      };

                      return (
                        <tr key={`desktop-row-${student.idEstudiante}`} className="hover:bg-slate-50/70 dark:hover:bg-[#181818]/70 transition-colors">
                          <td className="py-3 px-4 text-center font-mono text-xs text-slate-500 dark:text-zinc-400 font-bold">
                            {index + 1}
                          </td>
                          <td className="sticky left-0 z-10 bg-white dark:bg-[#121212] py-3 px-4 min-w-[200px] border-r border-slate-100 dark:border-[#27272A] shadow-[4px_0_6px_-2px_rgba(0,0,0,0.06)] dark:shadow-[4px_0_6px_-2px_rgba(0,0,0,0.5)]">
                            <div className="font-bold text-slate-900 dark:text-[#F4F4F5]">
                              {student.apellidos}, {student.nombres}
                            </div>
                            <div className="font-mono text-xs font-bold text-slate-500 dark:text-slate-400 mt-0.5">
                              {formatCedula(student.cedula)}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span className="text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 dark:bg-[#27272A] text-slate-700 dark:text-slate-300">
                              {student.nombreSeccion ? `Sec. ${student.nombreSeccion}` : '--'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">
                            {state.horaEntrada || '--:--:--'}
                          </td>
                          <td className="py-3 px-4">
                            {state.lockedByCoordination ? (
                              <div className="flex flex-col items-center text-center">
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-200 border border-sky-200 dark:border-sky-800 text-xs font-bold">
                                  <Lock className="w-3 h-3" />
                                  {state.estado} (Coordinación)
                                </span>
                                {state.motivoJustificacion && (
                                  <span className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 max-w-[240px] truncate">
                                    {state.motivoJustificacion}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center justify-center space-x-1">
                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(student.idEstudiante, 'Presente')}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                    state.estado === 'Presente'
                                      ? 'bg-emerald-600 text-white shadow-xs'
                                      : 'bg-slate-100 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:text-emerald-700 dark:hover:text-emerald-300'
                                  }`}
                                >
                                  Presente
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(student.idEstudiante, 'Tarde')}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                    state.estado === 'Tarde'
                                      ? 'bg-amber-500 text-white shadow-xs'
                                      : 'bg-slate-100 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 hover:text-amber-700 dark:hover:text-amber-300'
                                  }`}
                                >
                                  Tarde
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(student.idEstudiante, 'Ausente')}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                    state.estado === 'Ausente'
                                      ? 'bg-rose-600 text-white shadow-xs'
                                      : 'bg-slate-100 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300'
                                  }`}
                                >
                                  Ausente
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStatusChange(student.idEstudiante, 'Justificado')}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                    state.estado === 'Justificado' || state.estado === 'Reposo Médico'
                                      ? 'bg-sky-600 text-white shadow-xs'
                                      : 'bg-slate-100 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 hover:bg-sky-50 dark:hover:bg-sky-950/40 hover:text-sky-700 dark:hover:text-sky-300'
                                  }`}
                                >
                                  {state.estado === 'Reposo Médico' ? 'Reposo' : 'Justif.'}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          </div>
        </div>
      )}

      {/* Barra Fija Inferior (Sticky Bottom) con resumen en tiempo real y botón Guardar Asistencia */}
      <div className="sticky bottom-[72px] md:bottom-4 z-20 bg-slate-900/95 dark:bg-[#0A0A0A]/95 backdrop-blur-md text-white px-3.5 py-3 sm:p-4 rounded-2xl shadow-xl flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3 border border-slate-800 dark:border-[#27272A]">
        {/* Resumen de conteo en tiempo real (compacto en móvil, completo en escritorio) */}
        <div className="flex items-center justify-between sm:justify-start gap-3 text-xs">
          <div className="flex items-center gap-3 font-mono tabular-nums font-bold">
            <span className="text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{counts.presentes}</span>
              <span className="font-sans font-semibold text-slate-300">Pres.</span>
            </span>
            <span aria-hidden="true" className="text-slate-700">/</span>
            <span className="text-rose-400 flex items-center gap-1">
              <XCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{counts.ausentes}</span>
              <span className="font-sans font-semibold text-slate-300">Aus.</span>
            </span>
            <span aria-hidden="true" className="text-slate-700">/</span>
            <span className="text-amber-400 flex items-center gap-1">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{counts.tardes}</span>
              <span className="font-sans font-semibold text-slate-300">Tard.</span>
            </span>
          </div>

          <span className="hidden lg:inline text-slate-400 font-sans border-l border-slate-700 pl-3">
            Los cambios se guardan de forma atómica con sellado de hora oficial.
          </span>
        </div>

        <button
          type="button"
          onClick={handleSaveAttendance}
          disabled={saving || loading || sortedStudents.length === 0 || isAttendanceLocked}
          className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm bg-indigo-600 hover:bg-indigo-500 active:scale-[0.99] transition-all shadow-md shadow-indigo-900/50 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0"
        >
          {saving ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>Guardando registro...</span>
            </>
          ) : isVacationNoLapso ? (
            <>
              <Lock className="w-4 h-4" />
              <span className="sm:hidden">Pausado (Sin Lapso Activo)</span>
              <span className="hidden sm:inline">Pase Pausado (Sin Lapso Activo)</span>
            </>
          ) : (
            <>
              <Save className="w-4 h-4" />
              <span className="sm:hidden">Guardar Asistencia</span>
              <span className="hidden sm:inline">Guardar Asistencia de la Clase</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
