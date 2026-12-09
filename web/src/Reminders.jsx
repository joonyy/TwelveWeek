import React, { useEffect, useState } from "react";
import { api } from "./api.js";

const path = "/reminders/settings";
const time = (value) =>
  new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });

export default function Reminders({ week, cycleId, refreshWeek }) {
  const [settings, setSettings] = useState(null);
  const [code, setCode] = useState(null);
  const [times, setTimes] = useState({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [disconnect, setDisconnect] = useState(false);
  useEffect(() => {
    let active = true;
    api(path)
      .then((data) => {
        if (active) setSettings(data);
      })
      .catch((e) => {
        if (active) setMessage(e.message);
      });
    return () => {
      active = false;
    };
  }, [cycleId, week]);

  async function change(job) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await job?.();
      setSettings(await api(path));
      setMessage(result || "");
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }

  const reviews =
    settings?.reviews.filter(
      (r) => !cycleId || (r.cycle_id === cycleId && r.week === week),
    ) ?? [];
  async function resolve(r, action) {
    const body =
      action === "dismiss"
        ? { action }
        : { action, executedAt: times[r.key] + ":00+09:00" };
    await api(path + "/reviews/" + r.id + "/" + r.key, {
      method: "POST",
      body,
    });
    if (action === "correct") await refreshWeek?.();
    return action === "correct"
      ? "실제 실행 시각을 반영했어요."
      : "이 체크의 확인을 종료했어요.";
  }

  return (
    <section className="panel" aria-label="아이폰 미리 알림">
      <h3>아이폰 미리 알림</h3>
      {settings && (
        <p>
          {settings.connected ? "기기 연결됨" : "연결된 기기 없음"} ·{" "}
          {settings.lastApplied
            ? "마지막 목록 반영 " + time(settings.lastApplied) + " (한국시간)"
            : "목록 반영 기록 없음"}
        </p>
      )}
      {!cycleId && (
        <>
          <p>
            아이폰의 12주 미리 알림 연결 앱에서 실행 목록과 보관 목록을
            선택하고, 여기서 발급한 코드를 입력하세요.
          </p>
          <div className="actions">
            <button
              disabled={busy}
              onClick={() =>
                change(async () => {
                  setCode(await api(path + "/code", { method: "POST" }));
                })
              }
            >
              1회용 연결 코드 발급
            </button>
            {settings?.connected && (
              <>
                <button
                  disabled={busy}
                  onClick={() =>
                    change(async () => {
                      await api(path + "/restore", { method: "POST" });
                      return "다음 동기화 때 누락된 현재 회차를 다시 만들어요.";
                    })
                  }
                >
                  누락된 목록 복구
                </button>
                <button
                  disabled={busy}
                  onClick={() => setDisconnect(!disconnect)}
                >
                  기기 연결 해제
                </button>
              </>
            )}
          </div>
          {code && (
            <p role="status">
              연결 코드 <code>{code.code}</code> · {time(code.expires)}까지
            </p>
          )}
          {disconnect && (
            <p>
              기기의 자동 동기화를 중단할까요?{" "}
              <button
                disabled={busy}
                onClick={() =>
                  change(async () => {
                    await api(path + "/device", { method: "DELETE" });
                    setCode(null);
                    setDisconnect(false);
                    return "기기 연결을 해제했어요.";
                  })
                }
              >
                연결 해제 확인
              </button>
            </p>
          )}
        </>
      )}
      {settings && (cycleId || reviews.length > 0) && (
        <p>확인 필요 {reviews.length}건</p>
      )}
      {reviews.map((r) => (
        <div className="metric" key={r.id + r.key}>
          <strong>
            {r.title} · {r.week}주차
            {r.planned_date ? " · " + r.planned_date : ""}
          </strong>
          <p>
            {r.reason}{" "}
            {r.checked_at
              ? "폰 체크 " + time(r.checked_at) + " (한국시간)"
              : "아이폰 체크 시각 미상"}
          </p>
          <label>
            실제 실행 시각 (한국시간){" "}
            <input
              type="datetime-local"
              value={times[r.key] || ""}
              onChange={(e) => setTimes({ ...times, [r.key]: e.target.value })}
            />
          </label>
          <div className="actions">
            <button
              disabled={busy || !times[r.key]}
              onClick={() => change(() => resolve(r, "correct"))}
            >
              실행 시각 반영
            </button>
            <button
              disabled={busy}
              onClick={() => change(() => resolve(r, "dismiss"))}
            >
              확인 종료
            </button>
          </div>
        </div>
      ))}
      {message && <p role="status">{message}</p>}
      {(!cycleId || !settings) && (
        <button disabled={busy} onClick={() => change()}>
          연결 상태 확인
        </button>
      )}
    </section>
  );
}
