import React, { useEffect, useState } from "react";
import { api, token } from "./api.js";
import { forgetCurrentSession } from "./sessions.js";
import { readTodayCache, writeTodayCache } from "./today-storage.js";
import {
  calendarDate,
  todayEventTitle,
  todayFields,
} from "../../shared/calendar-today.js";
import "./today.css";

const plannerUrl = () => "/?planner=1" + location.hash;
const formatDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
  weekday: "long",
});
const formatSyncTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
});

function CalendarSettings({ calendarId, onSelect, onError, authToken }) {
  const [calendars, setCalendars] = useState(null);
  const [connected, setConnected] = useState(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let current = true;
    api("/calendar/apple/calendars", { authToken })
      .then((items) => {
        if (!current) return;
        setCalendars(items);
        setConnected(true);
      })
      .catch((error) => {
        if (!current) return;
        if (error.status === 409) setConnected(false);
        else if (error.status === 401) onError(error);
        else setProblem(error.message);
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [authToken, onError]);

  async function connect(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setProblem("");
    try {
      const result = await api("/calendar/apple", {
        authToken,
        method: "PUT",
        body: {
          username: data.get("username"),
          password: data.get("password"),
        },
      });
      setCalendars(result.calendars);
      setConnected(true);
    } catch (error) {
      if (error.status === 401) onError(error);
      else setProblem(error.message);
    } finally {
      form.reset();
      setBusy(false);
    }
  }

  return (
    <section className="today-settings" aria-label="캘린더 설정">
      {connected === false && (
        <form onSubmit={connect}>
          <label>
            Apple 계정 이메일
            <input
              name="username"
              type="email"
              autoCapitalize="none"
              required
            />
          </label>
          <label>
            앱 전용 암호
            <input
              name="password"
              type="password"
              autoComplete="off"
              required
            />
          </label>
          <button disabled={busy}>iCloud 연결</button>
        </form>
      )}
      {calendars && (
        <label>
          읽을 캘린더
          <select
            value={
              calendars.some((item) => item.id === calendarId) ? calendarId : ""
            }
            onChange={(event) => onSelect(event.target.value)}
          >
            <option value="" disabled>
              캘린더 선택
            </option>
            {calendars.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {calendars?.length === 0 && (
        <p>iCloud에서 읽을 수 있는 캘린더가 없어요.</p>
      )}
      {busy && <p role="status">iCloud 캘린더를 불러오는 중…</p>}
      {problem && <p role="alert">{problem}</p>}
    </section>
  );
}

export default function Today({ profileId }) {
  const [cache, setCache] = useState(() => readTodayCache(profileId));
  const [authToken] = useState(token);
  const [date, setDate] = useState(() => calendarDate());
  const [settings, setSettings] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState(cache.calendarId ? "loading" : "idle");
  const [error, setError] = useState("");
  const [signedIn, setSignedIn] = useState(true);
  const { calendarId, snapshot } = cache;
  const today = snapshot?.date === date ? snapshot : null;
  const hasCalendarResult =
    today?.status === "found" || today?.status === "missing";
  const emptyMessage = hasCalendarResult
    ? "캘린더에 내용이 없어요."
    : status === "loading"
      ? "확인 중…"
      : "확인한 내용이 없어요.";
  const expireSession = React.useCallback(() => {
    if (token() === authToken) forgetCurrentSession(profileId);
    setSignedIn(false);
  }, [authToken, profileId]);

  useEffect(() => {
    const tick = () => setDate(calendarDate());
    const checkSession = () => {
      if (token() !== authToken) setSignedIn(false);
    };
    const onVisible = () => {
      tick();
      checkSession();
    };
    const timer = setInterval(tick, 15000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("storage", checkSession);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("storage", checkSession);
    };
  }, [authToken]);

  useEffect(() => {
    if (!calendarId || !signedIn) return;
    let current = true;
    setStatus("loading");
    setError("");
    api("/calendar/apple/today?calendar=" + encodeURIComponent(calendarId), {
      authToken,
    })
      .then((result) => {
        if (!current || token() !== authToken) return;
        const next = { calendarId, snapshot: result };
        writeTodayCache(profileId, next);
        setCache(next);
        setStatus(result.status);
      })
      .catch((problem) => {
        if (!current || token() !== authToken) return;
        if (problem.status === 401) expireSession();
        else {
          setStatus("error");
          setError(problem.message);
        }
      });
    return () => {
      current = false;
    };
  }, [
    authToken,
    calendarId,
    profileId,
    date,
    attempt,
    expireSession,
    signedIn,
  ]);

  function selectCalendar(id) {
    if (token() !== authToken) return;
    const next = { calendarId: id };
    setCache(next);
    writeTodayCache(profileId, next);
    setSettings(false);
  }

  return (
    <main className="today-page">
      <header>
        <div>
          <p>{formatDate.format(new Date(date + "T00:00:00+09:00"))}</p>
          <h1>오늘</h1>
        </div>
        <a href={signedIn ? plannerUrl() : "/today"}>
          {signedIn ? "12주 계획" : "다시 로그인"}
        </a>
      </header>

      {!signedIn ? (
        <p role="alert">로그인을 다시 확인해주세요.</p>
      ) : (
        <>
          <div className="today-items">
            {todayFields.map(([key, label]) => (
              <section key={key}>
                <h2>{label}</h2>
                <p>{today?.fields?.[key] || emptyMessage}</p>
              </section>
            ))}
          </div>
          <div className="today-controls">
            {today?.syncedAt && (
              <span>
                마지막 확인 {formatSyncTime.format(new Date(today.syncedAt))}
              </span>
            )}
            {calendarId && (
              <button
                disabled={status === "loading"}
                onClick={() => setAttempt((value) => value + 1)}
              >
                새로고침
              </button>
            )}
            <button
              aria-expanded={settings}
              onClick={() => setSettings(!settings)}
            >
              {settings
                ? "설정 닫기"
                : calendarId
                  ? "캘린더 설정"
                  : "캘린더 선택"}
            </button>
          </div>
          {status === "loading" && <p role="status">캘린더 확인 중…</p>}
          {status === "error" && <p role="alert">{error}</p>}
          {status === "disconnected" && (
            <p role="status">캘린더 설정에서 iCloud를 연결해주세요.</p>
          )}
          {today?.status === "multiple" && (
            <p role="alert">
              같은 날의 ‘{todayEventTitle}’ 일정을 하나로 정리해주세요.
            </p>
          )}
          {settings && (
            <CalendarSettings
              authToken={authToken}
              calendarId={calendarId}
              onSelect={selectCalendar}
              onError={expireSession}
            />
          )}
          {(!calendarId ||
            today?.status === "missing" ||
            (today?.status === "found" &&
              todayFields.some(([key]) => !today.fields?.[key]))) && (
            <details className="today-guide">
              <summary>캘린더에 적는 방법</summary>
              <p>
                해당 날짜에 ‘{todayEventTitle}’ 종일 일정을 만들고, 메모를 두
                줄로 적어주세요.
              </p>
              <p>
                점심 · 준비한 메뉴와 먹는 방법
                <br />
                기상 후 첫 행동 · 일어나서 바로 할 일
              </p>
            </details>
          )}
        </>
      )}
    </main>
  );
}
