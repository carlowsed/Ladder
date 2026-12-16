function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function titleCase(value) {
  return value
    .replace(/[._-]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase()
    .replace(/(^|[\s'])\p{L}/gu, match => match.toLocaleUpperCase());
}

export function getUserEmail(user) {
  return nonEmptyString(user?.email) || (
    nonEmptyString(user?.username).includes("@") ? nonEmptyString(user.username) : ""
  );
}

export function cleanUsername(user) {
  const username = nonEmptyString(user?.username);
  if (username) return username.split("@")[0];
  const email = nonEmptyString(user?.email);
  return email ? email.split("@")[0] : "";
}

export function formatDisplayName(user) {
  const metadata = user?.user_metadata || user?.userMetadata || {};
  const source = nonEmptyString(metadata.full_name)
    || nonEmptyString(metadata.name)
    || nonEmptyString(user?.full_name)
    || nonEmptyString(user?.email).split("@")[0]
    || nonEmptyString(user?.username).split("@")[0]
    || "Ladder User";
  return titleCase(source);
}

export function getUserInitials(name = "") {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  return (parts.length > 1
    ? `${parts[0][0]}${parts.at(-1)[0]}`
    : (parts[0] || "T").slice(0, 2)
  ).toLocaleUpperCase();
}

export function getWorkspaceTitle(name) {
  const cleanName = nonEmptyString(name) || "Ladder";
  return `${cleanName}${cleanName.toLocaleLowerCase().endsWith("s") ? "'" : "'s"} Workspace`;
}
