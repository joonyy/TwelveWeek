const key = (profileId) => "twelve.today." + profileId;

export function readTodayCache(profileId) {
  try {
    return JSON.parse(localStorage.getItem(key(profileId))) || {};
  } catch {
    return {};
  }
}

export function writeTodayCache(profileId, cache) {
  try {
    if (cache) localStorage.setItem(key(profileId), JSON.stringify(cache));
    else localStorage.removeItem(key(profileId));
  } catch {
    // A browser without local storage can still show the live response.
  }
}
