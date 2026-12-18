import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { BrainCircuit, CheckCircle2, Sparkles } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import AnimatedNumber from "@/components/common/AnimatedNumber.jsx";
import { buildPriorityChartData } from "@/utils/mlAnalytics.js";
import { getErrorMessage } from "@/utils/errorMessage.js";
import ParticleChart from "@/components/analytics/ParticleChart.jsx";
import { HeatmapGrid } from "@/components/common/heatmap-grid.jsx";

const CATEGORY_ORDER = ["Study", "Work", "Personal", "Other"];
const PRIORITY_LEVELS = ["Low", "Medium", "High"];
const EASE_VIBRA = [0.22, 1, 0.36, 1];

function CustomChartTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;

  const actual = payload.find(item => item.dataKey === "actual")?.value ?? 0;
  const predicted = payload.find(item => item.dataKey === "predicted")?.value ?? 0;
  return (
    <div className="woblo-chart-tooltip">
      <strong>{label}</strong>
      <div className="woblo-tooltip-row">
        <span><i className="woblo-tooltip-dot actual" />Actual priority</span>
        <strong>{Number(actual).toLocaleString()}</strong>
      </div>
      <div className="woblo-tooltip-row">
        <span><i className="woblo-tooltip-dot predicted" />AI predicted</span>
        <strong>{Number(predicted).toLocaleString()}</strong>
      </div>
    </div>
  );
}

function EndOfLineBadge({ index, x, y, label, color, lastIndex }) {
  if (index !== lastIndex || x == null || y == null) return null;
  const width = label === "Actual" ? 54 : 86;
  return (
    <g transform={`translate(${x + 8}, ${y - 11})`}>
      <rect width={width} height="22" rx="7" fill="var(--chart-badge-bg)" stroke="var(--chart-badge-border)" />
      <circle cx="9" cy="11" r="3" fill={color} />
      <text x="17" y="15" fill="var(--chart-badge-text)" fontSize="10" fontWeight="600">{label}</text>
    </g>
  );
}

function DualSeriesChart({ series }) {
  const lastIndex = series.length - 1;
  return (
    <div className="woblo-chart-wrap">
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={series} margin={{ top: 12, right: 92, bottom: 2, left: 0 }}>
          <defs>
            <linearGradient id="actualPriorityFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity="0.14" />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="predictedPriorityFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-2)" stopOpacity="0.12" />
              <stop offset="100%" stopColor="var(--chart-2)" stopOpacity="0" />
            </linearGradient>
          </defs>
          <CartesianGrid
            stroke="var(--chart-grid)"
            strokeDasharray="3 3"
            vertical={false}
          />
          <XAxis
            dataKey="label"
            axisLine={false}
            tickLine={false}
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            allowDecimals={false}
            width={30}
          />
          <Tooltip
            cursor={{ stroke: "var(--chart-grid)", strokeWidth: 1 }}
            content={<CustomChartTooltip />}
            isAnimationActive={false}
          />
          <Area
            type="monotone"
            dataKey="actual"
            name="Actual priority"
            stroke="var(--chart-1)"
            strokeWidth={2}
            fill="url(#actualPriorityFill)"
            activeDot={{ r: 4, fill: "var(--chart-dot-bg)", stroke: "var(--chart-1)", strokeWidth: 2 }}
            isAnimationActive
          >
            <LabelList
              dataKey="actual"
              content={props => (
                <EndOfLineBadge {...props} label="Actual" color="var(--chart-1)" lastIndex={lastIndex} />
              )}
            />
          </Area>
          <Area
            type="monotone"
            dataKey="predicted"
            name="AI predicted"
            stroke="var(--chart-2)"
            strokeWidth={2}
            fill="url(#predictedPriorityFill)"
            activeDot={{ r: 4, fill: "var(--chart-2)", stroke: "var(--chart-dot-bg)", strokeWidth: 2 }}
            isAnimationActive
          >
            <LabelList
              dataKey="predicted"
              content={props => (
                <EndOfLineBadge {...props} label="AI predicted" color="var(--chart-2)" lastIndex={lastIndex} />
              )}
            />
          </Area>
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export default function MlAnalyticsPanel({ analytics, loading, error, onRetry }) {
  const [chartTab, setChartTab] = useState("overview");

  if (loading) {
    return (
      <div className="woblo-frame" aria-busy="true">
        <div className="woblo-frame-header">
          <div>
            <div className="woblo-frame-title">ML Priority &amp; Task Analytics</div>
            <div className="woblo-frame-desc">Loading the saved Random Forest model and workspace tasks...</div>
          </div>
          <BrainCircuit size={16} className="woblo-frame-icon" />
        </div>
      </div>
    );
  }

  if (error) {
    const errorMessage = getErrorMessage(error, "Could not load ML analytics.");
    return (
      <div className="woblo-frame" role="alert">
        <div className="woblo-frame-header">
          <div>
            <div className="woblo-frame-title">ML Priority &amp; Task Analytics</div>
            <div className="woblo-frame-desc">{errorMessage}</div>
          </div>
          {onRetry && (
            <button type="button" className="secondary-button" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!analytics) return null;

  const {
    model_info: modelInfo = {},
    avg_confidence: avgConfidence = 0,
    category_breakdown: categoryBreakdown = {},
    category_priority_matrix: categoryPriorityMatrix = {},
    top_urgent_predictions: topUrgent = []
  } = analytics;

  const accuracyNumeric = parseFloat(String(modelInfo.test_accuracy || "0").replace("%", "")) || 0;
  const dataSourceLabel =
    analytics.data_source === "live_tasks"
      ? "Live workspace tasks"
      : "Notebook evaluation CSV";

  const chartSeries = buildPriorityChartData(analytics);
  const heatmapValues = CATEGORY_ORDER.map(category =>
    PRIORITY_LEVELS.map(priority => Number(categoryPriorityMatrix[category]?.[priority]) || 0)
  );

  const maxCatCount = Math.max(
    1,
    ...CATEGORY_ORDER.map(cat => categoryBreakdown[cat]?.count || 0)
  );

  return (
    <motion.section
      className="woblo-analytics-grid"
      initial="hidden"
      animate="show"
      variants={{
        hidden: {},
        show: { transition: { staggerChildren: 0.06, delayChildren: 0.12 } }
      }}
    >
      {/* Main Left Card (2/3 width) */}
      <motion.div
        className="woblo-frame"
        variants={{
          hidden: { opacity: 0, y: 10 },
          show: { opacity: 1, y: 0, transition: { duration: 0.42, ease: EASE_VIBRA } }
        }}
        whileHover={{ y: -2, borderColor: "rgba(255,255,255,0.18)", transition: { duration: 0.15 } }}
      >
        <div className="woblo-frame-header">
          <div>
            <div className="woblo-frame-title">ML Priority &amp; Task Analytics</div>
            <div className="woblo-frame-desc">
              Actual vs. AI-predicted priority counts and category evaluation
            </div>
          </div>
          <div className="woblo-card-tabs" role="tablist" aria-label="ML chart view">
            <button
              type="button"
              className={chartTab === "overview" ? "active" : ""}
              onClick={() => setChartTab("overview")}
            >
              Overview
            </button>
            <button
              type="button"
              className={chartTab === "particles" ? "active" : ""}
              onClick={() => setChartTab("particles")}
            >
              Particles
            </button>
          </div>
        </div>

        <div className="woblo-card-body">
          <AnimatePresence mode="wait">
            {chartTab === "overview" && (
              <motion.div
                key="overview-panel"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                <DualSeriesChart series={chartSeries} />
                <div className="ml-overview-heatmap">
                  <HeatmapGrid
                    className="ml-heatmap-grid"
                    rows={CATEGORY_ORDER}
                    columns={PRIORITY_LEVELS}
                    values={heatmapValues}
                    color="chart-1"
                    showValues
                    cellSize={36}
                    rowLabel="Category"
                    aria-label="Category by AI-predicted priority task counts"
                  />
                </div>
              </motion.div>
            )}
            {chartTab === "particles" && (
              <motion.div
                key="particles-panel"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
              >
                <ParticleChart analytics={analytics} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>

      {/* Main Right Card (1/3 width) */}
      <motion.div
        className="woblo-frame"
        variants={{
          hidden: { opacity: 0, y: 10 },
          show: { opacity: 1, y: 0, transition: { duration: 0.42, ease: EASE_VIBRA } }
        }}
        whileHover={{ y: -2, borderColor: "rgba(255,255,255,0.18)", transition: { duration: 0.15 } }}
      >
        <div className="woblo-frame-header">
          <div>
            <div className="woblo-frame-title">AI Model Insights &amp; Top Urgent Tasks</div>
            <div className="woblo-frame-desc">
              {modelInfo.model_type || "Classifier"} · {(modelInfo.features || []).join(", ")} · {dataSourceLabel}
            </div>
          </div>
          <span className="woblo-status-pill">
            <CheckCircle2 size={12} /> Active
          </span>
        </div>

        <div className="woblo-card-body">
          <div className="woblo-insights-stats">
            <div className="woblo-mini-metric">
              <span>Model Accuracy</span>
              <strong><AnimatedNumber value={accuracyNumeric} decimals={1} suffix="%" /></strong>
            </div>
            <div className="woblo-mini-metric">
              <span>Avg Confidence</span>
              <strong><AnimatedNumber value={avgConfidence} decimals={1} suffix="%" /></strong>
            </div>
          </div>

          <div className="woblo-category-bars">
            {CATEGORY_ORDER.map((cat, idx) => {
              const info = categoryBreakdown[cat] || { count: 0, avg_estimated_minutes: 0 };
              const pct = Math.round((info.count / maxCatCount) * 100);
              return (
                <div className="woblo-cat-bar-item" key={cat}>
                  <div className="woblo-cat-bar-head">
                    <span>{cat}</span>
                    <strong>{info.count} · {info.avg_estimated_minutes}m</strong>
                  </div>
                  <div className="woblo-cat-bar-track">
                    <motion.div
                      className="woblo-cat-bar-fill"
                      initial={{ scaleX: 0, opacity: 0 }}
                      animate={{ scaleX: 1, opacity: 1 }}
                      transition={{ duration: 0.55, delay: 0.15 + idx * 0.06, ease: EASE_VIBRA }}
                      style={{ width: `${pct}%`, transformOrigin: "left" }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <h4 className="woblo-urgent-heading">
            <Sparkles size={12} style={{ verticalAlign: "-1px", marginRight: 4 }} />
            Top 5 AI-Flagged High Priority Tasks
          </h4>

          {topUrgent.length === 0 ? (
            <p className="woblo-frame-desc">No pending tasks to rank.</p>
          ) : (
            <div className="woblo-urgent-list">
              {topUrgent.map((item, idx) => (
                <motion.div
                  className="woblo-urgent-row"
                  key={item.id ?? `${item.title}-${idx}`}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.3, delay: 0.2 + idx * 0.05, ease: EASE_VIBRA }}
                  whileHover={{ x: 2, borderColor: "rgba(255,255,255,0.18)" }}
                >
                  <div className="woblo-urgent-info">
                    <strong>{item.title}</strong>
                    <small>
                      {item.list_name} · {item.estimated_minutes}m · Actual: {item.actual_priority}
                    </small>
                  </div>
                  <span className="woblo-confidence-badge">
                    {item.high_probability}% High
                  </span>
                </motion.div>
              ))}
            </div>
          )}
        </div>
      </motion.div>
    </motion.section>
  );
}
