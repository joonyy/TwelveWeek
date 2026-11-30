import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAppleEvents } from "../server/apple-calendar.js";
import {
  calendarDate,
  todayCalendarRange,
  readTodayEvent,
} from "../shared/calendar-today.js";

test("calendar today follows Korean midnight and extracts only the two labeled fields", () => {
  assert.equal(calendarDate(new Date("2026-10-06T14:59:59Z")), "2026-10-06");
  assert.equal(calendarDate(new Date("2026-10-06T15:00:00Z")), "2026-10-07");
  const range = todayCalendarRange("2026-10-07");
  assert.deepEqual(range, {
    start: "2026-10-06T15:00:00.000Z",
    end: "2026-10-07T15:00:00.000Z",
  });
  const event = {
    title: "오늘 준비",
    allDay: true,
    start: range.start,
    description:
      "점심 · 카레 2인분\r\n개인 메모: 비공개\r\n기상 후 첫 행동： 준비한 곡 틀기",
  };
  assert.deepEqual(
    readTodayEvent([event, { ...event, allDay: false }], range),
    {
      status: "found",
      fields: { lunch: "카레 2인분", firstAction: "준비한 곡 틀기" },
    },
  );
  assert.deepEqual(readTodayEvent([event, event], range), {
    status: "multiple",
  });
  assert.deepEqual(readTodayEvent([{ ...event, start: range.end }], range), {
    status: "missing",
  });
});

test("calendar description is only included when the caller opts in to the matching all-day title", () => {
  const data = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:today-test",
    "DTSTAMP:20261001T000000Z",
    "DTSTART;VALUE=DATE:20261007",
    "DTEND;VALUE=DATE:20261008",
    "SUMMARY:오늘 준비",
    "DESCRIPTION:점심 · 카레\\n기상 후 첫 행동 · 곡 선택",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const args = [
    [{ data }],
    { id: "study", name: "개인" },
    todayCalendarRange("2026-10-07"),
  ];
  assert.equal("description" in parseAppleEvents(...args)[0], false);
  assert.equal(
    "description" in
      parseAppleEvents(...args, { descriptionForTitle: "다른 제목" })[0],
    false,
  );
  assert.match(
    parseAppleEvents(...args, { descriptionForTitle: "오늘 준비" })[0]
      .description,
    /^점심 · 카레\n기상 후 첫 행동 · 곡 선택$/,
  );
});
