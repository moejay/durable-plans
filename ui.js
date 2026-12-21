import { marked } from "marked";
import DOMPurify from "dompurify";
import {startPresence, reviewer, avatar, reposition, clientId, roster} from './presence.js';
import {answers,pinLabel,toolbar,mountFrame,syncPins,draftPin,revealPin} from './annotations.js';
import {isEncrypted, e2eeApi, e2eeShareLink} from './e2ee-client.js';
const $ = (s) => document.querySelector(s),
  paper = $("#paper"),
  side = $("aside"),
  feed = $("#feed"),
  input = $("#message"),
  kind = $("#kind"),
  dialog = $("dialog");
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
let state,
  path,
  anchor = {},
  pending,
  busy = false,
  toastTimer,
  seq = 0,
  selected,
  frame;
const types = {
  edit: "Edit request",
  question: "Question",
  comment: "Comment",
  revision: "Revision",
  response: "Answers",
  reply: "Reply",
  closed: "Closed",
};
function toast(message) {
  const n = $("#toast");
  n.textContent = message;
  n.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (n.hidden = true), 3800);
}
async function api(endpoint, body) {
  if (isEncrypted) return e2eeApi(endpoint, body);
  const res = await fetch(
    location.pathname + "/" + endpoint,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const result = await res.json();
  if (!res.ok) throw Error(result.error);
  return result;
}
const narrow = matchMedia('(max-width:920px)'), toggle = $('#toggle');
const scope = $('#scope'), sharing = $('#sharing'), link = $('#reviewLink');
function setPanel(open) {
  $('.workspace').classList.toggle('folded', !open);
  side.inert = !open;
  $('main').inert = open && narrow.matches;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.title = open ? 'Hide feedback' : 'Show feedback';
  toggle.setAttribute('aria-label', toggle.title);
  $('#annotate').hidden = true;
}
function show() { setPanel(true) }
toggle.onclick = () => setPanel(side.inert);
setPanel(!narrow.matches);
narrow.addEventListener('change', () => setPanel(!narrow.matches));
document.addEventListener('keydown', e => {
  if(e.key==='Escape' && !document.querySelector('dialog[open]') && !side.inert &&
      (narrow.matches || side.contains(document.activeElement))) {
    setPanel(false);toggle.focus();
  }
});
scope.onchange = () => { renderFeed(); feed.scrollTop=0 };
$('#share').onclick = () => {
  link.value = isEncrypted ? e2eeShareLink(false) : location.origin + location.pathname;
  const audience = isEncrypted
    ? `End-to-end encrypted (${state?.role || 'reader'} link). The decryption key stays in the #fragment and is never sent to the server.`
    : ['localhost','127.0.0.1'].includes(location.hostname)
      ? 'This link works only on this computer. Open the LAN or Tailscale page to share with others.'
      : `Anyone on ${location.hostname.endsWith('.ts.net')?'this tailnet':'this local network'} with this link can see all files, revisions, feedback and answers.`;
  $('#shareAudience').textContent = audience;
  $('#copyStatus').textContent = '';
  sharing.showModal();link.select();
};
$('#closeShare').onclick = () => sharing.close();
$('#copyLink').onclick = async () => {
  let copied = false;
  try {
    if(navigator.clipboard?.writeText) { await navigator.clipboard.writeText(link.value); copied=true }
  } catch {}
  if(!copied) {
    link.focus();link.select();
    try { copied=document.execCommand('copy') } catch {}
  }
  if(copied){sharing.close();toast('Review link copied')}
  else $('#copyStatus').textContent = 'Select and copy the link above.';
};
function setAnchor(obj = {}) {
  anchor = obj;
  draftPin(anchor.pin);
  $("#anchor").hidden = !anchor.quote && !anchor.replyTo && !anchor.pin;
  $("#anchor span").textContent = anchor.quote || (anchor.pin?pinLabel(anchor.pin):`Reply to #${anchor.replyTo}`);
  if (!$("#anchor").hidden) {
    show();
    input.focus();
  }
}
$("#anchor button").onclick = () => setAnchor();
function switchDoc(next) {
  if (next !== path && input.value.trim() && !confirm("Discard your unsent note and switch files?"))
    return false;
  input.value = "";
  setAnchor();
  path = next;
  renderDoc();
  renderFeed();
  return true;
}
function renderDoc() {
  const nav = $("nav");
  nav.replaceChildren();
  frame = null;
  for (const d of state.documents) {
    const b = el("button", d.path);
    b.prepend(el("span", d.url?'↗':/\.html$/i.test(d.path) ? "</>" : "≡"));
    b.setAttribute("aria-current", String(d.path === path));
    b.onclick = () => {
      if (d.path !== path) switchDoc(d.path);
    };
    nav.append(b);
  }
  $("nav [aria-current=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const file = state.documents.find((d) => d.path === path);
  const html = !!file.url || /\.html$/i.test(path);
  toolbar(html?file:null,setAnchor,id=>{
    show();const item=feed.querySelector(`[data-event="${id}"]`);if(!item)return;
    item.scrollIntoView({block:'nearest'});item.classList.add('flash');setTimeout(()=>item.classList.remove('flash'),2200);
  },()=>{setAnchor();show();input.focus()});
  paper.replaceChildren();
  paper.scrollTop = 0;
  $("#annotate").hidden = true;
  if (html) {
    frame = el("iframe");
    frame.title = path;
    frame.sandbox = "allow-scripts";
    if(!file.url){frame.srcdoc =
      `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none' "><script>window.review=Object.freeze({submit:payload=>parent.postMessage({type:'review.submit',payload},'*')})</script>` +
      `<script data-review-origin="${location.origin}">${__DP_BRIDGE__}</script>` + file.content;
    frame.srcdoc = frame.srcdoc.replace('</script>', `;addEventListener('pointermove',e=>parent.postMessage({type:'review.pointer',x:e.clientX/innerWidth,y:e.clientY/innerHeight},'*'));function quote(){const s=getSelection(),q=s.toString().trim().slice(0,1001),r=s.rangeCount?s.getRangeAt(0).getBoundingClientRect():null;parent.postMessage({type:'review.selection',q,x:r?r.x+r.width/2:0,y:r?r.y:0},'*')}document.addEventListener('selectionchange',quote);addEventListener('scroll',quote,true);</script>`);
    }
    mountFrame(file,frame);
  } else {
    const article = el("article");
    if (/\.md$/i.test(path)) {
      article.innerHTML = DOMPurify.sanitize(marked.parse(file.content), {
        ALLOWED_TAGS: [
          "h1",
          "h2",
          "h3",
          "h4",
          "h5",
          "strong",
          "b",
          "i",
          "em",
          "p",
          "br",
          "ul",
          "ol",
          "li",
          "code",
          "pre",
          "blockquote",
          "a",
          "hr",
          "s",
          "del",
          "table",
          "tr",
          "th",
          "td",
          "thead",
          "tbody",
          "details",
          "summary",
        ],
        ALLOWED_ATTR: ["href"],
      });
      for (const a of article.querySelectorAll("a")) {
        if (!/^https?:/i.test(a.getAttribute("href"))) a.removeAttribute("href");
        a.target = "_blank";
        a.rel = "noreferrer";
      }
    } else {
      article.style.whiteSpace = "pre-wrap";
      article.textContent = file.content;
    }
    paper.append(article);
  }
  $("#tip").textContent = file.url?'If embedding is blocked, use Open ↗.':html
    ? "Select text or pin a comment. Answers are shared only after confirmation."
    : "Select text to annotate, or leave feedback on the whole file.";
  reposition();
}
function findQuote(q) {
  const a = $("article");
  if (!a || !q) return;
  const walk = document.createTreeWalker(a, NodeFilter.SHOW_TEXT),
    nodes = [];
  let str = "",
    n;
  while ((n = walk.nextNode())) {
    nodes.push([n, str.length]);
    str += n.data;
  }
  const i = str.indexOf(q);
  if (i < 0 || str.indexOf(q, i + 1) >= 0) return;
  const r = new Range();
  for (const [node, pos] of nodes) {
    if (i >= pos && i < pos + node.length) r.setStart(node, i - pos);
    if (i + q.length > pos && i + q.length <= pos + node.length) r.setEnd(node, i + q.length - pos);
  }
  return r;
}
function renderFeed() {
  const previous = feed.scrollTop,
    atEnd = feed.scrollHeight - previous - feed.clientHeight < 34;
  feed.replaceChildren();
  scope.options[0].textContent = `This revision · v${state.version}`;
  const events = state.events.filter(e => !['created','approve','withdraw'].includes(e.kind) &&
    (scope.value==='all' || e.revision===state.version));
  syncPins(events.filter(e=>e.path===path&&e.revision===state.version),state.closed||state.version!==state.revision,anchor.pin);
  const shown = new Set(events.map(e=>e.id));
  $("#count").textContent = events.length;
  $('#badge').textContent = events.length || '';
  if (!events.length)
    feed.innerHTML = `<div id="empty"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 4V6q0-2 1-2Z"/><path d="M8 9h9m-9 4h6"/></svg><b>Start a conversation</b>Select a passage to mark it up, ask a question or request a change.</div>`;
  const groups = new Map();
  for (const e of events) {
    let box = groups.get(e.replyTo);
    const child = !!box;
    if (!child) {
      box = el("div", null, "thread");
      feed.append(box);
    }
    groups.set(e.id, box);
    const item = el("div", null, child ? "child" : ""),
      head = el("div", null, "row");
    item.dataset.event = e.id;
    const by = e.by === 'You' ? 'Original reviewer' : e.by;
    if(by !== 'Agent')head.append(avatar(by,state.participants.find(p=>p.id===e.participant)));
    head.append(
      el("strong", e.role==='reviewer-agent' ? `${by} · AI reviewer` : by),
      el("span", types[e.kind], "tag"),
      el("span", null, "spacer"),
      el(
        "span",
        new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        "small",
      ),
    );
    item.append(
      head,
      el(
        "div",
        [`#${e.id}`, e.path || e.paths?.join(", "), "v" + e.revision].filter(Boolean).join(" · "),
        "meta",
      ),
    );
    if (e.replyTo && !shown.has(e.replyTo)) {
      const context = el('button',`View earlier thread · #${e.replyTo}`,'link');
      context.onclick = () => {
        scope.value='all';renderFeed();
        feed.querySelector(`[data-event="${e.replyTo}"]`)?.scrollIntoView({block:'nearest'});
      };
      item.append(context);
    }
    if (e.quote) {
      const q = el("button", e.quote, "quote");
      q.onclick = () => {
        if (e.revision !== state.version)
          return toast(`Select v${e.revision} to see the original passage.`);
        if (path !== e.path && !switchDoc(e.path)) return;
        const r = findQuote(e.quote);
        if (!r) return toast("See the quoted text in this thread.");
        if(narrow.matches)setPanel(false);
        paper.scrollBy({
          top: r.getBoundingClientRect().top - paper.getBoundingClientRect().top - 70,
          behavior: "smooth",
        });
      };
      item.append(q);
    }
    if(e.pin){
      const b=el('button',pinLabel(e.pin),'pinlink');
      b.onclick=()=>{
        if(e.revision!==state.version)return toast(`Open v${e.revision} to see this annotation.`);
        if(e.path!==path&&!switchDoc(e.path))return;
        if(narrow.matches)setPanel(false);revealPin(e.id);
      };item.append(b);
    }
    if (e.payload) item.append(answers(e.payload));
    else item.append(el("p", e.message));
    if (!state.closed && state.version === state.revision && state.role !== 'reader') {
      const b = el("button", "Reply", "link");
      b.onclick = () => {
        if (e.path && e.path !== path && !switchDoc(e.path)) return;
        setAnchor({ replyTo: e.id });
      };
      item.append(b);
    }
    box.append(item);
  }
  feed.scrollTop = atEnd ? feed.scrollHeight : previous;
  if (CSS.highlights) {
    const ranges = events
      .filter((e) => e.quote && e.path === path && e.revision === state.version)
      .map((e) => findQuote(e.quote))
      .filter(Boolean);
    CSS.highlights.set("notes", new Highlight(...ranges));
  }
}
async function load(version) {
  const ticket = ++seq;
  try {
    const next = await api("view" + (version ? "?version=" + version : ""));
    if (ticket !== seq) return;
    const changed = next.version !== state?.version;
    const position = paper.scrollTop;
    const sameFile = state && JSON.stringify(state.documents.find(d=>d.path===path)) === JSON.stringify(next.documents.find(d=>d.path===path));
    if (state && changed) {
      setAnchor();
      dialog.close();
      toast(
        next.version === next.revision
          ? "Showing latest revision · v" + next.version
          : "Viewing v" + next.version + " · read only",
      );
    }
    state = next;
    document.title = state.title + " · Durable Plans";
    $("#title").textContent = state.title;
    roster(state);
    const sel = $("#version");
    sel.replaceChildren();
    for (let i = state.revision; i > 0; i--)
      sel.add(
        new Option(
          "v" + i + (i === state.revision ? " · Latest" : ""),
          i,
          false,
          i === state.version,
        ),
      );
    const readerLink = state.e2ee && state.role === 'reader';
    const readOnly = state.closed || state.version !== state.revision || readerLink;
    const older = state.version !== state.revision;
    if (readOnly) $("#annotate").hidden = true;
    $("#updates").hidden = !older;
    $("#tip").hidden = older;
    $("#updates span").textContent = older ? `v${state.revision} available · Reading v${state.version}` : '';
    $(".compose").hidden = readOnly && !input.value;
    $("#send").disabled = readOnly || busy;
    $("#closed").hidden = !readOnly;
    $("#closed").textContent = readerLink
      ? "Read-only encrypted link · you can view everything, but commenting and approving require a contributor link."
      : state.closed
        ? "This review is closed."
        : "Earlier revision · Return to latest to comment.";
    if (state.e2ee) {
      $("#hint").textContent = "End-to-end encrypted in your browser before leaving this device.";
    }
    if (!state.documents.some((d) => d.path === path)) path = state.documents[0].path;
    if (changed) {
      if (!sameFile || !frame) renderDoc();
      paper.scrollTop = position;
    }
    renderFeed();
  } catch (e) {
    $('#rosterBtn').setAttribute('aria-label','Disconnected');$("#status").textContent = "Offline";
    toast(e.message);
  }
}
$("#version").onchange = (e) => load(+e.target.value);
$("#latest").onclick = () => load();
function selection() {
  const s = getSelection(),
    b = $("#annotate");
  b.hidden = true;
  if (
    !state ||
    state.closed ||
    state.version !== state.revision ||
    !s.rangeCount ||
    !$("article")?.contains(s.getRangeAt(0).commonAncestorContainer) ||
    !s.toString().trim()
  )
    return;
  selected = s.toString().trim();
  const bounds = paper.getBoundingClientRect();
  const lines = [...s.getRangeAt(0).getClientRects()].filter(r =>
    r.width && r.bottom > bounds.top && r.top < bounds.bottom);
  if (!lines.length) return;
  const first = lines[0], last = lines.at(-1);
  const above = first.top > bounds.top + 50 || last.bottom + 50 > bounds.bottom;
  const line = above ? first : last;
  const center = (line.left + line.right) / 2;
  b.style.left = Math.max(74, Math.min(bounds.right - 74, center)) + 'px';
  b.style.top = Math.max(44, Math.min(innerHeight - 46, above ? first.top - 48 : last.bottom + 8)) + 'px';
  b.hidden = false;
}
const bubble = $('#annotate');
bubble.onpointerdown = e => e.preventDefault();
let selectionTimer;
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer);
  if (getSelection().isCollapsed) bubble.hidden = true;
  else selectionTimer = setTimeout(selection, 120);
});
paper.onmouseup = selection;
paper.onkeyup = e => { if (e.key !== 'Escape') selection() };
paper.onscroll = () => { clearTimeout(selectionTimer); bubble.hidden = true };
window.addEventListener('resize', () => bubble.hidden = true);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !bubble.hidden) {
    clearTimeout(selectionTimer); bubble.hidden = true;
  }
  if (e.key === 'Tab' && !e.shiftKey && !bubble.hidden && document.activeElement !== bubble) {
    e.preventDefault(); bubble.focus({preventScroll:true});
  }
});
$("#annotate").onclick = () => {
  if (selected.length > 1000) return toast("Select up to 1,000 characters.");
  setAnchor({ quote: selected });
  getSelection().removeAllRanges();
};
kind.onchange = () =>
  (input.placeholder = {
    comment: "Leave a note on this document…",
    edit: "What would you like changed?",
    question: "What would you like to know?",
  }[kind.value]);
async function send(fields) {
  if (busy) return;
  if (state.closed || state.version !== state.revision || state.role === 'reader') return toast('Read only · check the latest revision.');
  busy = true;
  $("#send").disabled = $("#confirm").disabled = true;
  try {
    await api("feedback", { path, base: state.version, name:reviewer(), clientId, ...fields });
    if (fields.kind !== "response") {
      input.value = "";
      setAnchor();
    } else dialog.close();
    await load(state.version);
    feed.scrollTop = feed.scrollHeight;
    toast("Shared with reviewers and the agent");
  } catch (e) {
    dialog.close();
    toast(e.message);
  } finally {
    busy = false;
    $("#send").disabled = state.closed || state.version !== state.revision;
    $("#confirm").disabled = false;
  }
}
$("form").onsubmit = (e) => {
  e.preventDefault();
  if (input.value.trim())
    send({
      ...anchor,
      kind: anchor.replyTo && kind.value === "comment" ? "reply" : kind.value,
      message: input.value.trim(),
    });
};
input.onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("form").requestSubmit();
};
$('#approve').onclick=async()=>{
  if(!state||state.closed||state.version!==state.revision)return;
  const btn=$('#approve'),action=btn.getAttribute('aria-pressed')==='true'?'withdraw':'approve';
  btn.disabled=true;
  try{await api('feedback',{action,base:state.version,clientId,name:reviewer()});await load(state.version);toast(action==='approve'?'Revision approved':'Approval withdrawn')}
  catch(err){toast(err.message);roster(state)}
};
window.addEventListener("message", (e) => {
  if(!frame || e.source!==frame.contentWindow || !frame.hasAttribute('srcdoc') || document.querySelector('dialog[open]'))return;
  if(e.data?.type==='review.selection'){
    const {q,x,y}=e.data;const r=frame.getBoundingClientRect();
    bubble.hidden=true;
    if(state.closed||state.version!==state.revision||typeof q!=='string'||!q.trim()||!Number.isFinite(x)||!Number.isFinite(y)||y<0||y>r.height)return;
    selected=q;bubble.style.left=Math.max(74,Math.min(r.right-74,r.left+x))+'px';bubble.style.top=Math.max(r.top+6,r.top+y-46)+'px';bubble.hidden=false;return;
  }
  if (e.data?.type !== "review.submit" || dialog.open)
    return;
  if (state.closed || state.version !== state.revision) return toast("Read only");
  try {
    const value = JSON.stringify(e.data.payload);
    if (!value || value.length > 8000 || !e.data.payload || typeof e.data.payload !== "object")
      throw Error();
    pending = JSON.parse(value);
    $('#summary').replaceChildren(answers(pending));
    dialog.showModal();
  } catch {
    toast("Invalid or oversized response.");
  }
});
$("#cancel").onclick = () => dialog.close();
$("#confirm").onclick = () => send({ kind: "response", payload: pending });
async function poll() {
  try {
    if (!document.hidden && !busy && !state?.closed) {
      const n = await api("check");
      if (n.cursor !== state?.cursor || n.rosterVersion!==state?.rosterVersion || $("#status").textContent === "Offline")
        await load(state?.version);
    }
  } catch {
    $('#rosterBtn').setAttribute('aria-label','Disconnected');$("#status").textContent = "Offline";
  } finally {
    setTimeout(poll, 1800);
  }
}
load().then(() => {
  startPresence(() => state && {path,version:state.version,closed:state.closed}, cursor => {
    if (!busy && state && cursor > state.cursor) load(state.version);
  },fields=>api('feedback',fields));
  setTimeout(poll, 1800);
});
