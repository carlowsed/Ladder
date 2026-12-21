import assert from "node:assert/strict";
import { test } from "node:test";
import {
  categoriesToTaskLists,
  fromSupabaseTask,
  isCorruptedNotebookSeed,
  toSupabaseTask
} from "../src/services/api/supabaseData.js";

test("Supabase task rows map to the Ladder task shape", () => {
  assert.deepEqual(fromSupabaseTask({
    id: "task-1",
    title: "Plan",
    description: "",
    category: "Work",
    priority: "High",
    deadline: "2026-12-30",
    estimated_hours: 1.5,
    completed: true,
    start_time: "09:00",
    end_time: "10:30"
  }), {
    id: "task-1",
    title: "Plan",
    description: "",
    dueDate: "2026-12-30",
    priority: "High",
    category: "Work",
    listId: "Work",
    status: "Completed",
    startTime: "09:00",
    endTime: "10:30",
    estimatedHours: 1.5
  });
});

test("Ladder creates and updates Supabase-compatible task rows", () => {
  assert.deepEqual(toSupabaseTask({
    title: "Write",
    dueDate: "2026-12-31",
    category: "Study",
    priority: "Medium",
    status: "Pending",
    startTime: "10:00",
    endTime: "11:30"
  }, "user-uuid", { insert: true }), {
    user_id: "user-uuid",
    title: "Write",
    deadline: "2026-12-31",
    category: "Study",
    priority: "Medium",
    completed: false,
    status: "Pending",
    start_time: "10:00",
    end_time: "11:30",
    estimated_hours: 1.5
  });
  assert.deepEqual(toSupabaseTask({ status: "Completed" }), {
    completed: true,
    status: "Completed"
  });
  assert.deepEqual(toSupabaseTask({ status: "Pending" }), {
    completed: false,
    status: "Pending"
  });
});

test("Supabase categories expose defaults and categories already in use", () => {
  assert.deepEqual(
    categoriesToTaskLists([{ category: "Research" }], ["Marketing"]).map(item => item.name),
    ["Work", "Personal", "Study", "Other", "Marketing", "Research"]
  );
});

test("Supabase rows accept notebook column aliases without losing task values", () => {
  assert.deepEqual(fromSupabaseTask({
    id: "seed-1",
    title: "Seeded",
    due_date: "2026-12-31T00:00:00",
    estimated_minutes: 90,
    status: "Completed",
    category: "Study"
  }), {
    id: "seed-1",
    title: "Seeded",
    description: "",
    dueDate: "2026-12-31",
    priority: "Medium",
    category: "Study",
    listId: "Study",
    status: "Completed",
    startTime: "",
    endTime: "",
    estimatedHours: 1.5
  });
  assert.deepEqual(toSupabaseTask({
    deadline: "2026-12-31T00:00:00",
    status: "Pending",
    estimated_minutes: 90
  }), {
    deadline: "2026-12-31",
    completed: false,
    status: "Pending",
    estimated_hours: 1.5
  });
});

test("completion stays consistent when Supabase status and completed disagree", () => {
  const base = {
    id: "task-1",
    title: "Plan",
    priority: "Medium",
    deadline: "2026-12-30"
  };
  assert.equal(fromSupabaseTask({ ...base, status: "pending", completed: true }).status, "Completed");
  assert.equal(fromSupabaseTask({ ...base, status: "Completed", completed: false }).status, "Completed");
  assert.equal(fromSupabaseTask({ ...base, status: "pending", completed: false }).status, "Pending");
});

test("seed repair is limited to the exact notebook task set and known corrupted shapes", () => {
  const canonical = [
    { title: "Task A", dueDate: "2026-12-31", status: "Completed", estimatedHours: 1 },
    { title: "Task B", dueDate: "2026-12-30", status: "Pending", estimatedHours: 2 }
  ];
  const damaged = canonical.map(task => ({ ...task, dueDate: "", status: "Pending" }));
  assert.equal(isCorruptedNotebookSeed(damaged, canonical), true);
  const flattened = canonical.map(task => ({
    ...task,
    category: "Personal",
    estimatedHours: 1
  }));
  assert.equal(isCorruptedNotebookSeed(flattened, canonical), true);
  assert.equal(isCorruptedNotebookSeed(canonical, canonical), false);
  assert.equal(isCorruptedNotebookSeed(damaged.slice(0, 1), canonical), false);
});
