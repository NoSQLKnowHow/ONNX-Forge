import { isModelId } from "./format";

const HF_HOSTS = new Set(["huggingface.co", "www.huggingface.co", "hf.co"]);
/** The first part of Hugging Face addresses that are not a model. */
const NOT_MODELS = new Set(["datasets", "spaces", "docs", "models", "papers", "blog", "collections", "settings", "organizations", "tasks", "learn", "join", "login", "pricing", "chat", "new"]);
/** What follows the model's name when the link is to one of its tabs or files. */
const TABS = new Set(["tree", "blob", "raw", "resolve", "commits", "commit", "discussions", "edit", "settings", "upload"]);

/** The path of a Hugging Face address, with or without its https://, or null for anything else. */
function hfPath(text: string): string[] | null {
  const t = text.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    return HF_HOSTS.has(url.hostname) ? url.pathname.split("/").filter(Boolean) : null;
  } catch {
    return null;
  }
}

/** Whether the text is a Hugging Face address rather than an id. */
export const isHfLink = (text: string): boolean => hfPath(text) !== null;

/** The model id in whatever was typed or pasted: an id, or a link to the model's page or any file in it. Null when there is none. */
export function toModelId(text: string): string | null {
  const t = text.trim();
  const parts = hfPath(t);
  if (!parts) return isModelId(t) ? t : null;
  if (parts.length === 0 || NOT_MODELS.has(parts[0].toLowerCase())) return null;
  const id = parts.length === 1 || TABS.has(parts[1]) ? parts[0] : `${parts[0]}/${parts[1]}`;
  return isModelId(id) ? id : null;
}

/** Why nothing could be made of it, said for the kind of thing it was. */
export const notAModel = (text: string): string =>
  isHfLink(text)
    ? "That Hugging Face link doesn't lead to a model. Open the model's own page and copy its address."
    : "That does not look like a Hugging Face model id. Use the form organisation/model-name, or paste the address of the model's page.";

/** The access token in what was pasted at sign-in: the token itself, or the whole sign-in link that carries it. */
export function toToken(text: string): string {
  const t = text.trim();
  return /[#&?]token=([A-Za-z0-9_-]{16,200})/.exec(t)?.[1] ?? t;
}
