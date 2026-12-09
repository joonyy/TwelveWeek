import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { addDays, currentWeek, evaluationDate } from "../shared/domain.js";
import { transaction } from "./db.js";
import { applyCompletion } from "./completion.js";
import { eligibleReminder, reminderPlan } from "./reminder-plan.js";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const error = (status, message) =>
  Object.assign(new Error(message), { status });
const root = "/api/reminders";
const uuid = z.uuid().transform((id) => id.toLowerCase());
const checkedTime = z.union([z.iso.datetime({ offset: true }), z.literal("")]);
const observation = z.object({
  id: uuid,
  revision: z.string().regex(/^[1-9]\d{0,15}$/),
  completed: z.boolean(),
  checkedAt: checkedTime,
  baseDone: z.boolean(),
});
const syncInput = z.object({
  run: uuid,
  items: z.array(observation).max(10000),
  withdrawn: z.array(observation).max(10000).default([]),
});
const ackInput = z.object({
  run: uuid,
  materialized: z.array(uuid).max(10000),
});
const resolveInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("dismiss") }),
  z.object({
    action: z.literal("correct"),
    executedAt: z.iso.datetime({ offset: true }),
  }),
]);

async function device(db, req) {
  const token = req
    .get("Authorization")
    ?.match(/^Bearer (twr_[A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) throw error(401, "미리 알림 기기를 다시 연결해주세요.");
  const row = (
    await db.query(
      "SELECT * FROM reminder_devices WHERE token_hash=$1 FOR UPDATE",
      [hash(token)],
    )
  ).rows[0];
  if (!row) throw error(401, "미리 알림 기기 연결이 해제됐어요.");
  return row;
}

async function loadPlan(db, profile, today, at) {
  const cycles = (
    await db.query(
      "SELECT id,status,start_date,week_count FROM cycles WHERE profile_id=$1 AND (status='active' OR EXISTS (SELECT 1 FROM reminder_bindings b WHERE b.cycle_id=cycles.id)) ORDER BY id FOR UPDATE",
      [profile],
    )
  ).rows;
  const records = new Map();
  for (const cycle of cycles) {
    const n =
      cycle.status === "active"
        ? currentWeek(cycle.start_date, at, cycle.week_count)
        : 0;
    const weeks = (
      await db.query(
        "SELECT * FROM weeks w WHERE cycle_id=$1 AND (number=$2 OR EXISTS (SELECT 1 FROM reminder_bindings b WHERE b.cycle_id=w.cycle_id AND b.week=w.number)) ORDER BY number FOR UPDATE",
        [cycle.id, n],
      )
    ).rows;
    for (const week of weeks) {
      const tactics = new Map(week.state.tactics.map((t) => [t.id, t]));
      const items = new Map(week.state.occurrences.map((o) => [o.id, o]));
      const exportable = new Set(
        week.number === n
          ? week.state.occurrences
              .filter(
                (o) =>
                  eligibleReminder(o, tactics.get(o.tacticId)) &&
                  addDays(o.date, 1) >= today,
              )
              .map((o) => o.id)
          : [],
      );
      if (exportable.size)
        await db.query(
          "INSERT INTO reminder_bindings(id,profile_id,cycle_id,week,occurrence_id) SELECT x.id,$1,$2,$3,x.oid FROM unnest($4::uuid[],$5::text[]) x(id,oid) ON CONFLICT(cycle_id,week,occurrence_id) DO NOTHING",
          [
            profile,
            cycle.id,
            n,
            Array.from(exportable, () => randomUUID()),
            [...exportable],
          ],
        );
      for (const binding of (
        await db.query(
          "SELECT * FROM reminder_bindings WHERE cycle_id=$1 AND week=$2",
          [cycle.id, week.number],
        )
      ).rows) {
        const item = items.get(binding.occurrence_id);
        let displayItem = item,
          displayWeek = week,
          tactic = tactics.get(item?.tacticId);
        if (!item) {
          for (const { snapshot } of [
            ...(week.state.replans || []),
          ].reverse()) {
            const old = snapshot.occurrences.find(
              (o) => o.id === binding.occurrence_id,
            );
            if (!old) continue;
            displayItem = old;
            displayWeek = { state: snapshot };
            tactic = snapshot.tactics.find((t) => t.id === old.tacticId);
            break;
          }
        }
        records.set(binding.id, {
          binding,
          cycle,
          week,
          item,
          tactic,
          displayItem,
          displayWeek,
          canCreate: exportable.has(binding.occurrence_id),
        });
      }
    }
  }
  return records;
}

async function saveCheck(db, r, executedAt, now) {
  applyCompletion(r.week.state, r.item, { completed: true, executedAt }, now);
  await db.query(
    "UPDATE weeks SET state=$3, version=version+1, updated_at=now() WHERE cycle_id=$1 AND number=$2",
    [r.cycle.id, r.week.number, JSON.stringify(r.week.state)],
  );
  await db.query(
    "INSERT INTO changes(profile_id,cycle_id,kind,detail) VALUES($1,$2,'execution.updated',$3)",
    [
      r.binding.profile_id,
      r.cycle.id,
      JSON.stringify({
        week: r.week.number,
        occurrenceId: r.item.id,
        source: "reminders",
        executedAt: r.item.executedAt,
      }),
    ],
  );
  r.binding.revision = String(BigInt(r.binding.revision) + 1n);
}

async function receive(db, r, obs, now, receiptOnly = false) {
  const at = obs.checkedAt ? new Date(obs.checkedAt).toISOString() : null;
  const key = hash(JSON.stringify([obs.revision, at]));
  const old = (
    await db.query(
      "SELECT result,resolved_at FROM reminder_receipts WHERE binding_id=$1 AND event_key=$2",
      [obs.id, key],
    )
  ).rows[0];
  if (old) return old.resolved_at ? "resolved" : old.result;
  if (receiptOnly) return "withdrawn";
  let reason = null,
    result = "applied";
  if (r.displayItem?.completed) result = "already";
  else if (r.cycle.status !== "active" || !eligibleReminder(r.item, r.tactic))
    reason = "현재 계획에서 수정할 수 없는 회차예요.";
  else if (obs.revision !== String(r.binding.revision))
    reason = "체크 후 회차의 날짜·조건 또는 완료 기록이 바뀌었어요.";
  else if (!at) reason = "아이폰에서 원래 체크 시각을 읽지 못했어요.";
  else {
    try {
      await saveCheck(db, r, at, now);
    } catch (e) {
      if (e.status !== 400) throw e;
      reason = e.message;
    }
  }
  if (reason) result = "review";
  const exported =
    reason &&
    (
      await db.query(
        "SELECT title,planned_date FROM reminder_exports WHERE binding_id=$1 AND revision=$2",
        [obs.id, obs.revision],
      )
    ).rows[0];
  await db.query(
    "INSERT INTO reminder_receipts(binding_id,event_key,revision,checked_at,result,reason,title,planned_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      obs.id,
      key,
      obs.revision,
      at,
      result,
      reason,
      exported?.title || r.tactic?.title || "보관된 회차",
      exported?.planned_date ?? r.displayItem?.date ?? null,
    ],
  );
  return result;
}

export function mountReminderDevices(app, { pool, now, rateLimits }) {
  if (rateLimits)
    app.use(
      root + "/pair",
      rateLimit({
        windowMs: 600000,
        limit: 30,
        standardHeaders: "draft-8",
        legacyHeaders: false,
      }),
    );
  app.use(root, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.post(root + "/pair", async (req, res) => {
    const { code } = z
      .object({ code: z.string().regex(/^[a-f0-9]{16}$/i) })
      .parse(req.body);
    const token = "twr_" + randomBytes(32).toString("base64url");
    const row = (
      await pool.query(
        "UPDATE reminder_devices SET token_hash=$1, pairing_hash=NULL,pairing_expires=NULL,lease=NULL,lease_expires=NULL,last_applied=NULL WHERE pairing_hash=$2 AND pairing_expires>$3 RETURNING profile_id",
        [hash(token), hash(code.toLowerCase()), now()],
      )
    ).rows[0];
    if (!row) throw error(401, "연결 코드가 만료됐거나 이미 사용됐어요.");
    res.json({ token, profile: row.profile_id });
  });
  app.post(root + "/sync", async (req, res) => {
    const input = syncInput.parse(req.body);
    const response = await transaction(pool, async (db) => {
      const d = await device(db, req),
        at = now(),
        today = evaluationDate(at);
      if (d.lease && d.lease !== input.run && d.lease_expires > at)
        throw error(409, "다른 동기화가 진행 중이에요.");
      await db.query(
        "UPDATE reminder_devices SET lease=$1,lease_expires=$2 WHERE profile_id=$3",
        [input.run, new Date(+at + 120000), d.profile_id],
      );
      const records = await loadPlan(db, d.profile_id, today, at);
      const seen = new Map(),
        results = [];
      for (const obs of input.items) {
        seen.set(obs.id, (seen.get(obs.id) || 0) + 1);
        const r = records.get(obs.id);
        if (r && obs.completed && !obs.baseDone)
          results.push({ id: obs.id, result: await receive(db, r, obs, now) });
      }
      for (const obs of input.withdrawn) {
        const r = records.get(obs.id);
        if (r)
          results.push({
            id: obs.id,
            result: await receive(db, r, obs, now, true),
          });
      }
      const pending = new Set(
        (
          await db.query(
            "SELECT DISTINCT b.id FROM reminder_bindings b JOIN reminder_receipts e ON b.id=e.binding_id WHERE b.profile_id=$1 AND e.result='review' AND e.resolved_at IS NULL",
            [d.profile_id],
          )
        ).rows.map((b) => b.id),
      );
      const items = [];
      for (const r of records.values()) {
        const b = r.binding;
        const p = reminderPlan(
          r.displayWeek,
          r.displayItem,
          r.tactic,
          b,
          today,
          r.cycle.status === "active" && !!r.item,
        );
        if (pending.has(b.id) || seen.get(b.id) > 1) continue;
        if (!seen.has(b.id) && (b.materialized || !r.canCreate)) continue;
        items.push(p);
      }
      if (items.length) {
        await db.query(
          "INSERT INTO reminder_exports(binding_id,revision,planned_date,title) SELECT * FROM unnest($1::uuid[],$2::bigint[],$3::date[],$4::text[]) ON CONFLICT DO NOTHING",
          [
            items.map((p) => p.id),
            items.map((p) => p.revision),
            items.map((p) => records.get(p.id).displayItem?.date ?? null),
            items.map((p) => p.title),
          ],
        );
      }
      // The client only submits IDs bearing this paired profile's marker.
      const retired = [...seen.keys()].filter((id) => !records.has(id));
      return {
        run: input.run,
        profile: d.profile_id,
        items,
        retired,
        results,
        pending: pending.size,
      };
    });
    res.json(response);
  });
  app.post(root + "/ack", async (req, res) => {
    const { run, materialized } = ackInput.parse(req.body);
    await transaction(pool, async (db) => {
      const d = await device(db, req);
      if (d.lease !== run) throw error(409, "새 동기화로 다시 확인해주세요.");
      await db.query(
        "UPDATE reminder_bindings SET materialized=true WHERE profile_id=$1 AND id=ANY($2::uuid[])",
        [d.profile_id, materialized],
      );
      await db.query(
        "UPDATE reminder_devices SET lease=NULL,lease_expires=NULL,last_applied=$2 WHERE profile_id=$1",
        [d.profile_id, now()],
      );
    });
    res.json({ ok: true });
  });
}

export function mountReminderSettings(app, { pool, now }) {
  app.get(root + "/settings", async (req, res) => {
    const d = (
      await pool.query(
        "SELECT token_hash IS NOT NULL AS connected,last_applied FROM reminder_devices WHERE profile_id=$1",
        [req.profile.id],
      )
    ).rows[0];
    const reviews = (
      await pool.query(
        "SELECT e.binding_id AS id,e.event_key AS key,e.title,e.planned_date,e.checked_at,e.reason,b.week,b.cycle_id FROM reminder_receipts e JOIN reminder_bindings b ON b.id=e.binding_id WHERE b.profile_id=$1 AND result='review' AND resolved_at IS NULL ORDER BY checked_at NULLS LAST",
        [req.profile.id],
      )
    ).rows;
    res.json({
      connected: d?.connected || false,
      lastApplied: d?.last_applied ?? null,
      reviews,
    });
  });
  app.post(root + "/settings/code", async (req, res) => {
    const code = randomBytes(8).toString("hex"),
      expires = new Date(+now() + 600000);
    await pool.query(
      "INSERT INTO reminder_devices(profile_id,pairing_hash,pairing_expires) VALUES($1,$2,$3) ON CONFLICT(profile_id) DO UPDATE SET pairing_hash=excluded.pairing_hash,pairing_expires=excluded.pairing_expires",
      [req.profile.id, hash(code), expires],
    );
    res.json({ code, expires });
  });
  app.delete(root + "/settings/device", async (req, res) => {
    await pool.query("DELETE FROM reminder_devices WHERE profile_id=$1", [
      req.profile.id,
    ]);
    res.status(204).end();
  });
  app.post(root + "/settings/restore", async (req, res) => {
    await pool.query(
      "UPDATE reminder_bindings SET materialized=false WHERE profile_id=$1",
      [req.profile.id],
    );
    res.json({ ok: true });
  });
  app.post(root + "/settings/reviews/:id/:key", async (req, res) => {
    const id = uuid.parse(req.params.id),
      key = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(req.params.key),
      input = resolveInput.parse(req.body);
    await transaction(pool, async (db) => {
      const records = await loadPlan(
        db,
        req.profile.id,
        evaluationDate(now()),
        now(),
      );
      const r = records.get(id);
      const receipt =
        r &&
        (
          await db.query(
            "SELECT * FROM reminder_receipts WHERE binding_id=$1 AND event_key=$2 AND result='review' FOR UPDATE",
            [id, key],
          )
        ).rows[0];
      if (!receipt) throw error(404, "확인할 기록이 없어요.");
      if (receipt.resolved_at) return;
      if (input.action === "correct") {
        if (r.cycle.status !== "active" || !eligibleReminder(r.item, r.tactic))
          throw error(409, "현재 수정할 수 없는 회차예요.");
        if (!r.item.completed) await saveCheck(db, r, input.executedAt, now);
      }
      await db.query(
        "UPDATE reminder_receipts SET resolved_at=$3 WHERE binding_id=$1 AND event_key=$2",
        [id, key, now()],
      );
    });
    res.json({ ok: true });
  });
}
