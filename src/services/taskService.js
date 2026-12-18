import { isSupabaseConfigured, supabase, toAppUser } from "../config/supabaseClient.js";
import {
  categoriesToTaskLists,
  fromSupabaseTask,
  isCorruptedNotebookSeed,
  toSupabaseTask
} from "./api/supabaseData.js";
import { getErrorMessage } from "../utils/errorMessage.js";

class ApiError extends Error {
  constructor(message, status) {
    super(getErrorMessage(message, `Request failed${status ? ` (${status})` : ""}.`));
    this.name = "ApiError";
    this.status = status;
  }
}

function isNetworkUnavailable(error) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return error instanceof TypeError ||
    /network|fetch failed|failed to fetch|offline|load failed/i.test(error?.message || "");
}

async function getSupabaseSession() {
  if (!isSupabaseConfigured || !supabase) return null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) return null;
    return data.session;
  } catch {
    return null;
  }
}

async function withSupabaseFallback(operation, fallback) {
  const session = await getSupabaseSession();
  if (!session || (typeof navigator !== "undefined" && navigator.onLine === false)) {
    return fallback();
  }
  try {
    return await operation(session);
  } catch (error) {
    if (isNetworkUnavailable(error)) return fallback();
    throw new ApiError(getErrorMessage(error, "Supabase request failed."), error.status || 0);
  }
}

async function request(path, { body, ...options } = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...options.headers
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const contentType = response.headers.get("content-type") || "";
  let data = {};
  if (contentType.includes("application/json")) {
    try {
      data = await response.json();
    } catch {
      data = {};
    }
  }

  if (!response.ok) {
    throw new ApiError(
      getErrorMessage(data, `Request failed (${response.status})`),
      response.status
    );
  }
  return data;
}

function fromApiTask(task) {
  const statusValue = task.status ?? (task.completed ? "completed" : "pending");
  const statuses = { pending: "Pending", completed: "Completed" };
  const status = statuses[String(statusValue).toLowerCase()];
  if (!status && typeof statusValue !== "boolean") {
    throw new Error(`Unsupported task status from Flask: ${task.status}`);
  }

  return {
    id: task.id,
    title: task.title,
    description: task.description || "",
    dueDate: String(task.deadline ?? task.due_date ?? "").slice(0, 10),
    priority: task.priority,
    category: task.category,
    listId: task.list_id ?? null,
    startTime: task.start_time || "",
    endTime: task.end_time || "",
    status: status || (statusValue ? "Completed" : "Pending"),
    estimatedHours: task.estimated_hours !== undefined
      ? Number(task.estimated_hours) || 0
      : Math.max(0, Number(task.estimated_minutes) || 0) / 60
  };
}

function toApiTask(task) {
  const payload = {};
  if ("title" in task) payload.title = task.title;
  if ("description" in task) payload.description = task.description;
  if ("dueDate" in task) payload.deadline = task.dueDate;
  if ("deadline" in task) payload.deadline = task.deadline;
  if ("priority" in task) payload.priority = task.priority;
  if ("category" in task) payload.category = task.category;
  if ("listId" in task) {
    payload.list_id = task.listId === null || task.listId === "" ? null : Number(task.listId);
  }
  if ("startTime" in task) payload.start_time = task.startTime || null;
  if ("endTime" in task) payload.end_time = task.endTime || null;
  if ("status" in task) payload.status = task.status.toLowerCase();
  if ("completed" in task) payload.completed = Boolean(task.completed);
  if ("estimatedHours" in task) payload.estimated_hours = Number(task.estimatedHours) || 0;
  else if ("estimated_hours" in task) payload.estimated_hours = Number(task.estimated_hours) || 0;
  else if ("estimated_minutes" in task) payload.estimated_hours = Math.max(0, Number(task.estimated_minutes) || 0) / 60;
  return payload;
}

function fromApiList(taskList) {
  return {
    id: taskList.id,
    name: taskList.name,
    isDefault: Boolean(taskList.is_default)
  };
}

export async function getCurrentUser() {
  const session = await getSupabaseSession();
  if (session?.user) return toAppUser(session.user);
  const data = await request("/api/me");
  return data.user;
}

export async function login(credentials) {
  const email = credentials.email || credentials.username || "";
  if (isSupabaseConfigured && supabase && email.includes("@")) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password: credentials.password
      });
      if (error) throw error;
      return toAppUser(data.user);
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw new ApiError(error.message, error.status || 0);
    }
  }
  const data = await request("/api/login", { method: "POST", body: credentials });
  return data.user;
}

export async function register(credentials) {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.auth.signUp({
      email: credentials.email,
      password: credentials.password,
      options: {
        data: {
          full_name: credentials.full_name || "",
          username: credentials.username || credentials.email?.split("@")[0] || ""
        }
      }
    });
    if (error) throw new ApiError(error.message, error.status || 0);
    if (!data.session) {
      throw new ApiError("Check your email to confirm your account, then log in.", 200);
    }
    return toAppUser(data.user);
  }
  const data = await request("/api/register", { method: "POST", body: credentials });
  return data.user;
}

export async function logout() {
  const session = await getSupabaseSession();
  if (session) {
    const { error } = await supabase.auth.signOut();
    if (error) throw new ApiError(error.message, error.status || 0);
  }
  try {
    return await request("/api/logout", { method: "POST" });
  } catch (error) {
    if (session && isNetworkUnavailable(error)) return { ok: true };
    throw error;
  }
}

export async function updateProfile(profile) {
  const session = await getSupabaseSession();
  if (session) {
    const { data, error } = await supabase.auth.updateUser({
      data: {
        full_name: profile.full_name,
        username: profile.username,
        avatar: profile.avatar || ""
      }
    });
    if (error) throw new ApiError(error.message, error.status || 0);
    return toAppUser(data.user);
  }
  const data = await request("/api/profile", { method: "PATCH", body: profile });
  return data.user;
}

export async function changePassword(credentials) {
  const session = await getSupabaseSession();
  if (session) {
    const { error } = await supabase.auth.updateUser({ password: credentials.new_password });
    if (error) throw new ApiError(error.message, error.status || 0);
    return { ok: true };
  }
  return request("/api/change-password", { method: "POST", body: credentials });
}

export async function logoutOtherSessions() {
  const session = await getSupabaseSession();
  if (session) {
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) throw new ApiError(error.message, error.status || 0);
    return { ok: true, revoked_other_sessions: true };
  }
  return request("/api/logout-other-sessions", { method: "POST", body: {} });
}

export async function deleteAccount() {
  return request("/api/account", { method: "DELETE", body: { confirmation: "DELETE" } });
}

export async function sendSupportFeedback(message) {
  return request("/api/support", { method: "POST", body: { message } });
}

export async function sendNotificationDigests({ email, tasks, weeklyGoal }) {
  const session = await getSupabaseSession();
  const taskPayload = tasks.map(task => ({
    id: task.id,
    title: task.title,
    description: task.description || "",
    category: task.category || task.listName || "Other",
    priority: task.priority || "Medium",
    deadline: task.dueDate || task.deadline || task.due_date || "",
    completed: task.status
      ? task.status.toLowerCase() === "completed"
      : Boolean(task.completed),
    estimated_hours: Number(task.estimatedHours ?? task.estimated_hours) || 0
  }));
  return request("/api/notifications/send-digest", {
    method: "POST",
    ...(session?.access_token
      ? { headers: { Authorization: `Bearer ${session.access_token}` } }
      : {}),
    body: {
      email,
      tasks: taskPayload,
      weekly_goal: weeklyGoal
    }
  });
}

export async function getTasks() {
  return withSupabaseFallback(async session => {
    const { data, error } = await supabase.from("tasks")
      .select("*")
      .eq("user_id", session.user.id)
      .order("deadline");
    if (error) throw error;
    return (data || []).map(fromSupabaseTask);
  }, async () => {
    const data = await request("/api/tasks");
    return data.tasks.map(fromApiTask);
  });
}

export async function repairSeededTaskRows(tasks, canonicalTasks) {
  const session = await getSupabaseSession();
  if (!session || !Array.isArray(tasks) || !Array.isArray(canonicalTasks)
    || tasks.length !== canonicalTasks.length || tasks.length === 0) {
    return tasks;
  }

  const sourceByTitle = new Map(canonicalTasks.map(task => [task.title.trim(), task]));
  if (!isCorruptedNotebookSeed(tasks, canonicalTasks)) return tasks;

  const repaired = await Promise.all(tasks.map(async task => {
    const source = sourceByTitle.get(task.title.trim());
    const { data, error } = await supabase.from("tasks")
      .update(toSupabaseTask(source))
      .eq("id", task.id)
      .eq("user_id", session.user.id)
      .select("*")
      .single();
    if (error) throw new ApiError(error.message, error.status || 0);
    return fromSupabaseTask(data);
  }));
  return repaired;
}

export async function getTaskLists() {
  return withSupabaseFallback(async session => {
    const { data, error } = await supabase.from("tasks")
      .select("category")
      .eq("user_id", session.user.id);
    if (error) throw error;
    let savedCategories = [];
    try {
      savedCategories = JSON.parse(localStorage.getItem(`ladder.supabaseCategories.${session.user.id}`) || "[]");
    } catch {
      savedCategories = [];
    }
    return categoriesToTaskLists(data || [], savedCategories);
  }, async () => {
    const data = await request("/api/lists");
    return data.lists.map(fromApiList);
  });
}

export async function createTaskList(name) {
  const session = await getSupabaseSession();
  if (session) {
    const key = `ladder.supabaseCategories.${session.user.id}`;
    const current = JSON.parse(localStorage.getItem(key) || "[]");
    if (!current.includes(name)) localStorage.setItem(key, JSON.stringify([...current, name]));
    return { id: name, name, isDefault: false };
  }
  const data = await request("/api/lists", { method: "POST", body: { name } });
  return fromApiList(data.list);
}

export async function updateTaskList(listId, name) {
  const session = await getSupabaseSession();
  if (session) {
    const { error } = await supabase.from("tasks")
      .update({ category: name })
      .eq("category", listId)
      .eq("user_id", session.user.id);
    if (error) throw new ApiError(error.message, error.status || 0);
    const key = `ladder.supabaseCategories.${session.user.id}`;
    const current = JSON.parse(localStorage.getItem(key) || "[]");
    localStorage.setItem(key, JSON.stringify(current.map(category => category === listId ? name : category)));
    return { id: name, name, isDefault: false };
  }
  const data = await request(`/api/lists/${encodeURIComponent(listId)}`, {
    method: "PATCH",
    body: { name }
  });
  return fromApiList(data.list);
}

export async function removeTaskList(listId) {
  const session = await getSupabaseSession();
  if (session) {
    const key = `ladder.supabaseCategories.${session.user.id}`;
    const current = JSON.parse(localStorage.getItem(key) || "[]");
    localStorage.setItem(key, JSON.stringify(current.filter(category => category !== listId)));
    return { ok: true };
  }
  return request(`/api/lists/${encodeURIComponent(listId)}`, { method: "DELETE" });
}

export async function createTask(task) {
  return withSupabaseFallback(async session => {
    const { data, error } = await supabase.from("tasks")
      .insert({
        ...toSupabaseTask(task, session.user.id, { insert: true }),
        user_id: session.user.id
      })
      .select("*")
      .single();
    if (error) throw error;
    return fromSupabaseTask(data);
  }, async () => {
  const data = await request("/api/tasks", {
    method: "POST",
    body: toApiTask(task)
  });
  return fromApiTask(data.task);
  });
}

export async function updateTask(taskId, changes) {
  return withSupabaseFallback(async session => {
    const { data, error } = await supabase.from("tasks")
      .update(toSupabaseTask(changes))
      .eq("id", taskId)
      .eq("user_id", session.user.id)
      .select("*")
      .single();
    if (error) throw error;
    return fromSupabaseTask(data);
  }, async () => {
  const data = await request(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: toApiTask(changes)
  });
  return fromApiTask(data.task);
  });
}

export async function removeTask(taskId) {
  return withSupabaseFallback(async session => {
    const { error } = await supabase.from("tasks")
      .delete()
      .eq("id", taskId)
      .eq("user_id", session.user.id);
    if (error) throw error;
    return { ok: true };
  }, () => request(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" }));
}

export async function predictTaskPriority({ title, description, listName, estimatedMinutes }) {
  return request("/api/predict-priority", {
    method: "POST",
    body: {
      title,
      description,
      list_name: listName,
      estimated_minutes: estimatedMinutes
    }
  });
}

export async function getMlAnalytics(tasks = null) {
  const session = await getSupabaseSession();
  const headers = session?.access_token
    ? { Authorization: `Bearer ${session.access_token}` }
    : undefined;
  if (Array.isArray(tasks)) {
    return request("/api/ml-analytics", {
      method: "POST",
      headers,
      body: { tasks }
    });
  }
  return request("/api/ml-analytics", { headers });
}
