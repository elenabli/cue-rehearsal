const $=id=>document.getElementById(id);
// Interface text in the chosen language (i18n.js); English when it isn't loaded.
const t=(text,vars)=>window.CueI18n?window.CueI18n.t(text,vars):String(text).replace(/\{(\w+)\}/g,(m,k)=>vars&&k in vars?vars[k]:m);
const demo={title:'The Last Light',script:`ELENA: I thought you might still be here.
JAMES: The last train doesn't leave until midnight. We have a little time.
ELENA: A little time is all we ever seem to have.
JAMES: Then let's not waste it on things we cannot change.
ELENA: What if I told you I wasn't going?
JAMES: I'd ask you to say it again.
ELENA: I'm staying. This time, I'm staying.`};
let data={...demo,welcomed:false,role:'ELENA',index:0,hide:false,pace:'1',language:'en-GB',voice:'',autoMic:true,pocket:false};let storageFailed=false;
try{const saved=JSON.parse(localStorage.getItem('cue-v1'));if(saved&&typeof saved.script==='string'){if(!('welcomed'in saved))saved.welcomed=true;Object.assign(data,saved);}}catch{storageFailed=true;}
// Migrate the original single-scene save without losing its current line.
if(!Array.isArray(data.scenes)||!data.scenes.length||data.scenes.some(scene=>typeof scene.script!=='string')){
 data.scenes=[{title:'Practice scene',script:data.script,index:data.index||0}];data.activeScene=0;
}
data.activeScene=Math.max(0,Math.min(Math.floor(Number(data.activeScene))||0,data.scenes.length-1));
data.script=data.scenes[data.activeScene].script;data.index=data.scenes[data.activeScene].index||0;
data.playText=typeof data.playText==='string'?data.playText:(data.scenes.length===1?data.script:data.scenes.map(scene=>scene.title+'\n'+scene.script).join('\n\n'));
// Older imports retained isolated footer rows. Repair them using the full
// document's repeated page totals; keep active scene, role, and line progress.
const paginationTotals=CueCore.paginationTotals(data.playText);
data.playText=CueCore.cleanPaginationText(data.playText,paginationTotals);
for(const scene of data.scenes)scene.script=CueCore.cleanPaginationText(scene.script,paginationTotals);
data.script=data.scenes[data.activeScene].script;
data.cast=Array.isArray(data.cast)&&data.cast.length?data.cast:CuePdf.extractCast(data.playText);
function inferLanguage(text){if(data.languageManual)return;const ru=(text.match(/[а-яё]/gi)||[]).length,latin=(text.match(/[a-z]/gi)||[]).length;const language=ru>latin?'ru-RU':latin>ru?'en-GB':data.language;if(language!==data.language){data.language=language;data.voice='';}}
inferLanguage(data.playText);
function playRoles(){if(data.cast.length)return [...data.cast];const names=[];for(const scene of data.scenes){try{for(const line of CueCore.parseScript(scene.script,data.cast))if(!names.includes(line.speaker))names.push(line.speaker);}catch{}}return names;}
function sceneLines(scene){return ['directions','review'].includes(scene.kind)?[]:CueCore.parseScript(scene.script,data.cast);}
let lines;try{lines=sceneLines(data.scenes[data.activeScene]);if(!lines.length&&!['directions','review'].includes(data.scenes[data.activeScene].kind))throw Error();}catch{lines=[];data.scenes[data.activeScene].kind='review';}
let roles=playRoles();if(!roles.length)roles=['ACTOR'];if(!roles.includes(data.role))data.role=roles[0];data.index=Math.max(0,Math.min(Math.floor(Number(data.index))||0,lines.length));
let hint={key:'',words:0,open:false};
// Marker: words of your line heard so far, from the recognizer's interim results; the whole line once it's accepted.
// It follows long lines through misheard words: words passed over but not heard stay unmarked (missed).
let heard={key:'',count:0,missed:[]};
function heardPrefix(text,said){return CueCore.progress(text,said).heard;}
function paintHeard(){const line=lines[data.index];if(!running||!line||!isMine(line))return;const words=line.text.split(/\s+/),current=!pendingAdvance&&heard.key===data.activeScene+':'+data.index,said=pendingAdvance?words.length:current?heard.count:0,missed=new Set(current?heard.missed||[]:[]),shown=hideOn()?Math.max(said,hint.words):words.length;if(!hideOn()&&!said)return;
 // Hidden lines show as blanks shaped like the words; hints and correctly spoken words fill them in.
 const el=$(hideOn()?'hint-text':'current-line');if(hideOn()){el.hidden=false;$('hidden-copy').hidden=true;}el.replaceChildren();words.forEach((w,i)=>{const s=document.createElement('span'),miss=missed.has(i),open=i<shown&&!(hideOn()&&miss&&i>=hint.words);s.textContent=open?w:w.replace(/[\p{L}\p{N}]/gu,'_');s.className=i<said&&!miss?'heard':open?'':'blank';el.append(s);if(i<words.length-1)el.append(' ');});}
// Hands-free mode (pocket.js): tones say right or wrong and a pause brings a spoken hint, so the phone can stay in a pocket. It always listens by itself.
const Pocket=()=>data.pocket&&window.CuePocket?window.CuePocket:null;const autoMic=()=>!data.typeLines&&(data.autoMic||!!Pocket());let pocketMisses={key:'',count:0},spokenHint={key:'',upTo:0};
let captureRetries=0,sessionCount=0,running=false,recognition=null,speaking=false,runId=0,advanceTimer=null,voices=[],retryTimer=null,pendingAdvance=false,partialSpeech='',silenceRetries=0,activeUtterance=null,primer=null,micReady=false,mismatchShown=false,lastSession=null,audioEventsSeen=false,deafRetries=0;
let sceneEnd=false,reading=false,readPick=-1,drill=null,drillDone=false,snip=null,picking=null,learning=false;const sceneCache=new Map(),slips=new Set();const slipKey=i=>data.playId+'|'+data.activeScene+'|'+data.role+'|'+i;const trouble={add:i=>slips.add(slipKey(i)),has:i=>slips.has(slipKey(i)),delete:i=>slips.delete(slipKey(i)),clear:()=>slips.clear()};
// Learn by heart: a piece of one of your lines (chosen in the reading view) is said again and again. The first SNIP_SHOWN times
// you see it and hear it read first; after that it is hidden and you say it from memory (Hint gives the first words).
const SNIP_SHOWN=2;function hideOn(){return data.hide||!!(snip&&snip.reps>=SNIP_SHOWN);}
function startSnip(){const p=picking,orig=p&&lines[p.at];if(!orig)return;const text=p.parts.slice(p.from,p.to+1).join(' ');pause();lines=lines.slice();lines[p.at]={...orig,text};
 snip={at:p.at,parts:p.parts,from:p.from,to:p.to,text,reps:0,said:false};picking=null;reading=false;readPick=-1;data.index=p.at;freshTry();
 try{const V=window.CueVoices;if(V&&V.on())V.warm([{who:data.role,text:spokenText(text)}]);}catch{}slog('learn by heart: line '+(p.at+1)+', pieces '+(p.from+1)+'-'+(p.to+1));$('start').onclick();}
// Pausing ends it: back to the reading view, the same piece still chosen, ready to go again or pick the next one.
function endSnip(clear){const s=snip;snip=null;try{lines=sceneLines(data.scenes[data.activeScene]);}catch{lines=[];}data.index=Math.min(s.at,lines.length);trouble.delete(s.at);freshTry();reading=true;learning=true;readPick=-1;scrollToPick=true;picking={at:s.at,parts:s.parts,from:s.from,to:s.to,anchor:null};if(clear)feedback();}
let scrollToPick=false;
function freshTry(){hint={key:'',words:0,open:false};heard={key:'',count:0,missed:[]};pocketMisses={key:'',count:0};spokenHint={key:'',upTo:0};}
const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
// Android: Chrome there has its own speech engine (Google), its own settings for the mic, and its own way to install the app.
const isAndroid=/Android/i.test(navigator.userAgent||'');
// Android voices can report their language as ru_RU instead of ru-RU.
const voiceLang=v=>String(v.lang||'').replace('_','-');
// Thinking time. A pause after the start of a line keeps listening (up to THINK_PAUSE seconds in one session, then fresh
// sessions that remember what was said) instead of judging half a line. After THINK_TRIES quiet sessions the line is checked as said.
// Before any words, SILENT_TRIES quiet sessions (about 9 s each) pass before the rehearsal stops to wait for a tap.
const THINK_PAUSE=6,THINK_TRIES=3,SILENT_TRIES=5;
try{navigator.permissions?.query({name:'microphone'}).then(status=>{micReady=status.state==='granted';status.onchange=()=>{micReady=status.state==='granted';};}).catch(()=>{});}catch{}
let restoring=false;function persist(){if(restoring)return;if(data.scenes?.[data.activeScene])data.scenes[data.activeScene].index=data.index;try{localStorage.setItem('cue-v1',JSON.stringify(data));}catch{storageFailed=true;$('storage-notice').textContent=t('Browser storage is unavailable. Export your script to keep a copy.');}}
// Several plays. The open play lives in data (saved as cue-v1, as before); the others wait in cue-plays with their own role, scene, progress and speech language.
// Your line: your character's, or a group's you belong to («ДЕТИ» when you play САРА).
function isMine(line){if(!line)return false;if(line.speaker===data.role)return true;const g=data.castInfo&&data.castInfo[line.speaker];return !!(g&&Array.isArray(g.members)&&g.members.includes(data.role));}
const PLAY_KEYS=['title','script','playText','cast','scenes','activeScene','index','role','language','voice','languageManual','castInfo'];
const newPlayId=()=>'p'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
let library={others:[]};try{const saved=JSON.parse(localStorage.getItem('cue-plays'));if(saved&&Array.isArray(saved.others))library.others=saved.others.filter(p=>p&&p.id&&Array.isArray(p.scenes)&&p.scenes.length);}catch{}
if(!data.playId)data.playId=newPlayId();
let addingPlay=false;
function writeLibrary(){try{localStorage.setItem('cue-plays',JSON.stringify(library));return true;}catch{storageFailed=true;$('storage-notice').textContent=t('Browser storage is full or unavailable. Save a backup, then delete a play you no longer need.');return false;}}
function playOf(source){const play={};for(const k of PLAY_KEYS)if(k in source)play[k]=source[k];return play;}
function stashActive(){persist();library.others=library.others.filter(p=>p.id!==data.playId);library.others.unshift({id:data.playId,...playOf(data)});}
// The open play goes to the saved list before another replaces it; if that save fails, nothing is replaced (the open play would be lost).
function stashAndSave(){stashActive();if(writeLibrary())return true;library.others=library.others.filter(p=>p.id!==data.playId);return false;}
function loadPlayIntoPage(){data.activeScene=Math.max(0,Math.min(Math.floor(Number(data.activeScene))||0,data.scenes.length-1));data.script=data.scenes[data.activeScene].script;try{lines=sceneLines(data.scenes[data.activeScene]);}catch{lines=[];}data.index=Math.max(0,Math.min(Math.floor(Number(data.scenes[data.activeScene].index))||0,lines.length));roles=playRoles();if(!roles.length)roles=['ACTOR'];if(!roles.includes(data.role))data.role=roles[0];$('title-input').value=data.title;$('script-input').value=data.playText;$('cast-input').value=data.cast.join('\n');$('language').value=data.language;populateVoices();sceneEnd=false;feedback();}
function switchPlay(id){const next=library.others.find(p=>p.id===id);if(!next)return;pause();if(!stashAndSave()){$('script-message').textContent=t('Browser storage is full or unavailable. Save a backup, then delete a play you no longer need.');showView('script');return;}library.others=library.others.filter(p=>p.id!==id);for(const k of PLAY_KEYS)delete data[k];Object.assign(data,{title:'',cast:[],language:data.language,voice:'',languageManual:false},next);data.playId=id;writeLibrary();loadPlayIntoPage();setAdding(false);render();showView('rehearse');}
function deletePlay(id){const play=id===data.playId?data:library.others.find(p=>p.id===id);if(!play)return;if(window.confirm&&!window.confirm(t('Delete “{title}” and its progress?',{title:play.title||t('Untitled play')})))return;if(id===data.playId){if(!library.others.length)return;const next=library.others[0];library.others=library.others.filter(p=>p.id!==next.id);pause();for(const k of PLAY_KEYS)delete data[k];Object.assign(data,{title:'',cast:[],voice:'',languageManual:false},next);data.playId=next.id;loadPlayIntoPage();}else library.others=library.others.filter(p=>p.id!==id);writeLibrary();render();renderPlays();}
function renderPlays(){const all=[{id:data.playId,title:data.title,scenes:data.scenes,current:true},...library.others];$('play-list').replaceChildren(...all.map(p=>{const li=document.createElement('li');li.className='play-row'+(p.current&&!addingPlay?' current':'');const open=document.createElement('button');open.type='button';open.className='play-open';const name=document.createElement('span');name.className='play-title';name.textContent=p.title||t('Untitled play');const meta=document.createElement('span');meta.className='play-meta';meta.textContent=p.current?t('Open now'):t('{n} scenes',{n:p.scenes.length});open.append(name,meta);open.onclick=()=>p.current?(setAdding(false),showView('rehearse')):switchPlay(p.id);li.append(open);if(all.length>1){const del=document.createElement('button');del.type='button';del.className='play-delete';del.textContent='×';del.setAttribute('aria-label',t('Delete “{title}”',{title:p.title||t('Untitled play')}));del.onclick=()=>deletePlay(p.id);li.append(del);}return li;}));$('change-play').hidden=!library.others.length&&!starterList().length;renderStarter();}
// Ready scenes: classic public-domain plays (starter.js lists them, starter/<id>.json holds the text). Opening one copies it into Your plays.
const starterList=()=>Array.isArray(window.CueStarter)?window.CueStarter:[];const starterId=id=>'starter-'+id;
const roleName=n=>n.toLocaleLowerCase().replace(/(^|[\s-])(\p{L})/gu,(m,a,b)=>a+b.toLocaleUpperCase());
function renderStarter(){const list=starterList();if(!$('starter-list'))return;$('starter').hidden=!list.length;const ui=window.CueI18n?.lang==='ru'?'ru':'en';
 const groups=[ui,ui==='ru'?'en':'ru'].map(lang=>({lang,items:list.filter(p=>p.lang===lang)})).filter(g=>g.items.length);
 $('starter-list').replaceChildren(...groups.map(g=>{const box=document.createElement('div');const label=document.createElement('div');label.className='starter-lang';label.textContent=g.lang==='ru'?t('In Russian'):t('In English');const ol=document.createElement('ol');ol.className='play-list starter-plays';
  ol.replaceChildren(...g.items.map(p=>{const li=document.createElement('li');li.className='play-row';const open=document.createElement('button');open.type='button';open.className='play-open starter-open';const text=document.createElement('span');text.className='starter-text';
   const name=document.createElement('span');name.className='play-title';name.textContent=p.title;const who=document.createElement('span');who.className='starter-meta';who.textContent=[p.author,p.roles.filter(r=>r.lines>=3).map(r=>roleName(r.name)).join(', ')].join(' · ');text.append(name,who);
   const id=starterId(p.id),state=document.createElement('span');state.className='play-meta';state.textContent=id===data.playId?t('Open now'):library.others.some(o=>o.id===id)?t('In your plays'):p.scenes>1?t('{n} scenes',{n:p.scenes}):'';
   open.append(text,state);open.onclick=()=>openStarter(p);li.append(open);return li;}));box.append(label,ol);return box;}));}
async function openStarter(item){const id=starterId(item.id),say=m=>{$('starter-message').textContent=m;};say('');if(id===data.playId){setAdding(false);showView('rehearse');return;}
 if(!library.others.some(p=>p.id===id)){say(t('Opening…'));let play;try{const r=await fetch('starter/'+item.id+'.json');if(!r.ok)throw Error(r.status);play=await r.json();if(!Array.isArray(play.scenes)||!play.scenes.length)throw Error('empty');}catch{say(t('Couldn’t open this play. Check the internet and try again.'));return;}say('');
  const head=String(play.language).startsWith('ru')?'Сцена':'Scene',scenes=play.scenes.map(s=>({title:s.title,script:s.script,kind:'dialogue',index:0}));
  if(library.others.some(p=>p.id===id)||id===data.playId)return;
  library.others.push({id,title:play.title,playText:scenes.map((s,i)=>`${head} ${i+1}. ${s.title}\n${s.script}`).join('\n\n'),cast:[...play.cast],castInfo:play.castInfo||{},scenes,activeScene:0,index:0,script:scenes[0].script,role:play.cast[0],language:play.language,voice:'',languageManual:false});}
 switchPlay(id);if(data.playId===id)goToOwnScene();}
function setAdding(on){addingPlay=on;$('adding-note').hidden=!on;$('add-play').hidden=on;if(on){$('title-input').value='';$('script-input').value='';$('cast-input').value='';$('script-message').textContent='';$('pdf-status').textContent=t('Text-based PDFs and Word .docx files up to 25 MB. For scanned PDF pages, run text recognition (OCR) before importing.');}else{$('title-input').value=data.title;$('script-input').value=data.playText;$('cast-input').value=data.cast.join('\n');}renderPlays();}
// Speech log: what the mic and voice did, kept across reloads so a stop on the iPhone can be traced. Settings → Speech log → Copy.
let speechLog=[];try{const saved=JSON.parse(localStorage.getItem('cue-speech-log'));if(Array.isArray(saved))speechLog=saved;}catch{}
function slog(message){const d=new Date();const stamp=d.toTimeString().slice(0,8)+'.'+String(d.getMilliseconds()).padStart(3,'0');speechLog.push(stamp+'  '+message);if(speechLog.length>500)speechLog=speechLog.slice(-500);try{localStorage.setItem('cue-speech-log',JSON.stringify(speechLog));}catch{}}
function feedback(message='',error=false){if(message)slog((error?'SCREEN (error): ':'screen: ')+message.split('\n')[0]);mismatchShown=false;$('feedback').textContent=message;$('feedback').classList.toggle('error',error);}
function stopAudio(){slog('stop audio');closeLong();spokenHint={key:'',upTo:0};runId++;clearTimeout(advanceTimer);clearTimeout(retryTimer);pendingAdvance=false;partialSpeech='';silenceRetries=0;deafRetries=0;captureRetries=0;if(recognition){const old=recognition;recognition=null;old.onresult=old.onerror=null;old.onend=()=>{if(lastSession&&lastSession.rec===old)lastSession.ended=true;};try{old.stop();}catch{}}quietVoice();window.CueVoices?.stop();activeUtterance=null;speaking=false;document.body.classList.remove('listening');}
function pause(){if(running)slog('pause');running=false;stopAudio();if(snip)endSnip(true);render();}
let currentView='rehearse';function showView(name){pause();document.querySelectorAll('.view').forEach(el=>el.hidden=el.id!==name);document.querySelectorAll('.nav').forEach(el=>el.classList.toggle('active',el.dataset.view===name));currentView=name;$('crumb').textContent=t({rehearse:'Rehearse',script:'Script',settings:'Settings'}[name]);window.scrollTo({top:0,behavior:'smooth'});}
function render(){if(snip&&!running)endSnip();try{warmVoices();}catch{}const scene=data.scenes[data.activeScene],needsReview=scene.kind==='review',directionsOnly=['directions','review'].includes(scene.kind),line=lines[data.index],mine=line?.speaker===data.role,complete=!line&&!directionsOnly;
 $('play-title').textContent=data.title;renderScenes();$('line-count').textContent=needsReview?t('REVIEW NEEDED'):directionsOnly?t('STAGE DIRECTIONS'):complete?t('SCENE COMPLETE'):snip?t('Said right: {n}',{n:snip.reps}):`${data.index+1} / ${lines.length}`;
 $('speaker').textContent=needsReview?t('TEXT KEPT · NEEDS REVIEW'):directionsOnly?t('STAGE DIRECTIONS ONLY'):complete?t('SCENE DONE'):`${line.speaker}${mine?t(' · YOU'):''}`;
 $('current-line').textContent=directionsOnly?(scene.script.replace(/[\[\]]/g,'')||t('No text was extracted for this scene. Check the original PDF.')):complete?t('You know this scene.'):line.text;$('current-line').classList.toggle('directions-only',directionsOnly);{const longMine=!directionsOnly&&!complete&&!!line&&isMine(line)&&line.text.length>140;$('current-line').classList.toggle('long-mine',longMine);$('hint-text').classList.toggle('long-mine',longMine);}$('current-line').classList.toggle('long-partner',!directionsOnly&&!complete&&!!line&&!isMine(line)&&line.text.length>220);
 // Hint: a stuck actor can reveal the first words or hear the cue again without leaving focus mode.
 const hintKey=data.activeScene+':'+data.index;if(hint.key!==hintKey)hint={key:hintKey,words:0,open:false};const cueBefore=mine&&!(snip&&snip.from>0)&&data.index>0&&!isMine(lines[data.index-1])?lines[data.index-1]:null,canHint=running&&mine&&!pendingAdvance&&!speaking&&(hideOn()||!!cueBefore);
 $('hint').hidden=!canHint;$('hint').setAttribute('aria-expanded',String(canHint&&hint.open));$('hint-menu').hidden=!(canHint&&hint.open);$('hint-words').hidden=!hideOn();$('hint-words').textContent=hint.words?t('More words'):t('First words');$('hint-cue').hidden=!cueBefore;
 const hintWords=mine&&hint.words?line.text.split(/\s+/):[];$('hint-text').hidden=!hintWords.length;$('hint-text').textContent=hintWords.slice(0,hint.words).join(' ')+(hint.words<hintWords.length?' …':'');$('hidden-copy').hidden=!!hintWords.length;
 $('current-line').hidden=!!(mine&&hideOn());$('hidden-line').hidden=!(mine&&hideOn());paintHeard();$('stage-direction').textContent=line?.direction?t('Stage direction')+'\n'+line.direction.replace(/\]\s*\[/g,'\n').replace(/[\[\]]/g,''):'';
 $('stage-tag').textContent=t(needsReview?'CHECK THIS SCENE’S TEXT':directionsOnly?'NO DIALOGUE IN THIS SCENE':complete?'SCENE COMPLETE':running?(snip&&speaking?'LISTEN':recognition?'● LISTENING':mine?'YOUR TURN':'PARTNER SPEAKING'):'READY WHEN YOU ARE');
 const prev=mine&&data.index>0?lines[data.index-1]:null,showCue=!!prev&&!isMine(prev)&&!(snip&&snip.from>0);$('cue-line').hidden=!showCue;$('cue-speaker').textContent=showCue?t('CUE · ')+prev.speaker:'';$('cue-text').textContent=showCue?prev.text:'';
 $('stage-card').dataset.turn=needsReview||directionsOnly?'idle':complete?'done':pendingAdvance?'correct':recognition?'listening':running?(mine?'mine':'partner'):'idle';
 $('start').disabled=directionsOnly&&data.activeScene===data.scenes.length-1;$('restart').hidden=running||!(data.index>0&&!complete);$('start').innerHTML=directionsOnly?(data.activeScene<data.scenes.length-1?`→ <span>${t('Next scene')}</span>`:`✓ <span>${t('End of play')}</span>`):running?`Ⅱ <span>${t('Pause')}</span>`:`<span class="start-main">▶ <span>${t(complete?'Start again':data.index?'Resume':'Start rehearsal')}</span></span>`+(data.scenes.length>1?`<small class="start-scene"></small>`:'');
 {const small=$('start').querySelector?.('.start-scene');if(small)small.textContent=scene.title;}$('listen').disabled=!mine||speaking||pendingAdvance;$('listen').textContent=t(recognition?'● Listening… ↻':'🎙 Speak');$('hear-line').hidden=!directionsOnly||running;$('hear-line').textContent=t(needsReview?'♫ Hear text':'♫ Hear direction');$('typed-form').hidden=!(data.typeLines&&running&&mine);$('typed').disabled=!mine||pendingAdvance;$('typed-form').querySelector('button').disabled=!mine||pendingAdvance;
 $('role').replaceChildren(...roles.map(r=>{const o=document.createElement('option');o.value=r;o.textContent=r;return o;}));$('role').value=data.role;
 $('hide-toggle').setAttribute('aria-checked',String(data.hide));$('pocket-toggle').setAttribute('aria-checked',String(!!data.pocket));
 // While running, the page shows only the lines (see body.rehearsing in style.css).
 const focus=running||sceneEnd||reading;document.body.classList[reading?'add':'remove']('reading');$('reader').hidden=!reading;if(reading)renderReader();$('back-line').hidden=!running||!!data.pocket||data.index<1||!!drill||!!snip;$('read-scene').hidden=running||directionsOnly||!lines.length;$('learn-open').hidden=directionsOnly||!lines.some(l=>isMine(l));document.body.classList[reading&&learning?'add':'remove']('learning');document.body.classList[focus?'add':'remove']('rehearsing');document.body.classList[sceneEnd?'add':'remove']('scene-ended');document.body.classList[!focus&&directionsOnly?'add':'remove']('show-stage');$('scene-end').hidden=!sceneEnd;if(sceneEnd)renderEnd();persist();syncWakeLock();syncPocket();
}
// Keep the screen on while rehearsing: the page pauses itself when hidden,
// so iPhone auto-lock would otherwise end a hands-free run.
let wakeLock=null,wakeLockPending=false;
function syncWakeLock(){const want=running&&!document.hidden;if(want&&!wakeLock&&!wakeLockPending&&navigator.wakeLock){wakeLockPending=true;navigator.wakeLock.request('screen').then(lock=>{wakeLockPending=false;if(!running){lock.release().catch(()=>{});return;}wakeLock=lock;lock.addEventListener('release',()=>{if(wakeLock===lock)wakeLock=null;});}).catch(()=>{wakeLockPending=false;});}else if(!want&&wakeLock){const lock=wakeLock;wakeLock=null;lock.release().catch(()=>{});}}
// Hands-free mode while running: a guard ignores stray taps in the pocket (press and hold pauses).
let pocketScreen=false;function syncPocket(){const want=running&&!!Pocket()&&!document.hidden;document.body.classList[want?'add':'remove']('pocket');if(want!==pocketScreen){pocketScreen=want;window.CuePocket?.screen(want);}}
// iPhone, outside hands-free: hands-free runs kept going because a tone (or a spoken hint) plays between the partner's voice and the mic, which keeps Safari's audio and mic awake. Play the same tones softly here.
const iPhoneWeb=!isAndroid&&(/iPhone|iPad|iPod/.test(navigator.userAgent||'')||(/Macintosh/.test(navigator.userAgent||'')&&navigator.maxTouchPoints>1));
const softTones=()=>!data.pocket&&iPhoneWeb&&!window.CuePocketNative&&!!window.CuePocket&&data.softTones!==false&&!longMode();
function cueTone(kind,then){if(Pocket())return pocketTone(kind,then);if(!softTones()){then?.();return;}slog('tone: '+kind+' (soft)');window.CuePocket.play(kind,then,0.4);}
function pocketTone(kind,then){const P=Pocket();if(!P){then?.();return;}slog('tone: '+kind);P.play(kind,then);}
function pocketFinale(){const P=Pocket();if(!P)return;pocketTone('done',()=>{const next=nextOwnScene(),ru=data.language.startsWith('ru'),done=P.phrase('done',data.language)||'';const text=next<0||next===data.activeScene?done:next<data.activeScene?done+' '+(ru?'Это была ваша последняя сцена.':'That was your last scene.'):done+' '+(ru?'Дальше: ':'Next: ')+data.scenes[next].title.replace(/[.\s]+$/,'')+'.';if(text.trim()&&!running)speak(text.trim());});}
// Stuck for good (hints used up, or no sound at all): stop, and say so out loud.
function pocketPause(){const P=Pocket();pause();feedback(t('Paused. Tap Start when you’re ready to go on.'),true);pocketTone('pause',()=>{const text=P?.phrase('pause',data.language);if(text&&!running)speak(text);});}
// Spoken hints: after a quiet spell the next few words of the line are spoken. Staying quiet makes the next hint longer, up to the whole line.

function nextHint(l,said){markTrouble();const key=data.activeScene+':'+data.index;if(spokenHint.key!==key)spokenHint={key,upTo:0};const words=l.text.split(/\s+/);if(spokenHint.upTo>=words.length)return '';const from=said?Math.min(CueCore.progress(l.text,said).heard,words.length-1):0;const to=Math.min(words.length,Math.max(from,spokenHint.upTo)+3);spokenHint.upTo=to;hint.words=Math.max(hint.words,to);return words.slice(from,to).join(' ');}
// A missed line in hands-free mode: 1st miss → the cue again, 2nd → your line read aloud, 3rd → read aloud and the scene moves on.
function pocketMiss(lineIndex,token,resume){markTrouble(lineIndex);const P=Pocket(),l=lines[lineIndex],key=data.activeScene+':'+lineIndex;const ok=()=>token===runId&&lineIndex===data.index&&running;const say=(text,then)=>{if(!speak(text,then))then();};
 spokenHint={key:'',upTo:0};if(pocketMisses.key!==key)pocketMisses={key,count:0};const step=P.afterMiss(++pocketMisses.count);slog('hands-free: miss '+pocketMisses.count+' → '+step);
 pocketTone('wrong',()=>{if(!ok())return;if(step==='cue')cueAgain(()=>{if(ok())resume();});else if(step==='say-line')say(l.text,()=>{if(ok())resume();});else say(l.text,()=>{if(ok())pocketTone('next',()=>{if(ok())advance();});});});}
const VOICE_SILENT=isAndroid?5000:2500;
// iPhone sometimes accepts an utterance and never plays it (no onstart). Then the scene stalled. Speak it once more, and if it's still silent, go on: the line is on screen.
// What the voice says: the words only. Quotes, brackets and signs like < > * / are read aloud by some voices («кавычка открывается»).
function spokenText(text){return String(text).replace(/&(?:quot|lt|gt|amp|nbsp|laquo|raquo);/g,' ').replace(/[«»"“”„‟<>‹›*_#~^`|\\/{}\[\]=+@]/g,' ').replace(/(^|[^\p{L}])['‘’]|['‘’](?![\p{L}])/gu,'$1 ').replace(/&/g,' ').replace(/[^\S\n][-‐‑–—]+[^\S\n]/g,', ').replace(/[^\S\n]+([,.!?;:…])/g,'$1').replace(/([,.!?;:…]),/g,'$1').replace(/[^\S\n]+/g,' ').replace(/ ?\n ?/g,'\n').trim();}
function speak(text,onDone,attempt=0){text=spokenText(text);if(!window.speechSynthesis){feedback(t('Spoken cues are unavailable in this browser. Read the cue on screen.'),true);return false;}const id=runId;const waited=quietVoice();const u=new SpeechSynthesisUtterance(text);activeUtterance=u;u.lang=data.language;u.rate=Number(data.pace);const selected=voices.find(v=>v.voiceURI===data.voice)||voices.find(v=>voiceLang(v)===data.language)||voices.find(v=>voiceLang(v).startsWith(data.language.split('-')[0]));if(selected)u.voice=selected;speaking=true;render();slog('voice: speak «'+text.slice(0,40)+'»'+(waited?' after 250 ms':'')+(attempt?' (again)':''));let started=false,late=null,t0=0;
 // iPhone sometimes reports the end of a short line many seconds late, and the rehearsal sat waiting. Go on once the line has had ample time; word events from the voice push that moment back.
 const done=()=>{clearTimeout(late);activeUtterance=null;speaking=false;render();onDone?.();},wait=ms=>{clearTimeout(late);late=setTimeout(()=>{if(id!==runId||activeUtterance!==u)return;slog('voice: no end reported, going on');activeUtterance=null;try{window.speechSynthesis.cancel();}catch{}setTimeout(()=>{if(id===runId)done();},250);},ms);};
 const silent=setTimeout(()=>{if(started||id!==runId||activeUtterance!==u)return;activeUtterance=null;if(!attempt){slog('voice: silent for '+VOICE_SILENT/1000+' s, speaking again');window.speechSynthesis.cancel();setTimeout(()=>{if(id===runId)speak(text,onDone,1);},300);}else{slog('voice: still silent, going on');speaking=false;render();onDone?.();}},VOICE_SILENT);
 u.onstart=()=>{t0=Date.now();started=true;voiceUnlocked=true;if(longRec)voicePlayed=true;slog('voice: onstart');wait(3000+text.length*120/(u.rate||1));};u.onboundary=()=>{if(started&&activeUtterance===u)wait(Math.max(3000,3000+text.length*120/(u.rate||1)-(Date.now()-t0)));};u.onend=()=>{slog('voice: onend'+(id!==runId||activeUtterance!==u?' (old)':''));clearTimeout(silent);if(id!==runId||activeUtterance!==u)return;done();};u.onerror=e=>{slog('voice: onerror '+(e&&e.error));clearTimeout(silent);clearTimeout(late);if(id!==runId||activeUtterance!==u)return;activeUtterance=null;speaking=false;running=false;render();feedback(t('The voice stopped. Tap Resume to try again.'),true);};voiceAudio(true);if(waited)setTimeout(()=>{if(id===runId&&activeUtterance===u)window.speechSynthesis.speak(u);},250);else window.speechSynthesis.speak(u);return true;}
// On iPhone, cancel() straight before speak() can make the next line silent. Cancel only when something is actually playing, and say whether the caller should wait a moment.
// Character voices (voices.js): a partner line whose natural voice is ready plays as audio; otherwise the device voice reads it.
function speakAs(who,text,onDone){const V=window.CueVoices,said=typeof spokenText==='function'?spokenText(text):text,clips=V&&who?V.readyFor(who,said):null;if(!clips)return speak(text,onDone);
 const id=runId;quietVoice();V.stop();const mine={natural:who};activeUtterance=mine;speaking=true;render();voiceAudio(true);slog('voice: '+who+' («'+V.voiceOf(who)+'») «'+said.slice(0,40)+'»');
 const live=()=>id===runId&&activeUtterance===mine;
 V.playClips(clips,Number(data.pace)||1,{start:()=>{voiceUnlocked=true;slog('voice: natural onstart');},end:()=>{slog('voice: natural onend');if(!live())return;activeUtterance=null;speaking=false;render();onDone?.();},
  fail:why=>{slog('voice: natural failed ('+why+'), device voice instead');if(!live())return;activeUtterance=null;speaking=false;if(!speak(text,onDone)){render();onDone?.();}}},V.tuneOf(who));return true;}
// Make the scene's partner lines (and the next scene's) into audio ahead of time.
let warmKey='';function warmVoices(){const V=window.CueVoices;if(!V||!V.on())return;const key=[data.playId,data.activeScene,data.role,data.language,data.cast.join('|')].join('\n');if(key===warmKey)return;warmKey=key;
 V.setPlay({id:data.playId,lang:data.language,cast:roles,info:data.castInfo||{}});const said=text=>typeof spokenText==='function'?spokenText(text):text,items=[];
 for(const at of [data.activeScene,data.activeScene+1]){const scene=data.scenes[at];if(!scene)continue;let ls=[];try{ls=sceneLines(scene);}catch{}for(const l of ls)if(!isMine(l))items.push({who:l.speaker,text:said(l.text)});}
 V.warm(items);}
window.CueVoiceLog=m=>slog(m);
function quietVoice(){const s=window.speechSynthesis;if(!s||!(s.speaking||s.pending))return false;slog('voice: cancel (was playing)');s.cancel();return true;}
function advance(){pendingAdvance=false;partialSpeech='';silenceRetries=0;deafRetries=0;captureRetries=0;if(snip){trouble.delete(snip.at);snip.reps++;snip.said=false;freshTry();$('typed').value='';feedback();render();if(running)playCurrent();return;}const done=lines[data.index];if(done&&isMine(done)){setHard(data.index,trouble.has(data.index));trouble.delete(data.index);}data.index=drill?drillNext(data.index):data.index+1;$('typed').value='';feedback();render();if(running)playCurrent();}
function playCurrent(){if(snip&&running&&!snip.said){snip.said=true;if(snip.reps<SNIP_SHOWN){render();feedback(t('Listen, then say it.'));if(speakAs(data.role,snip.text,()=>{if(running)playCurrent();}))return;}}if(!running||data.index>=lines.length){const finished=running&&lines.length>0&&data.index>=lines.length;running=false;if(finished){if(!drill)data.scenes[data.activeScene].done=data.role;drillDone=!!drill;drill=null;sceneEnd=true;}render();if(finished)pocketFinale();return;}const l=lines[data.index];if(!isMine(l)){if(!speakAs(l.speaker,l.text,()=>{if(running)advance();})){running=false;render();}}else{render();feedback(t('Your turn. Say your line.'));if(autoMic()){if(longMode())beginTurn();else if(isAndroid&&data.index>0&&!isMine(lines[data.index-1])){const token=runId,at=data.index;retryTimer=setTimeout(()=>{if(token===runId&&at===data.index&&running)listen(true);},350);}else listen(true);}}}
// early: the whole line was heard while the mic is still open. The tone plays now and the scene moves on as soon as
// the listening session ends by itself (stopping it early left the next voice or mic silent on iPhone).
function check(transcripts,early=false){const l=lines[data.index];if(!l||!isMine(l)||pendingAdvance)return;const correct=transcripts.some(t=>CueCore.matches(l.text,t));if(correct){pendingAdvance=true;partialSpeech='';cueTone('correct');feedback(t('Correct ✓'));render();if(early)return;const token=runId;advanceTimer=setTimeout(()=>{if(token===runId)advance();},450);}else showMismatch(l.text,transcripts);}
// Mark what didn't match so an actor can tell a forgotten word from a misheard one. Hidden lines show blanks, not the missing words.
function showMismatch(expected,transcripts){markTrouble();const heard=transcripts.filter(t=>t&&t.trim());const prompt=hideOn()?(t(running?' Tap Hint for the first words.':' Reveal the line if you need a prompt.')):'';
 const ops=heard.map(t=>CueCore.diffWords(expected,t)).sort((a,b)=>a.filter(o=>o.type!=='same').length-b.filter(o=>o.type!=='same').length)[0]||[];
 if(!ops.some(o=>o.type==='same')){feedback(`${t('Not quite — stay with this line.')}\n${t('Heard:')} “${heard[0]||'…'}”\n${t('Try the whole line again.')}${prompt}`,true);if(running)$('feedback').append(countItButton());mismatchShown=true;return;}
 const words=ops.map(o=>{const el=document.createElement(o.type==='extra'?'s':'span');el.className='diff-'+o.type;if(o.type==='extra')el.textContent=o.actual;else{el.textContent=o.type!=='same'&&hideOn()?'____':o.expected;if(o.type==='changed'){const said=document.createElement('s');said.textContent=o.actual;el.append(' ',said);}}return el;});
 const line=document.createElement('p');line.className='diff-line';for(const el of words)line.append(el,' ');const head=document.createElement('b');head.textContent=t('Not quite — stay with this line.');const legend=document.createElement('small');legend.textContent=t('Underlined: missed. Struck through: heard instead.')+prompt;
 feedback('',true);$('feedback').replaceChildren(head,line,legend);if(running)$('feedback').append(countItButton());mismatchShown=true;}
// Recognition sometimes can't hear a word right however clearly it's said («разит» → «рящий тормозит»). The actor knows they said it: let them count it and go on.
function countItButton(){const b=document.createElement('button');b.className='count-it';b.type='button';b.textContent=t('I said it right ✓ Count it');b.onclick=()=>{const l=lines[data.index];if(!running||!l||!isMine(l)||pendingAdvance)return;stopAudio();feedback();advance();};return b;}
// Safari asks for the microphone the first time listening starts, after the partner's first cue. An earlier open-and-abort mic check at Start is gone: killing sessions is what broke listening on iPhone.
function askForMic(then){then();}
// One long listening session (iPhone). Opening and closing a session for every line makes Safari's mic go deaf and, with it, the partner's voice. Another rehearsal app that keeps its voice working on iPhone listens differently, so here the mic opens once per run and stays open: what's heard while the partner speaks is ignored, and a line is checked from what's heard on the actor's turn.
// iPhone plays speechSynthesis only after it has been started once from a tap. When the scene opens with the actor's own line, the first partner line used to be spoken later, outside any tap, and stayed silent. So a tap that doesn't speak anything itself plays a silent utterance to unlock the voice.
let voiceUnlocked=false;
function unlockVoice(){if(voiceUnlocked||speaking||!window.speechSynthesis)return;try{const u=new SpeechSynthesisUtterance('а');u.volume=0;u.rate=2;u.lang=data.language;u.onstart=()=>{voiceUnlocked=true;slog('voice: unlocked by tap');};u.onerror=e=>slog('voice: unlock error '+(e&&e.error));slog('voice: unlocking (silent utterance in the tap)');window.speechSynthesis.speak(u);}catch(err){slog('voice: unlock threw '+(err&&err.message));}}
// Off by default everywhere: on Lena's iPhone (2026-11-11) a fresh session per line hears reliably once the voice is unlocked in the Start tap, while one open session goes deaf when the partner's voice plays.
// iPhone: after the mic has been on, Safari can keep its audio in call mode, and the partner's voice comes out quietly (sometimes from the earpiece). Ask for media playback while the partner speaks, and hand the audio back before the mic opens.
function voiceAudio(play){const a=navigator.audioSession;if(!a||isAndroid||longMode()||data.loudVoice===false)return;if(play&&(recognition||longRec))return;const want=play?'playback':'auto';try{if(a.type!==want){a.type=want;slog('audio session: '+want+(play?' for the voice':' for the mic'));}}catch(err){slog('audio session: could not set '+want+' ('+(err&&err.message)+')');}}
function longMode(){return !!Recognition&&!isAndroid&&autoMic()&&data.longSession===true;}
let deafTimer=null,longRec=null,longText='',turnFrom=-1,turnStartedAt=0,quietTimer=null,longRestarts=0;
// Thinking time in the one-session mode. What was said earlier in the turn is kept in turnCarry when the mic restarts or a hint is
// spoken, so a pause never throws away the start of the line. A start that fits the line waits: in hands-free mode a spoken hint
// comes after HINT_AFTER ms of quiet; otherwise the half line is checked after JUDGE_AFTER ms so the missing words show.
let turnCarry='',thinkTimer=null;const HINT_AFTER=5000,JUDGE_AFTER=15000;
// On iPhone the partner's voice, once it really plays, can leave the open mic deaf without closing it (seen in Lena's log, 2026-11-11).
// voicePlayed: the voice has played over this session and nothing has been heard since. Then a quiet mic is reopened after DEAF_SOON
// instead of DEAF_LATE. A session we are closing is marked `closing`: iOS flushes its old words again on stop(), and they must not be judged.
let voicePlayed=false;const DEAF_SOON=2500,DEAF_LATE=10000;
function armDeaf(){clearTimeout(deafTimer);const token=runId,wait=voicePlayed?DEAF_SOON:DEAF_LATE;deafTimer=setTimeout(()=>{const rec=longRec;if(token!==runId||turnFrom<0||!rec||rec.closing||speaking)return;slog('no speech heard for '+wait/1000+' s'+(voicePlayed?' after the voice':'')+': reopening the mic');reopenLong();},wait);}
function reopenLong(){const rec=longRec;if(!rec||rec.closing)return;rec.closing=true;voicePlayed=false;try{rec.stop();}catch{}const token=runId;
 // A deaf session may never report that it ended: drop it and open a new one anyway.
 setTimeout(()=>{if(token!==runId||longRec!==rec)return;slog('the old session did not end: opening a new one anyway');rec.onresult=rec.onerror=rec.onend=null;longRec=null;longText='';if(turnFrom>=0)turnFrom=0;if(running&&!speaking)openLong();},1500);}
// Experimental, iPhone: ask Safari to keep one play-and-record audio session, so the voice doesn't take the audio away from the mic. Session changes go to the speech log.
let audioSessionWatched=false;
function holdAudioSession(){const a=navigator.audioSession;if(!a){slog('audio session: API not available');return;}if(!audioSessionWatched){audioSessionWatched=true;try{a.onstatechange=()=>slog('audio session: '+a.state);}catch{}}
 const want=data.holdAudio===false||!longMode()?'auto':'play-and-record';try{if(a.type!==want)a.type=want;slog('audio session: type '+a.type+', '+a.state);}catch(err){slog('audio session: could not set type ('+(err&&err.message)+')');}}
function turnSaid(){return (turnCarry+' '+(turnFrom>=0?longText.slice(Math.min(turnFrom,longText.length)):'')).replace(/\s+/g,' ').trim();}
function openLong(){if(longRec||!running||!longMode())return;const rec=new Recognition();longRec=rec;voicePlayed=false;const sid=++sessionCount;longText='';if(turnFrom>=0)turnFrom=0;rec.lang=data.language;rec.continuous=true;rec.interimResults=true;slog('#'+sid+' start (one session for the scene)');
 rec.onstart=()=>{slog('#'+sid+' onstart');micReady=true;if(turnFrom>=0&&!speaking)armDeaf();};rec.onaudiostart=()=>slog('#'+sid+' onaudiostart');rec.onspeechstart=()=>slog('#'+sid+' onspeechstart');
 rec.onresult=e=>{if(longRec!==rec)return;if(rec.closing){slog('#'+sid+' onresult (ignored, closing)');return;}longRestarts=0;voicePlayed=false;clearTimeout(deafTimer);let text='';for(let i=0;i<e.results.length;i++)text+=e.results[i][0].transcript+' ';longText=text.replace(/\s+/g,' ').trim();const last=e.results[e.results.length-1];slog('#'+sid+' onresult '+(last.isFinal?'final':'interim')+(turnFrom<0?' (ignored, not your turn)':'')+': '+longText.slice(-60));onLongHeard();};
 rec.onerror=e=>{slog('#'+sid+' onerror '+e.error+(e.message?' ('+e.message+')':''));if(longRec!==rec)return;if(['not-allowed','service-not-allowed'].includes(e.error)){longRec=null;running=false;endTurn();render();feedback(isAndroid?t('Allow the microphone for this site in Chrome (tap the icon left of the address, then Permissions), then tap Start.'):t('Allow the microphone for this site in Safari settings, then tap Start.'),true);}};
 rec.onend=()=>{slog('#'+sid+' onend');if(longRec!==rec)return;longRec=null;if(turnFrom>=0)turnCarry=turnSaid();longText='';if(turnFrom>=0)turnFrom=0;if(speaking){slog('mic closed while the partner speaks; it reopens on your turn');return;}if(running&&longMode()){if(++longRestarts>5){endTurn();feedback(t('The microphone keeps stopping. Tap Speak to go on.'),true);return;}const token=runId;setTimeout(()=>{if(token===runId&&running&&!longRec)openLong();},300);}};
 try{rec.start();}catch(err){slog('#'+sid+' start() threw '+(err&&err.message));longRec=null;}}
function closeLong(){clearTimeout(quietTimer);clearTimeout(thinkTimer);clearTimeout(deafTimer);turnFrom=-1;if(!longRec)return;const rec=longRec;longRec=null;rec.onresult=rec.onerror=null;rec.onend=()=>slog('long session closed');try{rec.stop();}catch{}}
// keep: go on with the same attempt (after a spoken hint); otherwise a fresh attempt at the line.
function beginTurn(keep=false){clearTimeout(quietTimer);if(!keep){turnCarry='';spokenHint={key:'',upTo:0};}turnFrom=longText.length;turnStartedAt=Date.now();document.body.classList.add('listening');if(!mismatchShown)feedback(t(keep||partialSpeech?'Keep going…':'Listening… Say your line, then pause.'));render();if(!longRec)openLong();if(Pocket())armThink();
 // An open mic that hears nothing on the actor's turn is deaf: close it, and it reopens.
 armDeaf();}
// The mic may still be catching the partner's last words when the turn starts. Try the heard text also without leading words from the partner's cue.
function withoutCue(said){const prev=data.index>0?lines[data.index-1]:null;if(!prev||isMine(prev))return [said];const cue=new Set(CueCore.normalize(prev.text).split(' '));const words=said.split(/\s+/);let i=0;while(i<words.length-1&&cue.has(CueCore.normalize(words[i])))i++;return i?[said,words.slice(i).join(' ')]:[said];}
function endTurn(){clearTimeout(quietTimer);clearTimeout(thinkTimer);clearTimeout(deafTimer);turnFrom=-1;document.body.classList.remove('listening');}
function onLongHeard(){if(turnFrom<0)return;const l=lines[data.index];if(!l||!isMine(l)||speaking||pendingAdvance)return;
 // The partner's last words can arrive just after the voice ends: skip them.
 if(Date.now()-turnStartedAt<500){turnFrom=longText.length;return;}
 if(longText.length<turnFrom)turnFrom=0;clearTimeout(thinkTimer);const said=turnSaid();if(!said)return;const tries=withoutCue(said);
 heard={key:data.activeScene+':'+data.index,count:heardPrefix(l.text,said)};paintHeard();feedback(t('Listening…')+'\n“'+said+'”');
 if(tries.some(t=>CueCore.matches(l.text,t))){endTurn();check(tries);return;}
 clearTimeout(quietTimer);const token=runId,lineIndex=data.index;quietTimer=setTimeout(()=>{if(token!==runId||lineIndex!==data.index||turnFrom<0)return;const now=withoutCue(turnSaid());
  // A fair start of the line (a misheard word allowed) is the actor thinking: wait, don't judge.
  if(now.some(t=>CueCore.progress(l.text,t).partial)){feedback(t('Keep going…'));armThink();return;}
  missedTurn(now,token,lineIndex);},1800);}
function missedTurn(said,token,lineIndex){endTurn();check(said);if(pendingAdvance||!running)return;const again=()=>{if(token===runId&&running&&lineIndex===data.index)beginTurn();};if(Pocket())pocketMiss(lineIndex,token,again);else cueAgain(again);}
// After a quiet spell in the turn: a spoken hint (hands-free), or, after a long one, check the half line.
function armThink(){clearTimeout(thinkTimer);const token=runId,lineIndex=data.index;thinkTimer=setTimeout(()=>{const l=lines[lineIndex];if(token!==runId||lineIndex!==data.index||turnFrom<0||speaking||pendingAdvance||!l)return;const said=turnSaid();
  if(!Pocket()){if(said)missedTurn(withoutCue(said),token,lineIndex);return;}
  const text=nextHint(l,said);if(!text){pocketPause();return;}
  slog('hint: «'+text+'»');turnCarry=said;turnFrom=-1;clearTimeout(deafTimer);if(!speak(text,()=>{if(token===runId&&running&&lineIndex===data.index)beginTurn(true);}))beginTurn(true);},Pocket()?(spokenHint.key===data.activeScene+':'+lineIndex&&spokenHint.upTo>=(lines[lineIndex]?.text.split(/\s+/).length||0)?JUDGE_AFTER:HINT_AFTER):JUDGE_AFTER);}
// Start the next session only once the last one has really ended: on iOS a session started while the old one still holds the mic can't hear anything.
// iOS often goes deaf when listening restarts straight after a heard attempt, but listening after the partner's voice works. So after a wrong attempt the partner gives the cue again (or says «Ещё раз» on a first line), then the mic opens.
function cueAgain(then){const l=lines[data.index],cue=data.index>0&&!isMine(lines[data.index-1])?lines[data.index-1].text:'';const lang=data.language.split('-')[0];const text=cue||({ru:'Ещё раз.',uk:'Ще раз.',en:'Again.'}[lang]||'');if(!l||!text||!speakAs(cue?lines[data.index-1].speaker:'',text,then))then();}
function startWhenFree(go,waited=0){const last=lastSession;if(!last||last.ended||waited>=1500){go();return;}const token=runId;retryTimer=setTimeout(()=>{if(token===runId)startWhenFree(go,waited+150);},150);}
// Hands-free mode, one session per line (not iPhone): after a miss or a quiet session the actor hears what to do next.
function pocketRetry(lineIndex,wrong,token){const l=lines[lineIndex],ok=()=>token===runId&&lineIndex===data.index&&running;const again=()=>{if(ok())listen(true);};const wait=go=>{retryTimer=setTimeout(()=>startWhenFree(()=>{if(ok())go();}),400);};
 if(wrong){partialSpeech='';pocketMiss(lineIndex,token,()=>wait(again));return;}
 // The first quiet session just listens again; after that each one brings a spoken hint, and what was said before is kept.
 const text=nextHint(l,partialSpeech);if(!text){pocketPause();return;}slog('hint: «'+text+'»');wait(()=>{if(!speak(text,again))again();});}
function listen(automatic=false,pinged=false){
 if(!Recognition){feedback(isAndroid?t('Voice input isn’t available in this browser. Open Cue in Chrome, or type your line.'):t('Voice input isn’t available here. Open the app in Safari, or type your line.'),true);return;}
 if(longMode()&&running){const l=lines[data.index];if(l&&isMine(l)&&!speaking&&!pendingAdvance){slog('tap: listen again (one session)');beginTurn();}return;}
 if(automatic&&!pinged&&!recognition&&lines[data.index]?.speaker===data.role&&((Pocket()&&!partialSpeech&&!silenceRetries)||softTones())){const token=runId,lineIndex=data.index;cueTone('ready',()=>{if(token===runId&&lineIndex===data.index&&running)listen(true,true);});return;}
 if(!lines[data.index]||!isMine(lines[data.index])||speaking||pendingAdvance){slog('listen skipped'+(speaking?' (voice playing)':'')+(pendingAdvance?' (advancing)':''));return;}
 // A tap while listening starts over: stop the old session, then open a fresh one once it has ended.
 if(recognition){if(automatic){slog('listen skipped (already listening)');return;}slog('tap: stop the old session, then start again');const old=recognition;recognition=null;old.onresult=old.onerror=null;old.onend=()=>{if(lastSession&&lastSession.rec===old)lastSession.ended=true;};try{old.stop();}catch{}document.body.classList.remove('listening');clearTimeout(retryTimer);startWhenFree(()=>listen(false));return;}
 deafRetries=automatic?deafRetries:0;
 if(!running&&!automatic)running=true;
 clearTimeout(retryTimer);voiceAudio(false);const rec=new Recognition();recognition=rec;const session={rec,ended:false};lastSession=session;const sid=++sessionCount;slog('#'+sid+' start ('+(automatic?'auto':'tap')+'), line '+(data.index+1));rec.onsoundstart=()=>slog('#'+sid+' onsoundstart');rec.onspeechstart=()=>slog('#'+sid+' onspeechstart');rec.lang=data.language;rec.interimResults=true;rec.continuous=false;rec.maxAlternatives=5;
 const token=runId,lineIndex=data.index;heard={key:'',count:0,missed:[]};let early=false,earlyPrefix='',finals=[],interim='',failed=false,retryAllowed=true,ended=false,watchdog=null,audio=false,deaf=false,capture=false;
 const candidatesFor=rows=>{let combined=[partialSpeech],fresh=[''];for(const row of rows){combined=combined.flatMap(prefix=>row.map(text=>(prefix+' '+text).trim())).slice(0,25);fresh=fresh.flatMap(prefix=>row.map(text=>(prefix+' '+text).trim())).slice(0,25);}return [...new Set(partialSpeech?[...combined,...fresh]:combined)];};
 // iOS Safari can keep a session open without ever reporting results, which left the mic on but deaf. Stop a quiet session, and drop it if it won't stop.
 const arm=ms=>{clearTimeout(watchdog);watchdog=setTimeout(()=>{if(ended||recognition!==rec)return;slog('#'+sid+' watchdog: stop()');try{rec.stop();}catch{}watchdog=setTimeout(()=>{if(ended||recognition!==rec)return;slog('#'+sid+' watchdog: no onend, abort()');rec.onresult=rec.onerror=null;rec.onend=()=>{session.ended=true;};try{rec.abort();}catch{}finish();},1500);},ms);};
 rec.onaudiostart=()=>{slog('#'+sid+' onaudiostart');audio=true;audioEventsSeen=true;};
 rec.onstart=()=>{slog('#'+sid+' onstart');micReady=true;
  arm(9000);document.body.classList.add('listening');if(!mismatchShown)feedback(t(partialSpeech?'Keep going…':'Listening… Say your line, then pause.'));render();};
 rec.onresult=e=>{{const last=e.results[e.results.length-1];slog('#'+sid+' onresult '+(last.isFinal?'final':'interim')+': '+last[0].transcript);}if(token!==runId||lineIndex!==data.index)return;audio=true;deafRetries=0;captureRetries=0;const lineText=lines[lineIndex]?.text||'';interim='';finals=[];for(let i=0;i<e.results.length;i++){const result=e.results[i];if(result.isFinal)finals.push(Array.from(result).map(a=>a.transcript));else interim+=result[0].transcript;}
  const said=finals.map(a=>a[0]).join(' ')+' '+interim,progress=[CueCore.progress(lineText,said),...(partialSpeech?[CueCore.progress(lineText,partialSpeech+' '+said)]:[])].sort((a,b)=>b.heard-a.heard)[0];
  heard={key:data.activeScene+':'+lineIndex,count:progress.heard,missed:progress.missed};paintHeard();
  // Halfway through the line and pausing: the actor is remembering the rest, so wait longer before ending the attempt.
  arm(progress.partial?THINK_PAUSE*1000:3000);
  feedback(t('Listening…')+'\n“'+[partialSpeech,...finals.map(r=>r[0]),interim].filter(Boolean).join(' ')+'”');
  // Every word of the line heard: say so right away instead of waiting for the session to end.
  if(!pendingAdvance&&progress.heard>=lineText.split(/\s+/).length){const tries=[said.trim(),...(partialSpeech?[partialSpeech+' '+said.trim()]:[])];if(tries.some(x=>CueCore.matches(lineText,x))){slog('#'+sid+' whole line heard');early=true;earlyPrefix=partialSpeech;check(tries,true);}}
  // No stop() here: the session ends by itself a moment after a final result, and stopping it as it ends left the next voice line or session silent on iPhone.
 };
 rec.onerror=e=>{slog('#'+sid+' onerror '+e.error+(e.message?' ('+e.message+')':''));if(token!==runId||capture)return;failed=true;
  // Right after the app opens, iPhone can hand over a muted microphone ('Source is muted'). Open it again a moment later instead of stopping the rehearsal.
  if(e.error==='audio-capture'&&running&&captureRetries<2){capture=true;return;}
  // iOS reports a session that heard nothing as 'aborted' (No speech detected). Like no-speech, listen again instead of stopping the rehearsal.
  retryAllowed=['no-speech','aborted'].includes(e.error);if(!retryAllowed){running=false;partialSpeech='';}
  // Silence is thinking time, not a failure: keep the screen as it is and listen again.
  if(retryAllowed)return;
  const messages={'not-allowed':'Allow the microphone for this site in Safari settings, then tap Speak.','service-not-allowed':'Safari blocked automatic listening. Tap Speak, or type your line.','audio-capture':'The microphone isn’t available. Check it, then tap Speak.','network':'Check your internet connection, then tap Speak.',...(isAndroid?{'not-allowed':'Allow the microphone for this site in Chrome (tap the icon left of the address, then Permissions), then tap Speak.','service-not-allowed':'Chrome blocked automatic listening. Tap Speak, or type your line.'}:{}),'no-speech':'Didn’t catch that. Try again.','aborted':'Didn’t catch that. Try again.'};feedback(t(messages[e.error]||'Couldn’t recognize speech. Tap Speak to try again.'),true);
 };
 const finish=()=>{slog('#'+sid+' onend'+(ended||recognition!==rec?' (ignored)':'')+', finals '+finals.length+(failed?', failed':''));if(ended||recognition!==rec)return;ended=true;if(!deaf&&rec.onend===finish)session.ended=true;recognition=null;clearTimeout(watchdog);document.body.classList.remove('listening');if(token!==runId||lineIndex!==data.index)return;
  // The final result has the last word: if it no longer matches, judge it as usual.
  if(early&&pendingAdvance&&finals.length&&!(()=>{const said=finals.map(r=>r[0]).join(' ');return [said,earlyPrefix+' '+said].some(text=>CueCore.matches(lines[lineIndex].text,text));})()){slog('#'+sid+' final result differs from what was heard');early=false;pendingAdvance=false;partialSpeech=earlyPrefix;}
  if(early&&pendingAdvance){render();advanceTimer=setTimeout(()=>{if(token===runId&&lineIndex===data.index)advance();},250);return;}
  // iOS sometimes ends a session without marking anything final; what it heard is still the actor's line.
  if(!finals.length&&interim.trim())finals=[[interim.trim()]];
  if(capture){captureRetries++;slog('microphone was not ready: opening it again');render();retryTimer=setTimeout(()=>startWhenFree(()=>{if(token===runId&&lineIndex===data.index&&running)listen(true,true);}),1000);return;}
  if(deaf){deafRetries++;if(deafRetries>=2||!autoMic()||!running){render();feedback(t('The microphone stopped hearing. Tap Speak to go on.'),true);if(running)pocketTone('pause');return;}render();retryTimer=setTimeout(()=>startWhenFree(()=>{if(token===runId&&lineIndex===data.index&&running)listen(true);}),800);return;}
  let wrong=false;
  if(!failed&&finals.length){silenceRetries=0;const candidates=candidatesFor(finals);
   if(candidates.some(text=>CueCore.matches(lines[lineIndex].text,text)))check(candidates);
   else{const prefix=candidates.filter(text=>CueCore.progress(lines[lineIndex].text,text).partial).sort((a,b)=>b.length-a.length)[0];if(prefix){partialSpeech=prefix;if(!mismatchShown)feedback(t('Keep going…'));}else{partialSpeech='';check(candidates);wrong=!pendingAdvance;}}
  }else if(retryAllowed){silenceRetries++;
   // Stopped partway and stayed quiet: after the thinking time, check what was said so the missing words show.
   if(!Pocket()&&partialSpeech&&silenceRetries>=THINK_TRIES){const said=partialSpeech;partialSpeech='';silenceRetries=0;check([said]);wrong=!pendingAdvance;}}
  if(!running&&!retryAllowed)pocketTone('pause');
  render();if(running&&autoMic()&&!pendingAdvance&&retryAllowed){if(Pocket()&&(wrong||silenceRetries))pocketRetry(lineIndex,wrong,token);else if(silenceRetries>=SILENT_TRIES){running=false;partialSpeech='';render();feedback(t('I can’t hear you. Tap Speak when you’re ready to go on.'),true);}else{const again=()=>{if(token===runId&&lineIndex===data.index&&running)listen(true);};retryTimer=setTimeout(()=>startWhenFree(()=>{if(token!==runId||lineIndex!==data.index||!running)return;if(wrong)cueAgain(again);else again();}),600);}}
 };rec.onend=finish;
 try{rec.start();render();}catch(err){slog('#'+sid+' start() threw '+(err&&err.message));recognition=null;running=false;document.body.classList.remove('listening');feedback(isAndroid?t('Chrome needs a tap to continue. Tap Speak.'):t('Safari needs a tap to continue. Tap Speak.'),true);render();}
}

slog('page loaded'+((window.matchMedia&&window.matchMedia('(display-mode: standalone)').matches)||navigator.standalone?' from the Home Screen':' in a browser tab')+': '+navigator.userAgent);document.addEventListener('visibilitychange',()=>slog('page '+document.visibilityState));window.addEventListener('pagehide',()=>slog('page hidden/closed'));
$('copy-speech-log').onclick=async()=>{const text=speechLog.join('\n')||'(empty)';let ok=false;try{await navigator.clipboard.writeText(text);ok=true;}catch{}if(!ok){const area=$('speech-log-text');area.hidden=false;area.value=text;area.select();}$('speech-log-message').textContent=t(ok?'Copied. Paste it in your message to Claude.':'Select the text below and copy it.');};
$('clear-speech-log').onclick=()=>{speechLog=[];try{localStorage.removeItem('cue-speech-log');}catch{}$('speech-log-text').hidden=true;$('speech-log-message').textContent=t('Log cleared.');};
$('start').onclick=()=>{slog('Start tapped');window.CueVoices?.unlock();if(!startingDrill)drill=null;startingDrill=false;reading=false;if(['directions','review'].includes(data.scenes[data.activeScene].kind)){selectScene(data.activeScene+1);return;}if(running){pause();return;}stopAudio();if(data.pocket||softTones())window.CuePocket?.unlock();if(data.index>=lines.length)data.index=0;running=true;feedback();render();window.scrollTo(0,0);holdAudioSession();askForMic(playCurrent);unlockVoice();};
$('listen').onclick=()=>{listen(false);unlockVoice();window.CueVoices?.unlock();};
$('hint').onclick=()=>{hint.open=!hint.open;render();};$('hint-words').onclick=()=>{markTrouble();hint.words+=3;hint.open=false;render();};
$('hint-cue').onclick=()=>{markTrouble();const cue=lines[data.index-1];hint.open=false;if(!running||!cue)return;stopAudio();if(!speakAs(cue.speaker,cue.text,()=>{if(running)playCurrent();}))render();};$('restart').onclick=()=>{pause();data.index=0;feedback();$('typed').value='';render();};
$('hear-line').onclick=()=>{const text=['directions','review'].includes(data.scenes[data.activeScene].kind)?data.script.replace(/[\[\]]/g,''):lines[data.index]?.text;if(text){pause();speak(text);}};
function toggleHide(){data.hide=!data.hide;render();}$('pocket-toggle').onclick=()=>{pause();data.pocket=!data.pocket;render();};
// Hands-free mode ignores taps (the phone is in a pocket); press and hold anywhere to pause.
{const guard=$('pocket-guard');let hold=null;const cancel=()=>{clearTimeout(hold);guard.classList.remove('holding');};// Black screen: a few seconds into a hands-free run the screen goes fully black (it stays awake, so the mic and voice keep going).
 // A touch shows the scene again for a few seconds; press and hold still pauses.
 let lastTouch=0;const DARK_AFTER=6000;if(typeof setInterval==='function')setInterval(()=>{const on=running&&data.pocket&&!document.hidden;guard.classList.toggle('dark',on&&Date.now()-lastTouch>DARK_AFTER&&Date.now()-runSince>DARK_AFTER);if(!on)runSince=Date.now();},500);
 let runSince=Date.now();guard.addEventListener?.('pointerdown',()=>{lastTouch=Date.now();guard.classList.remove('dark');});guard.addEventListener?.('pointerup',()=>{lastTouch=Date.now();});
 guard.onpointerdown=e=>{e.preventDefault?.();cancel();guard.classList.add('holding');hold=setTimeout(()=>{guard.classList.remove('holding');if(running)pause();},800);};guard.onpointerup=guard.onpointercancel=guard.onpointerleave=cancel;guard.oncontextmenu=e=>e.preventDefault?.();}$('hide-toggle').onclick=toggleHide;
$('role').onchange=e=>{const selectedRole=e.target.value;if(!roles.includes(selectedRole))return;pause();data.role=selectedRole;data.index=0;feedback();render();goToOwnScene();};
$('typed-form').onsubmit=e=>{e.preventDefault();if(speaking||pendingAdvance)return;if(recognition)stopAudio();check([$('typed').value]);};
$('pace').value=data.pace;$('pace').onchange=e=>{pause();data.pace=e.target.value;persist();};
$('language').value=data.language;$('language').onchange=e=>{pause();data.language=e.target.value;data.languageManual=true;data.voice='';populateVoices();persist();};
function populateVoices(){voices=window.speechSynthesis?.getVoices()||[];const available=voices.filter(v=>voiceLang(v).startsWith(data.language.split('-')[0]));$('voice').replaceChildren();const def=document.createElement('option');def.value='';def.textContent=t('Device default');$('voice').append(def);for(const v of available){const o=document.createElement('option');o.value=v.voiceURI;o.textContent=`${v.name} (${v.lang})`;$('voice').append(o);}$('voice').value=data.voice;}
$('soft-tones').checked=data.softTones!==false;$('soft-tones').onchange=e=>{pause();data.softTones=e.target.checked;persist();};$('loud-voice').checked=data.loudVoice!==false;$('loud-voice').onchange=e=>{pause();data.loudVoice=e.target.checked;if(!data.loudVoice)try{if(navigator.audioSession)navigator.audioSession.type='auto';}catch{}persist();};$('hold-audio').checked=data.holdAudio!==false;$('hold-audio').onchange=e=>{pause();data.holdAudio=e.target.checked;persist();};$('long-session').checked=data.longSession===true;$('long-session').onchange=e=>{pause();data.longSession=e.target.checked;persist();};$('auto-mic').checked=data.autoMic!==false;$('auto-mic').onchange=e=>{const enabled=e.target.checked;pause();data.autoMic=enabled;persist();};
// Interface language: English or Russian. The play's language above is separate.
if($('ui-language')){$('ui-language').value=window.CueI18n?.lang||'en';$('ui-language').onchange=e=>{pause();window.CueI18n?.setLang(e.target.value);feedback();$('crumb').textContent=t({rehearse:'Rehearse',script:'Script',settings:'Settings'}[currentView]);populateVoices();render();renderPlays();};}
$('voice').onchange=e=>{data.voice=e.target.value;persist();};if($('character-voices')&&window.CueVoices){$('character-voices').checked=CueVoices.on();$('character-voices').onchange=e=>{CueVoices.setOn(e.target.checked);warmKey='';render();};}$('test-voice').onclick=()=>{pause();window.CueVoices?.unlock();const l=lines.find(l=>!isMine(l))||lines[0];if(l)speakAs(l.speaker,l.text);else speak(data.script);};
window.speechSynthesis?.addEventListener('voiceschanged',populateVoices);populateVoices();
for(const el of document.querySelectorAll('[data-view]'))el.onclick=()=>showView(el.dataset.view);
$('save-script').onclick=()=>{try{data.welcomed=true;$('welcome').hidden=true;
 const fullText=CueCore.cleanPaginationText($('script-input').value);if(!fullText.trim())throw Error(t('Add a script or upload a PDF before saving.'));const split=CuePdf.splitPlayScenes(fullText);
 const nextScenes=split.scenes.length?split.scenes:[{title:'Practice scene',script:fullText}];const cast=$('cast-input').value.split(/\r?\n/).map(name=>name.trim()).filter(Boolean);// A cast left over from another play names nobody here; detect it afresh.
 const labels=fullText.split(/\r?\n/).map(row=>row.trim().match(/^([^:\[\]]{1,60}?)\s*(?:\([^)]*\)\s*)?(?:[:：.—–]|$)/u)?.[1]).filter(Boolean);
 if(!cast.some(name=>labels.some(label=>CueCore.resolveSpeaker(label,[name]))))cast.splice(0,cast.length,...CuePdf.extractCast(fullText));
 const validated=nextScenes.map(scene=>{
  if(!scene.script.trim())return {...scene,index:0,kind:'review'};
  let script=cast.length?CuePdf.convertPlayText(scene.script,cast):scene.script,parsed=[];try{parsed=CueCore.parseScript(script,cast);}catch{
   script=CuePdf.convertPlayText(script,cast);try{parsed=CueCore.parseScript(script,cast);}catch{}
  }
  if(parsed.length)return {...scene,script,index:0,kind:'dialogue'};
  // Plain narrative is a legitimate scene. Keep it verbatim and never ask
  // the actor to recite it. Malformed speaker labels still need review.
  const speakerLike=/^(?:[\p{Lu}][\p{L}'’.-]*(?:[ \t]+[\p{Lu}][\p{L}'’.-]*){0,3}\s*[:：—–]|[\p{Lu}][\p{L}'’-]*\.[ \t]+\S|[\p{Lu} \t]{2,45}$)/mu;
  if(speakerLike.test(scene.script))return {...scene,index:0,kind:'review'};
  return {...scene,index:0,kind:'directions'};
 });
 // Scenes whose text is unchanged keep their progress, even if the title or other scenes changed. Reset all progress in Settings.
 pause();if(addingPlay){if(!stashAndSave()){$('script-message').textContent=t('Browser storage is full or unavailable. Save a backup, then delete a play you no longer need.');return;}data.playId=newPlayId();data.scenes=[];data.activeScene=0;data.index=0;data.role='';data.voice='';data.languageManual=false;data.castInfo=null;addingPlay=false;$('adding-note').hidden=true;$('add-play').hidden=false;}const before=data.scenes,activeBefore=before[data.activeScene],used=new Set();for(const scene of validated){const old=before.find(o=>!used.has(o)&&o.title===scene.title&&o.script===scene.script&&o.kind===scene.kind)||before.find(o=>!used.has(o)&&o.script===scene.script&&o.kind===scene.kind);if(old){used.add(old);scene.index=old.index||0;if(old.done)scene.done=old.done;if(old.hard)scene.hard=old.hard;if(old===activeBefore)scene.wasActive=true;}}
 data.title=$('title-input').value.trim()||t('Untitled play');data.playText=fullText;data.cast=[...new Set(cast)];{const info=window.CueCastInfo||data.castInfo||{};data.castInfo=Object.fromEntries(data.cast.filter(n=>info[n]).map(n=>[n,info[n]]));window.CueCastInfo=null;}$('cast-input').value=data.cast.join('\n');inferLanguage(fullText);$('language').value=data.language;populateVoices();data.scenes=validated;roles=playRoles();if(!roles.length)roles=['ACTOR'];if(!roles.includes(data.role)){data.role=roles[0];for(const scene of data.scenes)scene.index=0;}
 data.activeScene=Math.max(0,data.scenes.findIndex(scene=>scene.wasActive));for(const scene of data.scenes)delete scene.wasActive;data.script=data.scenes[data.activeScene].script;lines=sceneLines(data.scenes[data.activeScene]);data.index=Math.max(0,Math.min(Math.floor(Number(data.scenes[data.activeScene].index))||0,lines.length));$('typed').value='';
 $('script-message').textContent='';feedback();render();goToOwnScene();renderPlays();showView('rehearse');const reviewCount=data.scenes.filter(scene=>scene.kind==='review').length;if(reviewCount)feedback(t('Play saved. {n} scenes need review; their text is kept and the other scenes are ready to rehearse.',{n:reviewCount}));
 }catch(e){$('script-message').textContent=e.message;}};
// A scene where the chosen role is silent has nothing to rehearse (stage directions can still be read): when nothing was started in it, open the role's first scene instead.
function goToOwnScene(){const speaks=scene=>{try{return sceneLines(scene).some(l=>isMine(l));}catch{return false;}};if(data.index>0||data.scenes[data.activeScene].kind!=='dialogue'||speaks(data.scenes[data.activeScene]))return;const own=data.scenes.findIndex(speaks);if(own>=0)selectScene(own);}
function selectScene(next){if(!Number.isInteger(next)||!data.scenes[next]||next===data.activeScene)return;pause();reading=false;learning=false;picking=null;data.activeScene=next;data.script=data.scenes[next].script;lines=sceneLines(data.scenes[next]);data.index=Math.max(0,Math.min(data.scenes[next].index||0,lines.length));feedback();$('typed').value='';render();}
// Home: the scene list. Scenes with the role's lines come first, with their line count and a tick once finished; the rest fold away.
function ownLines(scene){if(scene.kind!=='dialogue')return 0;const key=data.role+'\n'+scene.script;if(!sceneCache.has(key)){let n=0;try{n=sceneLines(scene).filter(l=>isMine(l)).length;}catch{}sceneCache.set(key,n);}return sceneCache.get(key);}
function nextOwnScene(){const n=data.scenes.length;for(let k=1;k<=n;k++){const i=(data.activeScene+k)%n;if(ownLines(data.scenes[i]))return i;}return -1;}
function sceneRow(scene,i,mine){const li=document.createElement('li');const b=document.createElement('button');b.type='button';b.className='scene-row'+(i===data.activeScene?' current':'');if(i===data.activeScene)b.setAttribute('aria-current','true');const title=document.createElement('span');title.className='scene-title';title.textContent=scene.title;const meta=document.createElement('span');meta.className='scene-meta';const done=scene.done===data.role;meta.textContent=scene.kind==='review'?t('needs review'):scene.kind==='directions'?t('stage directions'):mine?(done?'✓ ':'')+t('{n} lines',{n:mine})+(!done&&scene.index>0?' · '+t('started'):''):'';b.append(title,meta);b.onclick=()=>{selectScene(i);};li.append(b);return li;}
function renderScenes(){const own=[],other=[];data.scenes.forEach((scene,i)=>{const n=ownLines(scene);(n?own:other).push(sceneRow(scene,i,n));});$('home-scenes').hidden=data.scenes.length<2;$('scene-list').replaceChildren(...own);$('other-scene-list').replaceChildren(...other);$('other-scenes').hidden=!other.length;$('other-scenes-label').textContent=t('Scenes without you ({n})',{n:other.length});if(!own.length)$('other-scenes').open=true;}
// End of scene: stays in the lines-only view, offers the role's next scene, the same scene again, or back to the list.
function renderEnd(){const scene=data.scenes[data.activeScene],next=nextOwnScene(),wrap=next>=0&&next<=data.activeScene,hard=hardLines();$('end-title').textContent=t(drillDone?'HARD LINES DONE':wrap?'END OF YOUR PART':'END OF SCENE');$('end-hard').hidden=!hard.length;$('end-hard').textContent=t('Rehearse the hard lines ({n})',{n:hard.length});$('end-scene').textContent=scene.title;$('end-said').textContent=hard.length?t('{n} lines to work on.',{n:hard.length}):drillDone?t('All clear.'):t('You said all {n} of your lines.',{n:ownLines(scene)});$('end-next').hidden=next<0||next===data.activeScene;$('end-go').hidden=next<0||next===data.activeScene;if(next>=0&&next!==data.activeScene){$('end-next-label').textContent=t(wrap?'From the top':'Next scene');$('end-next-title').textContent=data.scenes[next].title;$('end-next-lines').textContent=t('{n} lines',{n:ownLines(data.scenes[next])});$('end-go').textContent=t((data.scenes[next].index||0)>0?'▶ Resume next scene':wrap?'▶ Rehearse first scene':'▶ Rehearse next scene');}}
function leaveEnd(){sceneEnd=false;drillDone=false;drill=null;stopAudio();}
$('end-go').onclick=()=>{const next=nextOwnScene();leaveEnd();if(next<0)return render();selectScene(next);$('start').onclick();};
$('end-again').onclick=()=>{leaveEnd();data.index=0;$('start').onclick();};
$('end-done').onclick=()=>{leaveEnd();data.index=0;render();window.scrollTo(0,0);};
$('type-lines').checked=!!data.typeLines;$('type-lines').onchange=e=>{pause();data.typeLines=e.target.checked;persist();};
$('reset-progress').onclick=()=>{if(window.confirm&&!window.confirm(t('Start every scene from its first line?')))return;pause();trouble.clear();for(const scene of data.scenes){scene.index=0;delete scene.done;delete scene.hard;}data.index=0;feedback();$('typed').value='';render();$('reset-message').textContent=t('Every scene starts from the first line again.');};
$('file-input').onchange=async e=>{const file=e.target.files[0];if(!file)return;if(file.size>500000){$('script-message').textContent=t('Please use a text file smaller than 500 KB.');return;}$('script-input').value=await file.text();$('cast-input').value=CuePdf.extractCast($('script-input').value).join('\n');if(!$('title-input').value.trim())$('title-input').value=file.name.replace(/\.txt$/i,'');e.target.value='';};
$('export-script').onclick=()=>{const blob=new Blob([$('script-input').value],{type:'text/plain;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=($('title-input').value||'scene')+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
function openHelp(){pause();$('help').showModal();}document.querySelectorAll('.help-button').forEach(el=>el.onclick=openHelp);
let installPrompt=null;// Chrome may show its own install bar too; the event is kept for the buttons.
window.addEventListener('beforeinstallprompt',e=>{installPrompt=e;});window.addEventListener('appinstalled',()=>{installPrompt=null;slog('installed as an app');});
document.querySelectorAll('.install-help').forEach(el=>el.onclick=()=>{if(!installPrompt){openHelp();return;}pause();const p=installPrompt;installPrompt=null;p.prompt();p.userChoice?.then(c=>slog('install: '+c.outcome)).catch(()=>{});});document.querySelectorAll('.dialog-close,.dialog-done').forEach(el=>el.onclick=()=>$('help').close());
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});window.addEventListener('pagehide',pause);
$('title-input').value=data.title;$('script-input').value=data.playText;$('cast-input').value=data.cast.join('\n');
$('add-play').onclick=()=>{pause();setAdding(true);$('adding-note').scrollIntoView?.({behavior:'smooth',block:'start'});};$('cancel-add').onclick=()=>setAdding(false);$('change-play').onclick=()=>showView('script');
// Backup: one file with every play, role, progress and setting; restoring replaces what is on this device.
$('save-backup').onclick=()=>{persist();const backup={app:'cue',version:1,saved:new Date().toISOString(),current:data,others:library.others};const blob=new Blob([JSON.stringify(backup)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='cue-backup-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);$('backup-message').textContent=t('Backup saved to your downloads.');};
$('restore-backup').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;try{const backup=JSON.parse(await file.text());const num=v=>v===undefined||(Number.isInteger(v)&&v>=0),strs=v=>v===undefined||v===null||(Array.isArray(v)&&v.every(x=>typeof x==='string'));const sceneOk=s=>s&&typeof s==='object'&&typeof s.script==='string'&&(s.title===undefined||typeof s.title==='string')&&num(s.index)&&(s.hard===undefined||(s.hard&&Array.isArray(s.hard.lines)&&s.hard.lines.every(i=>Number.isInteger(i))));const ok=p=>p&&typeof p==='object'&&Array.isArray(p.scenes)&&p.scenes.length&&p.scenes.every(sceneOk)&&num(p.activeScene)&&(p.activeScene===undefined||p.activeScene<p.scenes.length)&&num(p.index)&&strs(p.cast)&&(p.title===undefined||typeof p.title==='string')&&(p.playText===undefined||typeof p.playText==='string');const okCurrent=p=>ok(p)&&typeof p.script==='string';if(backup?.app!=='cue'||!okCurrent(backup.current)||!Array.isArray(backup.others)||!backup.others.every(ok))throw Error();const n=1+backup.others.length;if(window.confirm&&!window.confirm(t('Replace the plays on this device with the {n} plays in the backup?',{n})))return;pause();restoring=true;// The page's own save on unload must not overwrite the restored plays.
// Both parts are written or neither: if the device is out of space, the plays already here stay as they were.
let before;try{before=[localStorage.getItem('cue-v1'),localStorage.getItem('cue-plays')];localStorage.setItem('cue-v1',JSON.stringify(backup.current));localStorage.setItem('cue-plays',JSON.stringify({others:backup.others}));}catch{try{if(before){localStorage.removeItem('cue-plays');localStorage.removeItem('cue-v1');if(before[0]!==null)localStorage.setItem('cue-v1',before[0]);if(before[1]!==null)localStorage.setItem('cue-plays',before[1]);}}catch{}restoring=false;persist();writeLibrary();$('backup-message').textContent=t('There is not enough space on this device to restore this backup. Nothing was changed.');return;}location.reload();}catch{$('backup-message').textContent=t('This file is not a Cue backup.');}};
renderPlays();
// Lines to work on: a line you needed a hint for or got wrong is marked; saying it cleanly later clears the mark.
function markTrouble(i=data.index){if(lines[i]?.speaker===data.role)trouble.add(i);}
function hardLines(scene=data.scenes[data.activeScene]){return scene.hard&&scene.hard.role===data.role&&Array.isArray(scene.hard.lines)?scene.hard.lines.filter(i=>i<lines.length):[];}
function setHard(i,on){const scene=data.scenes[data.activeScene];const set=new Set(hardLines(scene));if(on)set.add(i);else set.delete(i);scene.hard={role:data.role,lines:[...set].sort((a,b)=>a-b)};if(!set.size)delete scene.hard;}
// A hard-lines run plays each marked line with its cue: jump to the cue line before it (if a partner says it), then on to the line.
function drillNext(from){const next=drill.find(i=>i>from);if(next===undefined)return lines.length;return next>0&&!isMine(lines[next-1])&&next-1>from?next-1:next;}
let startingDrill=false;function startDrill(){const hard=hardLines();if(!hard.length)return;drill=hard;sceneEnd=false;drillDone=false;stopAudio();data.index=drillNext(-1);startingDrill=true;$('start').onclick();}
// Reading view: the scene as a typed page, your lines marked; tap a line to start from it.
function renderReader(){const scene=data.scenes[data.activeScene];$('reader-title').textContent=scene.title;$('reader-tip').textContent=t('Tap a line to start from it.');$('learn-intro').hidden=true;$('learn-bar').hidden=true;if(learning)return renderLearn();const hard=new Set(hardLines());$('reader-lines').replaceChildren(...lines.map((l,i)=>{const li=document.createElement('li');li.className='read-line'+(isMine(l)?' mine':'')+(i===readPick?' picked':'')+(i===data.index&&data.index>0?' here':'')+(hard.has(i)?' hard':'');const b=document.createElement('button');b.type='button';const who=document.createElement('b');who.textContent=l.speaker;const text=document.createElement('span');text.textContent=l.text;b.append(who,text);if(l.direction){const d=document.createElement('i');d.textContent=l.direction.replace(/\]\s*\[/g,' ').replace(/[\[\]]/g,'');b.append(d);}b.onclick=()=>{readPick=readPick===i?-1:i;render();};li.append(b);if(i===readPick){const go=document.createElement('button');go.type='button';go.className='button primary read-go';go.textContent=t('▶ Start from here');go.onclick=()=>{reading=false;readPick=-1;data.index=i;$('start').onclick();};li.append(go);
 if(isMine(l)){const learn=document.createElement('button');learn.type='button';learn.className='button secondary read-learn';learn.textContent=t('Learn by heart');learn.onclick=()=>openLearn(i);li.append(learn);}}return li;}));}
// Learn by heart view: only your lines in this scene, each already in pieces (sentences; long ones split at commas).
// Tap the first piece, then the last; a bar at the bottom of the screen always shows what is chosen and starts the repeats.
function openLearn(at=-1){pause();reading=true;learning=true;readPick=-1;picking=null;render();window.scrollTo(0,0);if(at>=0){picking={at,parts:linePieces(at),from:0,to:0,anchor:0,fresh:true};scrollToPick=true;render();}}
function linePieces(i){const parts=CueCore.parts(lines[i].text);return parts.length?parts:[lines[i].text];}
function pickPiece(i,k){if(!picking||picking.at!==i||picking.anchor===null||picking.fresh)picking={at:i,parts:linePieces(i),from:k,to:k,anchor:k};else{picking.from=Math.min(picking.anchor,k);picking.to=Math.max(picking.anchor,k);picking.anchor=null;}render();}
function renderLearn(){const scene=data.scenes[data.activeScene];$('learn-intro').hidden=false;$('reader-tip').textContent=t('Tap the first phrase of the piece, then the last.');
 const items=[];lines.forEach((l,i)=>{if(!isMine(l))return;const li=document.createElement('li');li.className='read-line mine learn-line'+(picking&&picking.at===i?' picked':'');
  const prev=i>0&&!isMine(lines[i-1])?lines[i-1]:null;if(prev){const cue=document.createElement('small');cue.className='learn-cue';const words=prev.text.split(/\s+/);cue.textContent=prev.speaker+': '+(words.length>8?'… '+words.slice(-8).join(' '):prev.text);li.append(cue);}
  const box=document.createElement('p');box.className='snip-parts';const parts=picking&&picking.at===i?picking.parts:linePieces(i);
  parts.forEach((part,k)=>{const b=document.createElement('span');b.setAttribute('role','button');b.tabIndex=0;b.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();b.onclick();}};b.className='snip-part'+(picking&&picking.at===i&&k>=picking.from&&k<=picking.to?' on':'');b.textContent=k<parts.length-1?part+' ':part;b.onclick=()=>pickPiece(i,k);box.append(b);});
  li.append(box);items.push(li);});
 $('reader-lines').replaceChildren(...items);
 const n=picking?picking.to-picking.from+1:0;$('learn-bar').hidden=false;$('learn-go').disabled=!picking;
 $('learn-picked').textContent=!picking?t('Tap a phrase to start the piece.'):picking.anchor!==null&&picking.parts.length>1?t('Now tap the last phrase, or repeat this one.'):t('{n} phrases chosen',{n});
 if(scrollToPick){scrollToPick=false;try{document.querySelector?.('.learn-line.picked')?.scrollIntoView?.({block:'center'});}catch{}}}
$('read-scene').onclick=()=>{pause();reading=true;learning=false;readPick=-1;render();window.scrollTo(0,0);};
$('reader-back').onclick=()=>{reading=false;learning=false;readPick=-1;picking=null;render();};
$('learn-go').onclick=()=>{if(picking){if(picking.fresh)delete picking.fresh;startSnip();}};$('learn-open').onclick=()=>openLearn();
$('back-line').onclick=()=>{if(!running||data.index<1)return;stopAudio();trouble.delete(data.index);data.index--;feedback();playCurrent();};
$('end-hard').onclick=()=>startDrill();
if(storageFailed)$('storage-notice').textContent=t('Browser storage is unavailable. Export your script to keep a copy.');
// First visit: one card on Home, add your own play or try the demo scene.
function closeWelcome(){data.welcomed=true;$('welcome').hidden=true;persist();}
$('welcome').hidden=!!data.welcomed;
$('welcome-add').onclick=()=>{closeWelcome();showView('script');};
$('welcome-demo').onclick=()=>{closeWelcome();setAdding(false);showView('script');};
render();if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});
