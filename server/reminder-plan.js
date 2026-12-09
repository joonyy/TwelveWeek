import {
  addDays,
  hasScheduledTime,
  occurrenceLabel,
} from "../shared/domain.js";
import { readingRecordSchema } from "./schema.js";

export function eligibleReminder(item, tactic) {
  return !!(
    item?.date &&
    !item.extra &&
    tactic &&
    (!tactic.readingBook?.trim() ||
      readingRecordSchema.safeParse(item.readingRecord).success)
  );
}

export function reminderPlan(week, item, tactic, binding, today, active) {
  const archive =
    !active ||
    !eligibleReminder(item, tactic) ||
    (!item.completed && addDays(item.date, 1) < today);
  const time =
    item && hasScheduledTime(item) && item.time !== "09:00" ? item.time : null;
  const date = item?.date;
  const displayDate = time && time < "04:00" ? addDays(date, 1) : date;
  const completed = !!item?.completed;
  const revision = String(binding.revision);
  const id = binding.id;
  const label =
    item && tactic
      ? (tactic.title?.trim() || tactic.condition?.trim() || "실행") +
        " · " +
        occurrenceLabel(item, week.state.occurrences)
      : "";
  const context = [
    tactic?.goalTitle,
    tactic?.condition,
    time && date + " 회차 · " + time,
  ].filter(Boolean);
  return {
    id,
    revision,
    completed,
    archive,
    title: label,
    date: archive ? null : displayDate,
    notes: [
      "[TwelveWeek " +
        binding.profile_id +
        " " +
        id +
        " " +
        revision +
        " " +
        Number(completed) +
        "]",
      ...context.map((line) =>
        line.replace(/^\[(\/?TwelveWeek)(?=[ \]])/gim, "［$1"),
      ),
      "[/TwelveWeek]",
    ].join("\n"),
  };
}
