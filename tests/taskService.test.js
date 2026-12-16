import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  createTask,
  getCurrentUser,
  getTaskLists,
  getTasks,
  login,
  logout,
  register,
  createTaskList,
  updateTaskList,
  removeTaskList,
  removeTask,
  updateTask,
  updateProfile,
  sendNotificationDigests
} from "../src/services/taskService.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockResponse(body, status = 200) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => "application/json" },
      json: async () => body
    };
  };
  return calls;
}

test("getTasks maps Flask task fields and sends session credentials", async () => {
  const calls = mockResponse({
    tasks: [{
      id: 8,
      title: "Write docs",
      description: "",
      deadline: "2026-12-22",
      priority: "High",
      category: "Work",
      status: "completed",
      list_id: 3,
      start_time: "09:30",
      end_time: "10:30"
    }]
  });

  assert.deepEqual(await getTasks(), [{
    id: 8,
    title: "Write docs",
    description: "",
    dueDate: "2026-12-22",
    priority: "High",
    category: "Work",
    listId: 3,
    startTime: "09:30",
    endTime: "10:30",
    status: "Completed",
    estimatedHours: 0
  }]);
  assert.equal(calls[0].url, "/api/tasks");
  assert.equal(calls[0].options.credentials, "same-origin");
});

test("createTask sends deadline in Flask's expected shape", async () => {
  const calls = mockResponse({
    task: {
      id: 9,
      title: "Plan sprint",
      description: "Prepare",
      deadline: "2026-12-23",
      priority: "Medium",
      category: "Study",
      status: "pending",
      list_id: 2,
      start_time: "13:00",
      end_time: "14:00"
    }
  }, 201);

  const task = await createTask({
    title: "Plan sprint",
    description: "Prepare",
    dueDate: "2026-12-23",
    priority: "Medium",
    category: "Study",
    listId: 2,
    startTime: "13:00",
    endTime: "14:00"
  });
  const request = calls[0];

  assert.equal(request.url, "/api/tasks");
  assert.equal(request.options.method, "POST");
  assert.deepEqual(JSON.parse(request.options.body), {
    title: "Plan sprint",
    description: "Prepare",
    deadline: "2026-12-23",
    priority: "Medium",
    category: "Study",
    list_id: 2,
    start_time: "13:00",
    end_time: "14:00"
  });
  assert.equal(task.dueDate, "2026-12-23");
  assert.equal(task.status, "Pending");
  assert.equal(task.startTime, "13:00");
  assert.equal(task.endTime, "14:00");
});

test("updateTask translates the UI status to the Flask status", async () => {
  const calls = mockResponse({
    task: {
      id: 8,
      title: "Write docs",
      description: "",
      deadline: "2026-12-22",
      priority: "High",
      category: "Work",
      status: "completed",
      list_id: 3,
      start_time: null,
      end_time: null
    }
  });

  const task = await updateTask(8, { status: "Completed", startTime: null, endTime: null });

  assert.equal(calls[0].url, "/api/tasks/8");
  assert.equal(calls[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    status: "completed",
    start_time: null,
    end_time: null
  });
  assert.equal(task.status, "Completed");
});

test("task lists support create, rename, and delete requests", async () => {
  const lists = mockResponse({ lists: [{ id: 2, name: "Work", is_default: true }] });
  assert.deepEqual(await getTaskLists(), [{ id: 2, name: "Work", isDefault: true }]);
  assert.equal(lists[0].url, "/api/lists");

  const created = mockResponse({ list: { id: 3, name: "Travel", is_default: false } }, 201);
  assert.deepEqual(await createTaskList("Travel"), { id: 3, name: "Travel", isDefault: false });
  assert.equal(created[0].options.method, "POST");
  assert.deepEqual(JSON.parse(created[0].options.body), { name: "Travel" });

  const updated = mockResponse({ list: { id: 3, name: "Trips", is_default: false } });
  assert.deepEqual(await updateTaskList(3, "Trips"), { id: 3, name: "Trips", isDefault: false });
  assert.equal(updated[0].options.method, "PATCH");

  const removed = mockResponse({ ok: true });
  await removeTaskList(3);
  assert.equal(removed[0].url, "/api/lists/3");
  assert.equal(removed[0].options.method, "DELETE");
});

test("login and removeTask use Flask's existing session and task routes", async () => {
  const calls = mockResponse({ user: { id: 3, username: "alice" } });

  await login({ username: "alice", password: "secret1" });
  assert.equal(calls[0].url, "/api/login");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.credentials, "same-origin");

  const removeCalls = mockResponse({ ok: true });
  await removeTask(8);
  assert.equal(removeCalls[0].url, "/api/tasks/8");
  assert.equal(removeCalls[0].options.method, "DELETE");
});

test("the session check, registration, and logout use Flask API endpoints", async () => {
  const sessionCalls = mockResponse({ user: { id: 3, username: "alice" } });
  assert.deepEqual(await getCurrentUser(), { id: 3, username: "alice" });
  assert.equal(sessionCalls[0].url, "/api/me");
  assert.equal(sessionCalls[0].options.credentials, "same-origin");

  const signupCalls = mockResponse({ user: { id: 4, username: "bob" } }, 201);
  const newUser = await register({
    username: "bob",
    email: "",
    password: "secret1",
    confirm: "secret1"
  });
  assert.deepEqual(newUser, { id: 4, username: "bob" });
  assert.equal(signupCalls[0].url, "/api/register");

  const logoutCalls = mockResponse({ ok: true });
  await logout();
  assert.equal(logoutCalls[0].url, "/api/logout");
  assert.equal(logoutCalls[0].options.method, "POST");
});

test("API errors keep the message returned by Flask", async () => {
  mockResponse({ error: "Authentication required" }, 401);

  await assert.rejects(getTasks(), /Authentication required/);
});

test("updateProfile saves full name, cleaned username, and avatar using the profile endpoint", async () => {
  const calls = mockResponse({
    user: {
      id: 5,
      username: "23-50827",
      email: "23-50827@g.batstate-u.edu.ph",
      full_name: "Carlos Reyes",
      avatar: "data:image/png;base64,abc"
    }
  });
  const user = await updateProfile({
    full_name: "Carlos Reyes",
    username: "23-50827",
    avatar: "data:image/png;base64,abc"
  });
  assert.equal(calls[0].url, "/api/profile");
  assert.equal(calls[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    full_name: "Carlos Reyes",
    username: "23-50827",
    avatar: "data:image/png;base64,abc"
  });
  assert.equal(user.avatar, "data:image/png;base64,abc");
});

test("manual digest request sends current tasks and weekly goal to Flask", async () => {
  const calls = mockResponse({
    status: "sent",
    emails_sent: 3,
    counts: { pending: 2, overdue: 1, completed: 4 }
  });
  const result = await sendNotificationDigests({
    email: "person@example.com",
    weeklyGoal: 15,
    tasks: [{
      id: "task-1",
      title: "Finish report",
      description: "Write the summary",
      category: "Work",
      priority: "High",
      dueDate: "2026-12-31",
      status: "Completed",
      estimatedHours: 1.5
    }]
  });
  assert.equal(calls[0].url, "/api/notifications/send-digest");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    email: "person@example.com",
    weekly_goal: 15,
    tasks: [{
      id: "task-1",
      title: "Finish report",
      description: "Write the summary",
      category: "Work",
      priority: "High",
      deadline: "2026-12-31",
      completed: true,
      estimated_hours: 1.5
    }]
  });
  assert.equal(result.emails_sent, 3);
});
