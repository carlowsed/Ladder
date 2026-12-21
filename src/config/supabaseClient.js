import { createClient } from "@supabase/supabase-js";
import { isPasswordRecoveryLocation } from "../utils/authRedirect.js";

const environment = import.meta.env || {};
export const supabaseUrl = environment.VITE_SUPABASE_URL || "";
export const supabaseKey = environment.VITE_SUPABASE_ANON_KEY
  || environment.VITE_SUPABASE_PUBLISHABLE_KEY
  || "";
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);
export const isPasswordRecoveryRedirect = typeof window !== "undefined"
  && isPasswordRecoveryLocation(window.location);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true
      }
    })
  : null;

export function toAppUser(user) {
  if (!user) return null;
  const metadata = user.user_metadata || {};
  const email = user.email || "";
  return {
    id: user.id,
    username: metadata.username || email.split("@")[0] || "",
    email,
    full_name: metadata.full_name || metadata.name || "",
    avatar: metadata.avatar || metadata.avatar_url || metadata.picture || "",
    user_metadata: metadata,
    authProvider: "supabase"
  };
}
