import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanUsername,
  formatDisplayName,
  getUserEmail,
  getUserInitials,
  getWorkspaceTitle
} from "../src/utils/userProfile.js";

test("saved full names win over email and metadata precedes database profile name", () => {
  assert.equal(formatDisplayName({
    full_name: "Carlos",
    email: "23-50827@g.batstate-u.edu.ph",
    user_metadata: { full_name: "C. Reyes" }
  }), "C Reyes");
  assert.equal(formatDisplayName({
    full_name: "Carlos",
    email: "23-50827@g.batstate-u.edu.ph"
  }), "Carlos");
});

test("email fallback only formats the local part before at-sign", () => {
  assert.equal(formatDisplayName({ email: "carlowsed@gmail.com" }), "Carlowsed");
  assert.equal(formatDisplayName({ email: "don.carlos@gmail.com" }), "Don Carlos");
  assert.equal(formatDisplayName({ email: "", username: "23-50827@g.batstate-u.edu.ph" }), "23 50827");
});

test("email and username fallback preserve email and use clean username prefix", () => {
  const user = { email: "", username: "23-50827@g.batstate-u.edu.ph" };
  assert.equal(getUserEmail(user), user.username);
  assert.equal(cleanUsername(user), "23-50827");
});

test("avatar initials and workspace title use the clean display name", () => {
  assert.equal(getUserInitials("Carlos"), "CA");
  assert.equal(getUserInitials("Don Carlos"), "DC");
  assert.equal(getWorkspaceTitle("Don Carlos"), "Don Carlos' Workspace");
  assert.equal(getWorkspaceTitle("Carlos"), "Carlos' Workspace");
});
