const CATEGORY_ORDER = ["Study", "Work", "Personal", "Other"];
const PRIORITY_ORDER = ["High", "Medium", "Low"];

export function getParticleChartData(analytics, mode = "categories") {
  const categories = analytics?.category_breakdown || {};
  const priorities = analytics?.predicted_distribution?.predicted || {};
  const order = mode === "priorities" ? PRIORITY_ORDER : CATEGORY_ORDER;
  const source = mode === "priorities" ? priorities : categories;
  const groups = order.map(label => ({
    label,
    value: Math.max(
      0,
      Number(mode === "priorities" ? source[label] : source[label]?.count) || 0
    )
  }));
  const total = Number(analytics?.total_tasks);

  return {
    total: Number.isFinite(total)
      ? total
      : CATEGORY_ORDER.reduce((sum, category) => sum + (Number(categories[category]?.count) || 0), 0),
    groups
  };
}
