import {authenticate,register,ownerOf} from './access.js';
import {reviewId,reviewerTools} from './review-id.js';
const upstream='http://127.0.0.1:8787/mcp';
const limits=new Map();
const knownTools=new Set(['session_create','session_read','session_wait','session_respond','session_close',...reviewerTools]);
export async function remoteMcp(req,res,origin,sharedId){
  res.setHeader('Cache-Control','no-store');
  const fail=(status,message)=>{res.writeHead(status,{'Content-Type':'text/plain'});res.end(message)};
  const owner=authenticate(req.headers.authorization);
  if(!owner){res.setHeader('WWW-Authenticate','Bearer realm="Durable Plans"');return fail(401,'MCP credential required')}
  if(req.method!=='POST'){res.setHeader('Allow','POST');return fail(405,'POST only')}
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return fail(415,'Use application/json');
  let request, size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>700000)return fail(413,'Request too large');chunks.push(chunk)}
  try{request=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return fail(400,'Invalid JSON')}
  if(!request||Array.isArray(request)||request.jsonrpc!=='2.0'||typeof request.method!=='string')return fail(400,'Invalid RPC');
  const tool=request.method==='tools/call'?request.params?.name:null;
  if(request.method==='tools/call'){
    if(request.id==null||!knownTools.has(tool))return fail(400,'Invalid tool call');
    if(reviewerTools.includes(tool)){
      const id=reviewId(request.params?.arguments?.review);
      if(!id||(id!==sharedId&&!ownerOf(id)))return fail(403,'Review is not shared');
    }else if(tool!=='session_create'&&ownerOf(request.params?.arguments?.id)!==owner)return fail(403,'Not your review');
  }
  const time=Date.now();let budget=limits.get(owner);
  if(!budget||time-budget.start>=60000){budget={start:time,total:0,created:0};limits.set(owner,budget)}
  if(++budget.total>240||(tool==='session_create'&&++budget.created>12))return fail(429,'Try again later');
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream'};
  if(reviewerTools.includes(tool))headers['X-Reviewer-Namespace']=owner;
  for(const h of ['mcp-method','mcp-name','mcp-protocol-version'])if(req.headers[h])headers[h]=req.headers[h];
  // Re-encode the object we authorized. No bearer, cookies or forwarded host reach workerd.
  const r=await fetch(upstream,{method:'POST',headers,body:JSON.stringify(request),redirect:'error',signal:AbortSignal.timeout(32000)});
  if(r.status===202){res.writeHead(202);res.end();return}
  if(!r.ok)return fail(502,'MCP upstream unavailable');
  const response=await r.json();
  if(authenticate(req.headers.authorization)!==owner)return fail(401,'Credential revoked');
  if(tool==='session_create'&&response.result&&!response.result.isError){
    const item=response.result.content[0];const session=JSON.parse(item.text);
    register(session.id,owner);
    session.url=`${origin}/r/${session.id}`;item.text=JSON.stringify(session);
  }
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(response));
}
