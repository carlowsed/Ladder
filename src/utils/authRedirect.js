export function isPasswordRecoveryLocation(locationLike) {
  const hash = String(locationLike?.hash || "").replace(/^#/, "");
  const search = String(locationLike?.search || "").replace(/^\?/, "");
  const hashParams = new URLSearchParams(hash);
  const queryParams = new URLSearchParams(search);
  return hashParams.get("type") === "recovery" || queryParams.get("type") === "recovery";
}
