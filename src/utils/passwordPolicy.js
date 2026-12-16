export const PASSWORD_REQUIREMENTS = [
  {
    id: "length",
    label: "At least 8 characters",
    test: value => value.length >= 8
  },
  {
    id: "uppercase",
    label: "At least one uppercase letter",
    test: value => /[A-Z]/.test(value)
  },
  {
    id: "lowercase",
    label: "At least one lowercase letter",
    test: value => /[a-z]/.test(value)
  },
  {
    id: "number",
    label: "At least one number",
    test: value => /[0-9]/.test(value)
  },
  {
    id: "special",
    label: "At least one special character",
    test: value => /[^A-Za-z0-9\s]/.test(value)
  }
];

export const PASSWORD_REQUIREMENTS_MESSAGE =
  "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a special character.";

export function evaluatePasswordStrength(password = "") {
  const value = typeof password === "string" ? password : String(password ?? "");
  return PASSWORD_REQUIREMENTS.map(requirement => ({
    id: requirement.id,
    label: requirement.label,
    met: requirement.test(value)
  }));
}

export function isStrongPassword(password = "") {
  return evaluatePasswordStrength(password).every(requirement => requirement.met);
}
