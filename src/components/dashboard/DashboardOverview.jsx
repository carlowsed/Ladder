import { motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, ClipboardList, Clock3 } from "lucide-react";
import AnimatedNumber from "@/components/common/AnimatedNumber.jsx";

export default function DashboardOverview({ tasks, completed, progress, estimatedHours, attentionTasks, dueToday }) {
  const stats = [
    { label: "Total Tasks", value: tasks.length, suffix: "", detail: "Active in workspace", icon: ClipboardList },
    { label: "Completion Rate", value: progress, suffix: "%", detail: `${completed} of ${tasks.length} completed`, icon: CheckCircle2 },
    { label: "Estimated Hours Logged", value: estimatedHours, suffix: "h", detail: `Across ${tasks.length} tasks`, icon: Clock3 },
    { label: "High-Priority / Overdue", value: attentionTasks, suffix: "", detail: `${dueToday} due today`, icon: AlertTriangle }
  ];

  return (
    <motion.section className="stats-grid" initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: 0.06 } } }}>
      {stats.map(stat => {
        const Icon = stat.icon;
        return (
          <motion.div
            className="woblo-frame"
            key={stat.label}
            variants={{
              hidden: { opacity: 0, y: 10 },
              show: { opacity: 1, y: 0, transition: { duration: 0.42, ease: [0.22, 1, 0.36, 1] } }
            }}
            whileHover={{ y: -2, borderColor: "rgba(255,255,255,0.18)", transition: { duration: 0.15 } }}
            whileTap={{ scale: 0.992, transition: { duration: 0.1 } }}
          >
            <div className="woblo-frame-header">
              <div className="woblo-frame-title">{stat.label}</div>
              <div className="woblo-frame-icon"><Icon size={16} /></div>
            </div>
            <div className="woblo-card-body">
              <div className="stat-card-value"><AnimatedNumber value={stat.value} suffix={stat.suffix} /></div>
              <div className="stat-card-sub">{stat.detail}</div>
            </div>
          </motion.div>
        );
      })}
    </motion.section>
  );
}
