function toReadableValue(value, fallback = "") {
  if (typeof value === "string") {
    const text = value.trim();
    return text && text !== "[object Object]" ? value : fallback;
  }
  if (value === null || value === undefined) return fallback;
  if (value instanceof Error) {
    return toReadableValue(value.message, fallback);
  }
  if (typeof value === "object") {
    try {
      const serialized = JSON.stringify(value);
      if (serialized && serialized !== "{}" && serialized !== "null") {
        return serialized;
      }
    } catch {
      return fallback;
    }
    return fallback;
  }
  const text = String(value);
  return text && text !== "[object Object]" ? text : fallback;
}

export function getErrorMessage(err, fallback = "Something went wrong.") {
  if (typeof err === "string") {
    return toReadableValue(err, fallback);
  }
  if (err === null || err === undefined) return fallback;

  if (typeof err === "object") {
    const candidate = err?.error || err?.message;
    if (candidate !== undefined && candidate !== null && candidate !== "") {
      const candidateText = toReadableValue(candidate, "");
      if (candidateText) return candidateText;
    }
    const serialized = toReadableValue(err, "");
    if (serialized) return serialized;
    return fallback;
  }

  return toReadableValue(err, fallback);
}
