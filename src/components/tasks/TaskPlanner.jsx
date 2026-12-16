import { useEffect, useMemo, useState } from "react";
import {
  CalendarDays, Check, ChevronLeft, ChevronRight, Clock3,
  Pencil, Plus, Trash2
} from "lucide-react";
import { getScheduleDays, toDateKey } from "@/utils/schedule.js";

const firstHour = 8;
const lastHour = 20;
const hourHeight = 64;
const hours = Array.from({ length: lastHour - firstHour }, (_, index) => firstHour + index);

function formatTime(hour, minute = 0) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseTime(value) {
  if (!value) return null;
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function timeLabel(value, timeFormat = "12-hour") {
  if (!value) return "";
  const [hour, minute] = value.split(":").map(Number);
  const date = new Date(2000, 0, 1, hour, minute);
  return date.toLocaleTimeString(undefined, { hour: timeFormat === "24-hour" ? "2-digit" : "numeric", minute: "2-digit", hour12: timeFormat !== "24-hour" });
}

function formatDate(value, options) {
  return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, options);
}

function dateRangeLabel(days) {
  if (days.length === 1) {
    return formatDate(toDateKey(days[0]), { month: "long", day: "numeric", year: "numeric" });
  }
  const first = days[0];
  const last = days[days.length - 1];
  if (first.getMonth() === last.getMonth()) {
    return `${first.toLocaleDateString(undefined, { month: "long" })} ${first.getDate()}-${last.getDate()}, ${last.getFullYear()}`;
  }
  return `${first.toLocaleDateString(undefined, { month: "short", day: "numeric" })} - ${last.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

function taskDateLabel(task, dateFormat = "MMM D, YYYY", timeFormat = "12-hour") {
  if (!task.dueDate) return "No date";
  const parsed = new Date(`${task.dueDate}T00:00:00`);
  const date = dateFormat === "YYYY-MM-DD"
    ? task.dueDate
    : dateFormat === "DD/MM/YYYY"
      ? `${String(parsed.getDate()).padStart(2, "0")}/${String(parsed.getMonth() + 1).padStart(2, "0")}/${parsed.getFullYear()}`
      : formatDate(task.dueDate, { month: "short", day: "numeric", year: "numeric" });
  return task.startTime && task.endTime
    ? `${date} · ${timeLabel(task.startTime, timeFormat)}-${timeLabel(task.endTime, timeFormat)}`
    : date;
}

function defaultListName(taskLists, task) {
  const taskList = taskLists.find(item => String(item.id) === String(task.listId));
  if (taskList?.isDefault && taskList.name === "Other") return "Default";
  if (!taskList && task.category === "Other") return "Default";
  return taskList?.name || task.category;
}

export default function TaskPlanner({
  tasks,
  allTasks,
  taskLists,
  selectedListId,
  onSelectList,
  onCreateList,
  onEditList,
  onDeleteList,
  onCreateTask,
  onEditTask,
  onDeleteTask,
  onToggleTask,
  onRescheduleTask,
  tasksLoading,
  statusFilter,
  onStatusFilterChange,
  priorityFilter,
  onPriorityFilterChange,
  weekStartsOn = "Monday",
  dateFormat = "MMM D, YYYY",
  timeFormat = "12-hour",
  defaultTaskDuration = "1h",
  taskDisplay = "List"
}) {
  const [view, setView] = useState(taskDisplay === "Board" ? "board" : "tasks");
  const [calendarMode, setCalendarMode] = useState("week");
  const [cursorDate, setCursorDate] = useState(() => new Date());
  const visibleTaskLists = taskLists.filter(taskList =>
    !(taskList.isDefault && taskList.name === "Other")
  );
  const days = useMemo(() => getScheduleDays(cursorDate, calendarMode, weekStartsOn), [cursorDate, calendarMode, weekStartsOn]);
  const visibleTasks = tasks.filter(task =>
    selectedListId === "all" || String(task.listId) === String(selectedListId)
  );
  const todayKey = toDateKey(new Date());
  const visibleListCount = allTasks.filter(task =>
    selectedListId === "all" || String(task.listId) === String(selectedListId)
  ).length;

  useEffect(() => {
    setView(taskDisplay === "Board" ? "board" : "tasks");
  }, [taskDisplay]);

  function moveCalendar(direction) {
    setCursorDate(current => {
      const next = new Date(current);
      next.setDate(next.getDate() + direction * (calendarMode === "week" ? 7 : 1));
      return next;
    });
  }

  function handleDrop(event, day, allDay = false) {
    event.preventDefault();
    const taskId = event.dataTransfer.getData("text/task-id");
    const task = visibleTasks.find(item => String(item.id) === taskId);
    if (!task) return;

    if (allDay) {
      onRescheduleTask(task, { dueDate: toDateKey(day), startTime: "", endTime: "" });
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();
    const offset = Math.max(0, event.clientY - bounds.top);
    const snappedTime = firstHour * 60 + Math.floor(offset / hourHeight * 2) * 30;
    const duration = task.startTime && task.endTime
      ? Math.max(30, parseTime(task.endTime) - parseTime(task.startTime))
      : defaultTaskDuration === "30m" ? 30 : defaultTaskDuration === "2h" ? 120 : 60;
    const startMinutes = Math.max(firstHour * 60, Math.min(lastHour * 60 - duration, snappedTime));
    const endMinutes = startMinutes + duration;
    onRescheduleTask(task, {
      dueDate: toDateKey(day),
      startTime: formatTime(Math.floor(startMinutes / 60), startMinutes % 60),
      endTime: formatTime(Math.floor(endMinutes / 60), endMinutes % 60)
    });
  }

  function beginDrag(event, task) {
    event.dataTransfer.setData("text/task-id", String(task.id));
    event.dataTransfer.effectAllowed = "move";
  }

  function renderEvent(task) {
    const start = parseTime(task.startTime);
    const end = parseTime(task.endTime);
    if (start === null || end === null || end <= firstHour * 60 || start >= lastHour * 60) return null;
    const clippedStart = Math.max(start, firstHour * 60);
    const clippedEnd = Math.min(end, lastHour * 60);
    const top = ((clippedStart - firstHour * 60) / 60) * hourHeight;
    const height = Math.max(34, ((clippedEnd - clippedStart) / 60) * hourHeight - 4);

    return (
      <button
        key={task.id}
        className={`schedule-event priority-${task.priority.toLowerCase()} ${task.status === "Completed" ? "is-complete" : ""}`}
        style={{ top, height }}
        draggable
        onDragStart={event => beginDrag(event, task)}
        onClick={() => onEditTask(task)}
        title={`${task.title} · ${timeLabel(task.startTime, timeFormat)}-${timeLabel(task.endTime, timeFormat)}`}
      >
        <strong>{task.title}</strong>
        <span>{timeLabel(task.startTime, timeFormat)}-{timeLabel(task.endTime, timeFormat)}</span>
      </button>
    );
  }

  return (
    <section className="my-task-planner">
      <div className="planner-view-tabs" role="tablist" aria-label="Task view">
        <button
          className={view === "tasks" ? "active" : ""}
          role="tab"
          aria-selected={view === "tasks"}
          onClick={() => setView("tasks")}
        >
          List
        </button>
        <button
          className={view === "board" ? "active" : ""}
          role="tab"
          aria-selected={view === "board"}
          onClick={() => setView("board")}
        >
          Board
        </button>
        <button
          className={view === "schedule" ? "active" : ""}
          role="tab"
          aria-selected={view === "schedule"}
          onClick={() => setView("schedule")}
        >
          <CalendarDays size={15}/> Scheduling
        </button>
      </div>

      <div className="planner-layout">
        <aside className="panel planner-lists" aria-label="Task lists">
          <div className="planner-list-section-title">YOUR TASKS</div>
          <button
            className={`planner-list-item ${selectedListId === "all" ? "active" : ""}`}
            onClick={() => onSelectList("all")}
          >
            <span className="planner-list-dot all-tasks-dot"/>
            <span>All tasks</span>
            <small>{allTasks.length}</small>
          </button>
          <div className="planner-list-section-title custom-list-heading">
            <span>LISTS</span>
            <button type="button" className="planner-add-list" onClick={onCreateList} aria-label="Create task list">
              <Plus size={15}/>
            </button>
          </div>
          <div className="planner-list-items">
            {visibleTaskLists.map(taskList => {
              const count = allTasks.filter(task => String(task.listId) === String(taskList.id)).length;
              return (
                <div className={`planner-list-wrap ${String(selectedListId) === String(taskList.id) ? "active" : ""}`} key={taskList.id}>
                  <button className="planner-list-item" onClick={() => onSelectList(String(taskList.id))}>
                    <span className="planner-list-dot"/>
                    <span className="planner-list-name">{taskList.name}</span>
                    <small>{count}</small>
                  </button>
                  {!taskList.isDefault && (
                    <div className="planner-list-actions">
                      <button type="button" aria-label={`Rename ${taskList.name}`} onClick={() => onEditList(taskList)}>
                        <Pencil size={13}/>
                      </button>
                      <button type="button" aria-label={`Delete ${taskList.name}`} onClick={() => onDeleteList(taskList)}>
                        <Trash2 size={13}/>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <button className="planner-add-list-button" onClick={onCreateList}>
            <Plus size={15}/> Add a task list
          </button>
          <div className="planner-list-footer">
            <span><Check size={13}/> {allTasks.filter(task => task.status === "Completed").length} completed</span>
            <span>{allTasks.filter(task => task.status !== "Completed").length} remaining</span>
          </div>
        </aside>

        <div className="panel planner-board">
          <div className="planner-board-toolbar">
            <div className="planner-board-title">
              <h2>{view === "schedule" ? "Scheduling" : selectedListId === "all" ? "All tasks" : taskLists.find(item => String(item.id) === String(selectedListId))?.name}</h2>
              <p>{view === "schedule" ? dateRangeLabel(days) : `${visibleListCount} ${visibleListCount === 1 ? "task" : "tasks"}`}</p>
            </div>
            {view !== "schedule" ? (
              <div className="planner-board-actions">
                <label className="filter-select">
                  <select aria-label="Filter by status" value={statusFilter} onChange={event => onStatusFilterChange(event.target.value)}>
                    <option>All</option><option>Pending</option><option>Completed</option>
                  </select>
                </label>
                <label className="filter-select">
                  <select aria-label="Filter by priority" value={priorityFilter} onChange={event => onPriorityFilterChange(event.target.value)}>
                    <option value="All">All priorities</option><option>High</option><option>Medium</option><option>Low</option>
                  </select>
                </label>
                <button className="primary-button" onClick={onCreateTask}><Plus size={16}/> Add task</button>
              </div>
            ) : (
              <div className="planner-calendar-controls">
                <button className="secondary-button planner-today-button" onClick={() => setCursorDate(new Date())}>Today</button>
                <div className="planner-date-arrows">
                  <button className="icon-button" aria-label="Previous period" onClick={() => moveCalendar(-1)}><ChevronLeft size={17}/></button>
                  <button className="icon-button" aria-label="Next period" onClick={() => moveCalendar(1)}><ChevronRight size={17}/></button>
                </div>
                <div className="planner-view-toggle" aria-label="Calendar range">
                  <button className={calendarMode === "week" ? "active" : ""} onClick={() => setCalendarMode("week")}>Week</button>
                  <button className={calendarMode === "day" ? "active" : ""} onClick={() => setCalendarMode("day")}>Day</button>
                </div>
                <button className="primary-button" onClick={onCreateTask}><Plus size={16}/> Add task</button>
              </div>
            )}
          </div>

          {view === "board" ? (
            <div className="planner-kanban">
              {["Pending", "Completed"].map(status => (
                <section className="planner-kanban-column" key={status}>
                  <header><strong>{status}</strong><span>{visibleTasks.filter(task => task.status === status).length}</span></header>
                  {visibleTasks.filter(task => task.status === status).map(task => (
                    <article className="planner-kanban-card" key={task.id}>
                      <div><span className="settings-tag">{task.priority}</span><button className="icon-button small" aria-label={`Edit ${task.title}`} onClick={() => onEditTask(task)}><Pencil size={13}/></button></div>
                      <button className="planner-task-copy" onClick={() => onEditTask(task)}><strong>{task.title}</strong><small>{task.description || "No description"}</small></button>
                      <footer><span>{taskDateLabel(task, dateFormat, timeFormat)}</span><button className="text-button" onClick={() => onToggleTask(task)}>{status === "Pending" ? "Complete" : "Reopen"}</button></footer>
                    </article>
                  ))}
                </section>
              ))}
            </div>
          ) : view === "tasks" ? (
            tasksLoading ? (
              <div className="empty-state" role="status">
                <div className="empty-icon"><Clock3 size={23}/></div>
                <h3>Loading your tasks</h3>
                <p>Your task list will appear here shortly.</p>
              </div>
            ) : visibleTasks.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon"><CalendarDays size={23}/></div>
                <h3>{allTasks.length ? "No matching tasks" : "Nothing on your list yet"}</h3>
                <p>{allTasks.length ? "Try another list or adjust the filters." : "Create a task to start planning your work."}</p>
                {!allTasks.length && <button className="text-button" onClick={onCreateTask}><Plus size={15}/> Create your first task</button>}
              </div>
            ) : (
              <div className="planner-table-wrap">
                <div className="planner-table-head">
                  <span>Task</span><span>List</span><span>Priority</span><span>Due</span><span>Status</span><span/>
                </div>
                {visibleTasks.map(task => (
                  <div className={`planner-task-row ${task.status === "Completed" ? "is-complete" : ""}`} key={task.id}>
                    <div className="planner-task-title">
                      <button className={`check-task ${task.status === "Completed" ? "checked" : ""}`} onClick={() => onToggleTask(task)} aria-label={`Mark ${task.title} ${task.status === "Completed" ? "pending" : "complete"}`}>
                        {task.status === "Completed" && <Check size={13}/>}
                      </button>
                      <button className="planner-task-copy" onClick={() => onEditTask(task)}>
                        <strong>{task.title}</strong>
                        <small>{task.description || "No description"}</small>
                      </button>
                    </div>
                    <span className="planner-task-list-name">{defaultListName(taskLists, task)}</span>
                    <span className={`priority-badge ${task.priority.toLowerCase()}`}>{task.priority}</span>
                    <span className="deadline-text">{taskDateLabel(task, dateFormat, timeFormat)}</span>
                    <span className={`status-badge ${task.status.toLowerCase()}`}>{task.status}</span>
                    <div className="planner-task-actions">
                      <button className="icon-button small" onClick={() => onEditTask(task)} aria-label={`Edit ${task.title}`}><Pencil size={14}/></button>
                      <button className="icon-button small delete-action" onClick={() => onDeleteTask(task)} aria-label={`Delete ${task.title}`}><Trash2 size={14}/></button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <div className={`planner-schedule ${calendarMode === "day" ? "day-view" : ""}`}>
              <div className="schedule-days-head">
                <div className="schedule-time-spacer"/>
                {days.map(day => {
                  const key = toDateKey(day);
                  return (
                    <div className={`schedule-day-heading ${key === todayKey ? "today" : ""}`} key={key}>
                      <span>{day.toLocaleDateString(undefined, { weekday: "short" })}</span>
                      <strong>{day.getDate()}</strong>
                    </div>
                  );
                })}
              </div>
              <div className="schedule-all-day-row">
                <span className="schedule-all-day-label">All day</span>
                {days.map(day => {
                  const key = toDateKey(day);
                  const allDayTasks = visibleTasks.filter(task => task.dueDate === key && !task.startTime);
                  return (
                    <div
                      className="schedule-all-day-cell"
                      key={key}
                      onDragOver={event => event.preventDefault()}
                      onDrop={event => handleDrop(event, day, true)}
                    >
                      {allDayTasks.map(task => (
                        <button
                          key={task.id}
                          draggable
                          onDragStart={event => beginDrag(event, task)}
                          onClick={() => onEditTask(task)}
                          className={`schedule-all-day-task ${task.status === "Completed" ? "is-complete" : ""}`}
                          title={task.title}
                        >
                          {task.title}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
              <div className="schedule-time-grid">
                <div className="schedule-time-axis">
                  {hours.map(hour => <span key={hour}>{timeFormat === "24-hour" ? `${String(hour).padStart(2, "0")}:00` : new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" })}</span>)}
                </div>
                {days.map(day => {
                  const key = toDateKey(day);
                  const scheduledTasks = visibleTasks.filter(task => task.dueDate === key && task.startTime && task.endTime);
                  return (
                    <div
                      className={`schedule-day-lane ${key === todayKey ? "today" : ""}`}
                      key={key}
                      onDragOver={event => event.preventDefault()}
                      onDrop={event => handleDrop(event, day)}
                    >
                      {hours.map(hour => <div className="schedule-hour-line" key={hour}/>)}
                      {scheduledTasks.map(task => renderEvent(task))}
                    </div>
                  );
                })}
              </div>
              {visibleTasks.some(task => task.dueDate && !days.some(day => toDateKey(day) === task.dueDate)) && (
                <p className="schedule-outside-note">Tasks outside this {calendarMode} are hidden. Use the date arrows to browse.</p>
              )}
              {visibleTasks.some(task =>
                days.some(day => toDateKey(day) === task.dueDate) &&
                task.startTime &&
                (parseTime(task.startTime) < firstHour * 60 || parseTime(task.endTime) > lastHour * 60)
              ) && (
                <p className="schedule-outside-note">Some tasks are outside the visible 8:00-20:00 time range.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
