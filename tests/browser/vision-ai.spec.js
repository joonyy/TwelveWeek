import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { test, expect } from "@playwright/test";

test("slow vision polling stays single-flight and ignores results after the panel closes", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByLabel("새 유저 이름").fill("폴링 지연 사용자");
  await page.getByLabel("새 유저 비밀번호").fill("test-password");
  await page.getByRole("button", { name: "나의 공간 만들기" }).click();
  await page.getByRole("button", { name: "첫 12주 작성하기" }).click();
  await page.getByRole("button", { name: "비전부터 작성하기" }).click();
  await page.getByRole("button", { name: "AI와 비전 다듬기" }).click();
  await expect(
    page.getByRole("button", { name: "질문 하나로 시작하기" }),
  ).toBeEnabled();
  let pending = 0,
    maximum = 0,
    polls = 0,
    lateCycleReads = 0,
    release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/ai/cycles/*/context", async (route) => {
    polls++;
    pending++;
    maximum = Math.max(maximum, pending);
    const response = await route.fetch();
    const context = await response.json();
    await held;
    pending--;
    await route.fulfill({
      response,
      json: { ...context, version: context.version + 1 },
    });
  });
  await page.clock.runFor(5000);
  await expect.poll(() => polls).toBe(1);
  await page.clock.runFor(25000);
  expect(polls).toBe(1);
  expect(maximum).toBe(1);
  page.on("request", (req) => {
    if (/\/api\/cycles\/[^/]+$/.test(new URL(req.url()).pathname))
      lateCycleReads++;
  });
  await page.getByRole("button", { name: "AI 대화창 접기" }).click();
  const finished = page.waitForResponse("**/api/ai/cycles/*/context");
  release();
  await (await finished).finished();
  await expect.poll(() => pending).toBe(0);
  await page.clock.runFor(10000);
  expect(polls).toBe(1);
  expect(lateCycleReads).toBe(0);
  await expect(
    page.getByRole("button", { name: "AI와 비전 다듬기" }),
  ).toBeVisible();
});

test("vision partner imports, resumes, asks, edits with permission and undoes on mobile", async ({
  page,
}, testInfo) => {
  const errors = [];
  let configLoads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/ai/config")) configLoads++;
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page
    .getByLabel("새 유저 이름")
    .fill(`비전 AI 사용자 ${testInfo.repeatEachIndex}`);
  await page.getByLabel("새 유저 비밀번호").fill("test-password");
  await page.getByRole("button", { name: "나의 공간 만들기" }).click();
  await page.getByRole("button", { name: "첫 12주 작성하기" }).click();
  await page.getByRole("button", { name: "비전부터 작성하기" }).click();
  const vision = page.getByRole("textbox", {
    name: "장기 비전 1",
    exact: true,
  });
  await vision.fill("선택에 있어 가격을 고민하지 않는 삶을 살고 싶다.");
  await page.getByRole("button", { name: "AI와 비전 다듬기" }).click();
  await expect(
    page.getByRole("button", { name: "질문 하나로 시작하기" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "저장하고 대화 준비" }).click();
  await expect(
    page.getByRole("button", { name: "질문 하나로 시작하기" }),
  ).toBeEnabled();
  expect(configLoads).toBe(1);
  await page.getByRole("button", { name: "질문 하나로 시작하기" }).click();
  await expect(page.getByRole("log")).toContainText(
    "가격 때문에 포기하고 싶지 않은 선택",
  );
  expect(configLoads).toBe(3);
  await expect(vision).toHaveValue(
    "선택에 있어 가격을 고민하지 않는 삶을 살고 싶다.",
  );
  await page.getByLabel("AI의 장기비전 직접 수정 허용").check();
  await page
    .getByLabel("AI에게 보낼 메시지")
    .fill("사랑하는 사람과의 경험이 중요해. 비전에 반영해줘.");
  await page.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(vision).toHaveValue(
    "소중한 사람과의 경험을 가격 때문에 포기하지 않는 삶",
  );
  await page.getByRole("tab", { name: "수정 이력", exact: true }).click();
  await page.getByRole("button", { name: "이 수정 되돌리기" }).first().click();
  await expect(vision).toHaveValue(
    "선택에 있어 가격을 고민하지 않는 삶을 살고 싶다.",
  );
  await page.reload();

  await page.getByRole("button", { name: "AI와 비전 다듬기" }).click();
  await expect(page.getByRole("log")).toContainText("사랑하는 사람과의 경험");
  await expect(page.getByLabel("AI의 장기비전 직접 수정 허용")).toBeChecked();
  await page.getByLabel("AI의 장기비전 직접 수정 허용").uncheck();
  await page.getByRole("tab", { name: "연결", exact: true }).click();
  await page
    .getByRole("button", { name: "대화 가져오기", exact: true })
    .click();
  await page.getByLabel("원래 대화 서비스").selectOption("Claude");
  await page
    .getByLabel("대화 내용 또는 요약")
    .fill("이전 Claude 대화: 나는 누군가에게 길잡이가 되는 삶을 원한다.");
  await page
    .getByRole("button", { name: "선택한 내용으로 대화 만들기" })
    .click();
  await expect(page.getByRole("log")).toContainText("길잡이가 되는 삶");
  await expect(
    page.getByText("Claude 대화 내용을 가져온 별도의 대화예요.", {
      exact: false,
    }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: "test-results/16-vision-ai-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel("AI에게 보낼 메시지")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/15-vision-ai-mobile.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test("external AI edits do not overwrite an unsaved local vision", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await page
    .getByLabel("새 유저 이름")
    .fill(`비전 충돌 사용자 ${testInfo.repeatEachIndex}`);
  await page.getByLabel("새 유저 비밀번호").fill("test-password");
  await page.getByRole("button", { name: "나의 공간 만들기" }).click();
  await page.getByRole("button", { name: "첫 12주 작성하기" }).click();
  await page.getByRole("button", { name: "비전부터 작성하기" }).click();
  const vision = page.getByRole("textbox", {
    name: "장기 비전 1",
    exact: true,
  });
  await vision.fill("처음 저장 비전");
  await page.getByRole("button", { name: "저장", exact: true }).click();
  await page.getByRole("button", { name: "AI와 비전 다듬기" }).click();
  await expect(
    page.getByRole("button", { name: "질문 하나로 시작하기" }),
  ).toBeEnabled();
  const external = await page.evaluate(async () => {
    const headers = {
      Authorization: `Bearer ${localStorage.getItem("twelve.token")}`,
      "Content-Type": "application/json",
    };
    const cycles = await (await fetch("/api/cycles", { headers })).json();
    const c = await (
      await fetch(`/api/cycles/${cycles[0].id}`, { headers })
    ).json();
    return { id: c.id, version: c.version };
  });
  await vision.fill("내가 아직 저장하지 않은 비전");
  await page.evaluate(async (c) => {
    await fetch(`/api/ai/cycles/${c.id}/vision`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${localStorage.getItem("twelve.token")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: c.version,
        vision: "외부 AI에서 저장한 비전",
      }),
    });
  }, external);
  await expect(
    page.getByRole("button", { name: "최신 저장 내용 불러오기" }),
  ).toBeVisible({ timeout: 12000 });
  await expect(vision).toHaveValue("내가 아직 저장하지 않은 비전");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "최신 저장 내용 불러오기" }).click();
  await expect(vision).toHaveValue("외부 AI에서 저장한 비전");
});

for (const extended of [false, true]) {
  test(
    extended
      ? "external MCP vision edit reaches the planner and can be undone in the browser"
      : "external MCP OAuth shows the actual client and selected-cycle permissions",
    async ({ page }, testInfo) => {
      await page.goto("/");
      await page
        .getByLabel("새 유저 이름")
        .fill(`AI 연결 승인 ${extended} ${testInfo.repeatEachIndex}`);
      await page.getByLabel("새 유저 비밀번호").fill("test-password");
      await page.getByRole("button", { name: "나의 공간 만들기" }).click();
      await page.getByRole("button", { name: "첫 12주 작성하기" }).click();
      await page.getByRole("button", { name: "비전부터 작성하기" }).click();
      const verifier = randomBytes(32).toString("base64url");
      if (extended) {
        await page.getByRole("button", { name: "AI와 비전 다듬기" }).click();
        await page.getByLabel("외부 AI의 3년 비전 직접 수정 허용").check();
        await expect(
          page.getByLabel("AI의 장기비전 직접 수정 허용"),
        ).not.toBeChecked();
      }
      const c = await page.request.post(
        "http://127.0.0.1:4111/oauth/register",
        {
          data: {
            client_name: "내 외부 AI",
            redirect_uris: ["https://example.com/callback"],
          },
        },
      );
      const client = await c.json();
      const params = new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: "https://example.com/callback",
        response_type: "code",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
        scope: extended
          ? "cycle:read three-year:write"
          : "vision:read vision:write",
        resource: "http://127.0.0.1:4111/mcp",
        state: "my-state",
      });
      const r = await page.request.get(
        `http://127.0.0.1:4111/oauth/authorize?${params}`,
        { maxRedirects: 0 },
      );
      expect(r.status()).toBe(302);
      await page.goto(r.headers().location);
      await expect(
        page.getByRole("heading", { name: "외부 AI에 비전 연결" }),
      ).toBeVisible();
      await expect(page.getByText("내 외부 AI", { exact: true })).toBeVisible();
      await expect(page.getByLabel("연결할 실행 주기")).toContainText(
        "나의 첫 12주",
      );
      await expect(
        page.getByText(
          extended
            ? "3년 비전 수정 도구"
            : "목표·전술·점수 접근은 포함하지 않아요.",
          { exact: false },
        ),
      ).toBeVisible();
      await page.route("https://example.com/callback?**", (route) =>
        route.fulfill({ body: "Test callback" }),
      );
      await page.getByRole("button", { name: "이 주기 연결 허용" }).click();
      await page.waitForURL("https://example.com/callback?**");
      const callback = new URL(page.url());
      expect(callback.searchParams.get("state")).toBe("my-state");
      expect(callback.searchParams.get("code")).toHaveLength(43);
      if (!extended) return;
      const tokens = await page.request.post(
        "http://127.0.0.1:4111/oauth/token",
        {
          form: {
            grant_type: "authorization_code",
            client_id: client.client_id,
            redirect_uri: params.get("redirect_uri"),
            resource: params.get("resource"),
            code: callback.searchParams.get("code"),
            code_verifier: verifier,
          },
        },
      );
      expect(tokens.ok()).toBe(true);
      const { access_token } = await tokens.json();
      const mcp = new Client({ name: "test-chat", version: "1" });
      try {
        await mcp.connect(
          new StreamableHTTPClientTransport(new URL(params.get("resource")), {
            requestInit: {
              headers: { Authorization: `Bearer ${access_token}` },
            },
          }),
        );
        const { structuredContent: cyclePlan } = await mcp.callTool({
          name: "read_cycle_plan",
          arguments: {},
        });
        expect(cyclePlan.allowThreeYearWrite).toBe(true);
        const { structuredContent: saved } = await mcp.callTool({
          name: "update_three_year_vision",
          arguments: {
            field: "personalVision",
            version: cyclePlan.version,
            vision: "수업을 준비할 여유가 있는 생활",
          },
        });
        expect(saved.version).toBe(cyclePlan.version + 1);
        await page.goto("/");
        await page
          .getByRole("button", { name: /비전과 계획 이어 쓰기/ })
          .click();
        const personal = page.getByRole("textbox", {
          name: "개인 생활의 비전 1",
          exact: true,
        });
        await expect(personal).toHaveValue(saved.vision);
        await page.getByRole("button", { name: "AI와 비전 다듬기" }).click();
        await page.getByRole("tab", { name: "수정 이력" }).click();
        await expect(
          page.getByText("3년 비전 · 개인 생활", { exact: false }),
        ).toBeVisible();
        await page.getByRole("button", { name: "이 수정 되돌리기" }).click();
        await expect(personal).toHaveValue("");
        const restored = await mcp.callTool({
          name: "read_cycle_plan",
          arguments: {},
        });
        expect(restored.structuredContent.plan.personalVision).toBe("");
      } finally {
        await mcp.close();
      }
    },
  );
}
