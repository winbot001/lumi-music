'use strict';
const {pathToFileURL}=require('node:url');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const out=path.resolve(root,'../.agent-progress/lumi21-motion-gallery');
fs.mkdirSync(out,{recursive:true});
(async()=>{
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,channel:'chrome'});
  const errors=[];
  try{
    const context=await browser.newContext({viewport:{width:1280,height:836},offline:true,deviceScaleFactor:1,reducedMotion:'no-preference'});
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    page.on('request',req=>{if(/^https?:/i.test(req.url()))errors.push('network request');});
    await page.goto(pathToFileURL(path.join(root,'preview/motion.html')).href);
    const pic=name=>page.screenshot({path:path.join(out,name+'.png'),fullPage:true});
    const child=page.frames().find(f=>f.url().endsWith('motion-pet.html'));
    await page.waitForTimeout(560);await pic('showcase');
    await page.click('#start');await page.waitForTimeout(680);await pic('wake');
    const visible=await page.evaluate(()=>Number(getComputedStyle(document.querySelector('.ma-shell')).opacity));
    assert.ok(visible>.9,'visible intro at 680ms');
    await page.waitForTimeout(920);assert.equal(await page.locator('.ma-intro').count(),0);
    await page.click('#start');await page.keyboard.press('Escape');assert.equal(await page.locator('.ma-intro').count(),0);
    console.log('PASS actual running intro, automatic release and keyboard skip');
    await page.selectOption('#mood','happy');
    await child.waitForFunction(()=>document.body.classList.contains('mood-happy'));
    await page.click('[data-action=sword_flight]');
    await child.waitForFunction(()=>document.body.dataset.videoAction==='sword_flight');
    await page.waitForTimeout(720);await pic('flight');
    await page.click('#stop');await child.waitForFunction(()=>!document.body.dataset.videoAction);
    await page.click('#signals button:nth-child(3)');await child.waitForFunction(()=>document.body.classList.contains('mood-thinking'));
    assert.equal(await page.locator('#signals button').count(),8);
    console.log('PASS iframe pet controls, a silent performance, chat to pet and cancel');
    await page.click('#btnPlay');assert.ok(await page.locator('.lmp-morph').count());
    await page.click('#btnLike');assert.equal(await page.locator('#btnLike').getAttribute('aria-pressed'),'true');
    await page.click('#vinyl');await page.waitForTimeout(390);await pic('vinyl');
    await page.click('#btnNext');await page.click('#btnPrev');assert.equal(await page.locator('#track').textContent(),'潮汐以北');
    await page.click('#btnPlay');await page.click('#changeLine');assert.equal(await page.locator('.lm-lyric-trace').count(),1);
    await page.click('#load');assert.equal(await page.locator('.lmp-search,.lmp-loading').count(),2);
    await page.click('#btnFocusCapsule');assert.equal(await page.locator('#btnFocusCapsule').getAttribute('data-lm-timer'),'paused');
    await page.click('#finish');assert.equal(await page.locator('.lm-focus-bloom').count(),1);
    console.log('PASS controls, line cue, search, loading, pause and focus completion');
    await page.emulateMedia({reducedMotion:'reduce'});await page.waitForTimeout(120);
    assert.equal(await page.locator('#start').isDisabled(),true);
    await page.click('#btnNext');await page.click('#btnLike');await page.click('#changeLine');
    assert.equal(await page.locator('.lmp-morph,.lmp-trail,.lmp-search,.lmp-loading,.lm-lyric-trace').count(),0);
    for(const width of [1024,768,430,360]){
      await page.setViewportSize({width,height:830});await page.waitForTimeout(80);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      if(width===430)await pic('mobile');
    }
    console.log('PASS reduced motion and widths 1280, 1024, 768, 430, 360');
    assert.deepEqual(errors,[]);console.log('PASS no external requests or console errors');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
