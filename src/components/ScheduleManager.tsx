import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Clock,
  Calendar,
  Plus,
  Trash2,
  Edit2,
  CheckCircle2,
  AlertCircle,
  X,
  User,
  Radio,
  Sliders,
  ChevronRight,
  Compass,
  ArrowRight,
  Coffee,
  ShieldAlert,
  Sparkles,
  AlertTriangle,
  Info,
  Wand2,
  Check,
  Lightbulb,
  DoorOpen,
  LogIn,
  BellRing,
  Send,
  Loader2,
  CalendarOff,
} from 'lucide-react';
import type {
  AnoEscolar,
  Seccion,
  Materia,
  DocenteMateria,
  Usuario,
  Horario,
  RecesoInstitucional,
  EntradaInstitucional,
  SalidaInstitucional,
  ConflictoHorarioResult,
  AutoResolveResult,
  SlotSuggestion,
  SuplenciaDocente,
  LapsoEscolar,
} from '../types.ts';
import {
  fetchHorarios,
  createHorario,
  updateHorario,
  deleteHorario,
  fetchRecesos,
  createReceso,
  updateReceso,
  toggleReceso,
  deleteReceso,
  fetchEntradas,
  createEntrada,
  updateEntrada,
  toggleEntrada,
  deleteEntrada,
  notifyEntradaPush,
  fetchSalidas,
  createSalida,
  updateSalida,
  toggleSalida,
  deleteSalida,
  notifySalidaPush,
  notifyHoraLibre,
  validateHorarioConflict,
  autoResolveHorarios,
  fetchSuggestedSlots,
  fetchLapsoActivo,
} from '../lib/api.ts';
import { ReloadTableButton } from './ReloadTableButton.tsx';
import {
  getLocalNowTimeHHMM,
  getLocalTodayDateString,
  getLocalTodayDayName,
} from '../lib/utils.ts';

interface ScheduleManagerProps {
  anos: AnoEscolar[];
  secciones: Seccion[];
  materias: Materia[];
  docenteMaterias: DocenteMateria[];
  suplencias?: SuplenciaDocente[];
  staffUsers: Usuario[];
  currentUser: Usuario | null;
  activeLapso?: LapsoEscolar | null;
  lapsoLoaded?: boolean;
  onOpenLapsosConfig?: () => void;
  onRefreshData?: () => Promise<void> | void;
  onGoToAttendance?: (materiaId: number, seccionId: number) => void;
}

const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];

export const ScheduleManager: React.FC<ScheduleManagerProps> = ({
  anos,
  secciones,
  materias,
  docenteMaterias,
  suplencias = [],
  staffUsers,
  currentUser,
  activeLapso: propActiveLapso,
  lapsoLoaded: propLapsoLoaded = false,
  onOpenLapsosConfig,
  onRefreshData,
  onGoToAttendance,
}) => {
  const [horariosList, setHorariosList] = useState<Horario[]>([]);
  const [recesosList, setRecesosList] = useState<RecesoInstitucional[]>([]);
  const [entradasList, setEntradasList] = useState<EntradaInstitucional[]>([]);
  const [salidasList, setSalidasList] = useState<SalidaInstitucional[]>([]);
  const [localActiveLapso, setLocalActiveLapso] = useState<LapsoEscolar | null>(null);
  const [localLapsoLoaded, setLocalLapsoLoaded] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [reloading, setReloading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const scheduleSeqRef = useRef<number>(0);

  // Filters for Weekly Grid
  const [selectedAnoId, setSelectedAnoId] = useState<number>(anos[0]?.idAno || 1);
  const [selectedSeccionId, setSelectedSeccionId] = useState<number>(0);
  const [selectedDocenteId, setSelectedDocenteId] = useState<number>(0);
  const [selectedDayTab, setSelectedDayTab] = useState<string>(() => {
    const today = getLocalTodayDayName();
    return DIAS_SEMANA.includes(today) ? today : 'Lunes';
  });

  // Live / Simulation Clock State
  const [useSimulation, setUseSimulation] = useState<boolean>(false);
  const [simulatedDay, setSimulatedDay] = useState<string>('Lunes');
  const [simulatedTime, setSimulatedTime] = useState<string>('08:15');
  const [currentTimeStr, setCurrentTimeStr] = useState<string>('');
  const [currentDayName, setCurrentDayName] = useState<string>('');

  // Add / Edit Modal state
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingHorario, setEditingHorario] = useState<Horario | null>(null);
  const [form, setForm] = useState({
    idAno: anos[0]?.idAno || 1,
    idSeccion: 0,
    idMateria: 0,
    diaSemana: 'Lunes',
    horaInicio: '07:00',
    horaFin: '07:45',
  });
  const [formSaving, setFormSaving] = useState<boolean>(false);
  const [formMessage, setFormMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Live Anticonflict State in Modal
  const [conflictChecking, setConflictChecking] = useState<boolean>(false);
  const [conflictResult, setConflictResult] = useState<ConflictoHorarioResult | null>(null);
  const [forceOverride, setForceOverride] = useState<boolean>(false);

  // Recess Management Modal
  const [recessModalOpen, setRecessModalOpen] = useState<boolean>(false);
  const [editingRecess, setEditingRecess] = useState<RecesoInstitucional | null>(null);
  const [recessForm, setRecessForm] = useState({
    nombre: '',
    horaInicio: '09:15',
    horaFin: '09:45',
    activo: true,
    descripcion: '',
  });
  const [savingRecess, setSavingRecess] = useState<boolean>(false);
  const [recessMsg, setRecessMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteRecesoId, setConfirmDeleteRecesoId] = useState<number | null>(null);

  // Entrada (Entry Time) Management Modal & Push Dispatch
  const [entradaModalOpen, setEntradaModalOpen] = useState<boolean>(false);
  const [editingEntrada, setEditingEntrada] = useState<EntradaInstitucional | null>(null);
  const [entradaForm, setEntradaForm] = useState<{
    nombre: string;
    horaEntrada: string;
    idAno: number | null;
    activo: boolean;
    notificarPush: boolean;
    descripcion: string;
  }>({
    nombre: 'Hora de Entrada Oficial',
    horaEntrada: '07:00',
    idAno: null,
    activo: true,
    notificarPush: true,
    descripcion: '',
  });
  const [savingEntrada, setSavingEntrada] = useState<boolean>(false);
  const [entradaMsg, setEntradaMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteEntradaId, setConfirmDeleteEntradaId] = useState<number | null>(null);
  const [notifyingEntradaId, setNotifyingEntradaId] = useState<number | null>(null);
  const [entradaPushToast, setEntradaPushToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Salida (Departure Time) Management Modal & Push Dispatch
  const [salidaModalOpen, setSalidaModalOpen] = useState<boolean>(false);
  const [editingSalida, setEditingSalida] = useState<SalidaInstitucional | null>(null);
  const [salidaForm, setSalidaForm] = useState<{
    nombre: string;
    horaSalida: string;
    idAno: number | null;
    activo: boolean;
    notificarPush: boolean;
    descripcion: string;
  }>({
    nombre: 'Hora de Salida Oficial',
    horaSalida: '12:00',
    idAno: null,
    activo: true,
    notificarPush: true,
    descripcion: '',
  });
  const [savingSalida, setSavingSalida] = useState<boolean>(false);
  const [salidaMsg, setSalidaMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [confirmDeleteSalidaId, setConfirmDeleteSalidaId] = useState<number | null>(null);
  const [notifyingSalidaId, setNotifyingSalidaId] = useState<number | null>(null);
  const [salidaPushToast, setSalidaPushToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Auto-resolve conflicts state
  const [autoResolving, setAutoResolving] = useState<boolean>(false);
  const [autoResolveToast, setAutoResolveToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Suggestions for conflict-free slots
  const [slotSuggestions, setSlotSuggestions] = useState<SlotSuggestion[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState<boolean>(false);
  const [suggestionsLoadedOnce, setSuggestionsLoadedOnce] = useState<boolean>(false);
  const [suggestionsError, setSuggestionsError] = useState<string | null>(null);
  const [suggestionDuration, setSuggestionDuration] = useState<number>(45);
  const [appliedSuggestionKey, setAppliedSuggestionKey] = useState<string | null>(null);

  // Horario Delete Confirmation & Mobile/Tablet Expandable Row Detail
  const [confirmDeleteHorarioId, setConfirmDeleteHorarioId] = useState<number | null>(null);
  const [expandedScheduleBlockId, setExpandedScheduleBlockId] = useState<number | null>(null);

  // Notificar Hora Libre Modal & Feedback State
  const [horaLibreModalOpen, setHoraLibreModalOpen] = useState<boolean>(false);
  const [horaLibreForm, setHoraLibreForm] = useState<{
    idAno: number;
    idSeccion: number;
    idMateria: number;
    idHorario: number | null;
    idDocenteTitular: number | null;
    horaBloque: string;
    descripcion: string;
    lockClassSelection: boolean;
  }>({
    idAno: anos[0]?.idAno || 1,
    idSeccion: 0,
    idMateria: 0,
    idHorario: null,
    idDocenteTitular: null,
    horaBloque: '',
    descripcion:
      'Hora libre: el docente no está dando la clase programada y no tiene suplente activo asignado.',
    lockClassSelection: false,
  });
  const [sendingHoraLibre, setSendingHoraLibre] = useState<boolean>(false);
  const [horaLibreModalError, setHoraLibreModalError] = useState<string | null>(null);
  const [horaLibreToast, setHoraLibreToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Real-time ticking clock (America/Caracas)
  useEffect(() => {
    const updateTime = () => {
      setCurrentTimeStr(getLocalNowTimeHHMM());
      setCurrentDayName(getLocalTodayDayName());
    };

    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!modalOpen && !recessModalOpen && !entradaModalOpen && !salidaModalOpen && !horaLibreModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (horaLibreModalOpen && !sendingHoraLibre) setHoraLibreModalOpen(false);
      else if (entradaModalOpen && !savingEntrada) setEntradaModalOpen(false);
      else if (salidaModalOpen && !savingSalida) setSalidaModalOpen(false);
      else if (recessModalOpen && !savingRecess) setRecessModalOpen(false);
      else if (modalOpen && !formSaving) setModalOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [modalOpen, recessModalOpen, entradaModalOpen, salidaModalOpen, horaLibreModalOpen, formSaving, savingRecess, savingEntrada, savingSalida, sendingHoraLibre]);

  // Fetch all schedules, recesses, entry & departure times
  const loadData = async (isManualRefresh = false) => {
    const seq = ++scheduleSeqRef.current;
    if (isManualRefresh) {
      setReloading(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const [hData, rData, eData, sData, lapsoActivoData] = await Promise.all([
        fetchHorarios(),
        fetchRecesos(),
        fetchEntradas(),
        fetchSalidas(),
        fetchLapsoActivo().catch(() => null),
      ]);
      if (seq !== scheduleSeqRef.current) return;
      setHorariosList(hData);
      setRecesosList(rData);
      setEntradasList(eData);
      setSalidasList(sData);
      setLocalActiveLapso(lapsoActivoData?.lapsoActivo ?? null);
      setLocalLapsoLoaded(true);
    } catch (err: any) {
      if (seq !== scheduleSeqRef.current) return;
      console.error('Error fetching schedules, recesses, entries or departures:', err);
      setError(err.message || 'Error al cargar datos de horarios, entrada, recesos y salidas');
    } finally {
      if (seq === scheduleSeqRef.current) {
        setLoading(false);
        setReloading(false);
      }
    }
  };

  const handleReloadSchedule = async () => {
    setReloading(true);
    setError(null);
    try {
      await Promise.all([loadData(true), Promise.resolve(onRefreshData?.())]);
    } catch (err: any) {
      setError(err?.message || 'No se pudo recargar la malla horaria desde el servidor.');
    } finally {
      setReloading(false);
    }
  };

  useEffect(() => {
    loadData(false);
  }, []);

  const effectiveLapsoLoaded = propLapsoLoaded || localLapsoLoaded;
  const effectiveActiveLapso: LapsoEscolar | null = propLapsoLoaded
    ? propActiveLapso ?? null
    : localActiveLapso;
  const isVacationNoLapso = effectiveLapsoLoaded && !effectiveActiveLapso;

  const availableAnos = useMemo(() => {
    if (currentUser?.rol === 'coordinador_seccional' && Array.isArray(currentUser.anosAsignados)) {
      const allowed = new Set(currentUser.anosAsignados);
      return anos.filter((a) => allowed.has(a.idAno));
    }
    if (currentUser?.rol === 'docente') {
      if (Array.isArray(currentUser.anosAsignados) && currentUser.anosAsignados.length > 0) {
        const allowed = new Set(currentUser.anosAsignados);
        return anos.filter((a) => allowed.has(a.idAno));
      }
      const myMatIds = new Set(
        docenteMaterias.filter((dm) => dm.idUsuario === currentUser.id).map((dm) => dm.idMateria)
      );
      const myAnos = new Set(
        materias.filter((m) => myMatIds.has(m.idMateria)).map((m) => m.idAno)
      );
      return anos.filter((a) => myAnos.has(a.idAno));
    }
    if (currentUser?.rol === 'docente_suplente') {
      const supAnos = new Set<number>();
      for (const s of suplencias) {
        if (s.idSuplente !== currentUser.id || s.activo === false) continue;
        if (s.idAno != null) supAnos.add(s.idAno);
        for (const m of s.materiasTitularResumen || []) {
          supAnos.add(m.idAno);
        }
      }
      for (const h of horariosList) {
        supAnos.add(h.idAno);
      }
      return anos.filter((a) => supAnos.has(a.idAno));
    }
    return anos;
  }, [anos, currentUser, docenteMaterias, materias, suplencias, horariosList]);

  // Filter secciones by selected year
  const availableSecciones = useMemo(() => {
    return secciones.filter((s) => s.idAno === selectedAnoId);
  }, [secciones, selectedAnoId]);

  // Filter materias by selected year
  const availableMaterias = useMemo(() => {
    return materias.filter((m) => m.idAno === selectedAnoId);
  }, [materias, selectedAnoId]);

  // Scope teacher filter options strictly to teachers relevant to allowed years
  const availableDocentesFilter = useMemo(() => {
    if (currentUser?.rol === 'docente') {
      const me = staffUsers.find((u) => u.id === currentUser.id);
      return me ? [me] : [currentUser];
    }
    if (currentUser?.rol === 'docente_suplente') {
      const titularIds = new Set(
        horariosList.map((h) => h.idDocente).filter((id): id is number => id != null && id > 0)
      );
      return staffUsers.filter((u) => titularIds.has(u.id));
    }
    const allowedAnoSet = new Set(availableAnos.map((a) => a.idAno));
    const matAnoMap = new Map(materias.map((m) => [m.idMateria, m.idAno]));
    const teacherAnosMap = new Map<number, Set<number>>();
    for (const dm of docenteMaterias) {
      const anoId = matAnoMap.get(dm.idMateria);
      if (anoId == null) continue;
      if (!teacherAnosMap.has(dm.idUsuario)) teacherAnosMap.set(dm.idUsuario, new Set());
      teacherAnosMap.get(dm.idUsuario)!.add(anoId);
    }
    return staffUsers.filter((u) => {
      if (u.rol !== 'docente') return false;
      if (Array.isArray(u.anosAsignados) && u.anosAsignados.length > 0) {
        return u.anosAsignados.some((idAno) => allowedAnoSet.has(idAno));
      }
      const assignedAnos = teacherAnosMap.get(u.id);
      if (assignedAnos && assignedAnos.size > 0) {
        return Array.from(assignedAnos).some((idAno) => allowedAnoSet.has(idAno));
      }
      return currentUser?.rol === 'director' || currentUser?.rol === 'coordinador';
    });
  }, [currentUser, staffUsers, horariosList, availableAnos, materias, docenteMaterias]);

  const initializedSeccionRef = useRef<boolean>(false);

  // Adjust defaults when year changes or scoped years load (e.g. coordinador_seccional / docente)
  useEffect(() => {
    if (availableAnos.length === 0) {
      if (selectedAnoId !== 0) setSelectedAnoId(0);
      return;
    }
    if (!availableAnos.some((a) => a.idAno === selectedAnoId)) {
      const nextAnoId = availableAnos[0].idAno;
      setSelectedAnoId(nextAnoId);
      const firstSec = secciones.find((s) => s.idAno === nextAnoId)?.idSeccion || 0;
      setSelectedSeccionId(firstSec);
    }
  }, [availableAnos, secciones, selectedAnoId]);

  useEffect(() => {
    if (availableSecciones.length === 0) {
      if (selectedSeccionId !== 0) setSelectedSeccionId(0);
      return;
    }
    if (!initializedSeccionRef.current) {
      initializedSeccionRef.current = true;
      if (selectedSeccionId === 0) {
        setSelectedSeccionId(availableSecciones[0].idSeccion);
      }
      return;
    }
    if (
      selectedSeccionId !== 0 &&
      !availableSecciones.some((s) => s.idSeccion === selectedSeccionId)
    ) {
      setSelectedSeccionId(availableSecciones[0].idSeccion);
    }
  }, [availableSecciones, selectedSeccionId]);

  useEffect(() => {
    if (
      selectedDocenteId !== 0 &&
      !availableDocentesFilter.some((d) => d.id === selectedDocenteId)
    ) {
      setSelectedDocenteId(0);
    }
  }, [availableDocentesFilter, selectedDocenteId]);

  // Helper to resolve assigned teacher(s) for a materia
  const getTeachersForMateria = (idMateria: number): Usuario[] => {
    const dms = docenteMaterias.filter((d) => d.idMateria === idMateria);
    const seen = new Set<number>();
    const list: Usuario[] = [];
    for (const dm of dms) {
      if (seen.has(dm.idUsuario)) continue;
      seen.add(dm.idUsuario);
      const user = staffUsers.find((u) => u.id === dm.idUsuario);
      if (user) list.push(user);
    }
    return list;
  };

  const getTeachersLabelForMateria = (idMateria: number, fallback?: string): string => {
    const teachers = getTeachersForMateria(idMateria);
    if (teachers.length > 0) {
      return teachers.map((t) => `${t.nombre} ${t.apellidos}`).join(' / ');
    }
    return fallback || 'Docente asignado';
  };

  const todayCaracasYmd = getLocalTodayDateString();

  const getActiveSuplenciaForClass = (params: {
    idMateria: number;
    idAno: number;
    idSeccion: number;
    idDocenteTitular?: number | null;
  }): SuplenciaDocente | null => {
    for (const sup of suplencias) {
      if (sup.activo === false) continue;
      if (sup.fechaInicio && todayCaracasYmd < sup.fechaInicio) continue;
      if (sup.fechaFin && todayCaracasYmd > sup.fechaFin) continue;
      if (params.idDocenteTitular && sup.idDocenteTitular !== params.idDocenteTitular) continue;
      if (sup.idSeccion != null && sup.idSeccion !== params.idSeccion) continue;

      if (sup.alcanceCompleto || sup.idMateria == null) {
        const coveredMatIds =
          sup.materiasTitularResumen && sup.materiasTitularResumen.length > 0
            ? sup.materiasTitularResumen.map((m) => m.idMateria)
            : docenteMaterias
                .filter((dm) => dm.idUsuario === sup.idDocenteTitular)
                .map((dm) => dm.idMateria);
        if (coveredMatIds.includes(params.idMateria)) {
          return sup;
        }
      } else if (sup.idMateria === params.idMateria) {
        return sup;
      }
    }
    return null;
  };

  // Determine active day & time (either real-time or simulation)
  const activeDay = useSimulation ? simulatedDay : currentDayName;
  const activeTime = useSimulation ? simulatedTime : currentTimeStr;

  // Helper to convert "HH:MM" to minutes from midnight
  const toMinutes = (timeStr: string) => {
    if (!timeStr) return 0;
    const parts = timeStr.split(':');
    return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
  };

  // Real-time "En Clase Ahora / Receso" calculation
  const liveClassStatus = useMemo(() => {
    if (!activeDay || !activeTime) return null;
    const currentMins = toMinutes(activeTime);

    // Check if school is in an active institutional recess right now!
    const activeRecess = recesosList.find((r) => {
      if (!r.activo) return false;
      const sMins = toMinutes(r.horaInicio);
      const eMins = toMinutes(r.horaFin);
      return currentMins >= sMins && currentMins < eMins;
    });

    if (activeRecess) {
      return {
        isRecess: true,
        recess: activeRecess,
      };
    }

    // Filter to selected year and section
    const relevantHorarios = horariosList.filter((h) => {
      const matchesYear = h.idAno === selectedAnoId;
      const matchesSeccion = selectedSeccionId === 0 || h.idSeccion === selectedSeccionId;
      const matchesDay = h.diaSemana === activeDay;
      return matchesYear && matchesSeccion && matchesDay;
    });

    // Find currently active class block
    const activeBlock = relevantHorarios.find((h) => {
      const startMins = toMinutes(h.horaInicio);
      const endMins = toMinutes(h.horaFin);
      return currentMins >= startMins && currentMins < endMins;
    });

    if (activeBlock) {
      const startMins = toMinutes(activeBlock.horaInicio);
      const endMins = toMinutes(activeBlock.horaFin);
      const totalDuration = endMins - startMins;
      const elapsed = Math.max(0, currentMins - startMins);
      const remaining = Math.max(0, endMins - currentMins);
      const progressPercent = Math.min(100, Math.round((elapsed / totalDuration) * 100));

      const materia = materias.find((m) => m.idMateria === activeBlock.idMateria);
      const seccion = secciones.find((s) => s.idSeccion === activeBlock.idSeccion);
      const teachersLabel = getTeachersLabelForMateria(
        activeBlock.idMateria,
        activeBlock.docenteTitularNombre || 'Profesor asignado'
      );

      return {
        isRecess: false,
        isSalida: false,
        isActive: true,
        block: activeBlock,
        materia,
        seccion,
        teachersLabel,
        elapsed,
        remaining,
        progressPercent,
      };
    }

    const activeSalidaReached = salidasList
      .filter((s) => s.activo !== false && (!s.idAno || s.idAno === selectedAnoId))
      .filter((s) => currentMins >= toMinutes(s.horaSalida))
      .sort((a, b) => a.horaSalida.localeCompare(b.horaSalida))
      .pop();

    if (activeSalidaReached) {
      return {
        isRecess: false,
        isEntrada: false,
        isSalida: true,
        isActive: false,
        salida: activeSalidaReached,
      };
    }

    const activeEntradaReached = entradasList
      .filter((e) => e.activo !== false && (!e.idAno || e.idAno === selectedAnoId))
      .filter((e) => {
        const entradaMins = toMinutes(e.horaEntrada);
        return currentMins >= entradaMins && currentMins <= entradaMins + 60;
      })
      .sort((a, b) => a.horaEntrada.localeCompare(b.horaEntrada))
      .pop();

    if (activeEntradaReached) {
      return {
        isRecess: false,
        isEntrada: true,
        isSalida: false,
        isActive: false,
        entrada: activeEntradaReached,
      };
    }

    return { isRecess: false, isEntrada: false, isSalida: false, isActive: false };
  }, [
    activeDay,
    activeTime,
    selectedAnoId,
    selectedSeccionId,
    horariosList,
    recesosList,
    entradasList,
    salidasList,
    materias,
    secciones,
    docenteMaterias,
    staffUsers,
  ]);

  // Real-time Anticonflict Check debouncer in Modal
  useEffect(() => {
    if (!modalOpen || !form.idMateria || !form.idSeccion || !form.horaInicio || !form.horaFin) {
      setConflictResult(null);
      return;
    }

    const timer = setTimeout(async () => {
      setConflictChecking(true);
      try {
        const result = await validateHorarioConflict({
          idHorario: editingHorario ? editingHorario.idHorario : undefined,
          idAno: form.idAno,
          idSeccion: form.idSeccion,
          idMateria: form.idMateria,
          diaSemana: form.diaSemana,
          horaInicio: form.horaInicio,
          horaFin: form.horaFin,
        });
        setConflictResult(result);
      } catch (err) {
        console.error('Error validating conflict:', err);
      } finally {
        setConflictChecking(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [
    modalOpen,
    form.idAno,
    form.idSeccion,
    form.idMateria,
    form.diaSemana,
    form.horaInicio,
    form.horaFin,
    editingHorario,
  ]);

  // Modal open helpers
  const openModal = (horario?: Horario) => {
    setFormMessage(null);
    setConflictResult(null);
    setForceOverride(false);
    setSlotSuggestions([]);
    setSuggestionsLoadedOnce(false);
    setSuggestionsError(null);
    setAppliedSuggestionKey(null);

    if (horario) {
      const startH = horario.horaInicio.slice(0, 5);
      const endH = horario.horaFin.slice(0, 5);
      const diffMins = toMinutes(endH) - toMinutes(startH);
      setSuggestionDuration(diffMins >= 15 && diffMins <= 240 ? diffMins : 45);
      setEditingHorario(horario);
      setForm({
        idAno: horario.idAno,
        idSeccion: horario.idSeccion,
        idMateria: horario.idMateria,
        diaSemana: horario.diaSemana,
        horaInicio: startH,
        horaFin: endH,
      });
    } else {
      setSuggestionDuration(45);
      setEditingHorario(null);
      const targetAno = selectedAnoId || availableAnos[0]?.idAno || 0;
      const firstSec = secciones.find((s) => s.idAno === targetAno)?.idSeccion || 0;
      const firstMat = materias.find((m) => m.idAno === targetAno)?.idMateria || 0;
      const defaultDay = DIAS_SEMANA.includes(activeDay) ? activeDay : 'Lunes';
      setForm({
        idAno: targetAno,
        idSeccion: selectedSeccionId !== 0 ? selectedSeccionId : firstSec,
        idMateria: firstMat,
        diaSemana: defaultDay,
        horaInicio: '07:00',
        horaFin: '07:45',
      });
    }
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    if (conflictResult?.hasConflict && !forceOverride) {
      setFormMessage({
        type: 'error',
        text: 'Se detectaron cruces de horario o recesos. Corrija los campos o marque la casilla de confirmación para continuar.',
      });
      return;
    }

    setFormSaving(true);
    setFormMessage(null);

    try {
      const payload = {
        idAno: form.idAno,
        idSeccion: form.idSeccion,
        idMateria: form.idMateria,
        diaSemana: form.diaSemana,
        horaInicio: form.horaInicio,
        horaFin: form.horaFin,
        forceIgnoreConflict: forceOverride,
      };
      if (editingHorario) {
        await updateHorario(editingHorario.idHorario, payload);
        setFormMessage({ type: 'success', text: 'Bloque horario actualizado con éxito.' });
      } else {
        await createHorario(payload);
        setFormMessage({ type: 'success', text: 'Bloque horario registrado exitosamente.' });
      }

      await loadData();
      setTimeout(() => {
        setModalOpen(false);
      }, 700);
    } catch (err: any) {
      setFormMessage({ type: 'error', text: err.message || 'Error al guardar horario' });
    } finally {
      setFormSaving(false);
    }
  };

  const handleDelete = async (horario: Horario) => {
    setError(null);
    try {
      await deleteHorario(horario.idHorario);
      setConfirmDeleteHorarioId(null);
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'Error al eliminar el bloque horario.');
    }
  };

  // Recess CRUD Handlers
  const openRecessModal = (rec?: RecesoInstitucional) => {
    setRecessMsg(null);
    setConfirmDeleteRecesoId(null);
    if (rec) {
      setEditingRecess(rec);
      setRecessForm({
        nombre: rec.nombre,
        horaInicio: rec.horaInicio,
        horaFin: rec.horaFin,
        activo: rec.activo,
        descripcion: rec.descripcion || '',
      });
    } else {
      setEditingRecess(null);
      setRecessForm({
        nombre: 'Receso Institucional',
        horaInicio: '09:15',
        horaFin: '09:45',
        activo: true,
        descripcion: 'Pausa para desayuno y recreación escolar',
      });
    }
    setRecessModalOpen(true);
  };

  const handleSaveRecess = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRecess(true);
    setRecessMsg(null);
    try {
      if (editingRecess) {
        await updateReceso(editingRecess.idReceso, recessForm);
        setRecessMsg({ type: 'success', text: 'Receso institucional actualizado correctamente.' });
      } else {
        await createReceso(recessForm);
        setRecessMsg({ type: 'success', text: 'Receso institucional registrado correctamente.' });
      }
      await loadData();
      setEditingRecess(null);
      setRecessForm({
        nombre: '',
        horaInicio: '09:15',
        horaFin: '09:45',
        activo: true,
        descripcion: '',
      });
    } catch (err: any) {
      setRecessMsg({ type: 'error', text: err.message || 'Error al guardar receso institucional' });
    } finally {
      setSavingRecess(false);
    }
  };

  const handleToggleRecess = async (idReceso: number) => {
    try {
      await toggleReceso(idReceso);
      await loadData();
      setRecessMsg({ type: 'success', text: 'Estado del receso actualizado exitosamente.' });
    } catch (err: any) {
      setRecessMsg({ type: 'error', text: err.message || 'Error al alternar receso' });
    }
  };

  const handleDeleteRecess = async (idReceso: number) => {
    try {
      await deleteReceso(idReceso);
      setConfirmDeleteRecesoId(null);
      await loadData();
      setRecessMsg({ type: 'success', text: 'Receso eliminado correctamente del sistema.' });
    } catch (err: any) {
      setRecessMsg({ type: 'error', text: err.message || 'Error al eliminar receso' });
    }
  };

  // Entrada (Entry Time) CRUD & Push Handlers
  const openEntradaModal = (ent?: EntradaInstitucional) => {
    setEntradaMsg(null);
    setConfirmDeleteEntradaId(null);
    if (ent) {
      setEditingEntrada(ent);
      setEntradaForm({
        nombre: ent.nombre,
        horaEntrada: ent.horaEntrada.slice(0, 5),
        idAno: ent.idAno ?? null,
        activo: ent.activo,
        notificarPush: ent.notificarPush !== false,
        descripcion: ent.descripcion || '',
      });
    } else {
      setEditingEntrada(null);
      setEntradaForm({
        nombre: 'Hora de Entrada Oficial',
        horaEntrada: '07:00',
        idAno: null,
        activo: true,
        notificarPush: true,
        descripcion: 'Inicio oficial de la jornada académica escolar e ingreso de estudiantes',
      });
    }
    setEntradaModalOpen(true);
  };

  const handleSaveEntrada = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEntrada(true);
    setEntradaMsg(null);
    try {
      const payload = {
        nombre: entradaForm.nombre,
        horaEntrada: entradaForm.horaEntrada,
        idAno: entradaForm.idAno && Number(entradaForm.idAno) > 0 ? Number(entradaForm.idAno) : null,
        activo: entradaForm.activo,
        notificarPush: entradaForm.notificarPush,
        descripcion: entradaForm.descripcion,
      };
      if (editingEntrada) {
        await updateEntrada(editingEntrada.idEntrada, payload);
        setEntradaMsg({ type: 'success', text: 'Hora de entrada actualizada correctamente.' });
      } else {
        await createEntrada(payload);
        setEntradaMsg({ type: 'success', text: 'Hora de entrada registrada correctamente.' });
      }
      await loadData();
      setEditingEntrada(null);
      setEntradaForm({
        nombre: 'Hora de Entrada Oficial',
        horaEntrada: '07:00',
        idAno: null,
        activo: true,
        notificarPush: true,
        descripcion: '',
      });
    } catch (err: any) {
      setEntradaMsg({ type: 'error', text: err.message || 'Error al guardar hora de entrada' });
    } finally {
      setSavingEntrada(false);
    }
  };

  const handleToggleEntrada = async (idEntrada: number) => {
    try {
      await toggleEntrada(idEntrada);
      await loadData();
      setEntradaMsg({ type: 'success', text: 'Estado de la hora de entrada actualizado.' });
    } catch (err: any) {
      setEntradaMsg({ type: 'error', text: err.message || 'Error al alternar estado' });
    }
  };

  const handleDeleteEntrada = async (idEntrada: number) => {
    try {
      await deleteEntrada(idEntrada);
      setConfirmDeleteEntradaId(null);
      await loadData();
      setEntradaMsg({ type: 'success', text: 'Hora de entrada eliminada correctamente.' });
    } catch (err: any) {
      setEntradaMsg({ type: 'error', text: err.message || 'Error al eliminar hora de entrada' });
    }
  };

  const handleNotifyEntrada = async (idEntrada: number) => {
    if (isVacationNoLapso) {
      const msg =
        'No hay un lapso escolar activo (vacaciones o receso escolar). Las notificaciones de entrada están pausadas hasta activar el próximo lapso.';
      setEntradaPushToast({ type: 'error', message: msg });
      if (entradaModalOpen) setEntradaMsg({ type: 'error', text: msg });
      return;
    }
    setNotifyingEntradaId(idEntrada);
    setEntradaPushToast(null);
    setEntradaMsg(null);
    try {
      const res = await notifyEntradaPush(idEntrada);
      await loadData();
      const msg = res.mensaje || 'Notificación de hora de entrada procesada.';
      const isOk = Boolean(res.queued || res.sent > 0 || res.totalDispositivos === 0);
      setEntradaPushToast({ type: isOk ? 'success' : 'error', message: msg });
      if (entradaModalOpen) {
        setEntradaMsg({ type: isOk ? 'success' : 'error', text: msg });
      }
    } catch (err: any) {
      const errMsg = err.message || 'Error al enviar notificación push de entrada.';
      setEntradaPushToast({ type: 'error', message: errMsg });
      if (entradaModalOpen) {
        setEntradaMsg({ type: 'error', text: errMsg });
      }
    } finally {
      setNotifyingEntradaId(null);
    }
  };

  // Salida (Departure Time) CRUD & Push Handlers
  const openSalidaModal = (sal?: SalidaInstitucional) => {
    setSalidaMsg(null);
    setConfirmDeleteSalidaId(null);
    if (sal) {
      setEditingSalida(sal);
      setSalidaForm({
        nombre: sal.nombre,
        horaSalida: sal.horaSalida.slice(0, 5),
        idAno: sal.idAno ?? null,
        activo: sal.activo,
        notificarPush: sal.notificarPush !== false,
        descripcion: sal.descripcion || '',
      });
    } else {
      setEditingSalida(null);
      setSalidaForm({
        nombre: 'Hora de Salida Oficial',
        horaSalida: '12:00',
        idAno: null,
        activo: true,
        notificarPush: true,
        descripcion: 'Fin de la jornada académica escolar y retiro de estudiantes',
      });
    }
    setSalidaModalOpen(true);
  };

  const handleSaveSalida = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSalida(true);
    setSalidaMsg(null);
    try {
      const payload = {
        nombre: salidaForm.nombre,
        horaSalida: salidaForm.horaSalida,
        idAno: salidaForm.idAno && Number(salidaForm.idAno) > 0 ? Number(salidaForm.idAno) : null,
        activo: salidaForm.activo,
        notificarPush: salidaForm.notificarPush,
        descripcion: salidaForm.descripcion,
      };
      if (editingSalida) {
        await updateSalida(editingSalida.idSalida, payload);
        setSalidaMsg({ type: 'success', text: 'Hora de salida actualizada correctamente.' });
      } else {
        await createSalida(payload);
        setSalidaMsg({ type: 'success', text: 'Hora de salida registrada correctamente.' });
      }
      await loadData();
      setEditingSalida(null);
      setSalidaForm({
        nombre: 'Hora de Salida Oficial',
        horaSalida: '12:00',
        idAno: null,
        activo: true,
        notificarPush: true,
        descripcion: '',
      });
    } catch (err: any) {
      setSalidaMsg({ type: 'error', text: err.message || 'Error al guardar hora de salida' });
    } finally {
      setSavingSalida(false);
    }
  };

  const handleToggleSalida = async (idSalida: number) => {
    try {
      await toggleSalida(idSalida);
      await loadData();
      setSalidaMsg({ type: 'success', text: 'Estado de la hora de salida actualizado.' });
    } catch (err: any) {
      setSalidaMsg({ type: 'error', text: err.message || 'Error al alternar estado' });
    }
  };

  const handleDeleteSalida = async (idSalida: number) => {
    try {
      await deleteSalida(idSalida);
      setConfirmDeleteSalidaId(null);
      await loadData();
      setSalidaMsg({ type: 'success', text: 'Hora de salida eliminada correctamente.' });
    } catch (err: any) {
      setSalidaMsg({ type: 'error', text: err.message || 'Error al eliminar hora de salida' });
    }
  };

  const handleNotifySalida = async (idSalida: number) => {
    if (isVacationNoLapso) {
      const msg =
        'No hay un lapso escolar activo (vacaciones o receso escolar). Las notificaciones de salida están pausadas hasta activar el próximo lapso.';
      setSalidaPushToast({ type: 'error', message: msg });
      if (salidaModalOpen) setSalidaMsg({ type: 'error', text: msg });
      return;
    }
    setNotifyingSalidaId(idSalida);
    setSalidaPushToast(null);
    setSalidaMsg(null);
    try {
      const res = await notifySalidaPush(idSalida);
      await loadData();
      const msg = res.mensaje || 'Notificación de hora de salida procesada.';
      const isOk = Boolean(res.queued || res.sent > 0 || res.totalDispositivos === 0);
      setSalidaPushToast({ type: isOk ? 'success' : 'error', message: msg });
      if (salidaModalOpen) {
        setSalidaMsg({ type: isOk ? 'success' : 'error', text: msg });
      }
    } catch (err: any) {
      const errMsg = err.message || 'Error al enviar notificación push de salida.';
      setSalidaPushToast({ type: 'error', message: errMsg });
      if (salidaModalOpen) {
        setSalidaMsg({ type: 'error', text: errMsg });
      }
    } finally {
      setNotifyingSalidaId(null);
    }
  };

  const handleAutoResolve = async () => {
    setAutoResolving(true);
    setAutoResolveToast(null);
    try {
      const res = await autoResolveHorarios();
      await loadData();
      setAutoResolveToast({
        type: 'success',
        message: `${res.message} (${res.totalBlocks} bloques analizados).`,
      });
    } catch (err: any) {
      setAutoResolveToast({
        type: 'error',
        message: err.message || 'Error al resolver automáticamente los conflictos.',
      });
    } finally {
      setAutoResolving(false);
    }
  };

  const handleLoadSuggestions = async (overrides?: {
    idAno?: number;
    idSeccion?: number;
    idMateria?: number;
    diaSemana?: string;
    duracionMinutos?: number;
  }) => {
    const targetAno = overrides?.idAno ?? form.idAno;
    const targetSeccion = overrides?.idSeccion ?? form.idSeccion;
    const targetMateria = overrides?.idMateria ?? form.idMateria;
    const targetDia = overrides?.diaSemana ?? form.diaSemana;
    const targetDuracion = overrides?.duracionMinutos ?? suggestionDuration;

    if (!targetAno || !targetSeccion || !targetMateria) {
      setSuggestionsError('Seleccione un año escolar, una sección y una materia para calcular horarios libres.');
      return;
    }

    setLoadingSuggestions(true);
    setSuggestionsError(null);
    setAppliedSuggestionKey(null);
    try {
      const res = await fetchSuggestedSlots({
        idAno: targetAno,
        idSeccion: targetSeccion,
        idMateria: targetMateria,
        diaSemana: targetDia,
        duracionMinutos: targetDuracion,
        idHorarioExcluir: editingHorario ? editingHorario.idHorario : undefined,
      });
      setSlotSuggestions(res);
      setSuggestionsLoadedOnce(true);
    } catch (err: any) {
      console.error('Error fetching suggestions:', err);
      setSuggestionsError(err?.message || 'No se pudieron calcular los horarios libres.');
    } finally {
      setLoadingSuggestions(false);
    }
  };

  useEffect(() => {
    if (!modalOpen || !suggestionsLoadedOnce) return;
    if (!form.idAno || !form.idSeccion || !form.idMateria) {
      setSlotSuggestions([]);
      return;
    }
    void handleLoadSuggestions();
  }, [
    modalOpen,
    form.idAno,
    form.idSeccion,
    form.idMateria,
    form.diaSemana,
    suggestionDuration,
  ]);

  // Filtered schedules for grid
  const filteredGridHorarios = useMemo(() => {
    return horariosList.filter((h) => {
      const matchAno = h.idAno === selectedAnoId;
      const matchSeccion = selectedSeccionId === 0 || h.idSeccion === selectedSeccionId;
      const matchDocente = selectedDocenteId === 0 || h.idDocente === selectedDocenteId;
      return matchAno && matchSeccion && matchDocente;
    });
  }, [horariosList, selectedAnoId, selectedSeccionId, selectedDocenteId]);

  const canManage =
    currentUser?.rol === 'director' ||
    currentUser?.rol === 'coordinador' ||
    currentUser?.rol === 'coordinador_seccional';
  const canManageGlobalScheduleTools =
    currentUser?.rol === 'director' || currentUser?.rol === 'coordinador';

  const canNotifyHoraLibreForAno = (idAno: number): boolean => {
    if (!canManage || !idAno) return false;
    if (!anos.some((a) => a.idAno === idAno)) return false;
    if (currentUser?.rol === 'coordinador_seccional') {
      const assigned = currentUser.anosAsignados || [];
      return assigned.includes(idAno);
    }
    return true;
  };

  const openHoraLibreModal = (preset?: {
    idAno: number;
    idSeccion: number;
    idMateria: number;
    idHorario?: number | null;
    idDocenteTitular?: number | null;
    horaBloque?: string;
    lockClassSelection?: boolean;
  }) => {
    if (isVacationNoLapso) {
      setHoraLibreToast({
        type: 'error',
        message:
          'No hay un lapso escolar activo (vacaciones o receso escolar). Las notificaciones de hora libre están pausadas hasta iniciar el próximo lapso.',
      });
      return;
    }
    const fallbackAno = preset?.idAno || selectedAnoId || availableAnos[0]?.idAno || 1;
    const secsForAno = secciones.filter((s) => s.idAno === fallbackAno);
    const matsForAno = materias.filter((m) => m.idAno === fallbackAno);
    const fallbackSeccion =
      preset?.idSeccion ||
      (selectedSeccionId > 0 && secsForAno.some((s) => s.idSeccion === selectedSeccionId)
        ? selectedSeccionId
        : secsForAno[0]?.idSeccion || 0);
    const fallbackMateria = preset?.idMateria || matsForAno[0]?.idMateria || 0;

    setHoraLibreModalError(null);
    setHoraLibreForm({
      idAno: fallbackAno,
      idSeccion: fallbackSeccion,
      idMateria: fallbackMateria,
      idHorario: preset?.idHorario ?? null,
      idDocenteTitular: preset?.idDocenteTitular ?? null,
      horaBloque: preset?.horaBloque || '',
      descripcion:
        'Hora libre: el docente no está dando la clase programada y no tiene suplente activo asignado.',
      lockClassSelection: Boolean(preset?.lockClassSelection),
    });
    setHoraLibreModalOpen(true);
  };

  const handleConfirmHoraLibre = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingHoraLibre) return;

    if (isVacationNoLapso) {
      setHoraLibreModalError(
        'No hay un lapso escolar activo (vacaciones o receso escolar). Las notificaciones están pausadas hasta activar el próximo lapso.'
      );
      return;
    }

    if (!horaLibreForm.idAno || !horaLibreForm.idSeccion || !horaLibreForm.idMateria) {
      setHoraLibreModalError('Seleccione un año escolar, sección y asignatura válidos.');
      return;
    }

    const activeSup = getActiveSuplenciaForClass({
      idMateria: horaLibreForm.idMateria,
      idAno: horaLibreForm.idAno,
      idSeccion: horaLibreForm.idSeccion,
      idDocenteTitular: horaLibreForm.idDocenteTitular,
    });
    if (activeSup) {
      setHoraLibreModalError(
        `No corresponde notificar hora libre: el docente suplente ${activeSup.suplenteNombre || ''} ${activeSup.suplenteApellidos || ''} tiene una suplencia activa asignada para esta clase.`
          .replace(/\s+/g, ' ')
          .trim()
      );
      return;
    }

    setSendingHoraLibre(true);
    setHoraLibreModalError(null);
    setHoraLibreToast(null);
    try {
      const res = await notifyHoraLibre({
        idAno: horaLibreForm.idAno,
        idSeccion: horaLibreForm.idSeccion,
        idMateria: horaLibreForm.idMateria,
        idHorario: horaLibreForm.idHorario,
        idDocenteTitular: horaLibreForm.idDocenteTitular,
        horaBloque: horaLibreForm.horaBloque.trim() || null,
        descripcion: horaLibreForm.descripcion.trim() || null,
      });
      setHoraLibreModalOpen(false);
      setHoraLibreToast({
        type: 'success',
        message: res.mensaje,
      });
    } catch (err: any) {
      setHoraLibreModalError(err?.message || 'No se pudo enviar la notificación de hora libre.');
    } finally {
      setSendingHoraLibre(false);
    }
  };

  return (
    <div className="space-y-3.5 sm:space-y-4 lg:space-y-6">
      {/* 1. Radar en Tiempo Real "En Clase Ahora" & Receso */}
      <div className="bg-white dark:bg-[#121212] rounded-2xl lg:rounded-3xl p-3.5 sm:p-4 lg:p-6 border border-slate-200 dark:border-[#27272A] shadow-sm relative overflow-hidden transition-colors">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-2.5 lg:gap-4 pb-3 lg:pb-5 border-b border-slate-100 dark:border-[#27272A]">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 sm:w-10 sm:h-10 lg:w-12 lg:h-12 rounded-xl lg:rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-100 dark:border-indigo-800/60 shrink-0">
              <Compass className="w-5 h-5 lg:w-6 lg:h-6 animate-spin-slow" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <h2 className="text-sm sm:text-base lg:text-lg font-bold text-slate-900 dark:text-[#F4F4F5] tracking-tight">
                  Radar Académico en Tiempo Real
                </h2>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  · En Vivo
                </span>
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-[#A1A1AA] mt-0.5 hidden sm:block">
                Detección automática de la clase activa o receso según la hora oficial
              </p>
            </div>
          </div>

          {/* Clock & Simulation Switch */}
          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
            <div className="flex items-center space-x-1.5 bg-slate-50 dark:bg-[#181818] px-2.5 py-1.5 lg:px-3.5 lg:py-2 rounded-xl lg:rounded-2xl border border-slate-200 dark:border-[#27272A]">
              <Clock className="w-3.5 h-3.5 lg:w-4 lg:h-4 text-indigo-600 dark:text-indigo-400" />
              <span className="font-mono tabular-nums font-bold text-xs lg:text-sm text-slate-800 dark:text-[#F4F4F5]">
                {activeDay}, {activeTime}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setUseSimulation(!useSimulation)}
              className={`flex items-center space-x-1.5 px-2.5 py-1.5 lg:px-3.5 lg:py-2 rounded-xl lg:rounded-2xl text-xs font-bold transition-all cursor-pointer border min-h-[36px] ${
                useSimulation
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700/60 shadow-2xs'
                  : 'bg-slate-100 dark:bg-[#181818] text-slate-700 dark:text-zinc-300 border-slate-200 dark:border-[#27272A] hover:bg-slate-200 dark:hover:bg-[#222222]'
              }`}
            >
              <Sliders className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>{useSimulation ? 'Simulación Activa' : 'Simular Hora'}</span>
            </button>
          </div>
        </div>

        {/* Simulation Controls Strip */}
        {useSimulation && (
          <div className="mt-4 p-4 rounded-2xl bg-amber-50/70 dark:bg-[#181818] border border-amber-200 dark:border-amber-900/40 flex flex-wrap items-center gap-4 animate-in fade-in duration-200">
            <div className="flex items-center gap-1 text-xs font-bold text-amber-900 dark:text-amber-300">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <span>Simulador de Horario:</span>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs text-amber-800 dark:text-amber-200 font-semibold">Día:</label>
              <select
                value={simulatedDay}
                onChange={(e) => setSimulatedDay(e.target.value)}
                className="bg-white dark:bg-[#121212] border border-amber-300 dark:border-[#27272A] rounded-xl px-2.5 py-1 text-xs font-bold text-slate-800 dark:text-[#F4F4F5] focus:outline-none focus:border-amber-500"
              >
                {DIAS_SEMANA.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs text-amber-800 dark:text-amber-200 font-semibold">Hora:</label>
              <input
                type="time"
                value={simulatedTime}
                onChange={(e) => setSimulatedTime(e.target.value)}
                className="bg-white dark:bg-[#121212] border border-amber-300 dark:border-[#27272A] rounded-xl px-2.5 py-1 text-xs font-bold text-slate-800 dark:text-[#F4F4F5] font-mono focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>
        )}

        {isVacationNoLapso && (
          <div className="mt-4 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 shrink-0">
                <CalendarOff className="w-5 h-5" />
              </div>
              <div className="space-y-0.5 text-xs">
                <p className="font-extrabold">
                  Período de Vacaciones o Receso Escolar (Notificaciones Pausadas)
                </p>
                <p className="text-amber-800 dark:text-amber-300/90 leading-relaxed">
                  No hay un lapso escolar activo. Las alertas automáticas y manuales (horas libres, recesos, salidas e hitos) y el pase de asistencia están pausados; puede seguir planificando y editando la malla horaria.
                </p>
              </div>
            </div>
            {onOpenLapsosConfig && canManageGlobalScheduleTools && (
              <button
                type="button"
                onClick={onOpenLapsosConfig}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shrink-0 self-start sm:self-center cursor-pointer transition-colors"
              >
                Activar Lapso Escolar
              </button>
            )}
          </div>
        )}

        {/* Live Status Card: Recess OR Active Class OR Free Block */}
        <div className="mt-3.5 lg:mt-5">
          {liveClassStatus?.isRecess ? (
            <div className="p-3.5 sm:p-4 lg:p-5 rounded-xl lg:rounded-2xl bg-amber-50/90 dark:bg-[#181818] border border-amber-200 dark:border-amber-900/50 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 lg:gap-4">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center border border-amber-200 dark:border-amber-800/50 shrink-0">
                  <Coffee className="w-5 h-5 lg:w-6 lg:h-6 text-amber-600 dark:text-amber-400" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                    <span className="font-bold text-amber-800 dark:text-amber-300">
                      Pausa Institucional
                    </span>
                    <span aria-hidden="true" className="text-amber-500">·</span>
                    <span className="font-mono tabular-nums font-bold text-amber-800 dark:text-amber-400">
                      {liveClassStatus.recess?.horaInicio} - {liveClassStatus.recess?.horaFin}
                    </span>
                  </div>
                  <h3 className="text-base lg:text-lg font-black text-amber-950 dark:text-[#F4F4F5] leading-snug">
                    {liveClassStatus.recess?.nombre}
                  </h3>
                  <p className="text-xs text-amber-800 dark:text-[#A1A1AA] line-clamp-1 sm:line-clamp-none">
                    {liveClassStatus.recess?.descripcion ||
                      'Los estudiantes y docentes se encuentran en receso pedagógico.'}
                  </p>
                </div>
              </div>

              <div className="hidden sm:block bg-white/90 dark:bg-[#121212] px-3 py-1.5 rounded-xl border border-amber-200 dark:border-[#27272A] text-center shrink-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-400">
                  Estado
                </p>
                <p className="font-bold text-xs text-amber-900 dark:text-[#F4F4F5]">Sin clases en curso</p>
              </div>
            </div>
          ) : liveClassStatus?.isActive && liveClassStatus.block ? (
            <div className="p-3.5 sm:p-4 lg:p-5 rounded-xl lg:rounded-2xl bg-gradient-to-r from-emerald-50 via-teal-50 to-indigo-50 dark:from-emerald-950/30 dark:via-[#181818] dark:to-indigo-950/30 border border-emerald-200 dark:border-emerald-500/30 shadow-xs">
              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 lg:gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center space-x-2">
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-emerald-600 text-white">
                      En Clase Ahora
                    </span>
                    <span className="text-xs font-mono tabular-nums font-bold text-slate-700 dark:text-[#A1A1AA]">
                      {liveClassStatus.block.horaInicio} - {liveClassStatus.block.horaFin}
                    </span>
                  </div>

                  <h3 className="text-lg sm:text-xl lg:text-2xl font-black tracking-tight text-slate-900 dark:text-[#F4F4F5] leading-snug">
                    {liveClassStatus.materia?.nombreMateria}
                  </h3>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-[#A1A1AA]">
                    <span className="font-semibold text-indigo-700 dark:text-indigo-400">
                      {anos.find((a) => a.idAno === liveClassStatus.block?.idAno)?.nombreNivel} · Secc.{' '}
                      {liveClassStatus.seccion?.nombreSeccion}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="flex items-center gap-1 font-medium">
                      <User className="w-3.5 h-3.5 text-slate-400 dark:text-[#71717A]" />
                      {liveClassStatus.teachersLabel}
                    </span>
                    {(() => {
                      const activeSup = getActiveSuplenciaForClass({
                        idMateria: liveClassStatus.block!.idMateria,
                        idAno: liveClassStatus.block!.idAno,
                        idSeccion: liveClassStatus.block!.idSeccion,
                        idDocenteTitular: liveClassStatus.block!.idDocente ?? null,
                      });
                      const showHoraLibreBtn =
                        !activeSup && canNotifyHoraLibreForAno(liveClassStatus.block!.idAno);

                      return (
                        <>
                          {(liveClassStatus.block!.esSuplencia || activeSup) && (
                            <span className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                              ·{' '}
                              {activeSup
                                ? `Suplencia: ${activeSup.suplenteNombre || ''} ${activeSup.suplenteApellidos || ''}`.trim()
                                : `Suplencia de: ${liveClassStatus.block!.docenteTitularNombre || 'Docente Titular'}`}
                            </span>
                          )}
                          {showHoraLibreBtn && (
                            <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                              · Sin suplente activo
                            </span>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 w-full md:w-auto">
                  {(() => {
                    const block = liveClassStatus.block!;
                    const activeSup = getActiveSuplenciaForClass({
                      idMateria: block.idMateria,
                      idAno: block.idAno,
                      idSeccion: block.idSeccion,
                      idDocenteTitular: block.idDocente ?? null,
                    });
                    if (activeSup || !canNotifyHoraLibreForAno(block.idAno)) return null;
                    return (
                      <button
                        type="button"
                        disabled={isVacationNoLapso}
                        onClick={() =>
                          openHoraLibreModal({
                            idAno: block.idAno,
                            idSeccion: block.idSeccion,
                            idMateria: block.idMateria,
                            idHorario: block.idHorario,
                            idDocenteTitular: block.idDocente ?? null,
                            horaBloque: `${block.horaInicio.slice(0, 5)} - ${block.horaFin.slice(0, 5)}`,
                            lockClassSelection: true,
                          })
                        }
                        title={
                          isVacationNoLapso
                            ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                            : 'Notificar hora libre a representantes'
                        }
                        className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white dark:text-slate-950 text-xs font-extrabold transition-all shadow-sm flex items-center space-x-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[38px]"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{isVacationNoLapso ? 'Alertas en pausa' : 'Notificar hora libre'}</span>
                      </button>
                    );
                  })()}

                  {onGoToAttendance && liveClassStatus.block && (
                    <button
                      type="button"
                      disabled={isVacationNoLapso}
                      onClick={() =>
                        onGoToAttendance(
                          liveClassStatus.block!.idMateria,
                          liveClassStatus.block!.idSeccion
                        )
                      }
                      title={
                        isVacationNoLapso
                          ? 'Pase de asistencia pausado: no hay un lapso escolar activo'
                          : 'Ir al Pase de Asistencia'
                      }
                      className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-md dark:shadow-none flex items-center space-x-1.5 shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[38px]"
                    >
                      <span>{isVacationNoLapso ? 'Asistencia en pausa' : 'Ir al Pase de Asistencia'}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Progress Bar */}
              <div className="mt-3 pt-2.5 lg:mt-4 lg:pt-3.5 border-t border-emerald-100 dark:border-[#27272A]">
                <div className="flex items-center justify-between text-[11px] lg:text-xs font-semibold text-slate-600 dark:text-[#A1A1AA] mb-1 tabular-nums">
                  <span>Progreso del bloque: {liveClassStatus.progressPercent}%</span>
                  <span>{liveClassStatus.remaining} min restantes</span>
                </div>
                <div className="w-full bg-white/80 dark:bg-[#27272A] rounded-full h-1.5 lg:h-2 overflow-hidden border border-emerald-200 dark:border-[#3F3F46]">
                  <div
                    className="bg-emerald-500 dark:bg-emerald-400 h-full rounded-full transition-all duration-500"
                    style={{ width: `${liveClassStatus.progressPercent}%` }}
                  ></div>
                </div>
              </div>
            </div>
          ) : liveClassStatus?.isSalida && liveClassStatus.salida ? (
            <div className="p-3.5 sm:p-4 lg:p-5 rounded-xl lg:rounded-2xl bg-sky-50/90 dark:bg-[#181818] border border-sky-200 dark:border-sky-900/50 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 lg:gap-4">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-xl bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-400 flex items-center justify-center border border-sky-200 dark:border-sky-800/50 shrink-0">
                  <DoorOpen className="w-5 h-5 lg:w-6 lg:h-6 text-sky-600 dark:text-sky-400" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                    <span className="font-bold text-sky-800 dark:text-sky-300">
                      Hora de Salida Institucional
                    </span>
                    <span aria-hidden="true" className="text-sky-500">·</span>
                    <span className="font-mono tabular-nums font-bold text-sky-800 dark:text-sky-400">
                      {liveClassStatus.salida.horaSalida.slice(0, 5)}
                    </span>
                    <span aria-hidden="true" className="text-sky-500">·</span>
                    <span className="font-semibold text-sky-700 dark:text-sky-300">
                      {liveClassStatus.salida.nombreNivel || 'Toda la institución'}
                    </span>
                  </div>
                  <h3 className="text-base lg:text-lg font-black text-sky-950 dark:text-[#F4F4F5] leading-snug">
                    {liveClassStatus.salida.nombre}
                  </h3>
                  <p className="text-xs text-sky-800 dark:text-[#A1A1AA] line-clamp-1 sm:line-clamp-none">
                    {liveClassStatus.salida.descripcion ||
                      'Jornada académica finalizada. Los representantes reciben alerta push al llegar la hora de salida.'}
                  </p>
                </div>
              </div>

              {canManageGlobalScheduleTools && (
                <button
                  type="button"
                  onClick={() => handleNotifySalida(liveClassStatus.salida!.idSalida)}
                  disabled={
                    isVacationNoLapso || notifyingSalidaId === liveClassStatus.salida.idSalida
                  }
                  title={
                    isVacationNoLapso
                      ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                      : 'Notificar Salida por Push'
                  }
                  className="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold transition-all shadow-sm flex items-center space-x-1.5 shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[38px]"
                >
                  {notifyingSalidaId === liveClassStatus.salida.idSalida ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <BellRing className="w-4 h-4" />
                  )}
                  <span>{isVacationNoLapso ? 'Salida en pausa' : 'Notificar Salida por Push'}</span>
                </button>
              )}
            </div>
          ) : liveClassStatus?.isEntrada && liveClassStatus.entrada ? (
            <div className="p-3.5 sm:p-4 lg:p-5 rounded-xl lg:rounded-2xl bg-emerald-50/90 dark:bg-[#181818] border border-emerald-200 dark:border-emerald-900/50 shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 lg:gap-4">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 flex items-center justify-center border border-emerald-200 dark:border-emerald-800/50 shrink-0">
                  <LogIn className="w-5 h-5 lg:w-6 lg:h-6 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                    <span className="font-bold text-emerald-800 dark:text-emerald-300">
                      Hora de Entrada Institucional
                    </span>
                    <span aria-hidden="true" className="text-emerald-500">·</span>
                    <span className="font-mono tabular-nums font-bold text-emerald-800 dark:text-emerald-400">
                      {liveClassStatus.entrada.horaEntrada.slice(0, 5)}
                    </span>
                    <span aria-hidden="true" className="text-emerald-500">·</span>
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                      {liveClassStatus.entrada.nombreNivel || 'Toda la institución'}
                    </span>
                  </div>
                  <h3 className="text-base lg:text-lg font-black text-emerald-950 dark:text-[#F4F4F5] leading-snug">
                    {liveClassStatus.entrada.nombre}
                  </h3>
                  <p className="text-xs text-emerald-800 dark:text-[#A1A1AA] line-clamp-1 sm:line-clamp-none">
                    {liveClassStatus.entrada.descripcion ||
                      'Inicio de la jornada escolar. Los representantes reciben alerta push y aviso en Telegram al llegar la hora de entrada.'}
                  </p>
                </div>
              </div>

              {canManageGlobalScheduleTools && (
                <button
                  type="button"
                  onClick={() => handleNotifyEntrada(liveClassStatus.entrada!.idEntrada)}
                  disabled={
                    isVacationNoLapso || notifyingEntradaId === liveClassStatus.entrada.idEntrada
                  }
                  title={
                    isVacationNoLapso
                      ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                      : 'Notificar Entrada por Push'
                  }
                  className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-sm flex items-center space-x-1.5 shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[38px]"
                >
                  {notifyingEntradaId === liveClassStatus.entrada.idEntrada ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <BellRing className="w-4 h-4" />
                  )}
                  <span>{isVacationNoLapso ? 'Entrada en pausa' : 'Notificar Entrada por Push'}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="px-4 py-3.5 sm:py-4 lg:py-6 rounded-xl lg:rounded-2xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] flex items-center justify-center gap-3 text-left sm:text-center sm:flex-col sm:gap-1">
              <Clock className="w-5 h-5 lg:w-7 lg:h-7 text-slate-400 dark:text-[#71717A] shrink-0" />
              <div>
                <h4 className="text-xs sm:text-sm font-bold text-slate-700 dark:text-[#F4F4F5]">
                  No hay clases programadas en este momento
                </h4>
                <p className="text-[11px] sm:text-xs text-slate-500 dark:text-[#A1A1AA]">
                  Para el año y sección seleccionados ({activeDay}, {activeTime})
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Toast de confirmación de notificación de Hora Libre */}
      {horaLibreToast && (
        <div
          className={`p-4 rounded-2xl flex items-center justify-between gap-3 border shadow-xs ${
            horaLibreToast.type === 'success'
              ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-950 dark:text-amber-200'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2.5 text-xs font-bold">
            {horaLibreToast.type === 'success' ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            )}
            <span>{horaLibreToast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setHoraLibreToast(null)}
            className="text-xs font-bold px-2 py-0.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2. Malla Semanal Interactiva & Gestión de Conflictos */}
      <div className="bg-white dark:bg-[#121212] rounded-2xl lg:rounded-3xl p-3.5 sm:p-4 lg:p-6 border border-slate-200 dark:border-[#27272A] shadow-sm transition-colors">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3.5 lg:pb-5 border-b border-slate-100 dark:border-[#27272A]">
          <div>
            <h2 className="text-base lg:text-lg font-bold text-slate-900 dark:text-[#F4F4F5] tracking-tight">
              Malla Horaria Semanal Oficial
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-[#A1A1AA] hidden sm:block">
              Distribución visual por días con detección inteligente de cruces de sección, docentes, entrada, recesos y salida institucional
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <ReloadTableButton
              size="md"
              onReload={handleReloadSchedule}
              loading={loading || reloading}
            />
            {canManageGlobalScheduleTools && (
              <>
                <button
                  type="button"
                  onClick={handleAutoResolve}
                  disabled={autoResolving}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-xs font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800 transition-colors flex items-center space-x-1.5 cursor-pointer shadow-2xs disabled:opacity-50 whitespace-nowrap"
                  title="Resolver automáticamente cualquier solapamiento o choque de materias, secciones, docentes, entrada, recesos o salida"
                >
                  <Wand2 className={`w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 ${autoResolving ? 'animate-spin' : ''}`} />
                  <span>{autoResolving ? 'Resolviendo...' : 'Auto-Resolver'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => openEntradaModal()}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-xs font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800 transition-colors flex items-center space-x-1.5 cursor-pointer shadow-2xs whitespace-nowrap"
                  title="Configurar hora oficial de entrada y notificación push / Telegram"
                >
                  <LogIn className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Entrada ({entradasList.length})</span>
                </button>

                <button
                  type="button"
                  onClick={() => openRecessModal()}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-xs font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200 dark:border-amber-800 transition-colors flex items-center space-x-1.5 cursor-pointer shadow-2xs whitespace-nowrap"
                  title="Configurar bloques de receso escolar institucional"
                >
                  <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Recesos ({recesosList.length})</span>
                </button>

                <button
                  type="button"
                  onClick={() => openSalidaModal()}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-xs font-bold text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 dark:hover:bg-sky-900/60 border border-sky-200 dark:border-sky-800 transition-colors flex items-center space-x-1.5 cursor-pointer shadow-2xs whitespace-nowrap"
                  title="Configurar hora oficial de salida y notificación push"
                >
                  <DoorOpen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                  <span>Salida ({salidasList.length})</span>
                </button>
              </>
            )}

            {canManage && anos.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={isVacationNoLapso}
                  onClick={() => openHoraLibreModal()}
                  className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-xs font-bold text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200 dark:border-amber-800 transition-colors flex items-center space-x-1.5 cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  title={
                    isVacationNoLapso
                      ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                      : 'Notificar hora libre a representantes cuando el docente no está impartiendo su clase y no tiene suplente activo'
                  }
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>{isVacationNoLapso ? 'Hora Libre (Pausa)' : 'Hora Libre'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => openModal()}
                  className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-all shadow-md shadow-indigo-100 dark:shadow-none flex items-center space-x-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>Nuevo Bloque</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Auto-Resolve Toast Notification */}
        {autoResolveToast && (
          <div
            className={`mt-3 p-3 rounded-xl flex items-center justify-between border ${
              autoResolveToast.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center space-x-2 text-xs font-bold">
              {autoResolveToast.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              )}
              <span>{autoResolveToast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setAutoResolveToast(null)}
              className="text-xs font-bold px-2 py-0.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Entry Push Dispatch Toast */}
        {entradaPushToast && (
          <div
            className={`mt-3 p-3 rounded-xl flex items-center justify-between border ${
              entradaPushToast.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center space-x-2 text-xs font-bold">
              {entradaPushToast.type === 'success' ? (
                <BellRing className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              )}
              <span>{entradaPushToast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setEntradaPushToast(null)}
              className="text-xs font-bold px-2 py-0.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Departure Push Dispatch Toast */}
        {salidaPushToast && (
          <div
            className={`mt-3 p-3 rounded-xl flex items-center justify-between border ${
              salidaPushToast.type === 'success'
                ? 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center space-x-2 text-xs font-bold">
              {salidaPushToast.type === 'success' ? (
                <BellRing className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              )}
              <span>{salidaPushToast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setSalidaPushToast(null)}
              className="text-xs font-bold px-2 py-0.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Slim Unified Institutional Entry, Recesses & Departure Strip */}
        {(entradasList.length > 0 || recesosList.length > 0 || salidasList.length > 0) && (
          <div className="mt-3 px-3 py-2 rounded-xl bg-slate-50/90 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
            {entradasList.map((ent) => (
              <div
                key={`strip-ent-${ent.idEntrada}`}
                className={`inline-flex items-center gap-1.5 ${
                  ent.activo !== false
                    ? 'text-emerald-800 dark:text-emerald-300'
                    : 'text-slate-400 dark:text-zinc-500 line-through'
                }`}
                title={ent.descripcion || ent.nombre}
              >
                <LogIn className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-semibold">{ent.nombre}</span>
                <span className="font-mono tabular-nums font-bold">{ent.horaEntrada.slice(0, 5)}</span>
                <span className="text-slate-500 dark:text-zinc-400">
                  · {ent.nombreNivel || 'General'}
                </span>
                {canManageGlobalScheduleTools && ent.activo !== false && (
                  <button
                    type="button"
                    onClick={() => handleNotifyEntrada(ent.idEntrada)}
                    disabled={isVacationNoLapso || notifyingEntradaId === ent.idEntrada}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    title={
                      isVacationNoLapso
                        ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                        : 'Enviar notificación push y Telegram de hora de entrada ahora'
                    }
                  >
                    {notifyingEntradaId === ent.idEntrada ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <Send className="w-2.5 h-2.5" />
                    )}
                    <span>{isVacationNoLapso ? 'Pausa' : 'Avisar'}</span>
                  </button>
                )}
              </div>
            ))}

            {entradasList.length > 0 && (recesosList.length > 0 || salidasList.length > 0) && (
              <span className="text-slate-300 dark:text-zinc-700 hidden sm:inline" aria-hidden="true">|</span>
            )}

            {recesosList.map((rec) => (
              <div
                key={`strip-rec-${rec.idReceso}`}
                className={`inline-flex items-center gap-1.5 ${
                  rec.activo !== false
                    ? 'text-amber-800 dark:text-amber-300'
                    : 'text-slate-400 dark:text-zinc-500 line-through'
                }`}
                title={rec.descripcion || rec.nombre}
              >
                <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="font-semibold">{rec.nombre}</span>
                <span className="font-mono tabular-nums font-bold">
                  {rec.horaInicio.slice(0, 5)}–{rec.horaFin.slice(0, 5)}
                </span>
              </div>
            ))}

            {recesosList.length > 0 && salidasList.length > 0 && (
              <span className="text-slate-300 dark:text-zinc-700 hidden sm:inline" aria-hidden="true">|</span>
            )}

            {salidasList.map((sal) => (
              <div
                key={`strip-sal-${sal.idSalida}`}
                className={`inline-flex items-center gap-1.5 ${
                  sal.activo !== false
                    ? 'text-sky-800 dark:text-sky-300'
                    : 'text-slate-400 dark:text-zinc-500 line-through'
                }`}
                title={sal.descripcion || sal.nombre}
              >
                <DoorOpen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                <span className="font-semibold">{sal.nombre}</span>
                <span className="font-mono tabular-nums font-bold">{sal.horaSalida.slice(0, 5)}</span>
                <span className="text-slate-500 dark:text-zinc-400">
                  · {sal.nombreNivel || 'General'}
                </span>
                {canManageGlobalScheduleTools && sal.activo !== false && (
                  <button
                    type="button"
                    onClick={() => handleNotifySalida(sal.idSalida)}
                    disabled={isVacationNoLapso || notifyingSalidaId === sal.idSalida}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    title={
                      isVacationNoLapso
                        ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                        : 'Enviar notificación push de hora de salida ahora a los representantes'
                    }
                  >
                    {notifyingSalidaId === sal.idSalida ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <Send className="w-2.5 h-2.5" />
                    )}
                    <span>{isVacationNoLapso ? 'Pausa' : 'Avisar'}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Filters Bar: Año, Sección, Docente */}
        <div className="mt-3 p-2.5 sm:p-3 rounded-xl lg:rounded-2xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A]">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                Año Escolar
              </label>
              <select
                value={selectedAnoId}
                onChange={(e) => {
                  const newAno = Number(e.target.value);
                  setSelectedAnoId(newAno);
                  const firstSec = secciones.find((s) => s.idAno === newAno)?.idSeccion || 0;
                  setSelectedSeccionId(firstSec);
                }}
                className="w-full px-2.5 py-1.5 sm:py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-white dark:bg-[#121212] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer min-h-[36px]"
              >
                {availableAnos.length === 0 ? (
                  <option value={0}>Sin años escolares asignados</option>
                ) : (
                  availableAnos.map((a) => (
                    <option key={a.idAno} value={a.idAno}>
                      {a.nombreNivel}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                Sección
              </label>
              <select
                value={selectedSeccionId}
                onChange={(e) => setSelectedSeccionId(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 sm:py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-white dark:bg-[#121212] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer min-h-[36px]"
              >
                <option value={0}>Todas las secciones</option>
                {availableSecciones.map((s) => (
                  <option key={s.idSeccion} value={s.idSeccion}>
                    Sección {s.nombreSeccion}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                Docente
              </label>
              <select
                value={selectedDocenteId}
                onChange={(e) => setSelectedDocenteId(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 sm:py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-white dark:bg-[#121212] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer min-h-[36px]"
              >
                <option value={0}>Todos los docentes</option>
                {availableDocentesFilter.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.nombre} {d.apellidos}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Loading / Error States */}
        {loading && horariosList.length === 0 && (
          <div className="py-12 text-center text-slate-400 dark:text-slate-500 text-xs">
            Cargando horarios escolares...
          </div>
        )}

        {error && (
          <div className="p-4 my-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Weekly Day Columns Grid */}
        {!(loading && horariosList.length === 0) && (
          <>
            {/* Mobile & Small Viewport (< md): 5-Day Segmented Tabs + Compact Timetable */}
            <div className="md:hidden mt-4 space-y-3">
              <div className="grid grid-cols-5 gap-1 p-1 bg-slate-100 dark:bg-[#181818] rounded-xl border border-slate-200 dark:border-[#27272A]">
                {DIAS_SEMANA.map((dia) => {
                  const isSelected = selectedDayTab === dia;
                  const isToday = dia === activeDay;
                  const count = filteredGridHorarios.filter((h) => h.diaSemana === dia).length;
                  return (
                    <button
                      key={dia}
                      type="button"
                      onClick={() => {
                        setSelectedDayTab(dia);
                        setExpandedScheduleBlockId(null);
                        setConfirmDeleteHorarioId(null);
                      }}
                      className={`min-h-[44px] py-1.5 px-1 rounded-lg text-center flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-white dark:bg-[#27272A] text-indigo-700 dark:text-indigo-300 shadow-2xs border border-slate-200/90 dark:border-[#3F3F46]'
                          : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      <span className="text-[11px] font-bold leading-none whitespace-nowrap">
                        {dia.slice(0, 3)}
                      </span>
                      <span className="text-[10px] font-mono tabular-nums leading-none opacity-80">
                        {count}
                        {isToday ? ' · Hoy' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Selected Day Compact Timetable (< md) */}
              {(() => {
                const dia = selectedDayTab;
                const dayBlocks = filteredGridHorarios
                  .filter((h) => h.diaSemana === dia)
                  .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                const isToday = dia === activeDay;
                const activeRecesos = recesosList
                  .filter((r) => r.activo !== false)
                  .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                const activeEntradas = entradasList
                  .filter((e) => e.activo !== false && (!e.idAno || e.idAno === selectedAnoId))
                  .sort((a, b) => a.horaEntrada.localeCompare(b.horaEntrada));
                const activeSalidas = salidasList
                  .filter((s) => s.activo !== false && (!s.idAno || s.idAno === selectedAnoId))
                  .sort((a, b) => a.horaSalida.localeCompare(b.horaSalida));

                const mobileTimelineItems: Array<
                  | { kind: 'class'; sortTime: string; block: Horario }
                  | { kind: 'recess'; sortTime: string; rec: RecesoInstitucional }
                > = [
                  ...dayBlocks.map((block) => ({
                    kind: 'class' as const,
                    sortTime: block.horaInicio.slice(0, 5),
                    block,
                  })),
                  ...activeRecesos.map((rec) => ({
                    kind: 'recess' as const,
                    sortTime: rec.horaInicio.slice(0, 5),
                    rec,
                  })),
                ].sort((a, b) => {
                  const cmp = a.sortTime.localeCompare(b.sortTime);
                  if (cmp !== 0) return cmp;
                  return a.kind === 'recess' && b.kind === 'class' ? -1 : a.kind === 'class' && b.kind === 'recess' ? 1 : 0;
                });

                return (
                  <div
                    className={`rounded-2xl border overflow-hidden transition-colors ${
                      isToday
                        ? 'border-indigo-300 dark:border-indigo-800 bg-white dark:bg-[#121212]'
                        : 'border-slate-200 dark:border-[#27272A] bg-white dark:bg-[#121212]'
                    }`}
                  >
                    <div className="px-3 py-2 bg-slate-50/90 dark:bg-[#181818] border-b border-slate-200 dark:border-[#27272A] flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-[#F4F4F5]">
                          {dia}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums">
                          · {dayBlocks.length} {dayBlocks.length === 1 ? 'bloque' : 'bloques'}
                        </span>
                      </div>
                      {isToday && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-600 text-white shrink-0">
                          Hoy
                        </span>
                      )}
                    </div>

                    {dayBlocks.length === 0 ? (
                      <div className="p-4 text-center space-y-2">
                        <p className="text-slate-500 dark:text-zinc-400 text-xs">
                          No hay materias programadas para el {dia} con los filtros actuales.
                        </p>
                        {(activeEntradas.length > 0 || activeRecesos.length > 0 || activeSalidas.length > 0) && (
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                            Aplica horario regular de entrada ({activeEntradas.length}), recesos ({activeRecesos.length}) y salida ({activeSalidas.length}).
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-[#27272A] sm:divide-y-0 sm:grid sm:grid-cols-2 sm:gap-2 sm:p-2.5 sm:bg-slate-50/60 sm:dark:bg-[#161618]">
                        {activeEntradas.map((ent) => (
                          <div
                            key={`mob-ent-${ent.idEntrada}`}
                            className="sm:col-span-2 px-3 py-1.5 sm:rounded-lg bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 sm:border sm:border-emerald-200/80 sm:dark:border-emerald-800/60 text-[11px] flex items-center justify-between gap-2"
                            title={ent.descripcion || ent.nombre}
                          >
                            <div className="flex items-center gap-1.5 font-semibold min-w-0">
                              <LogIn className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <span className="truncate">{ent.nombre}</span>
                              {ent.notificarPush && (
                                <span className="text-[10px] text-emerald-700 dark:text-emerald-300 shrink-0">
                                  · Push
                                </span>
                              )}
                            </div>
                            <span className="font-mono tabular-nums text-[11px] font-bold text-emerald-800 dark:text-emerald-300 shrink-0">
                              {ent.horaEntrada.slice(0, 5)}
                            </span>
                          </div>
                        ))}

                        {mobileTimelineItems.map((item) => {
                          if (item.kind === 'recess') {
                            const rec = item.rec;
                            return (
                              <div
                                key={`mob-rec-${dia}-${rec.idReceso}`}
                                className="sm:col-span-2 px-3 py-1.5 sm:rounded-lg bg-amber-50/90 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 sm:border sm:border-amber-200/80 sm:dark:border-amber-800/60 text-[11px] flex items-center justify-between gap-2"
                                title={rec.descripcion || rec.nombre}
                              >
                                <div className="flex items-center gap-1.5 font-semibold min-w-0">
                                  <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                  <span className="truncate">{rec.nombre}</span>
                                </div>
                                <span className="font-mono tabular-nums text-[11px] font-bold text-amber-800 dark:text-amber-300 shrink-0">
                                  {rec.horaInicio.slice(0, 5)}–{rec.horaFin.slice(0, 5)}
                                </span>
                              </div>
                            );
                          }

                          const block = item.block;
                          const teachersLabel = getTeachersLabelForMateria(
                            block.idMateria,
                            block.docenteTitularNombre || 'Docente asignado'
                          );
                          const activeSup = getActiveSuplenciaForClass({
                            idMateria: block.idMateria,
                            idAno: block.idAno,
                            idSeccion: block.idSeccion,
                            idDocenteTitular: block.idDocente ?? null,
                          });
                          const showHoraLibreBtn =
                            !activeSup && canNotifyHoraLibreForAno(block.idAno);
                          const isExpanded = expandedScheduleBlockId === block.idHorario;

                          return (
                            <div
                              key={`mob-block-${block.idHorario}`}
                              className="bg-white dark:bg-[#121212] sm:rounded-xl sm:border sm:border-slate-200/90 sm:dark:border-[#27272A] overflow-hidden"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setExpandedScheduleBlockId((prev) =>
                                    prev === block.idHorario ? null : block.idHorario
                                  );
                                  if (confirmDeleteHorarioId === block.idHorario) {
                                    setConfirmDeleteHorarioId(null);
                                  }
                                }}
                                aria-expanded={isExpanded}
                                className="w-full min-h-[48px] px-3 py-2 text-left flex items-center gap-2.5 hover:bg-slate-50/80 dark:hover:bg-[#181818] transition-colors cursor-pointer"
                              >
                                <div className="w-[46px] shrink-0 font-mono tabular-nums leading-tight">
                                  <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                                    {block.horaInicio.slice(0, 5)}
                                  </div>
                                  <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                                    {block.horaFin.slice(0, 5)}
                                  </div>
                                </div>

                                <div className="min-w-0 flex-1">
                                  <p className="font-bold text-[13px] text-slate-900 dark:text-[#F4F4F5] leading-snug truncate">
                                    {block.nombreMateria}
                                  </p>
                                  <p className="text-[11px] text-slate-600 dark:text-zinc-400 truncate mt-0.5">
                                    {teachersLabel}
                                    {selectedSeccionId === 0 && block.nombreSeccion
                                      ? ` · Secc. ${block.nombreSeccion}`
                                      : ''}
                                    {(block.esSuplencia || activeSup) ? ' · Suplencia' : ''}
                                  </p>
                                </div>

                                <ChevronRight
                                  className={`w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0 transition-transform duration-150 ${
                                    isExpanded ? 'rotate-90 text-indigo-600 dark:text-indigo-400' : ''
                                  }`}
                                />
                              </button>

                              {isExpanded && (
                                <div className="px-3 pb-2.5 pt-2 bg-slate-50/90 dark:bg-[#181818] border-t border-slate-100 dark:border-[#27272A] space-y-2 text-xs">
                                  <div className="space-y-0.5">
                                    <p className="font-bold text-slate-900 dark:text-[#F4F4F5]">
                                      {block.nombreMateria}
                                    </p>
                                    <p className="text-[11px] text-slate-600 dark:text-zinc-300 flex items-center gap-1.5">
                                      <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                      <span>{teachersLabel}</span>
                                    </p>
                                    {block.nombreSeccion && (
                                      <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono tabular-nums">
                                        Sección {block.nombreSeccion} · {block.horaInicio.slice(0, 5)} – {block.horaFin.slice(0, 5)}
                                      </p>
                                    )}
                                    {(block.esSuplencia || activeSup) && (
                                      <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                                        {activeSup
                                          ? `Suplencia activa: ${activeSup.suplenteNombre || ''} ${activeSup.suplenteApellidos || ''}`.trim()
                                          : `Supliendo a: ${block.docenteTitularNombre || 'Docente Titular'}`}
                                      </p>
                                    )}
                                  </div>

                                  {canManage && (
                                    <div className="pt-1.5 border-t border-slate-200/80 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-2">
                                      <div>
                                        {showHoraLibreBtn && (
                                          <button
                                            type="button"
                                            disabled={isVacationNoLapso}
                                            onClick={() =>
                                              openHoraLibreModal({
                                                idAno: block.idAno,
                                                idSeccion: block.idSeccion,
                                                idMateria: block.idMateria,
                                                idHorario: block.idHorario,
                                                idDocenteTitular: block.idDocente ?? null,
                                                horaBloque: `${block.horaInicio.slice(0, 5)} - ${block.horaFin.slice(0, 5)}`,
                                                lockClassSelection: true,
                                              })
                                            }
                                            className="px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 border border-amber-200 dark:border-amber-800 transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                          >
                                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                            <span>{isVacationNoLapso ? 'Pausa' : 'Hora libre'}</span>
                                          </button>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => openModal(block)}
                                          className="px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs font-semibold text-slate-700 dark:text-zinc-200 bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors flex items-center gap-1 cursor-pointer"
                                        >
                                          <Edit2 className="w-3.5 h-3.5" />
                                          <span>Editar</span>
                                        </button>

                                        {confirmDeleteHorarioId === block.idHorario ? (
                                          <div className="flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() => handleDelete(block)}
                                              className="px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                                            >
                                              Borrar
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setConfirmDeleteHorarioId(null)}
                                              className="px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs font-bold bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-zinc-200 cursor-pointer"
                                            >
                                              No
                                            </button>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteHorarioId(block.idHorario)}
                                            className="px-2.5 py-1.5 min-h-[38px] rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/50 transition-colors flex items-center gap-1 cursor-pointer"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                            <span>Eliminar</span>
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}

                        {activeSalidas.map((sal) => (
                          <div
                            key={`mob-sal-${sal.idSalida}`}
                            className="sm:col-span-2 px-3 py-1.5 sm:rounded-lg bg-sky-50/90 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200 sm:border sm:border-sky-200/80 sm:dark:border-sky-800/60 text-[11px] flex items-center justify-between gap-2"
                            title={sal.descripcion || sal.nombre}
                          >
                            <div className="flex items-center gap-1.5 font-semibold min-w-0">
                              <DoorOpen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span className="truncate">{sal.nombre}</span>
                              {sal.notificarPush && (
                                <span className="text-[10px] text-sky-700 dark:text-sky-300 shrink-0">
                                  · Push
                                </span>
                              )}
                            </div>
                            <span className="font-mono tabular-nums text-[11px] font-bold text-sky-800 dark:text-sky-300 shrink-0">
                              {sal.horaSalida.slice(0, 5)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Tablet (>= md) & Desktop (>= lg): Compact 5-Day Weekly Columns */}
            <div className="hidden md:grid md:grid-cols-5 gap-2 lg:gap-3.5 mt-4 lg:mt-6">
              {DIAS_SEMANA.map((dia) => {
                const dayBlocks = filteredGridHorarios
                  .filter((h) => h.diaSemana === dia)
                  .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));

                const isToday = dia === activeDay;
                const activeRecesos = recesosList
                  .filter((r) => r.activo !== false)
                  .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                const activeEntradas = entradasList
                  .filter((e) => e.activo !== false && (!e.idAno || e.idAno === selectedAnoId))
                  .sort((a, b) => a.horaEntrada.localeCompare(b.horaEntrada));
                const activeSalidas = salidasList
                  .filter((s) => s.activo !== false && (!s.idAno || s.idAno === selectedAnoId))
                  .sort((a, b) => a.horaSalida.localeCompare(b.horaSalida));

                return (
                  <div
                    key={dia}
                    className={`rounded-xl lg:rounded-2xl border p-2 lg:p-3.5 flex flex-col transition-all min-w-0 ${
                      isToday
                        ? 'border-indigo-300 dark:border-indigo-800 bg-indigo-50/20 dark:bg-indigo-950/20 ring-1 lg:ring-2 ring-indigo-200 dark:ring-indigo-900/40'
                        : 'border-slate-200 dark:border-[#27272A] bg-slate-50/50 dark:bg-[#181818]'
                    }`}
                  >
                    <div className="flex items-center justify-between pb-1.5 mb-2 lg:pb-2.5 lg:mb-2.5 border-b border-slate-200/80 dark:border-[#27272A]">
                      <span className="font-extrabold text-xs lg:text-sm text-slate-800 dark:text-[#F4F4F5] truncate">
                        {dia}
                      </span>
                      {isToday && (
                        <span className="px-1.5 py-0.5 rounded-md text-[9px] lg:text-[10px] font-bold bg-indigo-600 text-white shrink-0">
                          Hoy
                        </span>
                      )}
                    </div>

                    {dayBlocks.length === 0 ? (
                      <div className="space-y-1.5 flex-1 flex flex-col justify-center items-center py-4 lg:py-6 text-center">
                        <p className="text-slate-500 dark:text-zinc-400 text-[11px] lg:text-xs">
                          Sin bloques
                        </p>
                        {(activeEntradas.length > 0 || activeRecesos.length > 0 || activeSalidas.length > 0) && (
                          <span className="text-[10px] text-slate-500 dark:text-zinc-400">
                            Entrada, recesos y salida vigentes
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1.5 lg:space-y-2 flex-1">
                        {activeEntradas.map((ent) => (
                          <div
                            key={`lg-ent-${ent.idEntrada}`}
                            className="py-1 px-2 rounded-lg bg-emerald-50/90 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 border border-emerald-200/80 dark:border-emerald-800/60 text-[10px] font-semibold flex items-center justify-between gap-1"
                            title={`${ent.nombre} (${ent.horaEntrada.slice(0, 5)})`}
                          >
                            <span className="inline-flex items-center gap-1 min-w-0">
                              <LogIn className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <span className="truncate">{ent.nombre}</span>
                            </span>
                            <span className="font-mono tabular-nums text-emerald-800 dark:text-emerald-300 shrink-0">
                              {ent.horaEntrada.slice(0, 5)}
                            </span>
                          </div>
                        ))}
                        {(() => {
                          const desktopTimelineItems: Array<
                            | { kind: 'class'; sortTime: string; block: Horario }
                            | { kind: 'recess'; sortTime: string; rec: RecesoInstitucional }
                          > = [
                            ...dayBlocks.map((block) => ({
                              kind: 'class' as const,
                              sortTime: block.horaInicio.slice(0, 5),
                              block,
                            })),
                            ...activeRecesos.map((rec) => ({
                              kind: 'recess' as const,
                              sortTime: rec.horaInicio.slice(0, 5),
                              rec,
                            })),
                          ].sort((a, b) => {
                            const cmp = a.sortTime.localeCompare(b.sortTime);
                            if (cmp !== 0) return cmp;
                            return a.kind === 'recess' && b.kind === 'class' ? -1 : a.kind === 'class' && b.kind === 'recess' ? 1 : 0;
                          });

                          return desktopTimelineItems.map((item) => {
                            if (item.kind === 'recess') {
                              const rec = item.rec;
                              return (
                                <div
                                  key={`rec-lg-${dia}-${rec.idReceso}`}
                                  className="py-1 px-2 rounded-lg bg-amber-50/90 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 border border-amber-200/80 dark:border-amber-800/60 text-[10px] font-semibold flex items-center justify-between gap-1"
                                  title={`${rec.nombre} (${rec.horaInicio.slice(0, 5)} - ${rec.horaFin.slice(0, 5)})`}
                                >
                                  <span className="inline-flex items-center gap-1 min-w-0">
                                    <Coffee className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <span className="truncate">{rec.nombre}</span>
                                  </span>
                                  <span className="font-mono tabular-nums text-amber-800 dark:text-amber-300 shrink-0">
                                    {rec.horaInicio.slice(0, 5)}–{rec.horaFin.slice(0, 5)}
                                  </span>
                                </div>
                              );
                            }

                            const block = item.block;
                            const teachersLabel = getTeachersLabelForMateria(
                              block.idMateria,
                              block.docenteTitularNombre || 'Docente asignado'
                            );
                            const activeSup = getActiveSuplenciaForClass({
                              idMateria: block.idMateria,
                              idAno: block.idAno,
                              idSeccion: block.idSeccion,
                              idDocenteTitular: block.idDocente ?? null,
                            });
                            const showHoraLibreBtn =
                              !activeSup && canNotifyHoraLibreForAno(block.idAno);
                            const isTabletExpanded = expandedScheduleBlockId === block.idHorario;

                            return (
                              <div
                                key={`lg-block-${block.idHorario}`}
                                className="p-2 lg:p-2.5 rounded-lg lg:rounded-xl bg-white dark:bg-[#121212] border border-slate-200/90 dark:border-[#27272A] shadow-2xs hover:shadow-sm transition-all relative"
                              >
                                <div
                                  onClick={() => {
                                    setExpandedScheduleBlockId((prev) =>
                                      prev === block.idHorario ? null : block.idHorario
                                    );
                                    if (confirmDeleteHorarioId === block.idHorario) {
                                      setConfirmDeleteHorarioId(null);
                                    }
                                  }}
                                  className="cursor-pointer lg:cursor-default"
                                >
                                  <div className="flex items-center justify-between gap-1 text-[10px] lg:text-[11px] font-bold text-indigo-700 dark:text-indigo-300 mb-0.5">
                                    <span className="font-mono tabular-nums">
                                      {block.horaInicio.slice(0, 5)}–{block.horaFin.slice(0, 5)}
                                    </span>
                                    {selectedSeccionId === 0 && block.nombreSeccion && (
                                      <span className="text-[9px] lg:text-[10px] font-bold px-1 py-0.5 rounded bg-slate-100 dark:bg-[#181818] text-slate-600 dark:text-zinc-300 border border-slate-200 dark:border-[#27272A] shrink-0">
                                        {block.nombreSeccion}
                                      </span>
                                    )}
                                  </div>

                                  <p className="font-bold text-[11px] lg:text-xs text-slate-900 dark:text-[#F4F4F5] leading-tight line-clamp-2">
                                    {block.nombreMateria}
                                  </p>

                                  <p className="text-[10px] lg:text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5 flex items-center gap-1 min-w-0">
                                    <User className="w-2.5 h-2.5 lg:w-3 lg:h-3 text-slate-400 shrink-0" />
                                    <span className="truncate">{teachersLabel}</span>
                                  </p>

                                  {(block.esSuplencia || activeSup) && (
                                    <p className="mt-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300 truncate">
                                      {activeSup
                                        ? `Supl: ${activeSup.suplenteNombre || ''} ${activeSup.suplenteApellidos || ''}`.trim()
                                        : `Supl. de ${block.docenteTitularNombre || 'Titular'}`}
                                    </p>
                                  )}
                                </div>

                                {/* Tablet (md to < lg): Tap-to-open compact actions to avoid tall cards */}
                                {canManage && isTabletExpanded && (
                                  <div className="lg:hidden mt-1.5 pt-1.5 border-t border-slate-100 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-1">
                                    {showHoraLibreBtn && (
                                      <button
                                        type="button"
                                        disabled={isVacationNoLapso}
                                        onClick={() =>
                                          openHoraLibreModal({
                                            idAno: block.idAno,
                                            idSeccion: block.idSeccion,
                                            idMateria: block.idMateria,
                                            idHorario: block.idHorario,
                                            idDocenteTitular: block.idDocente ?? null,
                                            horaBloque: `${block.horaInicio.slice(0, 5)} - ${block.horaFin.slice(0, 5)}`,
                                            lockClassSelection: true,
                                          })
                                        }
                                        className="px-1.5 py-1 rounded text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                        title="Notificar hora libre"
                                      >
                                        <AlertTriangle className="w-3 h-3 shrink-0" />
                                        <span>Libre</span>
                                      </button>
                                    )}
                                    <div className="flex items-center gap-1 ml-auto">
                                      <button
                                        type="button"
                                        onClick={() => openModal(block)}
                                        className="p-1.5 rounded text-slate-600 dark:text-zinc-300 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                                        title="Editar bloque"
                                      >
                                        <Edit2 className="w-3.5 h-3.5" />
                                      </button>
                                      {confirmDeleteHorarioId === block.idHorario ? (
                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => handleDelete(block)}
                                            className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white cursor-pointer"
                                          >
                                            Sí
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteHorarioId(null)}
                                            className="px-1 py-0.5 rounded text-[10px] font-bold bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-zinc-300 cursor-pointer"
                                          >
                                            ✕
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteHorarioId(block.idHorario)}
                                          className="p-1.5 rounded text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                                          title="Eliminar bloque"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {/* Desktop (>= lg): Always-visible compact actions */}
                                {canManage && (
                                  <div className="hidden lg:flex mt-2 pt-1.5 border-t border-slate-100 dark:border-[#27272A] items-center justify-between gap-1">
                                    <div>
                                      {showHoraLibreBtn && (
                                        <button
                                          type="button"
                                          disabled={isVacationNoLapso}
                                          onClick={() =>
                                            openHoraLibreModal({
                                              idAno: block.idAno,
                                              idSeccion: block.idSeccion,
                                              idMateria: block.idMateria,
                                              idHorario: block.idHorario,
                                              idDocenteTitular: block.idDocente ?? null,
                                              horaBloque: `${block.horaInicio.slice(0, 5)} - ${block.horaFin.slice(0, 5)}`,
                                              lockClassSelection: true,
                                            })
                                          }
                                          className="px-1.5 py-0.5 rounded-md text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 border border-amber-200 dark:border-amber-800 transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                          title={
                                            isVacationNoLapso
                                              ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                                              : 'Notificar hora libre (sin suplente activo)'
                                          }
                                        >
                                          <AlertTriangle className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                                          <span>{isVacationNoLapso ? 'Pausado' : 'Hora libre'}</span>
                                        </button>
                                      )}
                                    </div>
                                    <div className="flex items-center space-x-1">
                                      <button
                                        type="button"
                                        onClick={() => openModal(block)}
                                        className="p-1 rounded text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition-colors cursor-pointer"
                                        title="Editar bloque"
                                      >
                                        <Edit2 className="w-3.5 h-3.5" />
                                      </button>
                                      {confirmDeleteHorarioId === block.idHorario ? (
                                        <div className="flex items-center gap-1 animate-in fade-in duration-150">
                                          <button
                                            type="button"
                                            onClick={() => handleDelete(block)}
                                            className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                                          >
                                            Borrar
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setConfirmDeleteHorarioId(null)}
                                            className="px-1 py-0.5 rounded text-[10px] font-bold bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-slate-300 hover:bg-slate-300 cursor-pointer"
                                          >
                                            ✕
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteHorarioId(block.idHorario)}
                                          className="p-1 rounded text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                          title="Eliminar bloque"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          });
                        })()}

                        {activeSalidas.map((sal) => (
                          <div
                            key={`lg-sal-${sal.idSalida}`}
                            className="py-1 px-2 rounded-lg bg-sky-50/90 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200 border border-sky-200/80 dark:border-sky-800/60 text-[10px] font-semibold flex items-center justify-between gap-1"
                            title={`${sal.nombre} (${sal.horaSalida.slice(0, 5)})`}
                          >
                            <span className="inline-flex items-center gap-1 min-w-0">
                              <DoorOpen className="w-3 h-3 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span className="truncate">{sal.nombre}</span>
                            </span>
                            <span className="font-mono tabular-nums text-sky-800 dark:text-sky-300 shrink-0">
                              {sal.horaSalida.slice(0, 5)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* 3. Add / Edit Block Modal with LIVE Anticonflict Validator */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => {
            if (!formSaving) setModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-block-modal-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 dark:border-[#27272A] p-6 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272A] mb-4">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 rounded-xl">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="schedule-block-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    {editingHorario ? 'Modificar Bloque Horario' : 'Crear Nuevo Bloque Horario'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">
                    Sistema con validación inteligente anticonflicto en tiempo real
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Cerrar ventana"
                className="text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formMessage && (
              <div
                className={`p-3 rounded-xl mb-4 text-xs font-semibold flex items-center gap-2 ${
                  formMessage.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800'
                }`}
              >
                {formMessage.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                )}
                <span>{formMessage.text}</span>
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Año Escolar:
                  </label>
                  <select
                    value={form.idAno}
                    onChange={(e) => {
                      const newAno = Number(e.target.value);
                      const firstSec = secciones.find((s) => s.idAno === newAno)?.idSeccion || 0;
                      const firstMat = materias.find((m) => m.idAno === newAno)?.idMateria || 0;
                      setForm((prev) => ({
                        ...prev,
                        idAno: newAno,
                        idSeccion: firstSec,
                        idMateria: firstMat,
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] cursor-pointer"
                  >
                    {availableAnos.map((a) => (
                      <option key={a.idAno} value={a.idAno}>
                        {a.nombreNivel}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Sección:
                  </label>
                  <select
                    value={form.idSeccion}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, idSeccion: Number(e.target.value) }))
                    }
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] cursor-pointer"
                  >
                    {secciones
                      .filter((s) => s.idAno === form.idAno)
                      .map((s) => (
                        <option key={s.idSeccion} value={s.idSeccion}>
                          Sección {s.nombreSeccion}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Materia Asignada (Pensum Oficial):
                </label>
                <select
                  value={form.idMateria}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, idMateria: Number(e.target.value) }))
                  }
                  className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] cursor-pointer"
                >
                  {materias
                    .filter((m) => m.idAno === form.idAno)
                    .map((m) => (
                      <option key={m.idMateria} value={m.idMateria}>
                        {m.nombreMateria}
                      </option>
                    ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Día:
                  </label>
                  <select
                    value={form.diaSemana}
                    onChange={(e) => setForm((prev) => ({ ...prev, diaSemana: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] cursor-pointer"
                  >
                    {DIAS_SEMANA.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Hora Inicio:
                  </label>
                  <input
                    type="time"
                    value={form.horaInicio}
                    onChange={(e) => setForm((prev) => ({ ...prev, horaInicio: e.target.value }))}
                    className="w-full px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] font-mono text-slate-900 dark:text-[#F4F4F5]"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Hora Fin:
                  </label>
                  <input
                    type="time"
                    value={form.horaFin}
                    onChange={(e) => setForm((prev) => ({ ...prev, horaFin: e.target.value }))}
                    className="w-full px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] font-mono text-slate-900 dark:text-[#F4F4F5]"
                    required
                  />
                </div>
              </div>

              {/* Sugeridor reactivo de horarios libres (siempre disponible al crear/editar) */}
              <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/25 border border-indigo-200/80 dark:border-indigo-800/60 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                      <Lightbulb className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      <span>Bloques libres disponibles</span>
                    </span>
                    <select
                      value={suggestionDuration}
                      onChange={(e) => setSuggestionDuration(Number(e.target.value))}
                      aria-label="Duración del bloque sugerido"
                      className="px-2 py-1 rounded-lg text-[11px] font-bold border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-[#181818] text-indigo-900 dark:text-indigo-200 cursor-pointer"
                    >
                      <option value={30}>30 min</option>
                      <option value={45}>45 min</option>
                      <option value={60}>60 min</option>
                      <option value={90}>90 min</option>
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleLoadSuggestions()}
                    disabled={loadingSuggestions || !form.idAno || !form.idSeccion || !form.idMateria}
                    className="text-[11px] font-bold text-indigo-700 dark:text-indigo-200 bg-white dark:bg-[#181818] hover:bg-indigo-100/80 dark:hover:bg-indigo-950/70 border border-indigo-200 dark:border-indigo-700 px-3 py-1.5 rounded-xl flex items-center gap-1.5 cursor-pointer shadow-2xs disabled:opacity-50 transition-colors"
                  >
                    {loadingSuggestions ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 dark:text-indigo-400" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    )}
                    <span>{loadingSuggestions ? 'Calculando...' : 'Sugerir horarios libres'}</span>
                  </button>
                </div>

                {suggestionsError && (
                  <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{suggestionsError}</span>
                  </p>
                )}

                {suggestionsLoadedOnce && !loadingSuggestions && !suggestionsError && slotSuggestions.length === 0 && (
                  <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 bg-white/80 dark:bg-[#181818] px-3 py-2 rounded-xl border border-slate-200 dark:border-[#27272A]">
                    No se encontraron bloques libres de {suggestionDuration} min sin choques de sección, docente, receso ni salida. Prueba reducir la duración o revisar la malla semanal.
                  </p>
                )}

                {slotSuggestions.length > 0 && (
                  <div className="space-y-2 animate-in fade-in duration-150">
                    {(() => {
                      const sameDaySlots = slotSuggestions.filter((s) => s.diaSemana === form.diaSemana);
                      const otherDaySlots = slotSuggestions.filter((s) => s.diaSemana !== form.diaSemana);
                      const dayHolidayWarning = sameDaySlots.find((s) => s.esNoLaborable && s.motivoNoLaborable);

                      const renderSlotButton = (s: SlotSuggestion, idx: number, showDay: boolean) => {
                        const slotKey = `${s.diaSemana}-${s.horaInicio}-${s.horaFin}`;
                        const isApplied =
                          appliedSuggestionKey === slotKey ||
                          (form.diaSemana === s.diaSemana &&
                            form.horaInicio === s.horaInicio &&
                            form.horaFin === s.horaFin);

                        return (
                          <button
                            key={`${slotKey}-${idx}`}
                            type="button"
                            onClick={() => {
                              setForm((prev) => ({
                                ...prev,
                                diaSemana: s.diaSemana,
                                horaInicio: s.horaInicio,
                                horaFin: s.horaFin,
                              }));
                              setForceOverride(false);
                              setAppliedSuggestionKey(slotKey);
                            }}
                            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold cursor-pointer flex items-center gap-1.5 border transition-all shadow-2xs ${
                              isApplied
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : s.esNoLaborable
                                ? 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                                : 'bg-white dark:bg-[#181818] hover:bg-emerald-50 dark:hover:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                            }`}
                            title={
                              s.esNoLaborable && s.motivoNoLaborable
                                ? `Aplicar ${s.horaInicio} - ${s.horaFin} (${s.diaSemana} esta semana es no laborable: ${s.motivoNoLaborable})`
                                : `Aplicar bloque ${s.diaSemana} ${s.horaInicio} - ${s.horaFin}`
                            }
                          >
                            <Check className={`w-3 h-3 shrink-0 ${isApplied ? 'text-white' : 'text-emerald-600 dark:text-emerald-400'}`} />
                            <span className="font-mono">
                              {showDay ? `${s.diaSemana} ` : ''}
                              {s.horaInicio} - {s.horaFin}
                            </span>
                            {s.esNoLaborable && (
                              <span className="text-[9px] uppercase tracking-wide px-1 py-0.5 rounded bg-amber-200/80 dark:bg-amber-900/70 text-amber-900 dark:text-amber-200">
                                Feriado sem.
                              </span>
                            )}
                          </button>
                        );
                      };

                      return (
                        <>
                          {dayHolidayWarning && (
                            <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2.5 py-1.5 rounded-xl">
                              Nota (America/Caracas): El {form.diaSemana} ({dayHolidayWarning.fechaReferencia}) figura como no laborable ({dayHolidayWarning.motivoNoLaborable}); los bloques mostrados aplican para la malla semanal recurrente.
                            </p>
                          )}

                          {sameDaySlots.length > 0 ? (
                            <div className="space-y-1">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-900 dark:text-indigo-300">
                                Disponibles el {form.diaSemana} (clic para aplicar):
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {sameDaySlots.map((s, idx) => renderSlotButton(s, idx, false))}
                              </div>
                            </div>
                          ) : (
                            <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                              No quedan huecos libres el {form.diaSemana}. Alternativas en otros días:
                            </p>
                          )}

                          {otherDaySlots.length > 0 && (
                            <div className="space-y-1 pt-1 border-t border-indigo-200/60 dark:border-indigo-800/50">
                              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                                Otras opciones en la semana:
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {otherDaySlots.map((s, idx) => renderSlotButton(s, idx, true))}
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>

              {/* LIVE Anticonflict Feedback Card */}
              <div className="pt-1">
                {conflictChecking ? (
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#181818] text-slate-500 dark:text-[#A1A1AA] text-xs flex items-center gap-2">
                    <Clock className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                    <span>Verificando disponibilidad de sección, docente, entrada, recesos y salida...</span>
                  </div>
                ) : conflictResult?.hasConflict ? (
                  <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-rose-800 dark:text-rose-300">
                      <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                      <span>Conflicto de Horario Detectado:</span>
                    </div>

                    <ul className="space-y-1 pl-5 list-disc text-[11px] text-rose-700 dark:text-rose-300">
                      {conflictResult.conflicts.map((c, i) => (
                        <li key={i}>{c.message}</li>
                      ))}
                    </ul>

                    <div className="pt-2 border-t border-rose-200/80 dark:border-rose-800/60 flex items-center gap-2">
                      <input
                        type="checkbox"
                        id="overrideCheck"
                        checked={forceOverride}
                        onChange={(e) => setForceOverride(e.target.checked)}
                        className="rounded border-rose-300 text-rose-600 focus:ring-rose-500"
                      />
                      <label htmlFor="overrideCheck" className="text-[11px] font-bold text-rose-900 dark:text-rose-200 cursor-pointer">
                        Ignorar advertencia y forzar este bloque horario
                      </label>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span className="font-semibold">
                      Horario disponible: Sin colisión de sección, docente, entrada, recesos ni hora de salida.
                    </span>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-[#27272A] flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181818] transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={formSaving || (conflictResult?.hasConflict && !forceOverride)}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-md shadow-indigo-100 dark:shadow-none transition-all disabled:opacity-50 cursor-pointer"
                >
                  {formSaving ? 'Guardando...' : editingHorario ? 'Actualizar' : 'Crear Bloque'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Recess Management Modal */}
      {recessModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => {
            if (!savingRecess) setRecessModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="recess-modal-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 dark:border-[#27272A] p-6 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272A] mb-4">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 rounded-xl">
                  <Coffee className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="recess-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    Recesos Institucionales Oficiales
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">
                    Definición de pausas pedagógicas para toda la institución
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRecessModalOpen(false)}
                aria-label="Cerrar ventana de recesos"
                className="text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Recess Status Feedback Banner */}
            {recessMsg && (
              <div
                className={`mb-4 p-3 rounded-xl text-xs font-bold flex items-center justify-between border ${
                  recessMsg.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                }`}
              >
                <span>{recessMsg.text}</span>
                <button
                  type="button"
                  onClick={() => setRecessMsg(null)}
                  className="text-xs font-bold px-1.5 py-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* List of existing recesses */}
            <div className="space-y-2 mb-5">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Recesos Actuales ({recesosList.length}):
              </p>
              {recesosList.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 dark:border-[#27272A] text-center text-xs text-slate-400 dark:text-slate-500">
                  No hay recesos registrados actualmente.
                </div>
              ) : (
                recesosList.map((rec) => (
                  <div
                    key={rec.idReceso}
                    className="p-3 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xs text-slate-900 dark:text-[#F4F4F5]">{rec.nombre}</span>
                        <span className="font-mono text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                          {rec.horaInicio.slice(0, 5)} - {rec.horaFin.slice(0, 5)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleToggleRecess(rec.idReceso)}
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border cursor-pointer transition-all ${
                            rec.activo
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                              : 'bg-slate-200 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 border-slate-300 dark:border-[#3F3F46]'
                          }`}
                          title="Clic para activar o desactivar este receso"
                        >
                          {rec.activo ? '● Activo' : '○ Inactivo'}
                        </button>
                      </div>
                      {rec.descripcion && (
                        <p className="text-[11px] text-slate-500 dark:text-[#A1A1AA] mt-0.5">{rec.descripcion}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 self-end sm:self-auto">
                      <button
                        type="button"
                        onClick={() => openRecessModal(rec)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                        title="Editar"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>

                      {confirmDeleteRecesoId === rec.idReceso ? (
                        <div className="flex items-center gap-1 animate-in fade-in duration-150">
                          <button
                            type="button"
                            onClick={() => handleDeleteRecess(rec.idReceso)}
                            className="px-2 py-1 rounded-lg text-[10px] font-bold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer shadow-2xs"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteRecesoId(null)}
                            className="px-1.5 py-1 rounded-lg text-[10px] font-bold bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-slate-300 hover:bg-slate-300 cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteRecesoId(rec.idReceso)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          title="Eliminar este receso"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Form to create/edit recess */}
            <form onSubmit={handleSaveRecess} className="space-y-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <p className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                {editingRecess ? 'Editar Receso:' : 'Agregar Nuevo Receso:'}
              </p>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Nombre:</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Receso de la Mañana, Almuerzo"
                  value={recessForm.nombre}
                  onChange={(e) => setRecessForm({ ...recessForm, nombre: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Hora Inicio:
                  </label>
                  <input
                    type="time"
                    required
                    value={recessForm.horaInicio}
                    onChange={(e) => setRecessForm({ ...recessForm, horaInicio: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl text-xs font-mono font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Hora Fin:</label>
                  <input
                    type="time"
                    required
                    value={recessForm.horaFin}
                    onChange={(e) => setRecessForm({ ...recessForm, horaFin: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl text-xs font-mono font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Descripción (Opcional):
                </label>
                <input
                  type="text"
                  placeholder="Ej: Desayuno pedagógico y recreación"
                  value={recessForm.descripcion}
                  onChange={(e) => setRecessForm({ ...recessForm, descripcion: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <div className="pt-3 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setRecessModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  disabled={savingRecess}
                  className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {savingRecess ? 'Guardando...' : editingRecess ? 'Actualizar Receso' : 'Guardar Receso'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4.9 Institutional Entry Time (Hora de Entrada) Modal */}
      {entradaModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => {
            if (!savingEntrada) setEntradaModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="entrada-modal-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 dark:border-[#27272A] p-6 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272A] mb-4">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 rounded-xl">
                  <LogIn className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="entrada-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    Hora de Entrada Institucional
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">
                    Configuración de entrada escolar y notificaciones Push / Telegram
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEntradaModalOpen(false)}
                aria-label="Cerrar ventana de entradas"
                className="text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {entradaMsg && (
              <div
                className={`mb-4 p-3 rounded-xl text-xs font-bold flex items-center justify-between border ${
                  entradaMsg.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                }`}
              >
                <span>{entradaMsg.text}</span>
                <button
                  type="button"
                  onClick={() => setEntradaMsg(null)}
                  className="text-xs font-bold px-1.5 py-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* List of existing entry rules */}
            <div className="space-y-2 mb-5">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Horas de Entrada Configuradas ({entradasList.length}):
              </p>
              {entradasList.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 dark:border-[#27272A] text-center text-xs text-slate-400 dark:text-slate-500">
                  No hay horas de entrada registradas actualmente.
                </div>
              ) : (
                entradasList.map((ent) => (
                  <div
                    key={ent.idEntrada}
                    className="p-3 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xs text-slate-900 dark:text-[#F4F4F5]">{ent.nombre}</span>
                        <span className="font-mono text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">
                          {ent.horaEntrada.slice(0, 5)}
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white dark:bg-[#121212] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]">
                          {ent.nombreNivel || 'Toda la institución'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleToggleEntrada(ent.idEntrada)}
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border cursor-pointer transition-all ${
                            ent.activo
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                              : 'bg-slate-200 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 border-slate-300 dark:border-[#3F3F46]'
                          }`}
                          title="Clic para activar o desactivar esta hora de entrada"
                        >
                          {ent.activo ? '● Activa' : '○ Inactiva'}
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-slate-500 dark:text-[#A1A1AA]">
                        <span>
                          {ent.notificarPush ? '🔔 Push automático activado' : '🔕 Solo notificación manual'}
                        </span>
                        {ent.ultimaNotificacionFecha && (
                          <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                            • Último aviso: {ent.ultimaNotificacionFecha}{' '}
                            {ent.ultimaNotificacionHora || ''}
                          </span>
                        )}
                      </div>
                      {ent.descripcion && (
                        <p className="text-[11px] text-slate-500 dark:text-[#A1A1AA] mt-0.5">{ent.descripcion}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 self-end sm:self-auto shrink-0">
                      <button
                        type="button"
                        onClick={() => handleNotifyEntrada(ent.idEntrada)}
                        disabled={isVacationNoLapso || notifyingEntradaId === ent.idEntrada}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        title={
                          isVacationNoLapso
                            ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                            : 'Notificar ahora por Web Push y Telegram'
                        }
                      >
                        {notifyingEntradaId === ent.idEntrada ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <BellRing className="w-3 h-3" />
                        )}
                        <span>{isVacationNoLapso ? 'En pausa' : 'Notificar'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openEntradaModal(ent)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                        title="Editar"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>

                      {confirmDeleteEntradaId === ent.idEntrada ? (
                        <div className="flex items-center gap-1 animate-in fade-in duration-150">
                          <button
                            type="button"
                            onClick={() => handleDeleteEntrada(ent.idEntrada)}
                            className="px-2 py-1 rounded-lg text-[10px] font-bold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer shadow-2xs"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteEntradaId(null)}
                            className="px-1.5 py-1 rounded-lg text-[10px] font-bold bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-slate-300 hover:bg-slate-300 cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteEntradaId(ent.idEntrada)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          title="Eliminar esta hora de entrada"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Form to create/edit entry */}
            <form onSubmit={handleSaveEntrada} className="space-y-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <p className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                {editingEntrada ? 'Editar Hora de Entrada:' : 'Agregar Nueva Hora de Entrada:'}
              </p>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Nombre:</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Hora de Entrada Oficial, Entrada Turno Mañana"
                  value={entradaForm.nombre}
                  onChange={(e) => setEntradaForm({ ...entradaForm, nombre: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Hora de Entrada:
                  </label>
                  <input
                    type="time"
                    required
                    value={entradaForm.horaEntrada}
                    onChange={(e) => setEntradaForm({ ...entradaForm, horaEntrada: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl text-xs font-mono font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Alcance (Año Escolar):
                  </label>
                  <select
                    value={entradaForm.idAno ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setEntradaForm({ ...entradaForm, idAno: v > 0 ? v : null });
                    }}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] cursor-pointer"
                  >
                    <option value={0}>Toda la institución</option>
                    {anos.map((a) => (
                      <option key={a.idAno} value={a.idAno}>
                        {a.nombreNivel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={entradaForm.notificarPush}
                  onChange={(e) => setEntradaForm({ ...entradaForm, notificarPush: e.target.checked })}
                  className="rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                  Notificar automáticamente por Web Push y Telegram al llegar la hora de entrada
                </span>
              </label>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Descripción (Opcional):
                </label>
                <input
                  type="text"
                  placeholder="Ej: Apertura del portón e inicio de la jornada escolar"
                  value={entradaForm.descripcion}
                  onChange={(e) => setEntradaForm({ ...entradaForm, descripcion: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="pt-3 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setEntradaModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  disabled={savingEntrada}
                  className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {savingEntrada ? 'Guardando...' : editingEntrada ? 'Actualizar Entrada' : 'Guardar Entrada'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 5. Institutional Departure Time (Hora de Salida) Modal */}
      {salidaModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => {
            if (!savingSalida) setSalidaModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="salida-modal-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 dark:border-[#27272A] p-6 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272A] mb-4">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400 rounded-xl">
                  <DoorOpen className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="salida-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    Hora de Salida Institucional
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">
                    Configuración de salida escolar y notificaciones Push a representantes
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSalidaModalOpen(false)}
                aria-label="Cerrar ventana de salidas"
                className="text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {salidaMsg && (
              <div
                className={`mb-4 p-3 rounded-xl text-xs font-bold flex items-center justify-between border ${
                  salidaMsg.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                }`}
              >
                <span>{salidaMsg.text}</span>
                <button
                  type="button"
                  onClick={() => setSalidaMsg(null)}
                  className="text-xs font-bold px-1.5 py-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* List of existing departure rules */}
            <div className="space-y-2 mb-5">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Horas de Salida Configuradas ({salidasList.length}):
              </p>
              {salidasList.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 dark:border-[#27272A] text-center text-xs text-slate-400 dark:text-slate-500">
                  No hay horas de salida registradas actualmente.
                </div>
              ) : (
                salidasList.map((sal) => (
                  <div
                    key={sal.idSalida}
                    className="p-3 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-xs text-slate-900 dark:text-[#F4F4F5]">{sal.nombre}</span>
                        <span className="font-mono text-[11px] font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/60 px-2 py-0.5 rounded border border-sky-200 dark:border-sky-800">
                          {sal.horaSalida.slice(0, 5)}
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white dark:bg-[#121212] text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-[#27272A]">
                          {sal.nombreNivel || 'Toda la institución'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleToggleSalida(sal.idSalida)}
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border cursor-pointer transition-all ${
                            sal.activo
                              ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                              : 'bg-slate-200 dark:bg-[#27272A] text-slate-600 dark:text-slate-400 border-slate-300 dark:border-[#3F3F46]'
                          }`}
                          title="Clic para activar o desactivar esta hora de salida"
                        >
                          {sal.activo ? '● Activa' : '○ Inactiva'}
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-slate-500 dark:text-[#A1A1AA]">
                        <span>
                          {sal.notificarPush ? '🔔 Push automático activado' : '🔕 Solo notificación manual'}
                        </span>
                        {sal.ultimaNotificacionFecha && (
                          <span className="font-mono text-[10px] text-sky-700 dark:text-sky-400">
                            • Último aviso: {sal.ultimaNotificacionFecha}{' '}
                            {sal.ultimaNotificacionHora || ''}
                          </span>
                        )}
                      </div>
                      {sal.descripcion && (
                        <p className="text-[11px] text-slate-500 dark:text-[#A1A1AA] mt-0.5">{sal.descripcion}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 self-end sm:self-auto shrink-0">
                      <button
                        type="button"
                        onClick={() => handleNotifySalida(sal.idSalida)}
                        disabled={isVacationNoLapso || notifyingSalidaId === sal.idSalida}
                        className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[10px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        title={
                          isVacationNoLapso
                            ? 'Notificaciones pausadas: no hay un lapso escolar activo'
                            : 'Notificar ahora por Web Push a los representantes'
                        }
                      >
                        {notifyingSalidaId === sal.idSalida ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <BellRing className="w-3 h-3" />
                        )}
                        <span>{isVacationNoLapso ? 'En pausa' : 'Notificar'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openSalidaModal(sal)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
                        title="Editar"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>

                      {confirmDeleteSalidaId === sal.idSalida ? (
                        <div className="flex items-center gap-1 animate-in fade-in duration-150">
                          <button
                            type="button"
                            onClick={() => handleDeleteSalida(sal.idSalida)}
                            className="px-2 py-1 rounded-lg text-[10px] font-bold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer shadow-2xs"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSalidaId(null)}
                            className="px-1.5 py-1 rounded-lg text-[10px] font-bold bg-slate-200 dark:bg-[#27272A] text-slate-700 dark:text-slate-300 hover:bg-slate-300 cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSalidaId(sal.idSalida)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          title="Eliminar esta hora de salida"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Form to create/edit departure */}
            <form onSubmit={handleSaveSalida} className="space-y-3 pt-3 border-t border-slate-100 dark:border-[#27272A]">
              <p className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5]">
                {editingSalida ? 'Editar Hora de Salida:' : 'Agregar Nueva Hora de Salida:'}
              </p>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Nombre:</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Hora de Salida Oficial, Salida Turno Mañana"
                  value={salidaForm.nombre}
                  onChange={(e) => setSalidaForm({ ...salidaForm, nombre: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Hora de Salida:
                  </label>
                  <input
                    type="time"
                    required
                    value={salidaForm.horaSalida}
                    onChange={(e) => setSalidaForm({ ...salidaForm, horaSalida: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl text-xs font-mono font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Alcance (Año Escolar):
                  </label>
                  <select
                    value={salidaForm.idAno ?? 0}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setSalidaForm({ ...salidaForm, idAno: v > 0 ? v : null });
                    }}
                    className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] cursor-pointer"
                  >
                    <option value={0}>Toda la institución</option>
                    {anos.map((a) => (
                      <option key={a.idAno} value={a.idAno}>
                        {a.nombreNivel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 p-2.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/25 border border-sky-200 dark:border-sky-800/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={salidaForm.notificarPush}
                  onChange={(e) => setSalidaForm({ ...salidaForm, notificarPush: e.target.checked })}
                  className="rounded border-sky-300 text-sky-600 focus:ring-sky-500"
                />
                <span className="text-xs font-semibold text-sky-900 dark:text-sky-200">
                  Notificar automáticamente por Web Push a representantes al llegar la hora de salida
                </span>
              </label>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Descripción (Opcional):
                </label>
                <input
                  type="text"
                  placeholder="Ej: Culminación de clases y retiro en portón principal"
                  value={salidaForm.descripcion}
                  onChange={(e) => setSalidaForm({ ...salidaForm, descripcion: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div className="pt-3 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setSalidaModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  disabled={savingSalida}
                  className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-sky-600 hover:bg-sky-700 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {savingSalida ? 'Guardando...' : editingSalida ? 'Actualizar Salida' : 'Guardar Salida'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. Modal de Confirmación: Notificar Hora Libre */}
      {horaLibreModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => {
            if (!sendingHoraLibre) setHoraLibreModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="horalibre-modal-title"
        >
          <div
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-slate-200 dark:border-[#27272A] p-6 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272A] mb-4">
              <div className="flex items-center space-x-2.5">
                <div className="p-2.5 bg-amber-100 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 rounded-xl">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="horalibre-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    Notificar Hora Libre
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#A1A1AA]">
                    Alerta por ausencia del docente titular sin suplente activo
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={sendingHoraLibre}
                onClick={() => setHoraLibreModalOpen(false)}
                aria-label="Cerrar ventana de hora libre"
                className="text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 p-1.5 rounded-lg cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(() => {
              const modalSecciones = secciones.filter((s) => s.idAno === horaLibreForm.idAno);
              const modalMaterias = materias.filter((m) => m.idAno === horaLibreForm.idAno);
              const anoObj = anos.find((a) => a.idAno === horaLibreForm.idAno);
              const secObj = modalSecciones.find((s) => s.idSeccion === horaLibreForm.idSeccion);
              const matObj = modalMaterias.find((m) => m.idMateria === horaLibreForm.idMateria);
              const activeSup =
                horaLibreForm.idAno && horaLibreForm.idSeccion && horaLibreForm.idMateria
                  ? getActiveSuplenciaForClass({
                      idMateria: horaLibreForm.idMateria,
                      idAno: horaLibreForm.idAno,
                      idSeccion: horaLibreForm.idSeccion,
                      idDocenteTitular: horaLibreForm.idDocenteTitular,
                    })
                  : null;
              const teachersLabel = horaLibreForm.idMateria
                ? getTeachersLabelForMateria(horaLibreForm.idMateria, 'Docente titular asignado')
                : 'Docente titular asignado';

              return (
                <form onSubmit={handleConfirmHoraLibre} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Año Escolar:
                      </label>
                      <select
                        disabled={horaLibreForm.lockClassSelection || sendingHoraLibre}
                        value={horaLibreForm.idAno}
                        onChange={(e) => {
                          const nextAno = Number(e.target.value);
                          const nextSec =
                            secciones.find((s) => s.idAno === nextAno)?.idSeccion || 0;
                          const nextMat =
                            materias.find((m) => m.idAno === nextAno)?.idMateria || 0;
                          setHoraLibreModalError(null);
                          setHoraLibreForm((prev) => ({
                            ...prev,
                            idAno: nextAno,
                            idSeccion: nextSec,
                            idMateria: nextMat,
                            idHorario: null,
                            idDocenteTitular: null,
                          }));
                        }}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] disabled:opacity-60 cursor-pointer"
                      >
                        {anos.map((a) => (
                          <option key={a.idAno} value={a.idAno}>
                            {a.nombreNivel}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Sección:
                      </label>
                      <select
                        disabled={horaLibreForm.lockClassSelection || sendingHoraLibre}
                        value={horaLibreForm.idSeccion}
                        onChange={(e) => {
                          setHoraLibreModalError(null);
                          setHoraLibreForm((prev) => ({
                            ...prev,
                            idSeccion: Number(e.target.value),
                            idHorario: null,
                          }));
                        }}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] disabled:opacity-60 cursor-pointer"
                      >
                        {modalSecciones.length === 0 ? (
                          <option value={0}>Sin secciones disponibles</option>
                        ) : (
                          modalSecciones.map((s) => (
                            <option key={s.idSeccion} value={s.idSeccion}>
                              Sección {s.nombreSeccion}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Asignatura:
                      </label>
                      <select
                        disabled={horaLibreForm.lockClassSelection || sendingHoraLibre}
                        value={horaLibreForm.idMateria}
                        onChange={(e) => {
                          setHoraLibreModalError(null);
                          setHoraLibreForm((prev) => ({
                            ...prev,
                            idMateria: Number(e.target.value),
                            idHorario: null,
                            idDocenteTitular: null,
                          }));
                        }}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] disabled:opacity-60 cursor-pointer"
                      >
                        {modalMaterias.length === 0 ? (
                          <option value={0}>Sin materias disponibles</option>
                        ) : (
                          modalMaterias.map((m) => (
                            <option key={m.idMateria} value={m.idMateria}>
                              {m.nombreMateria}
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Bloque Horario (Opcional):
                      </label>
                      <input
                        type="text"
                        maxLength={40}
                        disabled={sendingHoraLibre}
                        placeholder="Ej: 07:00 - 08:30"
                        value={horaLibreForm.horaBloque}
                        onChange={(e) =>
                          setHoraLibreForm((prev) => ({ ...prev, horaBloque: e.target.value }))
                        }
                        className="w-full px-3 py-2 rounded-xl text-xs font-mono border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                  </div>

                  {/* Resumen de Verificación Titular / Suplencia */}
                  <div
                    className={`p-3.5 rounded-2xl border text-xs space-y-1 ${
                      activeSup
                        ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                        : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70 text-amber-950 dark:text-amber-200'
                    }`}
                  >
                    <p className="font-bold">
                      Alcance: {anoObj?.nombreNivel || 'Año Escolar'} • Sección{' '}
                      {secObj?.nombreSeccion || '—'} — {matObj?.nombreMateria || 'Asignatura'}
                    </p>
                    <p className="text-[11px] opacity-90">
                      Docente titular: <strong>{teachersLabel}</strong>
                    </p>
                    {activeSup ? (
                      <p className="text-[11px] font-bold pt-1">
                        No aplica Hora Libre: existe una suplencia activa asignada a{' '}
                        {activeSup.suplenteNombre} {activeSup.suplenteApellidos}.
                      </p>
                    ) : (
                      <p className="text-[11px] opacity-90 pt-0.5">
                        Verificado: no hay docente suplente activo. Al confirmar, se notificará por{' '}
                        <strong>Web Push y Bandeja Interna</strong> a los representantes de esta sección y quedará registrado en la{' '}
                        <strong>bitácora institucional</strong>.
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Descripción del Aviso y Auditoría:
                    </label>
                    <textarea
                      rows={3}
                      maxLength={300}
                      disabled={sendingHoraLibre}
                      value={horaLibreForm.descripcion}
                      onChange={(e) =>
                        setHoraLibreForm((prev) => ({ ...prev, descripcion: e.target.value }))
                      }
                      className="w-full px-3 py-2 rounded-xl text-xs border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>

                  {horaLibreModalError && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{horaLibreModalError}</span>
                    </div>
                  )}

                  <div className="pt-2 flex items-center justify-end space-x-2 border-t border-slate-100 dark:border-[#27272A]">
                    <button
                      type="button"
                      disabled={sendingHoraLibre}
                      onClick={() => setHoraLibreModalOpen(false)}
                      className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer disabled:opacity-40"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={
                        sendingHoraLibre ||
                        Boolean(activeSup) ||
                        !horaLibreForm.idAno ||
                        !horaLibreForm.idSeccion ||
                        !horaLibreForm.idMateria
                      }
                      className="px-5 py-2 rounded-xl text-xs font-extrabold text-white dark:text-slate-950 bg-amber-500 hover:bg-amber-600 shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {sendingHoraLibre ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Notificando...</span>
                        </>
                      ) : (
                        <>
                          <BellRing className="w-4 h-4" />
                          <span>Confirmar y Notificar Hora Libre</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
