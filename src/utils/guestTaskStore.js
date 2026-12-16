const GUEST_TASKS_KEY = "ladder.guestTasks.v1";
const GUEST_LISTS_KEY = "ladder.guestLists.v1";
const priorities = new Set(["Low", "Medium", "High"]);
const statuses = new Set(["Pending", "Completed"]);
export const defaultGuestTaskLists = ["Work", "Personal", "Study", "Other"].map(name => ({
  id: `guest-default-${name.toLowerCase()}`,
  name,
  isDefault: true
}));

function getStorage(storage) {
  if (storage) return storage;
  if (typeof window === "undefined") {
    throw new Error("Guest task storage is only available in a browser.");
  }
  return window.localStorage;
}

function isValidTime(value) {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function isGuestTaskCollection(value) {
  return Array.isArray(value) && value.every(task =>
    task &&
    typeof task.id === "string" &&
    typeof task.title === "string" &&
    typeof task.description === "string" &&
    typeof task.dueDate === "string" &&
    priorities.has(task.priority) &&
    typeof task.category === "string" &&
    statuses.has(task.status) &&
    (!("listId" in task) || typeof task.listId === "string" || typeof task.listId === "number") &&
    (!("startTime" in task) || task.startTime === null || typeof task.startTime === "string") &&
    (!("endTime" in task) || task.endTime === null || typeof task.endTime === "string") &&
    (
      !(task.startTime || task.endTime) ||
      (
        isValidTime(task.startTime) &&
        isValidTime(task.endTime) &&
        task.startTime < task.endTime
      )
    )
  );
}

function isGuestTaskListCollection(value) {
  return Array.isArray(value) && value.every(taskList =>
    taskList &&
    (typeof taskList.id === "string" || typeof taskList.id === "number") &&
    typeof taskList.name === "string" &&
    taskList.name.trim().length > 0 &&
    typeof taskList.isDefault === "boolean"
  );
}

export function loadGuestTasks(storage) {
  let serialized;
  try {
    serialized = getStorage(storage).getItem(GUEST_TASKS_KEY);
  } catch (error) {
    throw new Error(`Guest tasks could not be read from this browser: ${error.message}`);
  }

  if (serialized === null) return [];

  let tasks;
  try {
    tasks = JSON.parse(serialized);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("Guest tasks could not be read because the saved data is malformed.");
  }

  if (!isGuestTaskCollection(tasks)) {
    throw new Error("Guest tasks are invalid and could not be loaded.");
  }
  return tasks;
}

export function saveGuestTasks(tasks, storage) {
  if (!isGuestTaskCollection(tasks)) {
    throw new Error("Guest tasks are invalid and could not be saved.");
  }

  try {
    getStorage(storage).setItem(GUEST_TASKS_KEY, JSON.stringify(tasks));
  } catch (error) {
    throw new Error(`Guest tasks could not be saved in this browser: ${error.message}`);
  }
}

export function clearGuestTasks(storage) {
  try {
    getStorage(storage).removeItem(GUEST_TASKS_KEY);
  } catch (error) {
    throw new Error(`Guest tasks could not be cleared from this browser: ${error.message}`);
  }
}

export function loadGuestTaskLists(storage) {
  let serialized;
  try {
    serialized = getStorage(storage).getItem(GUEST_LISTS_KEY);
  } catch (error) {
    throw new Error(`Guest task lists could not be read from this browser: ${error.message}`);
  }

  if (serialized === null) return defaultGuestTaskLists.map(taskList => ({ ...taskList }));

  let taskLists;
  try {
    taskLists = JSON.parse(serialized);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("Guest task lists could not be read because the saved data is malformed.");
  }
  if (!isGuestTaskListCollection(taskLists)) {
    throw new Error("Guest task lists are invalid and could not be loaded.");
  }
  return taskLists;
}

export function saveGuestTaskLists(taskLists, storage) {
  if (!isGuestTaskListCollection(taskLists)) {
    throw new Error("Guest task lists are invalid and could not be saved.");
  }
  try {
    getStorage(storage).setItem(GUEST_LISTS_KEY, JSON.stringify(taskLists));
  } catch (error) {
    throw new Error(`Guest task lists could not be saved in this browser: ${error.message}`);
  }
}
