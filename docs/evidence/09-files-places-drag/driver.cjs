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
    await wait(async()=>Object.hasOwn((await snapshot()).rows,'plain.txt'));
    await delay(500);
    log('initial',JSON.stringify(await snapshot()));
    if(mode==='pins'||mode==='both'){
      const read=()=>fs.readFileSync(path.join(process.env.HOME,'.config/gtk-3.0/bookmarks'),'utf8').trim().split('\n').map(l=>l.split(' ').at(-1)).join(',');
      const order=async value=>{await wait(async()=>read()===value && (await snapshot()).marks===value);log('GTK and UI',value);};
      const mark=(n,o)=>coords('.files-place',n,o);
      async function drag(from,to,offset,photo=false,cancel=false){
        const start=await mark(from),dest=await mark(to,offset);
        input({type:'mouseMove',...start});
        input({type:'mouseDown',...start,button:'left',clickCount:1});
        for(let i=1;i<=8;i++){
          input({type:'mouseMove',x:start.x,y:Math.round(start.y+(dest.y-start.y)*i/8),button:'left',modifiers:['leftButtonDown']});
          await delay(30);
        }
        if(photo)await shot('drag');
        if(cancel)for(const type of ['keyDown','keyUp'])input({type,keyCode:'Escape'});
        input({type:'mouseUp',...dest,button:'left',clickCount:1});
        await delay(340);
      }
      await order('Blue,Green,Empty');
      await drag('Blue','Empty',.8,true);
      await order('Green,Empty,Blue');
      assert.ok(Object.hasOwn((await snapshot()).rows,'plain.txt'));
      await shot('reordered');
      await drag('Blue','Green',.2);
      await order('Blue,Green,Empty');
      await drag('Blue','Empty',.8,false,true);
      await order('Blue,Green,Empty');
      const moveInMenu=async (english,turkish)=>{
        await click(await mark('Green'),'right');
        const options=await js('[...document.querySelectorAll(".ctx-lbl2")].map(e=>e.textContent.trim())');
        const action=options.includes(english)?english:turkish;
        assert.ok(options.includes(action));
        await click(await coords('.ctx-lbl2',action));
        log('menu',action);
      };
      await moveInMenu('Move up','Yukarı taşı');
      await order('Green,Blue,Empty');
      await moveInMenu('Move down','Aşağı taşı');
      await order('Blue,Green,Empty');
      await click(await mark('Green'));
      await wait(async()=>Object.hasOwn((await snapshot()).rows,'item.txt'));
      log('normal click navigated');
    }
    log('PASS',mode);
  }
  page.once('did-finish-load',()=>run().then(()=>app.exit(0)).catch(async e=>{log('FAIL',String(e),JSON.stringify(await snapshot().catch(()=>null)));await shot('failure');app.exit(1);}));
});
setTimeout(()=>{log('timeout');app.exit(1);},24000);
