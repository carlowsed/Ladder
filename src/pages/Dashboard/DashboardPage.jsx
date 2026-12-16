import { Target } from "lucide-react";
import DashboardOverview from "@/components/dashboard/DashboardOverview.jsx";

export default function DashboardPage({
  tasks,
  completed,
  progress,
  estimatedHours,
  attentionTasks,
  dueToday,
  weeklyGoal
}) {
  return (
    <>
      <section className="weekly-goal-card" aria-label="Weekly completion goal">
        <div><Target size={17} /><strong>Weekly completion goal</strong></div>
        <span>{completed} of {weeklyGoal} tasks</span>
        <div className="weekly-goal-track"><span style={{ width: `${Math.min(100, completed / weeklyGoal * 100)}%` }} /></div>
      </section>
      <DashboardOverview
        tasks={tasks}
        completed={completed}
        progress={progress}
        estimatedHours={estimatedHours}
        attentionTasks={attentionTasks}
        dueToday={dueToday}
      />
    </>
  );
}
