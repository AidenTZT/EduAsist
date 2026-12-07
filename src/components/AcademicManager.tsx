import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Building,
  Layers,
  BookOpen,
  UserCheck,
  Plus,
  Edit2,
  Trash2,
  CheckCircle2,
  AlertCircle,
  X,
  ShieldAlert,
  Settings,
  Save,
  Search,
  GraduationCap,
  CalendarRange,
  Clock,
  Coffee,
  BellRing,
  Send,
  LogOut,
  Loader2,
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Eye,
  EyeOff,
  KeyRound,
  BellOff,
} from 'lucide-react';
import { LapsosManager } from './LapsosManager.tsx';
import { SchoolScheduleStatusBanner } from './SchoolScheduleStatusBanner.tsx';
import { StudentPromotionManager } from './StudentPromotionManager.tsx';
import { NonWorkingDaysManager } from './NonWorkingDaysManager.tsx';
import { SuplenciasPanel } from './SuplenciasPanel.tsx';
import { ReloadTableButton } from './ReloadTableButton.tsx';
import type {
  AnoEscolar,
  Seccion,
  Materia,
  DocenteMateria,
  SuplenciaDocente,
  Usuario,
  Horario,
  Estudiante,
  LapsoEscolar,
} from '../types.ts';
import {
  createAnoEscolar,
  updateAnoEscolar,
  deleteAnoEscolar,
  createSeccion,
  updateSeccion,
  deleteSeccion,
  createMateria,
  updateMateria,
  deleteMateria,
  replaceDocenteMaterias,
  removeDocenteMateria,
  fetchConfiguracion,
  updateConfiguracion,
  updateHorariosConfiguracion,
  fetchMilestonePushStatus,
  triggerMilestonePush,
  fetchHorarios,
  fetchLapsoActivo,
  fetchTelegramStatus,
  updateTelegramConfig,
  clearTelegramConfig,
  testTelegramChannel,
  type MilestonePushStatusResponse,
  type TelegramChannelStatus,
} from '../lib/api.ts';

interface MateriaAsignadaResumen {
  idAsignacion: number;
  idMateria: number;
  nombreMateria: string;
  idAno: number;
  nombreNivel: string;
  seccionesProgramadas: string[];
}

interface SeccionAsociadaResumen {
  idSeccion: number;
  nombreSeccion: string;
  idAno: number;
  nombreNivel: string;
  esProgramadaEnHorario: boolean;
}

interface DocenteCargaAgrupada {
  idUsuario: number;
  nombreCompleto: string;
  iniciales: string;
  email: string;
  cedula?: string | null;
  asignaciones: MateriaAsignadaResumen[];
  anosEscolares: Array<{ idAno: number; nombreNivel: string }>;
  secciones: SeccionAsociadaResumen[];
  totalMaterias: number;
  totalAnos: number;
  totalSecciones: number;
}

interface AcademicManagerProps {
  anos: AnoEscolar[];
  secciones: Seccion[];
  materias: Materia[];
  docenteMaterias: DocenteMateria[];
  suplencias?: SuplenciaDocente[];
  staffUsers: Usuario[];
  estudiantes?: Estudiante[];
  currentUser?: Usuario | null;
  activeLapso?: LapsoEscolar | null;
  lapsoLoaded?: boolean;
  requestedTab?: { tab: 'lapsos'; timestamp: number } | null;
  onRefreshData: () => Promise<void> | void;
}

export const AcademicManager: React.FC<AcademicManagerProps> = ({
  anos,
  secciones,
  materias,
  docenteMaterias,
  suplencias = [],
  staffUsers,
  estudiantes = [],
  currentUser,
  activeLapso: propActiveLapso,
  lapsoLoaded: propLapsoLoaded = false,
  requestedTab,
  onRefreshData,
}) => {
  const isDirector = currentUser?.rol === 'director';
  const isCoordinadorSeccional = currentUser?.rol === 'coordinador_seccional';
  const canManageHorariosConfig =
    currentUser?.rol === 'director' || currentUser?.rol === 'coordinador';
  const canManageAcademicCore =
    currentUser?.rol === 'director' ||
    currentUser?.rol === 'coordinador' ||
    isCoordinadorSeccional;

  const [activeTab, setActiveTab] = useState<
    | 'lapsos'
    | 'calendario'
    | 'promocion'
    | 'secciones'
    | 'materias'
    | 'asignaciones'
    | 'suplencias'
    | 'anos'
    | 'configuracion'
  >(() => (currentUser?.rol === 'coordinador_seccional' ? 'secciones' : 'lapsos'));

  // Modals state
  const [modalType, setModalType] = useState<
    'ano' | 'seccion' | 'materia' | 'asignacion' | null
  >(null);
  const [editItem, setEditItem] = useState<any | null>(null);

  // Form states
  const [anoForm, setAnoForm] = useState({ nombreNivel: '', activo: true });
  const [seccionForm, setSeccionForm] = useState({ idAno: anos[0]?.idAno || 1, nombreSeccion: 'A' });
  const [materiaForm, setMateriaForm] = useState({ idAno: anos[0]?.idAno || 1, nombreMateria: '' });

  // Institutional Configuration state
  const [configAnoLectivo, setConfigAnoLectivo] = useState<string>('2025 - 2026');
  const [configNombrePlantel, setConfigNombrePlantel] = useState<string>(
    'Liceo Nacional Bolivariano Gran Mariscal de Ayacucho'
  );
  const [savingConfig, setSavingConfig] = useState<boolean>(false);

  // Horario de Receso, Salida & Alertas Push Automáticas
  const [horaRecesoInicio, setHoraRecesoInicio] = useState<string>('09:15');
  const [horaRecesoFin, setHoraRecesoFin] = useState<string>('09:45');
  const [horaSalida, setHoraSalida] = useState<string>('13:00');
  const [alertaRecesoActiva, setAlertaRecesoActiva] = useState<boolean>(true);
  const [alertaSalidaActiva, setAlertaSalidaActiva] = useState<boolean>(true);
  const [savingHorariosConfig, setSavingHorariosConfig] = useState<boolean>(false);
  const [milestoneStatus, setMilestoneStatus] = useState<MilestonePushStatusResponse | null>(null);
  const [customPushMsg, setCustomPushMsg] = useState<string>('');
  const [sendingMilestone, setSendingMilestone] = useState<'receso' | 'salida' | null>(null);
  const [milestoneFeedback, setMilestoneFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [localActiveLapso, setLocalActiveLapso] = useState<LapsoEscolar | null>(null);
  const [localLapsoLoaded, setLocalLapsoLoaded] = useState<boolean>(false);
  const [telegramStatus, setTelegramStatus] = useState<TelegramChannelStatus | null>(null);
  const [telegramBotTokenInput, setTelegramBotTokenInput] = useState<string>('');
  const [telegramChannelIdInput, setTelegramChannelIdInput] = useState<string>('');
  const [telegramEnabledInput, setTelegramEnabledInput] = useState<boolean>(false);
  const [showTelegramToken, setShowTelegramToken] = useState<boolean>(false);
  const [savingTelegramConfig, setSavingTelegramConfig] = useState<boolean>(false);
  const [confirmClearTelegram, setConfirmClearTelegram] = useState<boolean>(false);
  const [testingTelegram, setTestingTelegram] = useState<boolean>(false);
  const [telegramFeedback, setTelegramFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Strictly filter only users with rol === 'docente' for titular assignments
  // (Docente Suplente never requires assignments in docente_materias; managed in Panel de Suplencias)
  const eligibleDocentes = staffUsers.filter((u) => u.rol === 'docente');

  // Form state for multiple subject assignment
  const [selectedDocenteId, setSelectedDocenteId] = useState<number>(
    staffUsers.find((u) => u.rol === 'docente')?.id || 0
  );
  const [selectedMateriaIds, setSelectedMateriaIds] = useState<number[]>([]);

  // Horarios & Consolidated Teacher Assignment View state
  const [horarios, setHorarios] = useState<Horario[]>([]);
  const [asignacionSearch, setAsignacionSearch] = useState<string>('');
  const [asignacionFiltro, setAsignacionFiltro] = useState<'con_carga' | 'todos' | 'sin_carga'>('con_carga');
  const [confirmRemoveAsignacionId, setConfirmRemoveAsignacionId] = useState<number | null>(null);
  const [removingAsignacionId, setRemovingAsignacionId] = useState<number | null>(null);

  const [saving, setSaving] = useState<boolean>(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [confirmDeleteAnoId, setConfirmDeleteAnoId] = useState<number | null>(null);
  const [confirmDeleteSeccionId, setConfirmDeleteSeccionId] = useState<number | null>(null);
  const [confirmDeleteMateriaId, setConfirmDeleteMateriaId] = useState<number | null>(null);
  const [deletingEntityKey, setDeletingEntityKey] = useState<string | null>(null);
  const [reloadingTable, setReloadingTable] = useState<boolean>(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const horariosSeqRef = useRef<number>(0);

  useEffect(() => {
    if (requestedTab?.tab === 'lapsos' && canManageHorariosConfig) {
      setActiveTab('lapsos');
    }
  }, [requestedTab, canManageHorariosConfig]);

  useEffect(() => {
    if (!modalType) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalType(null);
        setModalError(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalType]);

  useEffect(() => {
    if (
      isCoordinadorSeccional &&
      (activeTab === 'lapsos' ||
        activeTab === 'calendario' ||
        activeTab === 'promocion' ||
        activeTab === 'configuracion')
    ) {
      setActiveTab('secciones');
    }
  }, [isCoordinadorSeccional, activeTab]);

  // Estado y controles del carrusel horizontal de pestañas
  const tabsCarouselRef = useRef<HTMLDivElement | null>(null);
  const [carouselScroll, setCarouselScroll] = useState<{
    canScrollLeft: boolean;
    canScrollRight: boolean;
    hasOverflow: boolean;
  }>({ canScrollLeft: false, canScrollRight: false, hasOverflow: false });

  const updateCarouselScroll = useCallback(() => {
    const el = tabsCarouselRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const hasOverflow = maxScroll > 4;
    setCarouselScroll({
      hasOverflow,
      canScrollLeft: el.scrollLeft > 4,
      canScrollRight: el.scrollLeft < maxScroll - 4,
    });
  }, []);

  useEffect(() => {
    updateCarouselScroll();
    const el = tabsCarouselRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => updateCarouselScroll());
      observer.observe(el);
    }
    window.addEventListener('resize', updateCarouselScroll);

    const handleWheel = (e: WheelEvent) => {
      if (!el) return;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      if (maxScroll <= 4) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el?.addEventListener('wheel', handleWheel, { passive: false });

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateCarouselScroll);
      el?.removeEventListener('wheel', handleWheel);
    };
  }, [updateCarouselScroll, canManageHorariosConfig, secciones.length, materias.length, docenteMaterias.length, anos.length]);

  const scrollTabsBy = (direction: 'left' | 'right') => {
    const el = tabsCarouselRef.current;
    if (!el) return;
    const step = Math.max(200, Math.round(el.clientWidth * 0.65));
    el.scrollBy({
      left: direction === 'left' ? -step : step,
      behavior: 'smooth',
    });
  };

  const handleSelectCarouselTab = (
    tabId:
      | 'lapsos'
      | 'calendario'
      | 'promocion'
      | 'secciones'
      | 'materias'
      | 'asignaciones'
      | 'suplencias'
      | 'anos'
      | 'configuracion',
    targetEl?: HTMLButtonElement | null
  ) => {
    setActiveTab(tabId);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  };

  const loadHorariosAndPushStatus = () => {
    fetchConfiguracion()
      .then((cfg) => {
        if (cfg.anoLectivo) setConfigAnoLectivo(cfg.anoLectivo);
        if (cfg.nombreInstitucion) setConfigNombrePlantel(cfg.nombreInstitucion);
        if (cfg.horaRecesoInicio) setHoraRecesoInicio(cfg.horaRecesoInicio);
        if (cfg.horaRecesoFin) setHoraRecesoFin(cfg.horaRecesoFin);
        if (cfg.horaSalida) setHoraSalida(cfg.horaSalida);
        if (typeof cfg.alertaRecesoActiva === 'boolean') {
          setAlertaRecesoActiva(cfg.alertaRecesoActiva);
        }
        if (typeof cfg.alertaSalidaActiva === 'boolean') {
          setAlertaSalidaActiva(cfg.alertaSalidaActiva);
        }
      })
      .catch((e: any) => {
        console.error('Error loading config in AcademicManager:', e);
        setMessage({
          type: 'error',
          text: e?.message || 'No se pudo cargar la configuración institucional del plantel.',
        });
      });

    if (canManageHorariosConfig) {
      fetchMilestonePushStatus()
        .then((status) => setMilestoneStatus(status))
        .catch((e: any) => {
          console.error('Error loading milestone push status:', e);
          setMilestoneFeedback({
            type: 'error',
            text: e?.message || 'No se pudo cargar el estado de las notificaciones push.',
          });
        });

      fetchLapsoActivo()
        .then((lapsoData) => {
          setLocalActiveLapso(lapsoData.lapsoActivo ?? null);
          setLocalLapsoLoaded(true);
        })
        .catch(() => {});

      fetchTelegramStatus()
        .then((tgStatus) => {
          setTelegramStatus(tgStatus);
          setTelegramChannelIdInput(tgStatus.channelId || '');
          setTelegramEnabledInput(Boolean(tgStatus.notificationsEnabled));
        })
        .catch(() => {});
    }
  };

  // Load institutional configuration on mount
  useEffect(() => {
    loadHorariosAndPushStatus();
  }, [canManageHorariosConfig]);

  const effectiveLapsoLoaded = propLapsoLoaded || localLapsoLoaded;
  const effectiveActiveLapso: LapsoEscolar | null = propLapsoLoaded
    ? propActiveLapso ?? null
    : localActiveLapso;
  const isVacationNoLapso = effectiveLapsoLoaded && !effectiveActiveLapso;

  const refreshHorariosCatalog = useCallback(async () => {
    const seq = ++horariosSeqRef.current;
    const data = await fetchHorarios();
    if (seq !== horariosSeqRef.current) return;
    setHorarios(data);
  }, []);

  useEffect(() => {
    refreshHorariosCatalog().catch((e) =>
      console.error('Error loading horarios in AcademicManager:', e)
    );
  }, [docenteMaterias, refreshHorariosCatalog]);

  const handleReloadAcademic = async () => {
    setReloadingTable(true);
    setMessage(null);
    try {
      await Promise.all([Promise.resolve(onRefreshData()), refreshHorariosCatalog()]);
      if (activeTab === 'configuracion') {
        loadHorariosAndPushStatus();
      }
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err?.message || 'No se pudieron recargar los datos académicos desde el servidor.',
      });
    } finally {
      setReloadingTable(false);
    }
  };

  // Helper to shorten level name (e.g. "1er Año - Educación Media General" -> "1er Año")
  const formatNivelCorto = (nivel?: string) => {
    if (!nivel) return 'Sin nivel';
    return nivel.split(' - ')[0].trim();
  };

  // Consolidated grouping: 1 entry per teacher with subjects, academic years, and sections
  const docentesCargaAgrupada = useMemo<DocenteCargaAgrupada[]>(() => {
    const anoById = new Map<number, AnoEscolar>(anos.map((a) => [a.idAno, a]));
    const materiaById = new Map<number, Materia>(materias.map((m) => [m.idMateria, m]));
    const seccionById = new Map<number, Seccion>(secciones.map((s) => [s.idSeccion, s]));

    // Group raw assignments by idUsuario
    const assignmentsByDocente = new Map<number, DocenteMateria[]>();
    for (const dm of docenteMaterias) {
      const list = assignmentsByDocente.get(dm.idUsuario) || [];
      list.push(dm);
      assignmentsByDocente.set(dm.idUsuario, list);
    }

    // Collect all docente IDs to process (eligible teachers + any assigned teacher)
    const docenteMap = new Map<number, Usuario>();
    for (const doc of eligibleDocentes) {
      docenteMap.set(doc.id, doc);
    }
    for (const dm of docenteMaterias) {
      if (!docenteMap.has(dm.idUsuario)) {
        const staffMatch = staffUsers.find((u) => u.id === dm.idUsuario);
        if (staffMatch && staffMatch.rol !== 'docente') continue;
        docenteMap.set(
          dm.idUsuario,
          staffMatch || {
            id: dm.idUsuario,
            uid: String(dm.idUsuario),
            email: '',
            nombre: dm.usuarioNombre || 'Docente',
            apellidos: dm.usuarioApellidos || '',
            rol: dm.usuarioRol || 'docente',
          }
        );
      }
    }

    const result: DocenteCargaAgrupada[] = [];

    docenteMap.forEach((docente, idUsuario) => {
      const rawAssignments = assignmentsByDocente.get(idUsuario) || [];

      const asignaciones: MateriaAsignadaResumen[] = rawAssignments
        .map((dm) => {
          const mat = materiaById.get(dm.idMateria);
          const idAno = dm.idAno ?? mat?.idAno ?? 0;
          const ano = anoById.get(idAno);
          const nombreNivel = dm.nombreNivel || mat?.nombreNivel || ano?.nombreNivel || 'Sin nivel';

          // Exact sections from horarios for this subject & teacher
          const scheduledSecNames = Array.from(
            new Set(
              horarios
                .filter(
                  (h) =>
                    h.idMateria === dm.idMateria &&
                    (!h.idDocente || h.idDocente === idUsuario)
                )
                .map((h) => seccionById.get(h.idSeccion)?.nombreSeccion || h.nombreSeccion)
                .filter((name): name is string => Boolean(name))
            )
          ).sort((a, b) => a.localeCompare(b));

          return {
            idAsignacion: dm.idAsignacion,
            idMateria: dm.idMateria,
            nombreMateria: dm.nombreMateria || mat?.nombreMateria || 'Materia',
            idAno,
            nombreNivel,
            seccionesProgramadas: scheduledSecNames,
          };
        })
        .sort((a, b) => {
          if (a.idAno !== b.idAno) return a.idAno - b.idAno;
          return a.nombreMateria.localeCompare(b.nombreMateria);
        });

      // Distinct academic years (sorted by idAno)
      const anosMap = new Map<number, string>();
      for (const asig of asignaciones) {
        if (asig.idAno > 0 && !anosMap.has(asig.idAno)) {
          anosMap.set(asig.idAno, asig.nombreNivel);
        }
      }
      const anosEscolares = Array.from(anosMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([idAno, nombreNivel]) => ({ idAno, nombreNivel }));

      // Consolidate sections: prioritize scheduled sections per academic year;
      // if an assigned year has no schedule blocks yet, fall back to sections defined for that year.
      const assignedMateriaIds = new Set(asignaciones.map((a) => a.idMateria));
      const scheduledBySecId = new Map<number, SeccionAsociadaResumen>();
      const anosWithScheduledHorarios = new Set<number>();

      for (const h of horarios) {
        const matchesTeacherOrSubject =
          h.idDocente === idUsuario || (!h.idDocente && assignedMateriaIds.has(h.idMateria));
        if (matchesTeacherOrSubject && assignedMateriaIds.has(h.idMateria)) {
          const sec = seccionById.get(h.idSeccion);
          const idAno = sec?.idAno ?? h.idAno;
          const nombreNivel =
            sec?.nombreNivel || anoById.get(idAno)?.nombreNivel || h.nombreNivel || 'Sin nivel';
          const nombreSeccion = sec?.nombreSeccion || h.nombreSeccion || '';

          if (nombreSeccion && !scheduledBySecId.has(h.idSeccion)) {
            scheduledBySecId.set(h.idSeccion, {
              idSeccion: h.idSeccion,
              nombreSeccion,
              idAno,
              nombreNivel,
              esProgramadaEnHorario: true,
            });
          }
          if (idAno) anosWithScheduledHorarios.add(idAno);
        }
      }

      for (const anoItem of anosEscolares) {
        if (!anosWithScheduledHorarios.has(anoItem.idAno)) {
          const seccionesDelAno = secciones.filter((s) => s.idAno === anoItem.idAno);
          for (const sec of seccionesDelAno) {
            if (!scheduledBySecId.has(sec.idSeccion)) {
              scheduledBySecId.set(sec.idSeccion, {
                idSeccion: sec.idSeccion,
                nombreSeccion: sec.nombreSeccion,
                idAno: sec.idAno,
                nombreNivel: sec.nombreNivel || anoItem.nombreNivel,
                esProgramadaEnHorario: false,
              });
            }
          }
        }
      }

      const seccionesConsolidadas = Array.from(scheduledBySecId.values()).sort((a, b) => {
        if (a.idAno !== b.idAno) return a.idAno - b.idAno;
        return a.nombreSeccion.localeCompare(b.nombreSeccion);
      });

      const nombre = (docente.nombre || '').trim();
      const apellidos = (docente.apellidos || '').trim();
      const nombreCompleto = `${nombre} ${apellidos}`.trim() || docente.email || 'Docente';
      const iniciales = `${nombre.charAt(0)}${apellidos.charAt(0)}`.toUpperCase() || 'DO';

      result.push({
        idUsuario,
        nombreCompleto,
        iniciales,
        email: docente.email || '',
        cedula: docente.cedula,
        asignaciones,
        anosEscolares,
        secciones: seccionesConsolidadas,
        totalMaterias: asignaciones.length,
        totalAnos: anosEscolares.length,
        totalSecciones: seccionesConsolidadas.length,
      });
    });

    return result.sort((a, b) => {
      if (a.totalMaterias === 0 && b.totalMaterias > 0) return 1;
      if (a.totalMaterias > 0 && b.totalMaterias === 0) return -1;
      return a.nombreCompleto.localeCompare(b.nombreCompleto);
    });
  }, [docenteMaterias, eligibleDocentes, staffUsers, materias, anos, secciones, horarios]);

  const docentesFiltrados = useMemo(() => {
    const query = asignacionSearch.trim().toLowerCase();
    return docentesCargaAgrupada.filter((doc) => {
      if (asignacionFiltro === 'con_carga' && doc.totalMaterias === 0) return false;
      if (asignacionFiltro === 'sin_carga' && doc.totalMaterias > 0) return false;
      if (!query) return true;
      const matchesDocente =
        doc.nombreCompleto.toLowerCase().includes(query) ||
        doc.email.toLowerCase().includes(query) ||
        (doc.cedula || '').toLowerCase().includes(query);
      const matchesMateria = doc.asignaciones.some(
        (a) =>
          a.nombreMateria.toLowerCase().includes(query) ||
          a.nombreNivel.toLowerCase().includes(query)
      );
      const matchesSeccion = doc.secciones.some(
        (s) =>
          s.nombreSeccion.toLowerCase().includes(query) ||
          s.nombreNivel.toLowerCase().includes(query)
      );
      return matchesDocente || matchesMateria || matchesSeccion;
    });
  }, [docentesCargaAgrupada, asignacionFiltro, asignacionSearch]);

  const getScopedMateriaIdsForDocente = (docenteId: number): Set<number> => {
    const doc = staffUsers.find((u) => u.id === docenteId);
    if (doc?.rol === 'docente' && Array.isArray(doc.anosAsignados) && doc.anosAsignados.length > 0) {
      const allowedAnos = new Set(doc.anosAsignados);
      return new Set(materias.filter((m) => allowedAnos.has(m.idAno)).map((m) => m.idMateria));
    }
    return new Set(materias.map((m) => m.idMateria));
  };

  const openCreateModal = (type: 'ano' | 'seccion' | 'materia' | 'asignacion') => {
    setEditItem(null);
    setMessage(null);
    setModalError(null);
    setModalType(type);
    if (type === 'ano') setAnoForm({ nombreNivel: '', activo: true });
    if (type === 'seccion') setSeccionForm({ idAno: anos[0]?.idAno || 1, nombreSeccion: 'A' });
    if (type === 'materia') setMateriaForm({ idAno: anos[0]?.idAno || 1, nombreMateria: '' });
    if (type === 'asignacion') {
      const firstDocente = staffUsers.find((u) => u.rol === 'docente');
      const targetDocenteId = firstDocente ? firstDocente.id : 0;
      setSelectedDocenteId(targetDocenteId);
      const allowedMatIds = getScopedMateriaIdsForDocente(targetDocenteId);
      const currentlyAssigned = docenteMaterias
        .filter((dm) => dm.idUsuario === targetDocenteId && allowedMatIds.has(dm.idMateria))
        .map((dm) => dm.idMateria);
      setSelectedMateriaIds(currentlyAssigned);
    }
  };

  const openEditDocenteAsignacionModal = (idUsuario: number) => {
    setEditItem(null);
    setMessage(null);
    setModalError(null);
    setSelectedDocenteId(idUsuario);
    const allowedMatIds = getScopedMateriaIdsForDocente(idUsuario);
    const currentlyAssigned = docenteMaterias
      .filter((dm) => dm.idUsuario === idUsuario && allowedMatIds.has(dm.idMateria))
      .map((dm) => dm.idMateria);
    setSelectedMateriaIds(currentlyAssigned);
    setModalType('asignacion');
  };

  const handleQuickRemoveAsignacion = async (idAsignacion: number, nombreMateria: string) => {
    setRemovingAsignacionId(idAsignacion);
    setMessage(null);
    try {
      await removeDocenteMateria(idAsignacion);
      setConfirmRemoveAsignacionId(null);
      setMessage({
        type: 'success',
        text: `Asignación de "${nombreMateria}" removida correctamente.`,
      });
      await onRefreshData();
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err.message || 'No se pudo remover la asignación.',
      });
    } finally {
      setRemovingAsignacionId(null);
    }
  };

  const handleDocenteChange = (newDocenteId: number) => {
    setSelectedDocenteId(newDocenteId);
    const allowedMatIds = getScopedMateriaIdsForDocente(newDocenteId);
    const currentlyAssigned = docenteMaterias
      .filter((dm) => dm.idUsuario === newDocenteId && allowedMatIds.has(dm.idMateria))
      .map((dm) => dm.idMateria);
    setSelectedMateriaIds(currentlyAssigned);
  };

  const toggleMateriaSelection = (idMateria: number) => {
    setSelectedMateriaIds((prev) =>
      prev.includes(idMateria) ? prev.filter((id) => id !== idMateria) : [...prev, idMateria]
    );
  };

  const selectAllMaterias = () => {
    const allowedMatIds = getScopedMateriaIdsForDocente(selectedDocenteId);
    setSelectedMateriaIds(
      materias.filter((m) => allowedMatIds.has(m.idMateria)).map((m) => m.idMateria)
    );
  };

  const deselectAllMaterias = () => {
    setSelectedMateriaIds([]);
  };

  const openEditModal = (type: 'ano' | 'seccion' | 'materia', item: any) => {
    setEditItem(item);
    setMessage(null);
    setModalError(null);
    setModalType(type);
    if (type === 'ano') setAnoForm({ nombreNivel: item.nombreNivel, activo: item.activo });
    if (type === 'seccion') setSeccionForm({ idAno: item.idAno, nombreSeccion: item.nombreSeccion });
    if (type === 'materia') setMateriaForm({ idAno: item.idAno, nombreMateria: item.nombreMateria });
  };

  const handleSaveAno = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    setMessage(null);
    try {
      if (editItem) {
        await updateAnoEscolar(editItem.idAno, anoForm.nombreNivel, anoForm.activo);
        setMessage({ type: 'success', text: 'Año escolar actualizado correctamente' });
      } else {
        await createAnoEscolar(anoForm.nombreNivel);
        setMessage({ type: 'success', text: 'Año escolar creado con éxito' });
      }
      setModalType(null);
      await onRefreshData();
    } catch (err: any) {
      setModalError(err.message || 'Error al guardar año escolar');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAno = async (idAno: number) => {
    const key = `ano-${idAno}`;
    if (deletingEntityKey === key) return;
    setDeletingEntityKey(key);
    setMessage(null);
    try {
      await deleteAnoEscolar(idAno);
      setConfirmDeleteAnoId(null);
      setMessage({ type: 'success', text: 'Año escolar eliminado' });
      await onRefreshData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error al eliminar año escolar' });
    } finally {
      setDeletingEntityKey(null);
    }
  };

  const handleSaveSeccion = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    setMessage(null);
    try {
      if (editItem) {
        await updateSeccion(editItem.idSeccion, seccionForm.nombreSeccion, seccionForm.idAno);
        setMessage({ type: 'success', text: 'Sección actualizada correctamente' });
      } else {
        await createSeccion(seccionForm.idAno, seccionForm.nombreSeccion);
        setMessage({ type: 'success', text: 'Sección creada exitosamente' });
      }
      setModalType(null);
      await onRefreshData();
    } catch (err: any) {
      setModalError(err.message || 'Error al guardar sección');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSeccion = async (idSeccion: number) => {
    const key = `seccion-${idSeccion}`;
    if (deletingEntityKey === key) return;
    setDeletingEntityKey(key);
    setMessage(null);
    try {
      await deleteSeccion(idSeccion);
      setConfirmDeleteSeccionId(null);
      setMessage({ type: 'success', text: 'Sección eliminada' });
      await onRefreshData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error al eliminar sección' });
    } finally {
      setDeletingEntityKey(null);
    }
  };

  const handleSaveMateria = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    setMessage(null);
    try {
      if (editItem) {
        await updateMateria(editItem.idMateria, materiaForm.nombreMateria, materiaForm.idAno);
        setMessage({ type: 'success', text: 'Materia actualizada' });
      } else {
        await createMateria(materiaForm.idAno, materiaForm.nombreMateria);
        setMessage({ type: 'success', text: 'Materia creada exitosamente' });
      }
      setModalType(null);
      await onRefreshData();
    } catch (err: any) {
      setModalError(err.message || 'Error al guardar materia');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteMateria = async (idMateria: number) => {
    const key = `materia-${idMateria}`;
    if (deletingEntityKey === key) return;
    setDeletingEntityKey(key);
    setMessage(null);
    try {
      await deleteMateria(idMateria);
      setConfirmDeleteMateriaId(null);
      setMessage({ type: 'success', text: 'Materia eliminada' });
      await onRefreshData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error al eliminar materia' });
    } finally {
      setDeletingEntityKey(null);
    }
  };

  const handleSaveBatchAsignacion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDocenteId) {
      setModalError('Debe seleccionar un docente.');
      return;
    }

    const targetDocente = staffUsers.find((u) => u.id === selectedDocenteId);
    if (!targetDocente || targetDocente.rol !== 'docente') {
      setModalError(
        'Solo se pueden asignar materias a usuarios con rol docente.'
      );
      return;
    }

    setSaving(true);
    setModalError(null);
    setMessage(null);

    try {
      const allowedMatIds = getScopedMateriaIdsForDocente(selectedDocenteId);
      const scopedSelectedIds = selectedMateriaIds.filter((id) => allowedMatIds.has(id));
      const result = await replaceDocenteMaterias(selectedDocenteId, scopedSelectedIds);

      setMessage({
        type: 'success',
        text: `Asignaciones actualizadas con éxito para el docente ${targetDocente.nombre} ${targetDocente.apellidos}. Total asignadas: ${result.count}.`,
      });
      await onRefreshData();
      setModalType(null);
    } catch (err: any) {
      setModalError(err.message || 'Error al actualizar asignaciones del docente');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveInstitutionalConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setMessage(null);
    try {
      await Promise.all([
        updateConfiguracion('ano_lectivo', configAnoLectivo.trim(), 'Año lectivo escolar vigente'),
        updateConfiguracion('nombre_institucion', configNombrePlantel.trim(), 'Nombre oficial del plantel'),
      ]);

      setMessage({
        type: 'success',
        text: `Configuración institucional actualizada exitosamente (${configNombrePlantel} • ${configAnoLectivo}).`,
      });
      await onRefreshData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Error al guardar configuración institucional' });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveHorariosConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageHorariosConfig) return;
    if (horaRecesoInicio >= horaRecesoFin) {
      setMessage({
        type: 'error',
        text: 'La hora de fin del receso debe ser posterior a la hora de inicio.',
      });
      return;
    }
    if (horaRecesoFin > horaSalida) {
      setMessage({
        type: 'error',
        text: 'La hora oficial de salida debe ser igual o posterior al fin del receso.',
      });
      return;
    }

    setSavingHorariosConfig(true);
    setMessage(null);
    try {
      const updated = await updateHorariosConfiguracion({
        horaRecesoInicio,
        horaRecesoFin,
        horaSalida,
        alertaRecesoActiva,
        alertaSalidaActiva,
      });
      setHoraRecesoInicio(updated.horaRecesoInicio);
      setHoraRecesoFin(updated.horaRecesoFin);
      setHoraSalida(updated.horaSalida);
      setAlertaRecesoActiva(updated.alertaRecesoActiva);
      setAlertaSalidaActiva(updated.alertaSalidaActiva);
      setMessage({
        type: 'success',
        text: `Horario institucional actualizado: Receso ${updated.horaRecesoInicio} - ${updated.horaRecesoFin} • Salida ${updated.horaSalida}.`,
      });
      loadHorariosAndPushStatus();
      await onRefreshData();
    } catch (err: any) {
      setMessage({
        type: 'error',
        text: err.message || 'No se pudo guardar la configuración horaria.',
      });
    } finally {
      setSavingHorariosConfig(false);
    }
  };

  const handleTriggerManualMilestone = async (tipo: 'receso' | 'salida') => {
    if (!canManageHorariosConfig) return;
    if (isVacationNoLapso) {
      setMilestoneFeedback({
        type: 'error',
        text: 'No hay un lapso escolar activo (vacaciones o receso escolar). El envío de notificaciones a representantes está pausado hasta activar el próximo lapso.',
      });
      return;
    }
    setSendingMilestone(tipo);
    setMilestoneFeedback(null);
    try {
      const res = await triggerMilestonePush({
        tipo,
        mensajePersonalizado: customPushMsg.trim() ? customPushMsg.trim() : undefined,
      });
      setMilestoneFeedback({
        type: res.success ? 'success' : 'error',
        text: res.message,
      });
      if (res.success) {
        setCustomPushMsg('');
      }
      loadHorariosAndPushStatus();
    } catch (err: any) {
      setMilestoneFeedback({
        type: 'error',
        text: err.message || 'Error al enviar la notificación push institucional.',
      });
    } finally {
      setSendingMilestone(null);
    }
  };

  const telegramHasEffectiveToken = Boolean(
    telegramBotTokenInput.trim() || telegramStatus?.hasBotToken
  );
  const telegramHasEffectiveChannel = Boolean(telegramChannelIdInput.trim());
  const telegramFormComplete = telegramHasEffectiveToken && telegramHasEffectiveChannel;

  const applyTelegramStatus = (tgStatus: TelegramChannelStatus) => {
    setTelegramStatus(tgStatus);
    setTelegramChannelIdInput(tgStatus.channelId || '');
    setTelegramEnabledInput(Boolean(tgStatus.notificationsEnabled));
  };

  const handleSaveTelegramConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageHorariosConfig) return;
    setSavingTelegramConfig(true);
    setTelegramFeedback(null);
    setConfirmClearTelegram(false);
    try {
      const cleanToken = telegramBotTokenInput.trim();
      const cleanChannel = telegramChannelIdInput.trim();
      const willBeComplete = Boolean(
        (cleanToken || telegramStatus?.hasBotToken) && cleanChannel
      );
      const res = await updateTelegramConfig({
        enabled: willBeComplete ? telegramEnabledInput : false,
        ...(cleanToken ? { botToken: cleanToken } : {}),
        channelId: cleanChannel,
      });
      applyTelegramStatus(res.status);
      setTelegramBotTokenInput('');
      setShowTelegramToken(false);
      setTelegramFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setTelegramFeedback({
        type: 'error',
        text: err?.message || 'No se pudo guardar la configuración de Telegram.',
      });
    } finally {
      setSavingTelegramConfig(false);
    }
  };

  const handleClearTelegramConfig = async () => {
    if (!canManageHorariosConfig) return;
    setSavingTelegramConfig(true);
    setTelegramFeedback(null);
    try {
      const res = await clearTelegramConfig();
      applyTelegramStatus(res.status);
      setTelegramBotTokenInput('');
      setShowTelegramToken(false);
      setConfirmClearTelegram(false);
      setTelegramFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setTelegramFeedback({
        type: 'error',
        text: err?.message || 'No se pudo limpiar y desactivar la configuración de Telegram.',
      });
    } finally {
      setSavingTelegramConfig(false);
    }
  };

  const handleUseEnvTelegramDefaults = async () => {
    if (!canManageHorariosConfig) return;
    setSavingTelegramConfig(true);
    setTelegramFeedback(null);
    setConfirmClearTelegram(false);
    try {
      const res = await updateTelegramConfig({ useEnvDefaults: true });
      applyTelegramStatus(res.status);
      setTelegramBotTokenInput('');
      setShowTelegramToken(false);
      setTelegramFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setTelegramFeedback({
        type: 'error',
        text: err?.message || 'No se pudieron restaurar las variables de entorno del servidor.',
      });
    } finally {
      setSavingTelegramConfig(false);
    }
  };

  const handleTestTelegramChannel = async () => {
    if (!canManageHorariosConfig) return;
    setTestingTelegram(true);
    setTelegramFeedback(null);
    try {
      const res = await testTelegramChannel();
      const latest = await fetchTelegramStatus().catch(() => null);
      if (latest) {
        applyTelegramStatus(latest);
      }
      setTelegramFeedback({
        type: res.ok ? 'success' : 'error',
        text:
          res.message ||
          res.error ||
          'Prueba enviada al canal institucional de Telegram.',
      });
    } catch (err: any) {
      const latest = await fetchTelegramStatus().catch(() => null);
      if (latest) {
        applyTelegramStatus(latest);
      }
      setTelegramFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo publicar la prueba en el canal institucional de Telegram.',
      });
    } finally {
      setTestingTelegram(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white dark:bg-[#121212] p-6 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900 dark:text-[#F4F4F5] tracking-tight">
                Gestión Institucional & Académica
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/70">
                Pensum Oficial MPPE
              </span>
              {isCoordinadorSeccional && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-cyan-50 dark:bg-cyan-950/50 text-cyan-800 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800/70">
                  Coordinación Seccional ({anos.map((a) => a.nombreNivel.split(' - ')[0]).join(', ')})
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
              {isCoordinadorSeccional
                ? 'Gestión académica limitada a sus años escolares asignados: secciones, materias, carga docente y suplencias'
                : 'Control de configuración institucional, años académicos, secciones, asignaciones y suplencias docentes'}
            </p>
          </div>

          <div className="flex items-center space-x-2">
            {activeTab === 'anos' && canManageHorariosConfig && (
              <button
                onClick={() => openCreateModal('ano')}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-600 text-white hover:bg-purple-700 flex items-center space-x-1.5 shadow-sm shadow-purple-100 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nuevo Año / Nivel</span>
              </button>
            )}
            {activeTab === 'secciones' && canManageAcademicCore && (
              <button
                onClick={() => openCreateModal('seccion')}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-600 text-white hover:bg-purple-700 flex items-center space-x-1.5 shadow-sm shadow-purple-100 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nueva Sección</span>
              </button>
            )}
            {activeTab === 'materias' && canManageAcademicCore && (
              <button
                onClick={() => openCreateModal('materia')}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-600 text-white hover:bg-purple-700 flex items-center space-x-1.5 shadow-sm shadow-purple-100 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nueva Materia</span>
              </button>
            )}
          </div>
        </div>

        {/* Tab Carousel */}
        <div className="border-t border-slate-100 dark:border-[#27272A] mt-5 pt-3.5">
          <div className="flex items-center gap-1.5 sm:gap-2">
            {carouselScroll.hasOverflow && (
              <button
                type="button"
                onClick={() => scrollTabsBy('left')}
                disabled={!carouselScroll.canScrollLeft}
                aria-label="Desplazar pestañas a la izquierda"
                className="shrink-0 w-9 h-9 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-[#222226] disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}

            <div className="relative flex-1 min-w-0">
              {carouselScroll.canScrollLeft && (
                <div className="pointer-events-none absolute left-0 top-0 bottom-0 w-5 z-10 bg-gradient-to-r from-white dark:from-[#121212] to-transparent" />
              )}

              <div
                ref={tabsCarouselRef}
                role="tablist"
                aria-label="Módulos de Gestión Institucional y Académica"
                onScroll={updateCarouselScroll}
                className="flex items-center gap-1.5 overflow-x-auto scrollbar-none scroll-smooth snap-x snap-mandatory py-0.5 px-0.5"
              >
                {canManageHorariosConfig && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'lapsos'}
                    onClick={(e) => handleSelectCarouselTab('lapsos', e.currentTarget)}
                    className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border ${
                      activeTab === 'lapsos'
                        ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800/70 shadow-2xs font-extrabold'
                        : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <CalendarRange className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
                    <span>Lapsos Escolares</span>
                  </button>
                )}

                {canManageHorariosConfig && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'calendario'}
                    onClick={(e) => handleSelectCarouselTab('calendario', e.currentTarget)}
                    className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border ${
                      activeTab === 'calendario'
                        ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-800/70 shadow-2xs font-extrabold'
                        : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <CalendarOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>Días No Laborables</span>
                  </button>
                )}

                {canManageHorariosConfig && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'promocion'}
                    onClick={(e) => handleSelectCarouselTab('promocion', e.currentTarget)}
                    className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border ${
                      activeTab === 'promocion'
                        ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-200 border-indigo-200 dark:border-indigo-800/70 shadow-2xs font-extrabold'
                        : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <GraduationCap className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span>Promoción Masiva</span>
                  </button>
                )}

                {canManageHorariosConfig && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'configuracion'}
                    onClick={(e) => handleSelectCarouselTab('configuracion', e.currentTarget)}
                    className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border ${
                      activeTab === 'configuracion'
                        ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800/70 shadow-2xs font-extrabold'
                        : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <Settings className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
                    <span>Configuración del Plantel</span>
                  </button>
                )}

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'secciones'}
                  onClick={(e) => handleSelectCarouselTab('secciones', e.currentTarget)}
                  className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border tabular-nums ${
                    activeTab === 'secciones'
                      ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800/70 shadow-2xs font-extrabold'
                      : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span>Secciones ({secciones.length})</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'materias'}
                  onClick={(e) => handleSelectCarouselTab('materias', e.currentTarget)}
                  className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border tabular-nums ${
                    activeTab === 'materias'
                      ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800/70 shadow-2xs font-extrabold'
                      : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5 shrink-0" />
                  <span>Materias ({materias.length})</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'asignaciones'}
                  onClick={(e) => handleSelectCarouselTab('asignaciones', e.currentTarget)}
                  className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border tabular-nums ${
                    activeTab === 'asignaciones'
                      ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800/70 shadow-2xs font-extrabold'
                      : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Asignación Docente-Materia ({docenteMaterias.length})</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'suplencias'}
                  onClick={(e) => handleSelectCarouselTab('suplencias', e.currentTarget)}
                  className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border tabular-nums ${
                    activeTab === 'suplencias'
                      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-800/70 shadow-2xs font-extrabold'
                      : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                  }`}
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>Suplencias ({suplencias.length})</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'anos'}
                  onClick={(e) => handleSelectCarouselTab('anos', e.currentTarget)}
                  className={`shrink-0 snap-start px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap transition-colors inline-flex items-center gap-1.5 cursor-pointer border tabular-nums ${
                    activeTab === 'anos'
                      ? 'bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border-purple-200 dark:border-purple-800/70 shadow-2xs font-extrabold'
                      : 'text-slate-600 dark:text-zinc-400 border-transparent hover:bg-slate-100 dark:hover:bg-[#181818]'
                  }`}
                >
                  <Building className="w-3.5 h-3.5 shrink-0" />
                  <span>Años Escolares ({anos.length})</span>
                </button>
              </div>

              {carouselScroll.canScrollRight && (
                <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-5 z-10 bg-gradient-to-l from-white dark:from-[#121212] to-transparent" />
              )}
            </div>

            {carouselScroll.hasOverflow && (
              <button
                type="button"
                onClick={() => scrollTabsBy('right')}
                disabled={!carouselScroll.canScrollRight}
                aria-label="Desplazar pestañas a la derecha"
                className="shrink-0 w-9 h-9 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-[#222226] disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Message feedback */}
      {message && (
        <div
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center justify-between ${
            message.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800/70'
              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800/70'
          }`}
        >
          <div className="flex items-center space-x-2">
            {message.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
          <button onClick={() => setMessage(null)} className="cursor-pointer shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* -1. LAPSOS ESCOLARES */}
      {activeTab === 'lapsos' && canManageHorariosConfig && (
        <LapsosManager currentUser={currentUser} onRefreshData={onRefreshData} />
      )}

      {/* -0.5 DÍAS NO LABORABLES Y FERIADOS */}
      {activeTab === 'calendario' && canManageHorariosConfig && (
        <NonWorkingDaysManager currentUser={currentUser} onRefreshData={onRefreshData} />
      )}

      {/* -0.2 PROMOCIÓN MASIVA DE AÑO ESCOLAR */}
      {activeTab === 'promocion' && canManageHorariosConfig && (
        <StudentPromotionManager
          anos={anos}
          secciones={secciones}
          estudiantes={estudiantes}
          currentUser={currentUser}
          onRefreshData={onRefreshData}
        />
      )}

      {/* 0. CONFIGURACIÓN INSTITUCIONAL */}
      {activeTab === 'configuracion' && canManageHorariosConfig && (
        <div className="space-y-6">
          {/* Role Access Notice */}
          {!isDirector && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900/60 flex items-start space-x-3 text-xs">
              <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-amber-900 dark:text-amber-200">
                  Acceso de {currentUser?.rol === 'coordinador' ? 'Coordinación' : `Consulta (${currentUser?.rol || 'Personal'})`}
                </p>
                <p className="text-amber-800 dark:text-amber-300 mt-0.5">
                  {canManageHorariosConfig
                    ? 'Como Coordinador puede administrar el Horario de Receso, la Hora de Salida y las Alertas Push a representantes. El año lectivo y nombre oficial del plantel están reservados para Dirección.'
                    : 'La modificación de la configuración institucional está reservada para Dirección y Coordinación.'}
                </p>
              </div>
            </div>
          )}

          {/* Horario de Receso, Hora de Salida & Automatización de Alertas Push */}
          <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs p-6 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 dark:border-[#27272A] pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold text-base text-slate-900 dark:text-[#F4F4F5] flex items-center gap-2">
                    <Clock className="w-4 h-4 text-purple-600" />
                    <span>Horario de Receso, Salida &amp; Alertas Push</span>
                  </h3>
                  <SchoolScheduleStatusBanner
                    variant="pill"
                    horaRecesoInicio={horaRecesoInicio}
                    horaRecesoFin={horaRecesoFin}
                    horaSalida={horaSalida}
                  />
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Configure el receso escolar y la hora oficial de salida para activar los avisos automáticos vía Web Push hacia los representantes de secciones activas.
                </p>
              </div>

              {milestoneStatus && (
                <div className="flex items-center gap-2 text-xs bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] px-3 py-2 rounded-xl shrink-0">
                  <BellRing className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div>
                    <p className="font-bold text-slate-800 dark:text-slate-200">
                      {milestoneStatus.targetDevices} dispositivo(s) activo(s)
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {milestoneStatus.targetRepresentantes} representante(s) • Hora escolar: {milestoneStatus.serverSchoolTime}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Formulario de Configuración Horaria */}
              <form onSubmit={handleSaveHorariosConfig} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                      <Coffee className="w-3.5 h-3.5 text-amber-600" />
                      <span>Inicio Receso</span>
                    </label>
                    <input
                      type="time"
                      required
                      disabled={!canManageHorariosConfig}
                      value={horaRecesoInicio}
                      onChange={(e) => setHoraRecesoInicio(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                      <Coffee className="w-3.5 h-3.5 text-amber-600" />
                      <span>Fin Receso</span>
                    </label>
                    <input
                      type="time"
                      required
                      disabled={!canManageHorariosConfig}
                      value={horaRecesoFin}
                      onChange={(e) => setHoraRecesoFin(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5 flex items-center gap-1">
                      <LogOut className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Hora Salida</span>
                    </label>
                    <input
                      type="time"
                      required
                      disabled={!canManageHorariosConfig}
                      value={horaSalida}
                      onChange={(e) => setHoraSalida(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-mono font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
                    />
                  </div>
                </div>

                <div className="space-y-2.5 pt-1">
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/50 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canManageHorariosConfig}
                      checked={alertaRecesoActiva}
                      onChange={(e) => setAlertaRecesoActiva(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                    />
                    <div className="text-xs">
                      <p className="font-bold text-slate-900 dark:text-slate-100">
                        Notificación Push Automática de Receso ({horaRecesoInicio})
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">
                        Envía un aviso automático de lunes a viernes cuando inicia el receso escolar.
                      </p>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/20 border border-indigo-200/80 dark:border-indigo-900/50 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canManageHorariosConfig}
                      checked={alertaSalidaActiva}
                      onChange={(e) => setAlertaSalidaActiva(e.target.checked)}
                      className="mt-0.5 rounded border-indigo-400 text-indigo-600 focus:ring-indigo-500"
                    />
                    <div className="text-xs">
                      <p className="font-bold text-slate-900 dark:text-slate-100">
                        Notificación Push Automática de Salida ({horaSalida})
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">
                        Alerta en tiempo real a los representantes cuando culmina la jornada escolar.
                      </p>
                    </div>
                  </label>
                </div>

                {canManageHorariosConfig && (
                  <div className="pt-1">
                    <button
                      type="submit"
                      disabled={savingHorariosConfig}
                      className="px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold shadow-md shadow-purple-100 dark:shadow-none transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      {savingHorariosConfig ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Save className="w-4 h-4" />
                      )}
                      <span>
                        {savingHorariosConfig
                          ? 'Guardando horarios...'
                          : 'Guardar Horario de Receso y Salida'}
                      </span>
                    </button>
                  </div>
                )}
              </form>

              {/* Panel de Envío Manual y Bitácora Push */}
              <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] space-y-4">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <Send className="w-3.5 h-3.5 text-purple-600" />
                    <span>Disparo Manual Inmediato a Representantes</span>
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Emite una notificación push inmediata a todos los representantes suscritos en secciones activas (útil para cambios de horario o pruebas institucionales).
                  </p>
                </div>

                {isVacationNoLapso && (
                  <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-amber-950 dark:text-amber-200 text-xs flex items-start gap-2.5">
                    <CalendarOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-extrabold">
                        Alertas automáticas y manuales en pausa (Sin lapso activo)
                      </p>
                      <p className="text-[11px] text-amber-800 dark:text-amber-300/90 leading-relaxed">
                        Durante vacaciones o receso escolar no se envían notificaciones Push ni a la bandeja interna. Puedes ajustar los horarios y activarlos; los envíos se reanudarán al activar el próximo lapso.
                      </p>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Mensaje personalizado (opcional, máx. 240 caracteres):
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    disabled={!canManageHorariosConfig || sendingMilestone !== null || isVacationNoLapso}
                    value={customPushMsg}
                    onChange={(e) => setCustomPushMsg(e.target.value)}
                    placeholder="Dejar vacío para usar el mensaje institucional estándar..."
                    className="w-full bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
                  />
                </div>

                {canManageHorariosConfig && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={sendingMilestone !== null || isVacationNoLapso}
                      onClick={() => handleTriggerManualMilestone('receso')}
                      title={
                        isVacationNoLapso
                          ? 'Envío pausado: no hay un lapso escolar activo'
                          : 'Enviar aviso de receso'
                      }
                      className="px-3.5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {sendingMilestone === 'receso' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Coffee className="w-3.5 h-3.5" />
                      )}
                      <span>{isVacationNoLapso ? 'Receso en pausa' : 'Enviar Aviso de Receso'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={sendingMilestone !== null || isVacationNoLapso}
                      onClick={() => handleTriggerManualMilestone('salida')}
                      title={
                        isVacationNoLapso
                          ? 'Envío pausado: no hay un lapso escolar activo'
                          : 'Enviar aviso de salida'
                      }
                      className="px-3.5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {sendingMilestone === 'salida' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <LogOut className="w-3.5 h-3.5" />
                      )}
                      <span>{isVacationNoLapso ? 'Salida en pausa' : 'Enviar Aviso de Salida'}</span>
                    </button>
                  </div>
                )}

                {milestoneFeedback && (
                  <div
                    className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
                      milestoneFeedback.type === 'success'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                        : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                    }`}
                  >
                    {milestoneFeedback.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{milestoneFeedback.text}</span>
                  </div>
                )}

                {milestoneStatus?.recentHistory && milestoneStatus.recentHistory.length > 0 && (
                  <div className="pt-2 border-t border-slate-200 dark:border-[#27272A]">
                    <p className="text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1.5">
                      Últimos avisos emitidos:
                    </p>
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {milestoneStatus.recentHistory.slice(0, 4).map((h, i) => (
                        <div
                          key={`${h.sentAt}-${i}`}
                          className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#121212] border border-slate-200/80 dark:border-[#27272A]"
                        >
                          <span className="font-bold text-slate-700 dark:text-slate-200">
                            {h.tipo === 'receso' ? 'Receso' : 'Salida'} ({h.trigger === 'auto' ? 'Auto' : 'Manual'})
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 font-mono">
                            {h.date} • {h.sent}/{h.sent + h.failed} env.
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {canManageHorariosConfig && telegramStatus && (
                  <div className="pt-3 border-t border-slate-200 dark:border-[#27272A] flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-semibold text-slate-600 dark:text-slate-400">
                      Cartelera pública en Telegram:
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold border ${
                        telegramStatus.notificationsEnabled
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-slate-100 dark:bg-[#181818] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-[#27272A]'
                      }`}
                    >
                      {telegramStatus.notificationsEnabled
                        ? 'Activa'
                        : !telegramStatus.configured
                        ? 'Desactivada (Sin configurar)'
                        : 'Desactivada'}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Canal Institucional de Telegram (API Key del Bot y Canal) */}
          <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-[#27272A] pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold text-base text-slate-900 dark:text-[#F4F4F5] flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                    <span>Cartelera Institucional en Telegram (API Key y Canal)</span>
                  </h3>
                  {telegramStatus && (
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                        telegramStatus.notificationsEnabled
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                      }`}
                    >
                      {telegramStatus.notificationsEnabled
                        ? 'Notificaciones Activas'
                        : !telegramStatus.configured
                        ? 'Desactivadas (Falta Bot o Canal)'
                        : 'Notificaciones Desactivadas'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Configure el Token del Bot (@BotFather) y el ID o @ del canal para publicar avisos generales (sin datos personales de estudiantes). Si falta el bot o el canal, los envíos a Telegram se desactivan automáticamente.
                </p>
              </div>
            </div>

            {!telegramFormComplete && (
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-amber-950 dark:text-amber-200 text-xs flex items-start gap-2.5">
                <BellOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-extrabold">
                    Notificaciones de Telegram desactivadas automáticamente
                  </p>
                  <p className="text-[11px] text-amber-800 dark:text-amber-300/90 leading-relaxed">
                    No se enviará ningún aviso por Telegram mientras no estén configurados ambos campos (Token del Bot y ID del Canal). Las notificaciones Web Push y la bandeja interna para representantes siguen operando con normalidad.
                  </p>
                </div>
              </div>
            )}

            <form onSubmit={handleSaveTelegramConfig} className="space-y-4 max-w-2xl">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    Token del Bot (API Key Telegram):
                  </label>
                  <div className="relative">
                    <input
                      type={showTelegramToken ? 'text' : 'password'}
                      autoComplete="new-password"
                      disabled={!canManageHorariosConfig || savingTelegramConfig}
                      value={telegramBotTokenInput}
                      onChange={(e) => {
                        const next = e.target.value;
                        setTelegramBotTokenInput(next);
                        if (next.trim() && telegramChannelIdInput.trim() && !telegramStatus?.configured) {
                          setTelegramEnabledInput(true);
                        }
                      }}
                      placeholder={
                        telegramStatus?.hasBotToken && telegramStatus.maskedBotToken
                          ? `Guardado (${telegramStatus.maskedBotToken})`
                          : 'Ej: 1234567890:AAH...'
                      }
                      className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl pl-3 pr-10 py-2.5 text-xs font-mono text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowTelegramToken((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      aria-label={showTelegramToken ? 'Ocultar token' : 'Mostrar token'}
                    >
                      {showTelegramToken ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    {telegramStatus?.hasBotToken
                      ? `Token activo (${telegramStatus.source === 'panel' ? 'guardado en el plantel' : 'variable del servidor'}). Deja este campo vacío para conservarlo o escribe uno nuevo para reemplazarlo.`
                      : 'Sin token configurado. Obtén uno con @BotFather en Telegram.'}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    ID o @ del Canal de Telegram:
                  </label>
                  <input
                    type="text"
                    disabled={!canManageHorariosConfig || savingTelegramConfig}
                    value={telegramChannelIdInput}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTelegramChannelIdInput(next);
                      if (!next.trim()) {
                        setTelegramEnabledInput(false);
                      } else if ((telegramBotTokenInput.trim() || telegramStatus?.hasBotToken) && !telegramStatus?.configured) {
                        setTelegramEnabledInput(true);
                      }
                    }}
                    placeholder="Ej: -1001234567890 o @canal_plantel"
                    className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-mono text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-60"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Agrega el bot como Administrador del canal con permiso de publicación.
                  </p>
                </div>
              </div>

              <label
                className={`flex items-start gap-2.5 p-3 rounded-xl border ${
                  telegramFormComplete
                    ? 'bg-sky-50/70 dark:bg-sky-950/20 border-sky-200/80 dark:border-sky-900/50 cursor-pointer'
                    : 'bg-slate-50 dark:bg-[#181818] border-slate-200 dark:border-[#27272A] opacity-70 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!canManageHorariosConfig || savingTelegramConfig || !telegramFormComplete}
                  checked={telegramFormComplete ? telegramEnabledInput : false}
                  onChange={(e) => setTelegramEnabledInput(e.target.checked)}
                  className="mt-0.5 rounded border-sky-400 text-sky-600 focus:ring-sky-500 disabled:opacity-50"
                />
                <div className="text-xs">
                  <p className="font-bold text-slate-900 dark:text-slate-100">
                    Activar difusión automática en el canal de Telegram
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    {telegramFormComplete
                      ? 'Publica avisos generales cuando se registra asistencia, hora libre, receso, salida o feriado.'
                      : 'Requiere Token del Bot e ID del Canal configurados para poder activarse.'}
                  </p>
                </div>
              </label>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={!canManageHorariosConfig || savingTelegramConfig}
                  className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold shadow-sm transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {savingTelegramConfig ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {savingTelegramConfig ? 'Guardando...' : 'Guardar Configuración Telegram'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={
                    testingTelegram ||
                    savingTelegramConfig ||
                    !telegramStatus?.configured ||
                    !telegramStatus?.notificationsEnabled
                  }
                  onClick={handleTestTelegramChannel}
                  title={
                    !telegramStatus?.configured
                      ? 'Configura primero el Token del Bot y el ID del Canal'
                      : !telegramStatus?.notificationsEnabled
                      ? 'Activa las notificaciones de Telegram para probar el canal'
                      : 'Enviar mensaje de prueba al canal de Telegram'
                  }
                  className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {testingTelegram ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>Probar Canal Telegram</span>
                </button>

                {(telegramStatus?.hasBotToken || telegramStatus?.hasChannelId) && (
                  confirmClearTelegram ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={savingTelegramConfig}
                        onClick={handleClearTelegramConfig}
                        className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                      >
                        Confirmar desactivación
                      </button>
                      <button
                        type="button"
                        disabled={savingTelegramConfig}
                        onClick={() => setConfirmClearTelegram(false)}
                        className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-[#181818] text-slate-600 dark:text-slate-300 text-xs font-bold cursor-pointer"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={savingTelegramConfig}
                      onClick={() => setConfirmClearTelegram(true)}
                      className="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#181818] hover:bg-rose-50 dark:hover:bg-rose-950/30 text-slate-700 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-300 border border-slate-200 dark:border-[#27272A] text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Desactivar y Limpiar
                    </button>
                  )
                )}

                {telegramStatus?.envFallbackAvailable && telegramStatus?.source === 'panel' && (
                  <button
                    type="button"
                    disabled={savingTelegramConfig}
                    onClick={handleUseEnvTelegramDefaults}
                    className="px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#27272A] text-slate-700 dark:text-slate-300 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    Restaurar variables del servidor
                  </button>
                )}
              </div>

              {telegramFeedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
                    telegramFeedback.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                      : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                  }`}
                >
                  {telegramFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{telegramFeedback.text}</span>
                </div>
              )}
            </form>
          </div>

          {/* Configuración Global del Plantel y Año Lectivo */}
          <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs p-6 space-y-6">
            <div className="border-b border-slate-100 dark:border-[#27272A] pb-4">
              <h3 className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                Configuración Institucional General
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Nombre oficial del plantel educativo y año lectivo vigente reflejados en todos los reportes oficiales de asistencia
              </p>
            </div>

            <form onSubmit={handleSaveInstitutionalConfig} className="max-w-xl space-y-5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                  Año Lectivo Escolar:
                </label>
                <input
                  type="text"
                  required
                  disabled={!isDirector}
                  value={configAnoLectivo}
                  onChange={(e) => setConfigAnoLectivo(e.target.value)}
                  placeholder="Ej: 2025 - 2026"
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                  Nombre Oficial del Plantel Educativo:
                </label>
                <input
                  type="text"
                  required
                  disabled={!isDirector}
                  value={configNombrePlantel}
                  onChange={(e) => setConfigNombrePlantel(e.target.value)}
                  placeholder="Nombre del liceo o institución"
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-medium text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
                />
              </div>

              {isDirector && (
                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold shadow-md shadow-purple-100 dark:shadow-none transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    <span>{savingConfig ? 'Guardando configuración...' : 'Guardar Datos del Plantel'}</span>
                  </button>
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      {/* 1. SECCIONES TAB */}
      {activeTab === 'secciones' && (
        <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs">
          <div className="p-4 bg-slate-50/70 dark:bg-[#0A0A0A] border-b border-slate-200 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-sm text-slate-800 dark:text-[#F4F4F5] block">
                Listado de Secciones por Año ({secciones.length})
              </span>
              <span className="text-xs text-slate-500 dark:text-zinc-400">
                Permite agrupar a los estudiantes para el pase de lista y asignación docente
              </span>
            </div>
            <ReloadTableButton
              onReload={handleReloadAcademic}
              loading={reloadingTable}
            />
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-[#27272A]">
            {secciones.map((sec) => {
              const isConfirming = confirmDeleteSeccionId === sec.idSeccion;
              const isDeleting = deletingEntityKey === `seccion-${sec.idSeccion}`;
              return (
                <div key={`sec-card-${sec.idSeccion}`} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5] truncate">
                      {sec.nombreNivel}
                    </p>
                    <span className="inline-block px-2.5 py-0.5 rounded-lg text-xs font-black bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 border border-purple-200/70 dark:border-purple-800/50">
                      Sección {sec.nombreSeccion}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => openEditModal('seccion', sec)}
                      className="p-2 text-slate-500 dark:text-zinc-300 hover:text-indigo-600 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                      aria-label={`Editar sección ${sec.nombreSeccion}`}
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    {isConfirming ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => handleDeleteSeccion(sec.idSeccion)}
                          className="px-2.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                        >
                          {isDeleting ? '...' : 'Borrar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSeccionId(null)}
                          className="p-2 text-slate-500 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                          aria-label="Cancelar"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setConfirmDeleteSeccionId(sec.idSeccion)}
                        className="p-2 text-slate-500 dark:text-zinc-300 hover:text-rose-600 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                        aria-label={`Eliminar sección ${sec.nombreSeccion}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#27272A] text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider bg-slate-50/50 dark:bg-[#0A0A0A]">
                  <th className="py-3 px-4">Año / Nivel</th>
                  <th className="py-3 px-4 text-center w-36">Sección</th>
                  <th className="py-3 px-4 text-right w-44">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                {secciones.map((sec) => {
                  const isConfirming = confirmDeleteSeccionId === sec.idSeccion;
                  const isDeleting = deletingEntityKey === `seccion-${sec.idSeccion}`;
                  return (
                    <tr key={sec.idSeccion} className="hover:bg-slate-50/70 dark:hover:bg-[#181818] transition-colors">
                      <td className="py-3 px-4 font-semibold text-slate-900 dark:text-[#F4F4F5]">{sec.nombreNivel}</td>
                      <td className="py-3 px-4 text-center">
                        <span className="inline-block px-3 py-1 rounded-lg text-xs font-black bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 border border-purple-200/70 dark:border-purple-800/50">
                          Sección {sec.nombreSeccion}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end space-x-2">
                          <button
                            onClick={() => openEditModal('seccion', sec)}
                            className="p-2 text-slate-400 dark:text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 rounded-lg transition-colors cursor-pointer"
                            title="Editar Sección"
                            aria-label={`Editar sección ${sec.nombreSeccion}`}
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          {isConfirming ? (
                            <div className="inline-flex items-center space-x-1">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => handleDeleteSeccion(sec.idSeccion)}
                                className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                {isDeleting ? '...' : 'Confirmar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSeccionId(null)}
                                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                                title="Cancelar"
                                aria-label="Cancelar"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmDeleteSeccionId(sec.idSeccion)}
                              className="p-2 text-slate-400 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-colors cursor-pointer"
                              title="Eliminar Sección"
                              aria-label={`Eliminar sección ${sec.nombreSeccion}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. MATERIAS TAB */}
      {activeTab === 'materias' && (
        <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs">
          <div className="p-4 bg-slate-50/70 dark:bg-[#0A0A0A] border-b border-slate-200 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-sm text-slate-800 dark:text-[#F4F4F5] block">
                Pensum Oficial de Asignaturas (Educación Media General)
              </span>
              <span className="text-xs text-slate-500 dark:text-zinc-400 font-medium">
                Total materias registradas: {materias.length}
              </span>
            </div>
            <ReloadTableButton
              onReload={handleReloadAcademic}
              loading={reloadingTable}
            />
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-[#27272A]">
            {materias.map((mat) => {
              const assignments = docenteMaterias.filter((dm) => dm.idMateria === mat.idMateria);
              const isConfirming = confirmDeleteMateriaId === mat.idMateria;
              const isDeleting = deletingEntityKey === `materia-${mat.idMateria}`;
              return (
                <div key={`mat-card-${mat.idMateria}`} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">
                        {mat.nombreMateria}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 font-semibold mt-0.5">
                        {mat.nombreNivel}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => openEditModal('materia', mat)}
                        className="p-2 text-slate-500 dark:text-zinc-300 hover:text-indigo-600 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                        aria-label={`Editar materia ${mat.nombreMateria}`}
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      {isConfirming ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => handleDeleteMateria(mat.idMateria)}
                            className="px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {isDeleting ? '...' : 'Borrar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteMateriaId(null)}
                            className="p-2 text-slate-500 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                            aria-label="Cancelar"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteMateriaId(mat.idMateria)}
                          className="p-2 text-slate-500 dark:text-zinc-300 hover:text-rose-600 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                          aria-label={`Eliminar materia ${mat.nombreMateria}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-xs">
                    {assignments.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {assignments.map((assignment) => (
                          <span
                            key={assignment.idAsignacion}
                            className="font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800/60"
                          >
                            {assignment.usuarioNombre} {assignment.usuarioApellidos}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="text-slate-500 dark:text-zinc-400 italic">Sin docente asignado</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#27272A] text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider bg-slate-50/50 dark:bg-[#0A0A0A]">
                  <th className="py-3 px-4">Asignatura</th>
                  <th className="py-3 px-4">Año Académico</th>
                  <th className="py-3 px-4">Docente(s) Asignado(s)</th>
                  <th className="py-3 px-4 text-right w-44">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                {materias.map((mat) => {
                  const assignments = docenteMaterias.filter((dm) => dm.idMateria === mat.idMateria);
                  const isConfirming = confirmDeleteMateriaId === mat.idMateria;
                  const isDeleting = deletingEntityKey === `materia-${mat.idMateria}`;
                  return (
                    <tr key={mat.idMateria} className="hover:bg-slate-50/70 dark:hover:bg-[#181818] transition-colors">
                      <td className="py-3 px-4 font-bold text-slate-900 dark:text-[#F4F4F5]">{mat.nombreMateria}</td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-zinc-400 font-semibold">{mat.nombreNivel}</td>
                      <td className="py-3 px-4 text-xs">
                        {assignments.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {assignments.map((assignment) => (
                              <span
                                key={assignment.idAsignacion}
                                className="font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800/60"
                              >
                                {assignment.usuarioNombre} {assignment.usuarioApellidos}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400 dark:text-zinc-500 italic">Sin docente asignado</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end space-x-2">
                          <button
                            onClick={() => openEditModal('materia', mat)}
                            className="p-2 text-slate-400 dark:text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 rounded-lg transition-colors cursor-pointer"
                            title="Editar Materia"
                            aria-label={`Editar materia ${mat.nombreMateria}`}
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          {isConfirming ? (
                            <div className="inline-flex items-center space-x-1">
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => handleDeleteMateria(mat.idMateria)}
                                className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                              >
                                {isDeleting ? '...' : 'Confirmar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMateriaId(null)}
                                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                                title="Cancelar"
                                aria-label="Cancelar"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setConfirmDeleteMateriaId(mat.idMateria)}
                              className="p-2 text-slate-400 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-colors cursor-pointer"
                              title="Eliminar Materia"
                              aria-label={`Eliminar materia ${mat.nombreMateria}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. ASIGNACIONES TAB (VISTA CONSOLIDADA POR DOCENTE · OLED + TABLE-TO-CARD) */}
      {activeTab === 'asignaciones' && (
        <div className="bg-white dark:bg-[#000000] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs">
          {/* Header & Toolbar */}
          <div className="p-4 sm:p-5 bg-slate-50/70 dark:bg-[#0A0A0A] border-b border-slate-200 dark:border-[#27272A] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sm sm:text-base text-slate-900 dark:text-[#F4F4F5]">
                    Carga Académica Consolidada por Docente
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/70">
                    {docentesCargaAgrupada.filter((d) => d.totalMaterias > 0).length} docentes activos · {docenteMaterias.length} materias
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Carga fija exclusiva para docentes titulares. El personal con rol <strong>Docente Suplente</strong> no requiere materias aquí y se asigna en el <strong>Panel de Suplencias</strong>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <ReloadTableButton onReload={handleReloadAcademic} loading={reloadingTable} />
                <button
                  type="button"
                  onClick={() => openCreateModal('asignacion')}
                  className="px-3.5 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white flex items-center justify-center space-x-1.5 shadow-sm shadow-purple-100 dark:shadow-none transition-colors cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Asignar Múltiples Materias</span>
                </button>
              </div>
            </div>

            {/* Search & Filter Controls */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={asignacionSearch}
                  onChange={(e) => setAsignacionSearch(e.target.value)}
                  placeholder="Buscar por docente, materia, año o sección..."
                  className="w-full pl-9 pr-8 py-2 rounded-xl bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] text-xs font-medium text-slate-900 dark:text-[#F4F4F5] placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
                {asignacionSearch && (
                  <button
                    type="button"
                    onClick={() => setAsignacionSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 cursor-pointer"
                    aria-label="Limpiar búsqueda"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] self-start md:self-auto">
                {[
                  {
                    id: 'con_carga' as const,
                    label: `Con carga (${docentesCargaAgrupada.filter((d) => d.totalMaterias > 0).length})`,
                  },
                  {
                    id: 'todos' as const,
                    label: `Todos (${docentesCargaAgrupada.length})`,
                  },
                  {
                    id: 'sin_carga' as const,
                    label: `Sin materias (${docentesCargaAgrupada.filter((d) => d.totalMaterias === 0).length})`,
                  },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setAsignacionFiltro(opt.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                      asignacionFiltro === opt.id
                        ? 'bg-white dark:bg-[#27272A] text-purple-700 dark:text-purple-300 shadow-2xs'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Empty State */}
          {docentesFiltrados.length === 0 ? (
            <div className="p-10 text-center bg-white dark:bg-[#000000]">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] flex items-center justify-center mx-auto mb-3 text-slate-400 dark:text-zinc-500">
                <UserCheck className="w-6 h-6" />
              </div>
              <p className="text-sm font-bold text-slate-800 dark:text-[#F4F4F5]">
                No se encontraron docentes en esta vista
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1 max-w-sm mx-auto">
                {asignacionSearch
                  ? 'Pruebe con otro término de búsqueda o limpie el filtro actual.'
                  : 'Asigne materias del pensum oficial para visualizar la carga académica consolidada por docente.'}
              </p>
              <button
                type="button"
                onClick={() => openCreateModal('asignacion')}
                className="mt-4 inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Asignar Materias a Docente</span>
              </button>
            </div>
          ) : (
            <>
              {/* DESKTOP VIEW: CONSOLIDATED TABLE (hidden on mobile/tablet) */}
              <div className="hidden lg:block overflow-x-auto bg-white dark:bg-[#000000]">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#27272A] text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider bg-slate-50/50 dark:bg-[#0A0A0A]">
                      <th className="py-3.5 px-4 w-64">Docente</th>
                      <th className="py-3.5 px-4">Materias Asignadas</th>
                      <th className="py-3.5 px-4 w-56">Años Escolares</th>
                      <th className="py-3.5 px-4 w-60">Secciones Asociadas</th>
                      <th className="py-3.5 px-4 text-right w-40">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                    {docentesFiltrados.map((doc) => (
                      <tr
                        key={doc.idUsuario}
                        className="hover:bg-slate-50/70 dark:hover:bg-[#121212] transition-colors align-top"
                      >
                        {/* Docente Identity */}
                        <td className="py-4 px-4">
                          <div className="flex items-start space-x-3">
                            <div className="w-9 h-9 rounded-xl bg-purple-100 dark:bg-purple-950/60 border border-purple-200 dark:border-purple-800/60 text-purple-700 dark:text-purple-300 font-black text-xs flex items-center justify-center shrink-0">
                              {doc.iniciales}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 dark:text-[#F4F4F5] leading-snug">
                                {doc.nombreCompleto}
                              </div>
                              {doc.email && (
                                <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate max-w-[180px]">
                                  {doc.email}
                                </div>
                              )}
                              <div className="mt-1.5 inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-[#181818] text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-[#27272A]">
                                <BookOpen className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                                <span>
                                  {doc.totalMaterias}{' '}
                                  {doc.totalMaterias === 1 ? 'materia' : 'materias'}
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Materias Consolidadas */}
                        <td className="py-4 px-4">
                          {doc.asignaciones.length === 0 ? (
                            <span className="text-xs italic text-slate-400 dark:text-zinc-500">
                              Sin materias asignadas actualmente
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {doc.asignaciones.map((asig) => {
                                const isConfirming = confirmRemoveAsignacionId === asig.idAsignacion;
                                const isRemoving = removingAsignacionId === asig.idAsignacion;
                                return (
                                  <div
                                    key={asig.idAsignacion}
                                    className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-slate-100/90 dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] text-xs group"
                                    title={`${asig.nombreMateria} — ${asig.nombreNivel}${
                                      asig.seccionesProgramadas.length > 0
                                        ? ` (Secciones: ${asig.seccionesProgramadas.join(', ')})`
                                        : ''
                                    }`}
                                  >
                                    <span className="font-bold text-slate-800 dark:text-[#F4F4F5]">
                                      {asig.nombreMateria}
                                    </span>
                                    <span className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/60 px-1.5 py-0.5 rounded border border-purple-200/80 dark:border-purple-800/50">
                                      {formatNivelCorto(asig.nombreNivel)}
                                    </span>

                                    {isConfirming ? (
                                      <span className="inline-flex items-center space-x-1 ml-0.5 pl-1 border-l border-slate-300 dark:border-[#27272A]">
                                        <button
                                          type="button"
                                          disabled={isRemoving}
                                          onClick={() =>
                                            handleQuickRemoveAsignacion(
                                              asig.idAsignacion,
                                              asig.nombreMateria
                                            )
                                          }
                                          className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                          title="Confirmar eliminación"
                                        >
                                          {isRemoving ? '...' : 'Quitar'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmRemoveAsignacionId(null)}
                                          className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                                          title="Cancelar"
                                        >
                                          <X className="w-3 h-3" />
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setConfirmRemoveAsignacionId(asig.idAsignacion)
                                        }
                                        className="p-0.5 rounded text-slate-400 dark:text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                        title={`Remover ${asig.nombreMateria}`}
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </td>

                        {/* Años Escolares */}
                        <td className="py-4 px-4">
                          {doc.totalAnos === 0 ? (
                            <span className="text-xs text-slate-400 dark:text-zinc-500">—</span>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="inline-flex items-center space-x-1 text-[11px] font-bold text-slate-700 dark:text-zinc-200">
                                <GraduationCap className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                <span>
                                  {doc.totalAnos}{' '}
                                  {doc.totalAnos === 1 ? 'año escolar' : 'años escolares'}
                                </span>
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {doc.anosEscolares.map((ano) => (
                                  <span
                                    key={ano.idAno}
                                    className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-900/60"
                                    title={ano.nombreNivel}
                                  >
                                    {formatNivelCorto(ano.nombreNivel)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </td>

                        {/* Secciones Asociadas */}
                        <td className="py-4 px-4">
                          {doc.secciones.length === 0 ? (
                            <span className="text-xs text-slate-400 dark:text-zinc-500">
                              Sin secciones
                            </span>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="inline-flex items-center space-x-1 text-[11px] font-bold text-slate-700 dark:text-zinc-200">
                                <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                <span>
                                  {doc.totalSecciones}{' '}
                                  {doc.totalSecciones === 1 ? 'sección' : 'secciones'}
                                </span>
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {doc.secciones.map((sec) => (
                                  <span
                                    key={sec.idSeccion}
                                    title={
                                      sec.esProgramadaEnHorario
                                        ? `Sección ${sec.nombreSeccion} (${sec.nombreNivel}) — Confirmada en horario`
                                        : `Sección ${sec.nombreSeccion} (${sec.nombreNivel}) — Sección del nivel asignado`
                                    }
                                    className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                                      sec.esProgramadaEnHorario
                                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60'
                                        : 'bg-slate-50 dark:bg-[#121212] text-slate-600 dark:text-zinc-300 border-dashed border-slate-300 dark:border-[#3F3F46]'
                                    }`}
                                  >
                                    {formatNivelCorto(sec.nombreNivel)} &ldquo;{sec.nombreSeccion}&rdquo;
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </td>

                        {/* Acciones Rápidas por Docente */}
                        <td className="py-4 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => openEditDocenteAsignacionModal(doc.idUsuario)}
                            className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#181818] hover:bg-purple-50 dark:hover:bg-purple-950/50 text-slate-700 dark:text-[#F4F4F5] hover:text-purple-700 dark:hover:text-purple-300 border border-slate-200 dark:border-[#27272A] hover:border-purple-300 dark:hover:border-purple-700/70 transition-colors cursor-pointer"
                            title="Editar, agregar o quitar materias de este docente"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            <span>{doc.totalMaterias > 0 ? 'Gestionar' : 'Asignar'}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* MOBILE & TABLET VIEW: CONSOLIDATED OLED CARDS (shown below lg) */}
              <div className="block lg:hidden p-3 sm:p-4 space-y-3 bg-slate-50/40 dark:bg-[#000000]">
                {docentesFiltrados.map((doc) => (
                  <div
                    key={doc.idUsuario}
                    className="rounded-2xl bg-white dark:bg-[#0A0A0A] border border-slate-200 dark:border-[#27272A] p-4 space-y-3.5 shadow-2xs"
                  >
                    {/* Card Header: Teacher + Quick Action */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center space-x-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-purple-100 dark:bg-purple-950/60 border border-purple-200 dark:border-purple-800/60 text-purple-700 dark:text-purple-300 font-black text-xs flex items-center justify-center shrink-0">
                          {doc.iniciales}
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5] truncate">
                            {doc.nombreCompleto}
                          </h4>
                          {doc.email && (
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                              {doc.email}
                            </p>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => openEditDocenteAsignacionModal(doc.idUsuario)}
                        className="inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white shrink-0 cursor-pointer"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>{doc.totalMaterias > 0 ? 'Editar' : 'Asignar'}</span>
                      </button>
                    </div>

                    {/* Consolidated Load Summary Strip */}
                    <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-[#121212] border border-slate-200/80 dark:border-[#27272A] text-center">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                          Materias
                        </div>
                        <div className="text-sm font-black text-purple-700 dark:text-purple-300">
                          {doc.totalMaterias}
                        </div>
                      </div>
                      <div className="border-x border-slate-200 dark:border-[#27272A]">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                          Años
                        </div>
                        <div className="text-sm font-black text-indigo-700 dark:text-indigo-300">
                          {doc.totalAnos}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                          Secciones
                        </div>
                        <div className="text-sm font-black text-emerald-700 dark:text-emerald-300">
                          {doc.totalSecciones}
                        </div>
                      </div>
                    </div>

                    {/* Materias Badges */}
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 flex items-center space-x-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                        <span>Materias Impartidas</span>
                      </div>
                      {doc.asignaciones.length === 0 ? (
                        <p className="text-xs italic text-slate-400 dark:text-zinc-500">
                          Sin materias asignadas
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {doc.asignaciones.map((asig) => {
                            const isConfirming = confirmRemoveAsignacionId === asig.idAsignacion;
                            const isRemoving = removingAsignacionId === asig.idAsignacion;
                            return (
                              <div
                                key={asig.idAsignacion}
                                className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-slate-100 dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] text-xs"
                              >
                                <span className="font-bold text-slate-800 dark:text-[#F4F4F5]">
                                  {asig.nombreMateria}
                                </span>
                                <span className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/60 px-1.5 py-0.5 rounded">
                                  {formatNivelCorto(asig.nombreNivel)}
                                </span>
                                {isConfirming ? (
                                  <span className="inline-flex items-center space-x-1 pl-1 border-l border-slate-300 dark:border-[#27272A]">
                                    <button
                                      type="button"
                                      disabled={isRemoving}
                                      onClick={() =>
                                        handleQuickRemoveAsignacion(
                                          asig.idAsignacion,
                                          asig.nombreMateria
                                        )
                                      }
                                      className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold cursor-pointer"
                                    >
                                      {isRemoving ? '...' : 'Quitar'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRemoveAsignacionId(null)}
                                      className="p-0.5 text-slate-400 cursor-pointer"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmRemoveAsignacionId(asig.idAsignacion)}
                                    className="p-0.5 rounded text-slate-400 dark:text-zinc-500 hover:text-rose-500 cursor-pointer"
                                    aria-label={`Remover ${asig.nombreMateria}`}
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Años & Secciones Details */}
                    {(doc.anosEscolares.length > 0 || doc.secciones.length > 0) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-[#27272A]">
                        <div className="space-y-1">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 flex items-center space-x-1">
                            <GraduationCap className="w-3.5 h-3.5 text-indigo-500" />
                            <span>Años Escolares</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {doc.anosEscolares.map((ano) => (
                              <span
                                key={ano.idAno}
                                className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-900/60"
                              >
                                {formatNivelCorto(ano.nombreNivel)}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400 flex items-center space-x-1">
                            <Layers className="w-3.5 h-3.5 text-emerald-500" />
                            <span>Secciones</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {doc.secciones.map((sec) => (
                              <span
                                key={sec.idSeccion}
                                className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                                  sec.esProgramadaEnHorario
                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/60'
                                    : 'bg-slate-50 dark:bg-[#121212] text-slate-600 dark:text-zinc-300 border-dashed border-slate-300 dark:border-[#3F3F46]'
                                }`}
                              >
                                {formatNivelCorto(sec.nombreNivel)} &ldquo;{sec.nombreSeccion}&rdquo;
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* 3B. SUPLENCIAS DOCENTES TAB (Panel de Suplencias Embebido) */}
      {activeTab === 'suplencias' && (
        <SuplenciasPanel
          embedded
          anos={anos}
          secciones={secciones}
          materias={materias}
          docenteMaterias={docenteMaterias}
          suplencias={suplencias}
          staffUsers={staffUsers}
          currentUser={currentUser ?? null}
          onRefreshData={onRefreshData}
        />
      )}

      {/* 4. AÑOS ESCOLARES TAB */}
      {activeTab === 'anos' && (
        <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden shadow-xs">
          <div className="p-4 bg-slate-50/70 dark:bg-[#0A0A0A] border-b border-slate-200 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-sm text-slate-800 dark:text-[#F4F4F5] block">
                Años Escolares / Niveles ({anos.length})
              </span>
              <span className="text-xs text-slate-500 dark:text-zinc-400 font-medium">
                {canManageHorariosConfig
                  ? 'Estructura formal de la institución'
                  : 'Años asignados a su Coordinación Seccional (Solo lectura)'}
              </span>
            </div>
            <ReloadTableButton
              onReload={handleReloadAcademic}
              loading={reloadingTable}
            />
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-[#27272A]">
            {anos.map((ano) => {
              const isConfirming = confirmDeleteAnoId === ano.idAno;
              const isDeleting = deletingEntityKey === `ano-${ano.idAno}`;
              return (
                <div key={`ano-card-${ano.idAno}`} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">#{ano.idAno}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          ano.activo
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-slate-100 dark:bg-[#181818] text-slate-500 dark:text-zinc-400'
                        }`}
                      >
                        {ano.activo ? 'Activo' : 'Inactivo'}
                      </span>
                    </div>
                    <p className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">{ano.nombreNivel}</p>
                  </div>
                  {canManageHorariosConfig && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => openEditModal('ano', ano)}
                        className="p-2 text-slate-500 dark:text-zinc-300 hover:text-indigo-600 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                        aria-label={`Editar ${ano.nombreNivel}`}
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      {isConfirming ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => handleDeleteAno(ano.idAno)}
                            className="px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {isDeleting ? '...' : 'Borrar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAnoId(null)}
                            className="p-2 text-slate-500 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                            aria-label="Cancelar"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteAnoId(ano.idAno)}
                          className="p-2 text-slate-500 dark:text-zinc-300 hover:text-rose-600 bg-slate-100 dark:bg-[#181818] rounded-xl cursor-pointer"
                          aria-label={`Eliminar ${ano.nombreNivel}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop Table View */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#27272A] text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider bg-slate-50/50 dark:bg-[#0A0A0A]">
                  <th className="py-3 px-4">ID</th>
                  <th className="py-3 px-4">Nombre del Año / Nivel</th>
                  <th className="py-3 px-4">Estado</th>
                  {canManageHorariosConfig && <th className="py-3 px-4 text-right w-44">Acciones</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                {anos.map((ano) => {
                  const isConfirming = confirmDeleteAnoId === ano.idAno;
                  const isDeleting = deletingEntityKey === `ano-${ano.idAno}`;
                  return (
                    <tr key={ano.idAno} className="hover:bg-slate-50/70 dark:hover:bg-[#181818] transition-colors">
                      <td className="py-3 px-4 font-mono text-xs text-slate-500 dark:text-zinc-400">#{ano.idAno}</td>
                      <td className="py-3 px-4 font-bold text-slate-900 dark:text-[#F4F4F5]">{ano.nombreNivel}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                            ano.activo
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                              : 'bg-slate-100 dark:bg-[#181818] text-slate-500 dark:text-zinc-400'
                          }`}
                        >
                          {ano.activo ? 'Activo' : 'Inactivo'}
                        </span>
                      </td>
                      {canManageHorariosConfig && (
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end space-x-2">
                            <button
                              onClick={() => openEditModal('ano', ano)}
                              className="p-2 text-slate-400 dark:text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 rounded-lg transition-colors cursor-pointer"
                              title="Editar Año"
                              aria-label={`Editar ${ano.nombreNivel}`}
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            {isConfirming ? (
                              <div className="inline-flex items-center space-x-1">
                                <button
                                  type="button"
                                  disabled={isDeleting}
                                  onClick={() => handleDeleteAno(ano.idAno)}
                                  className="px-2 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                                >
                                  {isDeleting ? '...' : 'Confirmar'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteAnoId(null)}
                                  className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
                                  title="Cancelar"
                                  aria-label="Cancelar"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => setConfirmDeleteAnoId(ano.idAno)}
                                className="p-2 text-slate-400 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-colors cursor-pointer"
                                title="Eliminar Año (en cascada)"
                                aria-label={`Eliminar ${ano.nombreNivel}`}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modals for Create/Edit */}
      {modalType === 'ano' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="academic-ano-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setModalType(null);
              setModalError(null);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="bg-white dark:bg-[#121212] rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-slate-200 dark:border-[#27272A] p-6 shadow-xl">
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 id="academic-ano-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                {editItem ? 'Editar Año Escolar' : 'Crear Año Escolar'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setModalType(null);
                  setModalError(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg cursor-pointer"
                aria-label="Cerrar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div className="mb-4 p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800/70">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}
            <form onSubmit={handleSaveAno} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">Nombre del Nivel:</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: 1er Año - Educación Media General"
                  value={anoForm.nombreNivel}
                  onChange={(e) => setAnoForm({ ...anoForm, nombreNivel: e.target.value })}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalType(null);
                    setModalError(null);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {modalType === 'seccion' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="academic-seccion-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setModalType(null);
              setModalError(null);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="bg-white dark:bg-[#121212] rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-slate-200 dark:border-[#27272A] p-6 shadow-xl">
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 id="academic-seccion-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                {editItem ? 'Editar Sección' : 'Crear Sección'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setModalType(null);
                  setModalError(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg cursor-pointer"
                aria-label="Cerrar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div className="mb-4 p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800/70">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}
            <form onSubmit={handleSaveSeccion} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">Año Escolar:</label>
                <select
                  value={seccionForm.idAno}
                  onChange={(e) => setSeccionForm({ ...seccionForm, idAno: Number(e.target.value) })}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                >
                  {anos.map((a) => (
                    <option key={a.idAno} value={a.idAno}>
                      {a.nombreNivel}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">Nombre de la Sección:</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: A, B, C, U"
                  value={seccionForm.nombreSeccion}
                  onChange={(e) => setSeccionForm({ ...seccionForm, nombreSeccion: e.target.value })}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalType(null);
                    setModalError(null);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {modalType === 'materia' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="academic-materia-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setModalType(null);
              setModalError(null);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        >
          <div className="bg-white dark:bg-[#121212] rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-slate-200 dark:border-[#27272A] p-6 shadow-xl">
            <div className="flex items-center justify-between gap-2 mb-4">
              <h3 id="academic-materia-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                {editItem ? 'Editar Materia' : 'Crear Materia'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setModalType(null);
                  setModalError(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg cursor-pointer"
                aria-label="Cerrar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div className="mb-4 p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800/70">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}
            <form onSubmit={handleSaveMateria} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">Año Escolar:</label>
                <select
                  value={materiaForm.idAno}
                  onChange={(e) => setMateriaForm({ ...materiaForm, idAno: Number(e.target.value) })}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                >
                  {anos.map((a) => (
                    <option key={a.idAno} value={a.idAno}>
                      {a.nombreNivel}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">Nombre de la Materia:</label>
                <input
                  type="text"
                  required
                  placeholder="Ej: Castellano, Matemáticas, Física..."
                  value={materiaForm.nombreMateria}
                  onChange={(e) => setMateriaForm({ ...materiaForm, nombreMateria: e.target.value })}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalType(null);
                    setModalError(null);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Multiple Subject Assignment Modal */}
      {modalType === 'asignacion' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="academic-asignacion-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setModalType(null);
              setModalError(null);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
        >
          <div className="bg-white dark:bg-[#0A0A0A] rounded-3xl max-w-xl w-full max-h-[90vh] overflow-y-auto border border-slate-200 dark:border-[#27272A] p-6 shadow-2xl animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#27272A] mb-4">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 rounded-xl border border-purple-200/70 dark:border-purple-800/50">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="academic-asignacion-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    Gestión de Materias por Docente
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-zinc-400">
                    Asigne o actualice simultáneamente las materias del pensum oficial para el profesor
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModalType(null);
                  setModalError(null);
                }}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 p-2 cursor-pointer rounded-xl"
                aria-label="Cerrar modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {modalError && (
              <div className="mb-4 p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800/70">
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                <span>{modalError}</span>
              </div>
            )}

            <form onSubmit={handleSaveBatchAsignacion} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider mb-1.5">
                  Docente:
                </label>
                <select
                  value={selectedDocenteId}
                  onChange={(e) => handleDocenteChange(Number(e.target.value))}
                  className="w-full bg-slate-50 dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-xl px-3.5 py-2.5 text-xs font-bold text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
                >
                  {eligibleDocentes.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.nombre} {d.apellidos} ({d.email})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-bold text-slate-700 dark:text-zinc-300 uppercase tracking-wider">
                    Materias a Asignar ({selectedMateriaIds.length} seleccionadas):
                  </label>
                  <div className="flex items-center space-x-2 text-xs">
                    <button
                      type="button"
                      onClick={selectAllMaterias}
                      className="text-purple-600 dark:text-purple-400 hover:text-purple-800 dark:hover:text-purple-300 font-bold hover:underline cursor-pointer"
                    >
                      Marcar todas
                    </button>
                    <span className="text-slate-300 dark:text-zinc-600">•</span>
                    <button
                      type="button"
                      onClick={deselectAllMaterias}
                      className="text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 font-bold hover:underline cursor-pointer"
                    >
                      Desmarcar
                    </button>
                  </div>
                </div>

                {(() => {
                  const docSelected = staffUsers.find((u) => u.id === selectedDocenteId);
                  const docExplicitAnos =
                    docSelected?.rol === 'docente' &&
                    Array.isArray(docSelected.anosAsignados) &&
                    docSelected.anosAsignados.length > 0
                      ? docSelected.anosAsignados
                      : null;
                  const visibleAnos = docExplicitAnos
                    ? anos.filter((a) => docExplicitAnos.includes(a.idAno))
                    : anos;

                  return (
                    <>
                      {docExplicitAnos && (
                        <div className="mb-2 p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/60 text-[11px] text-emerald-900 dark:text-emerald-200">
                          Docente restringido por configuración a:{' '}
                          <strong>
                            {visibleAnos.map((a) => a.nombreNivel.split(' - ')[0]).join(', ')}
                          </strong>
                        </div>
                      )}
                      <div className="max-h-64 overflow-y-auto space-y-3 pr-1 border border-slate-200 dark:border-[#27272A] rounded-2xl p-3 bg-slate-50/50 dark:bg-[#000000]">
                        {visibleAnos.length === 0 ? (
                          <p className="text-xs text-slate-500 dark:text-zinc-400 text-center py-4">
                            No hay materias disponibles dentro de los años escolares asignados a este docente.
                          </p>
                        ) : (
                          visibleAnos.map((ano) => {
                            const materiasDelAno = materias.filter((m) => m.idAno === ano.idAno);
                            if (materiasDelAno.length === 0) return null;

                            return (
                              <div key={ano.idAno} className="space-y-1.5">
                                <div className="text-[11px] font-black text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1 pt-1">
                                  {ano.nombreNivel}
                                </div>
                                <div className="space-y-1">
                                  {materiasDelAno.map((materia) => {
                                    const isSelected = selectedMateriaIds.includes(materia.idMateria);
                                    const alreadyAssigned = docenteMaterias.some(
                                      (dm) =>
                                        dm.idUsuario === selectedDocenteId &&
                                        dm.idMateria === materia.idMateria
                                    );

                                    return (
                                      <label
                                        key={materia.idMateria}
                                        className={`flex items-center justify-between p-2 rounded-xl border text-xs cursor-pointer transition-all ${
                                          isSelected
                                            ? 'bg-purple-50/80 dark:bg-purple-950/40 border-purple-300 dark:border-purple-700 font-bold text-purple-950 dark:text-purple-200 shadow-2xs'
                                            : 'bg-white dark:bg-[#121212] border-slate-200 dark:border-[#27272A] hover:bg-slate-100 dark:hover:bg-[#181818] text-slate-700 dark:text-zinc-300'
                                        }`}
                                      >
                                        <div className="flex items-center space-x-2.5">
                                          <input
                                            type="checkbox"
                                            checked={isSelected}
                                            onChange={() => toggleMateriaSelection(materia.idMateria)}
                                            className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500 border-slate-300 dark:border-zinc-600 cursor-pointer"
                                          />
                                          <span>{materia.nombreMateria}</span>
                                        </div>
                                        {alreadyAssigned && (
                                          <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded border border-emerald-200 dark:border-emerald-800/60">
                                            Asignada
                                          </span>
                                        )}
                                      </label>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="flex justify-end space-x-2 pt-3 border-t border-slate-100 dark:border-[#27272A]">
                <button
                  type="button"
                  onClick={() => {
                    setModalType(null);
                    setModalError(null);
                  }}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-[#181818] transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving || eligibleDocentes.length === 0}
                  className="px-5 py-2.5 rounded-xl text-xs font-bold bg-purple-600 hover:bg-purple-700 text-white shadow-md shadow-purple-100 dark:shadow-none transition-all disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Guardando asignaciones...' : `Guardar Asignaciones (${selectedMateriaIds.length})`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      </div>
  );
};
