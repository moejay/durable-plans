import {distinct,roll} from './names.js';

function validName(value) {
  const name=typeof value==='string'?value.trim().normalize('NFC').replace(/\s+/gu,' '):'';
  if(!name || name.length>30 || /[\p{Cc}\p{Cf}]/u.test(name) || /^(agent|you|system)$/i.test(name))throw Error('Please choose a different name.');
  return name;
}
// Browser labels are not accounts. Keep the anonymous client nonce and MCP namespace private.
export class Participants {
  constructor(room,store){this.room=room;this.store=store;this.active=new Map();this.epoch=0}
  snapshot(meta){
    const connected=new Set([...this.room.peers.values()].map(p=>p.participant));
    const votes=this.store.get('votes:'+meta.revision)||[];
    const participants=(this.store.get('members')||[]).map(({id,name,agent})=>({id,name,agent,
      online:!meta.closed && (connected.has(id)||this.active.has(id)),approved:votes.includes(id)}));
    return {participants,approvals:{revision:meta.revision,count:votes.length,total:participants.length},rosterVersion:this.epoch};
  }
  notify(){const m=this.store.get('meta');if(!m)return;this.epoch++;this.room.broadcast({type:'participants',...this.snapshot(m)})}
  identify(a,agent=false,add=true){
    const members=this.store.get('members')||[];
    const tag=a.clientId;
    if(tag!==undefined && (typeof tag!=='string'||!/^[a-zA-Z0-9_-]{1,96}$/.test(tag)))throw Error('Invalid client ID');
    const reroll=a.action==='join' && !a.name && tag;
    let requested=reroll?'':validName(a.name);
    const identity=JSON.stringify([agent?(a.namespace||'local-agent'):'browser',tag?'id':'name',tag||requested.toLowerCase()]);
    let member=members.find(p=>p.identity===identity);
    if(reroll)requested=roll(member?.name);
    if(!member){
      if(!add)throw Error('Join the review first');
      if(members.length>=512)throw Error('Participant limit reached');
      member={id:crypto.randomUUID(),identity,agent};members.push(member);
    }
    if(!member.name || (a.action==='join' && member.name!==requested && member.requested!==requested)){
      member.name=distinct(requested,members.filter(p=>p!==member).map(p=>p.name));member.requested=requested;
      this.store.put('members',members);
      for(const peer of this.room.peers.values())if(peer.participant===member.id){peer.name=member.name;this.room.broadcast({type:'join',...peer})}
      this.notify();
    }
    const {id,name}=member;
    if(agent){
      const live=this.active.has(id);clearTimeout(this.active.get(id));
      const leave=()=>{this.active.delete(id);this.room.broadcast({type:'leave',id});this.notify()};
      if(a.action==='leave')leave();
      else {
        this.active.set(id,setTimeout(leave,60000));
        if(!live)this.notify();
      }
    }
    return {id,name};
  }
  vote(meta,person,agent,approved){
    const key='votes:'+meta.revision,votes=new Set(this.store.get(key)||[]);
    if(votes.has(person.id)===approved)return;
    if(approved)votes.add(person.id);else votes.delete(person.id);
    this.room.save(meta,{kind:approved?'approve':'withdraw',by:person.name,participant:person.id,...(agent?{role:'reviewer-agent'}:{})},null,[...votes]);
    this.notify();
  }
}
export function point(pin){
  const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
  if(pin?.selector!==undefined){
    const s=pin.selector;
    if(typeof s!=='string'||s.length>1024||!s.split(/\s*>\s*/).every(t=>/^(?:[#.][a-zA-Z_][\w-]*|[\w-]+(?::nth-of-type\([1-9]\d{0,5}\))?)$/.test(t)))throw Error('Use a unique ID, class or direct-child element path');
    if([pin.x,pin.y,pin.w,pin.h].every(i=>i===undefined))return {selector:s};
  }
  if(!pin || !unit(pin.x) || !unit(pin.y))throw Error('Pin x and y must be between 0 and 1');
  const {x,y,w,h,viewportWidth,viewportHeight}=pin;
  const out={x,y};
  if(pin.selector)out.selector=pin.selector;
  if(w!==undefined||h!==undefined){
    if(!unit(w)||!unit(h)||!w||!h||x+w>1.000001||y+h>1.000001)throw Error('Invalid annotation area');
    Object.assign(out,{w,h});
  }
  if(viewportWidth!==undefined||viewportHeight!==undefined){
    if(![viewportWidth,viewportHeight].every(n=>Number.isInteger(n)&&n>0&&n<=32000))throw Error('Invalid viewport');
    Object.assign(out,{viewportWidth,viewportHeight});
  }
  return out;
}
