import test from "node:test";
import assert from "node:assert/strict";
import { getParticleChartData } from "../src/utils/particleChartData.js";

const analytics = {
  total_tasks: 60,
  category_breakdown: {
    Study: { count: 20 },
    Work: { count: 18 },
    Personal: { count: 12 },
    Other: { count: 10 }
  },
  predicted_distribution: {
    predicted: { High: 24, Medium: 21, Low: 15 }
  }
};

test("particle data contains the live category counts", () => {
  assert.deepEqual(getParticleChartData(analytics), {
    total: 60,
    groups: [
      { label: "Study", value: 20 },
      { label: "Work", value: 18 },
      { label: "Personal", value: 12 },
      { label: "Other", value: 10 }
    ]
  });
});

test("particle data switches to predicted priority counts", () => {
  assert.deepEqual(getParticleChartData(analytics, "priorities"), {
    total: 60,
    groups: [
      { label: "High", value: 24 },
      { label: "Medium", value: 21 },
      { label: "Low", value: 15 }
    ]
  });
});

test("particle data safely handles missing analytics", () => {
  assert.deepEqual(getParticleChartData(null), {
    total: 0,
    groups: [
      { label: "Study", value: 0 },
      { label: "Work", value: 0 },
      { label: "Personal", value: 0 },
      { label: "Other", value: 0 }
    ]
  });
});
