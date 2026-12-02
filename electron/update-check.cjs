'use strict';

const RELEASES_URL = 'https://github.com/JWCow/OpenDeck/releases';
const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/JWCow/OpenDeck/releases/latest';
const DEFAULT_TIMEOUT_MS = 8000;

/**
 * Parse a SemVer string (with optional leading `v`) into comparable parts.
 * Returns null if the string is not a valid `major.minor.patch` version.
 */
function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^[vV]/, '').split('+')[0];
  const match = trimmed.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    normalized: trimmed,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Compare two SemVer strings. Returns 1 if a > b, -1 if a < b, 0 if equal,
 * or null if either version is invalid.
 */
function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] > pb[key]) return 1;
    if (pa[key] < pb[key]) return -1;
  }

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Validate that a release URL points to HTTPS GitHub for this repository.
 */
function isSafeReleaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith('/JWCow/OpenDeck/')
    );
  } catch {
    return false;
  }
}

/**
 * Check GitHub Releases (latest) against the running app version.
 */
async function checkForUpdates({ currentVersion, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const parsedCurrent = parseSemver(currentVersion);
  const cleanCurrent = parsedCurrent ? parsedCurrent.normalized : String(currentVersion || '').replace(/^[vV]/, '').trim();

  if (!parsedCurrent) {
    return { ok: false, currentVersion: cleanCurrent, error: 'Invalid current version' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, currentVersion: cleanCurrent, error: 'Fetch unavailable' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  try {
    const response = await fetchImpl(GITHUB_LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `OpenDeck/${cleanCurrent}`,
      },
      signal: controller.signal,
    });

    if (!response || !response.ok) {
      const status = response && typeof response.status === 'number' ? response.status : 'unknown';
      return {
        ok: false,
        currentVersion: cleanCurrent,
        error: `GitHub API returned HTTP ${status}`,
      };
    }

    const data = await response.json();
    const parsedLatest = parseSemver(data?.tag_name);
    if (!parsedLatest) {
      return {
        ok: false,
        currentVersion: cleanCurrent,
        error: 'Latest release tag is not a valid version',
      };
    }

    const cmp = compareVersions(parsedLatest.normalized, cleanCurrent);
    const releaseUrl = isSafeReleaseUrl(data?.html_url) ? data.html_url.trim() : RELEASES_URL;

    return {
      ok: true,
      updateAvailable: cmp === 1,
      currentVersion: cleanCurrent,
      latestVersion: parsedLatest.normalized,
      releaseUrl,
      releaseName: typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : `v${parsedLatest.normalized}`,
      publishedAt: typeof data?.published_at === 'string' ? data.published_at : '',
    };
  } catch (err) {
    const message = err?.name === 'AbortError' ? 'Request timed out' : err?.message || 'Network error';
    return {
      ok: false,
      currentVersion: cleanCurrent,
      error: message,
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  RELEASES_URL,
  GITHUB_LATEST_RELEASE_API,
  parseSemver,
  compareVersions,
  isSafeReleaseUrl,
  checkForUpdates,
};
