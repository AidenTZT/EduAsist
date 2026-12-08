import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BellOff,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Megaphone,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { TelegramEventSwitches, Usuario } from '../types.ts';
import {
  clearTelegramConfig,
  fetchTelegramConfig,
  sendTelegramBroadcast,
  testTelegramChannel,
  updateTelegramConfig,
  type TelegramChannelStatus,
} from '../lib/api.ts';
import { formatDateTimeCaracas, SCHOOL_TIMEZONE } from '../lib/utils.ts';

interface TelegramSettingsManagerProps {
  currentUser?: Usuario | null;
  onStatusChange?: (status: TelegramChannelStatus) => void;
}

const DEFAULT_EVENTS: TelegramEventSwitches = {
  asistenciaSeccion: true,
  horaLibre: true,
  receso: true,
  salida: true,
  diasFeriados: true,
};

const EVENT_DEFINITIONS: Array<{
  key: keyof TelegramEventSwitches;
  label: string;
  description: string;
}> = [
  {
    key: 'asistenciaSeccion',
    label: 'Pase de asistencia por sección',
    description: 'Publica año, sección, materia, docente y hora sin nombres ni cédulas de estudiantes.',
  },
  {
    key: 'horaLibre',
    label: 'Notificación de Hora Libre',
    description: 'Informa cuando una sección queda en hora libre por ausencia o ajuste docente.',
  },
  {
    key: 'receso',
    label: 'Inicio de Receso institucional',
    description: 'Publica el aviso automático o manual al comenzar el receso escolar.',
  },
  {
    key: 'salida',
    label: 'Hora de Salida institucional',
    description: 'Anuncia el cierre de la jornada escolar según el horario configurado.',
  },
  {
    key: 'diasFeriados',
    label: 'Días Feriados y No Laborables',
    description: 'Difunde el motivo, fechas y alcance al registrar un día no laborable.',
  },
];

const LAST_STATUS_LABELS: Record<TelegramChannelStatus['lastStatus'], string> = {
  ok: 'Operativo (último envío exitoso)',
  error: 'Con error en el último envío',
  disabled: 'Sin envíos recientes / Desactivado',
};

export const TelegramSettingsManager: React.FC<TelegramSettingsManagerProps> = ({
  currentUser,
  onStatusChange,
}) => {
  const canManage =
    currentUser?.rol === 'director' || currentUser?.rol === 'coordinador';

  const [status, setStatus] = useState<TelegramChannelStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  // Configuration form state
  const [enabledInput, setEnabledInput] = useState<boolean>(false);
  const [botTokenInput, setBotTokenInput] = useState<string>('');
  const [showBotToken, setShowBotToken] = useState<boolean>(false);
  const [channelIdInput, setChannelIdInput] = useState<string>('');
  const [institutionFilterIdInput, setInstitutionFilterIdInput] = useState<string>('');
  const [institutionDisplayNameInput, setInstitutionDisplayNameInput] = useState<string>('');
  const [eventsInput, setEventsInput] = useState<TelegramEventSwitches>(DEFAULT_EVENTS);

  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [togglingMaster, setTogglingMaster] = useState<boolean>(false);
  const [confirmClearCredentials, setConfirmClearCredentials] = useState<boolean>(false);
  const [configFeedback, setConfigFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Quick test state
  const [testingChannel, setTestingChannel] = useState<boolean>(false);
  const [testFeedback, setTestFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Custom broadcast state
  const [broadcastTitle, setBroadcastTitle] = useState<string>('');
  const [broadcastMessage, setBroadcastMessage] = useState<string>('');
  const [confirmBroadcastOpen, setConfirmBroadcastOpen] = useState<boolean>(false);
  const [sendingBroadcast, setSendingBroadcast] = useState<boolean>(false);
  const [broadcastFeedback, setBroadcastFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const applyServerStatus = useCallback(
    (next: TelegramChannelStatus) => {
      setStatus(next);
      setEnabledInput(Boolean(next.enabled));
      setChannelIdInput(next.channelId || '');
      setInstitutionFilterIdInput(next.institutionFilterId || '');
      setInstitutionDisplayNameInput(
        next.institutionDisplayName || next.currentPlantelName || ''
      );
      setEventsInput({
        asistenciaSeccion: next.events?.asistenciaSeccion !== false,
        horaLibre: next.events?.horaLibre !== false,
        receso: next.events?.receso !== false,
        salida: next.events?.salida !== false,
        diasFeriados: next.events?.diasFeriados !== false,
      });
      onStatusChange?.(next);
    },
    [onStatusChange]
  );

  const loadConfig = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const data = await fetchTelegramConfig();
        applyServerStatus(data);
      } catch (err: any) {
        setConfigFeedback({
          type: 'error',
          text:
            err?.message ||
            'No se pudo cargar la configuración del canal de Telegram.',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [applyServerStatus]
  );

  useEffect(() => {
    loadConfig(false);
  }, [loadConfig]);

  useEffect(() => {
    if (!confirmBroadcastOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sendingBroadcast) {
        setConfirmBroadcastOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmBroadcastOpen, sendingBroadcast]);

  const hasEffectiveToken = Boolean(botTokenInput.trim() || status?.hasBotToken);
  const hasEffectiveChannel = Boolean(channelIdInput.trim());
  const credentialsComplete = hasEffectiveToken && hasEffectiveChannel;

  const selectedInstitutionOption = useMemo(() => {
    const list = status?.availableInstitutions || [];
    const normFilterId = institutionFilterIdInput.trim().toLowerCase();
    const normDisplay = institutionDisplayNameInput.trim().toLowerCase();

    const byId = normFilterId
      ? list.find((item) => item.id.trim().toLowerCase() === normFilterId)
      : undefined;
    if (byId) return byId.id;

    const byName = normDisplay
      ? list.find((item) => item.name.trim().toLowerCase() === normDisplay)
      : undefined;
    if (byName) return byName.id;

    return '__custom__';
  }, [status?.availableInstitutions, institutionFilterIdInput, institutionDisplayNameInput]);

  const handleSelectInstitutionPreset = (selectedId: string) => {
    if (selectedId === '__custom__') return;
    const match = (status?.availableInstitutions || []).find(
      (item) => item.id === selectedId
    );
    if (!match) return;
    setInstitutionFilterIdInput(match.id);
    setInstitutionDisplayNameInput(match.name);
  };

  const handleAlignWithCurrentPlantel = () => {
    if (!status) return;
    setInstitutionFilterIdInput(status.currentPlantelId || '');
    setInstitutionDisplayNameInput(status.currentPlantelName || '');
    setConfigFeedback(null);
  };

  const handleToggleMasterSwitch = async () => {
    if (!canManage || togglingMaster || savingConfig) return;
    if (!credentialsComplete) {
      setConfigFeedback({
        type: 'error',
        text: 'Configura y guarda primero el Token del Bot y el ID o @ del Canal para activar Telegram.',
      });
      return;
    }

    const nextEnabled = !Boolean(status?.notificationsEnabled);
    setTogglingMaster(true);
    setConfigFeedback(null);
    try {
      const res = await updateTelegramConfig({
        enabled: nextEnabled,
      });
      applyServerStatus(res.status);
      setConfigFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setConfigFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo actualizar el estado general de Telegram.',
      });
    } finally {
      setTogglingMaster(false);
    }
  };

  const handleSaveConfiguration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || savingConfig) return;
    setSavingConfig(true);
    setConfigFeedback(null);
    setConfirmClearCredentials(false);

    try {
      const cleanToken = botTokenInput.trim();
      const cleanChannel = channelIdInput.trim();
      const willBeComplete = Boolean(
        (cleanToken || status?.hasBotToken) && cleanChannel
      );

      const res = await updateTelegramConfig({
        enabled: willBeComplete ? enabledInput : false,
        ...(cleanToken ? { botToken: cleanToken } : {}),
        channelId: cleanChannel,
        institutionFilterId: institutionFilterIdInput.trim(),
        institutionDisplayName: institutionDisplayNameInput.trim(),
        events: eventsInput,
      });
      applyServerStatus(res.status);
      setBotTokenInput('');
      setShowBotToken(false);
      setConfigFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setConfigFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo guardar la configuración del canal de Telegram.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleClearCredentials = async () => {
    if (!canManage || savingConfig) return;
    setSavingConfig(true);
    setConfigFeedback(null);
    try {
      const res = await clearTelegramConfig();
      applyServerStatus(res.status);
      setBotTokenInput('');
      setShowBotToken(false);
      setConfirmClearCredentials(false);
      setConfigFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setConfigFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo limpiar la configuración de Telegram.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleUseEnvDefaults = async () => {
    if (!canManage || savingConfig) return;
    setSavingConfig(true);
    setConfigFeedback(null);
    setConfirmClearCredentials(false);
    try {
      const res = await updateTelegramConfig({ useEnvDefaults: true });
      applyServerStatus(res.status);
      setBotTokenInput('');
      setShowBotToken(false);
      setConfigFeedback({
        type: 'success',
        text: res.message,
      });
    } catch (err: any) {
      setConfigFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudieron restaurar las credenciales desde las variables del servidor.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleQuickTest = async () => {
    if (!canManage || testingChannel) return;
    setTestingChannel(true);
    setTestFeedback(null);
    try {
      const res = await testTelegramChannel();
      if (res.status) {
        applyServerStatus(res.status);
      } else {
        await loadConfig(true);
      }
      setTestFeedback({
        type: res.ok ? 'success' : 'error',
        text:
          res.message ||
          res.error ||
          'Notificación de prueba enviada correctamente al canal.',
      });
    } catch (err: any) {
      await loadConfig(true);
      setTestFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo enviar la notificación de prueba al canal de Telegram.',
      });
    } finally {
      setTestingChannel(false);
    }
  };

  const actorFullName = useMemo(() => {
    if (!currentUser) return '';
    return `${currentUser.nombre || ''} ${currentUser.apellidos || ''}`.trim();
  }, [currentUser]);

  const previewHeaderInstitution =
    institutionDisplayNameInput.trim() ||
    status?.institutionDisplayName ||
    status?.currentPlantelName ||
    'Institución Educativa';

  const previewFormattedText = useMemo(() => {
    const cleanTitle = broadcastTitle.trim();
    const cleanBody = broadcastMessage.trim() || 'Escribe el contenido del comunicado institucional...';
    const nowDisplay = formatDateTimeCaracas(new Date().toISOString());
    return [
      cleanTitle ? `📢 ${cleanTitle}` : '📢 COMUNICADO INSTITUCIONAL',
      `🏫 ${previewHeaderInstitution}`,
      '',
      cleanBody,
      '',
      ...(actorFullName ? [`👤 Emitido por: ${actorFullName}`] : []),
      `🕒 Fecha y hora (Venezuela): ${nowDisplay} (${SCHOOL_TIMEZONE})`,
    ].join('\n');
  }, [broadcastTitle, broadcastMessage, previewHeaderInstitution, actorFullName]);

  const handleOpenBroadcastConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || sendingBroadcast) return;
    if (!broadcastMessage.trim()) {
      setBroadcastFeedback({
        type: 'error',
        text: 'Escribe el texto del comunicado antes de publicar en Telegram.',
      });
      return;
    }
    setBroadcastFeedback(null);
    setConfirmBroadcastOpen(true);
  };

  const handleConfirmBroadcast = async () => {
    if (!canManage || sendingBroadcast || !broadcastMessage.trim()) return;
    setSendingBroadcast(true);
    setBroadcastFeedback(null);
    try {
      const res = await sendTelegramBroadcast({
        ...(broadcastTitle.trim() ? { title: broadcastTitle.trim() } : {}),
        message: broadcastMessage.trim(),
      });
      if (res.status) {
        applyServerStatus(res.status);
      } else {
        await loadConfig(true);
      }
      setConfirmBroadcastOpen(false);
      setBroadcastTitle('');
      setBroadcastMessage('');
      setBroadcastFeedback({
        type: res.ok ? 'success' : 'error',
        text:
          res.message ||
          res.error ||
          'Comunicado institucional publicado en el canal de Telegram.',
      });
    } catch (err: any) {
      setConfirmBroadcastOpen(false);
      await loadConfig(true);
      setBroadcastFeedback({
        type: 'error',
        text:
          err?.message ||
          'No se pudo publicar el comunicado en el canal de Telegram.',
      });
    } finally {
      setSendingBroadcast(false);
    }
  };

  const canSendNow = Boolean(
    status?.configured &&
      status?.notificationsEnabled &&
      status?.institutionAuthorized
  );

  const lastSentDisplay = status?.lastSentAt
    ? formatDateTimeCaracas(status.lastSentAt)
    : 'Sin envíos registrados';

  if (loading && !status) {
    return (
      <div className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] p-8 flex items-center justify-center gap-3 text-xs text-slate-500 dark:text-zinc-400">
        <Loader2 className="w-4 h-4 animate-spin text-sky-600 dark:text-sky-400" />
        <span>Cargando configuración del canal institucional de Telegram...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 1. PANEL DE ESTADO Y CONTROL GENERAL */}
      <section className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 dark:border-[#27272A] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Send className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <h3 className="text-base font-bold text-slate-900 dark:text-[#F4F4F5] tracking-tight">
                Configuración y Difusión de Telegram
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-2xl leading-relaxed">
              Cartelera institucional general para avisos escolares sin datos personales de estudiantes. Las notificaciones individuales a representantes continúan por Web Push y bandeja interna.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => loadConfig(true)}
              disabled={refreshing || savingConfig || togglingMaster}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#27272A] bg-slate-50 dark:bg-[#181818] hover:bg-slate-100 dark:hover:bg-[#222226] text-xs font-semibold text-slate-700 dark:text-zinc-300 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>

            <button
              type="button"
              disabled={!canManage || togglingMaster || savingConfig || !status?.configured}
              onClick={handleToggleMasterSwitch}
              title={
                !status?.configured
                  ? 'Configura el Token del Bot y el Canal para habilitar el envío'
                  : status.notificationsEnabled
                  ? 'Pausar envíos automáticos y manuales hacia Telegram'
                  : 'Activar difusión hacia el canal institucional de Telegram'
              }
              className={`px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                status?.notificationsEnabled
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                  : 'bg-slate-900 dark:bg-zinc-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-zinc-900'
              }`}
            >
              {togglingMaster ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Power className="w-3.5 h-3.5" />
              )}
              <span>
                {status?.notificationsEnabled
                  ? 'Notificaciones Activas (Desactivar)'
                  : 'Activar notificaciones de Telegram'}
              </span>
            </button>
          </div>
        </div>

        {/* Telemetry Summary Strip (Zero-pill hairline metrics) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 dark:divide-[#27272A] bg-slate-50/70 dark:bg-[#161618]">
          <div className="p-4 space-y-1">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
              Token del Bot (Servidor)
            </p>
            <p className="text-xs font-bold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5">
              <ShieldCheck
                className={`w-3.5 h-3.5 shrink-0 ${
                  status?.hasBotToken
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              />
              <span>
                {status?.hasBotToken
                  ? 'Configurado en servidor'
                  : 'Sin token en servidor'}
              </span>
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 truncate">
              {status?.maskedBotToken
                ? `${status.maskedBotToken} · ${
                    status.source === 'panel' ? 'panel' : 'variable env'
                  }`
                : 'Requiere @BotFather'}
            </p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
              Canal de Destino
            </p>
            <p className="text-xs font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-100 truncate">
              {status?.channelId || 'No definido'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
              {status?.notificationsEnabled
                ? 'Difusión habilitada'
                : status?.configured
                ? 'Pausado manualmente'
                : 'Faltan credenciales'}
            </p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
              Institución Autorizada
            </p>
            <p className="text-xs font-bold text-slate-900 dark:text-zinc-100 truncate">
              {status?.institutionDisplayName || status?.currentPlantelName || 'Sin definir'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
              {status?.institutionAuthorized
                ? 'Plantel autorizado para emitir'
                : 'Bloqueado: no coincide con el plantel'}
            </p>
          </div>

          <div className="p-4 space-y-1">
            <p className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
              Último Envío y Estado
            </p>
            <p className="text-xs font-bold text-slate-900 dark:text-zinc-100">
              {status ? LAST_STATUS_LABELS[status.lastStatus] : 'Sin datos'}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 truncate">
              {lastSentDisplay}
            </p>
          </div>
        </div>

        {status?.lastStatus === 'error' && status.lastError && (
          <div className="px-6 py-3 bg-rose-50 dark:bg-rose-950/35 border-t border-rose-200 dark:border-rose-900/60 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <div>
              <span className="font-bold">Último diagnóstico de Telegram: </span>
              <span className="font-mono">{status.lastError}</span>
            </div>
          </div>
        )}

        {!credentialsComplete && (
          <div className="px-6 py-3.5 bg-amber-50 dark:bg-amber-950/35 border-t border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
            <BellOff className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div>
              <p className="font-bold">Notificaciones de Telegram desactivadas automáticamente</p>
              <p className="text-[11px] text-amber-800 dark:text-amber-300/90 mt-0.5">
                Completa el Token del Bot y el ID o @ del Canal abajo para habilitar el envío automático y manual. El token nunca se expone en el navegador una vez guardado.
              </p>
            </div>
          </div>
        )}
      </section>

      {/* 2. CONFIGURACIÓN OPERATIVA: CREDENCIALES, INSTITUCIÓN EMISORA Y EVENTOS */}
      <form
        onSubmit={handleSaveConfiguration}
        className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs overflow-hidden divide-y divide-slate-100 dark:divide-[#27272A]"
      >
        {/* 2A. Credenciales en Servidor y Canal */}
        <div className="p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5] flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>Conexión del Bot y Canal Destino</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                El token del bot permanece cifrado/aislado exclusivamente en el servidor; aquí solo se envía si deseas actualizarlo.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1.5">
                Token del Bot (@BotFather)
              </label>
              <div className="relative">
                <input
                  type={showBotToken ? 'text' : 'password'}
                  autoComplete="new-password"
                  disabled={!canManage || savingConfig}
                  value={botTokenInput}
                  onChange={(e) => {
                    const next = e.target.value;
                    setBotTokenInput(next);
                    if (next.trim() && channelIdInput.trim() && !status?.configured) {
                      setEnabledInput(true);
                    }
                  }}
                  placeholder={
                    status?.hasBotToken && status.maskedBotToken
                      ? `Token guardado (${status.maskedBotToken})`
                      : 'Ej: 1234567890:AAH...'
                  }
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl pl-3 pr-10 py-2.5 text-xs font-mono text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowBotToken((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 cursor-pointer"
                  aria-label={showBotToken ? 'Ocultar token' : 'Mostrar token'}
                >
                  {showBotToken ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1">
                {status?.hasBotToken
                  ? 'Deja este campo vacío para conservar el token actual del servidor.'
                  : 'Pega el token proporcionado por @BotFather.'}
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1.5">
                ID o @ del Canal de Telegram
              </label>
              <input
                type="text"
                disabled={!canManage || savingConfig}
                value={channelIdInput}
                onChange={(e) => {
                  const next = e.target.value;
                  setChannelIdInput(next);
                  if (!next.trim()) {
                    setEnabledInput(false);
                  } else if (
                    (botTokenInput.trim() || status?.hasBotToken) &&
                    !status?.configured
                  ) {
                    setEnabledInput(true);
                  }
                }}
                placeholder="Ej: -1001234567890 o @cartelera_plantel"
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-mono text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-60"
              />
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1">
                El bot debe estar agregado como administrador del canal con permiso para publicar mensajes.
              </p>
            </div>
          </div>

          <label
            className={`flex items-start gap-2.5 p-3 rounded-xl border transition-colors ${
              credentialsComplete
                ? 'bg-sky-50/60 dark:bg-sky-950/20 border-sky-200/80 dark:border-sky-900/50 cursor-pointer'
                : 'bg-slate-50 dark:bg-[#181818] border-slate-200 dark:border-[#27272A] opacity-70 cursor-not-allowed'
            }`}
          >
            <input
              type="checkbox"
              disabled={!canManage || savingConfig || !credentialsComplete}
              checked={credentialsComplete ? enabledInput : false}
              onChange={(e) => setEnabledInput(e.target.checked)}
              className="mt-0.5 rounded border-sky-400 text-sky-600 focus:ring-sky-500 disabled:opacity-50"
            />
            <div className="text-xs">
              <p className="font-bold text-slate-900 dark:text-zinc-100">
                Habilitar envíos hacia el canal de Telegram
              </p>
              <p className="text-[11px] text-slate-600 dark:text-zinc-400">
                Permite tanto las publicaciones automáticas por evento como los comunicados personalizados desde este módulo.
              </p>
            </div>
          </label>
        </div>

        {/* 2B. Configuración de Institución Emisora */}
        <div className="p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5] flex items-center gap-2">
                <Building2 className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                <span>Institución Emisora y Filtro del Canal</span>
              </h4>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                Define qué plantel está autorizado para emitir en este canal y el encabezado oficial mostrado en cada aviso.
              </p>
            </div>

            {status &&
              !status.institutionAuthorized &&
              !status.envInstitutionFilterActive && (
                <button
                  type="button"
                  onClick={handleAlignWithCurrentPlantel}
                  disabled={!canManage || savingConfig}
                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50"
                >
                  Alinear con plantel actual
                </button>
              )}
          </div>

          {status?.envInstitutionFilterActive && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-xs text-slate-700 dark:text-zinc-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
              <span>
                El servidor tiene activo el filtro por variables de entorno (
                <span className="font-mono">
                  {status.envInstitutionName || status.envInstitutionId}
                </span>
                ). Puedes personalizar el nombre visible en el encabezado, pero la validación de institución emisora priorizará las variables del servidor mientras existan.
              </span>
            </div>
          )}

          {status && !status.institutionAuthorized && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>
                El plantel activo actual (<span className="font-semibold">{status.currentPlantelName}</span>) no coincide con el filtro autorizado del canal. Los avisos automáticos y pruebas se omiten para evitar duplicados de otras instituciones.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1.5">
                Institución del Sistema
              </label>
              <select
                disabled={!canManage || savingConfig}
                value={selectedInstitutionOption}
                onChange={(e) => handleSelectInstitutionPreset(e.target.value)}
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
              >
                {(status?.availableInstitutions || []).map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name}{' '}
                    {inst.source === 'plantel'
                      ? '(Plantel actual)'
                      : inst.source === 'respaldo'
                      ? '(Respaldo)'
                      : ''}
                  </option>
                ))}
                <option value="__custom__">Personalizada / Manual...</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1.5">
                Nombre Emisor en Telegram (Encabezado 🏫)
              </label>
              <input
                type="text"
                maxLength={160}
                disabled={!canManage || savingConfig}
                value={institutionDisplayNameInput}
                onChange={(e) => setInstitutionDisplayNameInput(e.target.value)}
                placeholder="Ej: Liceo Bolivariano Vuelvan Caras"
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1.5">
                Identificador de Filtro (Opcional)
              </label>
              <input
                type="text"
                maxLength={160}
                disabled={!canManage || savingConfig}
                value={institutionFilterIdInput}
                onChange={(e) => setInstitutionFilterIdInput(e.target.value)}
                placeholder="Ej: liceo-bolivariano-vuelvan-caras"
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs font-mono text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
              />
            </div>
          </div>
        </div>

        {/* 2C. Tipos de Eventos Automáticos */}
        <div className="p-6 space-y-4">
          <div>
            <h4 className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5]">
              Eventos Automáticos Publicados en Telegram
            </h4>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              Activa o desactiva de forma granular qué avisos operativos se difunden en la cartelera pública.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {EVENT_DEFINITIONS.map((ev) => {
              const checked = eventsInput[ev.key];
              return (
                <label
                  key={ev.key}
                  className={`flex items-start gap-3 p-3.5 rounded-xl border transition-colors cursor-pointer ${
                    checked
                      ? 'bg-slate-50/80 dark:bg-[#181818] border-slate-300 dark:border-[#3F3F46]'
                      : 'bg-white dark:bg-[#121212] border-slate-200 dark:border-[#27272A] opacity-75'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!canManage || savingConfig}
                    checked={checked}
                    onChange={(e) =>
                      setEventsInput((prev) => ({
                        ...prev,
                        [ev.key]: e.target.checked,
                      }))
                    }
                    className="mt-0.5 rounded border-slate-300 text-purple-600 focus:ring-purple-500"
                  />
                  <div className="space-y-0.5">
                    <p className="text-xs font-bold text-slate-900 dark:text-zinc-100">
                      {ev.label}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-relaxed">
                      {ev.description}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-2.5">
            <button
              type="submit"
              disabled={!canManage || savingConfig || togglingMaster}
              className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold shadow-sm transition-colors inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {savingConfig ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>{savingConfig ? 'Guardando...' : 'Guardar Configuración'}</span>
            </button>

            {(status?.hasBotToken || status?.hasChannelId) && (
              confirmClearCredentials ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={savingConfig}
                    onClick={handleClearCredentials}
                    className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Confirmar limpieza
                  </button>
                  <button
                    type="button"
                    disabled={savingConfig}
                    onClick={() => setConfirmClearCredentials(false)}
                    className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-[#181818] text-slate-600 dark:text-zinc-300 text-xs font-bold cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => setConfirmClearCredentials(true)}
                  className="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#181818] hover:bg-rose-50 dark:hover:bg-rose-950/30 text-slate-700 dark:text-zinc-300 hover:text-rose-700 dark:hover:text-rose-300 border border-slate-200 dark:border-[#27272A] text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Limpiar Credenciales</span>
                </button>
              )
            )}

            {status?.envFallbackAvailable && status.source === 'panel' && (
              <button
                type="button"
                disabled={savingConfig}
                onClick={handleUseEnvDefaults}
                className="px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#27272A] text-slate-700 dark:text-zinc-300 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restaurar variables del servidor</span>
              </button>
            )}
          </div>

          {configFeedback && (
            <div
              className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
                configFeedback.type === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
              }`}
            >
              {configFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{configFeedback.text}</span>
            </div>
          )}
        </div>
      </form>

      {/* 3. PRUEBA RÁPIDA DE ENVÍO */}
      <section className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5]">
              Prueba Rápida de Conectividad con Telegram
            </h4>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Envía un mensaje de verificación instantáneo al canal configurado para confirmar permisos del bot y hora oficial ({SCHOOL_TIMEZONE}).
            </p>
          </div>

          <button
            type="button"
            disabled={!canManage || testingChannel || !canSendNow}
            onClick={handleQuickTest}
            title={
              !status?.configured
                ? 'Configura el Token del Bot y el Canal primero'
                : !status?.notificationsEnabled
                ? 'Activa las notificaciones de Telegram para probar'
                : !status?.institutionAuthorized
                ? 'Alinea la institución autorizada con el plantel actual'
                : 'Enviar mensaje de verificación al canal'
            }
            className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {testingChannel ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>
              {testingChannel ? 'Enviando prueba...' : 'Enviar notificación de prueba'}
            </span>
          </button>
        </div>

        {testFeedback && (
          <div
            className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
              testFeedback.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
            }`}
          >
            {testFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{testFeedback.text}</span>
          </div>
        )}
      </section>

      {/* 4. EMISOR DE MENSAJES / COMUNICADOS PERSONALIZADOS */}
      <section className="bg-white dark:bg-[#121212] rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-xs overflow-hidden">
        <div className="p-6 border-b border-slate-100 dark:border-[#27272A]">
          <h4 className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5] flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-purple-600 dark:text-purple-400" />
            <span>Emisor de Comunicados Institucionales</span>
          </h4>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
            Redacta avisos generales (suspensiones, reuniones, jornadas especiales) sin incluir datos personales de estudiantes.
          </p>
        </div>

        <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleOpenBroadcastConfirm} className="lg:col-span-7 space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-zinc-300">
                  Título o asunto (opcional)
                </label>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                  {broadcastTitle.length}/140
                </span>
              </div>
              <input
                type="text"
                maxLength={140}
                disabled={!canManage || sendingBroadcast}
                value={broadcastTitle}
                onChange={(e) => setBroadcastTitle(e.target.value)}
                placeholder="Ej: REUNIÓN GENERAL DE REPRESENTANTES"
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-zinc-300">
                  Mensaje del comunicado
                </label>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                  {broadcastMessage.length}/3500
                </span>
              </div>
              <textarea
                rows={6}
                maxLength={3500}
                disabled={!canManage || sendingBroadcast}
                value={broadcastMessage}
                onChange={(e) => setBroadcastMessage(e.target.value)}
                placeholder="Redacta aquí el comunicado oficial que se publicará en el canal de Telegram del plantel..."
                className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2.5 text-xs text-slate-900 dark:text-[#F4F4F5] leading-relaxed focus:outline-none focus:ring-2 focus:ring-purple-500 disabled:opacity-60 resize-y"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                Se registrará en la bitácora de auditoría sin datos individuales de alumnos.
              </p>

              <button
                type="submit"
                disabled={
                  !canManage ||
                  sendingBroadcast ||
                  !canSendNow ||
                  !broadcastMessage.trim()
                }
                title={
                  !canSendNow
                    ? 'Verifica que el canal esté configurado, activo y autorizado para el plantel'
                    : 'Revisar y publicar en Telegram'
                }
                className="px-4 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold inline-flex items-center gap-2 shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Publicar en Canal de Telegram</span>
              </button>
            </div>

            {broadcastFeedback && (
              <div
                className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
                  broadcastFeedback.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                }`}
              >
                {broadcastFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{broadcastFeedback.text}</span>
              </div>
            )}
          </form>

          {/* Live Formatted Message Preview */}
          <div className="lg:col-span-5 flex flex-col">
            <p className="text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1.5">
              Vista previa del mensaje en Telegram
            </p>
            <div className="flex-1 rounded-xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] p-4 flex flex-col justify-between gap-3">
              <div className="text-xs text-slate-800 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed break-words">
                {previewFormattedText}
              </div>
              <div className="pt-2.5 border-t border-slate-200/80 dark:border-[#27272A] text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 flex items-center justify-between gap-2">
                <span className="truncate">
                  Destino: {status?.channelId || 'Sin canal'}
                </span>
                <span className="shrink-0">{SCHOOL_TIMEZONE}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Confirmation Modal for Custom Broadcast */}
      {confirmBroadcastOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="telegram-broadcast-confirm-title"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!sendingBroadcast) setConfirmBroadcastOpen(false);
          }}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-100 dark:border-[#27272A] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Megaphone className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                <h5
                  id="telegram-broadcast-confirm-title"
                  className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5]"
                >
                  Confirmar publicación en Telegram
                </h5>
              </div>
              <button
                type="button"
                disabled={sendingBroadcast}
                onClick={() => setConfirmBroadcastOpen(false)}
                aria-label="Cerrar confirmación"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="text-slate-600 dark:text-zinc-300 leading-relaxed">
                Este comunicado se enviará de forma inmediata al canal público{' '}
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {status?.channelId}
                </span>{' '}
                en nombre de{' '}
                <span className="font-bold text-slate-900 dark:text-white">
                  {previewHeaderInstitution}
                </span>
                .
              </p>

              <div className="max-h-56 overflow-y-auto rounded-xl bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] p-3.5 text-xs text-slate-800 dark:text-zinc-200 whitespace-pre-wrap break-words">
                {previewFormattedText}
              </div>
            </div>

            <div className="px-5 py-4 bg-slate-50 dark:bg-[#161618] border-t border-slate-100 dark:border-[#27272A] flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={sendingBroadcast}
                onClick={() => setConfirmBroadcastOpen(false)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#27272A] bg-white dark:bg-[#121212] text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-[#1F1F23] cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={sendingBroadcast}
                onClick={handleConfirmBroadcast}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {sendingBroadcast ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>
                  {sendingBroadcast ? 'Publicando...' : 'Confirmar y Publicar'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
