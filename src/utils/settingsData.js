const PRIORITIES = new Set(["Low", "Medium", "High"]);

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"' && quoted && text[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  row.push(cell);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

function normalizeTask(source) {
  const title = String(source.title ?? "").trim();
  const deadlineValue = source.dueDate ?? source.deadline ?? source.due_date ?? "";
  const dueDate = String(deadlineValue).trim().slice(0, 10);
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const statusValue = source.status ?? source.is_completed ?? source.completed ?? "Pending";
  const isCompleted = typeof statusValue === "boolean"
    ? statusValue
    : ["1", "true", "yes", "completed", "complete", "done"].includes(String(statusValue).trim().toLowerCase());
  const rawHours = source.estimatedHours ?? source.estimated_hours ?? source.hours;
  const rawMinutes = source.estimated_minutes ?? source.duration_minutes ?? source.minutes;
  const estimatedHours = rawHours !== undefined && rawHours !== null && rawHours !== ""
    ? Number(rawHours)
    : rawMinutes !== undefined && rawMinutes !== null && rawMinutes !== ""
      ? Number(rawMinutes) / 60
      : Number(source.duration) || 0;
  return {
    title,
    description: String(source.description ?? "").trim(),
    dueDate,
    priority: PRIORITIES.has(source.priority) ? source.priority : "Medium",
    category: String(source.list_name ?? source.category ?? source.listName ?? "Other").trim() || "Other",
    status: isCompleted ? "Completed" : "Pending",
    estimatedHours: Number.isFinite(estimatedHours) && estimatedHours >= 0 ? estimatedHours : 0,
    startTime: String(source.startTime ?? source.start_time ?? ""),
    endTime: String(source.endTime ?? source.end_time ?? "")
  };
}

export function parseImportedTasks(fileContents, fileName = "tasks.json") {
  let records;
  if (fileName.toLowerCase().endsWith(".csv")) {
    const rows = parseCsvRows(fileContents);
    if (!rows.length) return [];
    const headers = rows[0].map(value => value.trim().toLowerCase().replace(/[\s-]+/g, "_"));
    records = rows.slice(1).map(row => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
  } else {
    const parsed = JSON.parse(fileContents);
    records = Array.isArray(parsed) ? parsed : parsed?.tasks;
    if (!Array.isArray(records)) throw new Error("JSON must contain an array of tasks.");
  }
  return records.map(normalizeTask).filter(Boolean);
}

function escapeCsv(value) {
  const string = String(value ?? "");
  return /[",\r\n]/.test(string) ? `"${string.replaceAll('"', '""')}"` : string;
}

export function tasksToCsv(tasks) {
  const fields = ["title", "description", "deadline", "priority", "category", "status", "estimated_hours", "start_time", "end_time"];
  const rows = tasks.map(task => fields.map(field => escapeCsv(
    field === "deadline" ? task.dueDate :
      field === "start_time" ? task.startTime :
        field === "end_time" ? task.endTime :
          field === "estimated_hours" ? task.estimatedHours :
          field === "status" ? String(task.status || "").toLowerCase() : task[field]
  )).join(","));
  return `${fields.join(",")}\r\n${rows.join("\r\n")}`;
}
