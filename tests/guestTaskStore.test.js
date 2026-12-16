import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearGuestTasks,
  loadGuestTaskLists,
  loadGuestTasks,
  saveGuestTaskLists,
  saveGuestTasks
} from "../src/utils/guestTaskStore.js";

class MemoryStorage {
  values = new Map();

  getItem(key) {
    return this.values.get(key) ?? null;
  }

  setItem(key, value) {
    this.values.set(key, value);
  }

  removeItem(key) {
    this.values.delete(key);
  }
}

const sampleTasks = [{
  id: "guest-1",
  title: "Plan the week",
  description: "",
  dueDate: "2026-12-20",
  priority: "Medium",
  category: "Work",
  status: "Pending"
}];

test("guest tasks can be saved and loaded from browser storage", () => {
  const storage = new MemoryStorage();

  saveGuestTasks(sampleTasks, storage);

  assert.deepEqual(loadGuestTasks(storage), sampleTasks);
});

test("missing guest task data loads as an empty list", () => {
  assert.deepEqual(loadGuestTasks(new MemoryStorage()), []);
});

test("invalid saved guest task data is reported instead of discarded", () => {
  const storage = new MemoryStorage();
  storage.setItem("ladder.guestTasks.v1", "{invalid");

  assert.throws(() => loadGuestTasks(storage), /Guest tasks could not be read/);
});

test("invalid guest task records are reported", () => {
  const storage = new MemoryStorage();
  storage.setItem("ladder.guestTasks.v1", JSON.stringify([{ title: "Missing fields" }]));

  assert.throws(() => loadGuestTasks(storage), /Guest tasks are invalid/);
});

test("guest tasks reject incomplete time ranges", () => {
  const storage = new MemoryStorage();
  storage.setItem("ladder.guestTasks.v1", JSON.stringify([{
    ...sampleTasks[0],
    startTime: "09:00",
    endTime: ""
  }]));

  assert.throws(() => loadGuestTasks(storage), /Guest tasks are invalid/);
});

test("guest tasks can be cleared after a successful merge", () => {
  const storage = new MemoryStorage();
  saveGuestTasks(sampleTasks, storage);

  clearGuestTasks(storage);

  assert.deepEqual(loadGuestTasks(storage), []);
});

test("storage failures are reported to the caller", () => {
  const storage = {
    getItem() {
      throw new Error("blocked");
    }
  };

  assert.throws(() => loadGuestTasks(storage), /Guest tasks could not be read/);
});

test("guest lists default to the standard categories and can be customized", () => {
  const storage = new MemoryStorage();
  const defaults = loadGuestTaskLists(storage);
  assert.deepEqual(defaults.map(list => list.name), ["Work", "Personal", "Study", "Other"]);

  const customLists = [...defaults, { id: "guest-list-1", name: "Travel", isDefault: false }];
  saveGuestTaskLists(customLists, storage);
  assert.deepEqual(loadGuestTaskLists(storage), customLists);
});
