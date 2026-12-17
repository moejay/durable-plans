// Integration test: real DOM, MCP wait/read/respond, and a disposable DO. No model calls.
import {chromium} from 'playwright-core';
import {tool} from './client.js';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium'});
const {id,key,url}=await tool('create',{title:'UI integration test',documents:[{path:'Plan.md',content:'# Original'}]});
const handle={id,key};
const p=await browser.newPage({viewport:{width:1280,height:760}});
p.setDefaultTimeout(5500);
p.on('pageerror',e=>console.error(e.message));
try {
  await p.goto(url+'?omit=1#fragment');await p.fill('#displayName','Browser test');await p.click('#joinButton');
  await p.waitForSelector('#people.connected');
  const ask=async(kind,message)=>{
    await p.selectOption('#kind',kind);await p.click('#message');await p.keyboard.press('Control+a');await p.keyboard.type(message);
    assert.equal(await p.inputValue('#message'),message);await p.click('#send');
    await p.locator('#feed p').filter({hasText:message}).first().waitFor();
  };
  await ask('comment','Feedback on original');
  const old=await tool('read',handle);
  await tool('respond',{...handle,base:1,documents:[{path:'Plan.md',content:'# Revised'}],replyTo:old.events.at(-1).id,message:'Updated the plan'});
  await p.click('#latest');await p.locator('h1:has-text("Revised")').waitFor();
  assert.equal(await p.getByText('Feedback on original',{exact:true}).count(),0);
  await p.getByText('View earlier thread',{exact:false}).first().click();
  await p.getByText('Feedback on original',{exact:true}).waitFor();
  await p.selectOption('#scope','current');await p.selectOption('#version','1');
  await p.getByText('Feedback on original',{exact:true}).waitFor();
  assert.equal(await p.getByText('Updated the plan',{exact:true}).count(),0);
  await p.click('#latest');await p.locator('h1:has-text("Revised")').waitFor();
  console.log('Default revision filter, all revisions, cross-revision context and switching passed');
  for(const width of [1280,390]){
    await p.setViewportSize({width,height:760});
    const button=p.locator('#toggle');
    if(width<920)await p.waitForSelector('.folded');
    if(await button.getAttribute('aria-expanded')==='false')await button.click();
    await p.waitForSelector('#scope');await p.fill('#message','keep draft');await button.click();
    await p.waitForSelector('#scope',{state:'hidden'});await button.click();await p.waitForSelector('#scope');
    assert.equal(await p.inputValue('#message'),'keep draft');
    assert.equal(await p.getByText('Done',{exact:true}).count(),0);
    await p.click('#share');assert.equal(await p.inputValue('#reviewLink'),url);
    await p.click('#copyLink');await p.getByText('Review link copied',{exact:true}).waitFor();
    assert.ok(await p.evaluate(()=>document.body.scrollWidth===innerWidth));
    console.log('Slide, draft, clean URL and copy passed:',width);
  }
  const before=await tool('read',handle);
  const pending=tool('wait',{...handle,after:before.cursor,seconds:8});
  await ask('question','Which version am I on?');
  const batch=await pending, event=batch.events[0];
  assert.equal(event.kind,'question');assert.equal(event.by,'Browser test');
  const answer=`You are on revision ${event.revision} of ${event.path}.`;
  await tool('respond',{...handle,replyTo:event.id,message:answer});
  await p.locator(`[data-event="${event.id}"]`).locator('..').getByText(answer,{exact:true}).waitFor();
  const after=await tool('read',{...handle,after:batch.cursor});
  assert.equal(after.events.at(-1).replyTo,event.id);
  console.log('Live MCP round trip (test client, no LLM):',event.kind,'->',answer,'confirmed in browser and event log');
}finally{
  await browser.close();await tool('close',handle);
}
