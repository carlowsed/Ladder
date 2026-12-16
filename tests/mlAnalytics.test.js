import test from "node:test";
import assert from "node:assert/strict";
import { buildPriorityChartData } from "../src/utils/mlAnalytics.js";

test("builds chart points in High, Medium, Low order without category rows", () => {
  const analytics = {
    predicted_distribution: {
      actual: { High: 6, Medium: 4, Low: 2 },
      predicted: { High: 5, Medium: 3, Low: 4 }
    },
    category_breakdown: {
      Study: { count: 20 },
      Work: { count: 18 },
      Personal: { count: 12 },
      Other: { count: 10 }
    }
  };

  assert.deepEqual(buildPriorityChartData(analytics), [
    { label: "High", actual: 6, predicted: 5 },
    { label: "Medium", actual: 4, predicted: 3 },
    { label: "Low", actual: 2, predicted: 4 }
  ]);
});

test("returns zero-valued priority points when analytics are not available", () => {
  assert.deepEqual(buildPriorityChartData(null), [
    { label: "High", actual: 0, predicted: 0 },
    { label: "Medium", actual: 0, predicted: 0 },
    { label: "Low", actual: 0, predicted: 0 }
  ]);
});
