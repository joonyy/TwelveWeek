import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { applyVisionItems, visionItems } from "../shared/vision-links.js";
import { z } from "zod";
import { transaction } from "./db.js";
import { currentWeek, scoreWeek, weekStart } from "../shared/domain.js";
import { modelWeekFor } from "../shared/planning.js";
import { VISION_GUIDANCE } from "../shared/vision-ai.js";
export const failAI = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
export function createVisionService({ pool, now = () => new Date() }) {
  const owned = async (db, profileId, cycleId, lock = false) => {
    z.uuid().parse(cycleId);
    const row = (
      await db.query(
        `SELECT * FROM cycles WHERE id=$1 AND profile_id=$2${lock ? " FOR UPDATE" : ""}`,
        [cycleId, profileId],
      )
    ).rows[0];
    if (!row) failAI(404, "주기를 찾을 수 없어요.");
    return row;
  };
  const permissions = async (db, cycleId) =>
    (
      await db.query(
        'SELECT allow_write AS "allowWrite", allow_three_year_write AS "allowThreeYearWrite" FROM ai_vision_permissions WHERE cycle_id=$1',
        [cycleId],
      )
    ).rows[0] ?? { allowWrite: false, allowThreeYearWrite: false };
  const permission = async (db, cycleId) =>
    (await permissions(db, cycleId)).allowWrite;
  const savePlan = async (db, cycleId, plan) =>
    (
      await db.query(
        "UPDATE cycles SET plan=$1,version=version+1,updated_at=$2 WHERE id=$3 RETURNING *",
        [JSON.stringify(plan), now(), cycleId],
      )
    ).rows[0];
  const write = async (
    db,
    {
      profileId,
      cycleId,
      version,
      vision,
      field = "longVision",
      actor,
      conversationId = null,
      requirePermission = true,
    },
  ) => {
    z.string().max(6000).parse(vision);
    z.enum(["longVision", "personalVision", "careerVision"]).parse(field);
    const cycle = await owned(db, profileId, cycleId, true);
    if (cycle.status === "complete")
      failAI(409, "마친 주기의 비전은 변경할 수 없어요.");
    if (cycle.version !== version)
      failAI(
        409,
        "비전이나 계획이 변경됐어요. 최신 내용을 확인한 뒤 다시 반영해주세요.",
      );
    const isLong = field === "longVision";
    if (requirePermission) {
      const allowed = await permissions(db, cycleId);
      if (!(isLong ? allowed.allowWrite : allowed.allowThreeYearWrite))
        failAI(403, "해당 비전의 수정 권한이 없거나 철회됐어요.");
    }
    if (cycle.plan[field] === vision) return { cycle, edit: null };
    const beforeItems = isLong
      ? null
      : visionItems(cycle.plan[field], cycle.plan.visionItems?.[field]);
    const afterItems = isLong ? null : visionItems(vision, beforeItems);
    const next = isLong
      ? { ...cycle.plan, longVision: vision }
      : applyVisionItems(cycle.plan, field, afterItems);
    const editId = randomUUID();
    const changed = await savePlan(db, cycleId, next);
    const edit = (
      await db.query(
        "INSERT INTO ai_vision_edits(id,cycle_id,profile_id,conversation_id,actor,before_text,after_text,from_version,to_version,created_at,field,before_items,after_items) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *",
        [
          editId,
          cycleId,
          profileId,
          conversationId,
          actor,
          cycle.plan[field],
          vision,
          cycle.version,
          changed.version,
          now(),
          field,
          beforeItems && JSON.stringify(beforeItems),
          afterItems && JSON.stringify(afterItems),
        ],
      )
    ).rows[0];
    await db.query(
      "INSERT INTO changes(profile_id,cycle_id,kind,detail) VALUES($1,$2,'vision.ai_updated',$3)",
      [
        profileId,
        cycleId,
        JSON.stringify({
          editId,
          actor,
          field,
          before: cycle.plan[field],
          after: vision,
          fromVersion: cycle.version,
        }),
      ],
    );
    return { cycle: changed, edit };
  };
  return {
    owned,
    permission,
    write,
    async context(profileId, cycleId, includeThreeYear = false) {
      const cycle = await owned(pool, profileId, cycleId);
      const { allowWrite, allowThreeYearWrite } = await permissions(
        pool,
        cycleId,
      );
      return {
        cycleId,
        title: cycle.title,
        version: cycle.version,
        longVision: cycle.plan.longVision,
        allowWrite,
        ...(includeThreeYear && { allowThreeYearWrite }),
        guidance: VISION_GUIDANCE,
      };
    },
    async cyclePlan(profileId, cycleId, requestedWeek, hasThreeYearWrite) {
      return transaction(pool, async (db) => {
        await db.query(
          "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        const cycle = await owned(db, profileId, cycleId);
        const todayWeek = currentWeek(
          cycle.start_date,
          now(),
          cycle.week_count,
        );
        const current =
          todayWeek >= 1 && todayWeek <= cycle.week_count ? todayWeek : null;
        const number = requestedWeek ?? current;
        if (number != null && (number < 1 || number > cycle.week_count))
          failAI(400, "이 주기에 포함된 주차를 선택해주세요.");

        let week = null;
        if (number != null) {
          const { rows } = await db.query(
            "SELECT state,version FROM weeks WHERE cycle_id=$1 AND number=$2",
            [cycleId, number],
          );
          const saved = rows[0];
          week = {
            number,
            start: weekStart(cycle.start_date, number),
            modelWeek: modelWeekFor(cycle.plan, number),
            version: saved?.version ?? null,
            state: saved?.state ?? null,
            score: saved ? scoreWeek(saved.state) : null,
          };
        }
        return {
          cycleId,
          title: cycle.title,
          status: cycle.status,
          version: cycle.version,
          startDate: cycle.start_date,
          weekCount: cycle.week_count,
          currentWeek: current,
          allowThreeYearWrite:
            hasThreeYearWrite &&
            cycle.status !== "complete" &&
            (await permissions(db, cycleId)).allowThreeYearWrite,
          plan: cycle.plan,
          reflection: cycle.reflection,
          week,
        };
      });
    },
    async grant(profileId, cycleId, { allowWrite, allowThreeYearWrite }) {
      return transaction(pool, async (db) => {
        const cycle = await owned(db, profileId, cycleId, true);
        if ((allowWrite || allowThreeYearWrite) && cycle.status === "complete")
          failAI(409, "마친 주기에 수정 권한을 줄 수 없어요.");
        return (
          await db.query(
            `INSERT INTO ai_vision_permissions(cycle_id,allow_write,allow_three_year_write,updated_at)
           VALUES($1,COALESCE($2,false),COALESCE($3,false),$4)
           ON CONFLICT(cycle_id) DO UPDATE SET
             allow_write=COALESCE($2,ai_vision_permissions.allow_write),
             allow_three_year_write=COALESCE($3,ai_vision_permissions.allow_three_year_write),
             updated_at=$4
           RETURNING allow_write AS "allowWrite", allow_three_year_write AS "allowThreeYearWrite"`,
            [cycleId, allowWrite, allowThreeYearWrite, now()],
          )
        ).rows[0];
      });
    },
    async edits(profileId, cycleId) {
      await owned(pool, profileId, cycleId);
      return (
        await pool.query(
          "SELECT * FROM ai_vision_edits WHERE cycle_id=$1 ORDER BY to_version DESC LIMIT 30",
          [cycleId],
        )
      ).rows;
    },
    async apply(input) {
      return transaction(pool, (db) => write(db, input));
    },
    async undo(profileId, cycleId, editId, version) {
      return transaction(pool, async (db) => {
        const cycle = await owned(db, profileId, cycleId, true);
        const edit = (
          await db.query(
            "SELECT * FROM ai_vision_edits WHERE id=$1 AND cycle_id=$2 AND profile_id=$3 FOR UPDATE",
            [z.uuid().parse(editId), cycleId, profileId],
          )
        ).rows[0];
        if (!edit) failAI(404, "수정 기록을 찾을 수 없어요.");
        if (
          cycle.status === "complete" ||
          edit.undone_at ||
          cycle.version !== version ||
          cycle.plan[edit.field] !== edit.after_text ||
          (edit.after_items &&
            !isDeepStrictEqual(
              cycle.plan.visionItems?.[edit.field],
              edit.after_items,
            ))
        )
          failAI(
            409,
            "이후 비전이 변경됐어요. 최신 수정부터 되돌리거나 내용을 직접 편집해주세요.",
          );
        const plan =
          edit.field === "longVision"
            ? { ...cycle.plan, longVision: edit.before_text }
            : applyVisionItems(cycle.plan, edit.field, edit.before_items);
        const changed = await savePlan(db, cycleId, plan);
        await db.query("UPDATE ai_vision_edits SET undone_at=$1 WHERE id=$2", [
          now(),
          editId,
        ]);
        await db.query(
          "INSERT INTO changes(profile_id,cycle_id,kind,detail) VALUES($1,$2,'vision.ai_undone',$3)",
          [
            profileId,
            cycleId,
            JSON.stringify({ editId, fromVersion: cycle.version }),
          ],
        );
        return changed;
      });
    },
  };
}
