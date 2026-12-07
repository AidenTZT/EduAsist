import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  GraduationCap,
  Database,
  Users,
  ShieldCheck,
  Clock,
  BookOpen,
  CalendarCheck,
  Menu,
  X,
  UserCheck,
  Building,
  UserCog,
  LogOut,
  Sun,
  Moon,
  DatabaseBackup,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { InstallPWAButton } from './InstallPWAButton.tsx';
import type { Usuario, RolUsuario } from '../types.ts';
import {
  getDefaultCargoForRol,
  getLocalNowTimeHHMMSS,
  resolveUserCargo,
} from '../lib/utils.ts';

type DocenteNavTab =
  | 'asistencia'
  | 'estudiantes'
  | 'horarios'
  | 'auditoria'
  | 'suplencias'
  | 'academico'
  | 'usuarios'
  | 'restauracion';

interface NavbarProps {
  currentView: 'portal-selector' | 'docente' | 'representante';
  onViewChange: (view: 'portal-selector' | 'docente' | 'representante') => void;
  activeDocenteTab: DocenteNavTab;
  onDocenteTabChange: (tab: DocenteNavTab) => void;
  activeUser: Usuario | null;
  allStaffUsers: Usuario[];
  onSelectStaffUser?: (user: Usuario) => void;
  representanteAuthed: boolean;
  onLogoutRepresentante: () => void;
  onLogoutStaff: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentView,
  onViewChange,
  activeDocenteTab,
  onDocenteTabChange,
  activeUser,
  representanteAuthed,
  onLogoutRepresentante,
  onLogoutStaff,
  theme,
  onToggleTheme,
}) => {
  const [serverTime, setServerTime] = useState<string>('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  const navCarouselRef = useRef<HTMLDivElement | null>(null);
  const [navScrollState, setNavScrollState] = useState<{
    canScrollLeft: boolean;
    canScrollRight: boolean;
    hasOverflow: boolean;
  }>({ canScrollLeft: false, canScrollRight: false, hasOverflow: false });

  const updateNavScrollState = useCallback(() => {
    const el = navCarouselRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const hasOverflow = maxScroll > 4;
    setNavScrollState({
      hasOverflow,
      canScrollLeft: el.scrollLeft > 4,
      canScrollRight: el.scrollLeft < maxScroll - 4,
    });
  }, []);

  useEffect(() => {
    updateNavScrollState();
    const el = navCarouselRef.current;
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => updateNavScrollState());
      observer.observe(el);
    }
    window.addEventListener('resize', updateNavScrollState);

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
      window.removeEventListener('resize', updateNavScrollState);
      el?.removeEventListener('wheel', handleWheel);
    };
  }, [updateNavScrollState, currentView, activeUser?.rol, activeUser?.id]);

  useEffect(() => {
    const el = navCarouselRef.current;
    if (!el) return;
    const activeBtn = el.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (activeBtn) {
      activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [activeDocenteTab]);

  const scrollNavBy = (direction: 'left' | 'right') => {
    const el = navCarouselRef.current;
    if (!el) return;
    const step = Math.max(220, Math.round(el.clientWidth * 0.65));
    el.scrollBy({
      left: direction === 'left' ? -step : step,
      behavior: 'smooth',
    });
  };

  const handleSelectNavTab = (
    tab: DocenteNavTab,
    targetEl?: HTMLButtonElement | null
  ) => {
    onDocenteTabChange(tab);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  };

  useEffect(() => {
    const updateClock = () => {
      setServerTime(getLocalNowTimeHHMMSS());
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  const getRoleBadge = (rol: RolUsuario) => {
    switch (rol) {
      case 'director':
        return {
          label: 'Director General',
          bg: 'bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800',
          dot: 'bg-purple-600 dark:bg-purple-400',
        };
      case 'coordinador':
        return {
          label: 'Coordinador Académico',
          bg: 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800',
          dot: 'bg-blue-600 dark:bg-blue-400',
        };
      case 'coordinador_seccional':
        return {
          label: 'Coordinador Seccional',
          bg: 'bg-cyan-100 dark:bg-cyan-950/60 text-cyan-800 dark:text-cyan-300 border-cyan-200 dark:border-cyan-800',
          dot: 'bg-cyan-600 dark:bg-cyan-400',
        };
      case 'docente_suplente':
        return {
          label: 'Docente Suplente',
          bg: 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800',
          dot: 'bg-amber-600 dark:bg-amber-400',
        };
      case 'docente':
      default:
        return {
          label: 'Docente de Aula',
          bg: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
          dot: 'bg-emerald-600 dark:bg-emerald-400',
        };
    }
  };

  const isAnyUserAuthenticated = !!activeUser || !!representanteAuthed;
  const currentRoleInfo = activeUser ? getRoleBadge(activeUser.rol) : null;
  const activeUserCargo = activeUser ? resolveUserCargo(activeUser.cargo, activeUser.rol) : '';
  const hasCustomCargo = activeUser
    ? activeUserCargo.toLowerCase() !== getDefaultCargoForRol(activeUser.rol).toLowerCase()
    : false;

  return (
    <header className="sticky top-0 z-40 w-full bg-white/95 dark:bg-[#000000]/95 backdrop-blur-md border-b border-slate-200 dark:border-[#27272A] shadow-xs transition-colors pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <div className="max-w-7xl mx-auto px-2.5 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 min-h-[56px] sm:h-16 py-1.5 sm:py-0">
          {/* Logo & Mobile Menu Trigger */}
          <div className="flex items-center gap-1.5 sm:gap-3 flex-1 min-w-0 overflow-hidden">
            {/* Mobile menu trigger */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="md:hidden p-2 min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#181818] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors shrink-0 cursor-pointer"
              aria-label="Menú principal"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="w-5 h-5 sm:w-6 sm:h-6" /> : <Menu className="w-5 h-5 sm:w-6 sm:h-6" />}
            </button>

            <button
              type="button"
              onClick={() => {
                // If staff is authenticated, clicking logo goes to default Horarios
                if (activeUser) {
                  onDocenteTabChange('horarios');
                  onViewChange('docente');
                } else if (representanteAuthed) {
                  onViewChange('representante');
                } else {
                  onViewChange('docente');
                }
              }}
              className="flex items-center gap-2 sm:gap-3 text-left focus:outline-none group cursor-pointer min-w-0 flex-1"
              title="EduAsist"
            >
              <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl bg-linear-to-tr from-indigo-600 to-blue-600 flex items-center justify-center text-white shadow-md shadow-indigo-100 dark:shadow-none shrink-0 group-hover:scale-105 transition-transform">
                <GraduationCap className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>

              <div className="min-w-0 flex-1">
                <span className="block font-extrabold text-sm sm:text-base lg:text-lg tracking-tight text-slate-900 dark:text-[#F4F4F5] truncate">
                  EduAsist <span className="hidden lg:inline text-indigo-600 dark:text-indigo-400 font-black">Escolar</span>
                </span>
                <p className="hidden lg:block text-[11px] text-slate-500 dark:text-slate-400 font-medium truncate">
                  Control de Asistencia Escolar
                </p>
              </div>
            </button>
          </div>

          {/* Center: Portal Switcher (ONLY VISIBLE IN LOGIN SCENARIO - DISAPPEARS COMPLETELY ONCE ANY USER IS AUTHENTICATED) */}
          {!isAnyUserAuthenticated && (
            <div className="hidden md:flex items-center bg-slate-100 dark:bg-[#181818] p-1 rounded-xl border border-slate-200/80 dark:border-[#27272A] shrink-0">
              <button
                type="button"
                onClick={() => onViewChange('docente')}
                className={`flex items-center space-x-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  currentView === 'docente'
                    ? 'bg-white dark:bg-[#121212] text-indigo-700 dark:text-indigo-400 shadow-xs border border-slate-200/60 dark:border-[#27272A]'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <BookOpen className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>Panel Institucional</span>
              </button>
              <button
                type="button"
                onClick={() => onViewChange('representante')}
                className={`flex items-center space-x-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  currentView === 'representante'
                    ? 'bg-white dark:bg-[#121212] text-emerald-700 dark:text-emerald-400 shadow-xs border border-slate-200/60 dark:border-[#27272A]'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Portal del Representante</span>
              </button>
            </div>
          )}

          {/* Right: Active Role, Clock, Install, Theme & Logout */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Live Server Clock */}
            <div className="hidden lg:flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
              <Clock className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
              <span className="font-bold">{serverTime || '--:--:--'}</span>
            </div>

            {/* Active User Identity Badge (Only when authenticated as Staff on md+) */}
            {currentView === 'docente' && activeUser && (
              <div className="hidden md:flex items-center space-x-2 px-2.5 py-1 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-left max-w-[175px] lg:max-w-none">
                <div className="w-7 h-7 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold text-xs shrink-0">
                  {activeUser.nombre[0]}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-800 dark:text-[#F4F4F5] leading-tight truncate">
                    {activeUser.nombre} {activeUser.apellidos}
                  </p>
                  <div className="flex items-center flex-wrap gap-1 mt-0.5">
                    {hasCustomCargo ? (
                      <>
                        <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 leading-tight truncate max-w-[130px] lg:max-w-[160px]">
                          {activeUserCargo}
                        </span>
                        <span
                          className={`hidden lg:inline-block px-1.5 py-0.5 rounded text-[9px] font-bold uppercase border ${
                            currentRoleInfo?.bg
                          }`}
                          title={`Rol del sistema: ${currentRoleInfo?.label}`}
                        >
                          {currentRoleInfo?.label}
                        </span>
                      </>
                    ) : (
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase border truncate max-w-[130px] lg:max-w-none ${
                          currentRoleInfo?.bg
                        }`}
                        title={`Rol del sistema: ${currentRoleInfo?.label}`}
                      >
                        {activeUserCargo}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* PWA Install Button (Always visible on mobile, tablet & desktop when not installed) */}
            <PWAInstallButton />

            {/* OLED Dark Mode Toggle */}
            <button
              type="button"
              onClick={onToggleTheme}
              className="p-2 rounded-xl text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#27272A] border border-slate-200 dark:border-[#27272A] transition-colors cursor-pointer flex items-center justify-center min-w-[38px] min-h-[38px] sm:min-w-[40px] sm:min-h-[40px] shrink-0"
              title={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro OLED (Negro Puro #000000)'}
              aria-label="Alternar modo oscuro / claro"
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4 text-slate-600" />
              )}
            </button>

            {/* Logout Buttons for Each Portal (Strict Session Control) */}
            {currentView === 'docente' && activeUser && (
              <button
                type="button"
                onClick={onLogoutStaff}
                className="text-[11px] sm:text-xs font-bold text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 px-2 sm:px-2.5 lg:px-3 min-h-[38px] sm:min-h-[40px] rounded-xl border border-rose-200 dark:border-rose-900 transition-colors flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap"
                title="Cerrar sesión institucional y destruir credenciales"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden lg:inline">Cerrar Sesión</span>
                <span className="lg:hidden">Salir</span>
              </button>
            )}

            {currentView === 'representante' && representanteAuthed && (
              <button
                type="button"
                onClick={onLogoutRepresentante}
                className="text-[11px] sm:text-xs font-bold text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 px-2 sm:px-2.5 lg:px-3 min-h-[38px] sm:min-h-[40px] rounded-xl border border-rose-200 dark:border-rose-900 transition-colors flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap"
                title="Cerrar sesión de representante"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden lg:inline">Cerrar Sesión</span>
                <span className="lg:hidden">Salir</span>
              </button>
            )}
          </div>
        </div>

        {/* Sub-nav Carousel for Desktop & Tablet Docente Tabs (ONLY shown when staff user is authenticated) */}
        {currentView === 'docente' && activeUser && (
          <div className="hidden md:block border-t border-slate-100 dark:border-[#27272A] py-2">
            <div className="flex items-center gap-1.5">
              {navScrollState.hasOverflow && (
                <button
                  type="button"
                  onClick={() => scrollNavBy('left')}
                  disabled={!navScrollState.canScrollLeft}
                  aria-label="Desplazar módulos a la izquierda"
                  className="shrink-0 w-8 h-8 rounded-lg border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-[#222226] disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              )}

              <div className="relative flex-1 min-w-0">
                {navScrollState.canScrollLeft && (
                  <div className="pointer-events-none absolute left-0 top-0 bottom-0 w-5 z-10 bg-gradient-to-r from-white dark:from-[#000000] to-transparent" />
                )}

                <div
                  ref={navCarouselRef}
                  role="tablist"
                  aria-label="Módulos del Panel Institucional"
                  onScroll={updateNavScrollState}
                  className="flex items-center space-x-1.5 overflow-x-auto scrollbar-none scroll-smooth snap-x snap-mandatory py-0.5 px-0.5"
                >
                  {/* Primary Module: Horarios & En Clase Ahora */}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeDocenteTab === 'horarios'}
                    onClick={(e) => handleSelectNavTab('horarios', e.currentTarget)}
                    className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                      activeDocenteTab === 'horarios'
                        ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-400 font-extrabold border border-indigo-200/60 dark:border-indigo-800'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>Horarios & En Clase Ahora</span>
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping"></span>
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeDocenteTab === 'asistencia'}
                    onClick={(e) => handleSelectNavTab('asistencia', e.currentTarget)}
                    className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                      activeDocenteTab === 'asistencia'
                        ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-400 font-extrabold border border-indigo-200/60 dark:border-indigo-800'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <CalendarCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span>Pase de Asistencia</span>
                  </button>

                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeDocenteTab === 'estudiantes'}
                    onClick={(e) => handleSelectNavTab('estudiantes', e.currentTarget)}
                    className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                      activeDocenteTab === 'estudiantes'
                        ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-400 font-extrabold border border-indigo-200/60 dark:border-indigo-800'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <Users className="w-4 h-4 text-slate-600 dark:text-slate-400 shrink-0" />
                    <span>Estudiantes & Representantes</span>
                  </button>

                  {/* Asistencia General & Auditoría (DIRECTOR, COORDINADOR Y COORDINADOR SECCIONAL) */}
                  {(activeUser?.rol === 'director' ||
                    activeUser?.rol === 'coordinador' ||
                    activeUser?.rol === 'coordinador_seccional') && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeDocenteTab === 'auditoria'}
                      onClick={(e) => handleSelectNavTab('auditoria', e.currentTarget)}
                      className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                        activeDocenteTab === 'auditoria'
                          ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-400 font-extrabold border border-indigo-200/60 dark:border-indigo-800'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                      }`}
                    >
                      <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>Asistencia General & Auditoría</span>
                    </button>
                  )}

                  {/* Panel de Suplencias (Director, Coordinador y Coordinador Seccional) */}
                  {(activeUser?.rol === 'director' ||
                    activeUser?.rol === 'coordinador' ||
                    activeUser?.rol === 'coordinador_seccional') && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeDocenteTab === 'suplencias'}
                      onClick={(e) => handleSelectNavTab('suplencias', e.currentTarget)}
                      className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                        activeDocenteTab === 'suplencias'
                          ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 font-extrabold border border-amber-200/80 dark:border-amber-800'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                      }`}
                    >
                      <RefreshCw className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>Panel de Suplencias</span>
                    </button>
                  )}

                  {/* Admin Tabs: Academic Structure (Director, Coordinador y Coordinador Seccional) */}
                  {(activeUser?.rol === 'director' ||
                    activeUser?.rol === 'coordinador' ||
                    activeUser?.rol === 'coordinador_seccional') && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeDocenteTab === 'academico'}
                      onClick={(e) => handleSelectNavTab('academico', e.currentTarget)}
                      className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                        activeDocenteTab === 'academico'
                          ? 'bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 font-extrabold border border-purple-200/60 dark:border-purple-800'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                      }`}
                    >
                      <Building className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                      <span>Gestión Académica y Calendario</span>
                    </button>
                  )}

                  {/* Strict RBAC: Staff & User Management for Director and Coordinador */}
                  {(activeUser?.rol === 'director' || activeUser?.rol === 'coordinador') && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeDocenteTab === 'usuarios'}
                      onClick={(e) => handleSelectNavTab('usuarios', e.currentTarget)}
                      className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                        activeDocenteTab === 'usuarios'
                          ? 'bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 font-extrabold border border-purple-200/60 dark:border-purple-800'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                      }`}
                    >
                      <UserCog className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                      <span>Gestión de Personal & Roles</span>
                    </button>
                  )}

                  {activeUser?.rol === 'director' && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeDocenteTab === 'restauracion'}
                      onClick={(e) => handleSelectNavTab('restauracion', e.currentTarget)}
                      className={`shrink-0 snap-start flex items-center space-x-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                        activeDocenteTab === 'restauracion'
                          ? 'bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 font-extrabold border border-purple-200/60 dark:border-purple-800'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818]'
                      }`}
                    >
                      <DatabaseBackup className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                      <span>Respaldo & Restauración</span>
                    </button>
                  )}
                </div>

                {navScrollState.canScrollRight && (
                  <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-5 z-10 bg-gradient-to-l from-white dark:from-[#000000] to-transparent" />
                )}
              </div>

              {navScrollState.hasOverflow && (
                <button
                  type="button"
                  onClick={() => scrollNavBy('right')}
                  disabled={!navScrollState.canScrollRight}
                  aria-label="Desplazar módulos a la derecha"
                  className="shrink-0 w-8 h-8 rounded-lg border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-[#222226] disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Mobile Drawer / Collapsible Menu */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-slate-200 dark:border-[#27272A] bg-white dark:bg-[#121212] px-4 pt-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))] space-y-4 shadow-xl max-h-[80vh] overflow-y-auto animate-in slide-in-from-top duration-200">
          {/* Portal Switcher in Mobile Drawer (ONLY VISIBLE IN LOGIN SCENARIO - DISAPPEARS COMPLETELY ONCE ANY USER IS AUTHENTICATED) */}
          {!isAnyUserAuthenticated && (
            <div className="flex bg-slate-100 dark:bg-[#181818] p-1 rounded-xl border border-slate-200/60 dark:border-[#27272A]">
              <button
                onClick={() => {
                  onViewChange('docente');
                  setMobileMenuOpen(false);
                }}
                className={`flex-1 py-2 text-xs font-bold rounded-lg text-center transition-all ${
                  currentView === 'docente'
                    ? 'bg-white dark:bg-[#27272A] text-indigo-700 dark:text-indigo-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Panel Institucional
              </button>
              <button
                onClick={() => {
                  onViewChange('representante');
                  setMobileMenuOpen(false);
                }}
                className={`flex-1 py-2 text-xs font-bold rounded-lg text-center transition-all ${
                  currentView === 'representante'
                    ? 'bg-white dark:bg-[#27272A] text-emerald-700 dark:text-emerald-400 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Portal Representante
              </button>
            </div>
          )}

          {/* CRITICAL SECURITY: Only show internal module links if activeUser is logged in */}
          {currentView === 'docente' && activeUser ? (
            <div className="space-y-1">
              <div className="mb-2.5 p-3 rounded-xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-bold text-sm shrink-0">
                  {activeUser.nombre[0]}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-slate-900 dark:text-[#F4F4F5] truncate">
                    {activeUser.nombre} {activeUser.apellidos}
                  </p>
                  <p className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 truncate">
                    {activeUserCargo}
                  </p>
                  <span
                    className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase border ${
                      currentRoleInfo?.bg
                    }`}
                  >
                    Rol: {currentRoleInfo?.label}
                  </span>
                </div>
              </div>
              <p className="text-[11px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider px-2">
                Módulos del Sistema
              </p>

              <button
                onClick={() => {
                  onDocenteTabChange('horarios');
                  setMobileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                  activeDocenteTab === 'horarios'
                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 font-bold border border-indigo-200/60 dark:border-indigo-800'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                }`}
              >
                <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>Horarios & En Clase Ahora</span>
              </button>

              <button
                onClick={() => {
                  onDocenteTabChange('asistencia');
                  setMobileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                  activeDocenteTab === 'asistencia'
                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 font-bold border border-indigo-200/60 dark:border-indigo-800'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                }`}
              >
                <CalendarCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Pase de Asistencia Rápido</span>
              </button>

              <button
                onClick={() => {
                  onDocenteTabChange('estudiantes');
                  setMobileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                  activeDocenteTab === 'estudiantes'
                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 font-bold border border-indigo-200/60 dark:border-indigo-800'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                }`}
              >
                <Users className="w-4 h-4 text-slate-600 dark:text-slate-400" />
                <span>Estudiantes & Representantes</span>
              </button>

              {(activeUser?.rol === 'director' ||
                activeUser?.rol === 'coordinador' ||
                activeUser?.rol === 'coordinador_seccional') && (
                <>
                  <button
                    onClick={() => {
                      onDocenteTabChange('auditoria');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                      activeDocenteTab === 'auditoria'
                        ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 font-bold border border-indigo-200/60 dark:border-indigo-800'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>Asistencia General & Auditoría</span>
                  </button>
                </>
              )}

              {(activeUser?.rol === 'director' ||
                activeUser?.rol === 'coordinador' ||
                activeUser?.rol === 'coordinador_seccional') && (
                <>
                  <div className="pt-2 border-t border-slate-100 dark:border-[#27272A]">
                    <p className="text-[11px] font-bold text-purple-700 dark:text-purple-400 uppercase tracking-wider px-2">
                      Administración Institucional
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      onDocenteTabChange('suplencias');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                      activeDocenteTab === 'suplencias'
                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-bold border border-amber-200/80 dark:border-amber-800'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <RefreshCw className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    <span>Panel de Suplencias</span>
                  </button>
                  <button
                    onClick={() => {
                      onDocenteTabChange('academico');
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                      activeDocenteTab === 'academico'
                        ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 font-bold border border-purple-200/60 dark:border-purple-800'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                    }`}
                  >
                    <Building className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                    <span>Gestión Académica y Calendario</span>
                  </button>
                </>
              )}

              {(activeUser?.rol === 'director' || activeUser?.rol === 'coordinador') && (
                <button
                  onClick={() => {
                    onDocenteTabChange('usuarios');
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                    activeDocenteTab === 'usuarios'
                      ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 font-bold border border-purple-200/60 dark:border-purple-800'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                  }`}
                >
                  <UserCog className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <span>Gestión de Personal & Roles</span>
                </button>
              )}

              {activeUser?.rol === 'director' && (
                <button
                  onClick={() => {
                    onDocenteTabChange('restauracion');
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center space-x-2.5 ${
                    activeDocenteTab === 'restauracion'
                      ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 font-bold border border-purple-200/60 dark:border-purple-800'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#181818]'
                  }`}
                >
                  <DatabaseBackup className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                  <span>Respaldo & Restauración</span>
                </button>
              )}
            </div>
          ) : representanteAuthed ? (
            <div className="py-2 space-y-3">
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs">
                <p className="font-bold text-emerald-800 dark:text-emerald-300">Sesión Activa</p>
                <p className="text-slate-600 dark:text-slate-400 text-[11px]">Portal del Representante Legal</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onLogoutRepresentante();
                }}
                className="w-full py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-400 text-xs font-bold border border-rose-200 dark:border-rose-900 flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Cerrar Sesión de Representante</span>
              </button>
            </div>
          ) : (
            <div className="py-2 text-center text-xs text-slate-500 dark:text-slate-400">
              <p>Inicie sesión para acceder al panel institucional o al portal de representantes.</p>
            </div>
          )}

          {/* Acceso directo de apariencia e instalación en menú móvil */}
          <div className="pt-2 border-t border-slate-100 dark:border-[#27272A] space-y-2.5">
            <button
              type="button"
              onClick={onToggleTheme}
              className="w-full py-2.5 px-3.5 min-h-[44px] rounded-2xl bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#222226] text-slate-800 dark:text-[#F4F4F5] text-xs font-bold border border-slate-200 dark:border-[#27272A] flex items-center justify-between gap-2 cursor-pointer transition-colors"
            >
              <span className="flex items-center gap-2">
                {theme === 'dark' ? (
                  <Sun className="w-4 h-4 text-amber-400 shrink-0" />
                ) : (
                  <Moon className="w-4 h-4 text-slate-600 shrink-0" />
                )}
                <span>{theme === 'dark' ? 'Cambiar a Modo Claro' : 'Cambiar a Modo Oscuro OLED'}</span>
              </span>
              <span className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400">
                {theme === 'dark' ? 'Oscuro' : 'Claro'}
              </span>
            </button>
            <InstallPWAButton
              accent={currentView === 'representante' ? 'emerald' : 'indigo'}
              alwaysShow
            />
          </div>
        </div>
      )}
    </header>
  );
};
