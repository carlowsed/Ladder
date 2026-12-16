export const SETTINGS_STORAGE_KEY = "ladderSettings";

export const DEFAULT_SETTINGS = Object.freeze({
  themeMode: "dark",
  accentContrast: "pure",
  density: "comfortable",
  fontSize: "default",
  reduceAnimations: false,
  notifications: {
    taskReminders: true,
    dueDateNotifications: true,
    overdueAlerts: true,
    dailySummary: false,
    leadTime: "1 hour"
  },
  dateFormat: "MMM D, YYYY",
  timeFormat: "12-hour",
  timezone: "Asia/Manila",
  weekStartsOn: "Monday",
  defaultTaskDuration: "1h",
  landingView: "Dashboard",
  taskDisplay: "List",
  taskSorting: "Deadline",
  defaultPriority: "Medium",
  weeklyGoal: 15,
  focusMode: false,
  defaultCategory: "Work",
  avatarDataUrl: ""
});

const ALLOWED = Object.keys(DEFAULT_SETTINGS);

function getStorage(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function normalizeSettings(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const result = { ...DEFAULT_SETTINGS, ...source };
  result.notifications = {
    ...DEFAULT_SETTINGS.notifications,
    ...(source.notifications && typeof source.notifications === "object" ? source.notifications : {})
  };
  result.weeklyGoal = Math.min(100, Math.max(1, Number(result.weeklyGoal) || DEFAULT_SETTINGS.weeklyGoal));
  result.reduceAnimations = Boolean(result.reduceAnimations);
  result.focusMode = Boolean(result.focusMode);
  return Object.fromEntries(ALLOWED.map(key => [key, result[key]]));
}

export function loadSettings(storageInput) {
  const storage = getStorage(storageInput);
  if (!storage) return normalizeSettings();
  try {
    const saved = storage.getItem(SETTINGS_STORAGE_KEY);
    return normalizeSettings(saved ? JSON.parse(saved) : {});
  } catch {
    return normalizeSettings();
  }
}

export function saveSettings(value, storageInput) {
  const settings = normalizeSettings(value);
  const storage = getStorage(storageInput);
  if (storage) storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  return settings;
}
