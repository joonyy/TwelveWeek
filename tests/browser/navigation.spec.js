import { test, expect } from "@playwright/test";
import { emptyPlan } from "../../shared/domain.js";

async function fixture(page, request, name) {
  const base = "http://127.0.0.1:4111/api";
  const profile = await (
    await request.post(`${base}/profiles`, {
      data: {
        password: "test-password",
        name: `${name}-${crypto.randomUUID().slice(0, 8)}`,
      },
    })
  ).json();
  const session = await (
    await request.post(`${base}/sessions`, {
      data: { password: "test-password", profileId: profile.id },
    })
  ).json();
  const headers = { Authorization: `Bearer ${session.token}` };
  const plan = emptyPlan(2);
  for (const [i, goal] of plan.goals.slice(0, 2).entries()) {
    goal.title = `복원할 목표 ${i + 1}`;
    goal.success = `확인할 결과 ${i + 1}`;
    Object.assign(goal.tactics[0], {
      title: `실행 ${i + 1}`,
      condition: `완료 기준 ${i + 1}`,
      weeks: [1, 2],
      count: 1,
    });
  }
  const cycle = await (
    await request.post(`${base}/cycles`, {
      headers,
      data: { title: name, startDate: "2026-10-05", weekCount: 2, plan },
    })
  ).json();
  expect(
    (
      await request.post(`${base}/cycles/${cycle.id}/start`, {
        headers,
        data: { version: cycle.version },
      })
    ).ok(),
  ).toBe(true);
  await page.clock.setFixedTime(new Date("2026-10-07T12:00:00+09:00"));
  await page.goto("/");
  await page.evaluate(
    (value) => localStorage.setItem("twelve.token", value),
    session.token,
  );
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page).toHaveURL(/day=2026-10-07/);
  return { cycle, profile, headers, base };
}

test("refresh resumes execution week, date, tabs and goal planning without writing data", async ({
  page,
  request,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { cycle } = await fixture(page, request, "새로고침 위치 복원");
  await page.getByLabel("주차 선택").selectOption("2");
  await page.locator(".day-strip button").nth(4).click();
  await expect(
    page.getByRole("heading", { name: "10.16의 실행", exact: true }),
  ).toBeVisible();
  const writes = [];
  page.on("request", (r) => {
    if (["POST", "PUT", "DELETE"].includes(r.method())) writes.push(r.url());
  });
  await page.reload();
  await expect(page.getByLabel("주차 선택")).toHaveValue("2");
  await expect(
    page.getByRole("heading", { name: "10.16의 실행", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`cycle=${cycle.id}`));
  await page.getByRole("button", { name: "주간 일정", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("region", { name: "이번 주 일정 캘린더" }),
  ).toBeVisible();
  await expect(page.getByLabel("주차 선택")).toHaveValue("2");
  await page
    .getByRole("button", { name: "이번 주 계획표", exact: true })
    .click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "2주차 계획표", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "주간 평가 · 30분", exact: true })
    .click();
  await page.reload();
  await expect(page.getByLabel("실행과 결과에서 발견한 것")).toBeVisible();
  await page
    .getByRole("button", { name: "비전과 2주 계획", exact: true })
    .click();
  await page.getByRole("tab", { name: /2주 계획$/ }).click();
  await page
    .getByRole("navigation", { name: "목표별 계획 선택" })
    .getByRole("button", { name: /복원할 목표 2/ })
    .click();
  await page.reload();
  await expect(page.getByLabel("성공 기준", { exact: true })).toHaveValue(
    "확인할 결과 2",
  );
  await page
    .getByRole("group", { name: "계획 보기 방식" })
    .getByRole("button", { name: "주차별", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "계획 주차 선택" })
    .getByRole("button", { name: /^2주차/ })
    .click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "2주차의 계획", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: /삶의 태도$/ }).click();
  await page.reload();
  await expect(
    page.getByRole("group", { name: "헌신의 7영역 바퀴" }),
  ).toBeVisible();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "나의 12주", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "나의 12주", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  expect(errors).toEqual([]);
});

test("invalid, inaccessible and expired navigation is safe and restore errors retain the address", async ({
  page,
  request,
}) => {
  const { cycle } = await fixture(page, request, "화면 복원 경계 검증");
  await page.goto("about:blank");
  await page.goto(
    `/#cycle=${cycle.id}&view=week&week=13&mode=invalid&day=2026-02-30&tab=99`,
  );
  await page.reload();
  await expect(page.getByLabel("주차 선택")).toHaveValue("3");
  await page.getByLabel("주차 선택").selectOption("1");
  await page.getByRole("button", { name: "주간 일정", exact: true }).click();
  const resumeUrl = page.url();
  await page.route(`**/api/cycles/${cycle.id}`, (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ error: "연결 실패 시험" }),
    }),
  );
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("연결 실패 시험");
  expect(page.url()).toBe(resumeUrl);
  await page.unroute(`**/api/cycles/${cycle.id}`);
  await page.reload();
  await expect(
    page.getByRole("region", { name: "이번 주 일정 캘린더" }),
  ).toBeVisible();
  // Same UUID shape, but no owned cycle: fall back to the list and keep the login.
  await page.goto("about:blank");
  await page.goto(`/#cycle=${crypto.randomUUID()}&view=week`);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "나의 12주", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.getByRole("button", { name: /화면 복원 경계 검증/ }).click();
  await page.getByRole("button", { name: "유저 전환", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "유저를 선택하세요.", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.goto("about:blank");
  await page.goto(`/#cycle=${cycle.id}&view=week`);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "유저를 선택하세요.", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
});

test("cold startup reconnects and restores the selected date without sending writes", async ({
  page,
  request,
}) => {
  await fixture(page, request, "연결 복구");
  await page.getByLabel("주차 선택").selectOption("2");
  await page.locator(".day-strip button").nth(4).click();
  const resumeUrl = page.url();
  const writes = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/") && r.method() !== "GET") writes.push(r.url());
  });
  let meRequests = 0;
  await page.route("**/api/me", (route) =>
    ++meRequests === 1 ? route.abort("failed") : route.continue(),
  );
  let probes = 0;
  await page.route("**/api/health", (route) => {
    expect(route.request().headers().authorization).toBeUndefined();
    return ++probes === 1 ? route.fulfill({ status: 429 }) : route.continue();
  });

  await page.clock.install();
  await page.reload();
  await expect(page.getByRole("status")).toContainText("다시 연결하는 중");
  await expect(page).toHaveURL(resumeUrl);
  await expect
    .poll(async () => {
      await page.clock.runFor(1000);
      return probes;
    })
    .toBe(2);
  await expect(
    page.getByRole("heading", { name: "10.16의 실행", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("주차 선택")).toHaveValue("2");
  await expect(page).toHaveURL(resumeUrl);
  expect(meRequests).toBe(2);
  expect(writes).toEqual([]);
});

test("a prolonged outage offers manual reconnect without losing the target screen", async ({
  page,
  request,
}) => {
  const { cycle } = await fixture(page, request, "수동 연결 복구");
  const resumeUrl = page.url();
  await page.route(`**/api/cycles/${cycle.id}`, (route) =>
    route.fulfill({ status: 503 }),
  );
  let probes = 0;
  await page.route("**/api/health", (route) => {
    probes++;
    return route.fulfill({ status: 503 });
  });

  await page.clock.install();
  await page.reload();
  await expect(page.getByRole("status")).toContainText("다시 연결하는 중");
  const retry = page.getByRole("button", { name: "다시 연결" });
  await expect
    .poll(async () => {
      await page.clock.runFor(30000);
      return retry.isVisible();
    })
    .toBe(true);
  expect(probes).toBe(4);
  await expect(page).toHaveURL(resumeUrl);
  await page.unroute(`**/api/cycles/${cycle.id}`);
  await page.unroute("**/api/health");
  await retry.click();
  await expect(
    page.getByRole("heading", { name: "10.7의 실행", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(resumeUrl);
});

test("an expired startup session prompts for login without probing readiness", async ({
  page,
  request,
}) => {
  const { headers, base, profile } = await fixture(page, request, "접속 만료");
  const response = await request.delete(base + "/sessions/current", {
    headers,
  });
  expect(response.status()).toBe(204);
  const probes = [];
  await page.route("**/api/health", (route) => {
    probes.push(route.request().url());
    return route.continue();
  });
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("로그인이 만료됐어요");
  await page.getByRole("button", { name: new RegExp(profile.name) }).click();
  await expect(page.getByLabel("비밀번호", { exact: true })).toBeVisible();
  expect(probes).toEqual([]);
});

test("weekly review corrects a held phone check without losing the open review draft", async ({
  page,
  request,
}) => {
  const { cycle, headers, base } = await fixture(
    page,
    request,
    "미리 알림 주간 평가",
  );
  const weekPath = base + "/cycles/" + cycle.id + "/weeks/1";
  const week = await (await request.get(weekPath, { headers })).json();
  const item = week.state.occurrences[0];
  const scheduled = await request.put(
    weekPath + "/occurrences/" + item.id + "/schedule",
    {
      headers,
      data: {
        version: week.version,
        date: "2026-10-06",
        time: "18:00",
        minutes: 20,
      },
    },
  );
  expect(scheduled.ok()).toBe(true);
  const { code } = await (
    await request.post(base + "/reminders/settings/code", { headers })
  ).json();
  const { token } = await (
    await request.post(base + "/reminders/pair", { data: { code } })
  ).json();
  const phone = { Authorization: "Bearer " + token };
  const run = crypto.randomUUID();
  const plan = await (
    await request.post(base + "/reminders/sync", {
      headers: phone,
      data: { run, items: [] },
    })
  ).json();
  const exported = plan.items.find((i) => i.date === "2026-10-06");
  expect(exported).toBeDefined();
  expect(
    (
      await request.post(base + "/reminders/ack", {
        headers: phone,
        data: { run, materialized: [exported.id] },
      })
    ).ok(),
  ).toBe(true);
  const held = await (
    await request.post(base + "/reminders/sync", {
      headers: phone,
      data: {
        run: crypto.randomUUID(),
        items: [
          {
            id: exported.id,
            revision: exported.revision,
            completed: true,
            baseDone: false,
            checkedAt: "2026-10-07T09:10:00+09:00",
          },
        ],
      },
    })
  ).json();
  expect(held.results[0].result).toBe("review");
  await page
    .getByRole("button", { name: "주간 평가 · 30분", exact: true })
    .click();
  const draft = page.getByLabel("실행과 결과에서 발견한 것");
  await draft.fill("이 회고 초안은 작성 중");
  const panel = page.getByRole("region", { name: "아이폰 미리 알림" });
  await expect(panel.getByText("확인 필요 1건")).toBeVisible();
  await panel.getByLabel("실제 실행 시각 (한국시간)").fill("2026-10-06T18:00");
  await panel.getByRole("button", { name: "실행 시각 반영" }).click();
  await expect(panel.getByText("확인 필요 0건")).toBeVisible();
  await expect(draft).toHaveValue("이 회고 초안은 작성 중");
  const updated = await (await request.get(weekPath, { headers })).json();
  const resolved = updated.state.occurrences.find((o) => o.id === item.id);
  expect(resolved.completed).toBe(true);
  expect(Date.parse(resolved.executedAt)).toBe(
    Date.parse("2026-10-06T18:00:00+09:00"),
  );
});
