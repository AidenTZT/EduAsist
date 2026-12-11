import React, { useState, useEffect, useMemo } from 'react';
import {
  ShieldCheck,
  User,
  GraduationCap,
  CalendarCheck,
  Clock,
  CheckCircle2,
  XCircle,
  AlertCircle,
  HelpCircle,
  LogIn,
  LogOut,
  ChevronRight,
  Printer,
  Mail,
  Phone,
  ArrowRight,
  Calendar,
  Edit2,
  Save,
  X,
  BookOpen,
  Coffee,
  Building,
  FileDown,
  Bell,
  BellOff,
  BellRing,
  Smartphone,
  Share,
  Lock,
  Eye,
  EyeOff,
  Loader2,
  CalendarRange,
  RefreshCw,
  DoorOpen,
  Inbox,
  CheckCheck,
  AlertTriangle,
  Archive,
  Info,
} from 'lucide-react';
import type {
  Representante,
  PortalRepresentanteData,
  EstadoAsistencia,
  Horario,
  RecesoInstitucional,
  EntradaInstitucional,
  SalidaInstitucional,
  LoginResponse,
  LapsoEscolar,
  LapsoBreakdownStats,
  NotificacionRepresentante,
  ResumenAsistenciaConsolidado,
} from '../types.ts';
import {
  loginWithCredentials,
  fetchPortalRepresentante,
  updateRepresentante,
  fetchVapidPublicKey,
  fetchPushStatus,
  subscribeToPushNotifications,
  rotatePushSubscription,
  unsubscribeFromPushNotifications,
  sendTestPushNotification,
  fetchRepresentanteNotificaciones,
  markNotificacionLeida,
  markTodasNotificacionesLeidas,
} from '../lib/api.ts';
import {
  formatCedula,
  formatDateCaracas,
  formatDateEs,
  formatDateTimeCaracas,
  formatSchoolWallTime12h,
  formatTime,
  formatTime12hCaracas,
  getLocalNowTimeHHMMSS,
  getLocalTodayDayName,
} from '../lib/utils.ts';
import {
  MAX_PHONE_DIGITS,
  extractPhoneDigits,
  sanitizePhoneDigitsInput,
  validatePhoneMax11Digits,
} from '../lib/validation.ts';
import { generateStudentAttendancePDF } from '../lib/pdfGenerator.ts';
import { InstallPWAButton } from './InstallPWAButton.tsx';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function checkSubscriptionVapidKeyMatch(
  sub: PushSubscription | null,
  serverVapidPublicKey: string
): 'match' | 'mismatch' | 'unknown' {
  try {
    const existingBuf = sub?.options?.applicationServerKey;
    if (!existingBuf || !serverVapidPublicKey) return 'unknown';
    const existingBytes = new Uint8Array(existingBuf);
    if (existingBytes.length === 0) return 'unknown';
    const serverBytes = urlBase64ToUint8Array(serverVapidPublicKey);
    if (existingBytes.length !== serverBytes.length) return 'mismatch';
    for (let i = 0; i < existingBytes.length; i++) {
      if (existingBytes[i] !== serverBytes[i]) return 'mismatch';
    }
    return 'match';
  } catch {
    return 'unknown';
  }
}

async function waitForActiveServiceWorker(
  registration: ServiceWorkerRegistration,
  timeoutMs: number = 6000
): Promise<ServiceWorkerRegistration> {
  if (registration.active) return registration;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('El Service Worker tardó demasiado en activarse. Recargue la página e intente nuevamente.'));
      }
    }, timeoutMs);

    navigator.serviceWorker.ready
      .then((readyReg) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(readyReg);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(err);
        }
      });
  });
}

type PushSyncState = 'checking' | 'active' | 'inactive' | 'error';

const REP_PUSH_BINDING_STORAGE_KEY = 'eduasist_push_rep_binding';

interface LocalRepPushBinding {
  endpoint: string;
  updatedAt: number;
}

function readLocalRepPushBindingsMap(): Record<string, LocalRepPushBinding> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(REP_PUSH_BINDING_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readLocalRepPushBinding(repId: number): LocalRepPushBinding | null {
  const map = readLocalRepPushBindingsMap();
  const entry = map[String(repId)];
  if (!entry || typeof entry.endpoint !== 'string' || !entry.endpoint) return null;
  return entry;
}

function writeLocalRepPushBinding(repId: number, endpoint: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage || !endpoint) return;
    const map = readLocalRepPushBindingsMap();
    map[String(repId)] = { endpoint, updatedAt: Date.now() };
    window.localStorage.setItem(REP_PUSH_BINDING_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignorar si localStorage no está disponible
  }
}

function clearLocalRepPushBinding(repId: number): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const map = readLocalRepPushBindingsMap();
    if (!(String(repId) in map)) return;
    delete map[String(repId)];
    window.localStorage.setItem(REP_PUSH_BINDING_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignorar si localStorage no está disponible
  }
}

function postSwPushMessage(
  registration: ServiceWorkerRegistration | undefined | null,
  payload: Record<string, unknown>
): void {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const targets = new Set<ServiceWorker>();
    if (registration?.active) targets.add(registration.active);
    if (registration?.waiting) targets.add(registration.waiting);
    if (registration?.installing) targets.add(registration.installing);
    if (navigator.serviceWorker.controller) targets.add(navigator.serviceWorker.controller);
    targets.forEach((worker) => {
      try {
        worker.postMessage(payload);
      } catch {
        // Ignorar errores al enviar mensajes al SW
      }
    });
  } catch {
    // Ignorar
  }
}

function syncSwPushMeta(
  registration: ServiceWorkerRegistration | undefined | null,
  subscription: PushSubscription | null
): void {
  if (!subscription) return;
  try {
    const subJson = subscription.toJSON();
    if (!subJson.endpoint) return;
    postSwPushMessage(registration, {
      type: 'EDUASIST_SYNC_SW_SUB_META',
      subscription: {
        endpoint: subJson.endpoint,
        keys: subJson.keys || null,
      },
    });
  } catch {
    // Ignorar
  }
}

function clearSwPushMeta(registration: ServiceWorkerRegistration | undefined | null): void {
  postSwPushMessage(registration, {
    type: 'EDUASIST_CLEAR_SW_SUB_META',
  });
}

const SW_PUSH_IDB_NAME = 'eduasist-sw-db';
const SW_PUSH_IDB_STORE = 'push_meta';

interface SwPendingRotationMeta {
  endpoint?: string | null;
  oldEndpoint?: string | null;
  oldKeys?: { p256dh: string; auth: string } | null;
  at?: number;
}

interface SwLastSubMeta {
  endpoint?: string;
  keys?: { p256dh: string; auth: string } | null;
  updatedAt?: number;
}

function openSwPushIdbClient(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(SW_PUSH_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SW_PUSH_IDB_STORE)) {
        db.createObjectStore(SW_PUSH_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

async function readSwPushMetaClient<T = unknown>(key: string): Promise<T | null> {
  try {
    const db = await openSwPushIdbClient();
    return await new Promise((resolve) => {
      const tx = db.transaction(SW_PUSH_IDB_STORE, 'readonly');
      const store = tx.objectStore(SW_PUSH_IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  } catch {
    return null;
  }
}

async function clearSwPendingRotationClient(): Promise<void> {
  try {
    const db = await openSwPushIdbClient();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(SW_PUSH_IDB_STORE, 'readwrite');
      const store = tx.objectStore(SW_PUSH_IDB_STORE);
      store.delete('pending_rotation');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignorar si IndexedDB no está disponible
  }
}

interface ParentPortalProps {
  initialRepresentante?: Representante | null;
  onLogout: () => void;
  availableRepresentantes?: Representante[];
  onSwitchToStaff?: () => void;
  onAuthSuccess?: (response: LoginResponse) => void;
  onLoginSuccess?: (rep: Representante) => void;
}

const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'];

export const ParentPortal: React.FC<ParentPortalProps> = ({
  initialRepresentante,
  onLogout,
  onSwitchToStaff,
  onAuthSuccess,
  onLoginSuccess,
}) => {
  // Authentication & session state
  const [authedRep, setAuthedRep] = useState<Representante | null>(initialRepresentante || null);
  const [loginUsuario, setLoginUsuario] = useState<string>('');
  const [loginPassword, setLoginPassword] = useState<string>('');
  const [showLoginPassword, setShowLoginPassword] = useState<boolean>(false);
  const [loginLoading, setLoginLoading] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginPortalMismatch, setLoginPortalMismatch] = useState<boolean>(false);

  // Portal Master Data for authenticated representative
  const [portalData, setPortalData] = useState<PortalRepresentanteData | null>(null);
  const [loadingPortal, setLoadingPortal] = useState<boolean>(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);

  // Active student tab
  const [selectedStudentId, setSelectedStudentId] = useState<number | null>(null);

  // Persistent Notification Inbox state
  const [notifications, setNotifications] = useState<NotificacionRepresentante[]>([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState<number>(0);
  const [inboxOpen, setInboxOpen] = useState<boolean>(false);
  const [inboxFilter, setInboxFilter] = useState<'all' | 'unread'>('all');
  const [markingAllRead, setMarkingAllRead] = useState<boolean>(false);
  const [inboxError, setInboxError] = useState<string | null>(null);

  // Sub-tabs: 'asistencias' | 'horario' & Lapso filter
  const [activeTab, setActiveTab] = useState<'asistencias' | 'horario'>('asistencias');
  const [selectedLapsoId, setSelectedLapsoId] = useState<number>(0);
  const todayDayName = useMemo(() => getLocalTodayDayName(), []);
  const [selectedScheduleDay, setSelectedScheduleDay] = useState<string>(() => {
    const today = getLocalTodayDayName();
    return DIAS_SEMANA.includes(today) ? today : 'Lunes';
  });
  const [expandedParentHorarioId, setExpandedParentHorarioId] = useState<number | null>(null);

  useEffect(() => {
    setExpandedParentHorarioId(null);
  }, [selectedStudentId, activeTab, selectedScheduleDay]);

  // Edit Profile Modal
  const [profileModalOpen, setProfileModalOpen] = useState<boolean>(false);
  const [profileForm, setProfileForm] = useState<{
    telefono: string;
    email: string;
    usuario: string;
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }>({
    telefono: '',
    email: '',
    usuario: '',
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [savingProfile, setSavingProfile] = useState<boolean>(false);
  const [profilePhoneError, setProfilePhoneError] = useState<string>('');
  const [profileMessage, setProfileMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Web Push & iOS Standalone PWA State (hooks always declared unconditionally at top level)
  const [isIOS] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    const isAppleTouch =
      /iphone|ipad|ipod/i.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return isAppleTouch;
  });
  const [isStandalone, setIsStandalone] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true
    );
  });
  const [pushSupported, setPushSupported] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  });
  const [pushStatusState, setPushStatusState] = useState<PushSyncState>('inactive');
  const pushSubscribed = pushStatusState === 'active';
  const [pushPermissionState, setPushPermissionState] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const [pushOtherAccountsOnDevice, setPushOtherAccountsOnDevice] = useState<number>(0);
  const [pushLoading, setPushLoading] = useState<boolean>(false);
  const [pushTesting, setPushTesting] = useState<boolean>(false);
  const [pushFeedback, setPushFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [showIOSPushGuide, setShowIOSPushGuide] = useState<boolean>(false);
  const [prefetchedVapidKey, setPrefetchedVapidKey] = useState<string | null>(null);
  const [isEmbeddedIframe] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(display-mode: standalone)');
    const updateMode = () => {
      const standaloneNow =
        mq.matches ||
        (window.navigator as unknown as { standalone?: boolean }).standalone === true;
      setIsStandalone(standaloneNow);
      setPushSupported(
        'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
      );
    };
    updateMode();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', updateMode);
      return () => mq.removeEventListener('change', updateMode);
    }
  }, []);

  useEffect(() => {
    if (!profileModalOpen && !inboxOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inboxOpen) setInboxOpen(false);
        else if (profileModalOpen && !savingProfile) setProfileModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [profileModalOpen, inboxOpen, savingProfile]);

  useEffect(() => {
    setPushFeedback(null);
    if (initialRepresentante) {
      setAuthedRep(initialRepresentante);
      if (
        !portalData ||
        portalData.representante.idRepresentante !== initialRepresentante.idRepresentante
      ) {
        loadPortal(initialRepresentante.idRepresentante);
      }
    } else {
      setAuthedRep(null);
      setPortalData(null);
      setPushStatusState('inactive');
      setPushOtherAccountsOnDevice(0);
    }
  }, [initialRepresentante]);

  useEffect(() => {
    let active = true;
    let lastSyncAt = 0;
    let inFlight = false;

    async function syncExistingPushSubscription(force: boolean = false) {
      if (!authedRep) {
        if (active) {
          setPushStatusState('inactive');
          setPushOtherAccountsOnDevice(0);
        }
        return;
      }
      if (!('serviceWorker' in navigator)) {
        if (active) {
          setPushStatusState('inactive');
          setPushOtherAccountsOnDevice(0);
        }
        return;
      }

      if (typeof window !== 'undefined' && 'Notification' in window && active) {
        setPushPermissionState(Notification.permission);
      }

      const now = Date.now();
      if (!force && now - lastSyncAt < 25_000) {
        return;
      }
      if (inFlight) {
        return;
      }
      inFlight = true;

      if (active && pushSupported) {
        setPushStatusState((prev) => (prev === 'active' ? 'active' : 'checking'));
      }

      try {
        // Pre-registrar Service Worker y esperar activación antes de consultar PushManager
        let registration = await navigator.serviceWorker.getRegistration('/');
        if (!registration) {
          registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        }

        let currentVapidKey = prefetchedVapidKey;
        if (pushSupported && !currentVapidKey) {
          try {
            const { publicKey } = await fetchVapidPublicKey();
            if (active && publicKey) {
              currentVapidKey = publicKey;
              setPrefetchedVapidKey(publicKey);
            }
          } catch {
            // Ignorar temporalmente si falla la precarga de VAPID
          }
        }

        if (!pushSupported || !registration?.pushManager) {
          if (active) {
            setPushStatusState('inactive');
            setPushOtherAccountsOnDevice(0);
          }
          lastSyncAt = Date.now();
          return;
        }

        registration = await waitForActiveServiceWorker(registration, 6000);
        if (!active) return;

        const currentPermission = Notification.permission;
        setPushPermissionState(currentPermission);

        const existingSub = await registration.pushManager.getSubscription();
        const localBinding = readLocalRepPushBinding(authedRep.idRepresentante);
        const [pendingRotation, swLastSub] = await Promise.all([
          readSwPushMetaClient<SwPendingRotationMeta>('pending_rotation'),
          readSwPushMetaClient<SwLastSubMeta>('last_sub'),
        ]);
        const hasPendingRotation = Boolean(pendingRotation);

        if (currentPermission !== 'granted') {
          if (active) {
            setPushStatusState('inactive');
            setPushOtherAccountsOnDevice(0);
            if (localBinding || existingSub || hasPendingRotation) {
              setPushFeedback({
                type: 'error',
                text:
                  currentPermission === 'denied'
                    ? isEmbeddedIframe
                      ? 'Los permisos de notificaciones están bloqueados en la vista integrada. Abra EduAsist en una pestaña nueva para reactivarlas.'
                      : 'Las alertas push quedaron bloqueadas en la configuración del navegador. Habilita los permisos de este sitio para volver a recibir notificaciones.'
                    : 'El permiso de notificaciones del navegador fue restablecido. Pulsa "Activar Alertas Push" para habilitarlo nuevamente.',
              });
            }
          }
          lastSyncAt = Date.now();
          return;
        }

        // Si el navegador perdió la suscripción (ej. rotación sin oldSubscription), recuperar si había binding local o rotación pendiente
        if (!existingSub) {
          if ((localBinding || hasPendingRotation) && currentVapidKey) {
            try {
              const recoveredSub = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(
                  currentVapidKey
                ) as unknown as BufferSource,
              });
              const subJson = recoveredSub.toJSON();
              if (subJson.endpoint && subJson.keys?.p256dh && subJson.keys?.auth) {
                const prevEndpoint =
                  pendingRotation?.oldEndpoint || swLastSub?.endpoint || localBinding?.endpoint;
                const prevKeys = pendingRotation?.oldKeys || swLastSub?.keys;
                if (
                  prevEndpoint &&
                  prevKeys?.p256dh &&
                  prevKeys?.auth &&
                  prevEndpoint !== subJson.endpoint
                ) {
                  await rotatePushSubscription({
                    oldEndpoint: prevEndpoint,
                    oldKeys: prevKeys,
                    newSubscription: {
                      endpoint: subJson.endpoint,
                      keys: { p256dh: subJson.keys.p256dh, auth: subJson.keys.auth },
                    },
                  }).catch(() => {});
                }
                await subscribeToPushNotifications({
                  endpoint: subJson.endpoint,
                  keys: { p256dh: subJson.keys.p256dh, auth: subJson.keys.auth },
                });
                writeLocalRepPushBinding(authedRep.idRepresentante, subJson.endpoint);
                syncSwPushMeta(registration, recoveredSub);
                await clearSwPendingRotationClient();
                if (active) {
                  setPushStatusState('active');
                  setPushOtherAccountsOnDevice(0);
                }
                lastSyncAt = Date.now();
                return;
              }
            } catch {
              if (active) {
                setPushStatusState('error');
              }
              return;
            }
          }
          if (active) {
            setPushStatusState('inactive');
            setPushOtherAccountsOnDevice(0);
          }
          lastSyncAt = Date.now();
          return;
        }

        // Consultar al servidor estrictamente para el representante activo sin robar ni sobrescribir otras cuentas
        let status: {
          activeDevices: number;
          currentEndpointActive?: boolean;
          otherAccountsOnEndpoint?: number;
          vapidMismatchDetected?: boolean;
          vapidKeyHash?: string | null;
          lastAuthFailureAt?: string | null;
        };
        try {
          status = await fetchPushStatus(existingSub.endpoint);
        } catch {
          // Error transitorio: no degradar falsamente un estado activo ni bloquear reintentos por 25s
          if (active) {
            setPushStatusState((prev) => (prev === 'active' ? 'active' : 'error'));
          }
          return;
        }

        if (!active) return;

        const otherAccounts = Number(status.otherAccountsOnEndpoint || 0);
        setPushOtherAccountsOnDevice(otherAccounts);

        const isCurrentRepActiveHere =
          typeof status.currentEndpointActive === 'boolean'
            ? status.currentEndpointActive
            : status.activeDevices > 0;

        const keyCheck = currentVapidKey
          ? checkSubscriptionVapidKeyMatch(existingSub, currentVapidKey)
          : 'unknown';
        const effectiveVapidMismatch =
          keyCheck === 'mismatch' || Boolean(status.vapidMismatchDetected);

        const renewSubscriptionCoordinated = async (): Promise<boolean> => {
          if (!currentVapidKey) return false;
          const currentSubJson = existingSub.toJSON();
          const oldEndpointForRotation =
            pendingRotation?.oldEndpoint || currentSubJson.endpoint || swLastSub?.endpoint || null;
          const oldKeysForRotation =
            pendingRotation?.oldKeys ||
            (currentSubJson.keys?.p256dh && currentSubJson.keys?.auth
              ? { p256dh: currentSubJson.keys.p256dh, auth: currentSubJson.keys.auth }
              : swLastSub?.keys || null);

          if (otherAccounts > 0 && (!oldEndpointForRotation || !oldKeysForRotation?.p256dh || !oldKeysForRotation?.auth)) {
            if (active) {
              setPushStatusState('inactive');
              setPushFeedback({
                type: 'info',
                text: 'Se actualizó la seguridad de notificaciones en el servidor. Pulsa "Activar Alertas Push" para actualizar el canal de este dispositivo.',
              });
            }
            return false;
          }

          try {
            await existingSub.unsubscribe();
            const renewedSub = await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(
                currentVapidKey
              ) as unknown as BufferSource,
            });
            const subJson = renewedSub.toJSON();
            if (subJson.endpoint && subJson.keys?.p256dh && subJson.keys?.auth) {
              const newSubPayload = {
                endpoint: subJson.endpoint,
                keys: { p256dh: subJson.keys.p256dh, auth: subJson.keys.auth },
              };
              if (
                oldEndpointForRotation &&
                oldKeysForRotation?.p256dh &&
                oldKeysForRotation?.auth &&
                oldEndpointForRotation !== subJson.endpoint
              ) {
                await rotatePushSubscription({
                  oldEndpoint: oldEndpointForRotation,
                  oldKeys: oldKeysForRotation,
                  newSubscription: newSubPayload,
                }).catch(() => {});
              }
              await subscribeToPushNotifications(newSubPayload);
              writeLocalRepPushBinding(authedRep.idRepresentante, subJson.endpoint);
              syncSwPushMeta(registration, renewedSub);
              await clearSwPendingRotationClient();
              if (active) {
                setPushStatusState('active');
                setPushFeedback(null);
              }
              return true;
            }
          } catch {
            if (active) {
              setPushStatusState('inactive');
              setPushFeedback({
                type: 'error',
                text: 'No se pudo renovar automáticamente el canal push tras la actualización de claves. Pulsa "Activar Alertas Push" para restaurarlo.',
              });
            }
          }
          return false;
        };

        // Si el servidor no tiene vinculado este endpoint para este representante:
        // re-vincular automáticamente si existe binding local explícito o una rotación pendiente del SW
        if (!isCurrentRepActiveHere) {
          if (localBinding || hasPendingRotation) {
            if (effectiveVapidMismatch && currentVapidKey) {
              await renewSubscriptionCoordinated();
              lastSyncAt = Date.now();
              return;
            }

            try {
              const subJson = existingSub.toJSON();
              if (subJson.endpoint && subJson.keys?.p256dh && subJson.keys?.auth) {
                const newSubPayload = {
                  endpoint: subJson.endpoint,
                  keys: { p256dh: subJson.keys.p256dh, auth: subJson.keys.auth },
                };
                if (
                  pendingRotation?.oldEndpoint &&
                  pendingRotation.oldKeys?.p256dh &&
                  pendingRotation.oldKeys?.auth &&
                  pendingRotation.oldEndpoint !== subJson.endpoint
                ) {
                  await rotatePushSubscription({
                    oldEndpoint: pendingRotation.oldEndpoint,
                    oldKeys: pendingRotation.oldKeys,
                    newSubscription: newSubPayload,
                  }).catch(() => {});
                }
                await subscribeToPushNotifications(newSubPayload);
                writeLocalRepPushBinding(authedRep.idRepresentante, subJson.endpoint);
                syncSwPushMeta(registration, existingSub);
                await clearSwPendingRotationClient();
                if (active) setPushStatusState('active');
                lastSyncAt = Date.now();
                return;
              }
            } catch {
              if (active) {
                setPushStatusState('error');
              }
              return;
            }
          }

          setPushStatusState('inactive');
          lastSyncAt = Date.now();
          return;
        }

        // Renovar si el navegador reporta mismatch O si el servidor detectó fallo 401/403 o huella VAPID distinta
        if (effectiveVapidMismatch && currentVapidKey) {
          await renewSubscriptionCoordinated();
          lastSyncAt = Date.now();
          return;
        }

        writeLocalRepPushBinding(authedRep.idRepresentante, existingSub.endpoint);
        syncSwPushMeta(registration, existingSub);
        if (hasPendingRotation) {
          await clearSwPendingRotationClient();
        }
        if (active) {
          setPushStatusState('active');
        }
        lastSyncAt = Date.now();
      } catch {
        if (active) {
          setPushStatusState((prev) => (prev === 'active' ? 'active' : 'error'));
        }
      } finally {
        inFlight = false;
      }
    }

    void syncExistingPushSubscription(true);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void syncExistingPushSubscription(false);
        if (authedRep) {
          void fetchRepresentanteNotificaciones(authedRep.idRepresentante, { limit: 10 })
            .then((res) => {
              if (active) {
                setNotifications(res.notificaciones);
                setUnreadNotificationsCount(res.unreadCount);
              }
            })
            .catch(() => {});
        }
      }
    };

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'EDUASIST_PUSH_RECEIVED' && authedRep) {
        void fetchRepresentanteNotificaciones(authedRep.idRepresentante, { limit: 10 })
          .then((res) => {
            if (active) {
              setNotifications(res.notificaciones);
              setUnreadNotificationsCount(res.unreadCount);
            }
          })
          .catch(() => {});
      } else if (event.data?.type === 'EDUASIST_PUSH_SUBSCRIPTION_CHANGED') {
        void syncExistingPushSubscription(true);
      }
    };

    const handleControllerChange = () => {
      void syncExistingPushSubscription(true);
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
    }

    return () => {
      active = false;
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
        navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      }
    };
  }, [authedRep, pushSupported, prefetchedVapidKey, isEmbeddedIframe]);

  // Sincronizar App Badge PWA con el contador de notificaciones no leídas
  useEffect(() => {
    try {
      const navAny = navigator as unknown as {
        setAppBadge?: (count?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      };
      if (unreadNotificationsCount > 0 && typeof navAny.setAppBadge === 'function') {
        void navAny.setAppBadge(unreadNotificationsCount).catch(() => {});
      } else if (unreadNotificationsCount === 0 && typeof navAny.clearAppBadge === 'function') {
        void navAny.clearAppBadge().catch(() => {});
      }
    } catch {
      // Ignorar si el navegador no soporta Badging API
    }
  }, [unreadNotificationsCount]);

  const handleTogglePushNotifications = async () => {
    if (!pushSupported) {
      if (isIOS && !isStandalone) {
        setShowIOSPushGuide(true);
        return;
      }
      setPushFeedback({
        type: 'error',
        text: isIOS
          ? 'Tu versión de iOS requiere iOS 16.4 o superior y abrir la app desde la pantalla de inicio para recibir notificaciones push.'
          : 'Este navegador no soporta notificaciones Web Push.',
      });
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      setPushFeedback({
        type: 'error',
        text: 'Las notificaciones Web Push requieren una conexión segura (HTTPS).',
      });
      return;
    }

    setPushLoading(true);
    setPushFeedback(null);

    try {
      // Desactivar solo para la cuenta actual (sin destruir el canal físico si otra cuenta comparte el teléfono)
      if (pushSubscribed) {
        const reg =
          (await navigator.serviceWorker.getRegistration('/')) ||
          (await navigator.serviceWorker.getRegistration());
        const sub = reg?.pushManager ? await reg.pushManager.getSubscription() : null;
        let remainingOnEndpoint = 0;
        if (sub) {
          const unsubRes = await unsubscribeFromPushNotifications(sub.endpoint);
          remainingOnEndpoint = Number(unsubRes.remainingOnEndpoint ?? 0);
          if (remainingOnEndpoint === 0) {
            await sub.unsubscribe();
            clearSwPushMeta(reg);
          }
        }
        if (authedRep) {
          clearLocalRepPushBinding(authedRep.idRepresentante);
        }
        setPushStatusState('inactive');
        setPushOtherAccountsOnDevice(remainingOnEndpoint);
        setPushFeedback({
          type: 'info',
          text:
            remainingOnEndpoint > 0
              ? 'Alertas push desactivadas para tu cuenta en este dispositivo (otras cuentas vinculadas aquí conservan sus alertas).'
              : 'Alertas push desactivadas en este dispositivo.',
        });
        return;
      }

      // En iOS Safari y Chrome, Notification.requestPermission() debe invocarse inmediatamente tras el toque del usuario
      const permission = await Promise.resolve(Notification.requestPermission());
      setPushPermissionState(permission);
      if (permission !== 'granted') {
        setPushStatusState('inactive');
        setPushFeedback({
          type: 'error',
          text:
            permission === 'denied'
              ? isEmbeddedIframe
                ? 'El navegador bloqueó los permisos dentro de la vista previa integrada. Abra EduAsist en una pestaña independiente para activar las alertas push.'
                : 'Permiso de notificaciones bloqueado. Habilite las notificaciones para este sitio en la configuración de su navegador.'
              : 'No se concedió permiso para mostrar notificaciones.',
        });
        return;
      }

      // Obtener/registrar Service Worker y clave pública VAPID (usando la precargada si existe)
      let registration = await navigator.serviceWorker.getRegistration('/');
      if (!registration) {
        registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      }
      registration = await waitForActiveServiceWorker(registration);

      const publicKey = prefetchedVapidKey || (await fetchVapidPublicKey()).publicKey;
      if (!publicKey) {
        throw new Error('No se recibió una clave pública VAPID válida desde el servidor.');
      }
      if (!prefetchedVapidKey) {
        setPrefetchedVapidKey(publicKey);
      }
      const applicationServerKey = urlBase64ToUint8Array(publicKey);

      let subscription = await registration.pushManager.getSubscription();
      const keyMatch = subscription ? checkSubscriptionVapidKeyMatch(subscription, publicKey) : 'unknown';
      let serverVapidMismatch = false;
      let previousSubSnapshot: {
        endpoint: string;
        keys: { p256dh: string; auth: string };
      } | null = null;

      if (subscription) {
        try {
          const curStatus = await fetchPushStatus(subscription.endpoint);
          serverVapidMismatch = Boolean(curStatus.vapidMismatchDetected);
        } catch {
          // Ignorar fallo transitorio de consulta previa
        }
      }

      if (subscription && (keyMatch === 'mismatch' || serverVapidMismatch)) {
        const prevJson = subscription.toJSON();
        if (prevJson.endpoint && prevJson.keys?.p256dh && prevJson.keys?.auth) {
          previousSubSnapshot = {
            endpoint: prevJson.endpoint,
            keys: { p256dh: prevJson.keys.p256dh, auth: prevJson.keys.auth },
          };
        }
        // Renovar canal manteniendo sincronizadas otras cuentas vinculadas al dispositivo
        await subscription.unsubscribe();
        subscription = null;
      }

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: applicationServerKey as unknown as BufferSource,
        });
      }

      const subJson = subscription.toJSON();
      if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
        throw new Error('La suscripción generada por el navegador está incompleta.');
      }

      const nextSubPayload = {
        endpoint: subJson.endpoint,
        keys: {
          p256dh: subJson.keys.p256dh,
          auth: subJson.keys.auth,
        },
      };

      if (previousSubSnapshot && previousSubSnapshot.endpoint !== subJson.endpoint) {
        await rotatePushSubscription({
          oldEndpoint: previousSubSnapshot.endpoint,
          oldKeys: previousSubSnapshot.keys,
          newSubscription: nextSubPayload,
        }).catch(() => {});
      }

      await subscribeToPushNotifications(nextSubPayload);

      if (authedRep) {
        writeLocalRepPushBinding(authedRep.idRepresentante, subJson.endpoint);
      }
      syncSwPushMeta(registration, subscription);
      await clearSwPendingRotationClient();

      let latestOtherAccounts = pushOtherAccountsOnDevice;
      try {
        const latestStatus = await fetchPushStatus(subJson.endpoint);
        latestOtherAccounts = Number(latestStatus.otherAccountsOnEndpoint || 0);
        setPushOtherAccountsOnDevice(latestOtherAccounts);
      } catch {
        // Ignorar si falla la consulta secundaria de otras cuentas
      }

      setPushStatusState('active');
      setPushFeedback({
        type: 'success',
        text:
          latestOtherAccounts > 0
            ? '¡Alertas activadas para tu cuenta! Este dispositivo también conserva activas las alertas de las demás cuentas vinculadas.'
            : '¡Alertas activadas! Recibirá una notificación en tiempo real cada vez que se registre o actualice la asistencia.',
      });
    } catch (err: any) {
      console.error('Error toggling Web Push subscription:', err);
      const rawMsg = String(err?.message || '');
      const friendlyMsg =
        err?.name === 'NotAllowedError' || rawMsg.toLowerCase().includes('permission')
          ? isEmbeddedIframe
            ? 'Las notificaciones están bloqueadas dentro de la vista integrada. Abra EduAsist directamente en una pestaña nueva del navegador para activarlas.'
            : 'Permiso denegado por el navegador. Revise los permisos de notificaciones del sitio.'
          : rawMsg || 'No se pudieron configurar las notificaciones push en este dispositivo.';
      setPushFeedback({
        type: 'error',
        text: friendlyMsg,
      });
    } finally {
      setPushLoading(false);
    }
  };

  const handleTestPushNotification = async () => {
    setPushTesting(true);
    setPushFeedback(null);
    try {
      let currentEndpoint: string | undefined;
      let reg: ServiceWorkerRegistration | undefined;
      if ('serviceWorker' in navigator) {
        reg =
          (await navigator.serviceWorker.getRegistration('/')) ||
          (await navigator.serviceWorker.getRegistration());
        const sub = reg?.pushManager ? await reg.pushManager.getSubscription() : null;
        currentEndpoint = sub?.endpoint || undefined;
      }

      const res = await sendTestPushNotification(currentEndpoint);
      setPushFeedback({
        type: res.success ? 'success' : 'error',
        text: res.message,
      });

      if (res.currentEndpointExpired) {
        if (authedRep) {
          clearLocalRepPushBinding(authedRep.idRepresentante);
        }
        clearSwPushMeta(reg);
        setPushStatusState('inactive');
      } else if (!res.success && res.expiredRemoved > 0 && currentEndpoint) {
        // Verificar si el endpoint actual sigue activo cuando expiró otro dispositivo secundario
        try {
          const latestStatus = await fetchPushStatus(currentEndpoint);
          const stillActiveHere =
            typeof latestStatus.currentEndpointActive === 'boolean'
              ? latestStatus.currentEndpointActive
              : latestStatus.activeDevices > 0;
          if (!stillActiveHere) {
            if (authedRep) clearLocalRepPushBinding(authedRep.idRepresentante);
            setPushStatusState('inactive');
          }
        } catch {
          // Conservar estado si no se pudo confirmar
        }
      }
    } catch (err: any) {
      setPushFeedback({
        type: 'error',
        text: err?.message || 'No se pudo enviar la notificación de prueba.',
      });
    } finally {
      setPushTesting(false);
    }
  };

  const loadPortal = async (idRep: number, preserveSelection = false) => {
    setLoadingPortal(true);
    setPortalError(null);
    try {
      const data = await fetchPortalRepresentante(idRep);
      setPortalData(data);
      setNotifications(data.notificaciones || []);
      setUnreadNotificationsCount(Number(data.notificacionesNoLeidas || 0));
      if (data.estudiantes && data.estudiantes.length > 0) {
        setSelectedStudentId((prev) => {
          if (preserveSelection && prev && data.estudiantes.some((s) => s.idEstudiante === prev)) {
            return prev;
          }
          return data.estudiantes[0].idEstudiante;
        });
      }
      setLastRefreshedAt(getLocalNowTimeHHMMSS());
    } catch (err: any) {
      console.error('Error fetching portal data:', err);
      setPortalError(err.message || 'No se pudieron cargar los datos escolares de sus representados.');
    } finally {
      setLoadingPortal(false);
    }
  };

  const handleRefreshPortal = async () => {
    if (!authedRep || loadingPortal) return;
    await loadPortal(authedRep.idRepresentante, true);
  };

  const handleMarkNotificationRead = async (notif: NotificacionRepresentante) => {
    if (!authedRep || notif.leida) return;
    const prevNotifs = notifications;
    const prevUnread = unreadNotificationsCount;
    setInboxError(null);
    setNotifications((prev) =>
      prev.map((item) =>
        item.idNotificacion === notif.idNotificacion
          ? { ...item, leida: true, leidaAt: new Date().toISOString() }
          : item
      )
    );
    setUnreadNotificationsCount((prev) => Math.max(0, prev - 1));
    try {
      await markNotificacionLeida(authedRep.idRepresentante, notif.idNotificacion);
    } catch (err: any) {
      setNotifications(prevNotifs);
      setUnreadNotificationsCount(prevUnread);
      setInboxError(err?.message || 'No se pudo marcar la notificación como leída.');
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    if (!authedRep || unreadNotificationsCount === 0 || markingAllRead) return;
    setMarkingAllRead(true);
    setInboxError(null);
    try {
      await markTodasNotificacionesLeidas(authedRep.idRepresentante);
      const nowIso = new Date().toISOString();
      setNotifications((prev) => prev.map((n) => ({ ...n, leida: true, leidaAt: n.leidaAt || nowIso })));
      setUnreadNotificationsCount(0);
    } catch (err: any) {
      setInboxError(err?.message || 'No se pudieron marcar todas las notificaciones como leídas.');
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleCredentialLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);

    const cleanUser = loginUsuario.trim();
    if (!cleanUser) {
      setLoginError('Debe ingresar su usuario, correo electrónico o cédula registrada.');
      return;
    }
    if (!loginPassword) {
      setLoginError('Debe ingresar su contraseña.');
      return;
    }

    setLoginLoading(true);
    setLoginPortalMismatch(false);
    try {
      const response = await loginWithCredentials(cleanUser, loginPassword, 'representante');
      if (response.type !== 'representante' || !response.representante) {
        setLoginPortalMismatch(true);
        setLoginError(
          'Las cuentas del personal institucional deben ingresar exclusivamente a través del Panel Institucional.'
        );
        return;
      }
      if (onAuthSuccess) {
        await onAuthSuccess(response);
      } else {
        setAuthedRep(response.representante);
        await loadPortal(response.representante.idRepresentante);
        onLoginSuccess?.(response.representante);
      }
    } catch (err: any) {
      if (err?.code === 'PORTAL_MISMATCH') {
        setLoginPortalMismatch(true);
      }
      setLoginError(
        err?.message ||
          'No se pudo iniciar sesión. Verifique su usuario y contraseña e intente nuevamente.'
      );
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLocalLogout = async () => {
    setAuthedRep(null);
    setPortalData(null);
    await onLogout();
  };

  const openProfileModal = () => {
    if (!authedRep) return;
    setProfileForm({
      telefono: authedRep.telefono || '',
      email: authedRep.email || '',
      usuario: authedRep.usuario || '',
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    });
    setProfilePhoneError('');
    setProfileMessage(null);
    setProfileModalOpen(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authedRep) return;

    const telefonoCheck = validatePhoneMax11Digits(profileForm.telefono);
    if (!telefonoCheck.valid) {
      const errMsg = telefonoCheck.error || 'El número de teléfono debe tener máximo 11 dígitos.';
      setProfilePhoneError(errMsg);
      setProfileMessage({ type: 'error', text: errMsg });
      return;
    }
    setProfilePhoneError('');

    const wantsPasswordChange =
      profileForm.currentPassword.length > 0 ||
      profileForm.newPassword.length > 0 ||
      profileForm.confirmPassword.length > 0;

    if (wantsPasswordChange) {
      if (!profileForm.currentPassword) {
        setProfileMessage({
          type: 'error',
          text: 'Debe ingresar su contraseña actual para confirmar el cambio.',
        });
        return;
      }
      if (profileForm.newPassword.length < 6) {
        setProfileMessage({
          type: 'error',
          text: 'La nueva contraseña debe tener al menos 6 caracteres.',
        });
        return;
      }
      if (profileForm.newPassword !== profileForm.confirmPassword) {
        setProfileMessage({
          type: 'error',
          text: 'La nueva contraseña y su confirmación no coinciden.',
        });
        return;
      }
    }

    setSavingProfile(true);
    setProfileMessage(null);

    try {
      const updated = await updateRepresentante(authedRep.idRepresentante, {
        telefono: profileForm.telefono.trim() || null,
        ...(wantsPasswordChange
          ? {
              currentPassword: profileForm.currentPassword,
              newPassword: profileForm.newPassword,
            }
          : {}),
      });

      setAuthedRep(updated);
      setProfileMessage({
        type: 'success',
        text: wantsPasswordChange
          ? 'Datos de contacto y contraseña actualizados correctamente.'
          : 'Teléfono de contacto actualizado correctamente.',
      });
      setTimeout(() => {
        setProfileModalOpen(false);
        loadPortal(authedRep.idRepresentante);
      }, 1200);
    } catch (err: any) {
      setProfileMessage({ type: 'error', text: err.message || 'Error al actualizar perfil' });
    } finally {
      setSavingProfile(false);
    }
  };

  // If NOT authenticated, show the clean Representative Login Screen
  if (!authedRep) {
    return (
      <div className="max-w-md mx-auto py-8 sm:py-12 px-3 animate-in fade-in duration-200">
        <div className="bg-white dark:bg-[#121212] p-6 sm:p-8 rounded-3xl border border-slate-200 dark:border-[#27272A] shadow-xl">
          <div className="text-center mb-6">
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 mx-auto flex items-center justify-center border border-emerald-100 dark:border-emerald-800 mb-3 shadow-sm">
              <ShieldCheck className="w-8 h-8" />
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-extrabold uppercase bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
              Portal del Representante
            </span>
            <h2 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-[#F4F4F5] mt-2.5">
              Acceso a Padres & Tutores
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Consulta en tiempo real de asistencias, puntualidad y horarios escolares
            </p>
          </div>

          {loginError && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs font-semibold space-y-2.5"
            >
              <div className="flex items-start space-x-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                <span>{loginError}</span>
              </div>
              {loginPortalMismatch && onSwitchToStaff && (
                <button
                  type="button"
                  onClick={onSwitchToStaff}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold transition-colors cursor-pointer"
                >
                  <span>Ir al Panel Institucional</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleCredentialLogin} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="rep-login-usuario"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Usuario, Correo Electrónico o Cédula
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="rep-login-usuario"
                  type="text"
                  autoComplete="username"
                  placeholder="Ej: correo@email.com o V-14589230"
                  value={loginUsuario}
                  onChange={(e) => {
                    setLoginUsuario(e.target.value);
                    if (loginError) setLoginError(null);
                  }}
                  disabled={loginLoading}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-slate-900 dark:text-[#F4F4F5] rounded-xl pl-10 pr-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-colors disabled:opacity-60"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="rep-login-password"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Contraseña
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="rep-login-password"
                  type={showLoginPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Ingrese su contraseña"
                  value={loginPassword}
                  onChange={(e) => {
                    setLoginPassword(e.target.value);
                    if (loginError) setLoginError(null);
                  }}
                  disabled={loginLoading}
                  className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] text-slate-900 dark:text-[#F4F4F5] rounded-xl pl-10 pr-10 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 transition-colors disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
                  aria-label={showLoginPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                >
                  {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loginLoading}
              className="w-full py-3.5 px-4 rounded-xl font-bold text-xs sm:text-sm bg-emerald-600 hover:bg-emerald-700 text-white transition-all shadow-md shadow-emerald-100 dark:shadow-none flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
            >
              {loginLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Verificando credenciales...</span>
                </>
              ) : (
                <>
                  <span>Ingresar al Portal</span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>

            <p className="text-[11px] text-center text-slate-500 dark:text-slate-400 leading-relaxed">
              Ingrese con las credenciales registradas por el plantel en su ficha de representante. Si no recuerda su clave, solicite su restablecimiento en Coordinación.
            </p>
          </form>

          {/* Enlace directo al Panel Institucional */}
          <div className="mt-6 pt-5 border-t border-slate-100 dark:border-[#27272A] space-y-3">
            {onSwitchToStaff && (
              <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900 flex items-center justify-between gap-3">
                <div className="flex items-center space-x-2.5">
                  <div className="w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 flex items-center justify-center shrink-0">
                    <Building className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-indigo-950 dark:text-indigo-200">
                      ¿Eres Personal Institucional?
                    </p>
                    <p className="text-[11px] text-indigo-800 dark:text-indigo-300/80">
                      Accede como Director, Coordinador o Docente
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onSwitchToStaff}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center space-x-1 shrink-0 cursor-pointer shadow-xs transition-colors"
                >
                  <span>Ir al Panel</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <InstallPWAButton accent="emerald" />

            <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500 pt-1">
              <span className="flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Acceso Institucional Seguro
              </span>
              <span>Acceso Privado</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Current active student
  const currentStudent = portalData?.estudiantes.find(
    (s) => s.idEstudiante === selectedStudentId
  ) || portalData?.estudiantes[0];

  const portalLapsos: LapsoEscolar[] = portalData?.lapsos || [];
  const activeLapso: LapsoEscolar | null =
    portalData?.lapsoActivo || portalLapsos.find((l) => l.activo) || null;
  const selectedLapsoObj: LapsoEscolar | null =
    portalLapsos.find((l) => l.id === selectedLapsoId) || null;

  // Student specific attendances (all & filtered by selected lapso)
  const allStudentAttendances = (portalData?.asistencias || []).filter(
    (a) => a.idEstudiante === currentStudent?.idEstudiante
  );

  const matchesLapsoRecord = (
    rec: { lapsoId?: number | null; fecha: string },
    lapso: LapsoEscolar
  ): boolean => {
    if (rec.lapsoId != null) {
      return rec.lapsoId === lapso.id;
    }
    return rec.fecha >= lapso.fechaInicio && rec.fecha <= lapso.fechaFin;
  };

  const studentAttendances = selectedLapsoObj
    ? allStudentAttendances.filter((a) => matchesLapsoRecord(a, selectedLapsoObj))
    : allStudentAttendances;

  const studentResumenesHistoricos: ResumenAsistenciaConsolidado[] = (
    portalData?.resumenesHistoricos || []
  ).filter((r) => r.estudianteId === currentStudent?.idEstudiante);

  const childLapsoBreakdown: LapsoBreakdownStats[] = portalLapsos.map((lapso) => {
    const items = allStudentAttendances.filter((a) => matchesLapsoRecord(a, lapso));
    const total = items.length;
    const presentes = items.filter((a) => a.estado === 'Presente').length;
    const tardes = items.filter((a) => a.estado === 'Tarde').length;
    const ausentes = items.filter((a) => a.estado === 'Ausente').length;
    const justificadosYReposos = items.filter(
      (a) => a.estado === 'Justificado' || a.estado === 'Reposo Médico'
    ).length;
    const porcentajeAsistencia =
      total > 0 ? Math.round(((presentes + tardes + justificadosYReposos) / total) * 100) : 0;

    return {
      lapsoId: lapso.id,
      numeroLapso: lapso.numeroLapso,
      nombre: lapso.nombre,
      fechaInicio: lapso.fechaInicio,
      fechaFin: lapso.fechaFin,
      anioEscolar: lapso.anioEscolar,
      activo: lapso.activo,
      total,
      presentes,
      tardes,
      ausentes,
      justificadosYReposos,
      porcentajeAsistencia,
    };
  });

  // Attendance metrics for this child
  const totalClasses = studentAttendances.length;
  const countPresente = studentAttendances.filter((a) => a.estado === 'Presente').length;
  const countTarde = studentAttendances.filter((a) => a.estado === 'Tarde').length;
  const countAusente = studentAttendances.filter((a) => a.estado === 'Ausente').length;
  const countJustificado = studentAttendances.filter(
    (a) => a.estado === 'Justificado' || a.estado === 'Reposo Médico'
  ).length;

  const attendanceRate =
    totalClasses > 0
      ? Math.round(((countPresente + countTarde + countJustificado) / totalClasses) * 100)
      : 0;

  // Student schedules
  const studentHorarios: Horario[] = currentStudent?.horarios || [];

  const handleExportAttendancePDF = () => {
    if (!currentStudent || !authedRep) return;
    setPortalError(null);
    try {
      generateStudentAttendancePDF({
        estudiante: {
          ...currentStudent,
          idRepresentante: authedRep.idRepresentante,
        },
        representante: authedRep,
        nombreAno: currentStudent.nombreNivel || 'Año Escolar',
        nombreSeccion: currentStudent.nombreSeccion || 'A',
        lapsoLabel: selectedLapsoObj
          ? `${selectedLapsoObj.nombre} (${formatDateEs(selectedLapsoObj.fechaInicio)} al ${formatDateEs(selectedLapsoObj.fechaFin)})`
          : 'Todos los Lapsos',
        lapsoBreakdown: childLapsoBreakdown,
        registros: studentAttendances.map((a) => ({
          ...a,
          idMateria: 0,
        })),
        config: {
          nombrePlantel: portalData?.configuracion.nombreInstitucion,
          anoLectivo: portalData?.configuracion.anoLectivo,
        },
      });
    } catch (err: any) {
      console.error('Error al exportar PDF de asistencia del representado:', err);
      setPortalError(err?.message || 'No se pudo generar el reporte PDF de asistencia.');
    }
  };

  const recesos: RecesoInstitucional[] = portalData?.recesos || [];
  const studentEntradas: EntradaInstitucional[] = (portalData?.entradas || [])
    .filter((e) => e.activo !== false && (!e.idAno || e.idAno === currentStudent?.idAnoActual))
    .sort((a, b) => a.horaEntrada.localeCompare(b.horaEntrada));
  const studentSalidas: SalidaInstitucional[] = (portalData?.salidas || [])
    .filter((s) => s.activo !== false && (!s.idAno || s.idAno === currentStudent?.idAnoActual))
    .sort((a, b) => a.horaSalida.localeCompare(b.horaSalida));

  return (
    <div className="space-y-6">
      {/* Institutional Academic Year & Attendance Banner */}
      <div
        className={`text-white p-4 sm:p-5 rounded-3xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          activeLapso
            ? 'bg-linear-to-r from-emerald-600 via-teal-600 to-indigo-700'
            : 'bg-linear-to-r from-amber-600 via-amber-700 to-slate-800'
        }`}
      >
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-2xl bg-white/20 backdrop-blur-md flex items-center justify-center shrink-0">
            <CalendarCheck className="w-5 h-5 text-amber-200" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider bg-white/20 px-2 py-0.5 rounded-full">
                {activeLapso ? 'Período Académico Vigente' : 'Período de Vacaciones / Receso Escolar'}
              </span>
              <span className="text-xs font-semibold text-white/90">
                Año Lectivo {portalData?.configuracion.anoLectivo || '2025 - 2026'}
              </span>
              {activeLapso ? (
                <span className="text-[11px] font-bold bg-amber-400/25 text-amber-100 px-2 py-0.5 rounded-full border border-amber-200/30">
                  {activeLapso.nombre}
                </span>
              ) : (
                <span className="text-[11px] font-bold bg-black/25 text-amber-100 px-2 py-0.5 rounded-full border border-white/25">
                  Sin lapso activo
                </span>
              )}
            </div>
            <h1 className="text-base sm:text-lg font-black tracking-tight mt-0.5">
              Control de Asistencia &amp; Puntualidad Escolar
            </h1>
          </div>
        </div>

        <div className="text-left sm:text-right">
          <p className="text-[11px] text-white/80 font-medium">Plantel Oficial</p>
          <p className="text-xs font-bold truncate max-w-xs sm:max-w-md">
            {portalData?.configuracion.nombreInstitucion || 'Plantel Oficial'}
          </p>
        </div>
      </div>

      {portalData && !activeLapso && (
        <div className="p-4 rounded-2xl bg-amber-50/90 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/80 text-amber-950 dark:text-amber-200 flex items-start gap-3">
          <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 shrink-0">
            <Info className="w-5 h-5" />
          </div>
          <div className="space-y-0.5 text-xs">
            <p className="font-extrabold">
              Actividades académicas en pausa (Vacaciones o Receso Escolar)
            </p>
            <p className="text-amber-800/95 dark:text-amber-300/90 leading-relaxed">
              No hay un lapso escolar activo actualmente. El registro de asistencia y el envío de notificaciones (clases, horas libres, recesos y salidas) permanecen pausados hasta el inicio del próximo lapso o año escolar. Puede seguir consultando su historial y reportes PDF anteriores.
            </p>
          </div>
        </div>
      )}

      {/* Representative Profile Header */}
      <div className="bg-white dark:bg-[#121212] p-5 sm:p-6 rounded-3xl border border-slate-200 dark:border-[#27272A] shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center space-x-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-100 dark:border-emerald-800 shrink-0">
              <User className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-[#F4F4F5]">
                  {portalData?.representante.nombres} {portalData?.representante.apellidos}
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-slate-100 dark:bg-[#27272A] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#3F3F46]">
                  {formatCedula(portalData?.representante.cedula || '')}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400 mt-1">
                {portalData?.representante.telefono ? (
                  <span className="flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    {portalData.representante.telefono}
                  </span>
                ) : (
                  <span className="text-amber-600 dark:text-amber-400 font-medium text-[11px]">
                    (Sin teléfono registrado)
                  </span>
                )}
                <span className="flex items-center gap-1">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  {portalData?.representante.email}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full md:w-auto self-start md:self-auto">
            {(pushSupported || (isIOS && !isStandalone)) && (
              <>
                <button
                  type="button"
                  onClick={handleTogglePushNotifications}
                  disabled={pushLoading || pushStatusState === 'checking'}
                  className={`min-h-[38px] px-3 py-2 rounded-xl text-xs font-bold transition-colors flex items-center justify-center space-x-1.5 cursor-pointer shadow-2xs border disabled:opacity-50 ${
                    pushSubscribed
                      ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border-emerald-200 dark:border-emerald-800'
                      : pushStatusState === 'checking'
                      ? 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-[#181818] border-slate-200 dark:border-[#27272A]'
                      : 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/60 border-amber-200 dark:border-amber-800'
                  }`}
                  title={
                    !pushSupported && isIOS && !isStandalone
                      ? 'En iPhone/iPad debes agregar la app a la pantalla de inicio para activar alertas push'
                      : pushStatusState === 'checking'
                      ? 'Verificando estado de las notificaciones push...'
                      : pushStatusState === 'error'
                      ? 'No se pudo confirmar la suscripción con el servidor. Pulsa para reintentar.'
                      : pushSubscribed
                      ? 'Notificaciones push activas para tu cuenta en este dispositivo (clic para desactivar)'
                      : pushOtherAccountsOnDevice > 0
                      ? 'Otra cuenta ya tiene alertas activas en este dispositivo; pulsa aquí para vincular también tu cuenta sin afectar a las demás'
                      : 'Activar notificaciones push de asistencia y hora de salida en tiempo real'
                  }
                >
                  {!pushSupported && isIOS && !isStandalone ? (
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                  ) : pushLoading || pushStatusState === 'checking' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : pushStatusState === 'error' ? (
                    <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  ) : pushSubscribed ? (
                    <BellRing className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Bell className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">
                    {!pushSupported && isIOS && !isStandalone
                      ? 'Alertas en iOS'
                      : pushLoading
                      ? 'Configurando...'
                      : pushStatusState === 'checking'
                      ? 'Verificando...'
                      : pushStatusState === 'error'
                      ? 'Reintentar Alertas'
                      : pushSubscribed
                      ? 'Alertas Activas'
                      : 'Activar Alertas'}
                  </span>
                </button>

                {pushSubscribed && (
                  <button
                    type="button"
                    onClick={handleTestPushNotification}
                    disabled={pushTesting}
                    className="min-h-[38px] px-3 py-2 rounded-xl text-xs font-bold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/40 hover:bg-teal-100 dark:hover:bg-teal-900/60 border border-teal-200 dark:border-teal-800 transition-colors flex items-center justify-center space-x-1.5 cursor-pointer shadow-2xs disabled:opacity-50"
                    title="Enviar una notificación de prueba a este dispositivo"
                  >
                    {pushTesting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : (
                      <BellRing className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{pushTesting ? 'Enviando...' : 'Probar Alerta'}</span>
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => setInboxOpen(true)}
              className={`min-h-[38px] relative px-3.5 py-2 rounded-xl text-xs font-bold transition-colors flex items-center justify-center space-x-1.5 cursor-pointer shadow-2xs border ${
                unreadNotificationsCount > 0
                  ? 'text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border-indigo-200 dark:border-indigo-800'
                  : 'text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#27272A] border-slate-200 dark:border-[#27272A]'
              }`}
              title="Abrir bandeja de notificaciones y alertas recibidas"
              aria-label="Abrir bandeja de notificaciones"
            >
              <Inbox className="w-3.5 h-3.5 shrink-0" />
              <span>Bandeja</span>
              {unreadNotificationsCount > 0 && (
                <span className="ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-black bg-rose-600 text-white leading-none tabular-nums">
                  {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={handleRefreshPortal}
              disabled={loadingPortal}
              className="min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-[#181818] hover:bg-slate-200 dark:hover:bg-[#27272A] border border-slate-200 dark:border-[#27272A] transition-colors flex items-center justify-center space-x-1.5 cursor-pointer shadow-2xs disabled:opacity-60"
              title={
                lastRefreshedAt
                  ? `Refrescar datos del portal (Última actualización: ${lastRefreshedAt})`
                  : 'Refrescar asistencias, horarios y lapsos'
              }
              aria-label="Refrescar datos del portal de representantes"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loadingPortal ? 'animate-spin text-emerald-600 dark:text-emerald-400' : ''}`} />
              <span>{loadingPortal ? 'Actualizando...' : 'Refrescar'}</span>
            </button>

            <button
              type="button"
              onClick={openProfileModal}
              className="min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold text-indigo-700 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 border border-indigo-200 dark:border-indigo-800 transition-colors flex items-center justify-center space-x-1.5 cursor-pointer shadow-2xs"
              title="Actualizar teléfono de contacto"
            >
              <Edit2 className="w-3.5 h-3.5 shrink-0" />
              <span>Editar Datos</span>
            </button>

            <button
              type="button"
              onClick={handleLocalLogout}
              className="min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 border border-rose-200 dark:border-rose-900 transition-colors flex items-center justify-center space-x-1.5 cursor-pointer shadow-2xs"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>Cerrar Sesión</span>
            </button>
          </div>
        </div>

        {lastRefreshedAt && !portalError && (
          <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <Clock className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
            <span>Datos sincronizados a las {lastRefreshedAt}</span>
          </div>
        )}

        {portalError && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-2xl text-xs font-semibold flex items-center justify-between gap-2 border bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{portalError}</span>
            </div>
            <button
              type="button"
              onClick={handleRefreshPortal}
              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer shrink-0"
            >
              Reintentar
            </button>
          </div>
        )}

        {showIOSPushGuide && (
          <div className="mt-4 p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-950 dark:text-indigo-200 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Smartphone className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>Cómo activar Notificaciones Push en iPhone / iPad (iOS 16.4+)</span>
              </div>
              <button
                type="button"
                onClick={() => setShowIOSPushGuide(false)}
                className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                aria-label="Cerrar guía iOS"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-indigo-800 dark:text-indigo-300 leading-relaxed">
              Apple solo permite notificaciones Web Push cuando la aplicación está agregada a la pantalla de inicio:
            </p>
            <ol className="list-decimal list-inside space-y-1 text-[11px] font-medium">
              <li>
                Abre esta página directamente en <strong>Safari</strong> (no desde un navegador interno).
              </li>
              <li>
                Toca el botón <Share className="w-3.5 h-3.5 inline mx-0.5 text-indigo-600 dark:text-indigo-400" />{' '}
                <strong>Compartir</strong> en la barra de Safari.
              </li>
              <li>
                Desliza hacia abajo y selecciona <strong>&ldquo;Agregar a pantalla de inicio&rdquo;</strong>.
              </li>
              <li>
                Abre <strong>EduAsist</strong> desde el nuevo ícono en tu pantalla de inicio, inicia sesión y pulsa{' '}
                <strong>&ldquo;Activar Alertas&rdquo;</strong>.
              </li>
            </ol>
          </div>
        )}

        {unreadNotificationsCount > 0 && (
          <div className="mt-4 p-3 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-indigo-900 dark:text-indigo-200 font-semibold">
              <BellRing className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>
                Tienes <strong>{unreadNotificationsCount}</strong>{' '}
                {unreadNotificationsCount === 1 ? 'alerta nueva sin leer' : 'alertas nuevas sin leer'}{' '}
                (asistencia, receso o salida).
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setInboxFilter('unread');
                setInboxOpen(true);
              }}
              className="px-3 py-1 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer transition-colors shrink-0"
            >
              Ver Alertas
            </button>
          </div>
        )}

        {pushSupported && !pushFeedback && pushStatusState === 'inactive' && pushPermissionState === 'denied' && (
          <div className="mt-4 p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs font-semibold flex items-center gap-2">
            <BellOff className="w-4 h-4 shrink-0" />
            <span>
              {isEmbeddedIframe
                ? 'Las notificaciones están bloqueadas en esta vista integrada. Abre EduAsist en una pestaña independiente para activarlas.'
                : 'El permiso de notificaciones está bloqueado en este navegador. Habilítalo en la configuración del sitio y vuelve a activar las alertas.'}
            </span>
          </div>
        )}

        {pushSupported && !pushFeedback && pushStatusState === 'inactive' && pushOtherAccountsOnDevice > 0 && (
          <div className="mt-4 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold flex items-center gap-2">
            <Smartphone className="w-4 h-4 shrink-0" />
            <span>
              Otro representante ya tiene alertas activas en este dispositivo. Pulsa{' '}
              <strong>&ldquo;Activar Alertas&rdquo;</strong> para vincular también tu cuenta sin afectar a las demás.
            </span>
          </div>
        )}

        {pushSupported && !pushFeedback && pushStatusState === 'error' && (
          <div className="mt-4 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              No se pudo confirmar el estado de las notificaciones con el servidor. Pulsa{' '}
              <strong>&ldquo;Reintentar Alertas&rdquo;</strong> cuando tengas conexión estable.
            </span>
          </div>
        )}

        {pushFeedback && (
          <div
            className={`mt-4 p-3 rounded-2xl text-xs font-semibold flex items-center justify-between gap-2 border ${
              pushFeedback.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                : pushFeedback.type === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300'
                : 'bg-slate-50 dark:bg-[#181818] border-slate-200 dark:border-[#27272A] text-slate-700 dark:text-slate-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {pushFeedback.type === 'success' ? (
                <BellRing className="w-4 h-4 shrink-0" />
              ) : pushFeedback.type === 'error' ? (
                <BellOff className="w-4 h-4 shrink-0" />
              ) : (
                <Bell className="w-4 h-4 shrink-0" />
              )}
              <span>{pushFeedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setPushFeedback(null)}
              className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              aria-label="Cerrar aviso"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Children Selector Tabs */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-[#27272A]">
          <label className="block text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mb-2">
            Hijos / Representados Vinculados ({portalData?.estudiantes.length || 0})
          </label>
          <div className="flex flex-wrap gap-2">
            {(portalData?.estudiantes || []).map((student) => {
              const isSelected = student.idEstudiante === currentStudent?.idEstudiante;
              return (
                <button
                  key={student.idEstudiante}
                  onClick={() => setSelectedStudentId(student.idEstudiante)}
                  className={`flex items-center space-x-2.5 px-4 py-2.5 rounded-xl text-xs font-bold transition-all border cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm shadow-emerald-100 dark:shadow-none'
                      : 'bg-slate-50 dark:bg-[#181818] text-slate-700 dark:text-slate-300 border-slate-200 dark:border-[#27272A] hover:bg-slate-100 dark:hover:bg-[#202024]'
                  }`}
                >
                  <GraduationCap className="w-4 h-4" />
                  <div className="text-left">
                    <div>
                      {student.nombres} {student.apellidos}
                    </div>
                    <div
                      className={`font-mono text-[10px] ${
                        isSelected ? 'text-emerald-100' : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {formatCedula(student.cedula)} • {student.nombreNivel}{' '}
                      {student.nombreSeccion ? `(Sec. ${student.nombreSeccion})` : ''}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Child Specific Navigation & Content */}
      {currentStudent ? (
        <div className="space-y-6">
          {/* Sub Navigation: Asistencias | Horario de Clases */}
          <div className="flex items-center justify-between gap-2 bg-white dark:bg-[#121212] p-2 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs">
            <div className="grid grid-cols-2 sm:inline-flex gap-1 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setActiveTab('asistencias')}
                className={`flex items-center justify-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  activeTab === 'asistencias'
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F4F4F5] hover:bg-slate-100 dark:hover:bg-[#181818]'
                }`}
              >
                <CalendarCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Asistencias &amp; Hora</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('horario')}
                className={`flex items-center justify-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  activeTab === 'horario'
                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-[#F4F4F5] hover:bg-slate-100 dark:hover:bg-[#181818]'
                }`}
              >
                <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Horario Semanal</span>
              </button>
            </div>
          </div>

          {/* Quick Metrics for Active Child */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="bg-white dark:bg-[#121212] p-4 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Índice de Asistencia
              </p>
              <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1">
                {attendanceRate}%
              </p>
            </div>

            <div className="bg-white dark:bg-[#121212] p-4 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs">
              <p className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">
                Asistencias (Presente)
              </p>
              <p className="text-2xl font-black text-indigo-600 dark:text-indigo-400 mt-1">
                {countPresente}
              </p>
            </div>

            <div className="bg-white dark:bg-[#121212] p-4 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs">
              <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 uppercase tracking-wider">
                Llegadas Tarde
              </p>
              <p className="text-2xl font-black text-amber-600 dark:text-amber-400 mt-1">{countTarde}</p>
            </div>

            <div className="bg-white dark:bg-[#121212] p-4 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs">
              <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">
                Inasistencias
              </p>
              <p className="text-2xl font-black text-rose-600 dark:text-rose-400 mt-1">{countAusente}</p>
            </div>

            <div className="bg-white dark:bg-[#121212] p-4 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs col-span-2 sm:col-span-1">
              <p className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 uppercase tracking-wider">
                Justif. / Reposos
              </p>
              <p className="text-2xl font-black text-sky-600 dark:text-sky-400 mt-1">
                {countJustificado}
              </p>
            </div>
          </div>

          {/* Tab 1: Attendance with Exact Server Arrival Time (Table-to-Card on Mobile) */}
          {activeTab === 'asistencias' && (
            <div className="space-y-4">
            <div className="bg-white dark:bg-[#121212] rounded-3xl border border-slate-200 dark:border-[#27272A] shadow-xs overflow-hidden">
              <div className="p-4 bg-slate-50/80 dark:bg-[#181818] border-b border-slate-200 dark:border-[#27272A] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">
                    Registro Cronológico de Asistencias
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Detalle de cada clase con la hora exacta registrada en el servidor
                  </p>
                </div>
                <div className="w-full sm:w-auto flex flex-wrap items-center gap-2">
                  {portalLapsos.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-1 sm:flex-initial min-w-[160px]">
                      <CalendarRange className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <select
                        value={selectedLapsoId}
                        onChange={(e) => setSelectedLapsoId(Number(e.target.value))}
                        className="w-full sm:w-auto bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-xl px-2.5 py-2 text-xs font-bold text-slate-800 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                        aria-label="Filtrar por Lapso Escolar"
                      >
                        <option value={0}>Todos los Lapsos</option>
                        {portalLapsos.map((lapso) => (
                          <option key={lapso.id} value={lapso.id}>
                            {lapso.nombre}
                            {lapso.activo ? ' (Actual)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleExportAttendancePDF}
                    disabled={studentAttendances.length === 0}
                    className="flex-1 sm:flex-initial px-3.5 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs flex items-center justify-center space-x-1.5 cursor-pointer disabled:opacity-50 transition-colors whitespace-nowrap"
                    title="Exportar reporte de asistencia del estudiante en PDF"
                  >
                    <FileDown className="w-3.5 h-3.5 shrink-0" />
                    <span>Exportar Reporte PDF</span>
                  </button>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 whitespace-nowrap">
                    {studentAttendances.length} clases
                  </span>
                </div>
              </div>

              {studentAttendances.length === 0 ? (
                <div className="p-10 text-center text-slate-500 dark:text-slate-400">
                  <Clock className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">Sin asistencias registradas</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Aún no se han asentado asistencias para este estudiante en el ciclo actual.
                  </p>
                </div>
              ) : (
                <>
                  {/* MOBILE VIEW: Tactile Cards for Attendance (< md) */}
                  <div className="block md:hidden p-3 space-y-3">
                    {studentAttendances.map((rec) => {
                      let badgeClass = '';
                      let IconComponent = CheckCircle2;

                      switch (rec.estado) {
                        case 'Presente':
                          badgeClass = 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
                          IconComponent = CheckCircle2;
                          break;
                        case 'Tarde':
                          badgeClass = 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';
                          IconComponent = Clock;
                          break;
                        case 'Ausente':
                          badgeClass = 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';
                          IconComponent = XCircle;
                          break;
                        case 'Justificado':
                          badgeClass = 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800';
                          IconComponent = HelpCircle;
                          break;
                        case 'Reposo Médico':
                          badgeClass = 'bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800';
                          IconComponent = HelpCircle;
                          break;
                      }

                      return (
                        <div
                          key={rec.idAsistencia}
                          className="bg-white dark:bg-[#181818] p-4 rounded-2xl border border-slate-200 dark:border-[#27272A] shadow-2xs space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <h4 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">
                                {rec.nombreMateria}
                              </h4>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                {formatDateEs(rec.fecha)}
                              </p>
                            </div>
                            <span
                              className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-xs font-bold border ${badgeClass} shrink-0`}
                            >
                              <IconComponent className="w-3.5 h-3.5" />
                              <span>{rec.estado}</span>
                            </span>
                          </div>

                          {rec.motivoJustificacion && (
                            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#121212] border border-slate-200/70 dark:border-[#27272A] text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5">
                              <p className="font-medium">
                                {rec.numeroJustificante && (
                                  <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 mr-1.5">
                                    [{rec.numeroJustificante}]
                                  </span>
                                )}
                                {rec.motivoJustificacion}
                              </p>
                              {(rec.fechaRecepcionDocumento || rec.modificadoPorNombre) && (
                                <p className="text-[10px] text-slate-400 dark:text-slate-500">
                                  {rec.modificadoPorNombre ? `Validado por ${rec.modificadoPorNombre}` : ''}
                                  {rec.fechaRecepcionDocumento ? ` • Recibido: ${formatDateEs(rec.fechaRecepcionDocumento)}` : ''}
                                </p>
                              )}
                            </div>
                          )}

                          <div className="pt-2 border-t border-slate-100 dark:border-[#27272A] flex items-center justify-between text-xs">
                            <span className="text-slate-500 dark:text-slate-400">Hora de Registro:</span>
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#27272A] font-mono font-bold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-[#3F3F46]">
                              <Clock className="w-3 h-3 mr-1 text-slate-500 dark:text-slate-400" />
                              {formatSchoolWallTime12h(rec.horaEntrada) || formatTime(rec.horaEntrada)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* DESKTOP VIEW: Full Attendance Table (>= md) */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-slate-50 dark:bg-[#181818] text-slate-600 dark:text-slate-400 text-xs uppercase font-semibold border-b border-slate-200 dark:border-[#27272A]">
                        <tr>
                          <th className="px-4 py-3">Fecha</th>
                          <th className="px-4 py-3">Hora de Entrada</th>
                          <th className="px-4 py-3">Materia</th>
                          <th className="px-4 py-3">Estado y Justificante</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#27272A]">
                        {studentAttendances.map((rec) => {
                          let badgeClass = '';
                          let IconComponent = CheckCircle2;

                          switch (rec.estado) {
                            case 'Presente':
                              badgeClass = 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
                              IconComponent = CheckCircle2;
                              break;
                            case 'Tarde':
                              badgeClass = 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800';
                              IconComponent = Clock;
                              break;
                            case 'Ausente':
                              badgeClass = 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800';
                              IconComponent = XCircle;
                              break;
                            case 'Justificado':
                              badgeClass = 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800';
                              IconComponent = HelpCircle;
                              break;
                            case 'Reposo Médico':
                              badgeClass = 'bg-violet-50 dark:bg-violet-950/60 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800';
                              IconComponent = HelpCircle;
                              break;
                          }

                          return (
                            <tr key={rec.idAsistencia} className="hover:bg-slate-50/70 dark:hover:bg-[#181818]/70 transition-colors">
                              <td className="px-4 py-3.5 font-medium text-slate-900 dark:text-[#F4F4F5]">
                                {formatDateEs(rec.fecha)}
                              </td>
                              <td className="px-4 py-3.5 font-mono text-xs font-bold text-slate-700 dark:text-slate-300">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#27272A] border border-slate-200 dark:border-[#3F3F46]">
                                  <Clock className="w-3 h-3 mr-1 text-slate-500 dark:text-slate-400" />
                                  {formatSchoolWallTime12h(rec.horaEntrada) || formatTime(rec.horaEntrada)}
                                </span>
                              </td>
                              <td className="px-4 py-3.5 text-slate-800 dark:text-slate-200 font-semibold">
                                {rec.nombreMateria}
                              </td>
                              <td className="px-4 py-3.5">
                                <div className="space-y-1">
                                  <span
                                    className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-xs font-bold border ${badgeClass}`}
                                  >
                                    <IconComponent className="w-3.5 h-3.5" />
                                    <span>{rec.estado}</span>
                                  </span>
                                  {rec.motivoJustificacion && (
                                    <p className="text-[11px] text-slate-600 dark:text-slate-300">
                                      {rec.numeroJustificante && (
                                        <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400 mr-1">
                                          [{rec.numeroJustificante}]
                                        </span>
                                      )}
                                      {rec.motivoJustificacion}
                                    </p>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            {studentResumenesHistoricos.length > 0 && (
              <div className="bg-white dark:bg-[#121212] rounded-3xl border border-slate-200 dark:border-[#27272A] shadow-xs overflow-hidden">
                <div className="p-4 bg-slate-50/80 dark:bg-[#181818] border-b border-slate-200 dark:border-[#27272A] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400">
                      <Archive className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5]">
                        Historial Compactado de Períodos Cerrados
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Resúmenes consolidados de años o lapsos cerrados oficialmente
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 whitespace-nowrap self-start sm:self-auto">
                    {studentResumenesHistoricos.length}{' '}
                    {studentResumenesHistoricos.length === 1 ? 'período' : 'períodos'}
                  </span>
                </div>

                <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                  {studentResumenesHistoricos.map((resumen) => {
                    const justifTotal = resumen.justificados + resumen.reposoMedico;
                    const isHighlighted =
                      selectedLapsoId > 0 && resumen.lapsoId === selectedLapsoId;
                    return (
                      <div
                        key={resumen.idResumen}
                        className={`p-4 rounded-2xl border space-y-3 transition-colors ${
                          isHighlighted
                            ? 'bg-indigo-50/60 dark:bg-indigo-950/30 border-indigo-300 dark:border-indigo-700'
                            : 'bg-slate-50/70 dark:bg-[#181818] border-slate-200/80 dark:border-[#27272A]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900 dark:text-[#F4F4F5] truncate">
                              {resumen.lapsoNombre || 'Consolidado del período'}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              Año Lectivo {resumen.anioLectivo}
                              {resumen.nombreNivel ? ` • ${resumen.nombreNivel}` : ''}
                            </p>
                          </div>
                          <span className="px-2.5 py-1 rounded-full text-xs font-black bg-indigo-100 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0">
                            {resumen.porcentajeAsistencia.toFixed(1)}%
                          </span>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-center text-[11px]">
                          <div className="bg-white dark:bg-[#121212] rounded-xl py-1.5 px-1 border border-slate-200/70 dark:border-[#27272A]">
                            <div className="font-black text-slate-800 dark:text-[#F4F4F5] tabular-nums">
                              {resumen.totalRegistros}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-zinc-400">Total</div>
                          </div>
                          <div className="bg-white dark:bg-[#121212] rounded-xl py-1.5 px-1 border border-slate-200/70 dark:border-[#27272A]">
                            <div className="font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                              {resumen.presentes}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-zinc-400">Pres.</div>
                          </div>
                          <div className="bg-white dark:bg-[#121212] rounded-xl py-1.5 px-1 border border-slate-200/70 dark:border-[#27272A]">
                            <div className="font-black text-amber-600 dark:text-amber-400 tabular-nums">
                              {resumen.tardes}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-zinc-400">Tarde</div>
                          </div>
                          <div className="bg-white dark:bg-[#121212] rounded-xl py-1.5 px-1 border border-slate-200/70 dark:border-[#27272A]">
                            <div className="font-black text-rose-600 dark:text-rose-400 tabular-nums">
                              {resumen.ausentes}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-zinc-400">Aus.</div>
                          </div>
                          <div className="col-span-2 sm:col-span-1 bg-white dark:bg-[#121212] rounded-xl py-1.5 px-1 border border-slate-200/70 dark:border-[#27272A]">
                            <div className="font-black text-violet-600 dark:text-violet-400 tabular-nums">
                              {justifTotal}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-zinc-400">Justif.</div>
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-400 dark:text-slate-500">
                          Compactado el {formatDateCaracas(resumen.fechaCompactacion)}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            </div>
          )}

          {/* Tab 2: Detailed Weekly Class Schedule */}
          {activeTab === 'horario' && (
            <div className="bg-white dark:bg-[#121212] rounded-2xl sm:rounded-3xl border border-slate-200 dark:border-[#27272A] shadow-xs overflow-hidden">
              <div className="px-3.5 py-2.5 sm:px-4 sm:py-3 bg-slate-50/80 dark:bg-[#181818] border-b border-slate-200 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-sm text-slate-900 dark:text-[#F4F4F5] leading-tight">
                    Horario Escolar Semanal
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                      {currentStudent.nombreNivel}
                      {currentStudent.nombreSeccion ? ` · Sección ${currentStudent.nombreSeccion}` : ''}
                    </span>
                    <span className="hidden sm:inline"> · Asignaturas, docentes, entrada, recesos y salida</span>
                  </p>
                </div>
                <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 tabular-nums">
                  {studentHorarios.length} {studentHorarios.length === 1 ? 'bloque' : 'bloques'} semanales
                </span>
              </div>

              {(studentEntradas.length > 0 || recesos.some((r) => r.activo !== false) || studentSalidas.length > 0) && (
                <div className="px-3.5 py-1.5 sm:px-4 bg-slate-50/50 dark:bg-[#141416] border-b border-slate-200 dark:border-[#27272A] flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                  {studentEntradas.map((ent) => (
                    <div
                      key={`parent-strip-ent-${ent.idEntrada}`}
                      className="inline-flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300"
                      title={ent.descripcion || ent.nombre}
                    >
                      <LogIn className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="font-semibold">{ent.nombre}:</span>
                      <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {ent.horaEntrada.slice(0, 5)}
                      </span>
                    </div>
                  ))}

                  {recesos
                    .filter((r) => r.activo !== false)
                    .map((rec) => (
                      <div
                        key={`parent-strip-rec-${rec.idReceso}`}
                        className="inline-flex items-center gap-1.5 text-amber-800 dark:text-amber-300"
                        title={rec.descripcion || rec.nombre}
                      >
                        <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                        <span className="font-semibold">{rec.nombre}:</span>
                        <span className="font-mono tabular-nums text-amber-700 dark:text-amber-400">
                          {rec.horaInicio.slice(0, 5)}-{rec.horaFin.slice(0, 5)}
                        </span>
                      </div>
                    ))}

                  {studentSalidas.map((sal) => (
                    <div
                      key={`parent-strip-sal-${sal.idSalida}`}
                      className="inline-flex items-center gap-1.5 text-sky-800 dark:text-sky-300"
                      title={sal.descripcion || sal.nombre}
                    >
                      <DoorOpen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span className="font-semibold">{sal.nombre}:</span>
                      <span className="font-mono tabular-nums text-sky-700 dark:text-sky-400">
                        {sal.horaSalida.slice(0, 5)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {currentStudent.estadoAcademico === 'EGRESADO' ||
              currentStudent.estadoAcademico === 'RETIRADO' ? (
                <div className="p-8 text-center text-slate-500 dark:text-slate-400">
                  <Clock className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                    Estudiante {currentStudent.estadoAcademico === 'EGRESADO' ? 'Egresado' : 'Retirado'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    El horario semanal activo aplica únicamente para estudiantes inscritos en el período académico vigente.
                  </p>
                </div>
              ) : studentHorarios.length === 0 ? (
                <div className="p-8 text-center text-slate-500 dark:text-slate-400">
                  <Clock className="w-8 h-8 text-slate-400 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">Sin horario asignado</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    La coordinación aún no ha publicado el cronograma de clases para esta sección.
                  </p>
                </div>
              ) : (
                <div className="p-2.5 sm:p-3 lg:p-4">
                  {/* Mobile & Small Tablet Day Selector (< md) */}
                  <div className="md:hidden space-y-2.5">
                    <div className="grid grid-cols-5 gap-1 p-1 bg-slate-100 dark:bg-[#181818] rounded-xl border border-slate-200 dark:border-[#27272A]">
                      {DIAS_SEMANA.map((dia) => {
                        const isSelected = selectedScheduleDay === dia;
                        const isToday = dia === todayDayName;
                        const dayCount = studentHorarios.filter((h) => h.diaSemana === dia).length;
                        return (
                          <button
                            key={`mob-tab-${dia}`}
                            type="button"
                            onClick={() => setSelectedScheduleDay(dia)}
                            className={`min-h-[44px] py-1.5 px-1 rounded-lg text-xs font-bold transition-all text-center flex flex-col items-center justify-center leading-tight cursor-pointer ${
                              isSelected
                                ? 'bg-white dark:bg-[#27272A] text-emerald-700 dark:text-emerald-300 shadow-xs border border-slate-200/80 dark:border-[#3F3F46]'
                                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                            }`}
                          >
                            <span className="truncate">{dia.slice(0, 3)}</span>
                            <span className="text-[10px] font-normal tabular-nums text-slate-500 dark:text-zinc-400">
                              {dayCount}
                              {isToday ? ' · Hoy' : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {(() => {
                      const dia = selectedScheduleDay;
                      const dayClasses = studentHorarios
                        .filter((h) => h.diaSemana === dia)
                        .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                      const activeRecesos = recesos
                        .filter((r) => r.activo !== false)
                        .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                      const isToday = dia === todayDayName;

                      const timelineItems: Array<
                        | { kind: 'class'; sortTime: string; clase: Horario }
                        | { kind: 'recess'; sortTime: string; rec: RecesoInstitucional }
                      > = [
                        ...dayClasses.map((clase) => ({
                          kind: 'class' as const,
                          sortTime: clase.horaInicio.slice(0, 5),
                          clase,
                        })),
                        ...(dayClasses.length > 0
                          ? activeRecesos.map((rec) => ({
                              kind: 'recess' as const,
                              sortTime: rec.horaInicio.slice(0, 5),
                              rec,
                            }))
                          : []),
                      ].sort((a, b) => {
                        const cmp = a.sortTime.localeCompare(b.sortTime);
                        if (cmp !== 0) return cmp;
                        return a.kind === 'recess' && b.kind === 'class' ? -1 : a.kind === 'class' && b.kind === 'recess' ? 1 : 0;
                      });

                      return (
                        <div className="bg-slate-50/70 dark:bg-[#181818] rounded-2xl border border-slate-200 dark:border-[#27272A] overflow-hidden flex flex-col">
                          <div className="bg-slate-100/90 dark:bg-[#202024] px-3 py-1.5 flex items-center justify-between border-b border-slate-200 dark:border-[#27272A]">
                            <div className="flex items-center gap-2">
                              <span className="font-extrabold text-xs uppercase tracking-wider text-slate-800 dark:text-[#F4F4F5]">
                                {dia}
                              </span>
                              <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 tabular-nums">
                                {dayClasses.length} {dayClasses.length === 1 ? 'clase' : 'clases'}
                              </span>
                            </div>
                            {isToday && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-600 text-white">
                                Hoy
                              </span>
                            )}
                          </div>

                          <div className="divide-y divide-slate-200/70 dark:divide-[#27272A]/80 sm:divide-y-0 sm:grid sm:grid-cols-2 sm:gap-2 sm:p-2.5">
                            {dayClasses.length > 0 &&
                              studentEntradas.map((ent) => (
                                <div
                                  key={`mob-parent-ent-${dia}-${ent.idEntrada}`}
                                  className="sm:col-span-2 py-1 px-3 bg-emerald-50/85 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 sm:rounded-lg sm:border sm:border-dashed sm:border-emerald-300/80 sm:dark:border-emerald-800/70 text-[11px] font-semibold flex items-center justify-between gap-2"
                                  title={ent.descripcion || ent.nombre}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <LogIn className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    <span className="truncate">{ent.nombre}</span>
                                  </div>
                                  <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                                    {ent.horaEntrada.slice(0, 5)}
                                  </span>
                                </div>
                              ))}

                            {dayClasses.length === 0 ? (
                              <p className="sm:col-span-2 text-xs text-slate-500 dark:text-zinc-400 text-center py-6">
                                Sin clases programadas para este día
                              </p>
                            ) : (
                              timelineItems.map((item) => {
                                if (item.kind === 'recess') {
                                  return (
                                    <div
                                      key={`mob-rec-${dia}-${item.rec.idReceso}`}
                                      className="sm:col-span-2 py-1 px-3 bg-amber-50/85 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 sm:rounded-lg sm:border sm:border-dashed sm:border-amber-300/80 sm:dark:border-amber-800/70 text-[11px] font-semibold flex items-center justify-between gap-2"
                                      title={item.rec.descripcion || item.rec.nombre}
                                    >
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                        <span className="truncate">{item.rec.nombre}</span>
                                      </div>
                                      <span className="font-mono tabular-nums text-amber-700 dark:text-amber-400 shrink-0">
                                        {item.rec.horaInicio.slice(0, 5)}-{item.rec.horaFin.slice(0, 5)}
                                      </span>
                                    </div>
                                  );
                                }

                                const isExpanded = expandedParentHorarioId === item.clase.idHorario;
                                return (
                                  <div
                                    key={`mob-parent-clase-${item.clase.idHorario}`}
                                    className="bg-white dark:bg-[#121212] sm:rounded-xl sm:border sm:border-slate-200 sm:dark:border-[#27272A] overflow-hidden"
                                  >
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedParentHorarioId((prev) =>
                                          prev === item.clase.idHorario ? null : item.clase.idHorario
                                        )
                                      }
                                      aria-expanded={isExpanded}
                                      className="w-full min-h-[46px] px-3 py-2 flex items-center gap-2.5 text-left hover:bg-slate-50/90 dark:hover:bg-[#18181B] transition-colors cursor-pointer"
                                    >
                                      <div className="w-[46px] shrink-0 font-mono text-[11px] leading-tight tabular-nums border-r border-slate-200/80 dark:border-[#27272A] pr-2">
                                        <div className="font-bold text-indigo-700 dark:text-indigo-400">
                                          {item.clase.horaInicio.slice(0, 5)}
                                        </div>
                                        <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                                          {item.clase.horaFin.slice(0, 5)}
                                        </div>
                                      </div>

                                      <div className="flex-1 min-w-0">
                                        <p
                                          className={`font-bold text-[13px] text-slate-900 dark:text-[#F4F4F5] leading-snug ${
                                            isExpanded ? '' : 'truncate'
                                          }`}
                                        >
                                          {item.clase.nombreMateria}
                                        </p>
                                        {item.clase.nombreDocente && (
                                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                                            {item.clase.nombreDocente}
                                          </p>
                                        )}
                                      </div>

                                      <ChevronRight
                                        className={`w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0 transition-transform ${
                                          isExpanded ? 'rotate-90 text-indigo-600 dark:text-indigo-400' : ''
                                        }`}
                                      />
                                    </button>

                                    {isExpanded && (
                                      <div className="px-3 pb-2.5 pt-1.5 bg-slate-50/70 dark:bg-[#161618] border-t border-slate-100 dark:border-[#27272A] text-[11px] text-slate-600 dark:text-zinc-300 space-y-1">
                                        <div className="flex items-center gap-1.5">
                                          <Clock className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />
                                          <span className="font-mono font-semibold tabular-nums">
                                            {item.clase.horaInicio.slice(0, 5)} - {item.clase.horaFin.slice(0, 5)}
                                          </span>
                                          <span className="text-slate-400 dark:text-zinc-500">·</span>
                                          <span>{item.clase.diaSemana}</span>
                                        </div>
                                        {item.clase.nombreDocente && (
                                          <div className="flex items-center gap-1.5">
                                            <User className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 shrink-0" />
                                            <span>Docente: {item.clase.nombreDocente}</span>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })
                            )}

                            {dayClasses.length > 0 &&
                              studentSalidas.map((sal) => (
                                <div
                                  key={`mob-parent-sal-${dia}-${sal.idSalida}`}
                                  className="sm:col-span-2 py-1 px-3 bg-sky-50/85 dark:bg-sky-950/30 text-sky-800 dark:text-sky-300 sm:rounded-lg sm:border sm:border-dashed sm:border-sky-300/80 sm:dark:border-sky-800/70 text-[11px] font-semibold flex items-center justify-between gap-2"
                                  title={sal.descripcion || sal.nombre}
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <DoorOpen className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                                    <span className="truncate">{sal.nombre}</span>
                                  </div>
                                  <span className="font-mono tabular-nums text-sky-700 dark:text-sky-400 shrink-0">
                                    {sal.horaSalida.slice(0, 5)}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Tablet & Desktop 5-Column Compact Grid (>= md) */}
                  <div className="hidden md:grid md:grid-cols-5 gap-2 lg:gap-3">
                    {DIAS_SEMANA.map((dia) => {
                      const dayClasses = studentHorarios
                        .filter((h) => h.diaSemana === dia)
                        .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                      const activeRecesos = recesos
                        .filter((r) => r.activo !== false)
                        .sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
                      const isToday = dia === todayDayName;

                      const timelineItems: Array<
                        | { kind: 'class'; sortTime: string; clase: Horario }
                        | { kind: 'recess'; sortTime: string; rec: RecesoInstitucional }
                      > = [
                        ...dayClasses.map((clase) => ({
                          kind: 'class' as const,
                          sortTime: clase.horaInicio.slice(0, 5),
                          clase,
                        })),
                        ...(dayClasses.length > 0
                          ? activeRecesos.map((rec) => ({
                              kind: 'recess' as const,
                              sortTime: rec.horaInicio.slice(0, 5),
                              rec,
                            }))
                          : []),
                      ].sort((a, b) => {
                        const cmp = a.sortTime.localeCompare(b.sortTime);
                        if (cmp !== 0) return cmp;
                        return a.kind === 'recess' && b.kind === 'class' ? -1 : a.kind === 'class' && b.kind === 'recess' ? 1 : 0;
                      });

                      return (
                        <div
                          key={dia}
                          className={`bg-slate-50/70 dark:bg-[#181818] rounded-2xl border overflow-hidden flex flex-col ${
                            isToday
                              ? 'border-emerald-300 dark:border-emerald-800 ring-1 ring-emerald-200 dark:ring-emerald-900/40'
                              : 'border-slate-200 dark:border-[#27272A]'
                          }`}
                        >
                          <div className="bg-slate-200/80 dark:bg-[#202024] px-2 py-1.5 flex items-center justify-center gap-1.5 border-b border-slate-200 dark:border-[#27272A]">
                            <span className="font-extrabold text-[11px] lg:text-xs uppercase tracking-wider text-slate-800 dark:text-[#F4F4F5]">
                              {dia}
                            </span>
                            {isToday && (
                              <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-emerald-600 text-white leading-none">
                                Hoy
                              </span>
                            )}
                          </div>

                          <div className="p-1.5 lg:p-2 space-y-1.5 flex-1">
                            {dayClasses.length > 0 &&
                              studentEntradas.map((ent) => (
                                <div
                                  key={`parent-ent-${dia}-${ent.idEntrada}`}
                                  className="py-1 px-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/35 text-emerald-900 dark:text-emerald-200 border border-dashed border-emerald-300 dark:border-emerald-800/70 text-[10px] font-semibold flex items-center justify-between gap-1"
                                  title={`${ent.nombre} (${ent.horaEntrada.slice(0, 5)})`}
                                >
                                  <span className="flex items-center gap-1 min-w-0">
                                    <LogIn className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    <span className="truncate">{ent.nombre}</span>
                                  </span>
                                  <span className="font-mono text-[9px] lg:text-[10px] tabular-nums text-emerald-700 dark:text-emerald-400 shrink-0">
                                    {ent.horaEntrada.slice(0, 5)}
                                  </span>
                                </div>
                              ))}

                            {dayClasses.length === 0 ? (
                              <p className="text-[11px] text-slate-500 dark:text-zinc-400 text-center py-5">
                                Sin clases
                              </p>
                            ) : (
                              timelineItems.map((item) => {
                                if (item.kind === 'recess') {
                                  return (
                                    <div
                                      key={`rec-${dia}-${item.rec.idReceso}`}
                                      className="py-1 px-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/35 text-amber-900 dark:text-amber-200 border border-dashed border-amber-300 dark:border-amber-800/70 text-[10px] font-semibold flex items-center justify-between gap-1"
                                      title={`${item.rec.nombre} (${item.rec.horaInicio.slice(0, 5)} - ${item.rec.horaFin.slice(0, 5)})`}
                                    >
                                      <span className="flex items-center gap-1 min-w-0">
                                        <Coffee className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                                        <span className="truncate">{item.rec.nombre}</span>
                                      </span>
                                      <span className="font-mono text-[9px] lg:text-[10px] tabular-nums text-amber-700 dark:text-amber-400 shrink-0">
                                        {item.rec.horaInicio.slice(0, 5)}-{item.rec.horaFin.slice(0, 5)}
                                      </span>
                                    </div>
                                  );
                                }

                                const isExpanded = expandedParentHorarioId === item.clase.idHorario;
                                return (
                                  <button
                                    key={`parent-clase-${item.clase.idHorario}`}
                                    type="button"
                                    onClick={() =>
                                      setExpandedParentHorarioId((prev) =>
                                        prev === item.clase.idHorario ? null : item.clase.idHorario
                                      )
                                    }
                                    aria-expanded={isExpanded}
                                    title={`${item.clase.nombreMateria} · ${item.clase.horaInicio.slice(0, 5)}-${item.clase.horaFin.slice(0, 5)}${
                                      item.clase.nombreDocente ? ` · ${item.clase.nombreDocente}` : ''
                                    }`}
                                    className="w-full text-left bg-white dark:bg-[#121212] p-2 lg:p-2.5 rounded-xl border border-slate-200 dark:border-[#27272A] hover:border-indigo-300 dark:hover:border-indigo-700 shadow-2xs transition-colors cursor-pointer"
                                  >
                                    <div className="flex items-center justify-between gap-1 text-[10px] font-mono font-bold tabular-nums text-indigo-700 dark:text-indigo-400">
                                      <span>
                                        {item.clase.horaInicio.slice(0, 5)} - {item.clase.horaFin.slice(0, 5)}
                                      </span>
                                    </div>
                                    <p
                                      className={`font-bold text-[11px] lg:text-xs text-slate-900 dark:text-[#F4F4F5] leading-tight mt-0.5 ${
                                        isExpanded ? '' : 'line-clamp-2'
                                      }`}
                                    >
                                      {item.clase.nombreMateria}
                                    </p>
                                    {item.clase.nombreDocente && (
                                      <p
                                        className={`text-[10px] text-slate-500 dark:text-zinc-400 mt-0.5 flex items-center gap-1 ${
                                          isExpanded ? '' : 'truncate'
                                        }`}
                                      >
                                        <User className="w-2.5 h-2.5 text-slate-400 dark:text-zinc-500 shrink-0" />
                                        <span className={isExpanded ? 'leading-snug' : 'truncate'}>
                                          {item.clase.nombreDocente}
                                        </span>
                                      </p>
                                    )}
                                  </button>
                                );
                              })
                            )}

                            {dayClasses.length > 0 &&
                              studentSalidas.map((sal) => (
                                <div
                                  key={`parent-sal-${dia}-${sal.idSalida}`}
                                  className="py-1 px-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/35 text-sky-900 dark:text-sky-200 border border-dashed border-sky-300 dark:border-sky-800/70 text-[10px] font-semibold flex items-center justify-between gap-1"
                                  title={`${sal.nombre} (${sal.horaSalida.slice(0, 5)})`}
                                >
                                  <span className="flex items-center gap-1 min-w-0">
                                    <DoorOpen className="w-3 h-3 text-sky-600 dark:text-sky-400 shrink-0" />
                                    <span className="truncate">{sal.nombre}</span>
                                  </span>
                                  <span className="font-mono text-[9px] lg:text-[10px] tabular-nums text-sky-700 dark:text-sky-400 shrink-0">
                                    {sal.horaSalida.slice(0, 5)}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="p-8 text-center text-slate-500 dark:text-slate-400 bg-white dark:bg-[#121212] rounded-3xl border border-slate-200 dark:border-[#27272A]">
          <GraduationCap className="w-10 h-10 text-slate-400 mx-auto mb-2" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">No tiene estudiantes asociados a su cuenta</p>
        </div>
      )}

      {/* Edit Profile Modal */}
      {profileModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!savingProfile) setProfileModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="parent-profile-modal-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto border border-slate-200 dark:border-[#27272A] shadow-2xl animate-in fade-in duration-200"
          >
            <div className="p-5 border-b border-slate-200 dark:border-[#27272A] flex items-center justify-between bg-slate-50/80 dark:bg-[#181818]">
              <div className="flex items-center space-x-2">
                <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Edit2 className="w-4 h-4" />
                </div>
                <h3 id="parent-profile-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                  Editar Perfil y Seguridad
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                aria-label="Cerrar ventana"
                className="p-1.5 rounded-lg text-slate-500 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProfile} className="p-5 space-y-4">
              {profileMessage && (
                <div
                  className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 ${
                    profileMessage.type === 'success'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                      : 'bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-900'
                  }`}
                >
                  {profileMessage.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
                  )}
                  <span>{profileMessage.text}</span>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Teléfono de Contacto (Móvil)
                  </label>
                  <span
                    className={`text-[10px] font-medium ${
                      extractPhoneDigits(profileForm.telefono).length > MAX_PHONE_DIGITS
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    Máx. {MAX_PHONE_DIGITS} dígitos ({extractPhoneDigits(profileForm.telefono).length}/{MAX_PHONE_DIGITS})
                  </span>
                </div>
                <input
                  type="tel"
                  inputMode="numeric"
                  placeholder="Ej: 04141234567"
                  value={profileForm.telefono}
                  onChange={(e) => {
                    const sanitized = sanitizePhoneDigitsInput(e.target.value);
                    setProfileForm({ ...profileForm, telefono: sanitized.value });
                    if (sanitized.truncated) {
                      setProfilePhoneError('El número de teléfono debe tener máximo 11 dígitos.');
                    } else if (sanitized.hadInvalidChars) {
                      setProfilePhoneError('Solo se permiten dígitos numéricos (máximo 11 dígitos).');
                    } else if (profilePhoneError) {
                      setProfilePhoneError('');
                    }
                  }}
                  className={`w-full bg-slate-50 dark:bg-[#181818] border rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 ${
                    profilePhoneError
                      ? 'border-rose-400 bg-rose-50 text-rose-900 dark:bg-rose-950/40 dark:text-rose-200 focus:ring-rose-500'
                      : 'border-slate-200 dark:border-[#27272A] text-slate-900 dark:text-[#F4F4F5] focus:ring-indigo-500'
                  }`}
                />
                {profilePhoneError && (
                  <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1 font-semibold">
                    {profilePhoneError}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Correo Registrado
                  </label>
                  <input
                    type="email"
                    disabled
                    value={profileForm.email}
                    className="w-full bg-slate-100 dark:bg-[#181818]/70 border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Usuario de Acceso
                  </label>
                  <input
                    type="text"
                    disabled
                    value={profileForm.usuario || 'Cédula o Correo'}
                    className="w-full bg-slate-100 dark:bg-[#181818]/70 border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-xs font-mono text-slate-500 dark:text-slate-400 cursor-not-allowed"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-400 dark:text-slate-500 -mt-2">
                Para modificar su usuario o correo principal, solicítelo al Coordinador o Director del plantel.
              </p>

              <div className="pt-3 border-t border-slate-100 dark:border-[#27272A] space-y-3">
                <p className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Cambiar Contraseña (Opcional)</span>
                </p>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Contraseña Actual
                  </label>
                  <input
                    type="password"
                    autoComplete="current-password"
                    placeholder="Solo si desea cambiar su clave"
                    value={profileForm.currentPassword}
                    onChange={(e) => setProfileForm({ ...profileForm, currentPassword: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Nueva Contraseña
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      placeholder="Mín. 6 caracteres"
                      value={profileForm.newPassword}
                      onChange={(e) => setProfileForm({ ...profileForm, newPassword: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      Confirmar Nueva
                    </label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      placeholder="Repita la contraseña"
                      value={profileForm.confirmPassword}
                      onChange={(e) => setProfileForm({ ...profileForm, confirmPassword: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-[#F4F4F5] focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setProfileModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-[#181818] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors shadow-sm disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
                >
                  <Save className="w-4 h-4" />
                  <span>{savingProfile ? 'Guardando...' : 'Guardar Cambios'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Notification Inbox Modal */}
      {inboxOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setInboxOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="parent-inbox-modal-title"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-[#121212] rounded-3xl max-w-2xl w-full max-h-[88vh] flex flex-col border border-slate-200 dark:border-[#27272A] shadow-2xl overflow-hidden"
          >
            <div className="p-5 border-b border-slate-200 dark:border-[#27272A] bg-slate-50/90 dark:bg-[#181818] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-200 dark:border-indigo-800 shrink-0">
                  <Inbox className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="parent-inbox-modal-title" className="font-bold text-base text-slate-900 dark:text-[#F4F4F5]">
                    Bandeja de Notificaciones
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Últimas 10 alertas guardadas incluso cuando el dispositivo estuvo apagado o sin conexión
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInboxOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-[#27272A] cursor-pointer"
                aria-label="Cerrar bandeja"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-3 border-b border-slate-200 dark:border-[#27272A] flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-[#121212]">
              <div className="inline-flex rounded-xl bg-slate-100 dark:bg-[#181818] p-1 border border-slate-200 dark:border-[#27272A]">
                <button
                  type="button"
                  onClick={() => setInboxFilter('all')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                    inboxFilter === 'all'
                      ? 'bg-white dark:bg-[#27272A] text-slate-900 dark:text-[#F4F4F5] shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Todas ({notifications.length})
                </button>
                <button
                  type="button"
                  onClick={() => setInboxFilter('unread')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                    inboxFilter === 'unread'
                      ? 'bg-white dark:bg-[#27272A] text-indigo-700 dark:text-indigo-300 shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  No leídas ({unreadNotificationsCount})
                </button>
              </div>

              {unreadNotificationsCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllNotificationsRead}
                  disabled={markingAllRead}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800 cursor-pointer disabled:opacity-50"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{markingAllRead ? 'Marcando...' : 'Marcar todas como leídas'}</span>
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {inboxError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{inboxError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInboxError(null)}
                    className="p-0.5 hover:opacity-75 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {(() => {
                const visibleNotifications =
                  inboxFilter === 'unread'
                    ? notifications.filter((n) => !n.leida)
                    : notifications;

                if (visibleNotifications.length === 0) {
                  return (
                    <div className="py-12 text-center text-slate-500 dark:text-slate-400">
                      <Bell className="w-9 h-9 mx-auto mb-2 opacity-40" />
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                        {inboxFilter === 'unread'
                          ? 'No tienes notificaciones pendientes por leer'
                          : 'Aún no hay notificaciones registradas'}
                      </p>
                      <p className="text-xs mt-1">
                        Aquí aparecerán los registros de asistencia, justificaciones, horas libres, entradas, recesos y horas de salida.
                      </p>
                    </div>
                  );
                }

                return visibleNotifications.map((notif) => {
                  let iconBox =
                    'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800';
                  let IconComp = CheckCircle2;

                  if (notif.tipo === 'entrada') {
                    iconBox =
                      'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800';
                    IconComp = LogIn;
                  } else if (notif.tipo === 'hora_libre') {
                    iconBox =
                      'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800';
                    IconComp = AlertTriangle;
                  } else if (notif.tipo === 'receso') {
                    iconBox =
                      'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800';
                    IconComp = Coffee;
                  } else if (notif.tipo === 'salida') {
                    iconBox =
                      'bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400 border-sky-200 dark:border-sky-800';
                    IconComp = DoorOpen;
                  } else if (notif.tipo === 'justificacion') {
                    iconBox =
                      'bg-violet-50 dark:bg-violet-950/50 text-violet-600 dark:text-violet-400 border-violet-200 dark:border-violet-800';
                    IconComp = HelpCircle;
                  } else if (notif.metadata?.estado === 'Ausente') {
                    iconBox =
                      'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800';
                    IconComp = XCircle;
                  } else if (notif.metadata?.estado === 'Tarde') {
                    iconBox =
                      'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800';
                    IconComp = Clock;
                  }

                  return (
                    <button
                      type="button"
                      key={notif.idNotificacion}
                      onClick={() => void handleMarkNotificationRead(notif)}
                      className={`w-full text-left p-3.5 rounded-2xl border transition-all flex items-start gap-3 ${
                        notif.leida
                          ? 'bg-white dark:bg-[#181818]/70 border-slate-200 dark:border-[#27272A]'
                          : 'bg-indigo-50/50 dark:bg-indigo-950/25 border-indigo-200 dark:border-indigo-800/70 cursor-pointer hover:bg-indigo-50 dark:hover:bg-indigo-950/40'
                      }`}
                    >
                      <div
                        className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${iconBox}`}
                      >
                        <IconComp className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <h4 className="text-xs font-bold text-slate-900 dark:text-[#F4F4F5] leading-snug">
                              {notif.titulo}
                            </h4>
                            {notif.tipo === 'hora_libre' && (
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                Hora Libre
                              </span>
                            )}
                          </div>
                          {!notif.leida && (
                            <span
                              className="w-2.5 h-2.5 rounded-full bg-indigo-600 dark:bg-indigo-400 shrink-0 mt-1"
                              title="Sin leer (clic para marcar como leída)"
                            />
                          )}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                          {notif.mensaje}
                        </p>
                        <div
                          className="flex flex-wrap items-center gap-2 mt-2 text-[11px] text-slate-500 dark:text-slate-400"
                          title={notif.createdAt ? `Registrada (Venezuela): ${formatDateTimeCaracas(notif.createdAt)}` : undefined}
                        >
                          {(notif.fechaEvento || notif.createdAt) && (
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3 h-3" />
                              {notif.fechaEvento ? formatDateEs(notif.fechaEvento) : formatDateCaracas(notif.createdAt)}
                            </span>
                          )}
                          {(notif.horaEvento || notif.createdAt) && (
                            <span className="font-mono font-semibold text-slate-600 dark:text-slate-300">
                              • {notif.horaEvento
                                ? formatSchoolWallTime12h(notif.horaEvento)
                                : formatTime12hCaracas(notif.createdAt)}
                            </span>
                          )}
                          {notif.metadata?.alcance && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#27272A] text-[10px] font-semibold">
                              {notif.metadata.alcance}
                            </span>
                          )}
                          {!notif.leida && (
                            <span className="ml-auto text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                              Toca para marcar leída
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
