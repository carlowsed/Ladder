const CHART_PRIORITY_ORDER = ["High", "Medium", "Low"];

export function buildPriorityChartData(analytics) {
  const distribution = analytics?.predicted_distribution || {};
  const actual = distribution.actual || {};
  const predicted = distribution.predicted || {};

  return CHART_PRIORITY_ORDER.map(label => ({
    label,
    actual: actual[label] || 0,
    predicted: predicted[label] || 0
  }));
}
