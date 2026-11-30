import { addDays } from "./domain.js";

export const todayEventTitle = "오늘 준비";
export const todayFields = [
  ["lunch", "점심"],
  ["firstAction", "기상 후 첫 행동"],
];

export function calendarDate(instant = new Date()) {
  return new Date(+instant + 9 * 3600000).toISOString().slice(0, 10);
}

export function todayCalendarRange(date) {
  return {
    start: new Date(date + "T00:00:00+09:00").toISOString(),
    end: new Date(addDays(date, 1) + "T00:00:00+09:00").toISOString(),
  };
}

export function readTodayEvent(events, range) {
  const matching = events.filter(
    (event) =>
      event.allDay &&
      event.start === range.start &&
      event.title.trim() === todayEventTitle,
  );
  if (matching.length !== 1)
    return { status: matching.length ? "multiple" : "missing" };

  const fields = {};
  const lines = (matching[0].description || "").split(/\r?\n/);
  for (const [key, label] of todayFields) {
    const prefix = new RegExp("^\\s*" + label + "\\s*[·:：]\\s*(.*)$");
    for (const line of lines) {
      const value = line.match(prefix)?.[1].trim();
      if (value) {
        fields[key] = value.slice(0, 500);
        break;
      }
    }
  }
  return { status: "found", fields };
}
