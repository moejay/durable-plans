const $=selector=>document.querySelector(selector);
const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n};
const words=s=>s.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').replace(/^./,c=>c.toUpperCase());
const answer=v=>v==null||v===''?'Not answered':typeof v==='boolean'?(v?'Yes':'No'):String(v);
function values(v,depth=0){
  if(!v||typeof v!=='object')return node('span',answer(v));
  if(depth>7)return node('span','See full answer in JSON');
  if(!Object.keys(v).length)return node('span',Array.isArray(v)?'None selected':'No answers','small');
  if(Array.isArray(v)){
    const list=node('div');
    for(const item of v){
      if(item&&typeof item==='object')list.append(values(item,depth+1));
      else list.append(node('span',typeof item==='string'&&/^[a-z]+([-_][a-z]+)+$/.test(item)?words(item):answer(item),'option'));
    }
    return list;
  }
  const list=node('dl');
  for(const [key,value] of Object.entries(v)){
    const field=node('dd');field.append(values(value,depth+1));list.append(node('dt',words(key)),field);
  }
  return list;
}
export function answers(payload){
  const box=node('div',null,'answers'),details=node('details');
  details.append(node('summary','View JSON'),node('pre',JSON.stringify(payload,null,2)));
  box.append(values(payload),details);return box;
}
export function pinLabel(p){
  if(p.selector)return `${p.x==null?'Element':p.w?'Area':'Pin'} · ${p.selector.split(' > ').slice(-2).join(' › ').replaceAll(/:nth-of-type\((\d+)\)/g,' $1')}`;
  const pct=n=>Math.round(n*100)+'%';
  return `${p.w?'Area':'Pin'} · ${pct(p.x)}, ${pct(p.y)}${p.w?' · '+pct(p.w)+' × '+pct(p.h):''}${p.viewportWidth?' · '+p.viewportWidth+' × '+p.viewportHeight:''}`;
}
const bar=$('#frameBar'),paper=$('#paper'),help=$('#frameHelp');
let pins,active=false,chosen,events=[],pending,readonly=false,ready=false,begin,place,focusThread;
let channel, picking=false, boxes=new Map(), hover, watched=[], jump, locate=0;
const pick=$('#pickElement'),connect=$('#connectSite');
connect.onclick=()=>{
  $('#snippet').textContent=`<script defer src="${location.origin}/review.js"></script>`;
  $('#copyBridge').textContent='Copy script tag';$('#bridgeInfo').showModal();
};
$('#closeBridge').onclick=()=>$('#bridgeInfo').close();
$('#copyBridge').onclick=async()=>{
  const code=$('#snippet');let ok=false;
  try{await navigator.clipboard.writeText(code.textContent);ok=true}catch{
    const range=document.createRange();range.selectNodeContents(code);getSelection().removeAllRanges();getSelection().addRange(range);
    try{ok=document.execCommand('copy')}catch{}
  }
  $('#copyBridge').textContent=ok?'Copied ✓':'Select and copy';
};
function detach(){channel?.close();channel=null;watching='';watched=[];picking=false;hover=null;boxes.clear();locate++}
function validBox(r){return r&&[r.x,r.y,r.w,r.h].every(n=>Number.isFinite(n)&&Math.abs(n)<1e7)&&r.w>0&&r.h>0}
function picked(pin){mode(false);pending=pin;place({pin})}
window.addEventListener('message',e=>{
  if(!pins||!ready||e.source!==paper.querySelector('iframe')?.contentWindow||e.data?.type!=='dp.elements.v1'||!e.ports[0])return;
  detach();const port=channel=e.ports[0];
  port.onmessage=({data:m})=>{
    if(port!==channel||!m)return;
    if(m.type==='layout'&&m.serial===serial&&Array.isArray(m.boxes)){
      boxes=new Map(watched.map((s,i)=>[s,validBox(m.boxes[i])?m.boxes[i]:null]));
      hover=picking&&validBox(m.hover)?m.hover:null;drawMarks();
      if(chosen&&watched.length&&!boxes.get(watched[0]))help.textContent='Element not found in this preview';
    }
    if(m.type==='missing'){help.textContent='Element not found. Try another target.';return}
    if(m.type==='cancel'||m.type==='disconnect'){if(m.type==='disconnect')detach();mode(false);return}
    if(readonly||document.querySelector('dialog[open]'))return;
    if(m.type==='selected'&&picking&&typeof m.selector==='string'&&m.selector.length<=1024)picked({selector:m.selector});
    if(m.type==='located'&&active&&m.request===locate&&typeof m.pin?.selector==='string'){
      const {selector,x,y,w,h}=m.pin;
      if(selector.length<=1024&&[x,y,w??0,h??0].every(n=>Number.isFinite(n)&&n>=0&&n<=1))picked({selector,x,y,w,h});
    }
  };
  redraw();
});
let watching='',serial=0;
function watch(){
  if(!channel)return;
  const selectors=[...new Set([...events.filter(e=>active||picking||chosen===e.id).map(e=>e.pin?.selector),pending?.selector].filter(Boolean))];
  const key=JSON.stringify([selectors,picking]);
  if(key===watching&&!jump)return;
  watched=selectors;watching=key;channel.postMessage({type:'watch',selectors,picking,reveal:jump,serial:++serial});jump=null;
}
function highlight(r,cls){const box=node('span',null,cls);Object.assign(box.style,{left:r.x+'px',top:r.y+'px',width:r.w+'px',height:r.h+'px'});pins.append(box)}
function mark(pin,id,by){
  if(pin.selector){
    const r=boxes.get(pin.selector);if(!r)return;
    const whole=pin.x==null;
    const x=r.x+(pin.x||0)*r.w,y=r.y+(pin.y||0)*r.h;
    const w=whole?r.w:(pin.w||0)*r.w,h=whole?r.h:(pin.h||0)*r.h;
    if(x+w<0||y+h<0||x>=pins.clientWidth||y>=pins.clientHeight)return;
    if(w&&h)highlight({x,y,w,h},whole?'elementBox':'area');
    const btn=node('button',id||'+','point'+(id?'':' draft'));
    btn.style.left=Math.max(16,Math.min(pins.clientWidth-16,x))+'px';btn.style.top=Math.max(27,Math.min(pins.clientHeight-6,y))+'px';
    btn.title=(by?by+' · ':'')+pinLabel(pin);btn.onclick=()=>{if(id)focusThread(id)};pins.append(btn);return;
  }
  const pos={left:pin.x*100+'%',top:pin.y*100+'%'};
  if(pin.w){const area=node('span',null,'area');Object.assign(area.style,pos,{width:pin.w*100+'%',height:pin.h*100+'%'});pins.append(area)}
  const btn=node('button',id||'+','point'+(id?'':' draft'));
  btn.style.left=`clamp(16px,${pos.left},100% - 16px)`;btn.style.top=`clamp(27px,${pos.top},100% - 6px)`;
  btn.title=(by?by+' · ':'')+pinLabel(pin);btn.onclick=()=>{if(id)focusThread(id)};
  pins.append(btn);
}
function drawMarks(){
  pins.replaceChildren();pins.classList.toggle('active',active&&ready&&!readonly);
  for(const e of events)if(e.pin&&(active||picking||chosen===e.id))mark(e.pin,e.id,e.by);
  if(pending)mark(pending);
  if(hover&&picking)highlight(hover,'elementBox inspecting');
}
function redraw(){
  if(!pins)return;
  if(readonly)picking=false;
  watch();drawMarks();
  pick.hidden=!channel;pick.disabled=readonly;connect.hidden=!!channel||$('#outside').hidden;
  pick.setAttribute('aria-pressed',String(picking));
  $('#pinMode').setAttribute('aria-pressed',String(active));$('#browse').setAttribute('aria-pressed',String(!active&&!picking));
  $('#fileNote').disabled=readonly;
  $('#pinMode').disabled=!ready||(!events.some(e=>e.pin)&&readonly);
  help.textContent=picking?'Click an element · Esc to cancel':active?(readonly?'Saved pins':'Click to pin or drag a box'):chosen&&!channel?'Viewport marker · scroll position may differ':ready?(channel?'Elements connected':'Viewport pins only'):'Load the site to pin';
  if(!$('#outside').hidden)$('#tip').textContent=channel?'Select an element to follow it as you scroll. Click its comment to jump back.':'Viewport pins only. Choose Enable elements for a sandbox you control.';
}
export function syncPins(list,readOnly,draft){events=list;readonly=readOnly;pending=draft;redraw()}
export function draftPin(pin){pending=pin;redraw()}
export function revealPin(id){chosen=id;active=picking=false;hover=null;jump=events.find(e=>e.id===id)?.pin?.selector;redraw()}
function mode(value,select=false){active=value;picking=select;chosen=null;begin=null;jump=null;hover=null;locate++;redraw()}
pick.onclick=()=>mode(false,!picking);
$('#browse').onclick=()=>mode(false);$('#pinMode').onclick=()=>mode(true);
window.addEventListener('keydown',e=>{if(e.key==='Escape'&&pins)mode(false)});
function xy(e){const r=pins.getBoundingClientRect(),clamp=n=>Math.max(0,Math.min(1,n));return {x:clamp((e.clientX-r.x)/r.width),y:clamp((e.clientY-r.y)/r.height),viewportWidth:Math.round(r.width),viewportHeight:Math.round(r.height)}}
function rect(e){const end=xy(e),w=Math.abs(end.x-begin.x),h=Math.abs(end.y-begin.y);if(w*end.viewportWidth<5||h*end.viewportHeight<5)return {...begin};return {...begin,x:Math.min(begin.x,end.x),y:Math.min(begin.y,end.y),w,h}}
export function toolbar(file,setAnchor,goTo,comment){
  detach();active=ready=false;chosen=begin=jump=undefined;events=[];pins=null;
  bar.hidden=!file;paper.classList.toggle('frame',!!file);if(!file)return;
  place=setAnchor;focusThread=goTo;
  $('#fileNote').onclick=comment;
  const outside=$('#outside');outside.hidden=!file.url;outside.href=file.url||'';
  pins=node('div');pins.id='pins';
  pins.onpointerdown=e=>{if(!active||readonly||e.button!==0||e.target!==pins)return;begin=xy(e);pins.setPointerCapture(e.pointerId)};
  pins.onpointermove=e=>{if(begin){pending=rect(e);redraw()}};
  pins.onpointerup=e=>{if(!begin)return;const pin=rect(e);begin=null;
    if(channel){pending=null;channel.postMessage({type:'locate',pin,request:++locate});return}
    picked(pin);
  };
  pins.onpointercancel=()=>{begin=null;pending=null;redraw()};
  redraw();
}
export function mountFrame(file,frame){
  const attach=()=>{paper.replaceChildren(frame,pins);ready=true;redraw()};
  if(!file.url){attach();return}
  const info=node('div',null,'loadSite'),load=node('button','Load preview','primary');
  const target=new URL(file.url,location.origin);
  // Only our own exact home URL can load automatically. Keep the sandbox intact.
  if(target.href===location.origin+'/'){
    frame.referrerPolicy='no-referrer';frame.src=target.href;attach();return;
  }
  info.append(node('h2','Live web preview'),node('strong',target.origin),node('p','Loading connects your browser to this site. Only load previews you trust. If the site blocks embedding, open it separately and leave feedback here.'),load);
  paper.replaceChildren(info);
  if(location.protocol==='https:'&&target.protocol==='http:'&&!['localhost','127.0.0.1'].includes(target.hostname)){
    load.disabled=true;load.textContent='HTTP preview · use Open ↗';return;
  }
  load.onclick=()=>{frame.referrerPolicy='no-referrer';frame.src=file.url;attach()};
}
