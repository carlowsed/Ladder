import assert from "node:assert/strict";
import { test } from "node:test";
import { parseImportedTasks, tasksToCsv } from "../src/utils/settingsData.js";

test("JSON import validates task records and normalizes supported task fields", () => {
  const tasks = parseImportedTasks(JSON.stringify({ tasks: [
    { title: "Plan", deadline: "2026-12-31", priority: "High", status: "completed" },
    { title: "", deadline: "bad" }
  ] }));
  assert.deepEqual(tasks, [{
    title: "Plan",
    description: "",
    dueDate: "2026-12-31",
    priority: "High",
    category: "Other",
    status: "Completed",
    estimatedHours: 0,
    startTime: "",
    endTime: ""
  }]);
});

test("CSV dataset columns preserve completion, due date, and minute-to-hour estimates", () => {
  const [task] = parseImportedTasks(
    "title,list_name,priority,due_date,status,estimated_minutes\nPlan,Work,High,2026-12-31,Completed,90",
    "tasks.csv"
  );
  assert.deepEqual(task, {
    title: "Plan",
    description: "",
    dueDate: "2026-12-31",
    priority: "High",
    category: "Work",
    status: "Completed",
    estimatedHours: 1.5,
    startTime: "",
    endTime: ""
  });
});

test("JSON completion booleans are not treated as truthy strings", () => {
  const [pending] = parseImportedTasks(JSON.stringify([{
    title: "Not finished",
    deadline: "2026-12-31",
    completed: false,
    estimated_hours: 2
  }]));
  assert.equal(pending.status, "Pending");
  assert.equal(pending.estimatedHours, 2);
});

test("CSV import handles quoted commas and ignores incomplete rows", () => {
  const tasks = parseImportedTasks('title,description,deadline,priority,category,status\n"Plan, review","Write, then review",2026-12-31,High,Work,Pending\n,Missing,2026-12-31,Low,Other,Pending', "tasks.csv");
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "Plan, review");
  assert.equal(tasks[0].description, "Write, then review");
});

test("CSV export includes task fields and safely quotes commas", () => {
  const csv = tasksToCsv([{ title: "Plan, review", dueDate: "2026-12-31", priority: "High" }]);
  assert.match(csv, /"Plan, review"/);
  assert.match(csv, /deadline/);
});
