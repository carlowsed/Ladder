import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity, CalendarDays, Check, CheckCircle2,
  ClipboardList, Clock3, Command, LayoutDashboard, ListTodo, LogIn, LogOut,
  Moon, Plus, Search, Settings, Shield, SlidersHorizontal, UserRound,
  Sparkles, Sun, Trash2, Pencil, X
} from "lucide-react";
import DashboardPage from "@/pages/Dashboard/DashboardPage.jsx";
import TaskPlanner from "@/pages/Tasks/TasksPage.jsx";
import SettingsView from "@/pages/Settings/SettingsPage.jsx";
import MlAnalyticsPanel from "@/pages/Analytics/AnalyticsPage.jsx";
import AuthLayout from "@/pages/Auth/AuthPage.jsx";
import Sidebar from "@/components/navigation/Sidebar.jsx";
import { navigationItems } from "@/config/navigation.js";
import {
  createTaskList as createTaskListRequest,
  createTask as createTaskRequest,
  getCurrentUser,
  getMlAnalytics,
  getTaskLists,
  getTasks,
  logout as logoutRequest,
  predictTaskPriority,
  repairSeededTaskRows,
  removeTaskList as removeTaskListRequest,
  removeTask,
  updateTaskList as updateTaskListRequest,
  updateTask as updateTaskRequest
} from "@/services/taskService.js";
import { loadSettings, saveSettings } from "@/utils/settingsStore.js";
import { getErrorMessage } from "@/utils/errorMessage.js";
import { formatDisplayName, getUserEmail, getUserInitials, getWorkspaceTitle } from "@/utils/userProfile.js";
import {
  clearGuestTasks,
  defaultGuestTaskLists,
  loadGuestTaskLists,
  loadGuestTasks,
  saveGuestTaskLists,
  saveGuestTasks
} from "@/utils/guestTaskStore.js";
import { isPasswordRecoveryRedirect, isSupabaseConfigured, supabase, toAppUser } from "@/config/supabaseClient.js";
import { notebookSeedTasks } from "@/utils/notebookDataset.js";
import { useIdleTimeout } from "@/hooks/useIdleTimeout.js";

const initialForm = {
  title: "", description: "", dueDate: "",
  priority: "Medium", category: "Work", listId: "",
  startTime: "", endTime: ""
};

const todayString = () => new Date().toISOString().slice(0, 10);

function findDefaultList(taskLists, category = "Work") {
  return taskLists.find(taskList => taskList.isDefault && taskList.name === category)
    || taskLists.find(taskList => taskList.isDefault && taskList.name === "Other")
    || taskLists.find(taskList => taskList.isDefault && taskList.name === "Work")
    || taskLists[0];
}

function isHiddenFallbackList(taskList) {
  return taskList.isDefault && taskList.name === "Other";
}

function normalizeGuestTasks(tasks, taskLists) {
  return tasks.map(task => ({
    ...task,
    listId: task.listId ?? findDefaultList(taskLists, task.category)?.id ?? null,
    startTime: task.startTime || "",
    endTime: task.endTime || ""
  }));
}

function dateLabel(value, format = "MMM D, YYYY") {
  if (!value) return "No deadline";
  const date = new Date(`${value}T00:00:00`);
  if (format === "YYYY-MM-DD") return value;
  if (format === "DD/MM/YYYY") {
    return `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}/${date.getFullYear()}`;
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function MainLayout() {
  const [settings, setSettings] = useState(() => loadSettings());
  const [tasks, setTasks] = useState([]);
  const [user, setUser] = useState(null);
  const [taskLists, setTaskLists] = useState([]);
  const [selectedListId, setSelectedListId] = useState("all");
  const [pendingUser, setPendingUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const [authOpen, setAuthOpen] = useState(false);
  const [passwordRecovery, setPasswordRecovery] = useState(() => isPasswordRecoveryRedirect);
  const [mergeLoading, setMergeLoading] = useState(false);
  const [activePage, setActivePage] = useState(() => loadSettings().landingView || "Dashboard");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [priorityFilter, setPriorityFilter] = useState("All");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState(null);
  const [listModalOpen, setListModalOpen] = useState(false);
  const [editingList, setEditingList] = useState(null);
  const [listFormName, setListFormName] = useState("");
  const [form, setForm] = useState(initialForm);
  const [predictingPriority, setPredictingPriority] = useState(false);
  const [predictionInfo, setPredictionInfo] = useState(null);
  const [predictionError, setPredictionError] = useState("");
  const [mlAnalytics, setMlAnalytics] = useState(null);
  const [mlLoading, setMlLoading] = useState(false);
  const [mlError, setMlError] = useState("");
  const [toast, setToast] = useState("");
  const [dark, setDark] = useState(() => {
    const loaded = loadSettings();
    return loaded.themeMode === "system"
      ? window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true
      : loaded.themeMode === "dark";
  });
  const [isSidebarHovered, setIsSidebarHovered] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const searchInputRef = useRef(null);
  const profileMenuRef = useRef(null);
  const passwordRecoveryRef = useRef(isPasswordRecoveryRedirect);

  const displayName = formatDisplayName(user);
  const currentWorkspaceTitle = user ? getWorkspaceTitle(displayName) : "Ladder Workspace";

  const {
    isWarningVisible: isIdleWarningVisible,
    secondsRemaining: idleSecondsRemaining,
    resetTimer: resetIdleTimer
  } = useIdleTimeout({
    enabled: Boolean(user),
    onTimeout: handleIdleTimeout
  });

  useEffect(() => {
    let active = true;
    async function loadFlaskSession() {
      try {
        const authenticatedUser = await getCurrentUser();
        if (active) {
          setUser(authenticatedUser);
          setAuthOpen(!authenticatedUser);
        }
      } catch (error) {
        if (active) setAuthMessage(`Could not connect to Ladder: ${error.message}`);
      } finally {
        if (active) setAuthLoading(false);
      }
    }

    if (!isSupabaseConfigured || !supabase) {
      loadFlaskSession();
      return () => { active = false; };
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY") {
        passwordRecoveryRef.current = true;
        setPasswordRecovery(true);
        setAuthMessage("");
        setAuthOpen(true);
        setAuthLoading(false);
        if (session?.user) setUser(toAppUser(session.user));
        return;
      }
      if (session?.user) {
        setUser(toAppUser(session.user));
        if (!passwordRecoveryRef.current) {
          setAuthOpen(false);
        }
        setAuthLoading(false);
        return;
      }
      if (event === "INITIAL_SESSION") {
        Promise.resolve().then(loadFlaskSession);
      } else if (event === "SIGNED_OUT") {
        passwordRecoveryRef.current = false;
        setPasswordRecovery(false);
        setUser(null);
        setAuthOpen(true);
        setAuthLoading(false);
      }
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      let guestLists;
      try {
        guestLists = loadGuestTaskLists();
      } catch (error) {
        setToast(error.message);
        guestLists = defaultGuestTaskLists.map(taskList => ({ ...taskList }));
      }
      setTaskLists(guestLists);
      try {
        const guestTasks = loadGuestTasks();
        setTasks(normalizeGuestTasks(guestTasks, guestLists));
      } catch (error) {
        setTasks([]);
        setToast(error.message);
      }
      setTasksLoading(false);
      return;
    }

    let active = true;
    setTasksLoading(true);
    Promise.all([getTasks(), getTaskLists()])
      .then(async ([serverTasks, serverLists]) => {
        const syncedTasks = await repairSeededTaskRows(serverTasks, notebookSeedTasks);
        if (active) {
          setTasks(syncedTasks);
          setTaskLists(serverLists);
        }
      })
      .catch(error => {
        if (!active) return;
        if (error.status === 401) {
          setUser(null);
          setAuthMessage("Your session has expired. Please log in again.");
        } else {
          setToast(error.message);
        }
      })
      .finally(() => {
        if (active) setTasksLoading(false);
      });
    return () => { active = false; };
  }, [user, authLoading]);

  useEffect(() => {
    if (!authOpen) return;
    function closeOnEscape(event) {
      if (event.key === "Escape") setAuthOpen(false);
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [authOpen]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (settings.themeMode !== "system" || !window.matchMedia) return undefined;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const syncTheme = event => setDark(event.matches);
    setDark(media.matches);
    media.addEventListener?.("change", syncTheme);
    return () => media.removeEventListener?.("change", syncTheme);
  }, [settings.themeMode]);

  function handleSettingsChange(nextSettings) {
    const saved = saveSettings(nextSettings);
    setSettings(saved);
    if (saved.themeMode !== "system") setDark(saved.themeMode === "dark");
    if (saved.landingView !== settings.landingView && ["Dashboard", "My Tasks", "Machine Learning"].includes(saved.landingView)) {
      setActivePage(saved.landingView);
    }
  }

  function toggleTheme() {
    const themeMode = dark ? "light" : "dark";
    handleSettingsChange({ ...settings, themeMode });
  }

  async function loadMlAnalytics() {
    setMlLoading(true);
    setMlError("");
    try {
      const payload = tasks.map(task => {
        const matchedList = taskLists.find(item => String(item.id) === String(task.listId));
        const scheduledMinutes = task.startTime && task.endTime
          ? Math.max(0, (Number(task.endTime.slice(0, 2)) * 60 + Number(task.endTime.slice(3, 5)))
            - (Number(task.startTime.slice(0, 2)) * 60 + Number(task.startTime.slice(3, 5))))
          : 0;
        return {
          id: task.id,
          title: task.title,
          description: task.description,
          list_name: matchedList ? matchedList.name : (task.category || "Other"),
          priority: task.priority,
          status: task.status,
          completed: task.status === "Completed",
          due_date: task.dueDate,
          start_time: task.startTime,
          end_time: task.endTime,
          estimated_minutes: task.estimatedHours
            ? task.estimatedHours * 60
            : scheduledMinutes || undefined
        };
      });
      const data = await getMlAnalytics(payload);
      setMlAnalytics(data);
    } catch (error) {
      setMlError(getErrorMessage(error, "Could not load ML analytics."));
    } finally {
      setMlLoading(false);
    }
  }

  useEffect(() => {
    function handleShortcut(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      const targetTag = event.target?.tagName?.toLowerCase();
      const isTyping = ["input", "textarea", "select"].includes(targetTag) || event.target?.isContentEditable;
      if (isTyping || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        openCreate();
        return;
      }
      const pages = { "1": "Dashboard", "2": "My Tasks", "3": "Machine Learning", "4": "Settings" };
      if (pages[event.key]) setActivePage(pages[event.key]);
    }
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    if (!profileMenuOpen) return;
    function closeProfileMenu(event) {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (event.type === "pointerdown" && profileMenuRef.current?.contains(event.target)) return;
      setProfileMenuOpen(false);
    }
    document.addEventListener("pointerdown", closeProfileMenu);
    window.addEventListener("keydown", closeProfileMenu);
    return () => {
      document.removeEventListener("pointerdown", closeProfileMenu);
      window.removeEventListener("keydown", closeProfileMenu);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (activePage !== "Machine Learning") return;
    loadMlAnalytics();
  }, [activePage, user, tasks, taskLists]);

  const completed = tasks.filter(t => t.status === "Completed").length;
  const pending = tasks.length - completed;
  const dueToday = tasks.filter(t => t.dueDate === todayString() && t.status !== "Completed").length;
  const progress = tasks.length ? Math.round((completed / tasks.length) * 100) : 0;
  const estimatedHours = Math.round(tasks.reduce((total, task) => {
    if (task.estimatedHours) return total + task.estimatedHours;
    if (task.startTime && task.endTime && task.endTime > task.startTime) {
      const [startH, startM] = task.startTime.split(":").map(Number);
      const [endH, endM] = task.endTime.split(":").map(Number);
      return total + Math.max(0, (endH * 60 + endM) - (startH * 60 + startM)) / 60;
    }
    return total + (task.status === "Completed" ? 0.5 : 0.25);
  }, 0));
  const attentionTasks = tasks.filter(task =>
    task.status !== "Completed" &&
    (task.priority === "High" ||
      (task.dueDate && task.dueDate < todayString()))
  ).length;

  const filteredTasks = useMemo(() => {
    return tasks.filter(task => {
      const text = `${task.title} ${task.description} ${task.category}`.toLowerCase();
      const matchesSearch = text.includes(search.toLowerCase());
      const matchesStatus = statusFilter === "All" || task.status === statusFilter;
      const matchesPriority = priorityFilter === "All" || task.priority === priorityFilter;
      const matchesPage =
        activePage === "My Tasks" ? true :
        activePage === "Dashboard" ? true : true;
      return matchesSearch && matchesStatus && matchesPriority && matchesPage;
    }).sort((a, b) => {
      if (settings.taskSorting === "AI Priority") {
        const rank = { High: 0, Medium: 1, Low: 2 };
        return (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3);
      }
      if (settings.taskSorting === "Created Date") {
        return Number(b.id) - Number(a.id);
      }
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.localeCompare(b.dueDate);
    });
  }, [tasks, search, statusFilter, priorityFilter, activePage, settings.taskSorting]);

  function openCreate() {
    if (!user) {
      setAuthMessage("");
      setAuthOpen(true);
      return;
    }
    setEditingTask(null);
    setPredictionInfo(null);
    setPredictionError("");
    setForm({
      ...initialForm,
      category: settings.defaultCategory || "Work",
      priority: settings.defaultPriority || "Medium",
      listId: selectedListId === "all" || selectedListId == null
        ? String(taskLists.find(item => item.name === settings.defaultCategory)?.id || "")
        : String(selectedListId)
    });
    setModalOpen(true);
  }

  function openEdit(task) {
    if (!user) {
      setAuthMessage("Please sign in to edit tasks.");
      setAuthOpen(true);
      return;
    }
    setEditingTask(task);
    setPredictionInfo(null);
    setPredictionError("");
    const taskList = taskLists.find(item => String(item.id) === String(task.listId));
    setForm({
      title: task.title,
      description: task.description || "",
      dueDate: task.dueDate || "",
      priority: task.priority || "Medium",
      category: task.category || "Work",
      listId: taskList && !isHiddenFallbackList(taskList) ? String(task.listId) : "",
      startTime: task.startTime || "",
      endTime: task.endTime || ""
    });
    setModalOpen(true);
  }

  function openListDialog(taskList = null) {
    setEditingList(taskList);
    setListFormName(taskList?.name || "");
    setListModalOpen(true);
  }

  function persistGuestTasks(nextTasks) {
    try {
      saveGuestTasks(nextTasks);
      setTasks(nextTasks);
      return true;
    } catch (error) {
      setToast(error.message);
      return false;
    }
  }

  function showRequestError(error) {
    if (error.status === 401) {
      setTasks([]);
      setUser(null);
      setAuthMessage("Your session has expired. Please log in again.");
      return;
    }
    setToast(getErrorMessage(error));
  }

  function computeEstimatedMinutes(startTime, endTime) {
    if (!startTime || !endTime || endTime <= startTime) {
      return settings.defaultTaskDuration === "30m" ? 30 : settings.defaultTaskDuration === "2h" ? 120 : 60;
    }
    const [startH, startM] = startTime.split(":").map(Number);
    const [endH, endM] = endTime.split(":").map(Number);
    const minutes = (endH * 60 + endM) - (startH * 60 + startM);
    return minutes > 0 ? minutes : 30;
  }

  async function handlePredictPriority() {
    if (!form.title.trim() && !form.description.trim()) {
      setPredictionError("Enter a title or description first.");
      return;
    }
    const selectedList = taskLists.find(item => String(item.id) === String(form.listId));
    const listName = selectedList ? selectedList.name : (form.category.trim() || "Work");
    const estimatedMinutes = computeEstimatedMinutes(form.startTime, form.endTime);

    setPredictingPriority(true);
    setPredictionError("");
    try {
      const result = await predictTaskPriority({
        title: form.title,
        description: form.description,
        listName,
        estimatedMinutes
      });
      setForm(prev => ({ ...prev, priority: result.priority }));
      setPredictionInfo({ priority: result.priority, confidence: result.confidence });
    } catch (error) {
      setPredictionError(getErrorMessage(error, "Could not predict priority."));
    } finally {
      setPredictingPriority(false);
    }
  }

  async function submitTask(event) {
    event.preventDefault();
    if (!user) {
      setModalOpen(false);
      setAuthMessage("Please sign in to create or edit tasks.");
      setAuthOpen(true);
      return;
    }
    if (!form.title.trim()) return;
    if (Boolean(form.startTime) !== Boolean(form.endTime)) {
      setToast("Add both a start and end time, or leave both blank.");
      return;
    }
    if (form.startTime && form.endTime <= form.startTime) {
      setToast("The end time must be later than the start time.");
      return;
    }
    try {
      const taskData = {
        ...form,
        title: form.title.trim(),
        category: form.category.trim() || "Other",
        listId: form.listId || findDefaultList(taskLists, "Other")?.id || "",
        startTime: form.startTime || "",
        endTime: form.endTime || ""
      };
      if (editingTask) {
        const savedTask = await updateTaskRequest(editingTask.id, taskData);
        setTasks(current => current.map(task => task.id === savedTask.id ? savedTask : task));
        setToast("Task updated successfully");
      } else {
        const savedTask = await createTaskRequest(taskData);
        setTasks(current => [savedTask, ...current]);
        setToast("New task added");
      }
      setModalOpen(false);
      setForm(initialForm);
    } catch (error) {
      showRequestError(error);
    }
  }

  async function submitTaskList(event) {
    event.preventDefault();
    const name = listFormName.trim();
    if (!name) return;
    if (taskLists.some(taskList =>
      taskList.id !== editingList?.id && taskList.name.toLowerCase() === name.toLowerCase()
    )) {
      setToast("A list with that name already exists.");
      return;
    }

    try {
      let savedList;
      if (user) {
        savedList = editingList
          ? await updateTaskListRequest(editingList.id, name)
          : await createTaskListRequest(name);
      } else {
        savedList = editingList
          ? { ...editingList, name }
          : { id: `guest-list-${window.crypto.randomUUID()}`, name, isDefault: false };
        const nextLists = editingList
          ? taskLists.map(taskList => taskList.id === editingList.id ? savedList : taskList)
          : [...taskLists, savedList];
        saveGuestTaskLists(nextLists);
        setTaskLists(nextLists);
      }

      if (user) {
        setTaskLists(current => editingList
          ? current.map(taskList => taskList.id === savedList.id ? savedList : taskList)
          : [...current, savedList]);
      }
      if (!editingList) setSelectedListId(String(savedList.id));
      setListModalOpen(false);
      setEditingList(null);
      setListFormName("");
      setToast(editingList ? "Task list renamed" : "Task list created");
    } catch (error) {
      showRequestError(error);
    }
  }

  async function deleteTaskList(taskList) {
    if (taskList.isDefault) return;
    if (tasks.some(task => String(task.listId) === String(taskList.id))) {
      setToast("Move or delete this list's tasks before deleting it.");
      return;
    }
    if (!window.confirm(`Delete the "${taskList.name}" list?`)) return;

    try {
      if (user) {
        await removeTaskListRequest(taskList.id);
      } else {
        const nextLists = taskLists.filter(item => item.id !== taskList.id);
        saveGuestTaskLists(nextLists);
        setTaskLists(nextLists);
      }
      if (String(selectedListId) === String(taskList.id)) setSelectedListId("all");
      if (user) setTaskLists(current => current.filter(item => item.id !== taskList.id));
      setToast("Task list deleted");
    } catch (error) {
      showRequestError(error);
    }
  }

  async function rescheduleTask(task, changes) {
    try {
      if (!user) {
        const nextTasks = tasks.map(item => item.id === task.id ? { ...item, ...changes } : item);
        if (persistGuestTasks(nextTasks)) setToast("Task rescheduled");
        return;
      }

      const savedTask = await updateTaskRequest(task.id, changes);
      setTasks(current => current.map(item => item.id === savedTask.id ? savedTask : item));
      setToast("Task rescheduled");
    } catch (error) {
      showRequestError(error);
    }
  }

  async function toggleTask(task) {
    const next = task.status === "Completed" ? "Pending" : "Completed";
    if (!user) {
      const nextTasks = tasks.map(item => item.id === task.id ? { ...item, status: next } : item);
      if (persistGuestTasks(nextTasks)) {
        setToast(next === "Completed" ? "Task marked as complete" : "Task moved to pending");
      }
      return;
    }

    const previousTasks = tasks;
    setTasks(current => current.map(item => item.id === task.id ? { ...item, status: next } : item));
    try {
      const savedTask = await updateTaskRequest(task.id, { status: next });
      setTasks(current => current.map(item => item.id === savedTask.id ? savedTask : item));
      setToast(next === "Completed" ? "Task marked as complete" : "Task moved to pending");
    } catch (error) {
      const previousTask = previousTasks.find(item => item.id === task.id);
      setTasks(current => current.map(item => item.id === task.id ? previousTask : item));
      showRequestError(error);
    }
  }

  async function deleteTask(task) {
    if (!window.confirm(`Delete "${task.title}"?`)) return;
    if (!user) {
      const nextTasks = tasks.filter(item => item.id !== task.id);
      if (persistGuestTasks(nextTasks)) setToast("Task deleted");
      return;
    }

    try {
      await removeTask(task.id);
      setTasks(current => current.filter(item => item.id !== task.id));
      setToast("Task deleted");
    } catch (error) {
      showRequestError(error);
    }
  }

  function clearSensitiveClientState() {
    passwordRecoveryRef.current = false;
    setPasswordRecovery(false);
    setTasks([]);
    setTaskLists([]);
    setMlAnalytics(null);
    setMlLoading(false);
    setMlError("");
    setPredictionInfo(null);
    setPredictionError("");
    setPendingUser(null);
    setModalOpen(false);
    setEditingTask(null);
    setListModalOpen(false);
    setEditingList(null);
    setListFormName("");
    setPredictingPriority(false);
    setForm(initialForm);
    setSearch("");
    setStatusFilter("All");
    setPriorityFilter("All");
    setProfileMenuOpen(false);
    setSelectedListId("all");
    setActivePage("Dashboard");
  }

  async function handleIdleTimeout() {
    let signOutRequest;
    try {
      if (isSupabaseConfigured && supabase) {
        signOutRequest = Promise.resolve(supabase.auth.signOut());
      }
    } catch {
      signOutRequest = null;
    }

    clearSensitiveClientState();
    setUser(null);
    setAuthMessage("");
    setAuthOpen(true);
    setToast("Signed out due to 5 minutes of inactivity.");

    try {
      await signOutRequest;
    } catch {
      // Continue clearing local state even if the auth provider is unreachable.
    }
    try {
      await logoutRequest();
    } catch {
      try {
        await fetch("/api/logout", {
          method: "POST",
          credentials: "same-origin",
          headers: { Accept: "application/json" }
        });
      } catch {
        // The local session is already cleared.
      }
    }
  }

  async function handleLogout() {
    try {
      await logoutRequest();
      clearSensitiveClientState();
      setUser(null);
      setAuthMessage("");
    } catch (error) {
      showRequestError(error);
    }
  }

  async function handleAuthenticated(authenticatedUser) {
    setAuthMessage("");
    try {
      const [freshUser, fetchedTasks, freshLists] = await Promise.all([
        getCurrentUser(),
        getTasks(),
        getTaskLists()
      ]);
      const freshTasks = await repairSeededTaskRows(fetchedTasks, notebookSeedTasks);
      const signedInUser = freshUser || authenticatedUser;
      passwordRecoveryRef.current = false;
      setPasswordRecovery(false);
      setAuthOpen(false);
      setSelectedListId("all");
      if (!user && tasks.length > 0) {
        setPendingUser(signedInUser);
        return;
      }
      setTasks(freshTasks);
      setTaskLists(freshLists);
      setUser(signedInUser);
    } catch (error) {
      setAuthMessage(error.message || "Signed in, but could not refresh your workspace.");
      setAuthOpen(true);
    }
  }

  function handleProfileUpdated(updatedUser) {
    setUser(current => ({ ...current, ...updatedUser }));
    setToast("Profile updated");
  }

  function handleAccountDeleted() {
    setUser(null);
    setTasks([]);
    setTaskLists(defaultGuestTaskLists.map(taskList => ({ ...taskList })));
    setActivePage("Dashboard");
    setAuthMessage("Your account has been deleted.");
    setAuthOpen(true);
  }

  async function importTasks(importedTasks) {
    if (!user) {
      const createdTasks = importedTasks.map(importedTask => {
        const taskList = taskLists.find(item => item.name.toLowerCase() === importedTask.category.toLowerCase())
          || findDefaultList(taskLists, importedTask.category);
        return {
          ...importedTask,
          id: `guest-task-${window.crypto.randomUUID()}`,
          listId: taskList?.id ?? null
        };
      });
      const nextTasks = [...createdTasks, ...tasks];
      if (!persistGuestTasks(nextTasks)) throw new Error("Imported tasks could not be saved in this browser.");
      return;
    }
    const created = [];
    try {
      for (const importedTask of importedTasks) {
        const taskList = taskLists.find(item => item.name.toLowerCase() === importedTask.category.toLowerCase());
        let savedTask = await createTaskRequest({
          ...importedTask,
          listId: taskList?.id || findDefaultList(taskLists, importedTask.category)?.id || ""
        });
        if (importedTask.status === "Completed") {
          savedTask = await updateTaskRequest(savedTask.id, { status: "Completed" });
        }
        created.push(savedTask);
      }
      setTasks(current => [...created, ...current]);
    } catch (error) {
      await Promise.allSettled(created.map(task => removeTask(task.id)));
      throw error;
    }
  }

  async function restoreTasks(snapshot) {
    if (!user) {
      const restoredTasks = (snapshot.tasks || []).map(snapshotTask => {
        const taskList = taskLists.find(item => item.name.toLowerCase() === String(snapshotTask.category || "").toLowerCase())
          || findDefaultList(taskLists, snapshotTask.category);
        return {
          ...snapshotTask,
          id: `guest-task-${window.crypto.randomUUID()}`,
          listId: taskList?.id ?? null,
          startTime: snapshotTask.startTime || "",
          endTime: snapshotTask.endTime || ""
        };
      });
      if (!persistGuestTasks(restoredTasks)) throw new Error("Snapshot could not be restored in this browser.");
      return;
    }
    const created = [];
    try {
      for (const snapshotTask of snapshot.tasks || []) {
        const taskList = taskLists.find(item => item.name.toLowerCase() === String(snapshotTask.category || "").toLowerCase());
        let savedTask = await createTaskRequest({
          title: snapshotTask.title,
          description: snapshotTask.description,
          dueDate: snapshotTask.dueDate,
          priority: snapshotTask.priority,
          category: snapshotTask.category,
          listId: taskList?.id || findDefaultList(taskLists, snapshotTask.category)?.id || "",
          startTime: snapshotTask.startTime || "",
          endTime: snapshotTask.endTime || ""
        });
        if (snapshotTask.status === "Completed") {
          savedTask = await updateTaskRequest(savedTask.id, { status: "Completed" });
        }
        created.push(savedTask);
      }
      await Promise.all(tasks.map(task => removeTask(task.id)));
      setTasks(created);
    } catch (error) {
      await Promise.allSettled(created.map(task => removeTask(task.id)));
      throw error;
    }
  }

  async function clearCompletedTasks() {
    const completedTasks = tasks.filter(task => task.status === "Completed");
    if (!completedTasks.length) {
      setToast("There are no completed tasks to clear.");
      return;
    }
    if (!window.confirm(`Delete ${completedTasks.length} completed task${completedTasks.length === 1 ? "" : "s"}?`)) return;
    try {
      if (user) await Promise.all(completedTasks.map(task => removeTask(task.id)));
      const remaining = tasks.filter(task => task.status !== "Completed");
      if (!user) saveGuestTasks(remaining);
      setTasks(remaining);
      setToast("Completed tasks cleared");
    } catch (error) {
      showRequestError(error);
    }
  }

  function keepGuestTasksSeparate() {
    setUser(pendingUser);
    setPendingUser(null);
    setSelectedListId("all");
  }

  async function mergeGuestTasks() {
    if (!pendingUser) return;

    setMergeLoading(true);
    const createdTasks = [];
    const createdLists = [];
    try {
      const accountLists = await getTaskLists();
      const listIds = new Map();
      for (const guestList of taskLists) {
        let accountList = accountLists.find(item =>
          item.name.toLowerCase() === guestList.name.toLowerCase()
        );
        if (!accountList) {
          accountList = await createTaskListRequest(guestList.name);
          accountLists.push(accountList);
          createdLists.push(accountList);
        }
        listIds.set(String(guestList.id), accountList.id);
      }

      for (const task of tasks) {
        const selectedList = listIds.get(String(task.listId))
          ?? findDefaultList(accountLists, task.category)?.id;
        const savedTask = await createTaskRequest({
          title: task.title,
          description: task.description,
          dueDate: task.dueDate,
          priority: task.priority,
          category: task.category,
          listId: selectedList,
          startTime: task.startTime || "",
          endTime: task.endTime || ""
        });
        createdTasks.push(savedTask);
        if (task.status !== savedTask.status) {
          await updateTaskRequest(savedTask.id, { status: task.status });
        }
      }
      clearGuestTasks();
      setUser(pendingUser);
      setPendingUser(null);
      setSelectedListId("all");
      setToast(`${createdTasks.length} guest ${createdTasks.length === 1 ? "task" : "tasks"} added to your account`);
    } catch (error) {
      const rollbackErrors = [];
      for (const task of createdTasks) {
        try {
          await removeTask(task.id);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      for (const taskList of createdLists.reverse()) {
        try {
          await removeTaskListRequest(taskList.id);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      setToast(rollbackErrors.length
        ? `${error.message} Some account data may remain; guest tasks were kept.`
        : error.message);
    } finally {
      setMergeLoading(false);
    }
  }

  const pageTitle = activePage === "Dashboard" ? "Your workspace" : activePage;
  const pageSubtitle = activePage === "Dashboard"
    ? "A clear view of what you need to get done."
    : activePage === "My Tasks"
      ? "Organize your work and plan it on the calendar."
      : activePage === "Account Settings"
        ? "Manage your personal account and security."
      : activePage === "Settings"
        ? "Configure your Ladder workspace."
        : `Keep your ${activePage.toLowerCase()} organized and up to date.`;
  const CurrentPageIcon = activePage === "Settings"
    ? Settings
    : activePage === "Account Settings"
      ? Shield
    : navigationItems.find(item => item.label === activePage)?.icon || LayoutDashboard;

  if (authLoading) {
    return <div className="app-shell auth-loading" role="status">Connecting to Ladder...</div>;
  }

  return (
    <div className={`app-shell ${dark ? "dark" : ""} ${isSidebarHovered ? "sidebar-hovered" : ""} ${activePage === "Machine Learning" ? "ml-only-page" : ""} density-${settings.density} font-${settings.fontSize} ${settings.focusMode ? "focus-mode" : ""} ${settings.reduceAnimations ? "reduce-animations" : ""} contrast-${settings.accentContrast}`}>
      <header className="topbar">
        <nav className="breadcrumb-trail" aria-label="Breadcrumb">
          <span className="breadcrumb-segment workspace-breadcrumb">
            <UserRound size={14} aria-hidden="true"/>
            <strong>{currentWorkspaceTitle}</strong>
            <span className="breadcrumb-badge">{user ? "WORKSPACE" : "FREE"}</span>
          </span>
            <span className="breadcrumb-divider workspace-divider" aria-hidden="true">/</span>
          <span className="breadcrumb-segment current-breadcrumb" aria-current="page">
            <CurrentPageIcon size={14} aria-hidden="true"/>
            <strong>{activePage}</strong>
            <span className="breadcrumb-badge active-badge">ACTIVE</span>
          </span>
        </nav>
        <div className="topbar-actions">
          <button className="primary-button topbar-add-task" onClick={openCreate}>
            <Plus size={14}/><span>Add task</span>
          </button>
          <label className="search-box topbar-search">
            <Search size={13}/>
            <input
              ref={searchInputRef}
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search..."
              aria-label="Search tasks"
            />
            <kbd className="kbd-shortcut">Ctrl K</kbd>
          </label>
          <button className="icon-button theme-toggle" onClick={toggleTheme} aria-label={`Switch to ${dark ? "light" : "dark"} mode`}>
            {dark ? <Sun size={15}/> : <Moon size={15}/>}
          </button>
          {user ? (
            <div className="profile-menu" ref={profileMenuRef}>
              <button
                type="button"
                className="profile-menu-trigger"
                onClick={() => setProfileMenuOpen(open => !open)}
                aria-label="Open account menu"
                aria-haspopup="menu"
                aria-expanded={profileMenuOpen}
                title={displayName}
              >
                <span className="avatar">
                  {user.avatar || settings.avatarDataUrl
                    ? <img src={user.avatar || settings.avatarDataUrl} alt=""/>
                    : getUserInitials(displayName)}
                </span>
              </button>
              <AnimatePresence>
                {profileMenuOpen && (
                  <motion.div
                    className="profile-dropdown"
                    role="menu"
                    initial={{ opacity: 0, y: -5, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -5, scale: 0.98 }}
                  >
                    <div className="profile-dropdown-details">
                      <strong>{displayName}</strong>
                      <span>{getUserEmail(user) || "No email address on file"}</span>
                      <small>{currentWorkspaceTitle}</small>
                    </div>
                    <div className="profile-dropdown-divider" role="separator"/>
                    <button
                      type="button"
                      role="menuitem"
                      className="profile-menu-item"
                      onClick={() => {
                        setActivePage("Account Settings");
                        setProfileMenuOpen(false);
                      }}
                    >
                      <Shield size={14}/> Account settings
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="profile-logout"
                      onClick={() => { setProfileMenuOpen(false); handleLogout(); }}
                    >
                      <LogOut size={14}/> Log out
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ) : (
            <button className="secondary-button topbar-login" onClick={() => { setAuthMessage(""); setAuthOpen(true); }}>
              <LogIn size={14}/><span>Log in</span>
            </button>
          )}
        </div>
      </header>
      <Sidebar
        activePage={activePage}
        setActivePage={setActivePage}
        setIsSidebarHovered={setIsSidebarHovered}
        taskCount={tasks.length}
        progress={progress}
        completed={completed}
      />

      <main className="main-area">
        <section className="page-content">
          {activePage !== "Settings" && activePage !== "Account Settings" && (
            <motion.div className="page-heading" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .35 }}>
              <div>
                <div className="eyebrow"><Sparkles size={13}/> YOUR WORKSPACE</div>
                <h1>{pageTitle}</h1>
                <p>{pageSubtitle}</p>
              </div>
            </motion.div>
          )}
          {authMessage && !user && <p className="guest-notice" role="status">{authMessage}</p>}
          <AnimatePresence mode="wait">
            <motion.div
              key={activePage}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              style={{ display: "flex", flexDirection: "column", gap: "20px" }}
            >
          {activePage === "Settings" || activePage === "Account Settings" ? (
            <SettingsView
              scope={activePage === "Account Settings" ? "account" : "workspace"}
              user={user}
              tasks={tasks}
              taskLists={taskLists}
              settings={settings}
              onSettingsChange={handleSettingsChange}
              onProfileUpdated={handleProfileUpdated}
              onAccountDeleted={handleAccountDeleted}
              onCreateList={() => openListDialog()}
              onEditList={openListDialog}
              onDeleteList={deleteTaskList}
              onImportTasks={importTasks}
              onRestoreTasks={restoreTasks}
              onClearCompleted={clearCompletedTasks}
              onToast={setToast}
            />
          ) : activePage === "My Tasks" ? (
            <TaskPlanner
              tasks={filteredTasks}
              allTasks={tasks}
              taskLists={taskLists}
              selectedListId={selectedListId}
              onSelectList={setSelectedListId}
              onCreateList={() => openListDialog()}
              onEditList={openListDialog}
              onDeleteList={deleteTaskList}
              onCreateTask={openCreate}
              onEditTask={openEdit}
              onDeleteTask={deleteTask}
              onToggleTask={toggleTask}
              onRescheduleTask={rescheduleTask}
              tasksLoading={tasksLoading}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              priorityFilter={priorityFilter}
              onPriorityFilterChange={setPriorityFilter}
              weekStartsOn={settings.weekStartsOn}
              dateFormat={settings.dateFormat}
              timeFormat={settings.timeFormat}
              defaultTaskDuration={settings.defaultTaskDuration}
              taskDisplay={settings.taskDisplay}
            />
          ) : (
            <>
          {activePage === "Dashboard" && (
            <DashboardPage
              tasks={tasks}
              completed={completed}
              progress={progress}
              estimatedHours={estimatedHours}
              attentionTasks={attentionTasks}
              dueToday={dueToday}
              weeklyGoal={settings.weeklyGoal}
            />
          )}

          {activePage === "Machine Learning" ? (
            <MlAnalyticsPanel
              analytics={mlAnalytics}
              loading={mlLoading}
              error={mlError}
              onRetry={loadMlAnalytics}
            />
          ) : null}

          <motion.section className="panel tasks-panel" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .34 }}>
            <div className="tasks-header">
              <div><h2>Your tasks</h2><p>{filteredTasks.length} {filteredTasks.length === 1 ? "task" : "tasks"} shown</p></div>
              <div className="filters">
                <label className="filter-select"><SlidersHorizontal size={15}/>
                  <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                    <option>All</option><option>Pending</option><option>Completed</option>
                  </select>
                </label>
                <label className="filter-select priority-filter">
                  <select value={priorityFilter} onChange={e => setPriorityFilter(e.target.value)}>
                    <option>All</option><option>High</option><option>Medium</option><option>Low</option>
                  </select>
                </label>
              </div>
            </div>

            {tasksLoading ? (
              <div className="empty-state" role="status">
                <div className="empty-icon"><ListTodo size={25}/></div>
                <h3>Loading your tasks</h3>
                <p>Your task list will appear here shortly.</p>
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon"><ListTodo size={25}/></div>
                <h3>{tasks.length === 0 ? "Nothing on your list yet" : "No matching tasks"}</h3>
                <p>{tasks.length === 0 ? "Add your first task and start making progress." : "Try changing your search or filters."}</p>
                {tasks.length === 0 && <button className="text-button" onClick={openCreate}><Plus size={15}/> Create your first task</button>}
              </div>
            ) : (
              <div className="task-list">
                 <div className="task-list-head">
                   <span>Task</span>
                   <span>Priority</span>
                   <span>Deadline</span>
                   <span>Status</span>
                   <span>Actions</span>
                 </div>
                <AnimatePresence initial={false}>
                  {filteredTasks.map(task => (
                    <motion.div className={`task-row ${task.status === "Completed" ? "is-complete" : ""}`} key={task.id}
                      layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -12, height: 0 }}
                      transition={{ duration: .22 }}>
                      <div className="task-main">
                        <button className={`check-task ${task.status === "Completed" ? "checked" : ""}`} onClick={() => toggleTask(task)} aria-label="Toggle task">
                          {task.status === "Completed" && <Check size={13}/>}
                        </button>
                        <div className="task-copy">
                          <strong>{task.title}</strong>
                          <div className="task-subline">
                            <span className="category-chip">{task.category || "Other"}</span>
                            {task.description && <span className="task-description">{task.description}</span>}
                          </div>
                        </div>
                      </div>
                      <div><span className={`priority-badge ${task.priority.toLowerCase()}`}>{task.priority}</span></div>
                       <div className="deadline-text">{dateLabel(task.dueDate, settings.dateFormat)}</div>
                      <div><span className={`status-badge ${task.status.toLowerCase()}`}>{task.status}</span></div>
                      <div className="row-actions">
                        <button className="icon-button small" onClick={() => openEdit(task)} aria-label="Edit task"><Pencil size={15}/></button>
                        <button className="icon-button small delete-action" onClick={() => deleteTask(task)} aria-label="Delete task"><Trash2 size={15}/></button>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </motion.section>
          <footer className="footer-note">Made to help you stay focused <span>·</span> Ladder</footer>
            </>
          )}
            </motion.div>
          </AnimatePresence>
        </section>
      </main>

      <AnimatePresence>
        {modalOpen && (
          <motion.div
            className="modal-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onMouseDown={e => e.target === e.currentTarget && setModalOpen(false)}
          >
            <motion.div
              className="task-modal"
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ type: "spring", stiffness: 380, damping: 30 }}
            >
            <div className="modal-header"><div><span className="modal-kicker">{editingTask ? "UPDATE TASK" : "NEW TASK"}</span><h2>{editingTask ? "Edit your task" : "Create a task"}</h2></div><button className="icon-button" onClick={() => setModalOpen(false)} aria-label="Close"><X size={19}/></button></div>
            <form onSubmit={submitTask}>
              <label className="form-field full"><span>Task title</span><input autoFocus required maxLength="100" placeholder="e.g. Finish project documentation" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })}/></label>
              <label className="form-field full"><span>Description <small>Optional</small></span><textarea rows="3" placeholder="Add a few details..." value={form.description} onChange={e => setForm({ ...form, description: e.target.value })}/></label>
              <div className="form-grid">
                <label className="form-field"><span>Deadline</span><input type="date" required value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })}/></label>
                <div className="form-field">
                  <span>Priority</span>
                  <div className="priority-predict-row">
                    <select
                      value={form.priority}
                      onChange={e => {
                        setForm({ ...form, priority: e.target.value });
                        setPredictionInfo(null);
                        setPredictionError("");
                      }}
                    >
                      <option>Low</option><option>Medium</option><option>High</option>
                    </select>
                    <motion.button
                      type="button"
                      className="secondary-button ai-predict-button"
                      onClick={handlePredictPriority}
                      disabled={predictingPriority}
                      initial={{ opacity: 0, scale: 0.96 }}
                      animate={{ opacity: 1, scale: 1 }}
                      whileHover={{ scale: 1.04 }}
                      whileTap={{ scale: 0.97 }}
                      transition={{ type: "spring", stiffness: 420, damping: 28 }}
                    >
                      {predictingPriority ? "Predicting..." : "✨ AI Predict"}
                    </motion.button>
                  </div>
                  <AnimatePresence>
                    {predictionInfo && (
                      <motion.div
                        key={`${predictionInfo.priority}-${predictionInfo.confidence}`}
                        className="ai-predict-result-pill"
                        initial={{ opacity: 0, scale: 0.9, y: 4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.94, y: 2 }}
                        transition={{ type: "spring", stiffness: 380, damping: 26 }}
                      >
                        <motion.span
                          className={`priority-badge ${predictionInfo.priority.toLowerCase()}`}
                          animate={{ scale: [1, 1.08, 1] }}
                          transition={{ duration: 0.45, ease: "easeOut" }}
                        >
                          {predictionInfo.priority}
                        </motion.span>
                        <small className="ai-confidence-note">
                          {predictionInfo.confidence}% confidence
                        </small>
                      </motion.div>
                    )}
                  </AnimatePresence>
                  {predictionError && (
                    <small className="ai-predict-error">{predictionError}</small>
                  )}
                </div>
                <label className="form-field"><span>Category</span><input maxLength="60" placeholder="Type a category" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}/></label>
                <label className="form-field"><span>Task list</span><select value={String(form.listId)} onChange={e => setForm({ ...form, listId: e.target.value })}>
                  <option value="">Default list</option>
                  {taskLists.filter(taskList => !isHiddenFallbackList(taskList)).map(taskList => <option key={taskList.id} value={String(taskList.id)}>{taskList.name}</option>)}
                </select></label>
                <label className="form-field"><span>Start time <small>Optional</small></span><input type="time" value={form.startTime} onChange={e => setForm({ ...form, startTime: e.target.value })}/></label>
                <label className="form-field"><span>End time <small>Optional</small></span><input type="time" value={form.endTime} onChange={e => setForm({ ...form, endTime: e.target.value })}/></label>
              </div>
              <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setModalOpen(false)}>Cancel</button><button type="submit" className="primary-button"><Plus size={16}/>{editingTask ? "Save changes" : "Add task"}</button></div>
            </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {listModalOpen && (
          <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && setListModalOpen(false)}>
            <motion.div
              className="task-modal list-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="list-dialog-title"
              initial={{ opacity: 0, y: 18, scale: .97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: .98 }}
            >
              <div className="modal-header">
                <div>
                  <span className="modal-kicker">{editingList ? "RENAME LIST" : "NEW LIST"}</span>
                  <h2 id="list-dialog-title">{editingList ? "Rename task list" : "Create a task list"}</h2>
                </div>
                <button className="icon-button" onClick={() => setListModalOpen(false)} aria-label="Close list dialog"><X size={19}/></button>
              </div>
              <form onSubmit={submitTaskList}>
                <label className="form-field">
                  <span>List name</span>
                  <input autoFocus required maxLength="50" value={listFormName} onChange={event => setListFormName(event.target.value)} placeholder="e.g. Marketing"/>
                </label>
                <div className="modal-actions">
                  <button type="button" className="secondary-button" onClick={() => setListModalOpen(false)}>Cancel</button>
                  <button type="submit" className="primary-button"><Plus size={16}/>{editingList ? "Save name" : "Create list"}</button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {user && isIdleWarningVisible && (
          <motion.div
            className="modal-backdrop idle-timeout-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <motion.div
              className="task-modal idle-timeout-modal"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="idle-timeout-title"
              aria-describedby="idle-timeout-description"
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ type: "spring", stiffness: 380, damping: 30 }}
            >
              <div className="idle-timeout-icon" aria-hidden="true"><Clock3 size={22} /></div>
              <h2 id="idle-timeout-title">Session expiring</h2>
              <p id="idle-timeout-description">You've been idle. Signing out in 30 seconds for your security.</p>
              <p className="idle-timeout-countdown" aria-live="polite">{idleSecondsRemaining}s</p>
              <button type="button" className="primary-button idle-timeout-button" onClick={resetIdleTimer} autoFocus>
                Stay Signed In
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && <motion.div className="toast" initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }}><CheckCircle2 size={17}/>{toast}</motion.div>}
      </AnimatePresence>

      <AnimatePresence>
        {authOpen && (
          <AuthLayout
            message={authMessage}
            recovery={passwordRecovery}
            onCancel={() => {
              passwordRecoveryRef.current = false;
              setPasswordRecovery(false);
              setAuthOpen(false);
            }}
            onAuthenticated={handleAuthenticated}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {pendingUser && (
          <div className="modal-backdrop merge-backdrop">
            <motion.div
              className="task-modal guest-merge-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="guest-merge-title"
              initial={{ opacity: 0, y: 18, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
            >
              <div className="modal-header">
                <div>
                  <span className="modal-kicker">GUEST TASKS</span>
                  <h2 id="guest-merge-title">Move your tasks to your account?</h2>
                </div>
              </div>
              <p className="merge-description">
                You have {tasks.length} task{tasks.length === 1 ? "" : "s"} saved in this browser. You can move them into your account or keep them separate here.
              </p>
              <div className="merge-actions">
                <button className="secondary-button" disabled={mergeLoading} onClick={keepGuestTasksSeparate}>
                  Keep separate
                </button>
                <button className="primary-button" disabled={mergeLoading} onClick={mergeGuestTasks}>
                  {mergeLoading ? "Moving tasks..." : "Move to account"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default MainLayout;
