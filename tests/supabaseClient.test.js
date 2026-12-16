import assert from "node:assert/strict";
import { test } from "node:test";
import { toAppUser } from "../src/config/supabaseClient.js";

test("Google OAuth metadata hydrates the Ladder name, username, and profile photo", () => {
  assert.deepEqual(toAppUser({
    id: "user-uuid",
    email: "carlos@example.com",
    user_metadata: {
      name: "Carlos Reyes",
      picture: "https://example.com/carlos.png"
    }
  }), {
    id: "user-uuid",
    username: "carlos",
    email: "carlos@example.com",
    full_name: "Carlos Reyes",
    avatar: "https://example.com/carlos.png",
    user_metadata: {
      name: "Carlos Reyes",
      picture: "https://example.com/carlos.png"
    },
    authProvider: "supabase"
  });
});

test("explicit Google full_name and avatar_url metadata take precedence", () => {
  const user = toAppUser({
    id: "user-uuid",
    email: "carlos@example.com",
    user_metadata: {
      full_name: "Carlos",
      name: "Other Name",
      avatar_url: "https://example.com/avatar.png",
      picture: "https://example.com/picture.png"
    }
  });
  assert.equal(user.full_name, "Carlos");
  assert.equal(user.avatar, "https://example.com/avatar.png");
});
