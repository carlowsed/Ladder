import { useCallback, useEffect, useRef, useState } from "react";

export const IDLE_ACTIVITY_STORAGE_KEY = "ladder_last_activity";
export const IDLE_WARNING_MS = 270000; // 4 minutes 30 seconds
export const IDLE_TIMEOUT_MS = 300000; // 5 minutes
export const IDLE_WARNING_SECONDS = 30;
export const IDLE_ACTIVITY_EVENTS = [
  "mousemove",
  "mousedown",
  "keydown",
  "scroll",
  "touchstart"
];

const CHECK_INTERVAL_MS = 250;

function readLastActivity() {
  try {
    const rawValue = window.localStorage.getItem(IDLE_ACTIVITY_STORAGE_KEY);
    if (!rawValue) return null;
    const timestamp = Number(rawValue);
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
  } catch {
    return null;
  }
}

function writeLastActivity(timestamp) {
  try {
    window.localStorage.setItem(IDLE_ACTIVITY_STORAGE_KEY, String(timestamp));
  } catch {
    // Storage may be unavailable (private mode or strict browser settings).
  }
}

/**
 * Signs a user out after a period of inactivity. Activity is shared across
 * open tabs through localStorage so every tab follows the same timer.
 */
export function useIdleTimeout({
  enabled = true,
  warningMs = IDLE_WARNING_MS,
  timeoutMs = IDLE_TIMEOUT_MS,
  onTimeout
} = {}) {
  const [isWarningVisible, setIsWarningVisible] = useState(false);
  const [secondsRemaining, setSecondsRemaining] = useState(IDLE_WARNING_SECONDS);
  const lastActivityRef = useRef(Date.now());
  const timeoutFiredRef = useRef(false);
  const onTimeoutRef = useRef(onTimeout);

  useEffect(() => {
    onTimeoutRef.current = onTimeout;
  }, [onTimeout]);

  const resetTimer = useCallback(() => {
    if (!enabled) return;
    const now = Date.now();
    lastActivityRef.current = now;
    timeoutFiredRef.current = false;
    writeLastActivity(now);
    setIsWarningVisible(false);
    setSecondsRemaining(IDLE_WARNING_SECONDS);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setIsWarningVisible(false);
      setSecondsRemaining(IDLE_WARNING_SECONDS);
      timeoutFiredRef.current = false;
      return undefined;
    }

    const now = Date.now();
    const storedActivity = readLastActivity();
    const canShareStoredActivity =
      storedActivity !== null &&
      storedActivity <= now &&
      now - storedActivity < timeoutMs;
    const initialActivity = canShareStoredActivity ? storedActivity : now;

    lastActivityRef.current = initialActivity;
    if (initialActivity === now) writeLastActivity(now);

    function handleActivity() {
      const timestamp = Date.now();
      lastActivityRef.current = timestamp;
      timeoutFiredRef.current = false;
      writeLastActivity(timestamp);
      setIsWarningVisible(false);
      setSecondsRemaining(IDLE_WARNING_SECONDS);
    }

    function handleStorage(event) {
      if (event.key !== IDLE_ACTIVITY_STORAGE_KEY || !event.newValue) return;
      const timestamp = Number(event.newValue);
      if (!Number.isFinite(timestamp) || timestamp <= lastActivityRef.current) return;
      lastActivityRef.current = timestamp;
      timeoutFiredRef.current = false;
      setIsWarningVisible(false);
      setSecondsRemaining(IDLE_WARNING_SECONDS);
    }

    function checkIdleTime() {
      const currentTime = Date.now();
      const sharedActivity = readLastActivity();
      if (sharedActivity !== null && sharedActivity > lastActivityRef.current) {
        lastActivityRef.current = sharedActivity;
        timeoutFiredRef.current = false;
      }

      const idleFor = Math.max(0, currentTime - lastActivityRef.current);

      if (idleFor >= timeoutMs) {
        setIsWarningVisible(false);
        setSecondsRemaining(0);
        if (!timeoutFiredRef.current) {
          timeoutFiredRef.current = true;
          onTimeoutRef.current?.();
        }
        return;
      }

      if (idleFor >= warningMs) {
        const remaining = Math.max(1, Math.ceil((timeoutMs - idleFor) / 1000));
        setIsWarningVisible(true);
        setSecondsRemaining(current => current === remaining ? current : remaining);
        return;
      }

      setIsWarningVisible(false);
      setSecondsRemaining(current =>
        current === IDLE_WARNING_SECONDS ? current : IDLE_WARNING_SECONDS
      );
    }

    checkIdleTime();
    const intervalId = window.setInterval(checkIdleTime, CHECK_INTERVAL_MS);
    IDLE_ACTIVITY_EVENTS.forEach(eventName => {
      window.addEventListener(eventName, handleActivity, { passive: true, capture: true });
    });
    window.addEventListener("storage", handleStorage);

    return () => {
      window.clearInterval(intervalId);
      IDLE_ACTIVITY_EVENTS.forEach(eventName => {
        window.removeEventListener(eventName, handleActivity, { capture: true });
      });
      window.removeEventListener("storage", handleStorage);
    };
  }, [enabled, warningMs, timeoutMs]);

  return { isWarningVisible, secondsRemaining, resetTimer };
}

export default useIdleTimeout;
