import { useEffect, useState } from "react";
import {
  Bell, CalendarDays, Check, CircleHelp, Download, FileJson, FileUp, LoaderCircle, Mail,
  ListChecks, LockKeyhole, Palette, Pencil, Plus, RotateCcw, Save, Shield, Trash2,
  UserRound, Zap
} from "lucide-react";
import {
  changePassword,
  deleteAccount,
  logoutOtherSessions,
  sendNotificationDigests,
  sendSupportFeedback,
  updateProfile
} from "@/services/taskService.js";
import { parseImportedTasks, tasksToCsv } from "@/utils/settingsData.js";
import { cleanUsername, formatDisplayName, getUserEmail } from "@/utils/userProfile.js";

const ACCOUNT_SECTIONS = [
  ["Profile & Account", UserRound],
  ["Privacy & Security", Shield]
];

const WORKSPACE_SECTIONS = [
  ["Appearance", Palette],
  ["Notifications", Bell],
  ["Date & Time", CalendarDays],
  ["Workspace & Productivity", Zap],
  ["Categories & Labels", ListChecks],
  ["Data Management", Download],
  ["Help & Support", CircleHelp]
];

function SettingCard({ title, description, children, className = "" }) {
  return (
    <section className={`settings-card ${className}`}>
      <header className="settings-card-heading">
        <div>
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
      </header>
      <div className="settings-card-content">{children}</div>
    </section>
  );
}

function SettingRow({ title, description, children }) {
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <strong>{title}</strong>
        {description && <span>{description}</span>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`settings-switch ${checked ? "is-on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span/>
    </button>
  );
}

function Select({ value, onChange, children, label }) {
  return (
    <select className="settings-select" aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {children}
    </select>
  );
}

function Field({ label, ...props }) {
  return <label className="settings-field"><span>{label}</span><input {...props}/></label>;
}

function SaveButton({ children = "Save changes", ...props }) {
  return <button type="submit" className="primary-button settings-save" {...props}><Save size={14}/>{children}</button>;
}

function initialsFor(name = "") {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? `${words[0][0]}${words.at(-1)[0]}` : (words[0] || "T").slice(0, 2)).toUpperCase();
}

function saveDownload(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function profileName(user) {
  return user?.full_name || user?.user_metadata?.full_name || user?.user_metadata?.name || "";
}

export default function SettingsView({
  scope = "workspace",
  user,
  tasks,
  taskLists,
  settings,
  onSettingsChange,
  onProfileUpdated,
  onAccountDeleted,
  onCreateList,
  onEditList,
  onDeleteList,
  onImportTasks,
  onRestoreTasks,
  onClearCompleted,
  onToast
}) {
  const sections = scope === "account" ? ACCOUNT_SECTIONS : WORKSPACE_SECTIONS;
  const [activeSection, setActiveSection] = useState(scope === "account" ? "Profile & Account" : "Appearance");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [fullName, setFullName] = useState(profileName(user));
  const [username, setUsername] = useState(cleanUsername(user));
  const [avatarDataUrl, setAvatarDataUrl] = useState(user?.avatar || settings.avatarDataUrl || "");
  const [passwordForm, setPasswordForm] = useState({ current_password: "", new_password: "", confirm: "" });
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [faq, setFaq] = useState("");
  const [notificationPermission, setNotificationPermission] = useState(
    typeof Notification === "undefined" ? "unsupported" : Notification.permission
  );
  const [digestSending, setDigestSending] = useState(false);

  useEffect(() => {
    setFullName(profileName(user));
    setUsername(cleanUsername(user));
    setAvatarDataUrl(user?.avatar || settings.avatarDataUrl || "");
  }, [user, settings.avatarDataUrl]);

  function patchSettings(patch) {
    onSettingsChange({ ...settings, ...patch });
    setNotice("Preferences saved");
    setError("");
  }

  async function submitProfile(event) {
    event.preventDefault();
    setError("");
    try {
      const updatedUser = await updateProfile({ full_name: fullName, username, avatar: avatarDataUrl });
      onProfileUpdated(updatedUser);
      patchSettings({ avatarDataUrl });
      setNotice("Profile saved");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function submitPassword(event) {
    event.preventDefault();
    setError("");
    if (passwordForm.new_password !== passwordForm.confirm) {
      setError("New passwords do not match.");
      return;
    }
    try {
      await changePassword(passwordForm);
      setPasswordForm({ current_password: "", new_password: "", confirm: "" });
      setNotice("Password updated");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function requestNotifications() {
    if (!("Notification" in window)) {
      setNotificationPermission("unsupported");
      setError("This browser does not support notifications.");
      return;
    }
    setNotificationPermission(await Notification.requestPermission());
  }

  async function sendDigests() {
    setError("");
    setNotice("");
    if (!user?.email) {
      setError("Sign in with an email address before sending digests.");
      return;
    }
    setDigestSending(true);
    try {
      const result = await sendNotificationDigests({
        email: user.email,
        tasks,
        weeklyGoal: settings.weeklyGoal
      });
      const counts = result.counts || {};
      const confirmation = `Sent 3 emails: ${counts.pending || 0} Pending, ${counts.overdue || 0} Overdue, ${counts.completed || 0} Completed`;
      if (onToast) onToast(confirmation);
      else setNotice(confirmation);
    } catch (requestError) {
      const errorMessage = requestError.message || "The email digests could not be sent.";
      if (onToast) onToast(errorMessage);
      else setError(errorMessage);
    } finally {
      setDigestSending(false);
    }
  }

  async function importFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError("");
    try {
      const imported = parseImportedTasks(await file.text(), file.name);
      if (!imported.length) throw new Error("No valid tasks were found in that file.");
      await onImportTasks(imported);
      setNotice(`${imported.length} task${imported.length === 1 ? "" : "s"} imported`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      event.target.value = "";
    }
  }

  function createSnapshot() {
    const snapshots = JSON.parse(localStorage.getItem("ladderSnapshots") || "[]");
    const snapshot = { createdAt: new Date().toISOString(), tasks, taskLists };
    localStorage.setItem("ladderSnapshots", JSON.stringify([snapshot, ...snapshots].slice(0, 10)));
    setNotice("Snapshot saved in this browser");
  }

  async function restoreSnapshot() {
    const snapshots = JSON.parse(localStorage.getItem("ladderSnapshots") || "[]");
    if (!snapshots.length) {
      setError("No snapshots are available in this browser.");
      return;
    }
    if (!window.confirm(`Restore the snapshot from ${new Date(snapshots[0].createdAt).toLocaleString()}? This replaces your current tasks.`)) return;
    try {
      await onRestoreTasks(snapshots[0]);
      setNotice("Snapshot restored");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function submitFeedback(event) {
    event.preventDefault();
    setError("");
    try {
      await sendSupportFeedback(feedbackMessage);
      setFeedbackMessage("");
      setNotice("Thanks—your feedback was sent.");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  async function confirmDeleteAccount() {
    if (deleteConfirmation !== "DELETE") return;
    if (!window.confirm("Permanently delete your account and all associated tasks?")) return;
    try {
      await deleteAccount();
      onAccountDeleted();
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  const notificationOptions = settings.notifications || {};
  const isMobileNotificationAvailable = notificationPermission === "default" || notificationPermission === "granted";

  return (
    <section className="settings-view">
      <header className="settings-page-heading">
        <div>
          <span>{scope === "account" ? "PERSONAL ACCOUNT" : "WORKSPACE PREFERENCES"}</span>
          <h2>{scope === "account" ? "Account settings" : "Workspace settings"}</h2>
          <p>{scope === "account" ? "Manage your profile and account security." : "Make Ladder work the way you do."}</p>
        </div>
        <div className="settings-save-status" role="status">{error ? <span className="settings-error">{error}</span> : notice && <><Check size={14}/>{notice}</>}</div>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map(([label, Icon]) => (
            <button
              key={label}
              type="button"
              className={activeSection === label ? "active" : ""}
              onClick={() => { setActiveSection(label); setNotice(""); setError(""); }}
            >
              <Icon size={16}/><span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {activeSection === "Profile & Account" && (
            <form onSubmit={submitProfile} className="settings-section">
              <SettingCard title="Profile & Account" description="Manage the name and account details shown across your workspace.">
                <div className="settings-avatar-editor">
                  {avatarDataUrl
                    ? <img src={avatarDataUrl} alt="Profile avatar preview"/>
                    : <span>{initialsFor(fullName || formatDisplayName(user))}</span>}
                  <label className="secondary-button">
                    Choose avatar
                    <input
                      type="file"
                      accept="image/*"
                      onChange={event => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        if (file.size > 1024 * 1024) { setError("Choose an image smaller than 1 MB."); return; }
                        const reader = new FileReader();
                        reader.onload = () => setAvatarDataUrl(String(reader.result));
                        reader.readAsDataURL(file);
                      }}
                    />
                  </label>
                  {avatarDataUrl && <button type="button" className="text-button" onClick={() => setAvatarDataUrl("")}>Remove</button>}
                </div>
                <div className="settings-form-grid">
                  <Field label="Full name" value={fullName} onChange={event => setFullName(event.target.value)} required maxLength={100}/>
                  <Field label="Username" value={username} onChange={event => setUsername(event.target.value)} required maxLength={80}/>
                  <label className="settings-field">
                    <span>Email address <small>Read only</small></span>
                    <input value={getUserEmail(user)} readOnly/>
                  </label>
                </div>
                <div className="settings-actions"><SaveButton/></div>
              </SettingCard>
            </form>
          )}

          {activeSection === "Appearance" && (
            <div className="settings-section">
              <SettingCard title="Appearance" description="Personalize the visual style and density of your workspace.">
                <SettingRow title="Theme mode" description="Choose light, dark, or follow your device preference.">
                  <Select label="Theme mode" value={settings.themeMode} onChange={themeMode => patchSettings({ themeMode })}>
                    <option value="light">Light mode</option><option value="dark">Dark mode</option><option value="system">System default</option>
                  </Select>
                </SettingRow>
                <SettingRow title="Accent contrast"><Select label="Accent contrast" value={settings.accentContrast} onChange={accentContrast => patchSettings({ accentContrast })}>
                  <option value="pure">Pure black &amp; white</option><option value="zinc">Zinc slate</option><option value="high">High contrast</option>
                </Select></SettingRow>
                <SettingRow title="Interface density"><Select label="Interface density" value={settings.density} onChange={density => patchSettings({ density })}>
                  <option value="compact">Compact</option><option value="comfortable">Comfortable</option>
                </Select></SettingRow>
                <SettingRow title="Font size"><Select label="Font size" value={settings.fontSize} onChange={fontSize => patchSettings({ fontSize })}>
                  <option value="small">Small</option><option value="default">Default</option><option value="large">Large</option>
                </Select></SettingRow>
                <SettingRow title="Reduce animations" description="Minimize interface motion and transitions.">
                  <Toggle label="Reduce animations" checked={settings.reduceAnimations} onChange={reduceAnimations => patchSettings({ reduceAnimations })}/>
                </SettingRow>
              </SettingCard>
            </div>
          )}

          {activeSection === "Notifications" && (
            <div className="settings-section">
              <SettingCard title="Notifications" description="Choose which reminders Ladder should show in this browser.">
                {[
                  ["taskReminders", "Task reminders", "Remind me about scheduled tasks."],
                  ["dueDateNotifications", "Due-date notifications", "Notify me when deadlines are approaching."],
                  ["overdueAlerts", "Overdue task alerts", "Surface tasks that have passed their deadline."],
                  ["dailySummary", "Daily productivity summary", "Show a daily summary when Ladder is open."]
                ].map(([key, title, description]) => (
                  <SettingRow key={key} title={title} description={description}>
                    <Toggle label={title} checked={Boolean(notificationOptions[key])} onChange={value => patchSettings({ notifications: { ...notificationOptions, [key]: value } })}/>
                  </SettingRow>
                ))}
                <SettingRow title="Upcoming deadline lead time">
                  <Select label="Deadline lead time" value={notificationOptions.leadTime || "1 hour"} onChange={leadTime => patchSettings({ notifications: { ...notificationOptions, leadTime } })}>
                    <option>15 mins</option><option>1 hour</option><option>1 day</option>
                  </Select>
                </SettingRow>
                <div className="settings-actions">
                  <button type="button" className="secondary-button" disabled={!isMobileNotificationAvailable} onClick={requestNotifications}>
                    <Bell size={14}/>{notificationPermission === "granted" ? "Notifications enabled" : notificationPermission === "denied" ? "Permission denied in browser" : "Request browser permission"}
                  </button>
                </div>
              </SettingCard>
              <SettingCard title="Email digests" description="Three monochrome summaries are sent only when you click the button. No scheduled or background email delivery.">
                <div className="settings-digest-list">
                  <div><strong>Pending Tasks</strong><span>Open tasks that are not overdue, with category, priority, and deadline.</span></div>
                  <div><strong>Overdue Alerts</strong><span>Overdue tasks ranked by the ML urgency score.</span></div>
                  <div><strong>Weekly Completion Goal</strong><span>Completed tasks, progress toward your {settings.weeklyGoal}-task goal, and a motivational note.</span></div>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="primary-button"
                    disabled={digestSending || !user?.email}
                    onClick={sendDigests}
                  >
                    {digestSending
                      ? <><LoaderCircle className="spin" size={14}/>Sending 3 emails…</>
                      : <><Mail size={14}/>Send Email Digests (3 Emails)</>}
                  </button>
                </div>
              </SettingCard>
            </div>
          )}

          {activeSection === "Date & Time" && (
            <div className="settings-section">
              <SettingCard title="Date & Time" description="Control how dates and schedules are displayed.">
                <SettingRow title="Date format"><Select label="Date format" value={settings.dateFormat} onChange={dateFormat => patchSettings({ dateFormat })}>
                  <option>MMM D, YYYY</option><option>YYYY-MM-DD</option><option>DD/MM/YYYY</option>
                </Select></SettingRow>
                <SettingRow title="Time format"><Select label="Time format" value={settings.timeFormat} onChange={timeFormat => patchSettings({ timeFormat })}>
                  <option>12-hour</option><option>24-hour</option>
                </Select></SettingRow>
                <SettingRow title="Timezone"><Select label="Timezone" value={settings.timezone} onChange={timezone => patchSettings({ timezone })}>
                  {["Asia/Manila", "UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Asia/Tokyo"].map(zone => <option key={zone}>{zone}</option>)}
                </Select></SettingRow>
                <SettingRow title="Week starts on"><Select label="Week starts on" value={settings.weekStartsOn} onChange={weekStartsOn => patchSettings({ weekStartsOn })}>
                  <option>Sunday</option><option>Monday</option>
                </Select></SettingRow>
                <SettingRow title="Default task duration"><Select label="Default task duration" value={settings.defaultTaskDuration} onChange={defaultTaskDuration => patchSettings({ defaultTaskDuration })}>
                  <option>30m</option><option>1h</option><option>2h</option>
                </Select></SettingRow>
              </SettingCard>
            </div>
          )}

          {activeSection === "Workspace & Productivity" && (
            <div className="settings-section">
              <SettingCard title="Workspace & Productivity" description="Set your starting view and personal productivity goals.">
                <SettingRow title="Default landing view"><Select label="Default landing view" value={settings.landingView} onChange={landingView => patchSettings({ landingView })}>
                  <option>Dashboard</option><option>My Tasks</option><option>Machine Learning</option>
                </Select></SettingRow>
                <SettingRow title="Default task display"><Select label="Default task display" value={settings.taskDisplay} onChange={taskDisplay => patchSettings({ taskDisplay })}>
                  <option>List</option><option>Board</option>
                </Select></SettingRow>
                <SettingRow title="Default task sorting"><Select label="Default task sorting" value={settings.taskSorting} onChange={taskSorting => patchSettings({ taskSorting })}>
                  <option>Deadline</option><option>AI Priority</option><option>Created Date</option>
                </Select></SettingRow>
                <SettingRow title="Default task priority"><Select label="Default task priority" value={settings.defaultPriority} onChange={defaultPriority => patchSettings({ defaultPriority })}>
                  <option>Low</option><option>Medium</option><option>High</option>
                </Select></SettingRow>
                <SettingRow title="Weekly completion goal" description={`${settings.weeklyGoal} tasks per week`}>
                  <input className="settings-range" aria-label="Weekly completion goal" type="range" min="1" max="50" value={settings.weeklyGoal} onChange={event => patchSettings({ weeklyGoal: Number(event.target.value) })}/>
                </SettingRow>
                <SettingRow title="Focus mode" description="Hide non-essential dashboard cards.">
                  <Toggle label="Focus mode" checked={settings.focusMode} onChange={focusMode => patchSettings({ focusMode })}/>
                </SettingRow>
              </SettingCard>
              <SettingCard title="Keyboard shortcuts" description="Quick actions available throughout Ladder.">
                <div className="settings-shortcut"><span>Search tasks</span><kbd>Ctrl K</kbd></div>
                <div className="settings-shortcut"><span>New task</span><kbd>N</kbd></div>
                <div className="settings-shortcut"><span>Dashboard / Tasks / ML / Settings</span><kbd>1 – 4</kbd></div>
              </SettingCard>
            </div>
          )}

          {activeSection === "Categories & Labels" && (
            <div className="settings-section">
              <SettingCard title="Categories & Labels" description="Manage the task lists used in the task editor and planner.">
                <SettingRow title="Default category"><Select label="Default category" value={settings.defaultCategory} onChange={defaultCategory => patchSettings({ defaultCategory })}>
                  {taskLists.filter(list => !(list.isDefault && list.name === "Other")).map(list => <option key={list.id} value={list.name}>{list.name}</option>)}
                  <option>Other</option>
                </Select></SettingRow>
                <div className="settings-label-list">
                  {taskLists.map(list => (
                    <div className="settings-label-item" key={list.id}>
                      <span className="settings-tag">{list.name}</span>
                      <div>
                        {!list.isDefault && <button type="button" className="icon-button small" aria-label={`Edit ${list.name}`} onClick={() => onEditList(list)}><Pencil size={13}/></button>}
                        {!list.isDefault && <button type="button" className="icon-button small" aria-label={`Delete ${list.name}`} onClick={() => onDeleteList(list)}><Trash2 size={13}/></button>}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="settings-actions"><button type="button" className="secondary-button" onClick={onCreateList}><Plus size={14}/>Create category</button></div>
              </SettingCard>
            </div>
          )}

          {activeSection === "Privacy & Security" && (
            <div className="settings-section">
              <SettingCard title="Change password" description="Use a unique password that you do not use elsewhere.">
                <form onSubmit={submitPassword} className="settings-form-grid">
                  <Field label="Current password" type="password" autoComplete="current-password" required value={passwordForm.current_password} onChange={event => setPasswordForm({ ...passwordForm, current_password: event.target.value })}/>
                  <Field label="New password (8+ characters)" type="password" autoComplete="new-password" minLength={8} required value={passwordForm.new_password} onChange={event => setPasswordForm({ ...passwordForm, new_password: event.target.value })}/>
                  <Field label="Confirm new password" type="password" autoComplete="new-password" minLength={8} required value={passwordForm.confirm} onChange={event => setPasswordForm({ ...passwordForm, confirm: event.target.value })}/>
                  <div className="settings-actions"><SaveButton>Update password</SaveButton></div>
                </form>
              </SettingCard>
              <SettingCard title="Active session" description="This browser is currently signed in to your Ladder account.">
                <div className="settings-session"><LockKeyhole size={17}/><div><strong>{navigator.userAgentData?.platform || navigator.platform || "Current device"}</strong><span>Browser session · active now</span></div><span className="settings-tag">This device</span></div>
                <div className="settings-actions">
                  <button type="button" className="secondary-button" onClick={async () => {
                    try { await logoutOtherSessions(); setNotice("Other sessions signed out"); }
                    catch (requestError) { setError(requestError.message); }
                  }}>Sign out all other sessions</button>
                </div>
              </SettingCard>
              <SettingCard title="Delete account" description="Permanently remove your account, task lists, and tasks." className="settings-danger-card">
                <div className="settings-danger-row"><Field label='Type DELETE to confirm' value={deleteConfirmation} onChange={event => setDeleteConfirmation(event.target.value)}/><button type="button" className="danger-button" disabled={deleteConfirmation !== "DELETE"} onClick={confirmDeleteAccount}><Trash2 size={14}/>Delete account</button></div>
              </SettingCard>
            </div>
          )}

          {activeSection === "Data Management" && (
            <div className="settings-section">
              <SettingCard title="Export data" description={`Download a copy of your ${tasks.length} current tasks.`}>
                <div className="settings-action-grid">
                  <button type="button" className="secondary-button" onClick={() => saveDownload("ladder-tasks.json", JSON.stringify({ exportedAt: new Date().toISOString(), tasks }, null, 2), "application/json")}><FileJson size={15}/>Export tasks as JSON</button>
                  <button type="button" className="secondary-button" onClick={() => saveDownload("ladder-tasks.csv", tasksToCsv(tasks), "text/csv;charset=utf-8")}><Download size={15}/>Export tasks as CSV</button>
                </div>
              </SettingCard>
              <SettingCard title="Import tasks" description="Import tasks from a Ladder JSON or CSV export. Invalid rows are skipped.">
                <label className="secondary-button settings-file-button"><FileUp size={15}/>Choose JSON or CSV file<input type="file" accept=".json,.csv,application/json,text/csv" onChange={importFile}/></label>
              </SettingCard>
              <SettingCard title="Backups & cleanup" description="Snapshots are stored locally in this browser.">
                <div className="settings-action-grid">
                  <button type="button" className="secondary-button" onClick={createSnapshot}><Save size={15}/>Create instant snapshot</button>
                  <button type="button" className="secondary-button" onClick={restoreSnapshot}><RotateCcw size={15}/>Restore latest snapshot</button>
                  <button type="button" className="secondary-button" onClick={onClearCompleted}><Trash2 size={15}/>Clear completed tasks</button>
                </div>
              </SettingCard>
            </div>
          )}

          {activeSection === "Help & Support" && (
            <div className="settings-section">
              <SettingCard title="Frequently asked questions">
                {[
                  ["priority", "How does ML priority scoring work?", "Ladder’s Random Forest model evaluates task text, category, and estimated duration to suggest a priority. Treat it as a recommendation."],
                  ["csv", "How do I import a CSV?", "Use a CSV with a header row containing title and deadline. Description, priority, category, status, and task times are optional."],
                  ["keys", "Which keyboard shortcuts are available?", "Ctrl+K focuses task search, N opens a new task, and 1–4 switch between Dashboard, My Tasks, Machine Learning, and Settings."]
                ].map(([id, question, answer]) => (
                  <button type="button" key={id} className="settings-faq" aria-expanded={faq === id} onClick={() => setFaq(faq === id ? "" : id)}>
                    <strong>{question}</strong>{faq === id && <span>{answer}</span>}
                  </button>
                ))}
              </SettingCard>
              <SettingCard title="Quick start guide" description="Create a task, set a deadline, then use My Tasks to plan your week. Use AI Predict in the task editor for a priority suggestion."/>
              <SettingCard title="Contact support">
                <form onSubmit={submitFeedback}>
                  <label className="settings-field"><span>Feedback or support request</span><textarea required maxLength={5000} rows={4} value={feedbackMessage} onChange={event => setFeedbackMessage(event.target.value)} placeholder="How can we help?"/></label>
                  <div className="settings-actions"><SaveButton>Send feedback</SaveButton></div>
                </form>
              </SettingCard>
              <SettingCard title="About Ladder">
                <div className="settings-about"><div><span>Version</span><strong>v1.0.0</strong></div><div><span>Technology</span><strong>React + Flask + Scikit-Learn RandomForest</strong></div><div><span>Build status</span><strong><Check size={14}/> Production build</strong></div></div>
              </SettingCard>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
