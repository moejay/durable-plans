// Run alongside element-check.js against a disposable workerd on 8787.
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {request} from 'node:http';
import {chromium} from 'playwright-core';
import {tool} from './client.js';
import {reviewServer} from './gateway.js';

const worker='http://127.0.0.1:8787', gateway='http://127.0.0.1:28762';
const font='/Manrope-latin.woff2', bytes=readFileSync(new URL('./offset'+font,import.meta.url));
const homeCsp="default-src 'none'; connect-src 'self'; font-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const reviewCsp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src http: https: about:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Pass path verbatim: URL-based clients can discard the trailing '?'.
function hit(base,path,origin,method='GET',extra={}){
  const headers=origin===undefined?extra:{...extra,Origin:origin};
  return new Promise((resolve,reject)=>{
    const req=request(base,{path,method,headers},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });
    req.on('upgrade',(_,socket)=>{socket.destroy();reject(Error('Unexpected upgrade'))});
    req.on('error',err=>{
      if(base===gateway&&headers.Upgrade&&err.code==='ECONNRESET')resolve({status:0,headers:{}});
      else reject(err);
    });
    req.setTimeout(5000,()=>req.destroy(Error('Request timed out')));
    req.end();
  });
}

async function checkFace(browser,base,review){
  const context=await browser.newContext();
  try{
    const page=await context.newPage(), origins=[];
    page.setDefaultTimeout(6000);
    page.on('request',req=>{if(req.url()===base+font)origins.push(req.headers().origin)});
    await page.goto(base+(review||'/'));
    if(review){
      await page.click('#joinButton');
      await page.waitForSelector('#pickElement');
      assert.equal(await page.locator('iframe').getAttribute('sandbox'),'allow-scripts');
    }
    const target=review?page.frameLocator('iframe'):page;
    const faces=await target.locator('h1').evaluate(async()=>{
      await document.fonts.ready;
      return [...document.fonts].filter(f=>f.family==='Manrope').map(f=>f.status);
    });
    assert(faces.length&&faces.every(status=>status==='loaded'),`Manrope: ${faces}`);
    assert(origins.includes(review?'null':base));
  }finally{await context.close()}
}

// Pin only the disposable review, without touching the user's selected session.
function makeGateway(id){
  const cwd=process.cwd(), dir=mkdtempSync('.font-check-');
  try{
    process.chdir(dir);
    writeFileSync('.session.json',JSON.stringify({id}),{flag:'wx',mode:0o600});
    return reviewServer(gateway,ip=>allow&&ip==='127.0.0.1');
  }finally{process.chdir(cwd);rmSync(dir,{recursive:true})}
}

const {id,key}=await tool('create',{title:'Font check',documents:[{path:'Home',url:'/'}]});
const review='/r/'+id, encrypted='/e/'+id, realFetch=globalThis.fetch;
let server,browser,allow=true,failFont=false;
const forwarded=[];
try{
  server=makeGateway(id);
  await new Promise((ok,no)=>server.once('error',no).listen(28762,'127.0.0.1',ok));
  // Observe actual gateway fetches. Force failure through a real workerd 404.
  globalThis.fetch=(url,options)=>{
    if(url===worker+font){
      forwarded.push([...new Headers(options.headers).keys()]);
      if(failFont)url+='?denied';
    }
    return realFetch(url,options);
  };
  browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium'});
  for(const base of [worker,gateway]){
    async function check(status,cors,...args){
      const result=await hit(base,...args), {headers,body}=result;
      assert.equal(result.status,status,`${base} ${args.slice(0,3)} returned ${result.status}`);
      assert.equal(headers['access-control-allow-origin'],cors);
      assert.equal(headers['access-control-allow-credentials'],undefined);
      assert.equal(headers['set-cookie'],undefined);
      if(status!==200)assert(!body?.equals(bytes));
      return result;
    }
    for(const origin of [undefined,base,'null']){
      const count=forwarded.length;
      const {headers,body}=await check(200,'*',font,origin,'GET',{
        Authorization:'Bearer fixture','X-Read-Token':'fixture',Cookie:'test=fixture'
      });
      assert.equal(headers['content-type'],'font/woff2');
      assert(body.equals(bytes));
      if(base===gateway)assert.deepEqual(forwarded.slice(count),[[]]);
      await check(403,undefined,font,origin,'GET',{Host:'bad.invalid'});
      if(base===gateway){
        allow=false;await check(403,undefined,font,origin);allow=true;
      }
      for(const suffix of ['?','?a=1','/','.js','%3F'])
        await check(origin==='null'?403:404,undefined,font+suffix,origin);
      for(const method of ['HEAD','OPTIONS','POST'])
        await check(origin==='null'?403:404,undefined,font,origin,method,{'Content-Type':'application/json'});
    }
    for(const origin of ['NULL','https://foreign.invalid'])await check(403,undefined,font,origin);
    for(const [path,method] of [['/'],[review+'/view'],[review+'/feedback','POST'],[encrypted+'/view'],['/mcp','POST']])
      await check(403,undefined,path,'null',method);
    for(const path of [font,review+'/live'])await check(base===gateway?0:403,undefined,path,'null','GET',{
      Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13',
      'Sec-WebSocket-Key':Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')
    });
    for(const origin of ['null','https://foreign.invalid']){
      const {headers}=await check(200,'*','/review.js',origin);
      assert.match(headers['content-type'],/javascript/);
    }
    for(const path of ['/',review,encrypted]){
      const {headers}=await check(200,undefined,path);
      assert.equal(headers['content-security-policy'],path==='/'?homeCsp:reviewCsp);
    }
    await checkFace(browser,base);
    await checkFace(browser,base,review);
    if(base===gateway){
      failFont=true;
      for(const origin of [undefined,base,'null'])await check(502,undefined,font,origin);
    }
    console.log(base===worker?'Worker':'Gateway','Manrope loaded at top and in sandbox; routing and CORS checks passed');
  }
}finally{
  globalThis.fetch=realFetch;
  await browser?.close();server?.close();server?.closeAllConnections();
  await tool('close',{id,key});
}
