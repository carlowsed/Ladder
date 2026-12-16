import { motion } from "framer-motion";
import { Settings } from "lucide-react";
import LadderLogo from "@/assets/icons/LadderLogo.jsx";
import { navigationItems } from "@/config/navigation.js";

export default function Sidebar({
  activePage,
  setActivePage,
  setIsSidebarHovered,
  taskCount,
  progress,
  completed
}) {
  function navigate(event, page) {
    setActivePage(page);
    setIsSidebarHovered(false);
    event.currentTarget.blur();
  }

  return (
    <aside
      className="sidebar"
      onMouseEnter={() => setIsSidebarHovered(true)}
      onMouseLeave={() => setIsSidebarHovered(false)}
    >
      <div className="sidebar-brand"><LadderLogo size={32} /><span>Ladder</span></div>
      <div className="sidebar-section">
        <div className="workspace-label">Work</div>
        <nav className="nav-list">
          {navigationItems.map(({ label, icon: Icon }) => {
            const isActive = activePage === label;
            return (
              <motion.button
                key={label}
                type="button"
                className={`nav-item ${isActive ? "active" : ""}`}
                onClick={event => navigate(event, label)}
                title={label}
                whileTap={{ scale: 0.98 }}
                transition={{ duration: 0.14 }}
              >
                {isActive && (
                  <motion.div
                    layoutId="activeSidebarNav"
                    className="nav-active-pill"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                  />
                )}
                <span className="nav-icon-slot"><Icon size={16} /></span>
                <span className="nav-label">{label}</span>
                {label === "My Tasks" && <span className="nav-count">{taskCount}</span>}
              </motion.button>
            );
          })}
        </nav>
      </div>
      <div className="sidebar-section">
        <div className="workspace-label">Workspace</div>
        <motion.button
          type="button"
          className={`nav-item ${activePage === "Settings" ? "active" : ""}`}
          onClick={event => navigate(event, "Settings")}
          aria-current={activePage === "Settings" ? "page" : undefined}
          title="Settings"
          whileTap={{ scale: 0.98 }}
          transition={{ duration: 0.14 }}
        >
          <span className="nav-icon-slot"><Settings size={16} /></span>
          <span className="nav-label">Settings</span>
        </motion.button>
      </div>
      <div className="sidebar-spacer" />
      <div className="sidebar-footer-card">
        <strong>{progress}% complete</strong>
        <p>{completed} of {taskCount} tasks finished in your workspace.</p>
      </div>
    </aside>
  );
}
