import { DurableObject } from "cloudflare:workers";
import { data } from "./dist/generated.js";
import { b64u } from "./crypto.js";
import manrope from "./offset/Manrope-latin.woff2";
import { mcp } from "./mcp.js";
import {Participants, point} from './participants.js';
import {reviewerTools} from './review-id.js';
export { EncryptedRoom, CloudControl } from './cloud-do.js';

const ok = (condition, message) => {
  if (!condition) throw Error(message);
};
function text(s, max = 5000) {
  ok(typeof s === "string" && s.trim() && s.length <= max, `Expected text (1–${max} characters)`);
  return s.trim();
}
function documents(input, previous = []) {
  ok(Array.isArray(input) && input.length > 0 && input.length <= 16, "Provide 1–16 files");
  const map = new Map(previous.map((d) => [d.path, d]));
  const seen = new Set();
  for (const file of input) {
    const path = text(file.path, 128);
    ok(!seen.has(path),'Use unique document names');
    seen.add(path);
    if(file.url!==undefined){
      ok(file.content===undefined,'Provide a URL or content, not both');
      // A root-relative homepage follows the review across private origins.
      if(file.url==='/'){map.set(path,{path,url:'/'});continue}
      const url=new URL(text(file.url,4096));
      ok(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password,'Use an HTTP(S) URL without credentials');
      map.set(path,{path,url:url.href});
    }else{
      ok(/\.(md|txt|html)$/i.test(path)&&typeof file.content==='string','Provide .md, .txt or .html content, or a URL');
      map.set(path,{path,content:file.content});
    }
  }
  const result = [...map.values()];
  ok(
    result.length <= 16 && new TextEncoder().encode(JSON.stringify(result)).length < 450000,
    "Session limit: 16 documents, 450 KB total",
  );
  return result;
}

export class Session extends DurableObject {
  members = new Participants(this,this.ctx.storage.kv);
  // A cursor is a transient position, never a durable event or a model input.
  peers = new Map();
  broadcast(data, except) {
    const json = JSON.stringify(data);
    for (const ws of this.peers.keys()) {
      if (ws !== except) try { ws.send(json) } catch { this.peers.delete(ws) }
    }
  }
  fetch(req) {
    const meta=this.ctx.storage.kv.get('meta');
    if (!meta || meta.closed || this.peers.size >= 32) return new Response(null,{status:403});
    const [client,ws]=Object.values(new WebSocketPair());
    ws.accept();
    const id=crypto.randomUUID(), peer={id};
    this.peers.set(ws,peer);
    const leave=()=>{if(this.peers.delete(ws)){this.broadcast({type:'leave',id});this.members.notify()}};
    ws.addEventListener('close',leave);
    ws.addEventListener('error',leave);
    let last=0;
    ws.addEventListener('message',({data})=>{
      try {
        if(typeof data!=='string'||data.length>1024) throw Error();
        const msg=JSON.parse(data);
        if(msg.type==='join'){
          if(this.ctx.storage.kv.get('meta').closed)throw Error();
          const person=this.members.identify({name:msg.name,clientId:msg.clientId,action:'join'});
          peer.name=person.name;peer.participant=person.id;
          ws.send(JSON.stringify({type:'roster',id,people:[...this.peers.values()].filter(p=>p.name)}));
          this.broadcast({type:'join',...peer},ws);
          this.members.notify();
        }else if(msg.type==='move' && peer.name && Date.now()-last>=30){
          last=Date.now();
          const {path,version,x,y,block}=msg;
          if(typeof path!=='string'||path.length>128||!Number.isInteger(version))return;
          const visible=Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&x<=1&&y>=0&&y<=1;
          this.broadcast({type:'move',id,path,version,block:Number.isInteger(block)?block:-1,x:visible?x:null,y:visible?y:null},ws);
        }
      }catch{ws.close(1008,'Invalid presence');leave()}
    });
    return new Response(null,{status:101,webSocket:client});
  }
  listeners = new Set();
  // All mutations run synchronously. A new immutable snapshot and its event commit together.
  save(meta, event, docs, votes) {
    const id = ++meta.cursor;
    this.ctx.storage.transactionSync(() => {
      const kv = this.ctx.storage.kv;
      if (votes) kv.put('votes:'+meta.revision,votes);
      if (docs) kv.put("v" + meta.revision, docs);
      kv.put("meta", meta);
      kv.put("e" + id, { id, at: Date.now(), revision: meta.revision, ...event });
    });
    for (const done of this.listeners) done();
    this.broadcast({type:'changed',cursor:id});
  }
  async run(op, args) {
    try {
      return await this.action(op, args);
    } catch (e) {
      return { error: e.message };
    }
  }
  async action(op, a) {
    const kv = this.ctx.storage.kv;
    let m = kv.get("meta");
    if (op === "create") {
      ok(!m, "Already created");
      const docs = documents(a.documents);
      m = {
        key: crypto.randomUUID(),
        title: text(a.title, 100),
        cursor: 0,
        revision: 1,
        closed: false,
      };
      this.save(m, { kind: "created", by: "Agent" }, docs);
      return { key: m.key, revision: 1, cursor: 1 };
    }
    ok(m, "Unknown review");
    const human = op === "feedback" || op === "view" || op === "check";
    const reviewing = reviewerTools.includes(op);
    if (!human && !reviewing) ok(a.key === m.key, "Invalid agent key");
    if(op==='review_participate'||(op==='feedback'&&a.action)){
      ok(!m.closed,'Review is closed');
      ok(['join','leave','approve','withdraw','move'].includes(a.action),'Unknown participant action');
      const vote=['approve','withdraw'].includes(a.action);
      if(vote||a.action==='move')ok(a.base===m.revision,'Read the latest revision first');
      const person=this.members.identify(a,reviewing,a.action!=='leave');
      if(vote)this.members.vote(m,person,reviewing,a.action==='approve');
      if(a.action==='move'){
        ok(reviewing && kv.get('v'+m.revision).some(d=>d.path===a.path),'Unknown cursor target');
        ok(!a.pin?.selector,'Use viewport coordinates for live cursors');
        const {x,y}=point(a.pin);
        this.broadcast({type:'move',id:person.id,name:person.name,path:a.path,version:m.revision,block:-1,x,y});
      }
      return {person,cursor:m.cursor,...this.members.snapshot(m)};
    }
    if (op === 'review_read') op='read';
    if (op === 'review_wait') op='wait';
    if (op === 'review_comment') {
      op='feedback';
      a.kind ??= a.replyTo ? 'reply' : 'comment';
      ok(['comment','question','edit','reply','response'].includes(a.kind),'Invalid reviewer action');
      if(a.kind==='reply')ok(a.replyTo!=null,'Reply requires a parent event');
    }
    if (op === "check") return { cursor: m.cursor,rosterVersion:this.members.epoch };
    if (["wait", "read", "view"].includes(op)) {
      const after = a.after ?? 0;
      ok(Number.isInteger(after) && after >= 0 && after <= m.cursor, "Invalid cursor");
      if (op === "wait" && after === m.cursor && !m.closed) {
        const seconds = a.seconds ?? 20;
        ok(Number.isInteger(seconds) && seconds >= 0 && seconds <= 25, "Use 0–25 seconds");
        if (seconds)
          await new Promise((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              this.listeners.delete(finish);
              resolve();
            };
            const timer = setTimeout(finish, 1000 * seconds);
            this.listeners.add(finish);
          });
        m = kv.get("meta");
      }
      const { key, ...info } = m;
      const end = human ? m.cursor : Math.min(after + 50, m.cursor);
      const events = [];
      for (let i = after + 1; i <= end; i++) events.push(kv.get("e" + i));
      const version = a.version ?? m.revision;
      ok(Number.isInteger(version) && version >= 1 && version <= m.revision, "Unknown revision");
      const docs = op === "wait" ? undefined : kv.get("v" + version);
      return { ...info, version, cursor: end, more: end < m.cursor, documents: docs, events, ...this.members.snapshot(m) };
    }
    ok(!m.closed, "Review is closed");
    const event = { by: "Agent" };
    if (reviewing) event.role='reviewer-agent';
    if (a.replyTo != null) {
      const parent = Number.isInteger(a.replyTo) && kv.get("e" + a.replyTo);
      ok(parent && parent.kind !== "created", "Unknown thread");
      event.replyTo = a.replyTo;
    }
    let docs;
    if (op === "respond") {
      event.kind = "reply";
      event.message = text(a.message);
      if (a.documents) {
        ok(a.base === m.revision, "Revision changed. Read before editing.");
        docs = documents(a.documents, kv.get("v" + m.revision));
        event.paths = a.documents.map((d) => d.path);
        event.kind = "revision";
        m.revision++;
      }
    } else if (op === "close") {
      m.closed = true;
      event.kind = "closed";
      event.message = a.message ? text(a.message) : "Review closed.";
    } else if (op === "feedback") {
      ok(a.base === m.revision, "The document changed. Review the latest version before sending.");
      ok(
        ["comment", "question", "edit", "response", "reply"].includes(a.kind),
        "Invalid feedback type",
      );
      const doc = kv.get("v" + m.revision).find((d) => d.path === a.path);
      ok(doc, "Unknown document");
      event.kind = a.kind;
      event.path = doc.path;
      if (a.quote) event.quote = text(a.quote, 1000);
      if(a.pin!==undefined){
        ok(doc.url||/\.html$/i.test(doc.path),'Pins require an HTML or URL target');
        event.pin=point(a.pin);
      }
      if (a.kind === "response") {
        ok(
          !doc.url && /\.html$/i.test(doc.path) &&
            a.payload &&
            typeof a.payload === "object" &&
            JSON.stringify(a.payload).length <= 8000,
          "Invalid submission",
        );
        event.payload = a.payload;
      } else event.message = text(a.message);
      const person=this.members.identify(a,reviewing);
      event.by=person.name;event.participant=person.id;
    } else throw Error("Unknown action");
    this.save(m, event, docs);
    if(m.closed){this.members.notify();for(const ws of this.peers.keys())ws.close(1000,'Closed')}
    return { cursor: m.cursor, revision: m.revision, closed: m.closed };
  }
}

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const reject = (status, error) => Response.json({ error }, { headers, status });

async function boundedJSON(req, max) {
  if (!req.body || Number(req.headers.get("Content-Length")) > max) throw new RangeError();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  for await (const chunk of req.body) {
    max -= chunk.byteLength;
    if (max < 0) throw new RangeError();
    text += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

// Use a dedicated stable secret, independent of provider/admin credential rotation.
async function principal(secret, tier, subject) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const accountHash = b64u(await crypto.subtle.sign("HMAC", key, enc.encode(`${tier}:${subject}`)));
  return { tier, accountHash };
}

function accountReady(secret) {
  return typeof secret === "string" && secret.trim().length >= 32;
}

function turnstileReady(env) {
  return accountReady(env.ACCOUNT_HASH_SECRET) &&
    [env.CF_TURNSTILE_SITE_KEY, env.CF_TURNSTILE_SECRET].every(
      value => typeof value === "string" && value.trim().length > 0);
}

async function issueKey(req, env, controlCall) {
  const unavailable = () => reject(503, "Verification unavailable");
  const denied = () => reject(403, "Verification failed");
  const secret = env.ACCOUNT_HASH_SECRET;
  if (!accountReady(secret)) return unavailable();
  const body = await boundedJSON(req, 4096).catch(() => null);
  if (!body || Object.keys(body).length !== 1) return denied();
  try {
    let owner;
    const options = { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000) };
    if (typeof body.githubToken === "string" && body.githubToken.startsWith("gho_")) {
      // Check against our OAuth App, not /user (which accepts unrelated apps and PATs).
      const id = env.GITHUB_CLIENT_ID;
      if (!id || !env.GITHUB_CLIENT_SECRET) return unavailable();
      const response = await fetch(`https://api.github.com/applications/${encodeURIComponent(id)}/token`, {
        ...options,
        headers: {
          Authorization: "Basic " + btoa(`${id}:${env.GITHUB_CLIENT_SECRET}`),
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "Durable-Plans",
        },
        body: JSON.stringify({ access_token: body.githubToken }),
      });
      if (!response.ok) return denied();
      const { app, user } = await response.json();
      if (app?.client_id !== id || !Number.isSafeInteger(user?.id) || user.id <= 0) return denied();
      owner = await principal(secret, "github", user.id);
    } else {
      const ip = req.headers.get("CF-Connecting-IP");
      if (!turnstileReady(env) || !ip) return unavailable();
      const token = body.botToken;
      if (typeof token !== "string" || !token || token.length > 2048) return denied();
      const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        ...options,
        body: new URLSearchParams({ secret: env.CF_TURNSTILE_SECRET, response: token, remoteip: ip }),
      });
      if (!response.ok) return denied();
      const result = await response.json();
      if (result.success !== true || result.hostname !== new URL(req.url).hostname) return denied();
      owner = await principal(secret, "anonymous", ip);
    }
    const r = await controlCall("issueKey", owner);
    return Response.json(r.body, { headers, status: r.status });
  } catch {
    return unavailable();
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url),
      origin = req.headers.get("Origin");
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      return new Response("Local only", { status: 403 });
    // The opaque sandbox can read only these public bytes. URL.search loses a bare '?'.
    if (req.method === "GET" && req.url === url.origin + "/Manrope-latin.woff2" &&
        !req.headers.has("Upgrade") && (origin === null || origin === url.origin || origin === "null"))
      return new Response(manrope, {headers:{...headers,'Content-Type':'font/woff2','Access-Control-Allow-Origin':'*'}});
    if (origin !== null && origin !== url.origin && !(url.pathname==='/review.js' && req.method==='GET'))
      return new Response("Local only", { status: 403 });
    const call = (id, op, args) => {
      if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid session");
      return (env.SESSIONS ?? ctx.exports.Session).getByName(id).run(op, args);
    };
    const roomCall = (id, op, args) => {
      if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid room");
      return (env.ROOMS ?? ctx.exports.EncryptedRoom).getByName(id).run(op, args);
    };
    const controlCall = (op, args) =>
      (env.CONTROL ?? ctx.exports.CloudControl).getByName("global").run(op, args);
    const bearerKey = () => {
      const auth = req.headers.get("Authorization") || "";
      return auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    };
    if (url.pathname === "/api/challenge" && req.method === "GET") {
      if (!turnstileReady(env))
        return reject(503, "Verification unavailable");
      return Response.json({ mode: "turnstile", siteKey: env.CF_TURNSTILE_SITE_KEY }, { headers });
    }
    if (url.pathname === "/api/keys" && req.method === "POST") return issueKey(req, env, controlCall);
    if (url.pathname === "/api/report" && req.method === "POST") {
      const body = (await boundedJSON(req, 4096).catch(() => null)) ?? {};
      const r = await controlCall("report", body);
      return Response.json(r.body, { headers, status: r.status });
    }
    if (url.pathname === "/api/admin/pause" && req.method === "POST") {
      const secret = env.ADMIN_SECRET;
      if (!secret || req.headers.get("X-Admin-Secret") !== secret) return Response.json({ error: "Forbidden" }, { headers, status: 403 });
      const body = (await boundedJSON(req, 4096).catch(() => null)) ?? {};
      if (body.scope === "room") {
        if (typeof body.target !== "string" || !/^[a-f0-9-]{36}$/.test(body.target) ||
            (body.delete !== true && typeof body.paused !== "boolean")) return reject(400, "Invalid room action");
        const r = await roomCall(body.target, "admin", { action: body.delete === true ? "delete" : body.paused ? "pause" : "unpause" });
        return Response.json(r.body, { headers, status: r.status });
      }
      const r = await controlCall("pause", body);
      return Response.json(r.body, { headers, status: r.status });
    }
    const ematch = url.pathname.match(/^\/e\/([0-9a-f-]{36})(?:\/(create|view|check|wait|envelope|live))?$/);
    if (ematch) {
      const [, eid, eop] = ematch;
      if (eop === "live") {
        if (req.method !== "GET" || req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
          return new Response(null, { status: 403 });
        return (env.ROOMS ?? ctx.exports.EncryptedRoom).getByName(eid).fetch(req);
      }
      if (!eop) {
        if (req.method !== "GET") return new Response(null, { status: 405 });
        return new Response(data.page, {
          headers: {
            ...headers,
            "Content-Type": "text/html;charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src http: https: about:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
          },
        });
      }
      const isPost = eop === "create" || eop === "envelope";
      if (req.method !== (isPost ? "POST" : "GET")) return new Response(null, { status: 405 });
      const apiKey = bearerKey();
      let owner;
      if (eop === "create" || apiKey) {
        const authCheck = await controlCall("checkKey", { key: apiKey, create: eop === "create" });
        if (authCheck.status !== 200) return Response.json(authCheck.body, { headers, status: authCheck.status });
        owner = authCheck.body;
      }
      try {
        const readToken = req.headers.get("X-Read-Token") || "";
        const body = isPost ? await boundedJSON(req, 2 * 1024 * 1024 + 4096) : null;
        const args = isPost
          ? { envelope: body.envelope, pkAuthor: body.pkAuthor, readTokenHash: body.readTokenHash, owner, room: eid, readToken }
          : {
              readToken,
              version: url.searchParams.has("version") ? Number(url.searchParams.get("version")) : undefined,
              after: url.searchParams.has("after") ? Number(url.searchParams.get("after")) : undefined,
              seconds: url.searchParams.has("seconds") ? Number(url.searchParams.get("seconds")) : undefined,
            };
        const r = await roomCall(eid, eop, args);
        return Response.json(r.body, { headers, status: r.status });
      } catch (e) {
        if (e instanceof RangeError) return reject(413, "Request too large");
        return reject(400, "Could not process request");
      }
    }
    if (
      req.method === "POST" &&
      (!req.headers.get("content-type")?.startsWith("application/json") ||
        Number(req.headers.get("content-length")) > 700000)
    )
      return new Response("Expected JSON under 700 KB", { status: 400 });
    if (url.pathname === "/mcp") return mcp(req, call, url.origin);
    if(url.pathname==='/review.js' && req.method==='GET')return new Response(data.bridge,{headers:{...headers,'Content-Type':'application/javascript;charset=utf-8','Access-Control-Allow-Origin':'*'}});
    if(url.pathname==='/' && req.method==='GET')return new Response(data.home,{headers:{...headers,'Content-Type':'text/html;charset=utf-8','Content-Security-Policy':"default-src 'none'; connect-src 'self'; font-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"}});
    const match = url.pathname.match(/^\/r\/([0-9a-f-]{36})(?:\/(view|check|feedback|live))?$/);
    if (!match)
      return new Response("Durable Pair · Run npm run demo for a review link. MCP: /mcp", {
        status: url.pathname === "/" ? 200 : 404,
      });
    const [, id, op] = match;
    if(op==='live') {
      if(req.method!=='GET'||origin!==url.origin||req.headers.get('Upgrade')?.toLowerCase()!=='websocket')return new Response(null,{status:403});
      return (env.SESSIONS ?? ctx.exports.Session).getByName(id).fetch(req);
    }
    if (req.method !== (op === "feedback" ? "POST" : "GET"))
      return new Response(null, { status: 405 });
    if (!op)
      return new Response(data.page, {
        headers: {
          ...headers,
          "Content-Type": "text/html;charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src http: https: about:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      });
    try {
      const args =
        op === "feedback"
          ? await req.json()
          : url.searchParams.has("version")
            ? { version: Number(url.searchParams.get("version")) }
            : {};
      const result = await call(id, op, args);
      return Response.json(result, { headers, status: result.error ? 400 : 200 });
    } catch {
      return Response.json({ error: "Could not process request" }, { status: 400 });
    }
  },
};
