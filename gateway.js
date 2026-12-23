// Reviewer links and authenticated agent requests use separate access checks.
import {remoteMcp} from './remote-mcp.js';
import {ownerOf} from './access.js';
import { createServer, request } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { BlockList } from 'node:net';
const local='http://127.0.0.1:8787';
const fontPath='/Manrope-latin.woff2';
const manrope=readFileSync(new URL('./offset'+fontPath,import.meta.url));
export function reviewServer(origin,allowed=()=>true){
  const id=existsSync('.session.json')?JSON.parse(readFileSync('.session.json','utf8')).id:null;
  if(id!==null && !/^[0-9a-f-]{36}$/.test(id))throw Error('Invalid review ID');
  const path=id?'/r/'+id:'/';
  function route(url){
    const clean=url.split('?')[0];
    if(clean==='/')return 'home';
    if(url===fontPath)return 'font';
    if(url==='/review.js')return 'bridge';
    if(/^\/api\/(challenge|keys|report)$/.test(clean))return 'api';
    const ematch=/^\/e\/([0-9a-f-]{36})(?:\/(create|view|check|wait|envelope|live))?$/.exec(clean);
    if(ematch)return ematch[2]==='live'?'live':ematch[2]||'epage';
    const match=/^\/r\/([0-9a-f-]{36})(?:\/(view|check|feedback|live))?$/.exec(clean);
    if(!match || (match[1]!==id && !ownerOf(match[1])))return null;
    return match[2] || 'page';
  }
  function trusted(req){
    return allowed(req.socket.remoteAddress) && (req.headers.origin===undefined || req.headers.origin===origin);
  }
  const server=createServer(async(req,res)=>{
    const deny=code=>{res.writeHead(code);res.end()};
    try{
      const script=req.url==='/review.js'&&req.method==='GET';
      const opaqueFont=req.url===fontPath&&req.method==='GET'&&!req.headers.upgrade&&req.headers.origin==='null';
      if(!((script||opaqueFont)?allowed(req.socket.remoteAddress):trusted(req)))return deny(403);
      if(origin.startsWith('http:')&&req.headers.host!==new URL(origin).host)return deny(403);
      if(req.url==='/mcp')return await remoteMcp(req,res,origin,id);
      const op=route(req.url);
      const postOps=new Set(['feedback','create','envelope','api']);
      const isChallenge=req.url.split('?')[0]==='/api/challenge';
      if(!op||op==='live'||(isChallenge?req.method!=='GET':req.method!==(postOps.has(op)?'POST':'GET')))return deny(404);
      const opts={method:req.method,headers:{}};
      if(op!=='font'){
        for(const h of ['x-read-token','authorization'])if(req.headers[h])opts.headers[h]=req.headers[h];
      }
      if(req.method==='POST'){
        if(req.headers.origin!==origin||!req.headers['content-type']?.startsWith('application/json'))return deny(403);
        const chunks=[];let size=0;
        const max=op==='create'||op==='envelope'?700000:65536;
        for await(const chunk of req){size+=chunk.length;if(size>max)return deny(413);chunks.push(chunk)}
        opts.body=Buffer.concat(chunks);opts.headers={...opts.headers,'Content-Type':'application/json',Origin:local};
      }
      const r=await fetch(local+req.url,{...opts,redirect:'error',signal:AbortSignal.timeout(7000)});
      const body=Buffer.from(await r.arrayBuffer());
      if(op==='font'){
        if(r.status!==200||r.headers.get('content-type')!=='font/woff2'||!body.equals(manrope))return deny(502);
        res.setHeader('Access-Control-Allow-Origin','*');
      }
      res.statusCode=r.status;
      if(script)res.setHeader('Access-Control-Allow-Origin','*');
      for(const k of ['content-type','cache-control','referrer-policy','x-content-type-options','content-security-policy'])if(r.headers.has(k))res.setHeader(k,r.headers.get(k));
      res.setHeader('X-Frame-Options',op==='home'?'SAMEORIGIN':'DENY');
      res.end(body);
    }catch{deny(502)}
  });
  server.on('upgrade',(req,socket,head)=>{
    const key=req.headers['sec-websocket-key'];
    if(!trusted(req)||req.headers.origin!==origin||route(req.url)!=='live'||req.method!=='GET'||
        req.headers.upgrade?.toLowerCase()!=='websocket'||!key||req.headers['sec-websocket-version']!=='13')return socket.destroy();
    // Forward a fresh websocket handshake, never arbitrary client headers.
    const proxy=request(local+req.url.split('?')[0],{headers:{Origin:local,Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13','Sec-WebSocket-Key':key}});
    proxy.on('upgrade',(r,up,rest)=>{
      const accept=r.headers['sec-websocket-accept'];
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      if(head.length)up.write(head);if(rest.length)socket.write(rest);
      socket.on('error',()=>up.destroy());up.on('error',()=>socket.destroy());
      socket.on('close',()=>up.destroy());up.on('close',()=>socket.destroy());
      socket.pipe(up).pipe(socket);
    });
    proxy.on('response',r=>{r.resume();socket.destroy()});
    proxy.on('error',()=>socket.destroy());socket.on('error',()=>proxy.destroy());proxy.end();
  });
  server.once('listening',()=>console.log(origin+path));return server;
}
export function startLAN(address,port=8788){
  const nic=Object.values(networkInterfaces()).flat().find(n=>n.family==='IPv4'&&n.address===address&&!n.internal);
  if(!nic || !/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address))throw Error('Provide a private LAN IPv4 interface');
  const block=new BlockList();block.addSubnet(address,Math.max(24,Number(nic.cidr.split('/')[1])));
  const origin=`http://${address}:${port}`;
  reviewServer(origin,ip=>block.check(ip)).listen(port,address);
}
