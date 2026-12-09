// Local companion for the hosted iOS integration test. Only synthetic profiles in a dedicated database.
import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { createPool } from "../../server/db.js";
import { migrate } from "../../server/migrate.js";
import { createApp } from "../../server/app.js";
import { emptyPlan } from "../../shared/domain.js";

const url = new URL(process.env.TEST_DATABASE_URL);
if (
  !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  !url.pathname.endsWith("_test")
)
  throw new Error("Use a local _test database");
const pool = createPool(url.href);
await migrate(pool);
let clock = Date.parse("2026-12-09T07:10:00+09:00");
const api = createApp({ pool, rateLimits: false, now: () => new Date(clock) });
const bridge = express();
let loseResponse = false;
bridge.get("/fixture", async (_req, res) => {
  clock = Date.parse("2026-12-09T07:10:00+09:00");
  const name = "iOS " + randomUUID().slice(0, 8),
    password = "simulator-only";
  const profile = (
    await request(api)
      .post("/api/profiles")
      .send({ name, password })
      .expect(201)
  ).body;
  const { token } = (
    await request(api)
      .post("/api/sessions")
      .send({ profileId: profile.id, password })
      .expect(200)
  ).body;
  const call = (method, path) =>
    request(api)
      [method]("/api" + path)
      .set("Authorization", "Bearer " + token);
  const id = randomUUID(),
    goal = randomUUID(),
    plan = emptyPlan();
  plan.goals = [
    {
      id: goal,
      title: "몸",
      success: "결과",
      benefit: "변화",
      leading: "실행",
      lagging: "결과",
      measurement: "주간",
      difficulties: [],
      tactics: [
        {
          id,
          title: "춤 연습",
          condition: "연습하기",
          kind: "weekly",
          count: 2,
          weeks: [1],
        },
      ],
    },
  ];
  const cycle = (
    await call("post", "/cycles")
      .send({ title: "시뮬레이터", startDate: "2026-12-07", plan })
      .expect(201)
  ).body;
  await call("post", "/cycles/" + cycle.id + "/start")
    .send({ version: cycle.version })
    .expect(200);
  const prefix = "/cycles/" + cycle.id + "/weeks/1";
  let week = (await call("get", prefix).expect(200)).body;
  for (const [i, date] of ["2026-12-08", "2026-12-09"].entries()) {
    week = (
      await call("put", prefix + "/occurrences/" + id + "~" + i + "/schedule")
        .send({ version: week.version, date, time: "02:30", minutes: 20 })
        .expect(200)
    ).body;
  }
  const { code } = (
    await call("post", "/reminders/settings/code").send({}).expect(200)
  ).body;
  res.json({ code, token, weekPath: "/api" + prefix });
});
bridge.post("/fixture/drop", (_req, res) => {
  loseResponse = true;
  res.sendStatus(204);
});
bridge.post("/fixture/advance", (_req, res) => {
  clock += 180000;
  res.sendStatus(204);
});
bridge.use("/api/reminders/sync", (_req, res, next) => {
  if (loseResponse) {
    loseResponse = false;
    res.json = function () {
      res.destroy();
      return this;
    };
  }
  next();
});
bridge.use(api);
const server = bridge.listen(41467, "127.0.0.1", () =>
  console.log("Reminders test fixture listening on loopback port 41467"),
);
process.on("SIGTERM", () => server.close(() => pool.end()));
