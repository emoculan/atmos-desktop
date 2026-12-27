'use strict';
const {app}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const mode=process.env.ATMOS_TEST_CASE;
const output=process.env.ATMOS_TEST_OUT;
const log=(...args)=>console.log('QA',...args);
app.once('browser-window-created',(_e,win)=>{
  win.setContentSize(1520,820);
  const page=win.webContents;
  const js=source=>page.executeJavaScript(source);
  const input=event=>page.sendInputEvent(event);
  async function wait(condition){
    for(let n=0;n<100;n++){
      if(await condition())return;
      await delay(50);
    }
    throw new Error('condition timed out: '+condition);
  }
  async function coords(selector,name,offset=.5){
    return js('(()=>{const item=[...document.querySelectorAll('+JSON.stringify(selector)+')].find(i=>i.textContent.trim()==='+JSON.stringify(name)+'); if (!item) throw new Error("missing target");const r=item.getBoundingClientRect();return {x:Math.round(r.left+r.width*.5),y:Math.round(r.top+r.height*'+offset+')}})()');
  }
  async function shot(title){
    await delay(160);
    const image=await page.capturePage();
    log(title,image.getSize());
    fs.writeFileSync(path.join(output,title+'.png'),image.toPNG());
  }
  const snapshot=()=>js('({rows:Object.fromEntries([...document.querySelectorAll(".files-item")].map(e=>[e.querySelector(".files-name").innerText,e.querySelector(".files-col-size").innerText])),footer:document.querySelector(".files-count").innerText,preview:document.querySelector(".files-preview-body").innerText.split("\\n").filter(a=>/ B|KB|MB|GB|[Bb]ayt/.test(a)).join(", "),marks:[...document.querySelectorAll(".files-place")].filter(e=>e._place?.bookmark).map(e=>e.textContent.trim()).join(",")})');
  async function click(p,button='left',modifiers=[]){
    input({type:'mouseMove',...p});
    input({type:'mouseDown',...p,button,clickCount:1,modifiers});
    input({type:'mouseUp',...p,button,clickCount:1,modifiers});
    await delay(320);
  }
  async function run(){
    await wait(()=>js('!!document.querySelector(".files-preview-body") && !!document.querySelector(".files-count")'));
    await page.insertCSS('.files-drives {visibility:hidden !important;}');
    win.focus(); page.focus();
    await wait(async()=>Object.hasOwn((await snapshot()).rows,mode==='batch'?'Blue':'plain.txt'));
    await delay(500);
    log('initial',JSON.stringify(await snapshot()));
    if(mode==='before'||mode==='sizes'||mode==='both'){
      await click(await coords('.files-name','Blue'));
      log('single folder',JSON.stringify(await snapshot()));
      if(mode!=='before'){
        await wait(async()=>{const s=await snapshot();return s.footer.includes('123 B') && s.preview.includes('123 B')});
        const rows=(await snapshot()).rows;
        assert.deepEqual(rows,{Blue:'123 B',Green:'234 B',Empty:'0 B','plain.txt':'99 B'});
        await click(await coords('.files-name','Empty'));
        await wait(async()=>{const s=await snapshot();return s.footer.includes('0 B') && s.preview.includes('0 B')});
        log('empty folder',JSON.stringify(await snapshot()));
        await click(await coords('.files-name','Blue'));
      }
      for(const type of ['keyDown','keyUp'])input({type,keyCode:'A',modifiers:['control']});
      await delay(400);
      log('mixed',JSON.stringify(await snapshot()));
      await shot('mixed');
      if(mode==='before'){
        const s=await snapshot();
        assert.equal(s.rows.Blue,'');
        assert.ok(s.preview.includes('99 B')&&s.footer.includes('99 B'));
      }else{
        await wait(async()=>{const s=await snapshot();return s.footer.includes('456 B')&&s.preview.includes('456 B')});
        await click(await coords('.files-name','plain.txt'));
        await wait(async()=>{const s=await snapshot();return s.footer.includes('99 B')&&!s.footer.includes('456 B')});
      }
    }
    if(mode==='refresh'){
      await click(await coords('.files-name','Blue'));
      await wait(async()=>{const s=await snapshot();return s.footer.includes('123 B') && s.preview.includes('123 B')});
      await click(await coords('.files-name','Empty'));
      fs.appendFileSync(path.join(process.env.HOME,'Demo/Blue/Nested/item.txt'),'x'.repeat(11));
      await delay(15500);
      await click(await coords('.files-name','Blue'));
      await wait(async()=>{const s=await snapshot();return s.rows.Blue==='134 B'&&s.footer.includes('134 B')&&s.preview.includes('134 B')});
      log('refreshed nested edit',JSON.stringify(await snapshot()));
    }
    if(mode==='batch'){
      const column=await js('(()=>{const r=document.querySelector(".files-column.files-col-size").getBoundingClientRect();return {x:Math.round(r.left+20),y:Math.round(r.top+10)}})()');
      await click(column);
      await js('document.querySelector(".files-scroller").scrollTop=1700');
      await delay(1400);
      const values=await js('(()=>{const box=document.querySelector(".files-scroller").getBoundingClientRect();return [...document.querySelectorAll(".files-item")].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>box.top && r.top<box.bottom}).map(e=>e.querySelector(".files-col-size").innerText)})()');
      log('sorted range',values.length,'unmeasured',values.filter(x=>!x.endsWith(' B')).length);
      assert.ok(values.length>10 && values.every(x=>x.endsWith(' B')));
      const select=await js('(()=>{const e=[...document.querySelectorAll(".files-name")].find(n=>n.getBoundingClientRect().top>210);const r=e.getBoundingClientRect();return {x:Math.round(r.left+8),y:Math.round(r.top+6)}})()');
      await click(select);
      for(const type of ['keyDown','keyUp'])input({type,keyCode:'A',modifiers:['control']});
      await wait(async()=>{const s=await snapshot();return s.footer.endsWith('552 B')&&s.preview==='552 B'});
      log('100 items exact',(await snapshot()).footer,(await snapshot()).preview);
      await shot('batch');
    }
    if(mode==='large'){
      await click(await coords('.files-name','Blue'));
      for(const type of ['keyDown','keyUp'])input({type,keyCode:'A',modifiers:['control']});
      await wait(async()=>{const s=await snapshot();return s.footer.endsWith('13 GB')&&s.preview==='13 GB'});
      log('15 items',JSON.stringify(await snapshot()));
      await shot('large');
    }
    log('PASS',mode);
  }
  page.once('did-finish-load',()=>run().then(()=>app.exit(0)).catch(async e=>{log('FAIL',String(e),JSON.stringify(await snapshot().catch(()=>null)));await shot('failure');app.exit(1);}));
});
setTimeout(()=>{log('timeout');app.exit(1);},24000);
