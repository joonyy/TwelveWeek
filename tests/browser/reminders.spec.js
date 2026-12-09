import { test, expect } from "@playwright/test";

test("issuing a code, checking a paired device and revoking it from mobile settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page
    .getByLabel("새 유저 이름")
    .fill("미리알림 " + crypto.randomUUID().slice(0, 8));
  await page.getByLabel("새 유저 비밀번호").fill("reminders-browser-password");
  await page.getByRole("button", { name: "나의 공간 만들기" }).click();
  await page.getByRole("button", { name: "계정 설정", exact: true }).click();
  const panel = page.getByRole("region", { name: "아이폰 미리 알림" });
  await panel.getByRole("button", { name: "1회용 연결 코드 발급" }).click();
  const code = await panel.locator("code").innerText();
  const paired = await page.request.post("/api/reminders/pair", {
    data: { code },
  });
  expect(paired.status()).toBe(200);
  const { token } = await paired.json();
  await panel.getByRole("button", { name: "연결 상태 확인" }).click();
  await expect(panel.getByText(/기기 연결됨/)).toBeVisible();
  await panel.getByRole("button", { name: "기기 연결 해제" }).click();
  await panel.getByRole("button", { name: "연결 해제 확인" }).click();
  await expect(panel.getByText(/연결된 기기 없음/)).toBeVisible();
  expect(
    (
      await page.request.post("/api/reminders/sync", {
        headers: { Authorization: "Bearer " + token },
        data: { run: crypto.randomUUID(), items: [] },
      })
    ).status(),
  ).toBe(401);
});
