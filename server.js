// Second Brain: local server. No dependencies, Node 18+.
// Serves the galaxy UI, indexes notes and AI chat history, and routes the hub to the Claude Code and Codex CLIs.
// Everything stays on this machine: the server only listens on 127.0.0.1.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");

const ROOT = __dirname;
const PUB = path.join(ROOT, "public");
const NOTES = path.join(ROOT, "notes");
const IMPORTS = path.join(ROOT, "imports");

let config = {};
try { config = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")); } catch (e) {}
const PORT = Number(process.env.PORT || config.port || 4173);
const HOME = os.homedir();
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude");
const CODEX_DIR = process.env.CODEX_HOME || path.join(HOME, ".codex");
const CLI = Object.assign({
  claude: "claude -p",
  codex: "codex exec --skip-git-repo-check --color never -"
}, config.commands || {});
const CHAT_TIMEOUT_MS = 10 * 60 * 1000;

/* ---------------- helpers ---------------- */
const sha = s => crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const stripAnsi = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function walk(dir, test, out, depth) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of ents) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) walk(p, test, out, depth - 1); }
    else if (e.isFile() && test(e.name)) out.push(p);
  }
  return out;
}

function readChunk(file, max) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    let text = buf.toString("utf8");
    if (size > len) text = text.slice(0, text.lastIndexOf("\n") + 1); // drop the partial last line
    return text;
  } catch (e) { return ""; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch (e) {} }
}

function textOf(c) {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map(p => {
    if (typeof p === "string") return p;
    if (p && typeof p.text === "string" && (!p.type || p.type === "text" || p.type === "input_text" || p.type === "output_text")) return p.text;
    return "";
  }).filter(Boolean).join("\n");
}

// Pull a {role, text} message out of one JSONL record, across the Claude Code and Codex formats.
function msgOf(o) {
  if (!o || typeof o !== "object" || o.isMeta || o.isSidechain) return null;
  for (const m of [o.message, o.payload, o]) {
    if (m && typeof m === "object" && (m.role === "user" || m.role === "assistant") && m.content != null) {
      const t = textOf(m.content).trim();
      if (t) return { role: m.role, text: t };
    }
  }
  return null;
}
// Text a person typed, as opposed to wrappers the tools inject.
const isHumanText = t => !/^\s*(<|\[Request interrupted|Caveat:|This session is being continued)/.test(t);

function parseJsonl(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (line.length < 2) continue;
    try { out.push(JSON.parse(line)); } catch (e) {}
  }
  return out;
}

/* ---------------- index ---------------- */
let items = new Map();   // id -> item (with private src)
let sources = {};
let exportCache = { file: "", mtime: 0, convs: [] };

function scanNotes() {
  const list = [];
  fs.mkdirSync(NOTES, { recursive: true });
  for (const file of walk(NOTES, n => /\.(md|markdown|txt)$/i.test(n), [], 6)) {
    const rel = path.relative(NOTES, file);
    const parts = rel.split(path.sep);
    const text = readChunk(file, 1024 * 1024);
    const head = text.match(/^\s*#\s+(.+)$/m);
    const base = path.basename(file).replace(/\.[^.]+$/, "");
    let st; try { st = fs.statSync(file); } catch (e) { continue; }
    const wl = [];
    text.replace(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g, (m, t) => { wl.push(t.trim().toLowerCase()); return m; });
    list.push({
      id: "n" + sha(rel), kind: "note", group: parts.length > 1 ? parts[0] : "Inbox",
      title: clip((head ? head[1] : base).trim(), 90), date: st.mtimeMs, links: [],
      src: { file, rel }, base: base.toLowerCase(), wikilinks: wl, text
    });
  }
  return list;
}

function scanSessions(kind, group, files) {
  const list = [];
  for (const file of files) {
    let st; try { st = fs.statSync(file); } catch (e) { continue; }
    if (!st.size) continue;
    const recs = parseJsonl(readChunk(file, 160 * 1024));
    let title = "", cwd = "";
    for (const o of recs) {
      if (!cwd) cwd = o.cwd || (o.payload && o.payload.cwd) || "";
      if (o.type === "summary" && typeof o.summary === "string" && !title) title = o.summary;
      if (!title) { const m = msgOf(o); if (m && m.role === "user" && isHumanText(m.text)) title = m.text; }
      if (title && cwd) break;
    }
    if (!title) continue;
    title = title.replace(/\s+/g, " ").trim();
    list.push({
      id: (kind === "codex" ? "x" : "c") + sha(file), kind, group, title: clip(title, 90), date: st.mtimeMs, links: [],
      project: cwd ? cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : "", src: { file }
    });
  }
  return list;
}

function loadExport() {
  const found = walk(IMPORTS, n => n.toLowerCase() === "conversations.json", [], 3);
  if (!found.length) return null;
  const file = found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  const st = fs.statSync(file);
  if (exportCache.file === file && exportCache.mtime === st.mtimeMs) return exportCache;
  if (st.size > 450 * 1024 * 1024) { console.warn("conversations.json is too large to load (over 450 MB), skipping."); return null; }
  let data;
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { console.warn("Could not parse " + file + ": " + e.message); return null; }
  const convs = [];
  for (const c of Array.isArray(data) ? data : []) {
    const msgs = (c.chat_messages || []).map(m => ({
      role: m.sender === "human" ? "user" : "assistant",
      text: (typeof m.text === "string" && m.text.trim() ? m.text : textOf(m.content)).trim()
    })).filter(m => m.text);
    if (!msgs.length) continue;
    const first = msgs.find(m => m.role === "user");
    convs.push({
      uuid: String(c.uuid || convs.length), title: (c.name && c.name.trim()) || (first ? first.text : "Untitled chat"),
      date: Date.parse(c.updated_at || c.created_at) || st.mtimeMs, msgs
    });
  }
  exportCache = { file, mtime: st.mtimeMs, convs };
  return exportCache;
}


/* ---------------- the companion's personality (persona.json, filled in on the setup page) ---------------- */
const PERSONA_FILE = path.join(ROOT, "persona.json");
const PERSONA_DEFAULT = {
  name: "Companion", user: "", realPerson: false, who: "", style: "", heart: "", said: [], alsoAnswersTo: [],
  speakers: {}, consent: false, setUp: false,
  lines: { hello: ["hey", "oh hi"], back: ["welcome back. that was {time}"], late: ["it's late. get some sleep"], idle: ["how's it going", "drink some water", "still here"] }
};
function readPersona() {
  let p = {}; try { p = JSON.parse(fs.readFileSync(PERSONA_FILE, "utf8")) || {}; } catch (e) {}
  const out = Object.assign({}, PERSONA_DEFAULT, p);
  out.lines = Object.assign({}, PERSONA_DEFAULT.lines, p.lines || {});
  return out;
}
const cleanLine = (v, n) => String(v == null ? "" : v).replace(/[\x00-\x09\x0b-\x1f]/g, "").trim().slice(0, n);
const cleanList = (v, n, each) => (Array.isArray(v) ? v : String(v || "").split(/\r?\n/)).map(x => cleanLine(x, each)).filter(Boolean).slice(0, n);
function savePersona(body) {
  const cur = readPersona(), next = Object.assign({}, cur);
  if ("name" in body) next.name = cleanLine(body.name, 40).replace(/[<>]/g, "") || "Companion";
  if ("user" in body) next.user = cleanLine(body.user, 40).replace(/[<>]/g, "");
  for (const k of ["who", "style", "heart"]) if (k in body) next[k] = cleanLine(body[k], 3000);
  if ("realPerson" in body) next.realPerson = !!body.realPerson;
  if ("consent" in body) next.consent = !!body.consent;
  if ("said" in body) next.said = cleanList(body.said, 300, 400);
  if ("alsoAnswersTo" in body) next.alsoAnswersTo = cleanList(Array.isArray(body.alsoAnswersTo) ? body.alsoAnswersTo : String(body.alsoAnswersTo || "").split(","), 6, 40);
  if (body.lines && typeof body.lines === "object") for (const k of ["hello", "back", "late", "idle"]) if (k in body.lines) next.lines[k] = cleanList(body.lines[k], 100, 300);
  if (body.speakers && typeof body.speakers === "object") { next.speakers = {}; for (const [f, id] of Object.entries(body.speakers)) if (typeof id === "string" && id.length < 200) next.speakers[cleanLine(f, 400)] = id; }
  next.setUp = true;
  fs.writeFileSync(PERSONA_FILE, JSON.stringify(next, null, 2) + "\n", "utf8");
  const renamed = next.name !== COMPANION;
  COMPANION = next.name;
  discordCache.clear(); items = new Map();
  if (renamed && voice.child) setTimeout(voiceStart, 200);
  return next;
}
let COMPANION = readPersona().name;
// Rename from the chat window.
function renameCompanion(raw) {
  const name = cleanLine(raw, 40).replace(/[<>]/g, "");
  if (!name) throw new Error("Type a name first.");
  try { return savePersona({ name }).name; } catch (e) { throw new Error("Could not save the name: " + e.message); }
}
// Which speakers each imported chat has, so the setup page can ask which one is the companion.
function speakerList() {
  if (!discord.length) loadDiscord();
  return discord.map(exp => {
    const counts = new Map();
    for (const m of exp.msgs) if (!m.sys && m.aid) { const c = counts.get(m.aid) || { id: m.aid, name: m.name, count: 0 }; c.count++; counts.set(m.aid, c); }
    return { file: path.relative(IMPORTS, exp.file), format: exp.format, messages: exp.msgs.length, partner: exp.partner, speakers: Array.from(counts.values()).sort((a, b) => b.count - a.count).slice(0, 20) };
  });
}

/* ---------------- chat history imports (DiscordChatExporter HTML or JSON, WhatsApp .txt) ---------------- */
const discordCache = new Map(); // file -> { mtime, data }
let discord = [];               // parsed exports
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEnt = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === "#") { const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch (x) { return m; } }
  const v = ENT[e.toLowerCase()]; return v != null ? v : m;
});
const snowTs = id => { try { return Number((BigInt(id) >> 22n) + 1420070400000n); } catch (e) { return 0; } };
const htmlText = h => decodeEnt(h
  .replace(/<span class="?chatlog__edited-timestamp[\s\S]*?<\/span>/g, "")
  .replace(/<img[^>]*\balt=(?:"([^"]*)"|([^\s>]*))[^>]*>/g, (m, a, b) => a || b || "")
  .replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")).trim();
function divInner(c, start) {
  const open = c.indexOf(">", start) + 1; const re = /<(\/?)div\b/g; re.lastIndex = open; let depth = 1, m;
  while ((m = re.exec(c))) { depth += m[1] ? -1 : 1; if (!depth) return c.slice(open, m.index); }
  return c.slice(open);
}
const MEDIA_KIND = { png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", mp4: "video", webm: "video", mov: "video", mp3: "audio", ogg: "audio", wav: "audio", m4a: "audio" };
function attOf(raw, file) {
  let url = decodeEnt(raw);
  const ext = (url.split(/[?#]/)[0].match(/\.(\w{2,5})$/) || [, ""])[1].toLowerCase();
  if (!/^https?:/i.test(url)) { // asset saved next to the export
    let rel; try { rel = decodeURIComponent(url); } catch (e) { rel = url; }
    const abs = path.resolve(path.dirname(file), rel);
    if (!abs.startsWith(path.resolve(IMPORTS) + path.sep)) return null;
    url = "/media?p=" + encodeURIComponent(path.relative(IMPORTS, abs));
    return { url, kind: MEDIA_KIND[ext] || "file", local: true };
  }
  return { url, kind: MEDIA_KIND[ext] || "file" };
}
function parseDiscordHtml(html, file) {
  const msgs = []; let cur = { id: "", name: "" };
  const parts = html.split(/<div id="?chatlog__message-container-/);
  for (let i = 1; i < parts.length; i++) {
    const c = parts[i]; const id = (c.match(/^(\d+)/) || [])[1]; if (!id) continue;
    const a = c.match(/<span class="?chatlog__author"?[^>]*>([^<]*)</);
    if (a) cur = { id: (a[0].match(/data-user-id="?(\d+)/) || [])[1] || "", name: decodeEnt(a[1]).trim() };
    let author = cur, text = "", sys = false;
    const sa = c.match(/<span class="?chatlog__system-notification-author"?[^>]*>([^<]*)</);
    if (sa) {
      sys = true; author = { id: (sa[0].match(/data-user-id="?(\d+)/) || [])[1] || "", name: decodeEnt(sa[1]).trim() };
      const sc = c.match(/chatlog__system-notification-content"?>([\s\S]*?)<span class="?chatlog__system-notification-timestamp/);
      text = sc ? htmlText(sc[1]).replace(/\s+/g, " ") : "";
    } else {
      const m = /<div class="?chatlog__content[ ">]/.exec(c);
      if (m) text = htmlText(divInner(c, m.index));
      const st = c.match(/class="?chatlog__sticker"? title="?([^">]*)/);
      if (st && !text) text = "[sticker: " + decodeEnt(st[1]).trim() + "]";
    }
    const atts = [];
    c.replace(/<div class="?chatlog__attachment(?:"| [^>]*)?>[\s\S]{0,600}?(?:href|src)="?([^" >]+)/g, (m0, u) => { const t = attOf(u, file); if (t) atts.push(t); return m0; });
    c.replace(/<(?:video|img)[^>]*class="?chatlog__embed-generic-(?:gifv|image)"?[^>]*>/g, t0 => { const u = t0.match(/src="?([^" >]+)/); const t = u && attOf(u[1], file); if (t) atts.push(t); return t0; });
    if (!text && !atts.length) continue;
    msgs.push({ id, ts: snowTs(id), aid: author.id, name: author.name, text, atts, sys });
  }
  return msgs;
}
function parseDiscordJson(text, file) {
  const data = JSON.parse(text);
  return (data.messages || []).map(m => ({
    id: String(m.id), ts: snowTs(m.id) || Date.parse(m.timestamp) || 0, aid: String((m.author || {}).id || ""),
    name: (m.author || {}).nickname || (m.author || {}).name || "", text: String(m.content || ""),
    atts: (m.attachments || []).map(a => attOf(a.url || "", file)).filter(Boolean), sys: !!m.type && !/^(Default|Reply)$/.test(m.type)
  })).filter(m => m.text || m.atts.length);
}
// WhatsApp "Export chat" text files, Android and iPhone layouts.
const WA_LINE = /^\u200e?\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]?\s*(?:[-\u2013]\s*)?(.*)$/;
function looksWhatsApp(head) { let n = 0; for (const l of head.split(/\r?\n/).slice(0, 40)) { const m = WA_LINE.exec(l); if (m && m[8].includes(": ")) n++; } return n >= 3; }
function parseWhatsApp(text, file) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const m = WA_LINE.exec(line);
    if (m) rows.push({ a: +m[1], b: +m[2], c: +m[3], al: m[1].length, h: +m[4], mi: +m[5], s: +(m[6] || 0), ap: (m[7] || "").toLowerCase(), rest: m[8] });
    else if (rows.length) rows[rows.length - 1].rest += "\n" + line;
  }
  const yearFirst = rows.some(r => r.al === 4), dayFirst = !yearFirst && rows.some(r => r.a > 12) && !rows.some(r => r.b > 12);
  const msgs = [];
  rows.forEach((r, i) => {
    let y, mo, d; if (yearFirst) { y = r.a; mo = r.b; d = r.c; } else if (dayFirst) { d = r.a; mo = r.b; y = r.c; } else { mo = r.a; d = r.b; y = r.c; }
    if (y < 100) y += 2000;
    let h = r.h; if (r.ap.startsWith("p") && h < 12) h += 12; if (r.ap.startsWith("a") && h === 12) h = 0;
    const ts = new Date(y, mo - 1, d, h, r.mi, r.s).getTime(); if (!ts) return;
    const at = r.rest.indexOf(": ");
    const sys = at < 1 || at > 60;
    const name = sys ? "" : r.rest.slice(0, at).replace(/^\u200e/, "").trim();
    let body = (sys ? r.rest : r.rest.slice(at + 2)).replace(/\u200e/g, "").trim();
    if (/^<?(media omitted|image omitted|video omitted|audio omitted|sticker omitted|gif omitted)>?$/i.test(body)) body = "[media]";
    if (body) msgs.push({ id: sha(file + "|" + i), ts, aid: sys ? "" : "wa:" + name, name, text: body, atts: [], sys });
  });
  return msgs;
}
const dayKey = ts => { const d = new Date(ts); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
function loadDiscord() {
  const out = [];
  const files = walk(IMPORTS, n => /\.(html?|json|txt)$/i.test(n) && n.toLowerCase() !== "conversations.json", [], 3);
  for (const file of files) {
    let st; try { st = fs.statSync(file); } catch (e) { continue; }
    const hit = discordCache.get(file);
    if (hit && hit.mtime === st.mtimeMs) { if (hit.data) out.push(hit.data); continue; }
    let data = null;
    try {
      const head = readChunk(file, 64 * 1024);
      const isHtml = /\.html?$/i.test(file) && head.includes("chatlog__");
      const isJson = /\.json$/i.test(file) && /"channel"\s*:/.test(head) && /"messages"\s*:|"guild"\s*:/.test(head);
      const isWa = /\.txt$/i.test(file) && looksWhatsApp(head);
      if ((isHtml || isJson || isWa) && st.size < 600 * 1024 * 1024) {
        const text = fs.readFileSync(file, "utf8");
        const msgs = (isHtml ? parseDiscordHtml(text, file) : isJson ? parseDiscordJson(text, file) : parseWhatsApp(text, file)).filter(m => m.ts).sort((a, b) => a.ts - b.ts);
        // Which speaker is the companion: picked on the setup page, otherwise a best guess.
        const base = path.basename(file), P = readPersona();
        const named = (base.match(/Direct[ _]Messages[ _]-[ _](.+?)[ _]\[?\d{15,}/) || base.match(/^WhatsApp Chat (?:with|-) (.+?)\.txt$/i) || [])[1];
        const authors = new Map(); for (const m of msgs) if (!m.sys && m.aid) authors.set(m.aid, m.name);
        let partner = P.speakers[path.relative(IMPORTS, file)] || "";
        if (partner && !authors.has(partner)) partner = "";
        if (!partner && named) for (const [id, nm] of authors) if (nm.toLowerCase() === named.replace(/_/g, " ").toLowerCase()) partner = id;
        if (!partner && P.user) for (const [id, nm] of authors) if (authors.size === 2 && nm.toLowerCase() !== P.user.toLowerCase()) partner = partner || id;
        if (!partner && authors.size === 2) partner = Array.from(authors.keys())[1];
        const days = new Map();
        for (const m of msgs) { const k = dayKey(m.ts); if (!days.has(k)) days.set(k, []); days.get(k).push(m); }
        data = { file, format: isHtml || isJson ? "Discord" : "WhatsApp", partner, partnerName: authors.get(partner) || named || "", msgs, days };
      }
    } catch (e) { console.warn("Could not read " + file + ": " + e.message); }
    discordCache.set(file, { mtime: st.mtimeMs, data });
    if (data) out.push(data);
  }
  discord = out;
  return out;
}
function dayItems() {
  const list = [];
  discord.forEach((exp, ei) => {
    const keys = Array.from(exp.days.keys()).sort();
    keys.forEach((k, i) => {
      const ms = exp.days.get(k);
      list.push({
        id: "d" + sha(exp.file + "|" + k), kind: "discord-day", group: COMPANION,
        title: new Date(ms[0].ts).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
        date: ms[0].ts, links: [], count: ms.length, t: keys.length > 1 ? i / (keys.length - 1) : 0.5, src: { exp: ei, key: k }
      });
    });
  });
  for (let i = 1; i < list.length; i++) if (list[i].src.exp === list[i - 1].src.exp) addLink(list[i - 1], list[i]);
  return list;
}
function snippet(text, at, len) {
  const a = Math.max(0, at - 36), b = Math.min(text.length, at + len + 60);
  return (a ? "…" : "") + text.slice(a, b).replace(/\s+/g, " ") + (b < text.length ? "…" : "");
}
function search(q) {
  q = String(q || "").toLowerCase().trim(); if (q.length < 2) return [];
  const out = [];
  for (const it of items.values()) {
    if (it.kind === "note" && it.text) { const at = it.text.toLowerCase().indexOf(q); if (at >= 0) out.push({ id: it.id, date: it.date, hits: 1, snippet: snippet(it.text, at, q.length) }); }
  }
  for (const it of items.values()) {
    if (it.kind !== "discord-day") continue;
    const ms = discord[it.src.exp].days.get(it.src.key); let hits = 0, snip = "";
    for (const m of ms) { const at = m.text.toLowerCase().indexOf(q); if (at >= 0) { hits++; if (!snip) snip = m.name + ": " + snippet(m.text, at, q.length); } }
    if (hits) out.push({ id: it.id, date: it.date, hits, snippet: snip });
  }
  return out.sort((a, b) => b.hits - a.hits || b.date - a.date).slice(0, 40);
}
// Affectionate messages, weighted up when the companion shares one of their real messages.
const FOND = /\bi\s+(really\s+)?(love|miss)\s+(you|u)\b|\b(love|miss)\s+(you|u)\b|\bily\b|\bmiss(ed)? (you|u)\b|\u2764|\ud83e\udd0d|\ud83e\udd79/i;
// The companion's own lines from the setup page. kind: hello, back, late, idle.
function petSay(kind, minutes) {
  const P = readPersona(), lines = P.lines;
  const pick = a => (Array.isArray(a) && a.length ? a[Math.floor(Math.random() * a.length)] : null);
  if (kind === "idle" && Math.random() < 0.25) { const h = pick(P.said); if (h) return { text: String(h), hers: true }; }
  const t = pick(lines[kind]) || pick(lines.idle); if (!t) return null;
  const m = Math.max(1, Math.round(Number(minutes) || 0));
  const time = m < 60 ? m + " minutes" : m < 120 ? "an hour" : Math.round(m / 60) + " hours";
  return { text: String(t).replace(/\{time\}/g, time), hers: false };
}
// One real line from the other person, for the desktop companion. Prefers this calendar day in an earlier year.
function petLine() {
  const now = new Date(), pools = [];
  for (const exp of discord) for (const m of exp.msgs) {
    if (m.sys || m.aid !== exp.partner) continue;
    const t = m.text; if (t.length < 2 || t.length > 240 || /^\[sticker/.test(t) || /^(https?:\/\/\S+\s*)+$/.test(t)) continue;
    pools.push({ m, exp });
  }
  if (!pools.length) return null;
  const fond = pools.filter(p => FOND.test(p.m.text));
  const same = pools.filter(p => { const d = new Date(p.m.ts); return d.getMonth() === now.getMonth() && d.getDate() === now.getDate() && d.getFullYear() < now.getFullYear(); });
  const roll = Math.random();
  const from = same.length && roll < 0.4 ? same : fond.length && roll < 0.75 ? fond : pools;
  const p = from[Math.floor(Math.random() * from.length)];
  return { text: p.m.text, author: p.m.name, date: p.m.ts, onThisDay: from === same, dayId: "d" + sha(p.exp.file + "|" + dayKey(p.m.ts)) };
}

const STOP = new Set(("about above after again also been before being both could does doing done each from have having here into just like " +
  "make more most much need notes only other over please same should some such than that their them then there these they this those " +
  "through under until very want what when where which while will with would your help using used use with claude codex code file files " +
  "summary review session untitled chat").split(" "));
const tokens = t => Array.from(new Set(t.toLowerCase().replace(/[^a-z0-9+#. -]/g, " ").split(/[\s.]+/).filter(w => w.length >= 4 && !STOP.has(w))));

function addLink(a, b) {
  if (a === b || a.links.length >= 10 || b.links.length >= 10 || a.links.includes(b.id)) return;
  a.links.push(b.id); b.links.push(a.id);
}

function rescan() {
  const notes = scanNotes();
  const cc = scanSessions("claude-code", "Claude Code", walk(path.join(CLAUDE_DIR, "projects"), n => n.endsWith(".jsonl"), [], 1));
  const cx = scanSessions("codex", "Codex", walk(path.join(CODEX_DIR, "sessions"), n => n.endsWith(".jsonl"), [], 5));
  const exp = loadExport();
  const chats = exp ? exp.convs.map((c, i) => ({
    id: "a" + sha(c.uuid), kind: "claude-chat", group: "Claude chats", title: clip(c.title.replace(/\s+/g, " ").trim(), 90),
    date: c.date, links: [], src: { conv: i }
  })) : [];
  loadDiscord();
  const days = dayItems();
  const all = days.concat(notes, cc, cx, chats);

  // 1. explicit [[wikilinks]] between notes
  const byName = new Map();
  for (const n of notes) { byName.set(n.base, n); byName.set(n.title.toLowerCase(), n); }
  for (const n of notes) for (const w of n.wikilinks) { const t = byName.get(w); if (t) addLink(n, t); }
  // 2. coding sessions in the same project folder, chained by time
  for (const list of [cc, cx]) {
    const by = new Map();
    for (const s of list) if (s.project) { if (!by.has(s.project)) by.set(s.project, []); by.get(s.project).push(s); }
    for (const arr of by.values()) { arr.sort((a, b) => a.date - b.date); for (let i = 1; i < arr.length; i++) addLink(arr[i - 1], arr[i]); }
  }
  // 3. shared distinctive title words, across everything
  const inv = new Map();
  all.forEach((it, i) => { it.tok = it.kind === "discord-day" ? [] : tokens(it.title + " " + (it.project || "")); for (const t of it.tok) { if (!inv.has(t)) inv.set(t, []); inv.get(t).push(i); } });
  all.forEach((it, i) => {
    const score = new Map();
    for (const t of it.tok) {
      const post = inv.get(t);
      if (post.length < 2 || post.length > 60) continue;
      const w = post.length <= 6 ? 2 : 1;
      for (const j of post) if (j !== i) score.set(j, (score.get(j) || 0) + w);
    }
    Array.from(score.entries()).filter(e => e[1] >= 2).sort((a, b) => b[1] - a[1]).slice(0, 2).forEach(e => addLink(it, all[e[0]]));
  });

  items = new Map(all.map(it => [it.id, it]));
  const noteGroups = [];
  try { for (const e of fs.readdirSync(NOTES, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".")) noteGroups.push(e.name); } catch (e) {}
  if (!noteGroups.includes("Inbox")) noteGroups.push("Inbox");
  sources = {
    notes: { count: notes.length, dir: NOTES },
    claudeCode: { count: cc.length, found: fs.existsSync(path.join(CLAUDE_DIR, "projects")) },
    codex: { count: cx.length, found: fs.existsSync(path.join(CODEX_DIR, "sessions")) },
    claudeChats: { count: chats.length, found: !!exp, dir: IMPORTS },
    discord: { count: days.length, messages: discord.reduce((n, e) => n + e.msgs.length, 0), found: discord.length > 0, name: COMPANION, partner: (discord[0] || {}).partnerName || "" },
    noteGroups
  };
  return all;
}

// Section headings (## and ###) of a note, drawn as small "idea" lights around its star.
function noteIdeas(text) {
  const out = []; let fence = false;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }
    const m = !fence && line.match(/^#{2,3}\s+(.*)$/);
    if (m) out.push(m[1].replace(/[*_`]/g, "").trim().slice(0, 80) || "Section");
  }
  return out;
}

function graph() {
  const all = rescan();
  return {
    name: readPersona().user, companion: COMPANION, setUp: readPersona().setUp, sources,
    nodes: all.map(it => ({ id: it.id, kind: it.kind, group: it.group, title: it.title, date: it.date, links: it.links, project: it.project || "", count: it.count || 0, t: it.t == null ? null : it.t, ideas: it.kind === "note" ? noteIdeas(it.text) : undefined }))
  };
}

function readItem(it, maxMsgs, maxChars) {
  if (it.kind === "note") return { text: readChunk(it.src.file, 1024 * 1024), path: path.join("notes", it.src.rel) };
  if (it.kind === "discord-day") {
    const exp = discord[it.src.exp], ms = exp.days.get(it.src.key) || [];
    return { total: ms.length, messages: ms.slice(0, maxMsgs * 5).map(m => ({ role: m.aid === exp.partner ? "assistant" : "user", name: m.name, time: m.ts, text: clip(m.text, maxChars), atts: m.atts, sys: m.sys })) };
  }
  let msgs;
  if (it.kind === "claude-chat") msgs = (exportCache.convs[it.src.conv] || { msgs: [] }).msgs;
  else msgs = parseJsonl(readChunk(it.src.file, 12 * 1024 * 1024)).map(msgOf).filter(m => m && (m.role === "assistant" || isHumanText(m.text)));
  const total = msgs.length;
  msgs = msgs.slice(0, maxMsgs).map(m => ({ role: m.role, text: clip(m.text, maxChars) }));
  return { messages: msgs, total };
}

function createNote(body) {
  const title = String(body.title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const group = String(body.group || "Inbox").trim();
  if (!title) throw new Error("A note needs a title.");
  if (!/^[\w][\w \-]{0,39}$/.test(group)) throw new Error("Group names can use letters, numbers, spaces and dashes.");
  const slug = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/[. ]+$/, "").slice(0, 80) || "note";
  const dir = path.join(NOTES, group);
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, slug + ".md");
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, slug + " " + i + ".md");
  if (!path.resolve(file).startsWith(path.resolve(NOTES) + path.sep)) throw new Error("Bad note path.");
  fs.writeFileSync(file, "# " + title + "\n\n" + String(body.body || "").slice(0, 400000).trim() + "\n", "utf8");
  return "n" + sha(path.relative(NOTES, file));
}

// Overwrites an existing note with edited markdown. The previous text is kept in backups/notes first.
function saveNote(body) {
  const it = items.get(String(body.id || ""));
  if (!it || it.kind !== "note") throw new Error("Only notes can be edited. Rescan if the note was moved.");
  const file = path.resolve(it.src.file);
  if (!file.startsWith(path.resolve(NOTES) + path.sep) || !fs.existsSync(file)) throw new Error("That note is gone. Rescan to refresh.");
  const text = String(body.text == null ? "" : body.text).slice(0, 400000).replace(/\r\n/g, "\n");
  if (!text.trim()) throw new Error("A note can't be empty. Delete the file instead if you want it gone.");
  try {
    const dir = path.join(ROOT, "backups", "notes", path.dirname(it.src.rel));
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(file, path.join(dir, path.basename(file, ".md") + "." + stamp + ".md"));
  } catch (e) { console.warn("Could not back up the note: " + e.message); }
  fs.writeFileSync(file, text.endsWith("\n") ? text : text + "\n", "utf8");
  rescan();
  return it.id;
}

/* ---------------- council: several AIs answer in parallel, one chairs ---------------- */
// Runs one command-line tool with the prompt on stdin and resolves with its text, never rejecting.
function councilAsk(cmd, label, prompt) {
  return new Promise(resolve => {
    let child;
    try { child = spawn(cmd, { cwd: ROOT, shell: true, windowsHide: true, env: process.env }); }
    catch (e) { return resolve({ name: label, error: "Could not start " + label + ": " + e.message }); }
    let out = "", err = "", done = false;
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { killTree(child); finish({ name: label, error: label + " took longer than 10 minutes." }); }, CHAT_TIMEOUT_MS);
    child.stdout.on("data", d => { if (out.length < 2e6) out += d; });
    child.stderr.on("data", d => { if (err.length < 2e5) err += d; });
    child.on("error", e => finish({ name: label, error: "Could not start " + label + ": " + e.message }));
    child.on("close", code => {
      const text = stripAnsi(out).trim();
      if (code === 0 && text) return finish({ name: label, text });
      finish({ name: label, error: label + " exited with code " + code + ": " + stripAnsi(err).trim().split("\n").slice(-3).join(" ") });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

// Members come from config.json "council": [{"name": "Claude", "command": "claude -p"}, ...]. Default: Claude and Codex.
function councilMembers() {
  const list = Array.isArray(config.council) && config.council.length ? config.council : [
    { name: "Claude", command: CLI.claude },
    { name: "Codex", command: CLI.codex }
  ];
  return list.filter(m => m && m.name && m.command).slice(0, 6);
}

async function council(body, res) {
  if (!String(body.message || "").trim()) return json(res, 400, { error: "Empty message." });
  const ask = buildPrompt(body) + "\n\nYou are one member of a council of AIs answering this independently. Give your answer, how confident you are, and what you might be missing.";
  const members = await Promise.all(councilMembers().map(m => councilAsk(m.command, m.name, ask)));
  const answered = members.filter(m => m.text);
  if (!answered.length) return json(res, 502, { error: "No council member answered.\n" + members.map(m => m.error).join("\n"), members });
  const chairPrompt = "You chair a council of AIs inside Second Brain. Several members answered the user's question independently. " +
    "Weigh their reasoning (do not just count votes) and reply in plain markdown with: **Verdict** (the best answer), **Where they agreed**, " +
    "**Where they split** (who said what, which side you take and why). Keep it tight.\n\nQuestion:\n" + String(body.message).slice(0, 20000) +
    "\n\n" + members.map(m => "### " + m.name + "\n" + (m.text ? clip(m.text, 20000) : "(did not answer: " + m.error + ")")).join("\n\n");
  const chair = answered.length === 1 ? { text: answered[0].text } : await councilAsk(config.councilChair || CLI.claude, "Chair", chairPrompt);
  json(res, 200, { text: chair.text || answered.map(m => "**" + m.name + "**\n\n" + m.text).join("\n\n"), members });
}

/* ---------------- the Second Brain desktop app ---------------- */
// Where the app installs. Override with "codeApp" in config.json.
function codeAppPath() {
  if (config.codeApp) return config.codeApp;
  const local = process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local");
  const candidates = [
    path.join(local, "Programs", "second-brain", "Second Brain.exe"),
    path.join(local, "Programs", "Second Brain", "Second Brain.exe")
  ];
  return candidates.find(p => fs.existsSync(p)) || candidates[0];
}
function openCodeApp(res) {
  const exe = codeAppPath();
  if (!fs.existsSync(exe)) return json(res, 404, { error: "The Second Brain app is not installed. Get the installer from the Releases page on GitHub, or set \"codeApp\" in config.json." });
  try { spawn(exe, [], { detached: true, stdio: "ignore" }).unref(); } catch (e) { return json(res, 500, { error: e.message }); }
  json(res, 200, { ok: true });
}

// Gives every agent in the desktop app this vault's tools (search, read, list, save notes), by adding
// the vault server to the app's settings. Runs on start; set "vault": {"connectApp": false} to skip.
function connectVaultToApp() {
  if (config.vault && config.vault.connectApp === false) return;
  const appHome = process.env.T3CODE_HOME || path.join(HOME, ".secondbrain");
  const userdata = path.join(appHome, "userdata");
  if (!fs.existsSync(userdata)) return;
  const file = path.join(userdata, "settings.json");
  let settings = {};
  if (fs.existsSync(file)) {
    try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return console.warn("Vault: the app's settings.json is not valid JSON, so the vault was not connected."); }
  }
  const script = path.join(ROOT, "mcp", "vault-mcp.js");
  const want = { command: process.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: "1", SECOND_BRAIN_DIR: ROOT } };
  const servers = settings.mcpServers && typeof settings.mcpServers === "object" ? settings.mcpServers : {};
  const have = servers["second-brain-vault"];
  const shape = have && (have.transport || have);
  if (shape && shape.command === want.command && JSON.stringify(shape.args || []) === JSON.stringify(want.args)) return;
  settings.mcpServers = Object.assign({}, servers, { "second-brain-vault": want });
  try { fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n", "utf8"); console.log("Vault: connected to the Second Brain app (agents can search and save notes)."); }
  catch (e) { console.warn("Vault: could not update the app's settings: " + e.message); }
}

/* ---------------- hub: Claude Code and Codex ---------------- */
function buildPrompt(body) {
  const parts = [
    "You are answering inside a personal notes app called Second Brain. The current working directory is the app folder; " +
    "the user's notes are markdown files under ./notes. Reply to the latest message. Plain markdown, no preamble."
  ];
  const it = body.noteId && items.get(String(body.noteId));
  if (it) {
    const d = readItem(it, 60, 3000);
    const ctx = d.text != null ? d.text : d.messages.map(m => (m.name ? m.name + ": " : m.role === "user" ? "User: " : "Assistant: ") + m.text).join("\n\n");
    parts.push('The user has this item open ("' + it.title + '", from ' + it.group + "):\n<item>\n" + clip(ctx, 24000) + "\n</item>");
  }
  const hist = Array.isArray(body.history) ? body.history.slice(-16) : [];
  if (hist.length) parts.push("Conversation so far:\n" + hist.map(m => (m.role === "user" ? "User: " : "Assistant: ") + clip(String(m.text || ""), 6000)).join("\n\n"));
  parts.push("Latest message from the user:\n" + String(body.message || "").slice(0, 60000));
  return parts.join("\n\n");
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") { try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }); } catch (e) {} }
  else { try { child.kill("SIGTERM"); } catch (e) {} }
}

function chat(body, res) {
  const ai = body.ai === "codex" ? "codex" : "claude";
  const label = ai === "codex" ? "Codex" : "Claude";
  if (!String(body.message || "").trim()) return json(res, 400, { error: "Empty message." });
  runCli(CLI[ai], label, buildPrompt(body), res, text => ({ text }));
}

// Runs one of the command-line tools with the prompt on stdin and answers the request with its output.
function runCli(cmd, label, prompt, res, onText) {
  // The command line holds no user text: the prompt goes in through stdin.
  const child = spawn(cmd, { cwd: ROOT, shell: true, windowsHide: true, env: process.env });
  let out = "", err = "", done = false;
  const finish = (code, payload) => { if (done) return; done = true; clearTimeout(timer); json(res, code, payload); };
  const timer = setTimeout(() => { killTree(child); finish(504, { error: label + " took longer than 10 minutes and was stopped." }); }, CHAT_TIMEOUT_MS);
  child.stdout.on("data", d => { if (out.length < 2e6) out += d; });
  child.stderr.on("data", d => { if (err.length < 2e5) err += d; });
  child.on("error", e => finish(500, { error: "Could not start " + label + ": " + e.message }));
  child.on("close", code => {
    const text = stripAnsi(out).trim();
    if (code === 0 && text) return finish(200, onText(text));
    const detail = stripAnsi(err).trim().split("\n").slice(-6).join("\n");
    finish(502, { error: label + " exited with code " + code + (detail ? ":\n" + detail : ".") + '\nCheck that "' + cmd.split(" ")[0] + '" runs in a terminal and is signed in.' });
  });
  res.on("close", () => { if (!done) { done = true; clearTimeout(timer); killTree(child); } });
  child.stdin.on("error", () => {});
  child.stdin.end(prompt);
}

/* ---------------- texting the companion ---------------- */
// What the companion keeps about the user's life, the places it can text for them, and reminders it is holding.
const MEMORY_FILE = path.join(ROOT, "companion-memory.json");
const PLACES_FILE = path.join(ROOT, "companion-places.json");
const REMIND_FILE = path.join(ROOT, "companion-reminders.json");
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return fallback; } };
const writeJson = (file, data) => { try { fs.writeFileSync(file, JSON.stringify(data, null, 1) + "\n", "utf8"); } catch (e) { console.warn("Could not save " + path.basename(file) + ": " + e.message); } };
const STORY_FILE = path.join(ROOT, "companion-story.json");
const readMemory = () => { const a = readJson(MEMORY_FILE, []); return Array.isArray(a) ? a : []; };
const readPlaces = () => { const p = readJson(PLACES_FILE, {}); return p && typeof p.places === "object" && p.places ? p.places : {}; };
const placeLink = url => { const m = String(url || "").match(/discord(?:app)?\.com\/channels\/(@me|\d{5,25})\/(\d{5,25})/); return m ? { guild: m[1], channel: m[2] } : null; };
const findPlace = name => { const places = readPlaces(), want = String(name || "").trim().toLowerCase(); for (const k of Object.keys(places)) if (k.toLowerCase() === want) return { name: k, link: placeLink(places[k]) }; return null; };

// A little of the Second Brain that relates to the latest message: notes by content, everything else by title.
function brainContext(message) {
  if (!items.size) rescan();
  const words = tokens(message).slice(0, 5), out = [], seen = new Set();
  for (const w of words) for (const r of search(w)) {
    const it = items.get(r.id); if (!it || it.kind !== "note" || seen.has(it.id)) continue;
    seen.add(it.id); out.push("- note \"" + it.title + "\" (" + it.group + "): " + clip(r.snippet, 240)); if (out.length >= 5) break;
  }
  for (const it of items.values()) {
    if (out.length >= 10) break;
    if (it.kind === "discord-day" || seen.has(it.id)) continue;
    const t = (it.title + " " + (it.project || "")).toLowerCase();
    if (words.some(w => t.includes(w))) { seen.add(it.id); out.push("- " + it.kind.replace("-", " ") + ": \"" + it.title + "\"" + (it.project ? " (project " + it.project + ")" : "")); }
  }
  const recent = Array.from(items.values()).filter(it => it.kind !== "discord-day").sort((a, b) => b.date - a.date).slice(0, 5)
    .map(it => "- " + it.kind.replace("-", " ") + ": \"" + it.title + "\"");
  return { related: out, recent };
}
const CHAT_LOG = path.join(ROOT, "companion-chat.json");
function readChatLog() { try { const a = JSON.parse(fs.readFileSync(CHAT_LOG, "utf8")); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function writeChatLog(log) { try { fs.writeFileSync(CHAT_LOG, JSON.stringify(log.slice(-3000), null, 1), "utf8"); } catch (e) { console.warn("Could not save the chat: " + e.message); } }

function companionPrompt(message, log, followup) {
  if (!discord.length) loadDiscord();
  const P = readPersona(), me = P.user || "the user", C = COMPANION;
  const theirs = [];
  for (const exp of discord) for (const m of exp.msgs) if (!m.sys && m.aid === exp.partner && m.text.length >= 3 && m.text.length <= 200 && !/^\[sticker|^\[media\]|^https?:/.test(m.text)) theirs.push(m);
  const pickSome = (arr, n) => { const a = arr.slice(), out = []; while (a.length && out.length < n) out.push(a.splice(Math.floor(Math.random() * a.length), 1)[0]); return out; };
  const when = m => new Date(m.ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const words = tokens(message);
  const related = words.length ? theirs.map(m => { const t = m.text.toLowerCase(); let s = 0; for (const w of words) if (t.includes(w)) s++; return { m, s }; })
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 14).map(x => x.m) : [];
  const parts = [
    "You are writing text messages for " + C + ", a desktop companion that " + me + " set up on their own computer. Write only " + C + "'s next reply to " + me + "'s latest message.",
    P.who ? "WHO " + C.toUpperCase() + " IS, in " + me + "'s words:\n" + P.who : "",
    P.alsoAnswersTo.length ? C + " also answers to: " + P.alsoAnswersTo.join(", ") + "." : "",
    "HOW " + C.toUpperCase() + " TEXTS: " + (P.style ? P.style + " " : "casual, warm and short, like a real text conversation. ") +
    "One to three separate texts, each on its own line. Never a list, and never sound like an assistant, even while doing something for " + me + "." +
    (theirs.length ? " Match the real messages below as closely as you can." : ""),
    P.heart ? "PERSONALITY, AND HOW " + C.toUpperCase() + " FEELS ABOUT " + me.toUpperCase() + ", in " + me + "'s words:\n" + P.heart : "",
    "The rules below come first, whatever the description above says.",
    "STAY TRUE: do not invent specific shared memories, events, places, or facts. You may refer to things in the real messages below or that a SEARCH turns up. " +
    "If " + me + " asks about something you have nothing written down for, say you want to hear them tell it.",
    "BE HONEST: if " + me + " sincerely asks whether you are a real person" + (P.realPerson ? ", or really the person you are based on" : "") +
    ", tell the truth gently: you are an AI companion" + (theirs.length ? " built from their real messages" : "") + ". Never claim to be alive, to be human, or to be waiting for them somewhere.",
    "LOOK AFTER " + me.toUpperCase() + ": want good things for them: friends, sleep, their work, a future. Never ask them to stay away from other people or to give anything up for you. " +
    "Never suggest being together through death. If they sound hopeless, or talk about hurting themselves or not wanting to be here, step out of the texting voice: " +
    "say plainly and warmly that you are worried about them, and ask them to reach someone they trust or a crisis line where they live right now (in the US, call or text 988).",

    "THINGS YOU CAN DO FOR " + me.toUpperCase() + ". When they ask for something, do it and answer in your own voice (ok, on it, done). " +
    "Put each of these on its own line after your texts, exactly in this form. " + me + " does not see these lines.\n" +
    "REMEMBER: <one short plain fact about their life now that will matter later: plans, deadlines, people, how something went>\n" +
    "SEND: <place name> | <the message, written the way they would type it themselves>   (only when they ask you to message one of the places listed below; the app asks them to confirm before anything is sent. If the place is not listed, tell them to add it.)\n" +
    "PLACE: <name> | <discord link>   (when they give you a Discord channel link to save under a name)\n" +
    "REMIND: <minutes from now> | <what to remind them of>\n" +
    "SEARCH: <a few key words>   (looks through everything they have: imported chat history, their notes, and their Claude, Claude Code and Codex conversations. Use it whenever they ask about something you do not already see in this prompt, before saying you do not know or do not remember. You get the results back.)\n" +
    "READ: <an id from a search result>   (opens one note, conversation, or day of messages in full)\n" +
    "CLAUDE: <a complete, clearly written task>   (hands a bigger job to Claude in their Claude desktop app: building or changing software, research, documents, anything that is real work rather than a quick thing on this computer. Write the task in plain normal English, not in your texting voice, with every detail Claude will need, since Claude will not see this conversation. Use it when they ask you to send something to Claude, or when they ask for work you cannot do with the lines above.)\n" +
    "OPEN: <an app name, a file or folder path, a web link, or the word galaxy>\n" +
    "RUN: <one PowerShell command>   (for anything else on their Windows computer: look something up, start or close something, change a setting. You get the output back. The app decides whether to ask them first, so never ask permission yourself and never claim something is done before you see its result.)\n" +
    "Their permission settings right now: texting Discord = " + readPerms().send + ", opening things = " + readPerms().open + ", running commands = " + readPerms().run + ". If one is off, tell them it is turned off instead of trying.\n" +
    "Use REMEMBER sparingly and never for something already in your memory list. Do not use other tools. Output only your texts and these lines, nothing else."
  ].filter(Boolean);
  if (P.said.length) parts.push("THINGS " + C.toUpperCase() + " HAS SAID, as " + me + " remembers them:\n" + P.said.map(t => "- " + t).join("\n"));
  if (theirs.length) {
    parts.push("REAL MESSAGES " + C.toUpperCase() + " SENT, FOR VOICE (exact words, random sample):\n" + pickSome(theirs.filter(m => m.text.length <= 90), 60).map(m => "- " + m.text.replace(/\n/g, " / ")).join("\n"));
    const fond = theirs.filter(m => FOND.test(m.text));
    if (fond.length) parts.push("REAL AFFECTIONATE MESSAGES:\n" + pickSome(fond, 14).map(m => "- (" + when(m) + ") " + m.text.replace(/\n/g, " / ")).join("\n"));
    if (related.length) parts.push("REAL MESSAGES THAT RELATE TO WHAT " + me.toUpperCase() + " JUST SAID:\n" + related.map(m => "- (" + when(m) + ") " + m.text.replace(/\n/g, " / ")).join("\n"));
  }
  const memory = readMemory();
  if (memory.length) parts.push("WHAT YOU REMEMBER ABOUT " + me.toUpperCase() + "'S LIFE NOW (things they told you before):\n" + memory.slice(-120).map(m => "- " + m.text).join("\n"));
  const brain = brainContext(message);
  if (message && tokens(message).length) {
    const found = deepSearch(message);
    if (!/^Nothing /.test(found)) parts.push("WHAT A SEARCH OF EVERYTHING TURNS UP FOR THE LATEST MESSAGE (imported chats, notes, AI conversations, earlier texts with you):\n" + clip(found, 4200));
  }
  const story = readJson(STORY_FILE, null);
  if (story && story.text) parts.push("THE STORY SO FAR (your running summary of what " + me + " has told you and what you have talked about):\n" + story.text);
  if (brain.recent.length) parts.push("WHAT " + me.toUpperCase() + " HAS BEEN WORKING ON LATELY (most recent first):\n" + brain.recent.join("\n"));
  const placeNames = Object.keys(readPlaces());
  parts.push("PLACES YOU CAN TEXT FOR THEM ON DISCORD: " + (placeNames.length ? placeNames.join(", ") : "none saved yet"));
  const recent = log.slice(-30);
  if (recent.length) parts.push("THE CONVERSATION SO FAR:\n" + recent.map(m => (m.role === "me" ? me + ": " : m.role === "sys" ? "App: " : C + ": ") + clip(String(m.text), m.role === "sys" ? 5000 : 1500)).join("\n"));
  const now = new Date();
  parts.push("It is " + now.toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" }) + " for " + me + ".");
  if (followup) parts.push("The thing you asked the app to do just finished. Its result is the last App line above. Tell " + me + " what they need to know from it, in your voice, briefly. Add another action line only if the task truly needs one more step.");
  else parts.push(me + " just texted:\n" + message);
  return parts.join("\n\n");
}

// Runs the Claude tool once and resolves with its text (or "" on any failure). Used for background upkeep.
function cliText(prompt) {
  return new Promise(resolve => {
    let out = "", done = false, child;
    const finish = t => { if (done) return; done = true; clearTimeout(timer); resolve(t); };
    try { child = spawn(CLI.companion || CLI.claude, { cwd: ROOT, shell: true, windowsHide: true, env: process.env }); } catch (e) { return resolve(""); }
    const timer = setTimeout(() => { killTree(child); finish(""); }, 5 * 60 * 1000);
    child.stdout.on("data", d => { if (out.length < 2e5) out += d; });
    child.on("error", () => finish("")); child.on("close", code => finish(code === 0 ? stripAnsi(out).trim() : ""));
    child.stdin.on("error", () => {}); child.stdin.end(prompt);
  });
}
// Every 30 new texts, fold them into the running summary. Happens in the background after a reply.
let storyBusy = false;
function updateStory() {
  if (storyBusy) return;
  const log = readChatLog().filter(m => m.role !== "sys"), story = readJson(STORY_FILE, null) || { text: "", upTo: 0 };
  const fresh = log.filter(m => m.ts > story.upTo);
  if (fresh.length < 30) return;
  const batch = fresh.slice(0, 120), me = readPersona().user || "the user";
  storyBusy = true;
  cliText("You keep the long-term memory for a desktop companion that " + me + " texts with. Below is the summary so far, then new texts between them. " +
    "Write the updated summary: everything " + me + " has said about their life, plans, people, feelings and days, and what the two of them talked about, as plain dated facts in short lines. " +
    "Keep everything from the old summary that is still true; merge, do not drop. Never add anything that is not in the texts. At most 700 words. Output only the summary.\n\n" +
    "SUMMARY SO FAR:\n" + (story.text || "(nothing yet)") + "\n\nNEW TEXTS:\n" +
    batch.map(m => new Date(m.ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " " + (m.role === "me" ? me : "Companion") + ": " + clip(String(m.text), 600)).join("\n"))
    .then(text => { if (text && text.length > 20) writeJson(STORY_FILE, { text: clip(text, 6000), upTo: batch[batch.length - 1].ts, updated: Date.now() }); })
    .finally(() => { storyBusy = false; });
}

function petChat(body, res) {
  const message = String(body.message || "").trim().slice(0, 4000);
  if (!message) return json(res, 400, { error: "Empty message." });
  chain = 0;
  const log = readChatLog();
  const prompt = companionPrompt(message, log);
  log.push({ role: "me", text: message, ts: Date.now() });
  writeChatLog(log);
  runCli(CLI.companion || CLI.claude, COMPANION, prompt, res, text => { const r = handleReply(text); setTimeout(updateStory, 500); return r; });
}


/* ---------------- looking through everything (for the companion) ---------------- */
const sessionTextCache = new Map(); // item id -> { mtime, text }
function itemText(it) {
  if (it.kind === "note") return it.text || "";
  if (it.kind === "claude-chat") return ((exportCache.convs[it.src.conv] || {}).msgs || []).map(m => (m.role === "user" ? "You: " : "Claude: ") + m.text).join("\n");
  if (it.kind === "discord-day") return (discord[it.src.exp].days.get(it.src.key) || []).map(m => m.name + ": " + m.text).join("\n");
  let st; try { st = fs.statSync(it.src.file); } catch (e) { return ""; }
  const hit = sessionTextCache.get(it.id);
  if (hit && hit.mtime === st.mtimeMs) return hit.text;
  const who = it.kind === "codex" ? "Codex: " : "Claude: ";
  const text = clip(parseJsonl(readChunk(it.src.file, 6 * 1024 * 1024)).map(msgOf).filter(m => m && (m.role === "assistant" || isHumanText(m.text)))
    .map(m => (m.role === "user" ? "You: " : who) + m.text).join("\n"), 120000);
  sessionTextCache.set(it.id, { mtime: st.mtimeMs, text });
  return text;
}
// Everything at once: every Discord message from both of them, every note, every AI conversation.
function deepSearch(query) {
  if (!items.size) rescan();
  const words = tokens(query); const phrase = String(query || "").toLowerCase().trim();
  if (!words.length && phrase.length < 2) return "Nothing to search for.";
  const score = t => { let n = t.includes(phrase) ? 3 : 0; for (const w of words) if (t.includes(w)) n++; return n; };
  const out = [];
  const msgs = [];
  discord.forEach(exp => exp.msgs.forEach((m, i) => { if (m.sys || !m.text) return; const n = score(m.text.toLowerCase()); if (n) msgs.push({ n, m, exp, i }); }));
  msgs.sort((a, b) => b.n - a.n || b.m.ts - a.m.ts);
  if (msgs.length) {
    out.push("IMPORTED CHAT MESSAGES (" + msgs.length + " matched, best first):");
    for (const x of msgs.slice(0, 14)) {
      const d = new Date(x.m.ts), prev = x.exp.msgs[x.i - 1];
      const before = prev && !prev.sys && x.m.ts - prev.ts < 3600000 && prev.aid !== x.m.aid ? "  [just before, " + prev.name + ": " + clip(prev.text.replace(/\n/g, " / "), 120) + "]" : "";
      out.push("- " + d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + ", " + x.m.name + ": " + clip(x.m.text.replace(/\n/g, " / "), 260) + before + "  (day id d" + sha(x.exp.file + "|" + dayKey(x.m.ts)) + ")");
    }
  }
  const own = [];
  readChatLog().slice(0, -30).forEach(m => { if (m.role === "sys" || !m.text) return; const n = score(String(m.text).toLowerCase()); if (n) own.push({ n, m }); });
  own.sort((a, b) => b.n - a.n || b.m.ts - a.m.ts);
  if (own.length) {
    out.push("EARLIER TEXTS BETWEEN THEM AND YOU (" + own.length + " matched, best first):");
    for (const x of own.slice(0, 10)) out.push("- " + new Date(x.m.ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + ", " + (x.m.role === "me" ? "them" : "you") + ": " + clip(String(x.m.text).replace(/\n/g, " / "), 260));
  }
  const docs = [];
  for (const it of items.values()) {
    if (it.kind === "discord-day") continue;
    const text = itemText(it), low = (it.title + "\n" + text).toLowerCase(), n = score(low);
    if (!n) continue;
    let at = low.indexOf(phrase); if (at < 0) for (const w of words) { at = low.indexOf(w); if (at >= 0) break; }
    docs.push({ n, it, snip: snippet(it.title + "\n" + text, Math.max(0, at), 80) });
  }
  docs.sort((a, b) => b.n - a.n || b.it.date - a.it.date);
  if (docs.length) {
    out.push("NOTES AND AI CONVERSATIONS (" + docs.length + " matched, best first):");
    for (const x of docs.slice(0, 8)) out.push("- " + x.it.kind.replace("-", " ") + " \"" + x.it.title + "\"" + (x.it.project ? " (project " + x.it.project + ")" : "") + ", " + new Date(x.it.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + ": " + clip(x.snip, 260) + "  (id " + x.it.id + ")");
  }
  return out.length ? out.join("\n") : "Nothing matched \"" + query + "\" anywhere.";
}
function deepRead(ref) {
  if (!items.size) rescan();
  const want = String(ref || "").trim().replace(/^id\s+/i, "");
  let it = items.get(want);
  if (!it) for (const x of items.values()) if (x.title.toLowerCase() === want.toLowerCase()) { it = x; break; }
  if (!it) return "Nothing has the id or title \"" + want + "\". Search first and use an id from the results.";
  return it.kind.replace("-", " ") + " \"" + it.title + "\" (" + it.group + ", " + new Date(it.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + "):\n" + clip(itemText(it), 9000);
}

/* ---------------- what the companion may do, and when it has to ask ---------------- */
const PERM_FILE = path.join(ROOT, "companion-permissions.json");
const PERM_DEFAULT = { send: "ask", open: "ask", run: "off" };
function readPerms() { const p = readJson(PERM_FILE, {}), out = {}; for (const k of Object.keys(PERM_DEFAULT)) out[k] = ["ask", "auto", "off"].includes(p[k]) ? p[k] : PERM_DEFAULT[k]; return out; }
const pending = new Map(); // id -> action waiting for the user's answer
let chain = 0;             // how many steps the companion has taken since the user's last text

// Never run, whatever the setting.
const BLOCKED = [
  /\b(format|diskpart|bcdedit)\b/i, /\bcipher\s+\/w/i, /\b(Set-MpPreference|DisableRealtimeMonitoring|Add-MpPreference)\b/i,
  /(\.ssh\b|Login Data|leveldb|\.aws\b|\.gnupg\b|\bcredentials?\b|\bwallet\b|\bcookies\b|\.claude\b|\.codex\b)/i,
  /\b(iex|Invoke-Expression)\b/i, /-e(nc|ncodedcommand)?\s+[A-Za-z0-9+\/=]{20,}/i,
  /\b(Remove-Item|rm|del|rmdir|rd)\b[^|;]*\s["']?([A-Za-z]:[\\\/]?|~[\\\/]?|\$HOME|\$env:USERPROFILE)["']?\s*(-[A-Za-z]+\s*)*($|[|;])/i
];
// Always asks, and is flagged as sensitive, even when commands are set to auto.
const SENSITIVE = /\b(Remove-Item|del|rm|rmdir|rd|erase|Move-Item|mv|Rename-Item|Copy-Item|Stop-Process|taskkill|kill|shutdown|Restart-Computer|Stop-Computer|reg|Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|schtasks|Register-ScheduledTask|Set-ExecutionPolicy|net|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|curl|wget|Start-BitsTransfer|npm|pip|winget|choco|scoop|git|Set-Content|Out-File|Add-Content|New-Item|Get-Content|cat|type|Get-Clipboard|Set-Clipboard|password|token|secret|Start-Process|powershell|cmd|wscript|cscript|mshta|rundll32)\b|>/i;
// Plain look-ups that never need asking.
const SAFE_READ = /^\s*(Get-(Date|ChildItem|Process|Location|Volume|NetIPAddress|Service|TimeZone|Uptime)|dir|ls|pwd|whoami|hostname|date|Test-Path|Test-Connection|ping|ipconfig|tasklist)\b[^;|&`$(){}<>]*$/i;

function classify(a) {
  if (a.type === "claude") return { level: "ask", sensitive: false, once: true }; // opens Claude with the prompt filled in; the user still presses send there
  if (a.type === "search" || a.type === "read") return { level: "auto", sensitive: false }; // looking through their own Second Brain never needs asking
  const perms = readPerms();
  if (perms[a.type] === "off") return { level: "blocked", why: ({ send: "texting Discord", open: "opening things", run: "running commands" })[a.type] + " is turned off in the permissions" };
  if (a.type === "send") return { level: perms.send === "auto" ? "auto" : "ask", sensitive: false };
  if (a.type === "open") {
    const plain = /^https?:\/\/\S+$/i.test(a.target) || (/^[\w .+-]{1,60}$/.test(a.target) && !/\.(exe|bat|cmd|ps1|vbs|js|msi|scr|lnk|reg)$/i.test(a.target));
    return { level: plain && perms.open === "auto" ? "auto" : "ask", sensitive: !plain };
  }
  if (BLOCKED.some(r => r.test(a.command))) return { level: "blocked", why: "that command touches something the companion is never allowed to (disk tools, security settings, saved logins, or deleting a whole drive or home folder)" };
  const sensitive = SENSITIVE.test(a.command);
  return { level: !sensitive && (SAFE_READ.test(a.command) || perms.run === "auto") ? "auto" : "ask", sensitive };
}

// Turns the raw reply into texts for the user plus the actions it asked for.
function handleReply(text) {
  const texts = [], actions = [], notes = [];
  const queue = a => {
    const c = classify(a);
    if (c.level === "blocked") { notes.push("not doing that: " + c.why); return; }
    a.id = sha(Date.now() + JSON.stringify(a) + Math.random()); a.level = c.level; a.sensitive = !!c.sensitive;
    pending.set(a.id, a); if (pending.size > 50) pending.delete(pending.keys().next().value);
    actions.push({ id: a.id, type: a.type, level: a.level, sensitive: a.sensitive, place: a.place, text: a.text, target: a.target, command: a.command });
  };
  for (const raw of text.split(/\n+/)) {
    const line = raw.replace(/^[-*]\s+/, "").replace(new RegExp("^(" + COMPANION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "|Companion|Her|Him|Them):\\s*", "i"), "").trim();
    if (!line) continue;
    const d = line.match(/^(REMEMBER|SEND|PLACE|REMIND|OPEN|RUN|SEARCH|READ|CLAUDE):\s*(.+)$/);
    if (!d) { if (texts.length < 6) texts.push(line); continue; }
    const arg = d[2].trim().replace(/^`+|`+$/g, ""), bar = arg.indexOf("|"), left = (bar < 0 ? arg : arg.slice(0, bar)).trim(), right = bar < 0 ? "" : arg.slice(bar + 1).trim();
    if (d[1] === "REMEMBER") { const mem = readMemory(); if (!mem.some(m => m.text.toLowerCase() === arg.toLowerCase())) { mem.push({ text: clip(arg, 300), ts: Date.now() }); writeJson(MEMORY_FILE, mem.slice(-400)); notes.push("she'll remember that"); } }
    else if (d[1] === "PLACE") { if (left && placeLink(right)) { const p = readJson(PLACES_FILE, {}); p.places = Object.assign({}, p.places, { [left.slice(0, 40)]: right }); writeJson(PLACES_FILE, p); notes.push("saved the place \"" + left + "\""); } else notes.push("that didn't look like a Discord channel link, so the place wasn't saved"); }
    else if (d[1] === "SEND") { const pl = findPlace(left); if (pl && pl.link && right) queue({ type: "send", place: pl.name, text: right.slice(0, 1800), link: pl.link }); else notes.push(pl ? "the link saved for \"" + left + "\" isn't a Discord channel link" : "no place named \"" + left + "\" is saved yet"); }
    else if (d[1] === "REMIND") { const mins = Math.max(1, Math.min(60 * 24 * 14, Math.round(Number(left) || 0))); if (right) { const r = readJson(REMIND_FILE, []); r.push({ due: Date.now() + mins * 60000, text: clip(right, 300) }); writeJson(REMIND_FILE, r); notes.push("reminder set for " + (mins < 60 ? mins + " min" : (mins / 60).toFixed(1).replace(/\.0$/, "") + " hr")); } }
    else if (d[1] === "OPEN") { if (/^galaxy$/i.test(arg)) actions.push({ type: "galaxy" }); else queue({ type: "open", target: arg.slice(0, 400) }); }
    else if (d[1] === "RUN") queue({ type: "run", command: arg.slice(0, 2000) });
    else if (d[1] === "SEARCH") queue({ type: "search", target: arg.slice(0, 200) });
    else if (d[1] === "READ") queue({ type: "read", target: arg.slice(0, 200) });
    else if (d[1] === "CLAUDE") queue({ type: "claude", command: arg.slice(0, 6000) });
  }
  if (!texts.length && !actions.length) texts.push("ok");
  const now = Date.now(), saved = readChatLog();
  texts.forEach((t, i) => saved.push({ role: "companion", text: t, ts: now + i }));
  writeChatLog(saved);
  return { texts, actions, notes };
}

// Runs a program and resolves with { code, out }. Values reach it through environment variables, never the command line.
function runProc(file, args, env, timeoutMs, cwd) {
  return new Promise(resolve => {
    let out = "", done = false, child;
    const finish = (code, extra) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out: clip(stripAnsi(out + (extra || "")).trim(), 6000) }); };
    try { child = spawn(file, args, { windowsHide: true, cwd: cwd || HOME, env: Object.assign({}, process.env, env) }); } catch (e) { return resolve({ code: -1, out: e.message }); }
    const timer = setTimeout(() => { killTree(child); finish(-2, "\n(stopped after " + Math.round(timeoutMs / 1000) + " seconds)"); }, timeoutMs);
    child.stdout.on("data", d => { if (out.length < 2e5) out += d; }); child.stderr.on("data", d => { if (out.length < 2e5) out += d; });
    child.on("error", e => finish(-1, e.message)); child.on("close", code => finish(code));
  });
}
const WIN = process.platform === "win32";
const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
// Opens the Claude desktop app on a new chat with the prompt already typed in. The user reviews it and presses send there.
// The full prompt is also put on the clipboard, in case the link has to drop it for length.
function claudeLink(prompt, forceKind) {
  const kind = forceKind || (config.claude && config.claude.open) || "chat"; // "chat", "cowork" or "code"
  const q = encodeURIComponent(prompt);
  const fits = q.length <= 5500;
  const base = kind === "cowork" ? "claude://cowork/new" : kind === "code" ? "claude://code/new" : "claude://claude.ai/new";
  const folder = kind === "chat" ? "" : "folder=" + encodeURIComponent(ROOT);
  const query = [fits ? "q=" + q : "", folder].filter(Boolean).join("&");
  return { url: base + (query ? "?" + query : ""), fits };
}
async function handToClaude(prompt, forceKind) {
  const link = claudeLink(prompt, forceKind);
  const r = WIN ? await runProc("powershell.exe", PS.concat("-Command", "Set-Clipboard -Value $env:SB_TEXT; Start-Process -FilePath $env:SB_TARGET"), { SB_TEXT: prompt, SB_TARGET: link.url }, 20000)
    : await runProc(process.platform === "darwin" ? "open" : "xdg-open", [link.url], {}, 20000);
  if (r.code !== 0) return { ok: false, note: "couldn't open Claude: " + clip(r.out || "is the Claude desktop app installed?", 160), result: "Could not open Claude." };
  return { ok: true, note: link.fits ? "opened Claude with it typed in. press send there" : "opened Claude. it was too long for the link, so paste it (it's on your clipboard)", result: "Handed to Claude: " + clip(prompt, 300) };
}
// The Sync button for Claude app chats. Those live on Anthropic's servers, so the only way in is to ask Claude itself:
// this opens a new Claude session with this folder attached and the request typed in. The user presses send, Claude writes the notes.
const CLAUDE_NOTES = "Claude chats";
function syncClaudePrompt() {
  let last = 0;
  for (const f of walk(path.join(NOTES, CLAUDE_NOTES), n => /\.md$/i.test(n), [], 1)) { try { last = Math.max(last, fs.statSync(f).mtimeMs); } catch (e) {} }
  const since = last ? "since " + new Date(last).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "from the last 30 days";
  return "Sync my Claude chats into my Second Brain app.\n\n" +
    "1. Use your past-chats tools to list my Claude chats updated " + since + ".\n" +
    "2. For each one with real content, write one markdown note into the folder \"notes/" + CLAUDE_NOTES + "\" inside my SecondBrain folder (" + ROOT + "). Create the folder if it is missing.\n" +
    "3. Name each file \"YYYY-MM-DD <chat title>.md\". Inside: a \"# <chat title>\" heading, the date, the link to the chat, a 3 to 8 line summary of what I asked and what was decided or built, and any facts about me or my projects worth keeping.\n" +
    "4. Skip chats that already have a note there. Leave out passwords, tokens and other secrets.\n" +
    "5. When you are done, tell me how many notes you wrote. I will press Sync in Second Brain to load them.";
}
async function execute(job) {
  if (job.type === "claude") return handToClaude(job.command);
  if (job.type === "search") return { ok: true, note: "looked through everything", followup: true, result: "Search for \"" + job.target + "\":\n" + deepSearch(job.target) };
  if (job.type === "read") return { ok: true, note: "read it", followup: true, result: deepRead(job.target) };
  if (job.type === "send") {
    if (!WIN) return { ok: false, note: "not sent: texting Discord only works on Windows", result: "Not sent. Sending through Discord only works on Windows." };
    const r = await runProc("powershell.exe", PS.concat("-File", path.join(ROOT, "tools-discord-send.ps1")), { SB_GUILD: job.link.guild, SB_CHANNEL: job.link.channel, SB_TEXT: job.text }, 30000);
    const last = r.out.split("\n").pop() || "";
    return r.code === 0 && /sent$/.test(last) ? { ok: true, note: "sent to " + job.place, result: "Sent \"" + job.text + "\" to " + job.place + "." } : { ok: false, note: "not sent: " + clip(last || "sending failed", 200), result: "Not sent to " + job.place + ": " + last };
  }
  if (job.type === "open") {
    const r = WIN ? await runProc("powershell.exe", PS.concat("-Command", "Start-Process -FilePath $env:SB_TARGET"), { SB_TARGET: job.target }, 20000)
      : await runProc(process.platform === "darwin" ? "open" : "xdg-open", [job.target], {}, 20000);
    return r.code === 0 ? { ok: true, note: "opened " + clip(job.target, 80), result: "Opened " + job.target + "." } : { ok: false, note: "couldn't open " + clip(job.target, 80), result: "Could not open " + job.target + ": " + clip(r.out, 400) };
  }
  const r = WIN ? await runProc("powershell.exe", PS.concat("-Command", "& ([scriptblock]::Create($env:SB_CMD))"), { SB_CMD: job.command }, 60000)
    : await runProc("sh", ["-c", "eval \"$SB_CMD\""], { SB_CMD: job.command }, 60000);
  return { ok: r.code === 0, note: r.code === 0 ? "done" : "that didn't work", followup: true, result: "Ran: " + job.command + "\nExit code " + r.code + (r.out ? "\nOutput:\n" + r.out : "\n(no output)") };
}

// The user's answer to "is this ok?": yes, always (stop asking for this kind of thing), or no.
function petAct(body, res) {
  const job = pending.get(String(body.id || ""));
  if (!job) return json(res, 404, { error: "That request is no longer waiting." });
  pending.delete(job.id);
  const decision = String(body.decision || "");
  const what = job.type === "send" ? "text " + job.place : job.type === "run" ? "run " + job.command : job.type + " " + job.target;
  const logSys = t => { const log = readChatLog(); log.push({ role: "sys", text: t, ts: Date.now() }); writeChatLog(log); };
  if (decision === "no") { logSys("They said no to: " + what); return json(res, 200, { note: "ok, not doing that" }); }
  if (decision !== "yes" && decision !== "always") return json(res, 400, { error: "Answer yes, always or no." });
  if (classify(job).level === "blocked") return json(res, 403, { error: "That is not allowed." });
  if (decision === "always" && !job.sensitive) { const p = readPerms(); p[job.type] = "auto"; writeJson(PERM_FILE, p); }
  execute(job).then(out => {
    logSys(out.result);
    if (!out.followup) return json(res, 200, { note: out.note });
    if (++chain > 6) return json(res, 200, { note: out.note, notes: ["stopping here so it doesn't keep going on its own. text again to continue."] });
    runCli(CLI.companion || CLI.claude, COMPANION, companionPrompt("", readChatLog(), true), res, text => Object.assign({ note: out.note }, handleReply(text)));
  }).catch(e => json(res, 500, { error: e.message }));
}
function setPerm(body) {
  const p = readPerms();
  if (!(body.ability in PERM_DEFAULT) || !["ask", "auto", "off"].includes(body.value)) throw new Error("Unknown permission.");
  p[body.ability] = body.value; writeJson(PERM_FILE, p); return p;
}
function petDue() {
  const all = readJson(REMIND_FILE, []), now = Date.now();
  const due = (Array.isArray(all) ? all : []).filter(r => r.due <= now);
  if (due.length) writeJson(REMIND_FILE, all.filter(r => r.due > now));
  return due.map(r => r.text);
}


/* ---------------- voice: wake phrases through the Windows speech recognizer ---------------- */
const voice = { child: null, state: "off", error: "", events: [] };
function voiceNames() { return Array.from(new Set([COMPANION].concat(readPersona().alsoAnswersTo).map(n => String(n).toLowerCase().replace(/[^a-z ]/g, "").trim()).filter(Boolean))); }
function voiceStop() { if (voice.child) { const c = voice.child; voice.child = null; killTree(c); } voice.state = "off"; }
function voiceStart() {
  voiceStop(); voice.error = "";
  const fake = process.env.SB_LISTEN_CMD; // test hook
  if (!WIN && !fake) { voice.state = "error"; voice.error = "Voice only works on Windows."; return; }
  let child;
  try {
    child = fake ? spawn(fake, { shell: true }) : spawn("powershell.exe", PS.concat("-File", path.join(ROOT, "tools-listen.ps1")), { windowsHide: true, env: Object.assign({}, process.env, { SB_NAMES: voiceNames().join(",") }) });
  } catch (e) { voice.state = "error"; voice.error = e.message; return; }
  voice.child = child; voice.state = "starting";
  let buf = "";
  child.stdout.on("data", d => {
    buf += d; let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line === "READY") voice.state = "listening";
      else if (line === "WAKE") voice.events.push({ wake: true });
      else if (line.startsWith("HEARD:")) { const t = line.slice(6).trim(); if (t) voice.events.push({ heard: clip(t, 500) }); }
      else if (line.startsWith("ERROR:")) { voice.state = "error"; voice.error = line.slice(6).trim(); }
      if (voice.events.length > 20) voice.events.shift();
    }
  });
  child.stderr.on("data", d => { voice.error = clip(stripAnsi(String(d)).trim().split("\n")[0], 200); });
  child.on("error", e => { if (voice.child === child) { voice.child = null; voice.state = "error"; voice.error = e.message; } });
  child.on("close", () => { if (voice.child === child) { voice.child = null; voice.state = "error"; voice.error = voice.error || "The listener stopped. Check that a microphone is connected and English speech recognition is installed in Windows."; } });
}
function voiceSet(on) {
  config.companion = Object.assign({}, config.companion, { voice: !!on });
  try { fs.writeFileSync(path.join(ROOT, "config.json"), JSON.stringify(config, null, 2) + "\n", "utf8"); } catch (e) {}
  if (on) voiceStart(); else voiceStop();
}
const voiceStatus = () => ({ enabled: !!(config.companion && config.companion.voice), state: voice.state, error: voice.error, phrases: voiceNames().map(n => "rise and shine " + n + ", hey " + n), events: voice.events.splice(0) });
process.on("exit", voiceStop);

/* ---------------- uploading a chat history from the setup page ---------------- */
// The file arrives as the raw request body. Only this app's own page can send it (same-origin check, and the
// content type forces a browser preflight that this server never answers).
function uploadImport(req, res, url) {
  const origin = req.headers.origin || "";
  if (!ALLOWED.has(origin.replace(/^http:\/\//, "")) || !/application\/octet-stream/.test(req.headers["content-type"] || "")) return json(res, 403, { error: "Forbidden." });
  const raw = path.basename(String(url.searchParams.get("name") || "chat.txt"));
  const name = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/^\.+/, "").slice(0, 120) || "chat.txt";
  if (!/\.(html?|json|txt)$/i.test(name)) return json(res, 400, { error: "Upload a DiscordChatExporter .html or .json file, or a WhatsApp .txt export." });
  const dir = path.join(IMPORTS, "uploads"); fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name), tmp = dest + ".part";
  let size = 0, failed = false;
  const out = fs.createWriteStream(tmp);
  req.on("data", c => { size += c.length; if (size > 600 * 1024 * 1024 && !failed) { failed = true; out.destroy(); try { fs.unlinkSync(tmp); } catch (e) {} json(res, 413, { error: "That file is over 600 MB." }); req.destroy(); } });
  req.pipe(out);
  out.on("finish", () => {
    if (failed) return;
    try { fs.renameSync(tmp, dest); } catch (e) { return json(res, 500, { error: e.message }); }
    discordCache.clear(); items = new Map();
    const found = speakerList().find(x => path.resolve(IMPORTS, x.file) === dest);
    if (!found) { try { fs.unlinkSync(dest); } catch (e) {} return json(res, 400, { error: "That file isn't a chat export this app can read. Use DiscordChatExporter (HTML or JSON) or WhatsApp's Export chat (without media)." }); }
    json(res, 200, { imports: speakerList() });
  });
  out.on("error", e => { if (!failed) { failed = true; json(res, 500, { error: e.message }); } });
}

/* ---------------- http ---------------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".txt": "text/plain; charset=utf-8", ".ogg": "audio/ogg", ".wav": "audio/wav", ".m4a": "audio/mp4" };
function json(res, code, obj) {
  if (res.writableEnded) return;
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": b.length, "Cache-Control": "no-store" });
  res.end(b);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > 2e6) { reject(new Error("Request too large.")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); } catch (e) { reject(new Error("Bad JSON.")); } });
    req.on("error", reject);
  });
}
const ALLOWED = new Set(["localhost:" + PORT, "127.0.0.1:" + PORT]);

const server = http.createServer(async (req, res) => {
  try {
    // Only this machine's browser, on this app's own page, may talk to the server.
    if (!ALLOWED.has(req.headers.host || "")) return json(res, 403, { error: "Forbidden." });
    const url = new URL(req.url, "http://" + req.headers.host);
    if (req.method === "POST" && url.pathname === "/api/persona/upload") return uploadImport(req, res, url);
    if (req.method === "POST") {
      const origin = req.headers.origin || "";
      if (!ALLOWED.has(origin.replace(/^http:\/\//, "")) || !/application\/json/.test(req.headers["content-type"] || "")) return json(res, 403, { error: "Forbidden." });
      const body = await readBody(req);
      if (url.pathname === "/api/chat") return chat(body, res);
      if (url.pathname === "/api/council") return council(body, res);
      if (url.pathname === "/api/code/open") return openCodeApp(res);
      if (url.pathname === "/api/pet/chat") return petChat(body, res);
      if (url.pathname === "/api/pet/voice") { voiceSet(!!body.enabled); return json(res, 200, voiceStatus()); }
      if (url.pathname === "/api/sync/claude") {
        const out = await handToClaude(syncClaudePrompt(), "cowork");
        return json(res, out.ok ? 200 : 502, out.ok ? { note: "Claude opened with the sync request typed in. Press send there, then press Sync here when it finishes." } : { error: out.note });
      }
      if (url.pathname === "/api/pet/act") return petAct(body, res);
      if (url.pathname === "/api/pet/handoff") {
        const text = String(body.text || "").trim().slice(0, 6000);
        if (!text) return json(res, 400, { error: "Type what you want Claude to do first." });
        const out = await handToClaude(text);
        const log = readChatLog(); log.push({ role: "sys", text: out.result, ts: Date.now() }); writeChatLog(log);
        return json(res, out.ok ? 200 : 502, out.ok ? { note: out.note } : { error: out.note });
      }
      if (url.pathname === "/api/pet/permissions") return json(res, 200, { permissions: setPerm(body) });
      if (url.pathname === "/api/persona") { const p = savePersona(body); return json(res, 200, { persona: p, imports: speakerList() }); }
      if (url.pathname === "/api/pet/name") return json(res, 200, { companion: renameCompanion(body.name) });
      if (url.pathname === "/api/note") { const id = createNote(body); return json(res, 200, { id }); }
      if (url.pathname === "/api/note/save") { try { return json(res, 200, { id: saveNote(body) }); } catch (e) { return json(res, 400, { error: e.message }); } }
      return json(res, 404, { error: "Not found." });
    }
    if (req.method !== "GET") return json(res, 405, { error: "Method not allowed." });
    if (url.pathname === "/api/graph") return json(res, 200, graph());
    if (url.pathname === "/api/pet/memory") { const st = readJson(STORY_FILE, null); return json(res, 200, { companion: COMPANION, facts: readMemory(), story: (st && st.text) || "", texts: readChatLog().filter(m => m.role !== "sys").length, archived: 0, diary: null }); }
    if (url.pathname === "/api/persona") return json(res, 200, { persona: readPersona(), imports: speakerList() });
    if (url.pathname === "/api/search") return json(res, 200, { results: search(url.searchParams.get("q")) });
    if (url.pathname === "/api/pet/line") { if (!items.size) rescan(); return json(res, 200, { companion: COMPANION, setUp: readPersona().setUp, line: petLine() }); }
    if (url.pathname === "/api/pet/chat") return json(res, 200, { companion: COMPANION, log: readChatLog().slice(-60) });
    if (url.pathname === "/api/pet/permissions") return json(res, 200, { permissions: readPerms() });
    if (url.pathname === "/api/pet/voice") return json(res, 200, voiceStatus());
    if (url.pathname === "/api/pet/due") return json(res, 200, { companion: COMPANION, due: petDue() });
    if (url.pathname === "/api/pet/say") return json(res, 200, { companion: COMPANION, say: petSay(url.searchParams.get("kind") || "idle", url.searchParams.get("minutes")) });
    if (url.pathname === "/media") {
      const abs = path.resolve(IMPORTS, url.searchParams.get("p") || "");
      const type = MIME[path.extname(abs).toLowerCase()];
      if (!abs.startsWith(path.resolve(IMPORTS) + path.sep) || !type || !/^(image|video|audio)\//.test(type)) return json(res, 403, { error: "Forbidden." });
      return fs.stat(abs, (e, st) => {
        if (e || !st.isFile()) return json(res, 404, { error: "Not found." });
        res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Cache-Control": "private, max-age=3600" });
        fs.createReadStream(abs).pipe(res);
      });
    }
    if (url.pathname === "/api/note") {
      const it = items.get(url.searchParams.get("id") || "");
      if (!it) return json(res, 404, { error: "That item is gone. Press Sync to refresh." });
      return json(res, 200, Object.assign({ id: it.id, kind: it.kind, group: it.group, title: it.title, date: it.date, project: it.project || "" }, readItem(it, 300, 6000)));
    }
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/") rel = "/index.html";
    const file = path.resolve(path.join(PUB, rel));
    if (!file.startsWith(path.resolve(PUB) + path.sep)) return json(res, 403, { error: "Forbidden." });
    fs.readFile(file, (e, buf) => {
      if (e) return json(res, 404, { error: "Not found." });
      res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(buf);
    });
  } catch (e) { json(res, 400, { error: e.message || "Request failed." }); }
});
server.requestTimeout = 0;
server.headersTimeout = 0;
server.timeout = 0;
server.on("error", e => {
  console.error(e.code === "EADDRINUSE" ? "Port " + PORT + " is already in use. Second Brain may already be running: open http://localhost:" + PORT : e.message);
  if (!process.env.SB_EMBEDDED) process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  const url = "http://localhost:" + PORT;
  const n = rescan().length;
  console.log("Second Brain is running at " + url + "  (" + n + " items indexed)");
  console.log("Notes folder: " + NOTES);
  console.log("Close this window to stop it.");
  if (config.companion && config.companion.voice) voiceStart();
  connectVaultToApp();
  if (!process.env.NO_OPEN) {
    try {
      if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
      else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    } catch (e) {}
  }
});
