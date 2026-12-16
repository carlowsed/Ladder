import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from "../src/utils/settingsStore.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value))
  };
}

test("settings load defaults and merge saved values", () => {
  const storage = memoryStorage({ ladderSettings: JSON.stringify({ themeMode: "light", fontSize: "large" }) });
  assert.deepEqual(loadSettings(storage), {
    ...DEFAULT_SETTINGS,
    themeMode: "light",
    fontSize: "large"
  });
});

test("invalid stored settings safely fall back to defaults", () => {
  assert.deepEqual(loadSettings(memoryStorage({ ladderSettings: "{" })), DEFAULT_SETTINGS);
});

test("settings save normalizes unknown fields and persists the complete preference set", () => {
  const storage = memoryStorage();
  const saved = saveSettings({ ...DEFAULT_SETTINGS, density: "compact", unexpected: true }, storage);
  assert.equal(saved.density, "compact");
  assert.equal("unexpected" in saved, false);
  assert.deepEqual(JSON.parse(storage.getItem("ladderSettings")), saved);
});
