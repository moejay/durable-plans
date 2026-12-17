// Exercises live gateways with two disposable identities. Never logs credentials.
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {randomBytes} from 'node:crypto';
import {readFileSync,unlinkSync} from 'node:fs';
import assert from 'node:assert/strict';
import {grant,revoke,ownerOf} from './access.js';
const read=p=>JSON.parse(readFileSync(p)).mcpServers['durable-plans'];
const origins={lan:process.env.LAN_ORIGIN,tailnet:process.env.TAILNET_ORIGIN};
if(!origins.lan||!origins.tailnet)throw Error('Set LAN_ORIGIN and TAILNET_ORIGIN to your own running gateways');
for(const origin of Object.values(origins))assert.equal(new URL(origin).origin,origin);
const tmp=()=>`test-${randomBytes(8).toString('hex')}`;
const a=tmp(),b=tmp();const one=grant(a,origins),two=grant(b,origins);
const rpc=(c,method,params={},headers=c.headers)=>fetch(c.url,{method:'POST',headers:{...headers,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'remote-check',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}}}})});
const client=new Client({name:'gateway-test',version:'1'});
const call=async(name,args)=>{
  const result=await client.callTool({name:'session_'+name,arguments:args});
  assert.ok(!result.isError,'tool failed: '+name);return JSON.parse(result.content[0].text);
};
let testId;
try{
  const reviewer=read(one.lan),other=read(two.tailnet);
  for(const network of ['lan','tailnet']){
    const c=read(one[network]);
    assert.equal((await rpc(c,'tools/list',{},{})).status,401);
    assert.equal((await rpc(c,'tools/list',{},{Authorization:'Bearer invalid'})).status,401);
    const d=await (await rpc(c,'server/discover')).json();assert.ok(d.result.capabilities.extensions['io.modelcontextprotocol/skills']);
    const s=await (await rpc(c,'skills/list')).json();assert.equal(s.result.skills[0].frontmatter.name,'durable-plans');
    const res=await (await rpc(c,'resources/read',{uri:s.result.skills[0].uri})).json();assert.ok(res.result.contents[0].text.includes('durable-plans'));
    console.log(network,'401 missing/bad credentials; authenticated discovery, skill, resource passed');
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(reviewer.url),{requestInit:{headers:reviewer.headers}}));
  assert.equal((await client.listTools()).tools.length,9);
  const s=await call('create',{title:'Remote check',documents:[{path:'Plan.md',content:'# Test'},{path:'Preview',url:'https://example.org/'},{path:'Poll.html',content:'<h1>Pick one</h1>'}]});
  const {id,key}=s,auth={id,key};testId=id;
  assert.equal(s.url,origins.lan+'/r/'+id);
  for(const origin of Object.values(origins)){
    const link=origin+'/r/'+id;
    const page=await fetch(link);assert.equal(page.status,200);
    assert.ok((await page.text()).includes('id="share"'));
    const model=await (await fetch(link+'/view')).json();assert.equal(model.title,'Remote check');assert.equal(model.key,undefined);
  }
  const readTool={name:'session_read',arguments:auth};
  assert.equal((await rpc(other,'tools/call',readTool)).status,403);
  const demo=process.env.LOCAL_REVIEW_ID || crypto.randomUUID();
  assert.equal((await rpc(reviewer,'tools/call',{name:'session_close',arguments:{id:demo,key:'unused'}})).status,403);
  assert.equal((await rpc(read(one.tailnet),'tools/call',readTool)).status,200);
  console.log('SDK: 9 tools; dynamic links on both gateways; other key and original demo isolation passed');
  const reply=await fetch(s.url+'/feedback',{method:'POST',headers:{Origin:origins.lan,'Content-Type':'application/json'},body:JSON.stringify({kind:'comment',name:'Test reviewer',message:'Test note',path:'Plan.md',base:1})});
  assert.equal(reply.status,200);
  const evt=(await call('wait',{...auth,after:1,seconds:0})).events[0];assert.equal(evt.by,'Test reviewer');
  await call('respond',{...auth,message:'Updated',replyTo:evt.id,base:1,documents:[{path:'Plan.md',content:'Updated'}]});
  assert.equal((await call('read',auth)).revision,2);
  const asReviewer=async(name,args)=>{
    const r=await rpc(other,'tools/call',{name,arguments:args});assert.equal(r.status,200);
    const out=await r.json();assert.ok(!out.error&&!out.result.isError);return JSON.parse(out.result.content[0].text);
  };
  const snapshot=await asReviewer('review_read',{review:s.url});
  assert.ok(!('key' in snapshot));assert.equal(snapshot.documents[0].content,'Updated');
  const ownerWaiting=call('wait',{...auth,after:snapshot.cursor,seconds:5});
  const note={review:s.url,base:2,path:'Plan.md',name:'Second agent',quote:'Updated',kind:'question',message:'What changed?'};
  await asReviewer('review_comment',note);
  const question=(await ownerWaiting).events[0];assert.equal(question.role,'reviewer-agent');assert.equal(question.message,note.message);
  const response=asReviewer('review_wait',{review:id,after:question.id,seconds:5});
  await call('respond',{...auth,replyTo:question.id,message:'The heading.'});
  const result=(await response).events[0];assert.equal(result.replyTo,question.id);assert.equal(result.message,'The heading.');
  await asReviewer('review_comment',{...note,kind:'reply',message:'Thanks',replyTo:result.id});
  assert.equal((await call('read',auth)).events.at(-1).replyTo,result.id);
  assert.equal((await rpc(other,'tools/call',{name:'session_respond',arguments:{...auth,message:'No'}})).status,403);
  assert.equal((await rpc(other,'tools/call',{name:'review_read',arguments:{review:crypto.randomUUID()}})).status,403);
  const bad=await rpc(other,'tools/call',{name:'review_comment',arguments:{...note,documents:[]}});
  assert.equal((await bad.json()).error.code,-32602);
  console.log('Independent reviewer: URL/ID read, quote, question, author wait, reply, reviewer wait and permission checks passed');
  const who={review:s.url,clientId:'independent',name:'Test reviewer',base:2};
  const act=(action,data={})=>asReviewer('review_participate',{...who,action,...data});
  const {person}=await act('join');assert.notEqual(person.name,who.name);
  await act('move',{path:'Preview',pin:{x:0.3,y:0.6}});
  await asReviewer('review_comment',{...who,path:'Preview',message:'Move this',kind:'edit',pin:{x:0.2,y:0.1,w:0.5,h:0.2}});
  await asReviewer('review_comment',{...who,path:'Poll.html',kind:'response',payload:{choice:'A'}});
  const vote=await act('approve');assert.equal(vote.approvals.count,1);assert.equal((await act('approve')).cursor,vote.cursor);
  assert.equal((await act('withdraw')).approvals.count,0);
  const random=await act('join',{name:undefined});assert.equal(random.person.id,person.id);assert.match(random.person.name,/^\w+ \w+$/);
  assert.notEqual((await act('join',{name:undefined})).person.name,random.person.name);
  assert.equal((await act('leave')).participants.find(p=>p.id===person.id).online,false);
  const check=await call('read',auth);assert.equal(check.events.find(e=>e.pin).pin.w,0.5);assert.equal(check.events.find(e=>e.payload).payload.choice,'A');
  console.log('Remote reviewer: join, collision, cursor, area, response, approval, withdrawal and leave passed');
  await call('close',{...auth,message:'Complete'});assert.equal((await call('read',auth)).closed,true);
  const locked=await rpc(other,'tools/call',{name:'review_comment',arguments:note});assert.equal((await locked.json()).result.isError,true);
  revoke(a);assert.equal((await rpc(reviewer,'tools/list')).status,401);
  console.log('SDK: create, feedback, wait, revise, read, close, immediate revocation passed');
}finally{
  await client.close().catch(()=>{});revoke(a);revoke(b);
  if(testId&&ownerOf(testId))unlinkSync(new URL('./.share/'+testId+'.json',import.meta.url));
}
