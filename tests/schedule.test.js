import assert from "node:assert/strict";
import { test } from "node:test";
import { getScheduleDays, toDateKey } from "../src/utils/schedule.js";

test("weekly schedules begin on Monday and include seven days", () => {
  const days = getScheduleDays(new Date(2026, 11, 16), "week");

  assert.equal(days.length, 7);
  assert.deepEqual(days.map(toDateKey), [
    "2026-12-14",
    "2026-12-15",
    "2026-12-16",
    "2026-12-17",
    "2026-12-18",
    "2026-12-19",
    "2026-12-20"
  ]);
});

test("weekly schedules respect a Sunday week start preference", () => {
  const days = getScheduleDays(new Date(2026, 11, 16), "week", "Sunday");
  assert.equal(days[0].getDay(), 0);
  assert.equal(days.length, 7);
});

test("day schedules include only the selected local date", () => {
  const selected = new Date(2026, 11, 16, 23);

  assert.deepEqual(getScheduleDays(selected, "day").map(toDateKey), ["2026-12-16"]);
});
