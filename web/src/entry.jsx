import React, { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { currentSessionProfileId } from "./sessions.js";
import { readTodayCache } from "./today-storage.js";

const Planner = lazy(() => import("./main.jsx"));
const Today = lazy(() => import("./Today.jsx"));
const profileId = currentSessionProfileId();
const mobileHome =
  profileId &&
  readTodayCache(profileId).calendarId &&
  location.pathname === "/" &&
  !location.hash &&
  !location.search &&
  matchMedia("(max-width: 640px)").matches;
const showToday = profileId && (location.pathname === "/today" || mobileHome);

createRoot(document.getElementById("root")).render(
  <Suspense fallback={null}>
    {showToday ? <Today profileId={profileId} /> : <Planner />}
  </Suspense>,
);
