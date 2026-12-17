// Standalone, optional script for preview builds. Never connects to an API.
(() => {
  if (parent === window) return;
  const script = document.currentScript;
  const host = script?.dataset.reviewOrigin || (script?.src ? new URL(script.src).origin : location.origin);
  if (!/^https?:\/\//.test(host)) return;
  const {port1:port,port2} = new MessageChannel();
  // Transfer the channel only to the Durable Plans origin serving the script.
  parent.postMessage({type:'dp.elements.v1'},host,[port2]);
  const send = message => port.postMessage(message);
  let picking=false, targets=[], hover, raf, last, watched=[],serial=0;
  function selector(el){
    const path=[];
    for(let n=el;n && n!==document.documentElement;n=n.parentElement){
      if(/^[a-zA-Z_][\w-]{0,95}$/.test(n.id) && document.querySelectorAll('#'+n.id).length===1){path.unshift('#'+n.id);break}
      if(n===document.body){path.unshift('body');break}
      let index=1;
      for(let p=n.previousElementSibling;p;p=p.previousElementSibling)if(p.localName===n.localName)index++;
      path.unshift(n.localName+':nth-of-type('+index+')');
    }
    return path.join(' > ');
  }
  function find(s){
    if(typeof s!=='string'||s.length>1024||!s.split(/\s*>\s*/).every(t=>/^(?:[#.][a-zA-Z_][\w-]*|[\w-]+(?::nth-of-type\([1-9]\d{0,5}\))?)$/.test(t)))return null;
    try{const list=document.querySelectorAll(s);return list.length===1?list[0]:null}catch{return null}
  }
  function box(el){
    if(!el?.isConnected || !el.getClientRects().length)return null;
    const r=el.getBoundingClientRect();
    return {x:r.left,y:r.top,w:r.width,h:r.height};
  }
  function layout(){
    raf=null;
    const boxes=watched.map(box);
    const packet={type:'layout',boxes,hover:picking?box(hover):null,serial};
    const snapshot=JSON.stringify(packet);if(snapshot!==last){last=snapshot;send(packet)}
  }
  function schedule(){if(!raf)raf=requestAnimationFrame(layout)}
  const resize=new ResizeObserver(schedule);
  function resolve(){
    resize.disconnect();watched=targets.map(find);
    for(const el of watched)if(el)resize.observe(el);
    if(document.body)resize.observe(document.body);
    schedule();
  }
  new MutationObserver(()=>{if(targets.length)resolve()}).observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['id','class','style','hidden']});
  addEventListener('scroll',schedule,true);addEventListener('resize',schedule);
  addEventListener('transitionend',schedule,true);addEventListener('animationend',schedule,true);
  function target(e){return e.target.closest('button,a,input,select,textarea,label,[role=button],h1,h2,h3,h4,h5,h6')||e.target}
  addEventListener('pointermove',e=>{if(picking){hover=target(e);schedule()}},true);
  addEventListener('pointerout',e=>{if(picking&&!e.relatedTarget){hover=null;schedule()}},true);
  for(const type of ['pointerdown','mousedown','mouseup','pointerup','click','auxclick']){
    addEventListener(type,e=>{
      if(!picking||!e.isTrusted)return;
      e.stopImmediatePropagation();e.preventDefault();
      if(type==='click'){
        const sel=selector(target(e));
        if(!find(sel)){send({type:'missing'});return}
        picking=false;hover=null;send({type:'selected',selector:sel});schedule();
      }
    },true);
  }
  addEventListener('keydown',e=>{if(picking&&e.key==='Escape'){picking=false;hover=null;send({type:'cancel'});schedule()}},true);
  port.onmessage=({data:m})=>{
    if(m.type==='watch'){
      serial=m.serial;targets=m.selectors;picking=!!m.picking;if(!picking)hover=null;last=null;resolve();
      if(m.reveal){
        const el=find(m.reveal);
        if(el)el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
        else send({type:'missing'});
      }
    }else if(m.type==='locate'){
      // Convert a point/rectangle in the viewport into offsets inside a real element.
      const {x,y,w=0,h=0}=m.pin;
      const a=x*innerWidth,b=y*innerHeight,width=w*innerWidth,height=h*innerHeight;
      let el=document.elementFromPoint(a+width/2,b+height/2);
      for(;el&&el!==document.documentElement;el=el.parentElement){
        const r=box(el);if(!r||!r.w||!r.h||r.x>a||r.y>b||r.x+r.w<a+width||r.y+r.h<b+height)continue;
        const sel=selector(el);if(find(sel)!==el)continue;
        const pin={selector:sel,x:(a-r.x)/r.w,y:(b-r.y)/r.h};
        if(w&&h)Object.assign(pin,{w:width/r.w,h:height/r.h});
        send({type:'located',pin,request:m.request});return;
      }
      send({type:'missing'});
    }
  };
  addEventListener('pagehide',()=>send({type:'disconnect'}));
})();
