import { evaluationDate } from "../shared/domain.js";
import { readingRecordSchema } from "./schema.js";

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function applyCompletion(state, o, input, now) {
  if (!o.date) fail(400, "실행 날짜를 먼저 배치해주세요.");
  if (input.completed) {
    const tactic = state.tactics.find((t) => t.id === o.tacticId);
    if (input.readingRecord && !tactic.readingBook?.trim())
      fail(400, "독서 전술에만 독서 기록을 남길 수 있어요.");
    if (tactic.readingBook?.trim()) {
      const record = input.readingRecord ?? o.readingRecord;
      if (!record) fail(400, "책·단원과 한 줄 생각을 남긴 뒤 완료해주세요.");
      o.readingRecord = readingRecordSchema.parse(record);
    }
    const instant = new Date(input.executedAt ?? now());
    if (+instant > +now() + 60000)
      fail(400, "미래의 실행을 완료로 기록할 수 없어요.");
    if (evaluationDate(instant) !== o.date)
      fail(
        400,
        "실제 실행 시각이 계획한 평가 날짜와 달라요. 날짜와 시각을 확인해주세요.",
      );
    o.completed = true;
    o.executedAt = instant.toISOString();
  } else {
    o.completed = false;
    o.executedAt = null;
  }
}
