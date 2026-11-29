import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import request from "supertest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPool } from "../server/db.js";
import { migrate } from "../server/migrate.js";
import { createApp } from "../server/app.js";
import { editablePlan } from "../shared/planning.js";
import { emptyPlan } from "../shared/domain.js";
const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith("_test"))
  throw new Error("AI tests require a dedicated _test database");
const pool = createPool(url);
let delayed, started, release, failNext;
const aiProvider = {
  available: () => true,
  model: () => "test-model",
  async generate({ messages }) {
    if (failNext) {
      failNext = false;
      throw Object.assign(new Error("AI 응답 실패 시험"), { status: 502 });
    }
    if (delayed) {
      started();
      await new Promise((r) => {
        release = r;
      });
    }
    const message = messages.at(-1).content;
    return {
      message: "누구의 삶에 어떤 변화가 생기길 바라나요?",
      vision: message.includes("반영")
        ? "나와 같은 어려움을 겪는 사람에게 선택의 길을 보여주는 삶"
        : null,
    };
  },
};
const fakeCodex = {
  available: () => true,
  list: async () => [{ id: "local-thread", title: "기존 비전 대화" }],
  read: async () => [
    { role: "user", content: "기존 생각" },
    { role: "assistant", content: "어떤 삶?" },
  ],
  generate: async () => ({
    message: "이어서 생각해볼까요?",
    vision: null,
    threadId: "local-thread",
  }),
};
const app = createApp({
  pool,
  now: () => new Date("2026-10-07T03:00:00Z"),
  rateLimits: false,
  aiProvider,
  codex: fakeCodex,
  aiEnv: {
    AI_SECRETS_KEY: "test-only-key".repeat(4),
    API_PUBLIC_URL: "http://127.0.0.1:4111",
    WEB_PUBLIC_URL: "http://127.0.0.1:5179",
  },
});
let owner,
  other,
  cycle,
  chat,
  access,
  refresh,
  connectionId,
  server,
  oauthClientId;
const call = (method, path, body, who = owner) => {
  let r = request(app)
    [method](`/api${path}`)
    .set("Authorization", `Bearer ${who}`);
  return body ? r.send(body) : r;
};
const prefix = () => `/ai/cycles/${cycle.id}`;
const turn = (message) =>
  call("post", `${prefix()}/conversations/${chat.id}/messages`, {
    message,
    requestId: randomUUID(),
    version: chat.version,
    cycleVersion: cycle.version,
  });
const update = async (message) => {
  const r = await turn(message).expect(200);
  chat = r.body.conversation;
  cycle = r.body.cycle;
  return r.body;
};
before(async () => {
  await migrate(pool);
  await pool.query(
    "TRUNCATE profiles,cycles,weeks,changes,sessions RESTART IDENTITY CASCADE",
  );
  const p = (
    await request(app)
      .post("/api/profiles")
      .send({ password: "test-password", name: "AI 소유자" })
  ).body;
  owner = (
    await request(app)
      .post("/api/sessions")
      .send({ password: "test-password", profileId: p.id })
  ).body.token;
  const p2 = (
    await request(app)
      .post("/api/profiles")
      .send({ password: "test-password", name: "다른 사용자" })
  ).body;
  other = (
    await request(app)
      .post("/api/sessions")
      .send({ password: "test-password", profileId: p2.id })
  ).body.token;
  const plan = emptyPlan();
  plan.longVision = "처음 비전";
  plan.personalVision = "3년 뒤 생활";
  cycle = (
    await call("post", "/cycles", {
      title: "AI 비전",
      startDate: "2026-10-12",
      plan,
    }).expect(201)
  ).body;
});
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
});
test("failed AI requests keep the server and question, and retry without duplicating it", async () => {
  const retryCycle = (
    await call("post", "/cycles", {
      title: "재시도 시험",
      startDate: "2026-10-12",
      plan: emptyPlan(),
    }).expect(201)
  ).body;
  const retryPrefix = `/ai/cycles/${retryCycle.id}`;
  const c = (
    await call("post", `${retryPrefix}/conversations`, {
      provider: "openai",
    }).expect(201)
  ).body;
  const body = {
    message: "저장된 질문",
    requestId: randomUUID(),
    version: c.version,
    cycleVersion: retryCycle.version,
  };
  failNext = true;
  await call(
    "post",
    `${retryPrefix}/conversations/${c.id}/messages`,
    body,
  ).expect(502);
  await request(app).get("/api/health").expect(200);
  const saved = (
    await call("get", `${retryPrefix}/conversations/${c.id}`).expect(200)
  ).body;
  assert.equal(saved.busy, false);
  assert.equal(saved.messages.length, 1);
  assert.equal(saved.messages[0].requestId, body.requestId);
  const result = (
    await call("post", `${retryPrefix}/conversations/${c.id}/messages`, {
      ...body,
      version: saved.version,
    }).expect(200)
  ).body;
  assert.equal(result.conversation.messages.length, 2);
  assert.equal(
    result.conversation.messages.filter((m) => m.role === "user").length,
    1,
  );
  await call(
    "post",
    `${retryPrefix}/conversations/${c.id}/messages`,
    body,
  ).expect(200);
  assert.equal(
    (await call("get", `${retryPrefix}/conversations/${c.id}`)).body.messages
      .length,
    2,
  );
});
test("AI private settings, keys and owner scope", async () => {
  await call("put", "/ai/connections/openai", {
    key: "test-api-key-not-real",
    model: "test-user-model",
  }).expect(200);
  const config = (await call("get", "/ai/config")).body;
  assert.ok(config.providers.find((p) => p.provider === "openai").personal);
  assert.ok(!JSON.stringify(config).includes("test-api-key"));
  const stored = (await pool.query("SELECT secret_cipher FROM ai_connections"))
    .rows[0].secret_cipher;
  assert.ok(!stored.includes("test-api-key"));
  await call("get", `${prefix()}/context`, null, other).expect(404);
  await call(
    "put",
    `${prefix()}/permission`,
    { allowWrite: true },
    other,
  ).expect(404);
  await call("get", `${prefix()}/edits`, null, other).expect(404);
});
test("conversation import persists across reload, question does not finalize vision", async () => {
  chat = (
    await call("post", `${prefix()}/conversations`, {
      provider: "openai",
      transcript: JSON.stringify([
        { role: "user", content: "과거의 생각" },
        { role: "assistant", content: "과거의 질문" },
      ]),
      sourceLabel: "ChatGPT",
    }).expect(201)
  ).body;
  assert.equal(chat.source, "import");
  await call("get", `${prefix()}/conversations/${chat.id}`, null, other).expect(
    404,
  );
  await update("질문 하나 해줘");
  assert.equal(cycle.plan.longVision, "처음 비전");
  assert.equal(
    (await call("get", `${prefix()}/conversations/${chat.id}`)).body.messages
      .length,
    4,
  );
  assert.equal(
    (await call("get", `${prefix()}/conversations`)).body[0].id,
    chat.id,
  );
});
test("permission is enforced and explicit acceptance/undo preserve unrelated planning", async () => {
  const untouched = structuredClone(cycle.plan);
  await update("비전에 반영해줘");
  assert.equal(cycle.plan.longVision, "처음 비전");
  assert.equal(chat.messages.at(-1).applied, false);
  const accepted = (
    await call("post", `${prefix()}/vision`, {
      version: cycle.version,
      vision: chat.messages.at(-1).proposedVision,
    }).expect(200)
  ).body;
  cycle = accepted.cycle;
  assert.equal(cycle.plan.personalVision, untouched.personalVision);
  assert.deepEqual(cycle.plan.goals, untouched.goals);
  cycle = (
    await call("post", `${prefix()}/edits/${accepted.edit.id}/undo`, {
      version: cycle.version,
    }).expect(200)
  ).body;
  assert.equal(cycle.plan.longVision, "처음 비전");
  await call("put", `${prefix()}/permission`, { allowWrite: true }).expect(200);
  await update("이번엔 비전에 반영해줘");
  assert.equal(chat.messages.at(-1).applied, true);
  assert.equal(
    cycle.plan.longVision,
    "나와 같은 어려움을 겪는 사람에게 선택의 길을 보여주는 삶",
  );
  const history = (await call("get", `${prefix()}/edits`)).body;
  await call(
    "post",
    `${prefix()}/edits/${history[0].id}/undo`,
    { version: cycle.version },
    other,
  ).expect(404);
  await call("post", `${prefix()}/vision`, {
    version: cycle.version - 1,
    vision: "낡은 수정",
  }).expect(409);
  await call("post", `${prefix()}/vision`, {
    version: cycle.version,
    vision: "수정",
    goals: [],
  }).expect(400);
});
test("revocation during AI response leaves a proposal and duplicate turns are rejected", async () => {
  delayed = true;
  const waitStarted = new Promise((r) => {
    started = r;
  });
  const response = turn("반영해줘").then((r) => r);
  await waitStarted;
  await turn("중복 요청").expect(409);
  await call("put", `${prefix()}/permission`, { allowWrite: false }).expect(
    200,
  );
  release();
  const r = await response;
  assert.equal(r.status, 200);
  chat = r.body.conversation;
  cycle = r.body.cycle;
  assert.equal(chat.messages.at(-1).applied, false);
  assert.match(chat.messages.at(-1).warning, /철회/);
  delayed = false;
});
test("Codex adapter reopens selected stored thread without pretending import is resume", async () => {
  assert.equal(
    (await call("get", "/ai/codex/threads")).body[0].id,
    "local-thread",
  );
  const c = (
    await call("post", `${prefix()}/conversations`, {
      provider: "codex",
      remoteThreadId: "local-thread",
    }).expect(201)
  ).body;
  assert.equal(c.source, "codex");
  assert.equal(c.messages.length, 2);
  const r = (
    await call("post", `${prefix()}/conversations/${c.id}/messages`, {
      message: "계속",
      requestId: randomUUID(),
      version: c.version,
      cycleVersion: cycle.version,
    }).expect(200)
  ).body;
  assert.equal(r.conversation.remote_thread_id, "local-thread");
  assert.equal(r.conversation.messages.at(-1).content, "이어서 생각해볼까요?");
});
test("OAuth discovery, exact redirect binding, S256 PKCE and one-use codes", async () => {
  const resource = "http://127.0.0.1:4111/mcp",
    redirect = "https://example.com/callback";
  const metadata = (
    await request(app).get("/.well-known/oauth-authorization-server")
  ).body;
  assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
  const client = (
    await request(app)
      .post("/oauth/register")
      .send({ client_name: "SDK 테스트", redirect_uris: [redirect] })
      .expect(201)
  ).body;
  oauthClientId = client.client_id;
  await request(app)
    .post("/oauth/register")
    .send({ redirect_uris: ["http://evil.example/callback"] })
    .expect(400);
  const verifier = randomBytes(32).toString("base64url");
  const params = {
    client_id: client.client_id,
    redirect_uri: redirect,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "vision:read vision:write",
    resource,
    state: "preserved-state",
  };
  await call("post", "/ai/oauth/preview", {
    ...params,
    redirect_uri: "https://evil.example",
  }).expect(400);
  const approval = (
    await call("post", "/ai/oauth/approve", {
      ...params,
      cycleId: cycle.id,
    }).expect(200)
  ).body;
  const returned = new URL(approval.redirect);
  assert.equal(returned.searchParams.get("state"), params.state);
  const tokenInput = {
    grant_type: "authorization_code",
    client_id: client.client_id,
    redirect_uri: redirect,
    resource,
    code: returned.searchParams.get("code"),
    code_verifier: verifier,
  };
  await request(app)
    .post("/oauth/token")
    .type("form")
    .send({ ...tokenInput, code_verifier: "x".repeat(43) })
    .expect(400);
  const tokens = (
    await request(app)
      .post("/oauth/token")
      .type("form")
      .send(tokenInput)
      .expect(200)
  ).body;
  access = tokens.access_token;
  refresh = tokens.refresh_token;
  await request(app)
    .post("/oauth/token")
    .type("form")
    .send(tokenInput)
    .expect(400);
  connectionId = (await call("get", "/ai/mcp")).body.connections[0].id;
  await call("get", "/ai/mcp", null, other)
    .expect(200)
    .then((r) => assert.equal(r.body.connections.length, 0));
});
test("OAuth refresh rotates secrets but keeps a revocable connection identity", async () => {
  const previousAccess = access,
    previousRefresh = refresh;
  const body = {
    grant_type: "refresh_token",
    client_id: oauthClientId,
    refresh_token: previousRefresh,
    resource: "http://127.0.0.1:4111/mcp",
  };
  const result = (
    await request(app).post("/oauth/token").type("form").send(body).expect(200)
  ).body;
  access = result.access_token;
  refresh = result.refresh_token;
  assert.notEqual(access, previousAccess);
  assert.notEqual(refresh, previousRefresh);
  await request(app)
    .post("/mcp")
    .set("Authorization", `Bearer ${previousAccess}`)
    .send({})
    .expect(401);
  await request(app).post("/oauth/token").type("form").send(body).expect(400);
  assert.equal(
    (await call("get", "/ai/mcp")).body.connections[0].id,
    connectionId,
  );
});
test("real MCP SDK handshake, scoped tools, permission, live updates and revoke", async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  await request(app).post("/mcp").send({}).expect(401);
  const client = new Client({ name: "integration-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${access}` } },
    }),
  );
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 2);
  const current = await client.callTool({
    name: "read_long_vision",
    arguments: {},
  });
  assert.equal(current.structuredContent.cycleId, cycle.id);
  const blocked = await client.callTool({
    name: "update_long_vision",
    arguments: { version: cycle.version, vision: "MCP 비전" },
  });
  assert.ok(blocked.isError);
  await call("put", `${prefix()}/permission`, { allowWrite: true }).expect(200);
  const edited = await client.callTool({
    name: "update_long_vision",
    arguments: { version: cycle.version, vision: "MCP 비전" },
  });
  assert.equal(edited.structuredContent.longVision, "MCP 비전");
  cycle = (await call("get", `/cycles/${cycle.id}`)).body;
  assert.equal(cycle.plan.longVision, "MCP 비전");
  await call("delete", `/ai/mcp/${connectionId}`).expect(204);
  await assert.rejects(
    client.callTool({ name: "read_long_vision", arguments: {} }),
  );
  await request(app)
    .post("/oauth/token")
    .type("form")
    .send({
      grant_type: "refresh_token",
      client_id: oauthClientId,
      refresh_token: refresh,
      resource: "http://127.0.0.1:4111/mcp",
    })
    .expect(400);
  await client.close();
});

async function connectCycle(cycleId, scope) {
  const redirect = "https://example.com/callback";
  const resource = "http://127.0.0.1:4111/mcp";
  const verifier = randomBytes(32).toString("base64url");
  const clientId = (
    await request(app)
      .post("/oauth/register")
      .send({
        client_name: "주기 계획 테스트",
        redirect_uris: [redirect],
      })
      .expect(201)
  ).body.client_id;
  const approval = await call("post", "/ai/oauth/approve", {
    cycleId,
    client_id: clientId,
    redirect_uri: redirect,
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    scope,
    resource,
  }).expect(200);
  const tokens = await request(app)
    .post("/oauth/token")
    .type("form")
    .send({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirect,
      code: new URL(approval.body.redirect).searchParams.get("code"),
      code_verifier: verifier,
      resource,
    })
    .expect(200);
  if (!server) {
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
  }
  const client = new Client({ name: "cycle-test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.address().port}/mcp`),
      {
        requestInit: {
          headers: { Authorization: `Bearer ${tokens.body.access_token}` },
        },
      },
    ),
  );
  return client;
}

test("cycle read grant returns the connected plan and the selected week's saved execution", async (t) => {
  const plan = emptyPlan(2);
  plan.goals[0].title = "보강 준비";
  Object.assign(plan.goals[0].tactics[0], {
    title: "자료 준비",
    condition: "첫 문제 고르기",
  });
  const draft = (
    await call("post", "/cycles", {
      title: "주간 계획",
      startDate: "2026-10-05",
      weekCount: 2,
      plan,
    }).expect(201)
  ).body;
  const client = await connectCycle(draft.id, "cycle:read");
  t.after(() => client.close());
  const names = (await client.listTools()).tools
    .map((tool) => tool.name)
    .sort();
  assert.deepEqual(names, ["read_cycle_plan", "read_long_vision"]);
  const read = (args = {}) =>
    client.callTool({ name: "read_cycle_plan", arguments: args });
  const initial = (await read()).structuredContent;
  assert.equal(initial.cycleId, draft.id);
  assert.equal(initial.currentWeek, 1);
  assert.equal(initial.week.state, null);
  assert.deepEqual(initial.plan, draft.plan);
  assert.ok((await read({ week: 3 })).isError);
  await call("post", `/cycles/${draft.id}/start`, {
    version: draft.version,
  }).expect(200);
  const path = `/cycles/${draft.id}/weeks/2`;
  const week = (await call("get", path)).body;
  const occurrence = week.state.occurrences[0];
  await call("put", `${path}/occurrences/${occurrence.id}/schedule`, {
    version: week.version,
    date: "2026-10-15",
    time: "13:30",
    minutes: 45,
  }).expect(200);
  const updated = (await call("get", path)).body;
  const snapshot = (await read({ week: 2 })).structuredContent;
  assert.equal(snapshot.week.version, updated.version);
  assert.deepEqual(snapshot.week.state, updated.state);
  assert.deepEqual(snapshot.week.score, updated.score);
});

test("3-year MCP edits preserve linked goal identities, reject stale versions, and undo only the selected field", async (t) => {
  const seed = emptyPlan();
  seed.personalVision = "첫 문장\n둘째 문장";
  seed.careerVision = "커리어 원문";
  const plan = editablePlan(seed);
  const original = plan.visionItems.personalVision;
  plan.goals[0].visionLinks = original.map(({ id, text }) => ({
    area: "personalVision",
    itemId: id,
    text,
  }));
  const draft = (
    await call("post", "/cycles", {
      title: "비전 검증",
      startDate: "2026-10-12",
      plan,
    }).expect(201)
  ).body;
  const path = `/ai/cycles/${draft.id}`;
  const readWeb = async () =>
    (await call("get", `/cycles/${draft.id}`).expect(200)).body;
  const client = await connectCycle(draft.id, "cycle:read three-year:write");
  t.after(() => client.close());
  assert.deepEqual(
    (await client.listTools()).tools.map((tool) => tool.name).sort(),
    ["read_cycle_plan", "read_long_vision", "update_three_year_vision"],
  );
  const read = async () =>
    (await client.callTool({ name: "read_cycle_plan", arguments: {} }))
      .structuredContent;
  const save = (field, vision, version) =>
    client.callTool({
      name: "update_three_year_vision",
      arguments: { field, vision, version },
    });
  await call("put", `${path}/permission`, { allowWrite: true }).expect(200);
  assert.equal((await read()).allowThreeYearWrite, false);
  assert.ok((await save("personalVision", "새 문장", draft.version)).isError);
  await call("put", `${path}/permission`, { allowThreeYearWrite: true }).expect(
    200,
  );
  assert.equal((await read()).allowThreeYearWrite, true);
  const edited = (
    await save("personalVision", "다듬은 첫 문장\n둘째 문장", draft.version)
  ).structuredContent;
  const fresh = await readWeb();
  assert.equal(fresh.version, draft.version + 1);
  assert.equal(fresh.plan.goals[0].visionLinks[0].text, "다듬은 첫 문장");
  assert.equal(fresh.plan.visionItems.personalVision[0].id, original[0].id);
  assert.equal(fresh.plan.careerVision, plan.careerVision);
  const unchanged = (
    await save("personalVision", fresh.plan.personalVision, fresh.version)
  ).structuredContent;
  assert.equal(unchanged.version, fresh.version);
  assert.equal(unchanged.editId, null);
  assert.ok((await save("careerVision", "낡은 제안", draft.version)).isError);
  const removed = (await save("personalVision", "", fresh.version))
    .structuredContent;
  const career = (await save("careerVision", "커리어 새 문장", removed.version))
    .structuredContent;
  await call("post", `${path}/edits/${edited.editId}/undo`, {
    version: career.version,
  }).expect(409);
  const undo = async (editId, version) =>
    (
      await call("post", `${path}/edits/${editId}/undo`, { version }).expect(
        200,
      )
    ).body;
  const restored = await undo(removed.editId, career.version);
  assert.deepEqual(
    restored.plan.visionItems.personalVision,
    fresh.plan.visionItems.personalVision,
  );
  assert.deepEqual(restored.plan.goals, fresh.plan.goals);
  assert.equal(restored.plan.careerVision, "커리어 새 문장");
  const before = await undo(edited.editId, restored.version);
  assert.deepEqual(before.plan.goals, plan.goals);
  assert.deepEqual(before.plan.visionItems.personalVision, original);
  await call("put", `${path}/permission`, {
    allowThreeYearWrite: false,
  }).expect(200);
  assert.equal((await call("get", `${path}/context`)).body.allowWrite, true);
  assert.ok((await save("careerVision", "반영 요청", before.version)).isError);
  assert.equal((await readWeb()).version, before.version);
});

test("editing a legacy plan supplies valid rows for both 3-year visions", async (t) => {
  const plan = emptyPlan();
  delete plan.goals[0].visionLinks;
  plan.careerVision = "기존 커리어";
  const draft = (
    await call("post", "/cycles", {
      title: "이전 계획",
      startDate: "2026-10-05",
      plan,
    }).expect(201)
  ).body;
  const client = await connectCycle(draft.id, "cycle:read three-year:write");
  t.after(() => client.close());
  await call("put", `/ai/cycles/${draft.id}/permission`, {
    allowThreeYearWrite: true,
  }).expect(200);
  const saved = await client.callTool({
    name: "update_three_year_vision",
    arguments: {
      field: "personalVision",
      version: draft.version,
      vision: "개인 생활",
    },
  });
  assert.equal(saved.structuredContent.version, draft.version + 1);
  const fresh = (await call("get", `/cycles/${draft.id}`)).body;
  assert.equal(fresh.plan.visionItems.careerVision[0].text, "기존 커리어");
  assert.deepEqual(fresh.plan.goals, plan.goals);
  await call("put", `/cycles/${draft.id}`, {
    title: fresh.title,
    startDate: fresh.start_date,
    plan: fresh.plan,
    version: fresh.version,
  }).expect(200);
});
