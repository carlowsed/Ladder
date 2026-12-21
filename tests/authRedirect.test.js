import assert from "node:assert/strict";
import { test } from "node:test";
import { isPasswordRecoveryLocation } from "../src/utils/authRedirect.js";

test("detects Supabase recovery callbacks in the URL hash", () => {
  assert.equal(isPasswordRecoveryLocation({
    hash: "#access_token=abc&refresh_token=def&type=recovery"
  }), true);
  assert.equal(isPasswordRecoveryLocation({
    search: "",
    hash: "#type=recovery"
  }), true);
});

test("detects Supabase recovery callbacks in the query string", () => {
  assert.equal(isPasswordRecoveryLocation({
    search: "?code=abc&type=recovery"
  }), true);
});

test("ignores normal sign-in callbacks and locations without recovery params", () => {
  assert.equal(isPasswordRecoveryLocation({
    hash: "#access_token=abc&refresh_token=def&type=signup"
  }), false);
  assert.equal(isPasswordRecoveryLocation({
    hash: "",
    search: ""
  }), false);
  assert.equal(isPasswordRecoveryLocation(null), false);
});
