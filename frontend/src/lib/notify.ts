import { isReady } from "./proof";
import type { Job } from "./types";

// "Tell me when it's done": a desktop notice from this browser. Nothing is sent anywhere, and the tab has to stay open.
const KEY = "onnxforge.notify";

/** Browsers only offer notices on localhost or https, and not after the user has blocked them. */
export const canNotify = (): boolean => typeof Notification === "function" && window.isSecureContext && Notification.permission !== "denied";

export function notifyOn(): boolean {
  try { return canNotify() && Notification.permission === "granted" && localStorage.getItem(KEY) === "on"; } catch { return false; }
}

/** Turn it on or off; true when it ends up on. Asks the browser's permission the first time. */
export async function setNotify(on: boolean): Promise<boolean> {
  try {
    if (on && Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") return false;
    localStorage.setItem(KEY, on ? "on" : "off");
    return on;
  } catch {
    return false;
  }
}

/** Only while the tab is out of sight; otherwise the page itself already says so. */
export function announce(job: Job, open: () => void): void {
  if (!document.hidden || !notifyOn()) return;
  const [title, body] =
    job.status !== "completed" ? ["The conversion failed", "Open ONNX Forge to see what happened."]
    : isReady(job) ? ["Your model is ready for Oracle", "Open ONNX Forge to download it or load it."]
    : ["The conversion has finished", "Open ONNX Forge to see the result."];
  try {
    const n = new Notification(`${job.request.target_name}: ${title}`, { body, icon: "/favicon.svg", tag: job.id });
    n.onclick = () => { window.focus(); open(); n.close(); };
  } catch { /* some phones refuse notices from a page */ }
}
