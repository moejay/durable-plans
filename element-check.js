// Real worker + a separate preview origin. Never writes into the selected review.
import {chromium} from 'playwright-core';
import {tool,rpc} from './client.js';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
const origin='http://127.0.0.1:8787';
const fixture=`<style>body{margin:0;height:2600px;padding:200px 8%}#buy{width:68%;height:90px}</style><button id="buy" onclick="this.textContent='clicked'">Review me</button><div style="height:300px"></div><div id="panel" style="overflow:auto;height:260px"><div style="height:190px"></div><p id="inside">Nested scroll</p><div style="height:620px"></div></div>`;
const app=createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end((req.url==='/connected'?`<script defer src="${origin}/review.js"></script>`:'')+fixture)});
await new Promise(r=>app.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+app.address().port;
const {id,key,url:link}=await tool('create',{title:'Element check',documents:[{path:'Site',url:url+'/connected'},{path:'Form.html',content:fixture},{path:'Home',url:'/'},{path:'No bridge',url:url+'/plain'}]});
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium'});
const p=await browser.newPage({viewport:{width:1320,height:860}});p.setDefaultTimeout(4800);
const errors=[];p.on('pageerror',e=>{console.log(e.message);errors.push(e.message)});p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,150))});
const f=p.frameLocator('iframe');
async function aligned(selector,outline='.elementBox:not(.inspecting)'){
  const target=f.locator(selector),mark=p.locator(outline).first();
  for(let i=0;i<40;i++){
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
    if(!await mark.count())continue;
    const a=await target.boundingBox(),b=await mark.boundingBox();
    if(a&&b&&['x','y','width','height'].every(k=>Math.abs(a[k]-b[k])<2))return;
  }
  throw Error('Outline misaligned: '+selector);
}
const post=async(text)=>{await p.fill('#message',text);await p.click('#send');await p.getByText(text,{exact:true}).waitFor()};
const scroll=async y=>f.locator('body').evaluate((el,y)=>scrollTo({top:y,behavior:'instant'}),y);
try{

  await p.goto(link);await p.click('#joinButton');await p.waitForSelector('#people.connected');await p.click('.loadSite button');await p.waitForSelector('#pickElement');
  await p.click('#pickElement');await f.locator('#buy').hover();await aligned('#buy','.inspecting');await f.locator('#buy').click();await p.waitForSelector('#anchor');assert.equal(await f.locator('#buy').innerText(),'Review me');await aligned('#buy');
  await scroll(115);await aligned('#buy');await post('Target this button');
  const item=(await tool('read',{id,key})).events.at(-1);assert.equal(item.pin.selector,'#buy');
  await scroll(920);await p.click('.pinlink');await aligned('#buy');await scroll(115);await aligned('#buy');await p.setViewportSize({width:1150,height:840});await aligned('#buy');
  await scroll(800);await p.locator('#pins .point').waitFor({state:'detached'});await scroll(0);await aligned('#buy');
  console.log('External one-tag preview: hover, select without activation, scroll, save, jump back, reflow, offscreen hide passed');
  await p.reload();await p.click('.loadSite button');await p.waitForSelector('#pickElement');await p.click('.pinlink');await aligned('#buy');await p.click('#browse');await f.locator('#buy').click();assert.equal(await f.locator('#buy').innerText(),'clicked');
  await p.click('#pinMode');const r=await f.locator('#buy').boundingBox();
  // Wait for Chromium to hit-test the new overlay rather than the frame underneath.
  const layer=p.locator('#pins.active'),bounds=await layer.boundingBox();
  await layer.hover({position:{x:r.x+30-bounds.x,y:r.y+10-bounds.y}});
  await p.mouse.down();await p.mouse.move(r.x+150,r.y+60,{steps:4});await p.mouse.up();
  await p.waitForSelector('#anchor');
  // A bridge redraw can replace the area between lookup and measurement.
  async function areaTop(expected){
    const sample=await p.waitForFunction(y=>{
      const area=document.querySelector('#pins .area');
      if(!area?.isConnected)return false;
      const {top,width,height}=area.getBoundingClientRect();
      return width>0&&height>0&&Number.isFinite(top)&&(y==null||Math.abs(top-y)<2)?{top}:false;
    },expected);
    try{return (await sample.jsonValue()).top}finally{await sample.dispose()}
  }
  const before=await areaTop();await scroll(100);
  await areaTop(before-100);await post('Anchored area');
  assert.equal((await tool('read',{id,key})).events.at(-1).pin.selector,'#buy');
  const result=await rpc('tools/call',{name:'review_comment',arguments:{review:id,name:'Test agent',path:'Site',base:1,pin:{selector:'#inside'},message:'Nested target'}});assert(!result.isError);
  await p.getByText('Element · #inside',{exact:true}).click();await aligned('#inside');await f.locator('#panel').evaluate(n=>n.scrollTop+=40);await aligned('#inside');
  console.log('Reload, normal clicks, anchored area, MCP selector, nested scrolling passed');
  await p.locator('nav button').nth(1).click();await p.waitForSelector('#pickElement');await p.click('#pickElement');await f.locator('#buy').click();await aligned('#buy');await p.click('#anchor button');
  await p.locator('nav button').nth(2).click();await p.waitForSelector('#pickElement');await p.click('#pickElement');await f.locator('h1').click();await aligned('h1');await scroll(72);await aligned('h1');await p.click('#anchor button');
  await p.locator('nav button').nth(3).click();await p.click('.loadSite button');await f.locator('#buy').waitFor();assert(!await p.isVisible('#pickElement'));await p.click('#connectSite');assert.ok((await p.innerText('#snippet')).includes(origin+'/review.js'));await p.click('#copyBridge');await p.getByText('Copied ✓',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);console.log('Self-contained HTML and marketing page auto-attach, plain URL fallback and copy setup passed');
}finally{await browser.close();app.closeAllConnections();app.close();await tool('close',{id,key})}
