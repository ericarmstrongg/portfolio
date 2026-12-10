import { verifyKey } from "./lib/miniappkey.js";
import * as realRoster from "./roster.js";
import { DENIED_HTML } from "./denied.js";
import { whereFrom, withTheme } from "./theme.js";
import { DETAIL_FIELDS, MAX_DETAIL, parseDetails, readDetails } from "./details.js";

const APP = "ss";
const COOKIE = "__Host-ms_ss";
const MAX_ABOUT = 4000;
const MAX_HINT = 2000;
const MAX_NOTE = 300;

const SEC = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
};

// Each page's theme-colour pair (the iOS status-bar tint): its light sky, then its night sky.
const PAGE_COLORS = { light: "#e3ecf6", dark: "#0a1422" };
const DENIED_COLORS = { light: "#dfe9f5", dark: "#0a1422" };

// A person who opened the page gets an explanation; a script calling the API gets a status. Neither says why.
const deniedPage = (where) =>
  new Response(withTheme(DENIED_HTML, where, DENIED_COLORS), { status: 403, headers: { ...SEC, "Content-Type": "text/html; charset=utf-8" } });
const denied = () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { ...SEC, "Content-Type": "application/json" } });
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...SEC, "Content-Type": "application/json" } });
const bad = () => json({ error: "bad request" }, 400);

function readCookie(req, name) {
  for (const part of (req.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/**
 * D1-backed store. Roster membership is never stored — `roster.js` is the only list of people.
 *
 * The store returns rows unfiltered; **who may see what is decided in the handler**, in one place, where the
 * tests can reach it. Two rules carry the whole page: an assignment is read by its giver only, and a hint is
 * read by everybody except its subject.
 */
export function d1Store(db) {
  return {
    async getAbout() {
      const { results } = await db.prepare("SELECT person_id, gift, book, details, updated_at FROM about").all();
      return Object.fromEntries(results.map((r) => [r.person_id, { gift: r.gift, book: r.book, details: readDetails(r.details), updated: r.updated_at }]));
    },
    /** `details` null means "not sent": the stored sizes are kept, so a page loaded before they existed can't wipe them. */
    async setAbout(id, gift, book, details, now) {
      const d = details === null ? null : JSON.stringify(details);
      await db
        .prepare("INSERT INTO about (person_id, gift, book, details, updated_at) VALUES (?1, ?2, ?3, COALESCE(?4, '{}'), ?5) ON CONFLICT(person_id) DO UPDATE SET gift = ?2, book = ?3, details = COALESCE(?4, details), updated_at = ?5")
        .bind(id, gift, book, d, now)
        .run();
    },
    async getAssignment(giver) {
      const { results } = await db.prepare("SELECT receiver_id, kind FROM assignments WHERE giver_id = ?1").bind(giver).all();
      return results.map((r) => ({ receiver: r.receiver_id, kind: r.kind }));
    },
    async getAllAssignments() {
      const { results } = await db.prepare("SELECT giver_id, receiver_id, kind FROM assignments").all();
      return results.map((r) => ({ giver: r.giver_id, receiver: r.receiver_id, kind: r.kind }));
    },
    async setAssignment(giver, rows, now) {
      // One batch is one transaction: the old assignment is never half-replaced.
      await db.batch([
        db.prepare("DELETE FROM assignments WHERE giver_id = ?1").bind(giver),
        ...rows.map((r) => db.prepare("INSERT INTO assignments (giver_id, receiver_id, kind, updated_at) VALUES (?1, ?2, ?3, ?4)").bind(giver, r.receiver, r.kind, now)),
      ]);
    },
    async getAllBought() {
      const { results } = await db.prepare("SELECT giver_id, receiver_id, kind, note FROM bought").all();
      return results.map((r) => ({ giver: r.giver_id, receiver: r.receiver_id, kind: r.kind, note: r.note || "" }));
    },
    /** `note` null means "not sent": a tick from a page that knows nothing of notes keeps the one already saved. */
    async setBought(giver, receiver, kind, on, now, note = null) {
      await (on
        ? db.prepare("INSERT INTO bought (giver_id, receiver_id, kind, updated_at, note) VALUES (?1, ?2, ?3, ?4, COALESCE(?5, '')) ON CONFLICT(giver_id, receiver_id, kind) DO UPDATE SET updated_at = ?4, note = COALESCE(?5, note)").bind(giver, receiver, kind, now, note)
        : db.prepare("DELETE FROM bought WHERE giver_id = ?1 AND receiver_id = ?2 AND kind = ?3").bind(giver, receiver, kind)
      ).run();
    },
    async getHints() {
      const { results } = await db.prepare("SELECT id, subject_id, author_id, text, updated_at FROM hints ORDER BY created_at, id").all();
      return results.map((r) => ({ id: r.id, subject: r.subject_id, author: r.author_id, text: r.text, updated: r.updated_at }));
    },
    async addHint(subject, author, text, now) {
      const r = await db.prepare("INSERT INTO hints (subject_id, author_id, text, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)").bind(subject, author, text, now).run();
      return r.meta.last_row_id;
    },
    async updateHint(id, author, text, now) {
      const r = await db.prepare("UPDATE hints SET text = ?3, updated_at = ?4 WHERE id = ?1 AND author_id = ?2").bind(id, author, text, now).run();
      return r.meta.changes;
    },
    async deleteHint(id, author) {
      // Replies go with their hint, in the same transaction — but only if it really was the author's to delete.
      const [, r] = await db.batch([
        db.prepare("DELETE FROM hint_replies WHERE hint_id = ?1 AND EXISTS (SELECT 1 FROM hints WHERE id = ?1 AND author_id = ?2)").bind(id, author),
        db.prepare("DELETE FROM hints WHERE id = ?1 AND author_id = ?2").bind(id, author),
      ]);
      return r.meta.changes;
    },
    async getReplies() {
      const { results } = await db.prepare("SELECT id, hint_id, author_id, text, updated_at FROM hint_replies ORDER BY created_at, id").all();
      return results.map((r) => ({ id: r.id, hint: r.hint_id, author: r.author_id, text: r.text, updated: r.updated_at }));
    },
    /** The hint's subject, or null if there's no such hint. */
    async hintSubject(id) {
      const r = await db.prepare("SELECT subject_id FROM hints WHERE id = ?1").bind(id).first();
      return r ? r.subject_id : null;
    },
    async addReply(hint, author, text, now) {
      const r = await db.prepare("INSERT INTO hint_replies (hint_id, author_id, text, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)").bind(hint, author, text, now).run();
      return r.meta.last_row_id;
    },
    async updateReply(id, author, text, now) {
      const r = await db.prepare("UPDATE hint_replies SET text = ?3, updated_at = ?4 WHERE id = ?1 AND author_id = ?2").bind(id, author, text, now).run();
      return r.meta.changes;
    },
    async deleteReply(id, author) {
      const r = await db.prepare("DELETE FROM hint_replies WHERE id = ?1 AND author_id = ?2").bind(id, author).run();
      return r.meta.changes;
    },
  };
}

async function readJSON(request) {
  try { return await request.json(); } catch { return null; }
}

export function createHandler({ roster = realRoster, now = () => Math.floor(Date.now() / 1000), store = (env) => d1Store(env.DB) } = {}) {
  const everyone = [...roster.ADULTS.map((a) => ({ ...a, kid: false })), ...roster.KIDS.map((k) => ({ ...k, kid: true }))];
  const person = (id) => everyone.find((p) => p.id === id);
  const isAdult = (id) => roster.ADULTS.some((a) => a.id === id);
  const maxGifts = roster.MAX_GIFTS ?? 6;
  const organizers = roster.ORGANIZERS ?? [];
  const couples = roster.BOOK_COUPLES ?? [];
  /** Who a book is for: a partner in a book couple is the couple, stored and compared by its first id. */
  const bookKey = (id) => couples.find((c) => c.includes(id))?.[0] ?? id;
  const bookPeople = (id) => couples.find((c) => c.includes(id)) ?? [id];
  /** Rows compared as the page means them: a book for either partner is the same book. */
  const norm = (r) => (r.kind === "book" ? { ...r, receiver: bookKey(r.receiver) } : r);
  const order = (id) => everyone.findIndex((p) => p.id === id);
  const byRoster = (a, b) => order(a) - order(b);

  /** Rows for one giver, in the shape the page reads. */
  const shape = (rows) => ({
    gifts: rows.filter((a) => a.kind === "gift").map((a) => a.receiver).sort(byRoster),
    book: rows.map(norm).find((a) => a.kind === "book")?.receiver ?? null,
  });

  /**
   * Validate an assignment *for a given giver* — the giver is whoever it's for, not whoever is saving it, so
   * an organizer setting Rob's can't hand Rob himself. Adults only, no repeats. Kids are nobody's assignment.
   */
  function parseAssignment(body, giver) {
    const gifts = body && body.gifts;
    const book = body ? body.book : undefined;
    if (!Array.isArray(gifts) || gifts.length > maxGifts || !(book === null || typeof book === "string")) return null;
    const ok = (id) => typeof id === "string" && id !== giver && isAdult(id);
    // A couple's book can't go to either of them: Laura can't be given the book she's half of.
    const bookOk = (id) => ok(id) && !bookPeople(id).includes(giver);
    if (!gifts.every(ok) || new Set(gifts).size !== gifts.length || (book !== null && !bookOk(book))) return null;
    return [...gifts.map((receiver) => ({ receiver, kind: "gift" })), ...(book ? [{ receiver: bookKey(book), kind: "book" }] : [])];
  }

  return async function fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/ss" && !url.pathname.startsWith("/ss/")) return env.ASSETS.fetch(request);

    const t = now();
    const verify = (k) => verifyKey(k, { secret: env.MINIAPP_KEY_SECRET, app: APP, now: t });
    // Where the visitor roughly is, for dark-after-sunset. Cloudflare's IP lookup; US Central when it has none.
    const where = whereFrom(request.cf);
    const refuse = url.pathname.startsWith("/ss/api/") ? denied : () => deniedPage(where);

    // 1. Exchange ?k= for a cookie, then drop it from the URL.
    if (url.searchParams.has("k")) {
      const k = url.searchParams.get("k");
      const claims = await verify(k);
      if (!claims || claims.trip !== roster.TRIP) return refuse();
      url.searchParams.delete("k");
      return new Response(null, {
        status: 302,
        headers: {
          ...SEC,
          Location: url.pathname + url.search,
          "Set-Cookie": `${COOKIE}=${k}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${claims.exp - t}`,
        },
      });
    }

    // 2. Everything else needs a valid cookie for a rostered adult.
    const claims = await verify(readCookie(request, COOKIE));
    if (!claims || claims.trip !== roster.TRIP) return refuse();
    const me = roster.ADULTS.find((a) => a.uid === claims.uid || a.altUids?.includes(claims.uid));
    if (!me) return refuse();

    if (!url.pathname.startsWith("/ss/api/")) {
      if (request.method !== "GET" && request.method !== "HEAD") return refuse();
      // The survey's questions and suggestions, as a module the page imports. Behind the same gate as the page.
      if (url.pathname === "/ss/survey.js") {
        return withSec(await env.ASSETS.fetch(new Request(new URL("/ss/survey.js", url), { method: "GET" })));
      }
      const page = await env.ASSETS.fetch(new Request(new URL("/ss/", url), { method: "GET" }));
      if (!page.ok) return withSec(page);
      // The page is never cached (SEC says no-store), so stamping this visitor's sky into it is safe.
      const res = withSec(new Response(withTheme(await page.text(), where, PAGE_COLORS), page));
      res.headers.delete("Content-Length");
      res.headers.delete("ETag");
      return res;
    }

    const db = store(env);
    const route = url.pathname.slice("/ss/api".length);

    if (request.method !== "GET") {
      // Cookie auth + state change: require JSON (forces a CORS preflight) and a same-origin Origin if present.
      const origin = request.headers.get("Origin");
      if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) return bad();
      if (origin && origin !== url.origin) return denied();
    }

    const isOrganizer = organizers.includes(me.id);
    const canEditAbout = (id) => id === me.id || roster.KIDS.some((k) => k.id === id && k.parents.includes(me.id));

    if (route === "/me" && request.method === "GET") {
      const [about, assignment, hints, all, boughtRows, replies] = await Promise.all([db.getAbout(), db.getAssignment(me.id), db.getHints(), db.getAllAssignments(), db.getAllBought(), db.getReplies()]);
      const bought = boughtRows.map(norm);
      const hasBought = (giver, receiver, kind) => bought.some((b) => b.giver === giver && b.receiver === receiver && b.kind === kind);
      // For each person you're buying for, whoever else is buying them the same kind of thing — and whether
      // they've got it. This is the only place one giver's assignment reaches another, and only for a person
      // both of them have: anybody you don't share stays as hidden as before.
      const mine = assignment.map(norm);
      const collaborators = mine.map((m) => ({
        person: m.receiver,
        kind: m.kind,
        givers: all.map(norm)
          .filter((r) => r.giver !== me.id && r.receiver === m.receiver && r.kind === m.kind)
          .sort((a, b) => byRoster(a.giver, b.giver))
          .map((r) => ({ name: person(r.giver)?.name ?? "Someone", bought: hasBought(r.giver, r.receiver, r.kind) })),
      })).filter((c) => c.givers.length);
      const aboutOf = (id) => about[id] || { gift: "", book: "", details: {}, updated: 0 };
      return json({
        // Server seconds, so the page can tell what changed since a visit without trusting the phone's clock.
        now: t,
        // The page draws its sizes form from this, so the two can't disagree about which fields exist.
        detailFields: DETAIL_FIELDS,
        detailMax: MAX_DETAIL,
        bookCouples: couples,
        me: { id: me.id, name: me.name, about: aboutOf(me.id) },
        isOrganizer: isOrganizer,
        // Only the caller's own rows. Anybody else's are reachable only through the organizer routes below.
        assignment: shape(assignment),
        // Your own ticks only, each with what you said you got.
        bought: bought.filter((b) => b.giver === me.id).map(({ receiver, kind, note }) => ({ person: receiver, kind, note })),
        collaborators,
        // Everybody but the caller. **Hints about the caller are never in this list** — the person they're
        // about is the one person who must not see them.
        people: everyone
          .filter((p) => p.id !== me.id)
          .map((p) => ({
            id: p.id,
            name: p.name,
            kid: p.kid,
            canEdit: canEditAbout(p.id),
            about: aboutOf(p.id),
            hints: hints
              .filter((h) => h.subject === p.id)
              .map((h) => ({
                id: h.id, author: person(h.author)?.name ?? "Someone", mine: h.author === me.id, text: h.text, updated: h.updated,
                // A reply is as hidden as its hint: this list never reaches the hint's subject.
                replies: replies.filter((r) => r.hint === h.id)
                  .map((r) => ({ id: r.id, author: person(r.author)?.name ?? "Someone", mine: r.author === me.id, text: r.text, updated: r.updated })),
              })),
            // What's already been got for them, so nobody doubles up. **No giver** — a name here would tell
            // everybody who has whom. Never about you: a gift for you is skipped above (you aren't in `people`),
            // and a book is skipped when it's your couple's.
            gotten: bought
              .filter((b) => b.note && (b.kind === "gift" ? b.receiver === p.id : !p.kid && b.receiver === bookKey(p.id) && !bookPeople(p.id).includes(me.id)))
              .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "gift" ? -1 : 1))
              .map((b) => ({ kind: b.kind, note: b.note, mine: b.giver === me.id })),
          })),
      });
    }

    if (route === "/about" && request.method === "PUT") {
      const body = await readJSON(request);
      const { person: target, gift, book } = body || {};
      if (typeof target !== "string" || typeof gift !== "string" || typeof book !== "string") return bad();
      if (gift.length > MAX_ABOUT || book.length > MAX_ABOUT) return bad();
      // Optional, so an older copy of the page that knows nothing of sizes saves its notes and leaves them alone.
      const details = body.details === undefined ? null : parseDetails(body.details);
      if (body.details !== undefined && !details) return bad();
      if (!canEditAbout(target)) return denied();
      await db.setAbout(target, gift, book, details, t);
      return json({ ok: true });
    }

    if (route === "/assignment" && request.method === "PUT") {
      const rows = parseAssignment(await readJSON(request), me.id);
      if (!rows) return bad();
      await db.setAssignment(me.id, rows, t);
      return json({ ok: true });
    }

    // ── Organizer: every assignment, readable and settable. Nothing else — no hints, no extra about. ──
    if (route === "/assignments" && request.method === "GET") {
      if (!isOrganizer) return denied();
      const all = await db.getAllAssignments();
      return json({
        givers: roster.ADULTS.map((a) => ({ id: a.id, name: a.name, ...shape(all.filter((r) => r.giver === a.id)) })),
      });
    }

    const giverRoute = route.match(/^\/assignments\/([a-z0-9-]{1,40})$/);
    if (giverRoute && request.method === "PUT") {
      if (!isOrganizer) return denied();
      const giver = giverRoute[1];
      if (!isAdult(giver)) return bad();
      const rows = parseAssignment(await readJSON(request), giver);
      if (!rows) return bad();
      await db.setAssignment(giver, rows, t);
      return json({ ok: true });
    }

    if (route === "/bought" && request.method === "PUT") {
      const body = await readJSON(request);
      const { person: target, kind, bought: on, note } = body || {};
      if (typeof target !== "string" || typeof on !== "boolean" || (kind !== "gift" && kind !== "book")) return bad();
      if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE)) return bad();
      // Anybody but yourself — an assignment, a kid you picked something up for anyway. A book is adults only,
      // and is the couple's book when there is one.
      const p = person(target);
      if (!p || p.id === me.id || (kind === "book" && (p.kid || bookPeople(p.id).includes(me.id)))) return bad();
      await db.setBought(me.id, kind === "book" ? bookKey(p.id) : p.id, kind, on, t, note === undefined ? null : note.trim());
      return json({ ok: true });
    }

    if (route === "/hints" && request.method === "POST") {
      const body = await readJSON(request);
      const { subject, text } = body || {};
      if (typeof subject !== "string" || typeof text !== "string" || !text.trim() || text.length > MAX_HINT) return bad();
      // Not about yourself: a hint you can write but never read back is a trap.
      if (subject === me.id || !person(subject)) return bad();
      const id = await db.addHint(subject, me.id, text.trim(), t);
      return json({ ok: true, id });
    }

    const hintRoute = route.match(/^\/hints\/(\d{1,12})$/);
    if (hintRoute && (request.method === "PUT" || request.method === "DELETE")) {
      const id = Number(hintRoute[1]);
      if (request.method === "DELETE") {
        // Author only. The same "not found" whether it doesn't exist or isn't yours.
        return (await db.deleteHint(id, me.id)) ? json({ ok: true }) : json({ error: "not found" }, 404);
      }
      const body = await readJSON(request);
      const text = body && body.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_HINT) return bad();
      return (await db.updateHint(id, me.id, text.trim(), t)) ? json({ ok: true }) : json({ error: "not found" }, 404);
    }

    const replyTo = route.match(/^\/hints\/(\d{1,12})\/replies$/);
    if (replyTo && request.method === "POST") {
      const body = await readJSON(request);
      const text = body && body.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_HINT) return bad();
      const hint = Number(replyTo[1]);
      // The subject can't see the hint, so for them it doesn't exist — the same 404 as a hint that never did.
      const subject = await db.hintSubject(hint);
      if (!subject || subject === me.id) return json({ error: "not found" }, 404);
      const id = await db.addReply(hint, me.id, text.trim(), t);
      return json({ ok: true, id });
    }

    const replyRoute = route.match(/^\/replies\/(\d{1,12})$/);
    if (replyRoute && (request.method === "PUT" || request.method === "DELETE")) {
      const id = Number(replyRoute[1]);
      if (request.method === "DELETE") return (await db.deleteReply(id, me.id)) ? json({ ok: true }) : json({ error: "not found" }, 404);
      const body = await readJSON(request);
      const text = body && body.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_HINT) return bad();
      return (await db.updateReply(id, me.id, text.trim(), t)) ? json({ ok: true }) : json({ error: "not found" }, 404);
    }

    return json({ error: "not found" }, 404);
  };
}

function withSec(res) {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SEC)) h.set(k, v);
  return new Response(res.body, { status: res.status, headers: h });
}

const handler = createHandler();
export default { fetch: handler };
