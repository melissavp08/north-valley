// North Valley · puente con Telegram (Supabase Edge Function "telegram")
// Recibe: actualizaciones de Telegram (webhook), cambios de la base (trigger) y el reloj (cron).
import { createClient } from "npm:@supabase/supabase-js@2";

const clean = (s?: string) => String(s ?? "").trim().replace(/^["'`]+|["'`]+$/g, "").trim();
const TOKEN = clean(Deno.env.get("TELEGRAM_BOT_TOKEN")).replace(/^bot/i, "").replace(/\s+/g, "");
const HOOK_SECRET = clean(Deno.env.get("TELEGRAM_WEBHOOK_SECRET"));
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SUITE = "https://melissavp08.github.io/north-valley/";
const BOT_USER = "northvalley_nv_bot";
const FUNC_URL = SB_URL + "/functions/v1/telegram";
const TZ_OFF = -6; // Ciudad de México (sin horario de verano)
const sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });

/* ---------------- utilidades ---------------- */
type D = Record<string, any>;
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cut = (s: unknown, n = 320) => { const t = String(s ?? "").replace(/\s+\n/g, "\n").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const rid = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
const local = (d = new Date()) => new Date(d.getTime() + TZ_OFF * 3600e3); // usar getUTC* sobre esto
const todayKey = (d = new Date()) => local(d).toISOString().slice(0, 10);
const addDays = (k: string, n: number) => { const d = new Date(k + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fold = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const MES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const DIA = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const fmtDay = (k?: string) => { if (!k) return ""; const d = new Date(k + "T12:00:00Z"); const y = d.getUTCFullYear() !== new Date(todayKey() + "T12:00:00Z").getUTCFullYear() ? ` ${d.getUTCFullYear()}` : ""; return `${DIA[d.getUTCDay()]} ${d.getUTCDate()} ${MES[d.getUTCMonth()]}${y}`; };
const rel = (k: string) => { const n = Math.round((Date.parse(k + "T12:00:00Z") - Date.parse(todayKey() + "T12:00:00Z")) / 864e5); return n === 0 ? "hoy" : n === 1 ? "mañana" : n === -1 ? "ayer" : n < 0 ? `hace ${-n} días` : `en ${n} días`; };

const STATUS: D = { New: ["Nuevo", "todo"], Reviewed: ["Revisado", "todo"], Planned: ["Planeado", "todo"], "In Development": ["En proceso", "prog"], Fixed: ["Resuelto", "prog"], "In Testing": ["En revisión", "prog"], "Testing Complete": ["Revisión completa", "prog"], Deployed: ["Implementado", "prog"], Failed: ["Bloqueado", "failed"], Closed: ["Cerrado", "done"], Rejected: ["Rechazado", "done"], Removed: ["Descartado", "done"] };
const stL = (k: string) => (STATUS[k] || STATUS.New)[0];
const isDone = (i: D) => (STATUS[i.status] || STATUS.New)[1] === "done";
const LV = ["Proyecto", "Fase", "Entregable", "Tarea", "Subtarea", "Microtarea"], LVE = ["🎯", "🧱", "📦", "✅", "🔹", "☑️"];

const TOPICS: [string, string, number][] = [
  ["avisos", "📢 Avisos", 0x6FB9F0], ["clientes", "🤝 Clientes", 0x8EEE98], ["proveedores", "🏭 Proveedores", 0xFFD67E],
  ["conexiones", "🔗 Conexiones", 0xCB86DB], ["tareas", "✅ Tareas y tickets", 0x6FB9F0], ["calendario", "📅 Calendario", 0xFF93B2],
  ["ideas", "💡 Ideas y mejoras", 0xFFD67E], ["soporte", "🛠️ Soporte TI", 0xFB6F5F], ["notas", "📝 Notas", 0x8EEE98],
];

/* ---------------- datos (tabla docs) ---------------- */
async function getDoc(col: string, id: string): Promise<D | null> {
  const { data } = await sb.from("docs").select("data").eq("collection", col).eq("id", id).maybeSingle();
  return data ? data.data : null;
}
async function putDoc(col: string, id: string, v: D) {
  const { error } = await sb.from("docs").upsert({ collection: col, id, data: v, updated_at: new Date().toISOString() });
  if (error) console.error("putDoc", col, id, error.message);
}
async function patchDoc(col: string, id: string, p: D) { const cur = await getDoc(col, id); if (!cur) return null; const v = { ...cur, ...p }; await putDoc(col, id, v); return v; }
async function listCol(col: string): Promise<(D & { id: string })[]> {
  const out: any[] = []; let from = 0;
  for (;;) { const { data, error } = await sb.from("docs").select("id,data").eq("collection", col).range(from, from + 999); if (error || !data) break; data.forEach((r: any) => out.push({ id: r.id, ...r.data })); if (data.length < 1000) break; from += 1000; }
  return out;
}
const cfg = async (): Promise<D> => (await getDoc("tg_cfg", "main")) || { topics: {}, projects: {}, pins: {}, admins: [] };
const saveCfg = (c: D) => putDoc("tg_cfg", "main", c);
const once = async (key: string) => { if (await getDoc("tg_sent", key)) return false; await putDoc("tg_sent", key, { at: Date.now() }); return true; };

/* ---------------- Telegram ---------------- */
async function tg(method: string, body: D): Promise<any> {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.error("tg", method, j.description);
  return j.result;
}
const kb = (rows: { t: string; d?: string; u?: string; w?: string }[][]) => ({ inline_keyboard: rows.map(r => r.map(b => b.w ? { text: b.t, web_app: { url: b.w } } : b.u ? { text: b.t, url: b.u } : { text: b.t, callback_data: b.d })) });
const openUrl = (q: string) => SUITE + (q ? "?" + q : "");
async function post(thread: number | null | undefined, text: string, extra: D = {}) {
  const c = await cfg(); if (!c.groupId) return null;
  const m = await tg("sendMessage", { chat_id: c.groupId, ...(thread ? { message_thread_id: thread } : {}), text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
  return m;
}
async function topic(key: string) { const c = await cfg(); return c.topics?.[key] || null; }
async function remember(chatId: number, msgId: number, ref: D) { if (chatId && msgId) await putDoc("tg_msgs", `${chatId}_${msgId}`, ref); }
async function refOf(chatId: number, msgId: number) { return await getDoc("tg_msgs", `${chatId}_${msgId}`); }

/* ---------------- personas ---------------- */
async function userByTg(tgId: number) { const us = await listCol("tg_users"); return us.find(u => u.userId === tgId) || null; }
function quietNow(u: D) {
  const q = u.quiet; if (!q) return false; const d = local(); const h = d.getUTCHours(), wd = d.getUTCDay();
  if (q.weekends && (wd === 0 || wd === 6)) return true;
  return q.from > q.to ? (h >= q.from || h < q.to) : (h >= q.from && h < q.to);
}
async function dm(member: string, text: string, extra: D = {}, urgent = false, ref?: D) {
  if (!member) return; const u = await getDoc("tg_users", member); if (!u?.chatId) return;
  if (!urgent && quietNow(u)) { await putDoc("tg_queue", rid(), { member, text, extra, ref: ref || null, at: Date.now() }); return; }
  const m = await tg("sendMessage", { chat_id: u.chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
  if (m && ref) await remember(u.chatId, m.message_id, ref);
}

/* ---------------- tareas y tickets ---------------- */
let ISS: D[] | null = null;
const issues = async () => (ISS ||= await listCol("issues"));
const byId = async (id: string) => (await issues()).find(i => i.id === id) || null;
async function rootOf(i: D) { let r = i, g = 0; while (r?.parentId && g++ < 8) { const p = await byId(r.parentId); if (!p) break; r = p; } return r; }
async function lvlOf(i: D): Promise<number> { let n = 0, r = i, g = 0; while (r?.parentId && g++ < 8) { const p = await byId(r.parentId); if (!p) break; n++; r = p; } return Math.min(6, (r.lvl || 4) + n); }
const kind = async (i: D) => { if (i.type === "ticket") return "🎫 Ticket"; const l = await lvlOf(i); return `${LVE[l - 1]} ${LV[l - 1]}`; };
async function threadFor(_i: D) { const c = await cfg(); return c.topics?.tareas; }
async function ensureProject(_r: D) { await refreshBoard(); }
async function progOf(i: D): Promise<number> { const ks = (await issues()).filter(k => k.parentId === i.id); if (!ks.length) return isDone(i) ? 1 : 0; let s = 0; for (const k of ks) s += await progOf(k); return s / ks.length; }
async function treeOf(r: D) { const all = await issues(); const out: D[] = []; const walk = (p: D) => all.filter(k => k.parentId === p.id).forEach(k => { out.push(k); walk(k); }); walk(r); return out; }
async function progressText(r: D) {
  const p = Math.round((await progOf(r)) * 100), t = await treeOf(r), today = todayKey();
  const done = t.filter(isDone).length, open = t.length - done, late = t.filter(x => !isDone(x) && x.due && x.due < today).length;
  const bar = "▓".repeat(Math.round(p / 10)) + "░".repeat(10 - Math.round(p / 10));
  return `🎯 <b>${esc(r.folio)} · ${esc(r.title)}</b>\n${bar} <b>${p}%</b>\n✅ ${done} cerradas · ⏳ ${open} abiertas${late ? ` · 🔴 ${late} vencidas` : ""}\n👤 Responsable: ${esc(r.owner || "—")}${r.due ? ` · 📅 ${fmtDay(r.due)}` : ""}\n<i>Se actualiza solo · ${fmtDay(today)}</i>`;
}
async function boardText() {
  const today = todayKey(); const roots = (await issues()).filter(i => i.type === "task" && !i.parentId && i.lvl === 1 && !i.deleted);
  const open = roots.filter(r => !isDone(r)).sort((a, b) => String(a.folio).localeCompare(String(b.folio)));
  if (!open.length) return `📊 <b>Avance de proyectos</b>\n\nNo hay proyectos abiertos.\n<i>Se actualiza solo · ${fmtDay(today)}</i>`;
  const rows: string[] = [];
  for (const r of open) {
    const p = Math.round((await progOf(r)) * 100), t = await treeOf(r); const done = t.filter(isDone).length, late = t.filter(x => !isDone(x) && x.due && x.due < today).length;
    const bar = "▓".repeat(Math.round(p / 10)) + "░".repeat(10 - Math.round(p / 10));
    rows.push(`🎯 <b>${esc(r.folio)}</b> · ${esc(cut(r.title, 60))}\n${bar} <b>${p}%</b> · ✅ ${done}/${t.length}${late ? ` · 🔴 ${late}` : ""} · 👤 ${esc(r.owner || "—")}`);
  }
  return `📊 <b>Avance de proyectos</b> (${open.length})\n\n${rows.join("\n\n")}\n\n<i>Se actualiza solo · ${fmtDay(today)}</i>`;
}
async function refreshBoard() {
  const c = await cfg(); if (!c.groupId || !c.topics?.tareas) return; const text = await boardText();
  if (c.boardMsg) { const r = await fetch(`https://api.telegram.org/bot${TOKEN}/editMessageText`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: c.groupId, message_id: c.boardMsg, text, parse_mode: "HTML" }) }).then(x => x.json()).catch(() => ({}));
    if (r.ok || /not modified/i.test(r.description || "")) return; }
  const m = await post(c.topics.tareas, text); if (!m) return;
  await tg("pinChatMessage", { chat_id: c.groupId, message_id: m.message_id, disable_notification: true });
  const c2 = await cfg(); c2.boardMsg = m.message_id; await saveCfg(c2);
}
async function refreshPin(_i: D) { await refreshBoard(); }
async function dropProjectTopics() {
  const c = await cfg(); const ths = Object.values(c.projects || {}); if (!ths.length || !c.groupId) return;
  for (const th of ths) await tg("deleteForumTopic", { chat_id: c.groupId, message_thread_id: th });
  c.projects = {}; c.pins = {}; await saveCfg(c); await refreshBoard();
}
const issueBtns = (i: D) => kb([[{ t: "✅ Terminé mi parte", d: "d:" + i.id }, { t: "⏰ Posponer 1 día", d: "z:" + i.id }], [{ t: "↗ Abrir en la suite", u: openUrl("folio=" + encodeURIComponent(i.folio)) }]]);
const people = (i: D) => [...new Set([i.owner, ...(i.involved || [])].filter(Boolean))] as string[];
const lineOf = async (i: D) => `${await kind(i)} <b>${esc(i.folio)}</b> · ${esc(i.title)}`;

async function onIssue(o: D | null, n: D | null, id: string) {
  if (!n) return; ISS = null; const i: D = { id, ...n }; const th = await threadFor(i); const head = await lineOf(i);
  if (!o) {
    const m = await post(th, `🆕 ${head}\n👤 ${esc(i.owner || "Sin responsable")}${(i.involved || []).length ? ` · 👥 ${esc(i.involved.join(", "))}` : ""}${i.due ? `\n📅 Vence: ${fmtDay(i.due)}` : ""}${i.desc ? `\n\n${esc(cut(i.desc, 250))}` : ""}`, { reply_markup: kb([[{ t: "↗ Abrir", u: openUrl("folio=" + encodeURIComponent(i.folio)) }]]) });
    if (m) await remember(m.chat.id, m.message_id, { k: "issue", id });
    for (const p of people(i)) if (p !== i.createdByName) await dm(p, `👤 <b>Te asignaron</b> ${head}\nPor: ${esc(i.createdByName || "—")}${i.due ? ` · 📅 ${fmtDay(i.due)}` : ""}`, { reply_markup: issueBtns(i) }, false, { k: "issue", id });
    await refreshPin(i); return;
  }
  const added = people(i).filter(p => !people(o).includes(p));
  for (const p of added) await dm(p, `👤 <b>Te agregaron</b> a ${head}${i.due ? `\n📅 ${fmtDay(i.due)}` : ""}`, { reply_markup: issueBtns(i) }, false, { k: "issue", id });
  if (o.status !== i.status) {
    const m = await post(th, `${isDone(i) ? "✅" : "🔄"} ${head}\n${esc(stL(o.status))} → <b>${esc(stL(i.status))}</b>${i.updatedByName ? ` · por ${esc(i.updatedByName)}` : ""}`);
    if (m) await remember(m.chat.id, m.message_id, { k: "issue", id });
  }
  const ob = o.doneBy || {}, nb = i.doneBy || {};
  for (const p of Object.keys(nb).filter(p => !ob[p])) {
    await post(th, `✅ <b>${esc(p)}</b> terminó su parte de ${head}`);
    const inv = (i.involved || []).filter((x: string) => x !== i.owner);
    if (i.owner && !isDone(i) && inv.length && inv.every((x: string) => nb[x]))
      await dm(i.owner, `🙌 Todos los involucrados terminaron su parte de ${head}\n¿Cerrar la tarea?`, { reply_markup: kb([[{ t: "✅ Sí, cerrar", d: "c:" + id }, { t: "Aún no", d: "n:" + id }]]) }, true, { k: "issue", id });
  }
  const on = (o.notes || []).map((x: D) => x.id), nn = (i.notes || []).filter((x: D) => !on.includes(x.id) && x.src !== "tg");
  for (const note of nn) await sendNote(th, i, note);
  if (o.status !== i.status || o.parentId !== i.parentId || o.due !== i.due || o.title !== i.title) await refreshPin(i);
}
async function sendNote(th: number, i: D, note: D) {
  const c = await cfg(); const cap = `💬 <b>${esc(note.author || "Alguien")}</b> en <b>${esc(i.folio)}</b>\n${esc(cut(note.text, 600))}`;
  let m: any = null;
  const photos: string[] = note.photos || [];
  if (photos.length) m = await tg("sendPhoto", { chat_id: c.groupId, message_thread_id: th, photo: `${SB_URL}/storage/v1/object/public/files/${photos[0]}`, caption: cap, parse_mode: "HTML" });
  else m = await post(th, cap);
  for (const f of (note.files || []).slice(0, 3)) await tg("sendDocument", { chat_id: c.groupId, message_thread_id: th, document: `${SB_URL}/storage/v1/object/public/files/${f.id}`, caption: esc(f.name || "") });
  if (m) await remember(m.chat.id, m.message_id, { k: "issue", id: i.id });
}

/* ---------------- otras colecciones ---------------- */
async function onContact(o: D | null, n: D | null, id: string) {
  if (!n) return; const roles: string[] = n.roles || []; const keys = roles.length ? roles.map(r => r === "provider" ? "proveedores" : "clientes") : ["clientes"];
  for (const k of [...new Set(keys)]) {
    const th = await topic(k);
    if (!o) { const m = await post(th, `🆕 <b>${esc(n.name)}</b>${n.industry ? ` · ${esc(n.industry)}` : ""}${n.city ? ` · 📍 ${esc(n.city)}` : ""}\n🧭 Mediador: ${esc(n.mediator || n.byName || "—")}${n.referredBy ? ` · 🙋 De parte de: ${esc(n.referredBy)}` : ""}${n.need ? `\n🔎 Necesita: ${esc(cut(n.need, 160))}` : ""}${n.offer ? `\n🎁 Ofrece: ${esc(cut(n.offer, 160))}` : ""}`, { reply_markup: kb([[{ t: "↗ Abrir", u: openUrl("contact=" + id) }]]) }); if (m) await remember(m.chat.id, m.message_id, { k: "contact", id }); }
    else if (o.status !== n.status || o.temp !== n.temp) await post(th, `🚦 <b>${esc(n.name)}</b>: ${esc(o.status || "—")} → <b>${esc(n.status || "—")}</b>${n.updatedByName ? ` · ${esc(n.updatedByName)}` : ""}`);
  }
}
async function onLink(o: D | null, n: D | null) {
  if (!n) return; const th = await topic("conexiones");
  const c = await getDoc("contacts", n.clientId), p = await getDoc("contacts", n.providerId);
  const pair = `🤝 <b>${esc(c?.name || "Cliente")}</b> ↔ 🏭 <b>${esc(p?.name || "Proveedor")}</b>`;
  if (!o) await post(th, `🔗 Nueva conexión\n${pair}\nEstado: ${esc(n.status || "—")} · 🧭 ${esc(n.mediator || "—")}${n.notes ? `\n${esc(cut(n.notes, 200))}` : ""}`);
  else if (o.status !== n.status) await post(th, `🔗 ${pair}\n${esc(o.status || "—")} → <b>${esc(n.status || "—")}</b>`);
}
async function onEvent(o: D | null, n: D | null) {
  if (!n || (n.seriesIdx && n.seriesIdx > 1 && !o)) return; const th = await topic("calendario");
  const when = `${fmtDay(n.date)}${n.time ? ` · ${n.time}${n.endTime ? "–" + n.endTime : ""}` : ""}`;
  if (!o) await post(th, `📅 <b>${esc(n.title)}</b>\n🗓️ ${when}${n.seriesTxt ? ` · 🔁 ${esc(n.seriesTxt)}` : ""}${n.place ? `\n📍 ${esc(n.place)}` : ""}${n.assignee ? `\n👤 ${esc(n.assignee)}` : ""}`, n.maps ? { reply_markup: kb([[{ t: "🗺️ Ver mapa", u: n.maps }]]) } : {});
  else if (o.date !== n.date || o.time !== n.time || o.place !== n.place) await post(th, `🕒 Cambió <b>${esc(n.title)}</b>\nAhora: ${when}${n.place ? ` · 📍 ${esc(n.place)}` : ""}`);
}
async function onTouch(o: D | null, n: D | null) {
  if (o || !n || n.src === "tg") return; const c = await getDoc("contacts", n.contactId); if (!c) return;
  const th = await topic((c.roles || []).includes("provider") && !(c.roles || []).includes("client") ? "proveedores" : "clientes");
  await post(th, `📞 <b>${esc(n.partner || n.byName || "Alguien")}</b> contactó a <b>${esc(c.name)}</b>${n.note ? `\n${esc(cut(n.note, 250))}` : ""}`);
}
async function onNotif(o: D | null, n: D | null) { if (o || !n || n.src === "tg") return; await dm(n.to, `🔔 <b>${esc(n.from)}</b> ${esc(n.why || "te mencionó")}\n${esc(cut(n.text, 300))}`); }
const secName = (ch: string) => ch === "general" ? "General" : String(ch || "").startsWith("a:") ? ch.slice(2) : "General";
async function onChatNote(o: D | null, n: D | null, id: string) {
  if (o || !n || n.src === "tg") return; const th = await topic("notas");
  const m = await post(th, `📝 <b>${esc(n.by)}</b> · ${esc(secName(n.channel))}\n${esc(cut(n.text, 600))}`);
  if (m) await remember(m.chat.id, m.message_id, { k: "chatnote", id });
}
async function onChatCmt(o: D | null, n: D | null) {
  if (o || !n || n.src === "tg") return; const c = await cfg(); const th = c.topics?.notas;
  const all = await sb.from("docs").select("id,data").like("id", `${c.groupId}_%`).eq("collection", "tg_msgs");
  const hit = (all.data || []).find((r: any) => r.data?.k === "chatnote" && r.data?.id === n.noteId);
  const m = await post(th, `↪️ <b>${esc(n.by)}</b>: ${esc(cut(n.text, 500))}`, hit ? { reply_parameters: { message_id: Number(hit.id.split("_")[1]), allow_sending_without_reply: true } } : {});
  if (m) await remember(m.chat.id, m.message_id, { k: "chatnote", id: n.noteId });
}

/* ---------------- entrada desde Telegram ---------------- */
async function uploadTg(fileId: string, name: string, type: string) {
  const f = await tg("getFile", { file_id: fileId }); if (!f?.file_path) return null;
  const r = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.file_path}`); if (!r.ok) return null;
  const blob = await r.blob(); const ext = (name.match(/\.[a-z0-9]{1,8}$/i)?.[0] || (f.file_path.match(/\.[a-z0-9]{1,8}$/i)?.[0]) || "").toLowerCase();
  const id = rid() + rid() + ext;
  const { error } = await sb.storage.from("files").upload(id, blob, { contentType: type || blob.type || "application/octet-stream", upsert: false });
  return error ? null : { id, name: name || id, type: type || blob.type, size: blob.size };
}
async function attachmentsOf(msg: D) {
  const photos: string[] = [], files: D[] = [];
  if (msg.photo?.length) { const p = msg.photo[msg.photo.length - 1]; const u = await uploadTg(p.file_id, "foto.jpg", "image/jpeg"); if (u) photos.push(u.id); }
  if (msg.document) { const u = await uploadTg(msg.document.file_id, msg.document.file_name || "archivo", msg.document.mime_type || ""); if (u) files.push(u); }
  if (msg.voice || msg.audio) { const a = msg.voice || msg.audio; const u = await uploadTg(a.file_id, (a.file_name || "nota-de-voz") + (msg.voice ? ".ogg" : ""), a.mime_type || "audio/ogg"); if (u) files.push(u); }
  if (msg.video) { const u = await uploadTg(msg.video.file_id, msg.video.file_name || "video.mp4", msg.video.mime_type || "video/mp4"); if (u) files.push(u); }
  return { photos, files };
}
async function addIssueNote(issueId: string, member: string, text: string, att: { photos: string[]; files: D[] }) {
  const cur = await getDoc("issues", issueId); if (!cur) return false;
  const note = { id: rid().slice(0, 8), text: text || "", photos: att.photos, files: att.files, links: [], author: member, at: new Date().toISOString(), src: "tg" };
  await putDoc("issues", issueId, { ...cur, notes: [...(cur.notes || []), note], updated: new Date().toISOString() });
  for (const p of mentionsOf(text || "", await teamNames())) if (p !== member) await putDoc("notifs", rid(), { to: p, from: member, why: "te mencionó en Telegram", about: p, text: cut(text, 280), where: { m: "issues", label: `${cur.folio} ${cur.title || ""}`.trim(), a: { issue: issueId } }, at: Date.now() });
  return true;
}
const tagsOf = (t: string) => [...new Set((t.match(/#([\p{L}\p{N}_-]+)/gu) || []).map(x => x.slice(1)))];
const mentionsOf = (t: string, names: string[]) => names.filter(n => t.includes("@" + n));
async function teamNames() { const t = await getDoc("settings", "team"); const ms = (t?.members || []).map((m: any) => typeof m === "string" ? m : m.name).filter(Boolean); const us = (await listCol("tg_users")).map(u => u.id); return [...new Set([...ms, ...us])] as string[]; }
async function findFolio(text: string) { const m = text.match(/#?\b((?:PRY|TAR|TKT)-\d{3,}(?:\.\d+)*)\b/i); if (!m) return null; const f = m[1].toUpperCase(); return (await issues()).find(i => String(i.folio).toUpperCase() === f) || null; }

async function onGroupMessage(msg: D) {
  const c = await cfg(); const text: string = msg.text || msg.caption || ""; const th = msg.message_thread_id || null;
  if (/^\/setup(@\w+)?/.test(text)) return setupGroup(msg);
  if (c.groupId !== msg.chat.id) return;
  const u = await userByTg(msg.from?.id);
  if (/^\/votar(@\w+)?\s/.test(text)) return poll(msg, u);
  if (/^\//.test(text)) return;
  if (!u) { if (!(await getDoc("tg_sent", "nolink_" + msg.from?.id))) { await putDoc("tg_sent", "nolink_" + msg.from?.id, { at: Date.now() }); await tg("sendMessage", { chat_id: msg.chat.id, message_thread_id: th || undefined, reply_parameters: { message_id: msg.message_id }, text: `👋 ${esc(msg.from?.first_name || "")}, para que tus mensajes se guarden en la suite liga tu cuenta: abre North Valley → tu nombre → «Conectar Telegram».`, parse_mode: "HTML" }); } return; }
  const member = u.id; ISS = null;
  const reply = msg.reply_to_message ? await refOf(msg.chat.id, msg.reply_to_message.message_id) : null;
  let target: D | null = null;
  if (reply?.k === "issue") target = { k: "issue", id: reply.id };
  else if (reply?.k === "chatnote") target = { k: "chatnote", id: reply.id };
  else { const f = await findFolio(text); if (f) target = { k: "issue", id: f.id }; else { const proj = Object.entries(c.projects || {}).find(([, t]) => t === th); if (proj) target = { k: "issue", id: proj[0] }; } }
  const att = await attachmentsOf(msg);
  if (target?.k === "issue") { await addIssueNote(target.id, member, text, att); return; }
  const names = await teamNames();
  if (target?.k === "chatnote") { const n = await getDoc("chatnotes", target.id); await putDoc("chat", rid(), { noteId: target.id, channel: n?.channel || "general", text: text || (att.photos.length ? "📷 Foto" : "📎 Archivo"), mentions: mentionsOf(text, names), tags: tagsOf(text), by: member, byEmail: u.email || "", at: Date.now(), src: "tg" }); return; }
  const key = Object.entries(c.topics || {}).find(([, t]) => t === th)?.[0] || "general";
  if (key === "avisos") return;
  const tag = key === "notas" || key === "general" ? "" : ` #${key}`;
  const files = att.files.length || att.photos.length ? `\n${att.photos.map(p => `${SB_URL}/storage/v1/object/public/files/${p}`).concat(att.files.map(f => `${SB_URL}/storage/v1/object/public/files/${f.id}`)).join("\n")}` : "";
  const body = (text || (att.photos.length ? "📷 Foto" : "📎 Archivo")) + tag + files;
  const id = rid(); await putDoc("chatnotes", id, { channel: "general", title: "", text: body, mentions: mentionsOf(text, names), tags: tagsOf(body), pinned: false, by: member, byEmail: u.email || "", at: Date.now(), updatedAt: Date.now(), src: "tg" });
  await remember(msg.chat.id, msg.message_id, { k: "chatnote", id });
  for (const p of mentionsOf(text, names)) if (p !== member) await putDoc("notifs", rid(), { to: p, from: member, why: "te mencionó en Telegram", about: p, text: cut(text, 280), where: { m: "chat", label: "Notas" }, at: Date.now() });
}

async function setupGroup(msg: D) {
  const c = await cfg(); const u = await userByTg(msg.from?.id);
  if (c.groupId && c.groupId !== msg.chat.id) { await tg("sendMessage", { chat_id: msg.chat.id, text: "Este bot ya está conectado con otro grupo." }); return; }
  if (!msg.chat.is_forum) { await tg("sendMessage", { chat_id: msg.chat.id, text: "⚠️ Activa «Temas» en los ajustes del grupo y vuelve a escribir /setup." }); return; }
  c.groupId = msg.chat.id; c.topics = c.topics || {}; c.admins = [...new Set([...(c.admins || []), ...(u ? [u.id] : [])])];
  for (const [k, name, color] of TOPICS) if (!c.topics[k]) { const t = await tg("createForumTopic", { chat_id: c.groupId, name, icon_color: color }); if (t) c.topics[k] = t.message_thread_id; }
  await saveCfg(c);
  await post(c.topics.avisos, `🏔️ <b>North Valley conectado</b>\nAquí llegan los resúmenes del día (8:00) y de la semana (lunes).\n\n• Escribe en <b>✅ Tareas y tickets</b> con <code>#TAR-00012</code> para comentar una tarea.\n• Arriba de ✅ Tareas y tickets está fijado el avance de cada 🎯 proyecto.\n• Responde a un aviso para comentar ese registro.\n• <code>/votar ¿Pregunta? | Opción 1 | Opción 2</code> para decidir en equipo.`, { reply_markup: kb([[{ t: "🤖 Abrir mi chat con el bot", u: `https://t.me/${BOT_USER}` }]]) });
  await refreshBoard();
}
async function poll(msg: D, u: D | null) {
  const parts = (msg.text || "").replace(/^\/votar(@\w+)?\s*/, "").split("|").map((s: string) => s.trim()).filter(Boolean);
  if (parts.length < 3) { await tg("sendMessage", { chat_id: msg.chat.id, message_thread_id: msg.message_thread_id, text: "Escribe: /votar ¿Pregunta? | Opción 1 | Opción 2" }); return; }
  const p = await tg("sendPoll", { chat_id: msg.chat.id, message_thread_id: msg.message_thread_id, question: parts[0].slice(0, 300), options: parts.slice(1, 11).map((t: string) => ({ text: t.slice(0, 100) })), is_anonymous: false });
  if (!p) return; const c = await cfg(); const proj = Object.entries(c.projects || {}).find(([, t]) => t === msg.message_thread_id)?.[0] || null;
  await putDoc("tg_polls", p.poll.id, { question: parts[0], options: parts.slice(1), votes: {}, by: u?.id || "", project: proj, at: Date.now() });
  if (proj) await addIssueNote(proj, u?.id || "Telegram", `🗳️ Votación: ${parts[0]}\nOpciones: ${parts.slice(1).join(" · ")}`, { photos: [], files: [] });
}
async function onPollAnswer(a: D) {
  const p = await getDoc("tg_polls", a.poll_id); if (!p) return; const u = await userByTg(a.user?.id);
  const who = u?.id || a.user?.first_name || String(a.user?.id); p.votes = { ...(p.votes || {}), [who]: (a.option_ids || []).map((i: number) => p.options[i]) };
  await putDoc("tg_polls", a.poll_id, p);
  if (p.project) { const counts: D = {}; Object.values(p.votes).flat().forEach((o: any) => counts[o] = (counts[o] || 0) + 1);
    const cur = await getDoc("issues", p.project); if (cur) { const txt = `🗳️ ${p.question}\n` + p.options.map((o: string) => `• ${o}: ${counts[o] || 0}`).join("\n"); const notes = (cur.notes || []).filter((n: D) => n.pollId !== a.poll_id); notes.push({ id: "poll" + a.poll_id.slice(-6), pollId: a.poll_id, text: txt, photos: [], files: [], links: [], author: "Votación", at: new Date().toISOString(), src: "tg" }); await putDoc("issues", p.project, { ...cur, notes }); } }
}
async function onReaction(r: D) {
  const c = await cfg(); if (r.chat?.id !== c.groupId) return; const like = (r.new_reaction || []).some((x: D) => x.emoji === "👍"); if (!like) return;
  const u = await userByTg(r.user?.id); const ref = await refOf(r.chat.id, r.message_id);
  await putDoc("tg_seen", `${r.chat.id}_${r.message_id}_${r.user?.id}`, { member: u?.id || r.user?.first_name || "", ref, at: Date.now() });
  if (ref?.k === "issue") { const cur = await getDoc("issues", ref.id); if (cur && u) await putDoc("issues", ref.id, { ...cur, seenBy: { ...(cur.seenBy || {}), [u.id]: new Date().toISOString() } }); }
}

/* ---------- agenda personal ---------- */
async function agenda(me: string, onlyToday: boolean) {
  const today = todayKey(), all = await myOpen(me); const l = onlyToday ? all.filter(i => i.due && i.due <= today) : all;
  const evs = onlyToday ? (await listCol("events")).filter(e => e.date === today && !e.deleted).sort((a, b) => String(a.time).localeCompare(String(b.time))) : [];
  const line = async (i: D, ind: string) => { const l2 = i.type === "ticket" ? 0 : await lvlOf(i); const em = i.type === "ticket" ? "🎫" : LVE[l2 - 1];
    const meta = [i.due ? `${fmtDay(i.due)} · ${rel(i.due)}` : "", i.owner !== me ? "👥 participas" : "", i.status && i.status !== "New" ? stL(i.status) : ""].filter(Boolean).join(" · ");
    return `${ind}${em} <b>${esc(i.folio)}</b> ${esc(cut(i.title, 70))}${meta ? `\n${ind}      <i>${esc(meta)}</i>` : ""}`; };
  const block = async (title: string, list: D[], fold = false) => {
    if (!list.length) return ""; const ids = new Set(list.map(i => i.id)); const out: string[] = [];
    const depth = async (i: D) => { let d = 0, r = i; while (r.parentId && ids.has(r.parentId) && d < 6) { r = list.find(x => x.id === r.parentId)!; d++; } return d; };
    const sorted = [...list].sort((a, b) => String(a.folio).localeCompare(String(b.folio), "es", { numeric: true }));
    for (const i of sorted) out.push(await line(i, "   ".repeat(await depth(i))));
    const body = out.join("\n");
    return `\n\n<b>${title}</b> (${list.length})\n` + (fold && list.length > 4 ? `<blockquote expandable>${body}</blockquote>` : body);
  };
  const late = l.filter(i => i.due && i.due < today), now = l.filter(i => i.due === today), week = l.filter(i => i.due && i.due > today && i.due <= addDays(today, 7)), later = l.filter(i => i.due && i.due > addDays(today, 7)), none = l.filter(i => !i.due);
  let t = onlyToday ? `☀️ <b>Tu día</b> · ${fmtDay(today)}` : `📋 <b>Tus pendientes</b> · ${l.length}`;
  t += `\n🔴 ${late.length} vencidas · 🟠 ${now.length} hoy · 📅 ${week.length} esta semana`;
  if (evs.length) t += `\n\n<b>📅 EVENTOS DE HOY</b>\n` + evs.map(e => `🕒 <b>${esc(e.time || "")}</b> ${esc(e.title)}${e.place ? `\n      <i>📍 ${esc(e.place)}</i>` : ""}`).join("\n");
  t += await block("🔴 VENCIDAS", late) + await block("🟠 PARA HOY", now) + (onlyToday ? "" : await block("📅 ESTA SEMANA", week) + await block("🗓️ MÁS ADELANTE", later, true) + await block("⚪ SIN FECHA", none, true));
  if (!l.length && !evs.length) t += "\n\n✨ Nada pendiente.";
  return t.length > 4000 ? t.slice(0, 3990) + "…" : t;
}

/* ---------- chat privado: comandos ---------- */
const HELP = `🤖 <b>NV Asistente</b>\n\n/hoy — tus tareas y eventos de hoy\n/pendientes — lo tuyo abierto\n/contacte <i>nombre</i> — registra que hoy lo contactaste\n/tarea <i>texto</i> [hoy|mañana|lunes|15/12] — crea una tarea\n/evento <i>texto</i> <i>día</i> <i>10:00</i> — agrega al calendario\n/buscar <i>texto</i> — contactos, tareas y eventos\n/silencio 21-8 · /silencio finde · /silencio no\n/app — abrir North Valley\n\n📍 Comparte tu ubicación para registrar una visita.\n📷 Manda una foto o archivo con <code>#TAR-00012</code> para adjuntarlo.`;
function parseDay(s: string): string | null {
  const t = fold(s), today = todayKey();
  if (/\bhoy\b/.test(t)) return today; if (/\bpasado manana\b/.test(t)) return addDays(today, 2); if (/\bmanana\b/.test(t)) return addDays(today, 1);
  const days = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"]; const wd = days.findIndex(d => new RegExp("\\b" + d + "\\b").test(t));
  if (wd >= 0) { const cur = new Date(today + "T12:00:00Z").getUTCDay(); let dlt = (wd - cur + 7) % 7; if (dlt === 0) dlt = 7; return addDays(today, dlt); }
  const m = t.match(/\b(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?\b/); if (m) { let y = m[3] ? +m[3] : +today.slice(0, 4); if (y < 100) y += 2000; const k = `${y}-${String(+m[2]).padStart(2, "0")}-${String(+m[1]).padStart(2, "0")}`; return k < today && !m[3] ? `${y + 1}${k.slice(4)}` : k; }
  return null;
}
const stripDay = (s: string) => s.replace(/\b(pasado mañana|pasado manana|mañana|manana|hoy|el )?\b(domingo|lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado)\b/gi, "").replace(/\b(hoy|mañana|manana|pasado mañana)\b/gi, "").replace(/\b\d{1,2}[\/-]\d{1,2}([\/-]\d{2,4})?\b/g, "").replace(/\b(a las )?\d{1,2}:\d{2}\b/gi, "").replace(/\s{2,}/g, " ").trim();
async function newFolio(kindKey: string) {
  const def: D = { ticket: { prefix: "TKT-", next: 1, digits: 3 }, task: { prefix: "TAR-", next: 1, digits: 3 }, project: { prefix: "PRY-", next: 1, digits: 3 } };
  const fol = (await getDoc("config", "folio")) || {}; const c = { ...def[kindKey], ...(fol[kindKey] || {}) }; const all = await issues();
  let n = Number(c.next) || 1, f = ""; for (let g = 0; g < 500; g++) { f = (c.prefix || "") + String(n).padStart(Number(c.digits) || 3, "0"); if (!all.some(i => i.folio === f)) break; n++; }
  await putDoc("config", "folio", { ...fol, [kindKey]: { ...c, next: n + 1 } }); return f;
}
const myOpen = async (m: string) => (await issues()).filter(i => !isDone(i) && (i.owner === m || ((i.involved || []).includes(m) && !(i.doneBy || {})[m])));
async function contactsOf(m: string) { const cs = await listCol("contacts"); return cs.filter(c => !c.deleted); }
async function lastTouch(id: string, touches: D[]) { return touches.filter(t => t.contactId === id).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))[0] || null; }

async function onPrivate(msg: D) {
  const chatId = msg.chat.id, text: string = (msg.text || msg.caption || "").trim(); ISS = null;
  const say = (t: string, extra: D = {}) => tg("sendMessage", { chat_id: chatId, text: t, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
  const code = (text.match(/^\/(?:start|vincular)\s+(\d{6})/) || [])[1];
  if (code) {
    const c = await getDoc("tg_codes", code);
    if (!c || Date.now() - (c.at || 0) > 30 * 60e3) { await say("Ese código no es válido o ya venció. En la suite toca «Conectar Telegram» para generar otro."); return; }
    const prev = (await getDoc("tg_users", c.member)) || {};
    await putDoc("tg_users", c.member, { ...prev, chatId, userId: msg.from.id, username: msg.from.username || "", email: c.email || "", linkedAt: Date.now() });
    await sb.from("docs").delete().eq("collection", "tg_codes").eq("id", code);
    await say(`✅ Listo, <b>${esc(c.member)}</b>. Tu Telegram quedó ligado a North Valley.\n\n${HELP}`, { reply_markup: kb([[{ t: "📱 Abrir North Valley", w: SUITE }]]) }); return;
  }
  const u = await userByTg(msg.from.id);
  if (!u) { await say("👋 Hola. Para usarme, abre North Valley → tu nombre → <b>Conectar Telegram</b> y mándame el código que te aparece.", { reply_markup: kb([[{ t: "📱 Abrir North Valley", w: SUITE }]]) }); return; }
  const me = u.id;
  if (msg.location) {
    const touches = await listCol("touches"); const cs = (await contactsOf(me)).filter(c => (c.mediator || c.byName) === me);
    const rows = await Promise.all(cs.map(async c => ({ c, t: (await lastTouch(c.id, touches))?.date || "" })));
    rows.sort((a, b) => b.t.localeCompare(a.t));
    await putDoc("tg_state", String(msg.from.id), { loc: { lat: msg.location.latitude, lng: msg.location.longitude }, at: Date.now() });
    await say("📍 ¿Con quién es la visita?", { reply_markup: kb(rows.slice(0, 8).map(r => [{ t: cut(r.c.name, 40), d: "v:" + r.c.id }])) }); return;
  }
  if ((msg.photo || msg.document || msg.voice) && !/^\//.test(text)) {
    const f = await findFolio(text);
    if (!f) { await say("Para adjuntarlo, mándalo con el folio en el texto, por ejemplo <code>#TAR-00012</code>."); return; }
    await addIssueNote(f.id, me, text.replace(/#?\b(?:PRY|TAR|TKT)-\d{3,}(?:\.\d+)*\b/i, "").trim(), await attachmentsOf(msg)); await say(`📎 Se adjuntó a <b>${esc(f.folio)}</b>.`); return;
  }
  const [cmd, ...rest] = text.split(/\s+/); const arg = rest.join(" ").trim(); const c0 = (cmd || "").toLowerCase().replace(/@\w+$/, "");
  if (c0 === "/start" || c0 === "/ayuda" || c0 === "/help") { await say(HELP, { reply_markup: kb([[{ t: "📱 Abrir North Valley", w: SUITE }]]) }); return; }
  if (c0 === "/app") { await say("📱 North Valley", { reply_markup: kb([[{ t: "Abrir", w: SUITE }]]) }); return; }
  if (c0 === "/hoy" || c0 === "/pendientes") { await say(await agenda(me, c0 === "/hoy"), { reply_markup: kb([[{ t: c0 === "/hoy" ? "📋 Todos mis pendientes" : "☀️ Solo hoy", d: c0 === "/hoy" ? "L:all" : "L:hoy" }, { t: "📱 Abrir la suite", w: SUITE }]]) }); return; }
  if (c0 === "/contacte") {
    if (!arg) { await say("Escribe: /contacte Nombre del contacto"); return; }
    const cs = (await contactsOf(me)).filter(c => fold(c.name).includes(fold(arg)));
    if (!cs.length) { await say("No encontré ese contacto."); return; }
    if (cs.length > 1) { await say("¿Cuál de ellos?", { reply_markup: kb(cs.slice(0, 8).map(c => [{ t: cut(c.name, 40), d: "t:" + c.id }])) }); return; }
    await registerTouch(chatId, me, cs[0].id, "conv"); return;
  }
  if (c0 === "/tarea") {
    if (!arg) { await say("Escribe: /tarea Llamar a Grupo Rivera mañana"); return; }
    const due = parseDay(arg) || ""; const title = stripDay(arg) || arg; const folio = await newFolio("task"); const now = new Date().toISOString(); const id = rid();
    await putDoc("issues", id, { type: "task", folio, parentId: null, seq: null, title, status: "New", closedAt: null, owner: me, due, start: "", lvl: 4, involved: [], importance: "", urgency: "", priority: "", severity: "", environment: [], areas: [], tags: [], notes: [], desc: "", created: now, updated: now, createdByName: me, src: "tg" });
    await say(`✅ Creé <b>${esc(folio)}</b> · ${esc(title)}${due ? ` · 📅 ${fmtDay(due)}` : ""}`, { reply_markup: kb([[{ t: "↗ Abrir", u: openUrl("folio=" + folio) }]]) }); return;
  }
  if (c0 === "/evento") {
    if (!arg) { await say("Escribe: /evento Reunión con Rivera jueves 10:00"); return; }
    const date = parseDay(arg) || todayKey(); const tm = (arg.match(/\b(\d{1,2}):(\d{2})\b/) || []); const time = tm[0] ? `${tm[1].padStart(2, "0")}:${tm[2]}` : "";
    const title = stripDay(arg) || arg; const id = rid();
    await putDoc("events", id, { title, giro: "", areas: [], date, time, endTime: "", endDays: 0, place: "", maps: "", lat: null, lng: null, assignee: me, link: "", notes: "Creado desde Telegram", hasFlyer: false, dur: 60, guests: [], notesUrl: "", task: "", byName: me, createdAt: Date.now(), updatedAt: Date.now(), src: "tg" });
    await say(`📅 Agendé <b>${esc(title)}</b> · ${fmtDay(date)}${time ? ` · ${time}` : ""}`); return;
  }
  if (c0 === "/buscar") {
    if (!arg) { await say("Escribe: /buscar Rivera"); return; } const q = fold(arg);
    const cs = (await listCol("contacts")).filter(c => !c.deleted && fold(`${c.name} ${c.contact} ${c.city} ${c.need} ${c.offer}`).includes(q)).slice(0, 6);
    const is = (await issues()).filter(i => fold(`${i.folio} ${i.title} ${i.desc}`).includes(q)).slice(0, 8);
    const es = (await listCol("events")).filter(e => !e.deleted && fold(`${e.title} ${e.place}`).includes(q)).slice(0, 5);
    let t = `🔎 <b>${esc(arg)}</b>\n`;
    if (cs.length) t += "\n🤝 <b>Contactos</b>\n" + cs.map(c => `• ${esc(c.name)}${c.phone ? ` · ${esc(c.phone)}` : ""}`).join("\n") + "\n";
    if (is.length) t += "\n✅ <b>Tareas y tickets</b>\n" + (await Promise.all(is.map(async i => `• ${await lineOf(i)} · ${esc(stL(i.status))}`))).join("\n") + "\n";
    if (es.length) t += "\n📅 <b>Eventos</b>\n" + es.map(e => `• ${fmtDay(e.date)} ${esc(e.time || "")} ${esc(e.title)}`).join("\n");
    await say(cs.length || is.length || es.length ? t : "Sin resultados."); return;
  }
  if (c0 === "/silencio") {
    const a = fold(arg); let q: D | null = u.quiet || null;
    if (a === "no" || a === "off") q = null; else if (a === "finde") q = { ...(q || { from: 21, to: 8 }), weekends: !(q?.weekends) };
    else { const m = a.match(/(\d{1,2})\s*-\s*(\d{1,2})/); if (m) q = { from: +m[1] % 24, to: +m[2] % 24, weekends: !!q?.weekends }; else { await say("Escribe: /silencio 21-8 · /silencio finde · /silencio no"); return; } }
    await putDoc("tg_users", me, { ...u, quiet: q });
    await say(q ? `🌙 Silencio de ${q.from}:00 a ${q.to}:00${q.weekends ? " y fines de semana" : ""}. Lo urgente sí llega; lo demás te espera a que termine.` : "🔔 Recibirás avisos a cualquier hora."); return;
  }
  // texto libre: si trae folio, se comenta ese registro
  const f = await findFolio(text); if (f) { await addIssueNote(f.id, me, text, { photos: [], files: [] }); await say(`💬 Comentario agregado a <b>${esc(f.folio)}</b>.`); return; }
  await say("No entendí. Escribe /ayuda para ver lo que puedo hacer.");
}

const RUBRIC = ["🎯 Objetivo claro", "👂 Escuché más de lo que hablé", "❓ Preguntas abiertas", "🤝 Buena conexión", "💡 Propuesta a su necesidad", "✅ Siguiente paso acordado"];
function rateKb(tid: string, sel: number[], mood: number) {
  return kb([...RUBRIC.map((r, i) => [{ t: `${sel.includes(i) ? "☑️" : "⬜"} ${r}`, d: `r:${tid}:${i}` }]), [{ t: (mood === 1 ? "• " : "") + "😀", d: `m:${tid}:1` }, { t: (mood === 2 ? "• " : "") + "😐", d: `m:${tid}:2` }, { t: (mood === 3 ? "• " : "") + "🙁", d: `m:${tid}:3` }], [{ t: "💾 Listo", d: `R:${tid}` }]]);
}
async function registerTouch(chatId: number, me: string, contactId: string, kindK: string, extra: D = {}) {
  const c = await getDoc("contacts", contactId); if (!c) return; const id = rid();
  await putDoc("touches", id, { contactId, date: todayKey(), note: extra.note || (kindK === "visit" ? "Visita (registrada desde Telegram)" : "Contacto registrado desde Telegram"), kind: kindK === "visit" ? "seg" : "conv", partner: me, byName: me, createdAt: Date.now(), updatedAt: Date.now(), src: "tg", ...(extra.loc ? { lat: extra.loc.lat, lng: extra.loc.lng, maps: `https://www.google.com/maps?q=${extra.loc.lat},${extra.loc.lng}` } : {}) });
  if (c.tgSnoozeUntil) await putDoc("contacts", contactId, { ...c, tgSnoozeUntil: null });
  await tg("sendMessage", { chat_id: chatId, text: `📞 Registré ${kindK === "visit" ? "la visita a" : "que contactaste a"} <b>${esc(c.name)}</b> hoy. Sus «días sin contacto» vuelven a 0.\n\n⭐ ¿Cómo estuvo la conversación? Palomea lo que sí pasó:`, parse_mode: "HTML", reply_markup: rateKb(id, [], 0) });
}

async function onCallback(q: D) {
  const data: string = q.data || ""; const [k, a, b] = data.split(":"); const u = await userByTg(q.from.id); ISS = null;
  const ans = (t = "") => tg("answerCallbackQuery", { callback_query_id: q.id, text: t });
  if (!u) { await ans("Primero liga tu cuenta en la suite: Conectar Telegram."); return; }
  const me = u.id, msg = q.message;
  const edit = (t: string, rm?: D) => tg("editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, text: t, parse_mode: "HTML", ...(rm ? { reply_markup: rm } : {}) });
  if (k === "d") {
    const i = await getDoc("issues", a); if (!i) return ans("Ya no existe.");
    if (isDone(i)) return ans("Esa tarea ya está cerrada.");
    if (i.owner === me || (!i.owner && (i.involved || []).includes(me))) { await putDoc("issues", a, { ...i, status: "Closed", closedAt: new Date().toISOString(), updated: new Date().toISOString(), updatedByName: me }); await ans("✅ Tarea cerrada"); await edit(`✅ Cerraste <b>${esc(i.folio)}</b> · ${esc(i.title)}`); return; }
    if (!(i.involved || []).includes(me)) return ans("No estás en esa tarea.");
    const db = { ...(i.doneBy || {}) }; if (db[me]) return ans("Ya habías marcado tu parte.");
    db[me] = { at: new Date().toISOString(), by: me }; await putDoc("issues", a, { ...i, doneBy: db, updated: new Date().toISOString() });
    await ans("✅ Tu parte quedó terminada"); await edit(`✅ Terminaste tu parte de <b>${esc(i.folio)}</b> · ${esc(i.title)}\nLa tarea sigue abierta para los demás.`); return;
  }
  if (k === "z") { const i = await getDoc("issues", a); if (!i) return ans("Ya no existe."); if (!people(i).includes(me)) return ans("No estás en esa tarea.");
    const nd = addDays(i.due && i.due > todayKey() ? i.due : todayKey(), 1); await putDoc("issues", a, { ...i, due: nd, updated: new Date().toISOString(), updatedByName: me }); await ans(`⏰ Nueva fecha: ${fmtDay(nd)}`); await refreshPin(i); return; }
  if (k === "c") { const i = await getDoc("issues", a); if (!i) return ans("Ya no existe."); if (i.owner !== me) return ans("Solo el responsable la cierra.");
    await putDoc("issues", a, { ...i, status: "Closed", closedAt: new Date().toISOString(), updated: new Date().toISOString(), updatedByName: me }); await ans("✅ Cerrada"); await edit(`✅ Cerraste <b>${esc(i.folio)}</b> · ${esc(i.title)}`); return; }
  if (k === "L") { await ans(); await edit(await agenda(me, a === "hoy"), kb([[{ t: a === "hoy" ? "📋 Todos mis pendientes" : "☀️ Solo hoy", d: a === "hoy" ? "L:all" : "L:hoy" }, { t: "📱 Abrir la suite", w: SUITE }]])); return; }
  if (k === "n") { await ans("Va, queda abierta"); await edit(msg.text ? esc(msg.text) + "\n\n⏳ Queda abierta." : "⏳ Queda abierta."); return; }
  if (k === "t") { await ans(); await registerTouch(msg.chat.id, me, a, "conv"); return; }
  if (k === "v") { const s = await getDoc("tg_state", String(q.from.id)); await ans(); await registerTouch(msg.chat.id, me, a, "visit", { loc: s?.loc }); return; }
  if (k === "s") { const c = await getDoc("contacts", a); if (!c) return ans(); const until = addDays(todayKey(), 7); await putDoc("contacts", a, { ...c, tgSnoozeUntil: until }); await ans("⏰ Te lo recuerdo en 7 días"); await edit(`⏰ Te recuerdo a <b>${esc(c.name)}</b> el ${fmtDay(until)}.`); return; }
  if (k === "k") { const c = await getDoc("contacts", a); if (!c) return ans(); const folio = await newFolio("task"); const now = new Date().toISOString(); const due = addDays(todayKey(), 2);
    await putDoc("issues", rid(), { type: "task", folio, parentId: null, seq: null, title: `Dar seguimiento a ${c.name}`, status: "New", closedAt: null, owner: me, due, start: "", lvl: 4, involved: [], importance: "imp", urgency: "", priority: "", severity: "", environment: [], areas: [], tags: [], notes: [], desc: "", crmFrom: { kind: "contact", id: a }, created: now, updated: now, createdByName: me, src: "tg" });
    await ans("✅ Tarea creada"); await edit(`✅ Creé <b>${esc(folio)}</b> · Dar seguimiento a ${esc(c.name)} · 📅 ${fmtDay(due)}`); return; }
  if (k === "r" || k === "m" || k === "R") {
    const t = await getDoc("touches", a); if (!t) return ans(); const r = t.rating || { sel: [], mood: 0 };
    if (k === "r") { const i = +b; r.sel = r.sel.includes(i) ? r.sel.filter((x: number) => x !== i) : [...r.sel, i]; }
    if (k === "m") r.mood = +b;
    r.items = r.sel.map((i: number) => RUBRIC[i]); r.score = Math.round(r.sel.length / RUBRIC.length * 100);
    await putDoc("touches", a, { ...t, rating: r });
    if (k === "R") { await ans("💾 Guardado"); await edit(`⭐ Conversación calificada: <b>${r.score}%</b> ${["", "😀", "😐", "🙁"][r.mood] || ""}\n${r.items.map((x: string) => "• " + x).join("\n") || "• (nada palomeado)"}\n\n🔧 Para mejorar: ${RUBRIC.filter((_, i) => !r.sel.includes(i)).map(x => x.slice(2).trim()).slice(0, 2).join(" · ") || "¡todo bien!"}`); return; }
    await ans(); await tg("editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: rateKb(a, r.sel, r.mood) }); return;
  }
  await ans();
}

/* ---------------- reloj ---------------- */
async function tick() {
  const now = new Date(), L = local(now), today = todayKey(now), h = L.getUTCHours(), mi = L.getUTCMinutes(), wd = L.getUTCDay(); ISS = null;
  await dropProjectTopics();
  const c = await cfg(); const users = await listCol("tg_users");
  // cola de silencio
  for (const q of await listCol("tg_queue")) { const u = users.find(x => x.id === q.member); if (u && !quietNow(u)) { const m = await tg("sendMessage", { chat_id: u.chatId, text: q.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(q.extra || {}) }); if (m && q.ref) await remember(u.chatId, m.message_id, q.ref); await sb.from("docs").delete().eq("collection", "tg_queue").eq("id", q.id); } }
  // eventos en 30 minutos
  const evs = (await listCol("events")).filter(e => !e.deleted && e.date === today && /^\d{2}:\d{2}$/.test(e.time || ""));
  for (const e of evs) { const [eh, em] = e.time.split(":").map(Number); const diff = eh * 60 + em - (h * 60 + mi); if (diff > 20 && diff <= 35 && await once(`ev30_${e.id}_${today}`)) {
    const t = `⏰ <b>En 30 minutos</b>: ${esc(e.title)} · ${esc(e.time)}${e.place ? `\n📍 ${esc(e.place)}` : ""}`; await post(c.topics?.calendario, t, e.maps ? { reply_markup: kb([[{ t: "🗺️ Cómo llegar", u: e.maps }]]) } : {}); if (e.assignee) await dm(e.assignee, t, {}, true); } }
  // resumen diario 8:00
  if (h === 8 && await once(`daily_${today}`)) {
    const all = (await issues()).filter(i => !i.deleted); const open = all.filter(i => !isDone(i));
    const dueToday = open.filter(i => i.due === today), late = open.filter(i => i.due && i.due < today), evT = evs.sort((a, b) => a.time.localeCompare(b.time));
    let t = `☀️ <b>Buenos días · ${fmtDay(today)}</b>\n\n📅 Eventos hoy: <b>${evT.length}</b>${evT.length ? "\n" + evT.slice(0, 6).map(e => `• ${esc(e.time)} ${esc(e.title)}`).join("\n") : ""}\n🟠 Vencen hoy: <b>${dueToday.length}</b>\n🔴 Vencidas: <b>${late.length}</b>\n⏳ Abiertas: <b>${open.length}</b>`;
    await post(c.topics?.avisos, t);
    const touches = await listCol("touches"); const contacts = (await listCol("contacts")).filter(x => !x.deleted);
    for (const u of users) {
      const mine = open.filter(i => i.owner === u.id || ((i.involved || []).includes(u.id) && !(i.doneBy || {})[u.id]));
      const md = mine.filter(i => i.due && i.due <= today); const myEv = evT.filter(e => e.assignee === u.id);
      if (md.length || myEv.length) await dm(u.id, await agenda(u.id, true), { reply_markup: kb([[{ t: "📋 Todos mis pendientes", d: "L:all" }]]) });
      if (wd === 1 || wd === 4) { // seguimiento de contactos (lunes y jueves)
        const mineC = contacts.filter(x => (x.mediator || x.byName) === u.id && (!x.tgSnoozeUntil || x.tgSnoozeUntil <= today));
        const old = []; for (const x of mineC) { const lt = await lastTouch(x.id, touches); const days = lt?.date ? Math.round((Date.parse(today) - Date.parse(lt.date)) / 864e5) : 999; if (days >= 30) old.push({ x, days }); }
        old.sort((a, b) => b.days - a.days);
        for (const o of old.slice(0, 4)) await dm(u.id, `📞 ${o.days === 999 ? "Nunca has registrado contacto con" : `Hace <b>${o.days} días</b> no hablas con`} <b>${esc(o.x.name)}</b>${o.x.phone ? `\n📱 ${esc(o.x.phone)}` : ""}`, { reply_markup: kb([[{ t: "📞 Ya lo contacté", d: "t:" + o.x.id }, { t: "⏰ En 7 días", d: "s:" + o.x.id }], [{ t: "✅ Crear tarea", d: "k:" + o.x.id }, ...(o.x.phone ? [{ t: "💬 WhatsApp", u: "https://wa.me/" + String(o.x.phone).replace(/\D/g, "").replace(/^(?!52)(\d{10})$/, "52$1") }] : [])]]) });
      }
    }
    // escalamiento: vencidas hace 2 días o más
    const esc2 = late.filter(i => Date.parse(today) - Date.parse(i.due) >= 2 * 864e5);
    if (esc2.length) for (const a of (c.admins || [])) await dm(a, `⚠️ <b>Atoradas</b> (vencidas hace 2+ días)\n${(await Promise.all(esc2.slice(0, 15).map(async i => `• ${await lineOf(i)} · 👤 ${esc(i.owner || "—")} · ${fmtDay(i.due)}`))).join("\n")}`);
    for (const i of late.filter(i => i.owner && i.due === addDays(today, -1))) await dm(i.owner, `⏰ Se venció ayer: ${await lineOf(i)}`, { reply_markup: issueBtns(i) }, true, { k: "issue", id: i.id });
    await refreshBoard();
  }
  // resumen semanal lunes 8:00
  if (wd === 1 && h === 8 && await once(`weekly_${today}`)) {
    const all = await issues(), since = Date.parse(addDays(today, -7)); const cnt: D = {}, ontime: D = {};
    for (const i of all) { if (i.owner && isDone(i) && i.closedAt && Date.parse(i.closedAt) >= since) { cnt[i.owner] = (cnt[i.owner] || 0) + 1; if (!i.due || i.closedAt.slice(0, 10) <= i.due) ontime[i.owner] = (ontime[i.owner] || 0) + 1; }
      for (const [p, d] of Object.entries(i.doneBy || {}) as any) if (Date.parse(d.at) >= since) { cnt[p] = (cnt[p] || 0) + 1; if (!i.due || d.at.slice(0, 10) <= i.due) ontime[p] = (ontime[p] || 0) + 1; } }
    const rank = Object.keys(cnt).sort((a, b) => (ontime[b] || 0) - (ontime[a] || 0) || cnt[b] - cnt[a]);
    const late = all.filter(i => !isDone(i) && i.due && i.due < today).length;
    await post(c.topics?.avisos, `🏆 <b>Resumen de la semana</b>\n\n${rank.length ? rank.map((p, n) => `${["🥇", "🥈", "🥉"][n] || "•"} <b>${esc(p)}</b>: ${cnt[p]} terminadas · ${ontime[p] || 0} a tiempo`).join("\n") : "Sin cierres esta semana."}\n\n🔴 Vencidas abiertas: <b>${late}</b>`);
  }
}

/* ---------------- configuración inicial ---------------- */
async function setup() {
  const w = await tg("setWebhook", { url: FUNC_URL, secret_token: HOOK_SECRET, allowed_updates: ["message", "callback_query", "message_reaction", "poll_answer", "my_chat_member"], drop_pending_updates: true });
  await tg("setMyCommands", { commands: [["hoy", "Tus tareas y eventos de hoy"], ["pendientes", "Lo tuyo abierto"], ["contacte", "Registrar que contactaste a alguien"], ["tarea", "Crear una tarea"], ["evento", "Agregar al calendario"], ["buscar", "Buscar en la suite"], ["silencio", "Horario sin avisos"], ["app", "Abrir North Valley"], ["ayuda", "Qué puedo hacer"]].map(([command, description]) => ({ command, description })), scope: { type: "all_private_chats" } });
  await tg("setMyCommands", { commands: [{ command: "votar", description: "¿Pregunta? | Opción 1 | Opción 2" }, { command: "setup", description: "Conectar o reparar los temas" }], scope: { type: "all_group_chats" } });
  await tg("setChatMenuButton", { menu_button: { type: "web_app", text: "📱 North Valley", web_app: { url: SUITE } } });
  await tg("setMyDescription", { description: "Asistente de North Valley: avisos, pendientes y chat del equipo conectados con la suite." });
  const me = await tg("getMe", {});
  return { webhook: !!w, bot: me?.username || null, tokenShape: /^\d{6,}:[\w-]{30,}$/.test(TOKEN), secretOk: /^[A-Za-z0-9_-]{1,256}$/.test(HOOK_SECRET) };
}

/* ---------------- entrada ---------------- */
async function internalKey() { const { data } = await sb.from("nv_private_cfg").select("v").eq("k", "tg_internal").maybeSingle(); return data?.v || ""; }
Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return new Response("ok");
    const body = await req.json().catch(() => ({}));
    if (HOOK_SECRET && req.headers.get("x-telegram-bot-api-secret-token") === HOOK_SECRET) {
      if (body.message) { const m = body.message; if (m.chat?.type === "private") await onPrivate(m); else await onGroupMessage(m); }
      else if (body.callback_query) await onCallback(body.callback_query);
      else if (body.message_reaction) await onReaction(body.message_reaction);
      else if (body.poll_answer) await onPollAnswer(body.poll_answer);
      return new Response("ok");
    }
    const key = req.headers.get("x-nv-key") || ""; if (!key || key !== await internalKey()) return new Response("forbidden", { status: 403 });
    if (body.type === "setup") return Response.json(await setup());
    if (body.type === "tick") { await tick(); return new Response("ok"); }
    if (body.type === "doc") {
      const { collection: col, id, old: o, new: n } = body;
      const fn: D = { issues: onIssue, contacts: onContact, links: onLink, events: onEvent, touches: onTouch, notifs: onNotif, chatnotes: onChatNote, chat: onChatCmt };
      if (fn[col]) await fn[col](o || null, n || null, id);
      return new Response("ok");
    }
    return new Response("?", { status: 400 });
  } catch (e) { console.error(e); return new Response("error", { status: 200 }); }
});
