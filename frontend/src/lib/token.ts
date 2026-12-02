// The access token lives in the URL fragment (never sent to the server), then in sessionStorage.
const KEY = "onnxforge.token";

export function readTokenFromHash(hash: string): string | null {
  const m = /(?:^#|&)token=([A-Za-z0-9_\-]{16,200})(?:&|$)/.exec(hash);
  return m ? m[1] : null;
}

export function loadToken(): string | null {
  try {
    const fromHash = readTokenFromHash(window.location.hash);
    if (fromHash) {
      sessionStorage.setItem(KEY, fromHash);
      // Remove the token from the address bar and history straight away.
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      return fromHash;
    }
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  try {
    sessionStorage.setItem(KEY, token.trim());
  } catch {
    /* storage can be unavailable; the token then lives in memory only */
  }
}

export function clearToken(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
