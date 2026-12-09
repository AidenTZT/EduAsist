/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  RefreshCw,
  AlertCircle,
  Building,
  Clock,
  GraduationCap,
  ArrowLeft,
  CalendarCheck,
  Users,
  Sliders,
  X,
  UserCog,
  LogOut,
  DatabaseBackup,
  CalendarOff,
  Sun,
  Moon,
  ShieldAlert,
  Loader2,
} from 'lucide-react';
import { Navbar } from './components/Navbar.tsx';
import { InstallPWAButton } from './components/InstallPWAButton.tsx';
import { StaffLogin } from './components/StaffLogin.tsx';
import { AttendanceManager } from './components/AttendanceManager.tsx';
import { StudentsDirectory } from './components/StudentsDirectory.tsx';
import { AttendanceAudit } from './components/AttendanceAudit.tsx';
import { AcademicManager } from './components/AcademicManager.tsx';
import { StaffManager } from './components/StaffManager.tsx';
import { ScheduleManager } from './components/ScheduleManager.tsx';
import { ParentPortal } from './components/ParentPortal.tsx';
import { BackupRestoreManager } from './components/BackupRestoreManager.tsx';
import { TeacherTodaySubjects } from './components/TeacherTodaySubjects.tsx';
import { SuplenciasPanel } from './components/SuplenciasPanel.tsx';
import {
  fetchAnosEscolares,
  fetchSecciones,
  fetchMaterias,
  fetchDocenteMaterias,
  fetchRepresentantes,
  fetchEstudiantes,
  fetchUsers,
  fetchSuplencias,
  fetchLapsoActivo,
  fetchAuthMe,
  logoutSession,
  clearStoredAuthTokens,
} from './lib/api.ts';
import {
  useStaffInactivityGuard,
  clearStaffActivityStorage,
} from './hooks/useStaffInactivityGuard.ts';
import type {
  AnoEscolar,
  Seccion,
  Materia,
  DocenteMateria,
  SuplenciaDocente,
  Representante,
  Estudiante,
  Usuario,
  LoginResponse,
  LapsoEscolar,
} from './types.ts';
import { resolveUserCargo } from './lib/utils.ts';

const STAFF_IDLE_LOGOUT_MESSAGE =
  'Sesión cerrada automáticamente por inactividad para proteger la información del plantel';

export default function App() {
  // Navigation: 'staff' (institutional panel) or 'representante' (parent portal)
  const [portalMode, setPortalMode] = useState<'staff' | 'representante'>(() => {
    try {
      if (typeof window !== 'undefined' && window.location.hash) {
        const hashVal = window.location.hash.replace('#', '').trim().toLowerCase();
        if (hashVal === 'portal-representante') {
          return 'representante';
        }
      }
    } catch (_) {}
    return 'staff';
  });

  type DocenteTab =
    | 'asistencia'
    | 'estudiantes'
    | 'horarios'
    | 'auditoria'
    | 'suplencias'
    | 'academico'
    | 'usuarios'
    | 'restauracion';

  const VALID_TABS: DocenteTab[] = [
    'asistencia',
    'estudiantes',
    'horarios',
    'auditoria',
    'suplencias',
    'academico',
    'usuarios',
    'restauracion',
  ];

  const isTabAllowedForRole = (tab: DocenteTab, rol?: Usuario['rol']): boolean => {
    if (!rol) return ['horarios', 'asistencia', 'estudiantes'].includes(tab);
    if (tab === 'restauracion') return rol === 'director';
    if (tab === 'usuarios') return rol === 'director' || rol === 'coordinador';
    if (tab === 'auditoria' || tab === 'suplencias' || tab === 'academico') {
      return rol === 'director' || rol === 'coordinador' || rol === 'coordinador_seccional';
    }
    return true;
  };

  const sanitizeTabForRole = (tab: DocenteTab, rol?: Usuario['rol']): DocenteTab =>
    isTabAllowedForRole(tab, rol) ? tab : 'horarios';

  // Staff Sub-tabs: Read initial tab from URL hash if valid, otherwise default to 'horarios'
  const [activeDocenteTab, setActiveDocenteTab] = useState<DocenteTab>(() => {
    try {
      if (typeof window !== 'undefined' && window.location.hash) {
        const hashTab = window.location.hash.replace('#', '').trim().toLowerCase() as DocenteTab;
        if (VALID_TABS.includes(hashTab)) {
          return hashTab;
        }
      }
    } catch (_) {}
    return 'horarios';
  });

  // Datos maestros desde el servidor institucional EduAsist
  const [anos, setAnos] = useState<AnoEscolar[]>([]);
  const [secciones, setSecciones] = useState<Seccion[]>([]);
  const [materias, setMaterias] = useState<Materia[]>([]);
  const [docenteMaterias, setDocenteMaterias] = useState<DocenteMateria[]>([]);
  const [suplencias, setSuplencias] = useState<SuplenciaDocente[]>([]);
  const [representantes, setRepresentantes] = useState<Representante[]>([]);
  const [estudiantes, setEstudiantes] = useState<Estudiante[]>([]);
  const [staffUsers, setStaffUsers] = useState<Usuario[]>([]);
  const [activeLapso, setActiveLapso] = useState<LapsoEscolar | null>(null);
  const [lapsoLoaded, setLapsoLoaded] = useState<boolean>(false);
  const [academicRequestedTab, setAcademicRequestedTab] = useState<{
    tab: 'lapsos';
    timestamp: number;
  } | null>(null);

  // Authenticated Staff User (Director, Coordinador, or Docente)
  const [activeStaffUser, setActiveStaffUser] = useState<Usuario | null>(null);
  const activeStaffUserRef = React.useRef<Usuario | null>(null);
  useEffect(() => {
    activeStaffUserRef.current = activeStaffUser;
  }, [activeStaffUser]);

  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        const handleHashChange = () => {
          const hashVal = window.location.hash.replace('#', '').trim().toLowerCase();
          if (hashVal === 'portal-representante') {
            setPortalMode('representante');
            return;
          }
          const hashTab = hashVal as DocenteTab;
          if (VALID_TABS.includes(hashTab)) {
            setActiveDocenteTab(sanitizeTabForRole(hashTab, activeStaffUserRef.current?.rol));
          }
        };
        window.addEventListener('hashchange', handleHashChange);
        return () => window.removeEventListener('hashchange', handleHashChange);
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    try {
      if (typeof window === 'undefined') return;
      if (activeStaffUser && portalMode === 'staff') {
        const targetHash = `#${activeDocenteTab}`;
        if (window.location.hash !== targetHash) {
          window.history.replaceState(null, '', targetHash);
        }
      } else if (portalMode === 'representante') {
        if (window.location.hash !== '#portal-representante') {
          window.history.replaceState(null, '', '#portal-representante');
        }
      } else if (portalMode === 'staff' && window.location.hash === '#portal-representante') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch (_) {}
  }, [activeDocenteTab, activeStaffUser, portalMode]);

  // Authenticated representative for parent portal
  const [currentRepresentante, setCurrentRepresentante] = useState<Representante | null>(null);

  // Mobile Bottom Navigation "Más" Drawer State
  const [mobileMoreDrawerOpen, setMobileMoreDrawerOpen] = useState<boolean>(false);

  useEffect(() => {
    if (!mobileMoreDrawerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMoreDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMoreDrawerOpen]);

  // Modern Slate Dark Mode with safe localStorage access (iframe & storage partition safe)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const saved = localStorage.getItem('eduasist_theme') || localStorage.getItem('educontrol_theme');
        if (saved === 'dark' || saved === 'light') return saved;
      }
      return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    } catch (_) {
      return 'dark';
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    const iosStatusMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (theme === 'dark') {
      root.classList.add('dark');
      root.setAttribute('data-theme', 'dark');
      if (themeColorMeta) themeColorMeta.setAttribute('content', '#000000');
      if (iosStatusMeta) iosStatusMeta.setAttribute('content', 'black-translucent');
      if (body) {
        body.classList.add('dark');
        body.setAttribute('data-theme', 'dark');
      }
    } else {
      root.classList.remove('dark');
      root.setAttribute('data-theme', 'light');
      if (themeColorMeta) themeColorMeta.setAttribute('content', '#ffffff');
      if (iosStatusMeta) iosStatusMeta.setAttribute('content', 'default');
      if (body) {
        body.classList.remove('dark');
        body.setAttribute('data-theme', 'light');
      }
    }
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        localStorage.setItem('eduasist_theme', theme);
        localStorage.removeItem('educontrol_theme');
      }
    } catch (_) {}
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [staffSessionTiming, setStaffSessionTiming] = useState<{
    idleTimeoutMs: number;
    maxSessionMs: number;
  }>({
    idleTimeoutMs: 15 * 60 * 1000,
    maxSessionMs: 8 * 60 * 60 * 1000,
  });

  const portalModeRef = React.useRef<'staff' | 'representante'>(portalMode);
  const loadSeqRef = React.useRef<number>(0);
  useEffect(() => {
    portalModeRef.current = portalMode;
  }, [portalMode]);

  const clearSessionState = () => {
    setActiveStaffUser(null);
    setCurrentRepresentante(null);
    setAnos([]);
    setSecciones([]);
    setMaterias([]);
    setDocenteMaterias([]);
    setSuplencias([]);
    setRepresentantes([]);
    setEstudiantes([]);
    setStaffUsers([]);
    setActiveLapso(null);
    setLapsoLoaded(false);
    setAcademicRequestedTab(null);
    setMobileMoreDrawerOpen(false);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleUnauthorized = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          code?: string;
          message?: string;
          status?: number;
          portal?: 'staff' | 'representante';
        }>
      ).detail;
      if (detail?.portal && detail.portal !== portalModeRef.current) {
        return;
      }
      loadSeqRef.current += 1;
      setLoading(false);

      if (portalModeRef.current === 'representante') {
        setCurrentRepresentante(null);
        setMobileMoreDrawerOpen(false);
        setError(
          detail?.message ||
            'Su sesión de representante ha expirado o dejó de ser válida. Inicie sesión nuevamente.'
        );
        return;
      }

      clearSessionState();
      clearStaffActivityStorage();
      setActiveDocenteTab('horarios');
      if (detail?.code === 'SESSION_IDLE_TIMEOUT') {
        setError(STAFF_IDLE_LOGOUT_MESSAGE);
      } else {
        setError(
          detail?.message ||
            'Su sesión institucional ha expirado o dejó de ser válida. Inicie sesión nuevamente.'
        );
      }
    };
    window.addEventListener('eduasist:unauthorized', handleUnauthorized);

    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'EDUASIST_OPEN_REPRESENTANTE_PORTAL') {
        setMobileMoreDrawerOpen(false);
        setPortalMode('representante');
        try {
          window.location.hash = '#portal-representante';
        } catch (_) {}
      }
    };
    sw?.addEventListener('message', handleSwMessage);

    return () => {
      window.removeEventListener('eduasist:unauthorized', handleUnauthorized);
      sw?.removeEventListener('message', handleSwMessage);
    };
  }, []);

  const loadAllData = async (options?: { throwOnError?: boolean; skipAuthCheck?: boolean }) => {
    const reqSeq = ++loadSeqRef.current;
    if (!options?.throwOnError) {
      setError(null);
    }
    try {
      const authStatus = await fetchAuthMe().catch(() => null);
      if (reqSeq !== loadSeqRef.current) return;

      if (!options?.skipAuthCheck) {
        if (!authStatus?.authenticated || authStatus.type !== 'staff' || !authStatus.user) {
          clearSessionState();
          setActiveDocenteTab('horarios');
          if (authStatus?.code === 'SESSION_IDLE_TIMEOUT') {
            clearStaffActivityStorage();
            setError(STAFF_IDLE_LOGOUT_MESSAGE);
          } else if (
            authStatus?.authenticated &&
            authStatus.type === 'representante' &&
            authStatus.representante
          ) {
            setCurrentRepresentante(authStatus.representante);
            setPortalMode('representante');
          }
          return;
        }
      }

      const [
        anosData,
        seccionesData,
        materiasData,
        docenteMateriasData,
        suplenciasData,
        repsData,
        estsData,
        usersData,
        lapsoRes,
      ] = await Promise.all([
        fetchAnosEscolares(),
        fetchSecciones(),
        fetchMaterias(),
        fetchDocenteMaterias(),
        fetchSuplencias(),
        fetchRepresentantes(),
        fetchEstudiantes(),
        fetchUsers(),
        fetchLapsoActivo().catch(() => ({ lapsoActivo: null, lapsos: [] })),
      ]);

      if (reqSeq !== loadSeqRef.current) return;

      if (authStatus?.authenticated && authStatus.type === 'staff' && authStatus.user) {
        setActiveStaffUser(authStatus.user);
        setActiveDocenteTab((prev) => sanitizeTabForRole(prev, authStatus.user?.rol));
        if (authStatus.idleTimeoutMs && authStatus.maxSessionMs) {
          setStaffSessionTiming({
            idleTimeoutMs: authStatus.idleTimeoutMs,
            maxSessionMs: authStatus.maxSessionMs,
          });
        }
      }
      setAnos(anosData);
      setSecciones(seccionesData);
      setMaterias(materiasData);
      setDocenteMaterias(docenteMateriasData);
      setSuplencias(suplenciasData);
      setRepresentantes(repsData);
      setEstudiantes(estsData);
      setStaffUsers(usersData);
      setActiveLapso(lapsoRes?.lapsoActivo ?? null);
      setLapsoLoaded(true);
      setError(null);
    } catch (err: any) {
      if (reqSeq !== loadSeqRef.current) return;
      console.error('Error loading master data:', err);
      if (options?.throwOnError) {
        throw err;
      }
      setError(
        err.message || 'No se pudo conectar con el servidor institucional. Compruebe la conexión.'
      );
    } finally {
      if (reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  const handleRefreshData = () => loadAllData({ throwOnError: true });

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const currentAuth = await fetchAuthMe();
        if (!active) return;

        const openedForRepPortal =
          typeof window !== 'undefined' &&
          window.location.hash.replace('#', '').trim().toLowerCase() === 'portal-representante';

        if (currentAuth.authenticated) {
          if (currentAuth.type === 'staff' && currentAuth.user) {
            setActiveStaffUser(currentAuth.user);
            setCurrentRepresentante(null);
            setActiveDocenteTab((prev) => sanitizeTabForRole(prev, currentAuth.user?.rol));
            if (currentAuth.idleTimeoutMs && currentAuth.maxSessionMs) {
              setStaffSessionTiming({
                idleTimeoutMs: currentAuth.idleTimeoutMs,
                maxSessionMs: currentAuth.maxSessionMs,
              });
            }
            setPortalMode(openedForRepPortal ? 'representante' : 'staff');
            await loadAllData({ skipAuthCheck: true });
          } else if (currentAuth.type === 'representante' && currentAuth.representante) {
            setCurrentRepresentante(currentAuth.representante);
            setActiveStaffUser(null);
            setPortalMode('representante');
            setLoading(false);
          } else {
            setLoading(false);
          }
        } else {
          setActiveStaffUser(null);
          setCurrentRepresentante(null);
          clearStaffActivityStorage();
          if (currentAuth.code === 'SESSION_IDLE_TIMEOUT' && !openedForRepPortal) {
            setError(STAFF_IDLE_LOGOUT_MESSAGE);
          }
          setLoading(false);
        }
      } catch (err: any) {
        console.error('Error restoring local session:', err);
        if (active) setLoading(false);
      }
    }
    restoreSession();
    return () => {
      active = false;
    };
  }, []);

  // Autenticación estricta por portal: cada formulario solo admite su rol correspondiente
  const handleAuthSuccess = async (response: LoginResponse) => {
    if (portalMode === 'staff' && response.type !== 'staff') {
      return;
    }
    if (portalMode === 'representante' && response.type !== 'representante') {
      return;
    }

    setError(null);
    if (response.type === 'staff' && response.user) {
      if (response.idleTimeoutMs && response.maxSessionMs) {
        setStaffSessionTiming({
          idleTimeoutMs: response.idleTimeoutMs,
          maxSessionMs: response.maxSessionMs,
        });
      }
      setActiveStaffUser(response.user);
      setCurrentRepresentante(null);
      setActiveDocenteTab('horarios');
      setPortalMode('staff');
      setLoading(true);
      await loadAllData({ skipAuthCheck: true });
    } else if (response.type === 'representante' && response.representante) {
      clearSessionState();
      setCurrentRepresentante(response.representante);
      setPortalMode('representante');
      setLoading(false);
    }
  };

  // Strict Logout Handler: Destroy token and reset state to pristine state
  const handleLogoutStaff = async () => {
    clearStaffActivityStorage();
    try {
      await logoutSession('manual', 'staff');
    } catch (_) {}
    loadSeqRef.current += 1;
    clearSessionState();
    setActiveDocenteTab('horarios');
    setError(null);
    setPortalMode('staff');
  };

  const handleIdleLogoutStaff = async (options?: { fromOtherTab?: boolean }) => {
    clearStaffActivityStorage();
    if (options?.fromOtherTab) {
      clearStoredAuthTokens('staff');
    } else {
      try {
        await logoutSession('idle_timeout', 'staff');
      } catch (_) {}
    }
    loadSeqRef.current += 1;
    clearSessionState();
    setActiveDocenteTab('horarios');
    setLoading(false);
    setPortalMode('staff');
    setError(STAFF_IDLE_LOGOUT_MESSAGE);
  };

  const handleLogoutRepresentante = async () => {
    try {
      await logoutSession('manual', 'representante');
    } catch (_) {}
    setCurrentRepresentante(null);
    setActiveStaffUser(null);
    setError(null);
    setPortalMode('representante');
  };

  const staffInactivityGuard = useStaffInactivityGuard({
    enabled: !loading && portalMode === 'staff' && Boolean(activeStaffUser),
    idleTimeoutMs: staffSessionTiming.idleTimeoutMs,
    onIdleLogout: handleIdleLogoutStaff,
    onManualLogout: handleLogoutStaff,
  });

  const [attendanceTarget, setAttendanceTarget] = useState<{
    idAno?: number;
    idSeccion?: number;
    idMateria?: number;
    fecha?: string;
    timestamp: number;
  } | null>(null);

  const handleGoToAttendanceFromSchedule = (
    materiaId?: number,
    seccionId?: number,
    fechaStr?: string,
    anoId?: number
  ) => {
    if (materiaId || seccionId || fechaStr || anoId) {
      const secObj = secciones.find((s) => s.idSeccion === seccionId);
      const matObj = materias.find((m) => m.idMateria === materiaId);
      setAttendanceTarget({
        idAno: anoId || secObj?.idAno || matObj?.idAno,
        idSeccion: seccionId,
        idMateria: materiaId,
        ...(fechaStr ? { fecha: fechaStr } : {}),
        timestamp: Date.now(),
      });
    }
    setActiveDocenteTab('asistencia');
  };

  const canManageLapsos =
    activeStaffUser?.rol === 'director' || activeStaffUser?.rol === 'coordinador';

  const handleGoToLapsosConfig = () => {
    if (!canManageLapsos) return;
    setAcademicRequestedTab({ tab: 'lapsos', timestamp: Date.now() });
    setActiveDocenteTab('academico');
  };

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-slate-50 dark:bg-[#000000] flex flex-col font-sans text-slate-900 dark:text-[#F4F4F5] transition-colors">
      {/* Responsive Navigation Header */}
      <Navbar
        currentView={portalMode === 'staff' ? 'docente' : 'representante'}
        onViewChange={(view) => {
          // Si hay algún usuario autenticado, bloquear cambio de portal hasta que cierre sesión
          if (activeStaffUser || currentRepresentante) {
            return;
          }
          setError(null);
          if (view === 'docente') {
            setPortalMode('staff');
          } else {
            setPortalMode('representante');
          }
        }}
        activeDocenteTab={activeDocenteTab}
        onDocenteTabChange={(t) => setActiveDocenteTab(t)}
        activeUser={activeStaffUser}
        allStaffUsers={staffUsers}
        representanteAuthed={!!currentRepresentante}
        onLogoutRepresentante={handleLogoutRepresentante}
        onLogoutStaff={handleLogoutStaff}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      {/* Main Responsive Content with bottom padding to avoid Mobile Tab Bar overlap */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 py-5 pb-28 md:pb-6">
        {/* Loading Spinner */}
        {loading && (
          <div className="bg-white dark:bg-[#121212] rounded-3xl p-12 text-center border border-slate-200/90 dark:border-[#27272A] shadow-xs my-8 max-w-lg mx-auto">
            <RefreshCw className="w-8 h-8 animate-spin text-indigo-600 dark:text-indigo-400 mx-auto mb-3" />
            <h3 className="text-base font-bold text-slate-800 dark:text-[#F4F4F5]">
              Verificando sesión y cargando datos...
            </h3>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
              Sincronizando años escolares, secciones, materias, estudiantes y horarios.
            </p>
          </div>
        )}

        {/* Error Banner */}
        {error && !loading && (
          <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 p-4 rounded-2xl mb-6 flex items-start space-x-3">
            <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h4 className="text-sm font-bold text-rose-900 dark:text-rose-200">Aviso de sesión o conexión</h4>
              <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">{error}</p>
              {activeStaffUser && (
                <button
                  onClick={() => loadAllData()}
                  className="mt-2 text-xs font-bold text-rose-800 dark:text-rose-300 underline hover:text-rose-950 dark:hover:text-rose-100 cursor-pointer"
                >
                  Reintentar sincronización
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="p-1 text-rose-500 hover:text-rose-700 dark:hover:text-rose-300 cursor-pointer"
              aria-label="Cerrar aviso"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Portal 1: Staff Institutional Panel */}
        {!loading && portalMode === 'staff' && (
          <>
            {!activeStaffUser ? (
              /* CRITICAL REQUIREMENT 1: Only Institutional Login Form + Link to Parent Portal */
              <StaffLogin
                onLoginSuccess={handleAuthSuccess}
                onSwitchToRepresentante={() => {
                  setError(null);
                  setPortalMode('representante');
                }}
              />
            ) : (
              /* Authenticated Staff Workspace */
              <div className="transition-all space-y-6">
                {lapsoLoaded &&
                  !activeLapso &&
                  ['estudiantes', 'suplencias', 'usuarios', 'restauracion'].includes(activeDocenteTab) && (
                    <div className="p-4 rounded-2xl bg-amber-50/95 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800/80 text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                      <div className="flex items-start gap-3">
                        <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 shrink-0">
                          <CalendarOff className="w-5 h-5" />
                        </div>
                        <div className="space-y-0.5">
                          <p className="text-xs sm:text-sm font-extrabold">
                            Período de vacaciones o receso escolar (sin lapso activo)
                          </p>
                          <p className="text-xs text-amber-800/95 dark:text-amber-300/90 leading-relaxed">
                            No hay un lapso escolar activo en curso. El registro de asistencia y las notificaciones permanecen pausadas hasta activar el siguiente lapso o año escolar.
                          </p>
                        </div>
                      </div>
                      {canManageLapsos && (
                        <button
                          type="button"
                          onClick={handleGoToLapsosConfig}
                          className="px-3.5 py-2 min-h-[38px] rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs shrink-0 cursor-pointer transition-colors"
                        >
                          Activar Lapso Escolar
                        </button>
                      )}
                    </div>
                  )}

                {/* Sub-Tabs Components */}
                {activeDocenteTab === 'horarios' && (
                  <div className="space-y-6">
                    {(activeStaffUser.rol === 'docente' || activeStaffUser.rol === 'docente_suplente') && (
                      <TeacherTodaySubjects
                        currentUser={activeStaffUser}
                        anos={anos}
                        secciones={secciones}
                        materias={materias}
                        docenteMaterias={docenteMaterias}
                        suplencias={suplencias}
                        estudiantes={estudiantes}
                        activeLapso={activeLapso}
                        lapsoLoaded={lapsoLoaded}
                        onRefreshData={handleRefreshData}
                        onSelectClassForAttendance={({ materiaId, seccionId, anoId, fecha }) =>
                          handleGoToAttendanceFromSchedule(materiaId, seccionId, fecha, anoId)
                        }
                        onViewFullSchedule={() => {
                          const el = document.getElementById('teacher-full-schedule');
                          el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }}
                      />
                    )}
                    <div id="teacher-full-schedule">
                      <ScheduleManager
                        anos={anos}
                        secciones={secciones}
                        materias={materias}
                        docenteMaterias={docenteMaterias}
                        suplencias={suplencias}
                        staffUsers={staffUsers}
                        currentUser={activeStaffUser}
                        activeLapso={activeLapso}
                        lapsoLoaded={lapsoLoaded}
                        onOpenLapsosConfig={canManageLapsos ? handleGoToLapsosConfig : undefined}
                        onRefreshData={handleRefreshData}
                        onGoToAttendance={handleGoToAttendanceFromSchedule}
                      />
                    </div>
                  </div>
                )}

                {activeDocenteTab === 'asistencia' && (
                  <AttendanceManager
                    anos={anos}
                    secciones={secciones}
                    materias={materias}
                    docenteMaterias={docenteMaterias}
                    suplencias={suplencias}
                    estudiantes={estudiantes}
                    currentUser={activeStaffUser}
                    activeLapso={activeLapso}
                    lapsoLoaded={lapsoLoaded}
                    onOpenLapsosConfig={canManageLapsos ? handleGoToLapsosConfig : undefined}
                    onRefreshData={handleRefreshData}
                    preselectedTarget={attendanceTarget}
                  />
                )}

                {activeDocenteTab === 'estudiantes' && (
                  <StudentsDirectory
                    anos={anos}
                    secciones={secciones}
                    representantes={representantes}
                    estudiantes={estudiantes}
                    currentUser={activeStaffUser}
                    onRefreshData={handleRefreshData}
                  />
                )}

                {activeDocenteTab === 'auditoria' &&
                  ['director', 'coordinador', 'coordinador_seccional'].includes(activeStaffUser.rol) && (
                    <AttendanceAudit
                      anos={anos}
                      secciones={secciones}
                      materias={materias}
                      currentUser={activeStaffUser}
                      activeLapso={activeLapso}
                      lapsoLoaded={lapsoLoaded}
                      onOpenLapsosConfig={canManageLapsos ? handleGoToLapsosConfig : undefined}
                      onRefreshData={handleRefreshData}
                    />
                  )}

                {activeDocenteTab === 'suplencias' &&
                  ['director', 'coordinador', 'coordinador_seccional'].includes(activeStaffUser.rol) && (
                    <SuplenciasPanel
                      anos={anos}
                      secciones={secciones}
                      materias={materias}
                      docenteMaterias={docenteMaterias}
                      suplencias={suplencias}
                      staffUsers={staffUsers}
                      currentUser={activeStaffUser}
                      onRefreshData={handleRefreshData}
                    />
                  )}

                {activeDocenteTab === 'academico' &&
                  ['director', 'coordinador', 'coordinador_seccional'].includes(activeStaffUser.rol) && (
                    <AcademicManager
                      anos={anos}
                      secciones={secciones}
                      materias={materias}
                      docenteMaterias={docenteMaterias}
                      suplencias={suplencias}
                      staffUsers={staffUsers}
                      estudiantes={estudiantes}
                      currentUser={activeStaffUser}
                      activeLapso={activeLapso}
                      lapsoLoaded={lapsoLoaded}
                      requestedTab={academicRequestedTab}
                      onRefreshData={handleRefreshData}
                    />
                  )}

                {activeDocenteTab === 'usuarios' &&
                  ['director', 'coordinador'].includes(activeStaffUser.rol) && (
                    <StaffManager
                      currentUser={activeStaffUser}
                      staffUsers={staffUsers}
                      anos={anos}
                      secciones={secciones}
                      materias={materias}
                      docenteMaterias={docenteMaterias}
                      suplencias={suplencias}
                      onRefreshData={handleRefreshData}
                    />
                  )}

                {activeDocenteTab === 'restauracion' && activeStaffUser?.rol === 'director' && (
                  <BackupRestoreManager
                    currentUser={activeStaffUser}
                    onRefreshData={handleRefreshData}
                  />
                )}
              </div>
            )}
          </>
        )}

        {/* Portal 2: Parent Portal */}
        {!loading && portalMode === 'representante' && (
          <div className="transition-all">
            {!currentRepresentante && (
              <div className="mb-4">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setPortalMode('staff');
                  }}
                  className="inline-flex items-center space-x-1.5 text-xs font-bold text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Volver a Acceso Institucional</span>
                </button>
              </div>
            )}

            <ParentPortal
              initialRepresentante={currentRepresentante}
              onAuthSuccess={handleAuthSuccess}
              onLogout={handleLogoutRepresentante}
              onSwitchToStaff={() => {
                if (!currentRepresentante) {
                  setError(null);
                  setPortalMode('staff');
                }
              }}
            />
          </div>
        )}
      </main>

      {/* CRITICAL REQUIREMENT 5: Fixed Mobile Bottom Tab Bar (< md) for Authenticated Staff */}
      {!loading && portalMode === 'staff' && activeStaffUser && (
        <nav className="fixed bottom-0 inset-x-0 z-30 md:hidden bg-white/95 dark:bg-[#121212]/95 border-t border-slate-200 dark:border-[#27272A] backdrop-blur-md shadow-lg transition-colors pb-[env(safe-area-inset-bottom)]">
          <div className="grid grid-cols-4 h-16 max-w-md mx-auto">
            {/* 1. Horarios */}
            <button
              type="button"
              onClick={() => setActiveDocenteTab('horarios')}
              className={`flex flex-col items-center justify-center py-1 transition-colors cursor-pointer ${
                activeDocenteTab === 'horarios'
                  ? 'text-indigo-600 dark:text-indigo-400 font-extrabold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Clock className="w-5 h-5" />
              <span className="text-[10px] mt-1 leading-none">Horarios</span>
            </button>

            {/* 2. Asistencia */}
            <button
              type="button"
              onClick={() => setActiveDocenteTab('asistencia')}
              className={`flex flex-col items-center justify-center py-1 transition-colors cursor-pointer ${
                activeDocenteTab === 'asistencia'
                  ? 'text-indigo-600 dark:text-indigo-400 font-extrabold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <CalendarCheck className="w-5 h-5" />
              <span className="text-[10px] mt-1 leading-none">Asistencia</span>
            </button>

            {/* 3. Estudiantes */}
            <button
              type="button"
              onClick={() => setActiveDocenteTab('estudiantes')}
              className={`flex flex-col items-center justify-center py-1 transition-colors cursor-pointer ${
                activeDocenteTab === 'estudiantes'
                  ? 'text-indigo-600 dark:text-indigo-400 font-extrabold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Users className="w-5 h-5" />
              <span className="text-[10px] mt-1 leading-none">Alumnos</span>
            </button>

            {/* 5. Más / Opciones Administrativas */}
            <button
              type="button"
              onClick={() => setMobileMoreDrawerOpen(true)}
              className={`flex flex-col items-center justify-center py-1 transition-colors cursor-pointer ${
                ['auditoria', 'suplencias', 'academico', 'usuarios', 'restauracion'].includes(activeDocenteTab)
                  ? 'text-purple-600 dark:text-purple-400 font-extrabold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Sliders className="w-5 h-5" />
              <span className="text-[10px] mt-1 leading-none">Más</span>
            </button>
          </div>
        </nav>
      )}

      {/* Mobile "Más" Bottom Sheet / Action Drawer */}
      {mobileMoreDrawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setMobileMoreDrawerOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-more-drawer-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] w-full sm:max-w-md max-h-[85vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border border-slate-200 dark:border-[#27272A] shadow-2xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] space-y-4 animate-in slide-in-from-bottom duration-200"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-[#27272A]">
              <div className="flex items-center space-x-2">
                <div className="p-2 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 rounded-xl">
                  <Sliders className="w-4 h-4" />
                </div>
                <h3 id="mobile-more-drawer-title" className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">
                  Módulos y Opciones del Sistema
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setMobileMoreDrawerOpen(false)}
                aria-label="Cerrar menú"
                className="p-2 rounded-lg text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-1.5">
              {(activeStaffUser?.rol === 'director' ||
                activeStaffUser?.rol === 'coordinador' ||
                activeStaffUser?.rol === 'coordinador_seccional') && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveDocenteTab('auditoria');
                    setMobileMoreDrawerOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-3 rounded-xl text-xs font-bold flex items-center space-x-2.5 transition-colors cursor-pointer ${
                    activeDocenteTab === 'auditoria'
                      ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                  }`}
                >
                  <Clock className="w-4 h-4 text-amber-500" />
                  <span>Asistencia General &amp; Auditoría</span>
                </button>
              )}

              {(activeStaffUser?.rol === 'director' ||
                activeStaffUser?.rol === 'coordinador' ||
                activeStaffUser?.rol === 'coordinador_seccional') && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDocenteTab('suplencias');
                      setMobileMoreDrawerOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-3 rounded-xl text-xs font-bold flex items-center space-x-2.5 transition-colors cursor-pointer ${
                      activeDocenteTab === 'suplencias'
                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <RefreshCw className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>Panel de Suplencias</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setActiveDocenteTab('academico');
                      setMobileMoreDrawerOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-3 rounded-xl text-xs font-bold flex items-center space-x-2.5 transition-colors cursor-pointer ${
                      activeDocenteTab === 'academico'
                        ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <Building className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                    <span>Gestión Académica y Calendario</span>
                  </button>
                </>
              )}

              {(activeStaffUser?.rol === 'director' || activeStaffUser?.rol === 'coordinador') && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveDocenteTab('usuarios');
                    setMobileMoreDrawerOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-3 rounded-xl text-xs font-bold flex items-center space-x-2.5 transition-colors cursor-pointer ${
                    activeDocenteTab === 'usuarios'
                      ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                  }`}
                >
                  <UserCog className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <span>Gestión de Personal &amp; Roles</span>
                </button>
              )}

              {activeStaffUser?.rol === 'director' && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveDocenteTab('restauracion');
                    setMobileMoreDrawerOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-3 rounded-xl text-xs font-bold flex items-center space-x-2.5 transition-colors cursor-pointer ${
                    activeDocenteTab === 'restauracion'
                      ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                  }`}
                >
                  <DatabaseBackup className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <span>Respaldo &amp; Ciclo Escolar</span>
                </button>
              )}

              <div className="pt-2 border-t border-slate-100 dark:border-[#27272A] space-y-2">
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="w-full py-2.5 px-3 min-h-[42px] rounded-xl bg-slate-100 dark:bg-[#181818] text-slate-800 dark:text-[#F4F4F5] text-xs font-bold flex items-center justify-center gap-2 border border-slate-200 dark:border-[#27272A] cursor-pointer transition-colors"
                >
                  {theme === 'dark' ? (
                    <>
                      <Sun className="w-4 h-4 text-amber-400 shrink-0" />
                      <span>Cambiar a Modo Claro</span>
                    </>
                  ) : (
                    <>
                      <Moon className="w-4 h-4 text-slate-600 shrink-0" />
                      <span>Cambiar a Modo Oscuro</span>
                    </>
                  )}
                </button>
                <InstallPWAButton accent="indigo" alwaysShow />
                <button
                  type="button"
                  onClick={handleLogoutStaff}
                  className="w-full py-2.5 px-3 min-h-[42px] rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 text-xs font-bold flex items-center justify-center space-x-1.5 border border-rose-200 dark:border-rose-900 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Cerrar Sesión</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de advertencia de cierre automático por inactividad (Personal Institucional) */}
      {staffInactivityGuard.warningOpen && !loading && portalMode === 'staff' && activeStaffUser && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="staff-idle-modal-title"
          aria-describedby="staff-idle-modal-desc"
        >
          <div className="bg-white dark:bg-[#121212] w-full max-w-md rounded-3xl border border-amber-200 dark:border-amber-800/80 shadow-2xl p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start gap-3.5">
              <div className="w-11 h-11 rounded-2xl bg-amber-100 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 border border-amber-200 dark:border-amber-800">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3
                  id="staff-idle-modal-title"
                  className="text-base font-extrabold text-slate-900 dark:text-[#F4F4F5]"
                >
                  Sesión próxima a cerrarse por inactividad
                </h3>
                <p
                  id="staff-idle-modal-desc"
                  className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed"
                >
                  Para proteger la información institucional del plantel, su sesión se cerrará automáticamente en:
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200/80 dark:border-amber-900/80 p-4 flex items-center justify-between">
              <span className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                Tiempo restante
              </span>
              <span className="text-2xl font-black tabular-nums text-amber-700 dark:text-amber-300">
                {staffInactivityGuard.remainingSeconds} s
              </span>
            </div>

            {staffInactivityGuard.extendError && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-700 dark:text-rose-300"
              >
                {staffInactivityGuard.extendError}
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                onClick={staffInactivityGuard.handleLogoutNow}
                disabled={staffInactivityGuard.extendingSession}
                className="flex-1 py-2.5 px-4 min-h-[42px] rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-[#181818] dark:hover:bg-[#222226] text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-[#27272A] flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Cerrar sesión</span>
              </button>
              <button
                type="button"
                onClick={staffInactivityGuard.handleContinueSession}
                disabled={staffInactivityGuard.extendingSession}
                autoFocus
                className="flex-1 py-2.5 px-4 min-h-[42px] rounded-xl text-xs font-extrabold bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-100 dark:shadow-none flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer"
              >
                {staffInactivityGuard.extendingSession ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Renovando...</span>
                  </>
                ) : (
                  <span>Continuar sesión</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Responsive Footer */}
      <footer className="bg-white dark:bg-[#000000] border-t border-slate-200 dark:border-[#27272A] mt-auto py-5 text-xs text-slate-500 dark:text-zinc-400 transition-colors">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-center sm:text-left">
            <span className="flex items-center space-x-1.5 font-semibold text-slate-700 dark:text-slate-300">
              <GraduationCap className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>EduAsist • Control de Asistencia Escolar</span>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-zinc-700">•</span>
            <span className="font-medium">
              Portal Activo:{' '}
              <strong className="text-indigo-700 dark:text-indigo-400">
                {portalMode === 'staff'
                  ? `Institucional (${
                      activeStaffUser
                        ? resolveUserCargo(activeStaffUser.cargo, activeStaffUser.rol)
                        : 'Acceso al plantel'
                    })`
                  : 'Representantes'}
              </strong>
            </span>
          </div>

          <div className="flex items-center space-x-4">
            <span className="text-slate-500 dark:text-zinc-500">EduAsist © 2026</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
