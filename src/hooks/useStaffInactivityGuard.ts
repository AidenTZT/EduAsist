import { useCallback, useEffect, useRef, useState } from 'react';
import { sendStaffHeartbeat } from '../lib/api.ts';

export const STAFF_LAST_ACTIVITY_KEY = 'eduasist_staff_last_activity';
export const STAFF_IDLE_LOGOUT_EVENT_KEY = 'eduasist_staff_idle_logout_at';

const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_WARNING_WINDOW_MS = 60 * 1000;
const ACTIVITY_THROTTLE_MS = 2000;

export function clearStaffActivityStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(STAFF_LAST_ACTIVITY_KEY);
    }
  } catch {
    // Ignorar en entornos con storage restringido
  }
}

function readStoredActivityTimestamp(): number | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STAFF_LAST_ACTIVITY_KEY);
      if (!raw) return null;
      const parsed = Number(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
  } catch {
    // Ignorar en entornos con storage restringido
  }
  return null;
}

function writeStoredActivityTimestamp(timestamp: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STAFF_LAST_ACTIVITY_KEY, String(timestamp));
      window.localStorage.removeItem(STAFF_IDLE_LOGOUT_EVENT_KEY);
    }
  } catch {
    // Ignorar en entornos con storage restringido
  }
}

function broadcastIdleLogout(timestamp: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STAFF_IDLE_LOGOUT_EVENT_KEY, String(timestamp));
      window.localStorage.removeItem(STAFF_LAST_ACTIVITY_KEY);
    }
  } catch {
    // Ignorar en entornos con storage restringido
  }
}

export interface UseStaffInactivityGuardOptions {
  enabled: boolean;
  idleTimeoutMs?: number;
  onIdleLogout: (options?: { fromOtherTab?: boolean }) => Promise<void> | void;
  onManualLogout: () => Promise<void> | void;
}

export interface StaffInactivityGuardState {
  warningOpen: boolean;
  remainingSeconds: number;
  extendingSession: boolean;
  extendError: string | null;
  handleContinueSession: () => Promise<void>;
  handleLogoutNow: () => Promise<void>;
}

export function useStaffInactivityGuard({
  enabled,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  onIdleLogout,
  onManualLogout,
}: UseStaffInactivityGuardOptions): StaffInactivityGuardState {
  const effectiveIdleTimeoutMs =
    Number.isFinite(idleTimeoutMs) && idleTimeoutMs >= 30_000
      ? idleTimeoutMs
      : DEFAULT_IDLE_TIMEOUT_MS;

  const warningWindowMs =
    effectiveIdleTimeoutMs >= 4 * 60 * 1000
      ? DEFAULT_WARNING_WINDOW_MS
      : Math.max(10_000, Math.floor(effectiveIdleTimeoutMs * 0.25));

  const [warningOpen, setWarningOpen] = useState<boolean>(false);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(
    Math.ceil(warningWindowMs / 1000)
  );
  const [extendingSession, setExtendingSession] = useState<boolean>(false);
  const [extendError, setExtendError] = useState<string | null>(null);

  const warningOpenRef = useRef<boolean>(false);
  const lastActivityRef = useRef<number>(Date.now());
  const lastThrottleWriteRef = useRef<number>(0);
  const loggingOutRef = useRef<boolean>(false);
  const onIdleLogoutRef = useRef(onIdleLogout);
  const onManualLogoutRef = useRef(onManualLogout);

  useEffect(() => {
    onIdleLogoutRef.current = onIdleLogout;
  }, [onIdleLogout]);

  useEffect(() => {
    onManualLogoutRef.current = onManualLogout;
  }, [onManualLogout]);

  useEffect(() => {
    warningOpenRef.current = warningOpen;
  }, [warningOpen]);

  const executeIdleLogout = useCallback(async (fromOtherTab: boolean = false) => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    warningOpenRef.current = false;
    setWarningOpen(false);
    setExtendError(null);
    if (!fromOtherTab) {
      broadcastIdleLogout(Date.now());
    } else {
      clearStaffActivityStorage();
    }
    try {
      await onIdleLogoutRef.current({ fromOtherTab });
    } finally {
      loggingOutRef.current = false;
    }
  }, []);

  const evaluateInactivity = useCallback(() => {
    if (!enabled || loggingOutRef.current) return;

    const storedTs = readStoredActivityTimestamp();
    if (storedTs && storedTs > lastActivityRef.current) {
      lastActivityRef.current = storedTs;
    }

    const now = Date.now();
    const elapsed = Math.max(0, now - lastActivityRef.current);
    const remainingMs = Math.max(0, effectiveIdleTimeoutMs - elapsed);

    if (remainingMs <= 0) {
      void executeIdleLogout(false);
      return;
    }

    if (remainingMs <= warningWindowMs) {
      if (!warningOpenRef.current) {
        warningOpenRef.current = true;
        setExtendError(null);
      }
      setWarningOpen(true);
      setRemainingSeconds(Math.max(1, Math.ceil(remainingMs / 1000)));
    } else if (warningOpenRef.current) {
      warningOpenRef.current = false;
      setWarningOpen(false);
      setExtendError(null);
    }
  }, [enabled, effectiveIdleTimeoutMs, warningWindowMs, executeIdleLogout]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      warningOpenRef.current = false;
      setWarningOpen(false);
      setExtendError(null);
      loggingOutRef.current = false;
      return;
    }

    const now = Date.now();
    loggingOutRef.current = false;
    lastActivityRef.current = now;
    lastThrottleWriteRef.current = now;
    writeStoredActivityTimestamp(now);

    const recordUserActivity = () => {
      // Mientras el modal de advertencia está abierto, exigir clic explícito en "Continuar sesión"
      if (warningOpenRef.current || loggingOutRef.current) return;
      const current = Date.now();
      if (current - lastThrottleWriteRef.current < ACTIVITY_THROTTLE_MS) return;
      lastThrottleWriteRef.current = current;
      lastActivityRef.current = current;
      writeStoredActivityTimestamp(current);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        evaluateInactivity();
      }
    };

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === STAFF_IDLE_LOGOUT_EVENT_KEY && event.newValue) {
        void executeIdleLogout(true);
        return;
      }
      if (event.key === STAFF_LAST_ACTIVITY_KEY && event.newValue) {
        const externalTs = Number(event.newValue);
        if (Number.isFinite(externalTs) && externalTs > lastActivityRef.current) {
          lastActivityRef.current = externalTs;
          lastThrottleWriteRef.current = externalTs;
          evaluateInactivity();
        }
      }
    };

    const activityEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'wheel',
      'touchstart',
      'scroll',
    ];

    activityEvents.forEach((evt) => {
      window.addEventListener(evt, recordUserActivity, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('storage', handleStorageChange);

    const intervalId = window.setInterval(() => {
      evaluateInactivity();
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
      activityEvents.forEach((evt) => {
        window.removeEventListener(evt, recordUserActivity, { capture: true });
      });
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [enabled, evaluateInactivity, executeIdleLogout]);

  const handleContinueSession = useCallback(async () => {
    if (!enabled || loggingOutRef.current || extendingSession) return;
    setExtendingSession(true);
    setExtendError(null);
    try {
      await sendStaffHeartbeat();
      const now = Date.now();
      lastActivityRef.current = now;
      lastThrottleWriteRef.current = now;
      writeStoredActivityTimestamp(now);
      warningOpenRef.current = false;
      setWarningOpen(false);
    } catch (err: any) {
      if (err?.status === 401 || err?.code === 'SESSION_IDLE_TIMEOUT') {
        void executeIdleLogout(false);
        return;
      }
      setExtendError(
        err?.message || 'No se pudo confirmar la extensión de sesión. Intente nuevamente.'
      );
    } finally {
      setExtendingSession(false);
    }
  }, [enabled, extendingSession, executeIdleLogout]);

  const handleLogoutNow = useCallback(async () => {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    warningOpenRef.current = false;
    setWarningOpen(false);
    setExtendError(null);
    clearStaffActivityStorage();
    try {
      await onManualLogoutRef.current();
    } finally {
      loggingOutRef.current = false;
    }
  }, []);

  return {
    warningOpen,
    remainingSeconds,
    extendingSession,
    extendError,
    handleContinueSession,
    handleLogoutNow,
  };
}
