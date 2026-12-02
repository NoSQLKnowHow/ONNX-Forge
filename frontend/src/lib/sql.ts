// Tiny SQL highlighter. It returns plain segments (never HTML), so rendering stays XSS-safe.
export type SqlSeg = { text: string; cls: "" | "c-cmt" | "c-kw" | "c-fn" | "c-str" };

const KEYWORDS = new Set(["BEGIN", "END", "SELECT", "FROM", "USING", "AS", "GRANT", "ON", "TO", "CREATE", "OR", "REPLACE", "DIRECTORY", "FORCE", "TRUE", "DECLARE"]);
const FUNCTIONS = /^(DBMS_[A-Z_]+\.[A-Z_]+|VECTOR_[A-Z]+|JSON)$/;

export function highlightSql(sql: string): SqlSeg[] {
  const out: SqlSeg[] = [];
  const push = (text: string, cls: SqlSeg["cls"]) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.cls === cls) last.text += text;
    else out.push({ text, cls });
  };
  for (const line of sql.split("\n")) {
    const idx = line.indexOf("--");
    const code = idx >= 0 ? line.slice(0, idx) : line;
    const comment = idx >= 0 ? line.slice(idx) : "";
    // split into strings, words and everything else
    const re = /('(?:[^']|'')*')|([A-Za-z_][A-Za-z0-9_$#.]*)|([\s\S])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      if (m[1]) push(m[1], "c-str");
      else if (m[2]) {
        const upper = m[2].toUpperCase();
        if (FUNCTIONS.test(upper)) push(m[2], "c-fn");
        else if (KEYWORDS.has(upper)) push(m[2], "c-kw");
        else push(m[2], "");
      } else push(m[3], "");
    }
    push(comment, "c-cmt");
    push("\n", "");
  }
  return out;
}
