// Ready scenes: every bundled play parses into rehearsable scenes, and opening one adds it to Your plays (once) and opens it.
const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');
const catalog=(()=>{const ctx={window:{}};vm.runInNewContext(fs.readFileSync('dist/starter.js','utf8'),ctx);return ctx.window.CueStarter;})();
const core=(()=>{const ctx={window:{}};ctx.window.window=ctx.window;vm.runInNewContext(fs.readFileSync('dist/core.js','utf8'),ctx);return ctx.window.CueCore||ctx.CueCore;})();
assert.ok(catalog.length>=8,'several ready plays');
assert.ok(catalog.some(p=>p.lang==='ru')&&catalog.some(p=>p.lang==='en'),'Russian and English plays');
for(const item of catalog){
 const play=JSON.parse(fs.readFileSync(`dist/starter/${item.id}.json`,'utf8'));
 assert.equal(play.title,item.title);assert.equal(play.scenes.length,item.scenes);assert.ok(play.cast.length>=2,item.id+': at least two characters');
 const said={};
 for(const scene of play.scenes){const lines=core.parseScript(scene.script,play.cast);assert.ok(lines.length>=1,`${item.id} / ${scene.title}: has dialogue`);
  for(const l of lines){assert.ok(play.cast.includes(l.speaker),`${item.id}: ${l.speaker} is in the cast`);assert.ok(!/[\[\]]/.test(l.text),`${item.id}: directions kept out of the spoken text`);said[l.speaker]=(said[l.speaker]||0)+1;}}
 for(const r of item.roles)assert.equal(said[r.name],r.lines,`${item.id}: ${r.name} line count`);
 for(const n of play.cast)assert.ok(['m','f'].includes(play.castInfo[n]?.gender),`${item.id}: ${n} has a gender for the voices`);
}
// Opening a ready play in the app.
function element(){return {value:'',textContent:'',hidden:false,disabled:false,dataset:{},classList:{toggle(){},add(){},remove(){}},children:[],setAttribute(k,v){this[k]=v},replaceChildren(...els){this.children=els},append(...els){this.children.push(...els)},querySelector(){return this.button||(this.button=element())},showModal(){},close(){},click(){},scrollIntoView(){}};}
const store={};let fetches=0;
function boot(){const elements=new Map();const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id)};
 const ctx={console,document:{getElementById:get,querySelectorAll(){return []},createElement:element,body:{classList:{add(){},remove(){}}},addEventListener(){}},localStorage:{getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=String(v)},removeItem:k=>{delete store[k]}},
  navigator:{userAgent:'test'},window:{speechSynthesis:{cancel(){},getVoices(){return []},addEventListener(){},speak(){}},scrollTo(){},addEventListener(){},confirm:()=>true,CueStarter:catalog},SpeechSynthesisUtterance:class{},setTimeout(){return 0},clearTimeout(){},Blob,URL,
  fetch:async url=>{fetches++;const f='dist/'+url;return fs.existsSync(f)?{ok:true,json:async()=>JSON.parse(fs.readFileSync(f,'utf8'))}:{ok:false,status:404};}};
 ctx.window.window=ctx.window;vm.createContext(ctx);for(const f of ['core','pdf-import','pocket','app']){vm.runInContext(fs.readFileSync(`dist/${f}.js`,'utf8'),ctx);ctx.CueCore=ctx.window.CueCore;ctx.CuePdf=ctx.window.CuePdf;}
 return {get,run:code=>vm.runInContext(code,ctx)};}
(async()=>{
 let {get,run}=boot();
 const demoId=run('data.playId');
 assert.equal(get('change-play').hidden,false,'Change play is on Home, so ready scenes can be found');
 const groups=get('starter-list').children;assert.equal(groups.length,2,'grouped by language');
 assert.equal(groups[0].children[0].textContent,'In English','the interface language comes first');
 await run(`openStarter(starterList().find(p=>p.id==='proposal'))`);
 assert.equal(run('data.playId'),'starter-proposal');assert.equal(run('data.title'),'Предложение');assert.equal(run('data.language'),'ru-RU');
 assert.equal(run('data.scenes.length'),7);assert.ok(run('lines.length')>5,'the scene is ready to rehearse');
 assert.equal(run('library.others[0].id'),demoId,'the play that was open stays in Your plays');
 assert.ok(get('script-input').value.startsWith('Сцена 1. Явление 1\n'),'the editor shows the text with scene headings');
 get('role').value='НАТАЛЬЯ СТЕПАНОВНА';get('role').onchange({target:get('role')});run('data.index=2;persist()');
 // Open another, then come back: same copy, role and place kept, no second download.
 await run(`openStarter(starterList().find(p=>p.id==='romeo'))`);assert.equal(run('data.title'),'Romeo and Juliet: the balcony');assert.equal(run('data.language'),'en-GB');
 const before=fetches;await run(`openStarter(starterList().find(p=>p.id==='proposal'))`);
 assert.equal(fetches,before,'a play already in Your plays is not fetched again');assert.equal(run('data.role'),'НАТАЛЬЯ СТЕПАНОВНА');assert.equal(run('data.index'),2);
 assert.equal(run('library.others.filter(p=>p.id==="starter-proposal").length+(data.playId==="starter-proposal"?1:0)'),1,'only one copy');
 // Saving it unchanged from the editor keeps its scenes and the place.
 get('title-input').value=run('data.title');get('cast-input').value=run('data.cast.join("\\n")');get('script-input').value=run('data.playText');get('save-script').onclick();
 assert.equal(run('data.scenes.length'),7,'the scene headings split it the same way');assert.equal(run('data.index'),2);
 // Survives a reload.
 ({get,run}=boot());assert.equal(run('data.playId'),'starter-proposal');assert.equal(run('library.others.length'),2);
 // Offline and not saved yet: a message, nothing changes.
 await run(`openStarter({id:'missing',title:'x',roles:[],scenes:1})`);assert.equal(run('data.playId'),'starter-proposal');assert.match(get('starter-message').textContent,/internet/);
 console.log('Ready scenes passed: every play parses with its cast, voices and line counts; open, reopen without a download, reload, offline message.');
})().catch(e=>{console.error(e);process.exit(1);});
