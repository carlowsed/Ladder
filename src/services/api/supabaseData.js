const DEFAULT_CATEGORIES = ["Work", "Personal", "Study", "Other"];

function asBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return ["1", "true", "yes", "completed", "complete", "done"]
    .includes(String(value ?? "").trim().toLowerCase());
}

function isoDate(value) {
  if (!value) return "";
  const date = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
}

export function fromSupabaseTask(row) {
  const timeValue = value => value ? String(value).slice(0, 5) : "";
  const completed = asBoolean(row.completed)
    || asBoolean(row.status)
    || asBoolean(row.is_completed);
  const hours = row.estimated_hours ?? row.estimatedHours ?? row.hours;
  const minutes = row.estimated_minutes ?? row.duration_minutes ?? row.minutes;
  const parsedHours = hours === undefined || hours === null ? null : Number(hours);
  const parsedMinutes = Number(minutes) || 0;
  return {
    id: row.id,
    title: row.title,
    description: row.description || "",
    dueDate: isoDate(row.deadline || row.due_date || row.dueDate),
    priority: row.priority || "Medium",
    category: row.category || "Other",
    listId: row.category || "Other",
    status: asBoolean(completed) ? "Completed" : "Pending",
    startTime: timeValue(row.start_time),
    endTime: timeValue(row.end_time),
    estimatedHours: parsedHours !== null && (parsedHours !== 0 || parsedMinutes === 0)
      ? Math.max(0, parsedHours || 0)
      : Math.max(0, parsedMinutes) / 60
  };
}

export function toSupabaseTask(task, userId, { insert = false } = {}) {
  const row = {};
  if (insert) row.user_id = userId;
  if ("title" in task) row.title = task.title;
  if ("description" in task) row.description = task.description || "";
  if ("dueDate" in task) row.deadline = isoDate(task.dueDate) || task.dueDate;
  if ("deadline" in task) row.deadline = isoDate(task.deadline) || task.deadline;
  if ("due_date" in task) row.deadline = isoDate(task.due_date) || task.due_date;
  if ("priority" in task) row.priority = task.priority;
  if ("category" in task) row.category = task.category || "Other";
  if ("status" in task || "is_completed" in task || "completed" in task) {
    const completedValue = "completed" in task
      ? task.completed
      : "is_completed" in task
        ? task.is_completed
        : task.status;
    const completed = asBoolean(completedValue);
    row.completed = completed;
    row.status = completed ? "Completed" : "Pending";
  }
  if ("startTime" in task) row.start_time = task.startTime || null;
  if ("endTime" in task) row.end_time = task.endTime || null;
  if ("estimatedHours" in task) row.estimated_hours = Math.max(0, Number(task.estimatedHours) || 0);
  else if ("estimated_hours" in task) row.estimated_hours = Math.max(0, Number(task.estimated_hours) || 0);
  else if ("hours" in task) row.estimated_hours = Math.max(0, Number(task.hours) || 0);
  else if ("estimated_minutes" in task) row.estimated_hours = Math.max(0, Number(task.estimated_minutes) || 0) / 60;
  else if ("duration_minutes" in task) row.estimated_hours = Math.max(0, Number(task.duration_minutes) || 0) / 60;
  else if ("startTime" in task && "endTime" in task && task.startTime && task.endTime) {
    const [startHour, startMinute] = task.startTime.split(":").map(Number);
    const [endHour, endMinute] = task.endTime.split(":").map(Number);
    row.estimated_hours = Math.max(0, (endHour * 60 + endMinute - startHour * 60 - startMinute) / 60);
  }
  return row;
}

export function categoriesToTaskLists(rows = [], savedCategories = []) {
  const categories = new Set([
    ...DEFAULT_CATEGORIES,
    ...savedCategories,
    ...rows.map(row => row.category).filter(Boolean)
  ]);
  return [...categories].map(name => ({
    id: name,
    name,
    isDefault: DEFAULT_CATEGORIES.includes(name)
  }));
}

export function isCorruptedNotebookSeed(tasks, canonicalTasks) {
  if (!Array.isArray(tasks) || !Array.isArray(canonicalTasks)
    || tasks.length === 0 || tasks.length !== canonicalTasks.length) {
    return false;
  }
  const canonicalTitles = new Set(canonicalTasks.map(task => String(task.title || "").trim()));
  const currentTitles = new Set(tasks.map(task => String(task.title || "").trim()));
  const exactSeedSet = canonicalTitles.size === canonicalTasks.length
    && currentTitles.size === tasks.length
    && [...canonicalTitles].every(title => currentTitles.has(title));
  const allBlanked = tasks.every(task => !task.dueDate && task.status === "Pending");
  const flattenedCategoriesAndHours = tasks.every(task =>
    task.category === "Personal" && Number(task.estimatedHours) === 1
  );
  return exactSeedSet && (allBlanked || flattenedCategoriesAndHours);
}
