import {roll} from './names.js';
import {isEncrypted, e2eePresence, markOnline} from './e2ee-client.js';
const $ = selector => document.querySelector(selector);
const key='dp-client:'+location.pathname;
let nonce=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
try{nonce=localStorage.getItem(key)||nonce;localStorage.setItem(key,nonce)}catch{}
export const clientId=nonce;
let participants=[], selfId, revision=1, closed=false, readOnly=true, participate, e2eeMode=null;
const paper = $('#paper'), layer = $('#pointers'), dialog = $('#identity');
const profile = $('#profile'), field = $('#displayName'), others = new Map();
const palette = ['#6a4cb2','#147386','#ad4b1f','#a23869','#3962b3','#08735a','#805512'];
function color(name) {
  let hash = 0;
  for(const ch of name) hash = (hash*31 + ch.codePointAt(0)) >>> 0;
  return palette[hash % palette.length];
}
export function avatar(name,person,ghost=false) {
  const node = document.createElement('span');
  node.className = 'avatar'; node.title = name;
  node.classList.toggle('checked',!!person?.approved);
  node.classList.toggle('ghost',!!person && ghost && !person.online);
  node.setAttribute('aria-label',name+(person?.approved?' · Approved':'')+(ghost&&!person?.online?' · Offline':''));
  node.style.setProperty('--person', color(name));
  node.textContent = Array.from(name)[0]?.toUpperCase();
  return node;
}
function valid(name) {
  return name && name.length <= 30 && !/[\p{Cc}\p{Cf}]/u.test(name) && !/^(agent|system|you)$/i.test(name);
}
let name = '', socket, timer, retry=1000, getView, changed;
try {
  const saved = decodeURIComponent(document.cookie.split('; ').find(x=>x.startsWith('dp_reviewer='))?.slice('dp_reviewer='.length) || '');
  if(valid(saved)) name = saved;
} catch {}
export const reviewer = () => name;
function promptName() {
  $('#intro').textContent = name ? 'Your display name' : 'Join the review';
  $('#joinButton').textContent = name ? 'Save name' : 'Join review';
  $('#dismissName').hidden = !name;
  field.value = name || roll();field.setCustomValidity('');dialog.showModal();field.select();
}
$('#reroll').onclick=()=>{field.value=roll(field.value);field.setCustomValidity('');field.select()};
profile.onclick = promptName;
$('#dismissName').onclick = () => dialog.close();
dialog.oncancel = e => {if(!name)e.preventDefault()};
field.oninput = () => field.setCustomValidity('');
$('#join').onsubmit = async e => {
  e.preventDefault();
  const value = field.value.trim().normalize('NFC').replace(/\s+/gu,' ');
  if(!valid(value)) {
    field.setCustomValidity('Choose a name other than Agent, System or You.');field.reportValidity();return;
  }
  await join(value);
};
async function join(value){
  $('#joinButton').disabled=true;
  try{
    const data=await participate({name:value,clientId,action:'join'});
    selfId=data.person.id; name=data.person.name;participants=data.participants;
  }catch(err){if(!dialog.open)promptName();field.setCustomValidity(err.message);field.reportValidity();return}
  finally{$('#joinButton').disabled=false}
  try{document.cookie = `dp_reviewer=${encodeURIComponent(name)}; Path=/r/; Max-Age=31536000; SameSite=Lax${location.protocol==='https:'?'; Secure':''}`}catch{}
  dialog.close();drawPeople();
  if(socket?.readyState===1)sendPresence({type:'join',name,clientId});else connect();
}
export function roster(data){
  if(!data.participants)return;
  participants=data.participants;revision=data.approvals.revision;
  if('closed' in data){closed=data.closed;readOnly=closed||data.version!==revision||data.role==='reader'}
  drawPeople();
}
function drawPeople() {
  const mine=participants.find(p=>p.id===selfId);
  if(mine){
    name=mine.name;
    const label=document.createElement('span');label.textContent=name;
    profile.replaceChildren(avatar(name,mine),label);profile.title=`${name} · Edit name`;
  }
  profile.hidden=closed||!mine;
  const sorted=participants.slice().sort((a,b)=>Number(b.online)-Number(a.online));
  const peers=sorted.filter(p=>p.id!==selfId||closed);
  const limit=innerWidth<=365?1:innerWidth<=740?2:4;
  const nodes=peers.slice(0,peers.length>limit?limit-1:limit).map(p=>avatar(p.name,p,true));
  if(peers.length>limit){const more=document.createElement('span');more.className='avatar more';more.textContent='+'+(peers.length-nodes.length);nodes.unshift(more)}
  $('#peers').replaceChildren(...nodes);
  const approved=sorted.filter(p=>p.approved).map(p=>p.name);
  $('#status').textContent=`${closed?'Closed':'Open'} · ${approved.length}/${participants.length}`;
  $('#rosterBtn').setAttribute('aria-label',`${closed?'Closed':'Open'} · ${approved.length} of ${participants.length} participants approved revision ${revision}`);
  $('#approvedNames').textContent=`Approved v${revision}: ${approved.join(', ')||'No one yet'}`;
  $('#memberRows').replaceChildren(...sorted.map(p=>{
    const row=document.createElement('div');row.className='member';const s=document.createElement('small');s.textContent=p.online?'Here':'Offline';
    row.append(avatar(p.name,p,true),p.name+(p.agent?' · AI':'')+(p.id===selfId?' (you)':'')+(p.approved?' ✓':''),s);return row;
  }));
  const btn=$('#approve');btn.disabled=!mine||readOnly;btn.hidden=closed;
  btn.setAttribute('aria-pressed',String(!!mine?.approved));btn.textContent=mine?.approved?'✓ Approved':'Approve';
  btn.title=readOnly?'Read the latest revision to approve':mine?.approved?'Withdraw approval':`Approve the whole review · v${revision}`;
}
window.addEventListener('resize',drawPeople);
$('#rosterBtn').onclick=()=>$('#participantList').focus();
$('#participantList').onkeydown=e=>{if(e.key==='Escape')e.currentTarget.blur()};
function add(person) {
  remove(person.id);
  const node=document.createElement('div');node.className='pointer';node.hidden=true;
  node.style.setProperty('--person',color(person.name));
  node.innerHTML='<svg width="22" height="25" viewBox="0 0 22 25"><path stroke-linejoin="round" d="M1 1L20 14L11 15L6 23Z"/></svg><span></span>';
  node.lastElementChild.textContent=person.name;layer.append(node);
  others.set(person.id,{node,name:person.name});
}
function remove(id) {
  const peer=others.get(id); if(!peer)return;
  clearTimeout(peer.expire);peer.node.remove();others.delete(id);
}
function clearPeers(){for(const id of others.keys())remove(id);drawPeople()}
function target(block) {return $('article')?.children[block] || $('article') || $('iframe') || paper}
function draw(peer){
  const m=peer.point, view=getView();
  if(!m||!view||m.path!==view.path||m.version!==view.version||m.x==null){peer.node.hidden=true;return}
  const bounds=paper.getBoundingClientRect(),rect=target(m.block).getBoundingClientRect();
  const x=rect.left+m.x*rect.width-bounds.left, y=rect.top+m.y*rect.height-bounds.top;
  peer.node.hidden=x<0||y<0||x>bounds.width||y>bounds.height;
  peer.node.classList.toggle('flip',x>bounds.width-150);
  peer.node.style.transform=`translate(${x}px, ${y}px)`;
}
export function reposition(){
  const r=paper.getBoundingClientRect();
  Object.assign(layer.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
  for(const peer of others.values())draw(peer);
}
function send(data){if(socket?.readyState===1&&socket.bufferedAmount<16000)socket.send(JSON.stringify(data))}
async function sendPresence(data){
  if(!isEncrypted)return send(data);
  if(!e2eeMode||socket?.readyState!==1)return;
  const enc=await e2eeMode.encrypt(data);
  send({type:'enc',...enc});
}
let nextMove, scheduled;
function queue(point){
  const view=getView?.();if(!view||!others.size)return;
  nextMove={type:'move',path:view.path,version:view.version,...point};
  if(!scheduled) scheduled=setTimeout(()=>{sendPresence(nextMove);scheduled=null},55);
}
function move(e){
  const a=$('article');let block=-1;
  if(a){let item=e.target;while(item&&item!==a&&item.parentElement!==a)item=item.parentElement;
    if(item&&item!==a)block=Array.prototype.indexOf.call(a.children,item)}
  const r=target(block).getBoundingClientRect();
  queue({block,x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height});
}
function connect(){
  clearTimeout(timer);
  if(!name||!getView?.()||getView().closed||socket?.readyState<2)return;
  const url=new URL(location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.pathname+='/live';url.search='';url.hash='';
  const ws=socket=new WebSocket(url);
  ws.onopen=async()=>{
    if(isEncrypted){
      e2eeMode=await e2eePresence();
      send({type:'auth',rt:e2eeMode.readToken,grantId:e2eeMode.grantId});
    }else send({type:'join',name,clientId});
  };
  ws.onmessage=async e=>{
    const m=JSON.parse(e.data);
    if(m.type==='ready'&&isEncrypted){
      retry=1000;$('#people').classList.add('connected');
      await sendPresence({type:'join',name,clientId});
      drawPeople();
    }else if(m.type==='enc'&&isEncrypted&&e2eeMode){
      try{
        const p=await e2eeMode.decrypt(m);
        if(p.type==='join'){add({id:m.id,name:p.name});markOnline(p.clientId,p.name,true);drawPeople()}
        else if(p.type==='move'){
          if(!others.has(m.id)&&p.name)add({id:m.id,name:p.name});
          const peer=others.get(m.id);if(!peer)return;
          peer.point=p;draw(peer);clearTimeout(peer.expire);
          peer.expire=setTimeout(()=>{peer.point=null;peer.node.hidden=true},8000);
        }
      }catch{}
    }else if(m.type==='roster'){
      retry=1000;clearPeers();for(const p of m.people)if(p.id!==m.id)add(p);
      $('#people').classList.add('connected');drawPeople();
    }else if(m.type==='join'){add(m);drawPeople()}
    else if(m.type==='leave'){remove(m.id);drawPeople()}
    else if(m.type==='participants')roster(m);
    else if(m.type==='changed')changed(m.cursor);
    else if(m.type==='move'){
      if(!others.has(m.id)&&m.name)add(m);
      const peer=others.get(m.id);if(!peer)return;
      peer.point=m;draw(peer);clearTimeout(peer.expire);
      peer.expire=setTimeout(()=>{peer.point=null;peer.node.hidden=true},8000);
    }
  };
  ws.onclose=()=>{
    if(socket!==ws)return;
    $('#people').classList.remove('connected');clearPeers();
    timer=setTimeout(connect,retry);retry=Math.min(12000,retry*2);
  };
}
export function startPresence(view,onChange,post){
  getView=view;changed=onChange;participate=post;
  if(closed)return;
  if(isEncrypted && readOnly){
    e2eePresence().then(mode=>{
      e2eeMode=mode;
      const url=new URL(location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.pathname+='/live';url.search='';url.hash='';
      const ws=socket=new WebSocket(url);
      ws.onopen=()=>send({type:'auth',rt:mode.readToken});
      ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==='changed')changed(m.cursor)};
    }).catch(()=>{});
    return;
  }
  if(name)join(name);else promptName();
  paper.addEventListener('pointermove',move);
  paper.addEventListener('pointerleave',()=>queue({}));
  paper.addEventListener('scroll',reposition,{passive:true});
  new ResizeObserver(reposition).observe(paper);
  window.addEventListener('pagehide',()=>socket?.close());
  window.addEventListener('pageshow',connect);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)queue({});else connect()});
  window.addEventListener('message',e=>{
    if(e.source!==$('iframe')?.contentWindow||e.data?.type!=='review.pointer')return;
    const {x,y}=e.data;if(Number.isFinite(x)&&Number.isFinite(y))queue({block:-1,x,y});
  });
}
