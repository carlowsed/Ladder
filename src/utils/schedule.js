export function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getScheduleDays(date, mode, weekStartsOn = "Monday") {
  const firstDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (mode === "day") return [firstDay];

  const startDay = weekStartsOn === "Sunday" ? 0 : 1;
  const offset = (firstDay.getDay() - startDay + 7) % 7;
  firstDay.setDate(firstDay.getDate() - offset);
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(firstDay);
    day.setDate(firstDay.getDate() + index);
    return day;
  });
}
