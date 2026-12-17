// npm install --no-save playwright-core; CHROMIUM=/usr/bin/chromium node collab-check.js
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {tool} from './client.js';
import {readFileSync} from 'node:fs';
const live=process.argv.includes('--gateways');
if(live&&(!process.env.LAN_ORIGIN||!process.env.TAILNET_ORIGIN))throw Error('Set both LAN_ORIGIN and TAILNET_ORIGIN for disposable gateway reviews');
const review=live?JSON.parse(readFileSync('.session.json','utf8')):await tool('create',{title:'Collaboration test',documents:['Plan.md','Check-in.html'].map(path=>({path,content:readFileSync('demo/'+path,'utf8')}))});
const local=review.url;
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true});
try{
  async function open(name,url){
    const p=await browser.newPage({viewport:{width:1200,height:800}});
    p.setDefaultTimeout(5500);
    p.on('pageerror',e=>console.error(name,e.message));
    p.on('console',m=>{if(m.type()==='error')console.error(name,m.text().slice(0,250))});
    await p.goto(url);await p.fill('#displayName',name);await p.click('#joinButton');
    await p.waitForSelector('#people.connected');return p;
  }
  const a=await open('Alex',live?process.env.LAN_ORIGIN+new URL(local).pathname:local);
  const b=await open('Sam',live?process.env.TAILNET_ORIGIN+new URL(local).pathname:local);
  await a.waitForSelector('#peers [title=Sam]');await b.waitForSelector('#peers [title=Alex]');
  async function cursor(from,to,name){await from.locator('article h1').hover();await to.waitForSelector('.pointer:not([hidden])');assert.equal(await to.locator('.pointer:visible span').innerText(),name)}
  await cursor(a,b,'Alex');await cursor(b,a,'Sam');console.log('Roster and bidirectional cursors passed');
  await a.locator('nav button').nth(1).click();await a.waitForSelector('.pointer:visible',{state:'hidden'});
  await b.locator('nav button').nth(1).click();await b.frameLocator('iframe').locator('h1').hover();await a.waitForSelector('.pointer:visible');console.log('Document isolation and HTML cursor passed');
  await a.reload();await a.waitForSelector('#people.connected');assert.equal(await a.locator('#profile span:last-child').innerText(),'Alex');
  await a.click('#profile');await a.fill('#displayName','Morgan');await a.click('#joinButton');await b.waitForSelector('#peers [title=Morgan]');console.log('Cookie and rename passed');
  if(!live){
    await a.fill('#message','Please have a look');await a.click('#send');await b.getByText('Please have a look',{exact:true}).waitFor();
    await b.locator('.thread .link').first().click();await b.fill('#message','I read it');await b.click('#send');await a.getByText('I read it',{exact:true}).waitFor();
    await a.reload();await a.getByText('I read it',{exact:true}).waitFor();
    const r=await tool('read',{id:review.id,key:review.key});assert.deepEqual(r.events.map(e=>e.by),['Agent','Morgan','Sam']);assert.equal(r.events[2].replyTo,2);
    console.log('Named comments, threaded reply, MCP history and reload passed');
  }
  await b.close();await a.locator('#peers .ghost[title=Sam]').waitFor();console.log('Disconnect ghost passed');
}finally{await browser.close()}
