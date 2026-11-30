import { test, expect } from "@playwright/test";

const date = "2026-10-07";
const firstSnapshot = {
  date,
  status: "found",
  fields: { lunch: "카레 두 사람 분량", firstAction: "첫 8카운트 연습" },
  syncedAt: date + "T03:00:00Z",
};

test("mobile Today opens from the home page after setup and keeps the last read during a failed refresh", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date(firstSnapshot.syncedAt));
  await page.goto("/today");
  await page
    .getByLabel("새 유저 이름")
    .fill("오늘 " + crypto.randomUUID().slice(0, 8));
  await page.getByLabel("새 유저 비밀번호").fill("browser-test-password");
  await page.getByRole("button", { name: "나의 공간 만들기" }).click();
  await expect(
    page.getByRole("heading", { name: "오늘", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "캘린더 선택" }).click();
  await page.getByLabel("Apple 계정 이메일").fill("test@example.com");
  await page.getByLabel("앱 전용 암호").fill("abcd-efgh-ijkl-mnop");
  await page.getByRole("button", { name: "iCloud 연결" }).click();

  const endpoint = "**/api/calendar/apple/today?calendar=study";
  await page.route(endpoint, (route) => route.fulfill({ json: firstSnapshot }));
  await page.getByLabel("읽을 캘린더").selectOption("study");
  await expect(page.getByText(firstSnapshot.fields.lunch)).toBeVisible();
  await expect(page.getByText(firstSnapshot.fields.firstAction)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "test-results/today-mobile.png" });

  await page.getByRole("link", { name: "12주 계획" }).click();
  await expect(
    page.getByRole("button", { name: "첫 12주 작성하기" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "오늘", exact: true }).click();
  await expect(page.getByText(firstSnapshot.fields.firstAction)).toBeVisible();
  await expect(page.getByText(/마지막 확인/)).toBeVisible();

  await page.unroute(endpoint);
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(endpoint, async (route) => {
    await pending;
    await route.fulfill({ status: 503, json: { error: "서버 연결 중" } });
  });
  const request = page.waitForRequest((req) =>
    req.url().includes("/api/calendar/apple/today"),
  );
  await page.goto("/");
  await request;
  await expect(page.getByText(firstSnapshot.fields.firstAction)).toBeVisible();
  await expect(page.getByText("캘린더 확인 중…")).toBeVisible();
  await expect(page.getByText(/마지막 확인/)).toBeVisible();
  release();
  await expect(page.getByRole("alert")).toHaveText("서버 연결 중");
  await expect(page.getByText(firstSnapshot.fields.lunch)).toBeVisible();

  await page.unroute(endpoint);
  await page.route(endpoint, (route) =>
    route.fulfill({
      json: {
        ...firstSnapshot,
        fields: { ...firstSnapshot.fields, lunch: "파스타" },
      },
    }),
  );
  await page.getByRole("button", { name: "새로고침" }).click();
  await expect(page.getByText("파스타")).toBeVisible();
  await expect(page.getByText(firstSnapshot.fields.lunch)).toHaveCount(0);

  await page.clock.setFixedTime(new Date("2026-10-08T00:01:00+09:00"));
  await page.unroute(endpoint);
  await page.route(endpoint, (route) =>
    route.fulfill({ status: 503, json: { error: "다시 확인해주세요." } }),
  );
  await page.reload();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("파스타")).toHaveCount(0);
  await expect(page.getByText(firstSnapshot.fields.firstAction)).toHaveCount(0);

  await page.unroute(endpoint);
  await page.route(endpoint, (route) =>
    route.fulfill({ status: 401, json: {} }),
  );
  await page.getByRole("button", { name: "새로고침" }).click();
  await expect(page.getByRole("link", { name: "다시 로그인" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).some((key) => key.startsWith("twelve.today.")),
    ),
  ).toBe(false);
});
