import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Check, X } from "lucide-react";
import { login, register } from "@/services/taskService.js";
import { isSupabaseConfigured, supabase, toAppUser } from "@/config/supabaseClient.js";
import LadderLogo from "@/assets/icons/LadderLogo.jsx";
import {
  evaluatePasswordStrength,
  isStrongPassword,
  PASSWORD_REQUIREMENTS_MESSAGE
} from "@/utils/passwordPolicy.js";

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 60 * 1000;

export default function AuthLayout({ onAuthenticated, message, onCancel, recovery = false }) {
  const [mode, setMode] = useState(() => recovery ? "recovery" : "login");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntil, setLockoutUntil] = useState(0);
  const [lockoutRemaining, setLockoutRemaining] = useState(0);

  const isRegistering = mode === "register";
  const isForgot = mode === "forgot";
  const isRecovery = mode === "recovery";
  const isLogin = mode === "login";
  const isLoginLocked = isLogin && lockoutRemaining > 0;
  const passwordChecks = evaluatePasswordStrength(password);
  const isPasswordStrong = isStrongPassword(password);

  useEffect(() => {
    if (!recovery) return;
    setMode("recovery");
    setError("");
    setNotice("");
    setPassword("");
    setConfirm("");
  }, [recovery]);

  useEffect(() => {
    if (!lockoutUntil) return undefined;

    function updateLockoutCountdown() {
      const remaining = Math.max(0, Math.ceil((lockoutUntil - Date.now()) / 1000));
      setLockoutRemaining(remaining);
      if (remaining <= 0) {
        setLockoutUntil(0);
        setFailedAttempts(0);
      }
    }

    updateLockoutCountdown();
    const intervalId = window.setInterval(updateLockoutCountdown, 250);
    return () => window.clearInterval(intervalId);
  }, [lockoutUntil]);

  function switchMode(nextMode) {
    setError("");
    setNotice("");
    setPassword("");
    setConfirm("");
    if (nextMode === "forgot") {
      setResetEmail(current => current || username);
    }
    setMode(nextMode);
  }

  async function submit(event) {
    event.preventDefault();
    if (isLoginLocked) return;
    setError("");
    setNotice("");

    if (isForgot) {
      if (!supabase) {
        setError("Password reset is unavailable right now.");
        return;
      }
      const targetEmail = resetEmail.trim();
      if (!targetEmail) {
        setError("Enter your email address.");
        return;
      }
      setSubmitting(true);
      try {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(targetEmail, {
          redirectTo: window.location.origin
        });
        if (resetError) throw resetError;
        setNotice("If an account exists for that email, a password reset link is on its way.");
      } catch (requestError) {
        setError(requestError.message || "Could not send the password reset email.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (isRecovery) {
      if (!supabase) {
        setError("Password reset is unavailable right now.");
        return;
      }
      if (!isPasswordStrong) {
        setError(PASSWORD_REQUIREMENTS_MESSAGE);
        return;
      }
      if (password !== confirm) {
        setError("Passwords do not match!");
        return;
      }
      setSubmitting(true);
      try {
        const { data, error: updateError } = await supabase.auth.updateUser({ password });
        if (updateError) throw updateError;
        await onAuthenticated(toAppUser(data?.user));
      } catch (requestError) {
        setError(requestError.message || "Could not update your password.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (isRegistering) {
      if (!isPasswordStrong) {
        setError(PASSWORD_REQUIREMENTS_MESSAGE);
        return;
      }
      if (password !== confirm) {
        setError("Passwords do not match!");
        return;
      }
    }

    setSubmitting(true);
    try {
      const user = isRegistering
        ? await register({ username, email, full_name: fullName, password, confirm })
        : await login({ username, password });
      setFailedAttempts(0);
      setLockoutUntil(0);
      setLockoutRemaining(0);
      await onAuthenticated(user);
    } catch (requestError) {
      if (mode === "login") {
        const nextAttempts = failedAttempts + 1;
        setFailedAttempts(nextAttempts);
        if (nextAttempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
          setLockoutUntil(Date.now() + LOGIN_LOCKOUT_MS);
          setLockoutRemaining(Math.ceil(LOGIN_LOCKOUT_MS / 1000));
          setError("");
        } else {
          setError(requestError.message || "Invalid username or password.");
        }
      } else {
        setError(requestError.message || "Could not create your account.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function signInWithOAuth(provider, providerName) {
    if (!supabase) return;
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider,
        options: { redirectTo: window.location.origin }
      });
      if (oauthError) throw oauthError;
    } catch (oauthError) {
      setError(oauthError.message || `${providerName} sign-in could not be started.`);
      setSubmitting(false);
    }
  }

  async function signInWithGoogle() {
    await signInWithOAuth("google", "Google");
  }

  async function signInWithFacebook() {
    await signInWithOAuth("facebook", "Facebook");
  }

  const title = isRecovery
    ? "Choose a new password"
    : isForgot
      ? "Reset your password"
      : isRegistering
        ? "Create your account"
        : "Welcome back";
  const description = isRecovery
    ? "Enter a new password for your account."
    : isForgot
      ? "Enter your email and we'll send you a link to reset your password."
      : isRegistering
        ? "Create an account to sync your tasks across devices."
        : "Log in to access your saved account tasks.";
  const submitLabel = isLoginLocked
    ? `Locked — try again in ${lockoutRemaining}s`
    : submitting
      ? isForgot
        ? "Sending..."
        : isRecovery
          ? "Updating..."
          : "Please wait..."
      : isForgot
        ? "Send reset link"
        : isRecovery
          ? "Update password"
          : isRegistering
            ? "Create account"
            : "Log in";
  const showOAuth = isLogin || isRegistering;
  const showPasswordChecklist = isRegistering || isRecovery;

  return (
    <motion.div
      className="auth-modal-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={event => event.target === event.currentTarget && onCancel()}
    >
      <motion.main
        className="auth-card auth-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
      >
        <button className="icon-button auth-close" type="button" onClick={onCancel} aria-label="Close sign in">
          <X size={18} />
        </button>
        <div className="brand auth-brand"><LadderLogo size={36} /><span>Ladder</span></div>
        <h1 id="auth-title">{title}</h1>
        <p className="auth-description">{description}</p>
        {message && <p className="auth-message" role="status">{message}</p>}
        {error && !isLoginLocked && <p className="auth-error" role="alert">{error}</p>}
        {isLoginLocked && (
          <p className="auth-error auth-lockout" role="alert">
            Too many failed sign-in attempts. Try again in {lockoutRemaining}s.
          </p>
        )}
        {notice && <p className="auth-message" role="status">{notice}</p>}
        {showOAuth && (
          <>
            <button className="auth-google-button" type="button" disabled={submitting || !isSupabaseConfigured} onClick={signInWithGoogle}>
              <svg className="google-g-icon" viewBox="0 0 48 48" role="img" aria-label="Google">
                <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.9 6.1-15Z" />
                <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2A20 20 0 0 0 24 44Z" />
                <path fill="#FBBC05" d="M12.6 27.6a12 12 0 0 1 0-7.2v-5.2H5.8a20 20 0 0 0 0 17.6l6.8-5.2Z" />
                <path fill="#EA4335" d="M24 12c3 0 5.7 1 7.8 3.1l5.9-5.9C34.1 5.8 29.5 4 24 4A20 20 0 0 0 5.8 15.2l6.8 5.2C14.2 15.6 18.7 12 24 12Z" />
              </svg>
              Continue with Google
            </button>
            <button className="auth-facebook-button" type="button" disabled={submitting || !isSupabaseConfigured} onClick={signInWithFacebook}>
              <svg className="facebook-f-icon" viewBox="0 0 24 24" role="img" aria-label="Facebook">
                <path fill="#1877F2" d="M24 12.073C24 5.405 18.627 0 12 0S0 5.405 0 12.073C0 18.1 4.388 23.094 10.125 24v-8.437H7.078v-3.49h3.047v-2.66c0-3.026 1.792-4.697 4.533-4.697 1.312 0 2.686.236 2.686.236v2.971H15.83c-1.491 0-1.956.93-1.956 1.886v2.264h3.328l-.532 3.49h-2.796V24C19.612 23.094 24 18.1 24 12.073Z" />
              </svg>
              Continue with Facebook
            </button>
            <div className="auth-email-divider"><span>or continue with email</span></div>
          </>
        )}
        <form className="auth-form" onSubmit={submit}>
          {isForgot ? (
            <label>
              <span>Email address</span>
              <input
                type="email"
                autoComplete="email"
                required
                autoFocus
                value={resetEmail}
                onChange={event => setResetEmail(event.target.value)}
              />
            </label>
          ) : isRecovery ? (
            <>
              <label>
                <span>New password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  autoFocus
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                />
              </label>
              <ul className="password-checklist" aria-label="Password requirements">
                {passwordChecks.map(check => (
                  <li key={check.id} className={check.met ? "is-met" : "is-unmet"}>
                    <span className="password-check-icon" aria-hidden="true">
                      {check.met ? <Check size={11} /> : <X size={11} />}
                    </span>
                    {check.label}
                  </li>
                ))}
              </ul>
              <label>
                <span>Confirm new password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirm}
                  onChange={event => setConfirm(event.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                <span>{isRegistering ? "Username" : isSupabaseConfigured ? "Email address" : "Username"}</span>
                <input
                  type={!isRegistering && isSupabaseConfigured ? "email" : "text"}
                  autoComplete={isRegistering ? "username" : isSupabaseConfigured ? "email" : "username"}
                  required
                  value={username}
                  onChange={event => setUsername(event.target.value)}
                />
              </label>
              {isRegistering && <label><span>Full name</span><input autoComplete="name" value={fullName} onChange={event => setFullName(event.target.value)} /></label>}
              {isRegistering && <label><span>Email</span><input type="email" autoComplete="email" required={isSupabaseConfigured} value={email} onChange={event => setEmail(event.target.value)} /></label>}
              <label>
                <span>Password</span>
                <input
                  type="password"
                  autoComplete={isRegistering ? "new-password" : "current-password"}
                  minLength={isRegistering ? 8 : undefined}
                  required
                  value={password}
                  onChange={event => setPassword(event.target.value)}
                />
              </label>
              {showPasswordChecklist && (
                <ul className="password-checklist" aria-label="Password requirements">
                  {passwordChecks.map(check => (
                    <li key={check.id} className={check.met ? "is-met" : "is-unmet"}>
                      <span className="password-check-icon" aria-hidden="true">
                        {check.met ? <Check size={11} /> : <X size={11} />}
                      </span>
                      {check.label}
                    </li>
                  ))}
                </ul>
              )}
              {isRegistering && <label><span>Confirm password</span><input type="password" autoComplete="new-password" required value={confirm} onChange={event => setConfirm(event.target.value)} /></label>}
              {isLogin && isSupabaseConfigured && (
                <button type="button" className="auth-forgot-link" onClick={() => switchMode("forgot")}>
                  Forgot password?
                </button>
              )}
            </>
          )}
          <button className="primary-button auth-submit" disabled={submitting || isLoginLocked}>
            {submitLabel}
          </button>
        </form>
        {isForgot && (
          <p className="auth-switch">
            Remember your password?
            <button type="button" onClick={() => switchMode("login")}>
              Back to log in
            </button>
          </p>
        )}
        {!isForgot && !isRecovery && (
          <>
            <p className="auth-switch">
              {isRegistering ? "Already have an account?" : "New to Ladder?"}
              <button type="button" onClick={() => switchMode(isRegistering ? "login" : "register")}>
                {isRegistering ? "Log in" : "Create account"}
              </button>
            </p>
            <button className="auth-continue" type="button" onClick={onCancel}>Continue as guest</button>
          </>
        )}
        {isRecovery && (
          <button className="auth-continue" type="button" onClick={onCancel}>Continue to Ladder</button>
        )}
      </motion.main>
    </motion.div>
  );
}
