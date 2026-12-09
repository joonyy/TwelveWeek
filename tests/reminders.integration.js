import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { createPool } from "../server/db.js";
import { migrate } from "../server/migrate.js";
import { createApp } from "../server/app.js";

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw new Error("Dedicated test database required");
test("Apple Reminders pairing, offline observations, scope, conflicts and recovery", async (t) => {
  const pool = createPool(url);
  t.after(() => pool.end());
  await migrate(pool);
  let at = new Date("2026-12-09T07:10:00+09:00");
  const app = createApp({ pool, now: () => at, rateLimits: false });
  const req = (method, path, token, data) => {
    let r = request(app)[method]("/api" + path);
    if (token) r = r.set("Authorization", "Bearer " + token);
    return data ? r.send(data) : r;
  };
  const name = "rem-" + randomUUID().slice(0, 8);
  const password = "test-password";
  const profile = (
    await req("post", "/profiles", null, { name, password }).expect(201)
  ).body;
  const session = (
    await req("post", "/sessions", null, {
      profileId: profile.id,
      password,
    }).expect(200)
  ).body.token;
  const root = "/reminders";
  const code = (
    await req("post", root + "/settings/code", session, {}).expect(200)
  ).body.code;
  const { token } = (
    await req("post", root + "/pair", null, { code }).expect(200)
  ).body;
  await req("post", root + "/pair", null, { code }).expect(401);
  await req("get", "/me", token).expect(401);
  await req("get", root + "/settings", token).expect(401);
  const cycle = randomUUID(),
    tactic = {
      id: "dance",
      title: "춤",
      condition: "연습",
      goalTitle: "몸",
      count: 3,
      plannedCount: 3,
    };
  const state = {
    tactics: [tactic, { id: "read", readingBook: "책" }],
    occurrences: [
      ...["a", "b", "c"].map((id) => ({
        id,
        tacticId: "dance",
        date: "2026-12-08",
        time: "02:30",
        completed: false,
      })),
      { id: "opt", tacticId: "dance", date: "2026-12-09", extra: true },
      { id: "none", tacticId: "dance", date: null },
      { id: "book", tacticId: "read", date: "2026-12-09" },
    ],
  };
  await pool.query(
    "INSERT INTO cycles(id,profile_id,title,start_date,status,plan) VALUES($1,$2,'test','2026-12-07','active','{}')",
    [cycle, profile.id],
  );
  await pool.query("INSERT INTO weeks(cycle_id,number,state) VALUES($1,1,$2)", [
    cycle,
    JSON.stringify(state),
  ]);
  const sync = (run, items = [], withdrawn = []) =>
    req("post", root + "/sync", token, {
      run: run.toUpperCase(),
      items,
      withdrawn,
    });
  const ack = (run, materialized = []) =>
    req("post", root + "/ack", token, { run, materialized });
  let run = randomUUID();
  const first = (await sync(run).expect(200)).body.items;
  assert.equal(first.length, 3);
  assert.ok(
    first.every((i) => i.date === "2026-12-09" && i.notes.includes(profile.id)),
  );
  await sync(randomUUID()).expect(409);
  await ack(
    run,
    first.map((i) => i.id),
  ).expect(200);
  const [a, b, c] = ["1회차", "2회차", "3회차"].map((n) =>
    first.find((i) => i.title.endsWith(n)),
  );
  const obs = (p, checkedAt) => ({
    id: p.id.toUpperCase(),
    revision: p.revision,
    completed: true,
    baseDone: false,
    checkedAt,
  });
  const correct = "2026-12-09T02:30:00+09:00",
    late = "2026-12-09T07:10:00+09:00";
  const outsider = (
    await req("post", "/profiles", null, {
      name: "other-" + randomUUID().slice(0, 8),
      password,
    }).expect(201)
  ).body;
  const otherSession = (
    await req("post", "/sessions", null, {
      profileId: outsider.id,
      password,
    }).expect(200)
  ).body.token;
  const otherCode = (
    await req("post", root + "/settings/code", otherSession, {}).expect(200)
  ).body.code;
  const otherDevice = (
    await req("post", root + "/pair", null, { code: otherCode }).expect(200)
  ).body.token;
  const foreign = (
    await req("post", root + "/sync", otherDevice, {
      run: randomUUID(),
      items: [obs(a, correct)],
    }).expect(200)
  ).body;
  assert.deepEqual(foreign.items, []);
  assert.deepEqual(foreign.results, []);
  assert.equal(
    (await pool.query("SELECT version FROM weeks WHERE cycle_id=$1", [cycle]))
      .rows[0].version,
    0,
  );
  run = randomUUID();
  const observations = [obs(a, correct), obs(b, late)];
  const canceled = await sync(run, [], [obs(c, correct)]).expect(200);
  assert.equal(canceled.body.results[0].result, "withdrawn");
  assert.deepEqual(
    (await sync(run, observations).expect(200)).body.results.map(
      (r) => r.result,
    ),
    ["applied", "review"],
  );
  assert.deepEqual(
    (await sync(run, observations).expect(200)).body.results.map(
      (r) => r.result,
    ),
    ["applied", "review"],
  );
  await ack(run).expect(200);
  const load = async () =>
    (
      await pool.query("SELECT state,version FROM weeks WHERE cycle_id=$1", [
        cycle,
      ])
    ).rows[0];
  let week = await load();
  assert.equal(week.version, 1);
  assert.equal(
    week.state.occurrences[0].executedAt,
    new Date(correct).toISOString(),
  );
  const [review] = (await req("get", root + "/settings", session).expect(200))
    .body.reviews;
  assert.equal(review.id, b.id);
  assert.equal(review.planned_date, "2026-12-08");
  const resolve = root + "/settings/reviews/" + review.id + "/" + review.key;
  await req("post", resolve, session, {
    action: "correct",
    executedAt: late,
  }).expect(400);
  await req("post", resolve, session, {
    action: "correct",
    executedAt: correct,
  }).expect(200);
  await req("post", resolve, session, {
    action: "correct",
    executedAt: correct,
  }).expect(200);
  week = await load();
  assert.equal(week.version, 2);
  assert.equal(week.state.occurrences.filter((o) => o.completed).length, 2);
  // Simulate a web schedule edit and its reversal between phone runs.
  for (const date of ["2026-12-09", "2026-12-08"]) {
    week.state.occurrences[2].date = date;
    await pool.query("UPDATE weeks SET state=$2 WHERE cycle_id=$1", [
      cycle,
      JSON.stringify(week.state),
    ]);
  }
  run = randomUUID();
  assert.equal(
    (await sync(run, [obs(c, correct)]).expect(200)).body.results[0].result,
    "review",
  );
  await ack(run).expect(200);
  const [stale] = (await req("get", root + "/settings", session).expect(200))
    .body.reviews;
  await req(
    "post",
    root + "/settings/reviews/" + stale.id + "/" + stale.key,
    session,
    { action: "dismiss" },
  ).expect(200);
  run = randomUUID();
  assert.equal((await sync(run).expect(200)).body.items.length, 0);
  await ack(run).expect(200);
  await req("post", root + "/settings/restore", session, {}).expect(200);
  run = randomUUID();
  assert.equal((await sync(run).expect(200)).body.items.length, 3);
  await ack(run).expect(200);
  at = new Date("2026-12-10T04:00:00+09:00");
  run = randomUUID();
  const overdue = (
    await sync(run, [{ ...obs(c, ""), completed: false }]).expect(200)
  ).body.items.find((i) => i.id === c.id);
  assert.ok(overdue.archive);
  assert.equal(overdue.date, null);
  await ack(run).expect(200);
  // A Monday pre-04:00 check uploaded after the new week starts keeps Sunday's score.
  const sunday = {
    id: "sun",
    tacticId: "dance",
    date: "2026-12-13",
    time: "02:30",
    completed: false,
  };
  const lastWeek = (await load()).state;
  lastWeek.occurrences.push(sunday, { ...sunday, id: "sun-late" });
  await pool.query("UPDATE weeks SET state=$2 WHERE cycle_id=$1", [
    cycle,
    JSON.stringify(lastWeek),
  ]);
  at = new Date("2026-12-14T03:59:59+09:00");
  run = randomUUID();
  const issued = (await sync(run).expect(200)).body.items.filter(
    (p) => p.date === "2026-12-14",
  );
  assert.equal(issued.length, 2);
  await ack(
    run,
    issued.map((p) => p.id),
  ).expect(200);
  at = new Date("2026-12-14T07:00:00+09:00");
  run = randomUUID();
  const delayed = await sync(run, [
    obs(issued[0], "2026-12-14T03:59:59+09:00"),
    obs(issued[1], "2026-12-14T04:00:00+09:00"),
  ]).expect(200);
  assert.deepEqual(
    delayed.body.results.map((r) => r.result),
    ["applied", "review"],
  );
  const latest = (await req("get", root + "/settings", session).expect(200))
    .body.reviews;
  assert.equal(latest.length, 1);
  assert.equal(latest[0].planned_date, "2026-12-13");
  await req(
    "post",
    root + "/settings/reviews/" + latest[0].id + "/" + latest[0].key,
    otherSession,
    { action: "dismiss" },
  ).expect(404);
  // Restoring a missing current list must not recreate completed reminders from previous weeks.
  await ack(run).expect(200);
  await req("post", root + "/settings/restore", session, {}).expect(200);
  run = randomUUID();
  assert.deepEqual((await sync(run).expect(200)).body.items, []);
  await ack(run).expect(200);
  await req("delete", root + "/settings/device", session).expect(204);
  await sync(run).expect(401);
});
