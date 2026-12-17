import {initializeApp} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import {getAuth,onAuthStateChanged} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-auth.js";
import {getFirestore,doc,collection,onSnapshot,query,orderBy,limit,getDocs} from "https://www.gstatic.com/firebasejs/12.2.1/firebase-firestore.js";
import {firebaseConfig,WORKER_URL} from "./blackjack-config.js";
const app=initializeApp(firebaseConfig),auth=getAuth(app),db=getFirestore(app);
const $=id=>document.getElementById(id),fmt=n=>Number(n||0).toLocaleString("id-ID"),rooms={bronze:{name:"Bronze",min:500,max:10000},silver:{name:"Silver",min:5000,max:100000},gold:{name:"Gold",min:25000,max:500000}};
const configured=WORKER_URL.startsWith("https://")&&!WORKER_URL.includes("ISI-URL");
let room=Object.hasOwn(rooms,localStorage.getItem("blackjackRoom"))?localStorage.getItem("blackjackRoom"):"bronze";
let user=null,profile=null,lock=null,view=null,snapshotReady=false,profileReady=false,lockReady=false,unsub=()=>{},unsubs=[],busy=false,selected=rooms[room].min,delta=0,lastTick=0,msgTimer=null;
const empty=()=>({room,phase:"waiting",round:1,rev:0,seats:Array(5).fill(null),dealer:[],turn:null,deadline:0,history:[]});
const me=()=>view?.seats.find(p=>p?.uid===user?.uid),seatIndex=()=>view?.seats.findIndex(p=>p?.uid===user?.uid)??-1;
function show(id,yes){$(id).classList.toggle("hidden",!yes);}
function make(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
function message(s){$("message").textContent=s||"";clearTimeout(msgTimer);if(s)msgTimer=setTimeout(()=>{$("message").textContent="";},8000);}
function connection(s,live=false){$("connection").textContent=s;$("dot").classList.toggle("live",live);}
function calcLevel(n){return Math.max(0,Math.floor((Math.sqrt(1+8*Math.max(0,Number(n)||0)/100000)-1)/2));}
function value(cards){let n=0,a=0;for(const c of cards.filter(Boolean)){const r=c.slice(0,-1);if(r==="A"){n+=11;a++;}else n+=["J","Q","K"].includes(r)?10:Number(r);}while(n>21&&a>0){n-=10;a--;}return n;}
function card(c){if(!c)return make("div","card back","♠");const r=c.slice(0,-1),s={S:"♠",H:"♥",D:"♦",C:"♣"}[c.slice(-1)];const e=make("div","card"+(["♥","♦"].includes(s)?" red":""));e.setAttribute("aria-label",r+" "+s);e.append(make("span","rank",r),make("span","suit",s),make("span","corner",r));return e;}
function cards(container,list,placeholder=0,key=""){container.replaceChildren();if(list?.length)list.forEach((c,i)=>{const el=card(c);if(key)el.dataset.fxCard=key+i;container.append(el);});else for(let i=0;i<placeholder;i++)container.append(make("div","card-slot","♠"));}
// Presentation effects only. The authoritative table still comes from the server.
let paintedBoard=null,paintedKey="",motionGeneration=0;
let soundContext=null,soundEnabled=false;
try {soundEnabled=localStorage.getItem("blackjackSound")==="on";} catch {}
const reducedMotion=()=>typeof matchMedia==="function"&&matchMedia("(prefers-reduced-motion: reduce)").matches;
function initEffects(){
  const felt=document.querySelector(".felt");
  if(felt&&!$("bjDeck")){
    const deck=make("div","bj-deck");
    deck.id="bjDeck";deck.setAttribute("aria-hidden","true");
    deck.append(make("span","bj-deck-face","♠"));
    felt.append(deck);
  }
  const history=$("historyBtn");
  if(history&&!$("bjSound")){
    const button=make("button","secondary bj-sound");
    button.id="bjSound";button.type="button";
    function label(){button.textContent=soundEnabled?"🔊":"🔇";button.title=soundEnabled?"Matikan suara":"Aktifkan suara";button.setAttribute("aria-label",button.title);button.setAttribute("aria-pressed",String(soundEnabled));}
    button.onclick=async()=>{soundEnabled=!soundEnabled;try{localStorage.setItem("blackjackSound",soundEnabled?"on":"off");}catch{}label();if(soundEnabled){await unlockSound();soundFX("chip");}};
    history.before(button);label();
    document.addEventListener("pointerdown",()=>{if(soundEnabled)unlockSound();},{passive:true});
  }
}
async function unlockSound(){
  if(!soundEnabled)return;
  try{const C=window.AudioContext||window.webkitAudioContext;if(!C)return;if(!soundContext)soundContext=new C();if(soundContext.state==="suspended")await soundContext.resume();}catch{}
}
function soundFX(kind){
  if(!soundEnabled||!soundContext||soundContext.state!=="running"||document.hidden)return;
  try{
    const ctx=soundContext,t=ctx.currentTime;
    if(kind==="card"||kind==="flip"){
      const duration=kind==="flip"?0.15:0.075;
      const buffer=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*duration),ctx.sampleRate),data=buffer.getChannelData(0);
      for(let i=0;i<data.length;i++){const fade=1-i/data.length;data[i]=(Math.random()*2-1)*fade*fade;}
      const source=ctx.createBufferSource(),filter=ctx.createBiquadFilter(),gain=ctx.createGain();
      source.buffer=buffer;filter.type="bandpass";filter.frequency.value=kind==="flip"?1800:2700;filter.Q.value=0.7;gain.gain.value=0.12;
      source.connect(filter);filter.connect(gain);gain.connect(ctx.destination);source.start(t);
    }else{
      const tones=kind==="win"?[740,990,1318]:[850,1170];
      tones.forEach((frequency,i)=>{
        const osc=ctx.createOscillator(),gain=ctx.createGain(),start=t+i*(kind==="win"?0.075:0.025);
        osc.type="sine";osc.frequency.value=frequency;
        gain.gain.setValueAtTime(0.001,start);gain.gain.exponentialRampToValueAtTime(kind==="win"?0.035:0.025,start+0.008);gain.gain.exponentialRampToValueAtTime(0.001,start+0.11);
        osc.connect(gain);gain.connect(ctx.destination);osc.start(start);osc.stop(start+0.12);
      });
    }
  }catch{}
}
// Each animation is derived from the previous server-confirmed board. A duplicate
// snapshot or the first snapshot after a reconnect never re-deals existing cards.
function planBoardEffects(prev,next){
  if(!prev||!next||prev.room!==next.room||prev.round!==next.round)return [];
  const effects=[];
  const deal=(key,delay)=>effects.push({type:"deal",key,delay});
  const initial=!prev.dealer.length&&next.dealer.length>0;
  const oldSeats=new Map(prev.seats.filter(Boolean).map(p=>[p.uid,p]));
  const fresh=next.seats.map(p=>p?oldSeats.get(p.uid):null);
  let latest=0;
  // Stake increases only on confirmed bets / Double / Split.
  next.seats.forEach((p,i)=>{
    if(p?.stake>0&&p.stake>(fresh[i]?.stake||0))effects.push({type:"chip",key:"s"+i,delay:0});
  });
  if(initial){
    let step=0;
    // Real dealing order: one card per player, one dealer card, then repeat.
    for(let k=0;k<2;k++){
      next.seats.forEach((p,i)=>{if(p?.hands?.[0]?.cards.length>k)deal("s"+i+"h0c"+k,step++*75);});
      if(next.dealer.length>k)deal("d"+k,step++*75);
    }
    for(let k=2;k<next.dealer.length;k++)deal("d"+k,step++*75);
    latest=Math.max(0,step*75+300);
  } else {
    let step=0;
    next.seats.forEach((p,i)=>{
      if(!p?.hands?.length)return;
      const old=fresh[i]?.hands||[];
      const split=old.length===1&&p.hands.length===2;
      p.hands.forEach((h,j)=>{
        let start=split?1:(old[j]?.cards?.length||0);
        // If a seated player was replaced, their cards start from zero.
        for(let k=start;k<h.cards.length;k++)deal("s"+i+"h"+j+"c"+k,step++*85);
      });
    });
    let offset=step*85;
    if(prev.dealer.some((c,i)=>!c&&!!next.dealer[i])){
      prev.dealer.forEach((c,i)=>{if(!c&&next.dealer[i]){effects.push({type:"flip",key:"d"+i,delay:offset});offset+=350;}});
    }
    for(let k=prev.dealer.length;k<next.dealer.length;k++){deal("d"+k,offset);offset+=110;}
    latest=Math.max(0,offset+300);
  }
  if(next.phase==="result"&&prev.phase!=="result"){
    next.seats.forEach((p,i)=>{
      if(p?.hands?.some(h=>h.result==="WIN"||h.result==="BLACKJACK")){
        effects.push({type:p.hands.some(h=>h.result==="BLACKJACK")?"blackjack":"win",key:"s"+i,delay:latest});
      }
    });
  }
  return effects;
}
function findKey(attr,key){return document.querySelector("["+attr+'="'+key+'"]');}
function playBoardEffects(effects){
  if(document.hidden||reducedMotion()||!effects.length)return;
  const gen=++motionGeneration;
  const deck=$("bjDeck");
  const src=deck?.getBoundingClientRect()||$("dealerCards").getBoundingClientRect();
  function at(delay,fn){setTimeout(()=>{if(gen===motionGeneration&&!document.hidden)fn();},delay);}
  for(const effect of effects){
    if(effect.type==="deal"){
      const el=findKey("data-fx-card",effect.key);if(!el||typeof el.animate!=="function")continue;
      const dest=el.getBoundingClientRect();
      const dx=src.left+src.width/2-dest.left-dest.width/2,dy=src.top+src.height/2-dest.top-dest.height/2;
      el.classList.add("bj-dealing");
      const anim=el.animate([
        {transform:"translate("+dx+"px,"+dy+"px) scale(.62) rotate(-13deg)",opacity:0,offset:0},
        {transform:"translate("+(dx*.78)+"px,"+(dy*.78)+"px) scale(.76) rotate(-8deg)",opacity:1,offset:.18},
        {transform:"translate(0,0) scale(1.035) rotate(1deg)",opacity:1,offset:.87},
        {transform:"translate(0,0) scale(1) rotate(0deg)",opacity:1,offset:1}
      ],{duration:340,delay:effect.delay,easing:"cubic-bezier(.2,.75,.24,1)",fill:"both"});
      anim.onfinish=()=>{el.classList.remove("bj-dealing");anim.cancel();};anim.oncancel=()=>el.classList.remove("bj-dealing");
      at(effect.delay+95,()=>soundFX("card"));
    }else if(effect.type==="flip"){
      const el=findKey("data-fx-card",effect.key);if(!el||typeof el.animate!=="function")continue;
      const cover=make("span","bj-flip-cover","♠");cover.setAttribute("aria-hidden","true");el.append(cover);el.classList.add("bj-dealing");
      const anim=el.animate([{transform:"perspective(500px) rotateY(0)",offset:0},{transform:"perspective(500px) rotateY(90deg)",offset:.49},{transform:"perspective(500px) rotateY(-90deg)",offset:.5},{transform:"perspective(500px) rotateY(0)",offset:1}],{duration:390,delay:effect.delay,easing:"ease-in-out",fill:"both"});
      const mask=cover.animate([{opacity:1,offset:0},{opacity:1,offset:.49},{opacity:0,offset:.5},{opacity:0,offset:1}],{duration:390,delay:effect.delay,fill:"both"});
      anim.onfinish=()=>{cover.remove();el.classList.remove("bj-dealing");anim.cancel();mask.cancel();};anim.oncancel=()=>{cover.remove();el.classList.remove("bj-dealing");mask.cancel();};
      at(effect.delay+180,()=>soundFX("flip"));
    }else if(effect.type==="chip"){
      const el=findKey("data-fx-stake",effect.key),chip=el?.querySelector(".bj-stake-chip");
      if(chip&&typeof chip.animate==="function"){
        const a=chip.animate([{opacity:0,transform:"translateY(-16px) rotate(-90deg) scale(.5)"},{opacity:1,transform:"translateY(2px) rotate(12deg) scale(1.15)",offset:.78},{opacity:1,transform:"translateY(0) rotate(0) scale(1)"}],{duration:330,delay:effect.delay,easing:"ease-out",fill:"both"});
        a.onfinish=()=>a.cancel();
      }
      at(effect.delay+130,()=>soundFX("chip"));
    }else{
      const el=findKey("data-fx-seat",effect.key);if(!el)continue;
      at(effect.delay,()=>{el.classList.add(effect.type==="blackjack"?"bj-blackjack-flash":"bj-win-flash");
        if(el.classList.contains("me"))soundFX("win");
      });
    }
  }
}
function renderBoard(v){
  const key=JSON.stringify([v.room,v.round,v.phase,v.turn,v.dealer,v.seats,user?.uid||""]);
  if(key===paintedKey){if(view&&!paintedBoard)paintedBoard=JSON.parse(JSON.stringify(v));return;}
  const effects=view?planBoardEffects(paintedBoard,v):[];
  // Invalidate delayed audio/celebrations from a previous board, but not timer/UI updates.
  motionGeneration++;
  paintedKey=key;paintedBoard=view?JSON.parse(JSON.stringify(v)):null;
  cards($("dealerCards"),v.dealer,2,"d");$("dealerValue").textContent=v.dealer.length?"· "+value(v.dealer):"";
  drawSeats(v);
  try{playBoardEffects(effects);}catch(e){console.warn("Animasi Blackjack dilewati:",e);}
}

function setView(v){if(v.room!==room)return;if(!view||v.rev>=view.rev){view=v;render();}}
function selectRoom(r){unsub();room=r;localStorage.setItem("blackjackRoom",r);selected=rooms[r].min;view=null;paintedBoard=null;paintedKey="";motionGeneration++;snapshotReady=false;lastTick=0;connection("Menghubungkan");render();unsub=onSnapshot(doc(db,"blackjackTables",r),{includeMetadataChanges:true},snap=>{snapshotReady=!snap.metadata.fromCache;connection(snapshotReady?"Online":"Sinkronisasi…",snapshotReady);setView(snap.exists()?snap.data():empty());},()=>{snapshotReady=false;connection("Tidak terhubung");message("Tidak dapat membaca meja. Periksa Firestore Rules.");render();});}
function canUse(){return configured&&!!user&&profileReady&&lockReady&&snapshotReady&&!busy&&!!profile;}
function updateTimer(){const phase=view?.phase,deadline=view?.deadline||0,left=Math.max(0,deadline-(Date.now()+delta));$("timer").textContent=deadline?Math.ceil(left/1000)+"":"—";const total=phase==="betting"?20000:phase==="playing"?15000:8000;$("timerFill").style.width=(deadline?Math.min(100,left/total*100):0)+"%";
  if(deadline&&!left&&configured&&user&&snapshotReady&&!busy&&!document.hidden&&Date.now()-lastTick>3000){lastTick=Date.now();request("tick",{},true);}
}
function drawSeats(v){
  $("seats").replaceChildren();
  v.seats.forEach((p,i)=>{
    const active=v.phase==="playing"&&v.turn?.seat===i;
    const hasWin=v.phase==="result"&&p?.hands?.some(h=>h.result==="WIN"||h.result==="BLACKJACK");
    const box=make("div","seat"+(!p?" empty":"")+(p?.uid===user?.uid?" me":"")+(active?" current":"")+(hasWin?" bj-winner":""));
    box.dataset.fxSeat="s"+i;
    box.append(make("div","seat-number","KURSI "+(i+1)));
    if(!p){box.append(make("div","player","Kosong"));$("seats").append(box);return;}
    const stake=make("div","stake");stake.dataset.fxStake="s"+i;
    if(p.stake){const chip=make("span","bj-stake-chip");chip.setAttribute("aria-hidden","true");stake.append(chip,make("span","",fmt(p.stake)+" poin"));}else stake.textContent="Belum pasang";
    box.append(make("div","player",p.name+(p.uid===user?.uid?" (Kamu)":"")),stake);
    if(p.hands?.length){const hs=make("div","hands");p.hands.forEach((h,j)=>{const hd=make("div","hand"+(active&&v.turn.hand===j?" active":"")),c=make("div","cards");cards(c,h.cards,0,"s"+i+"h"+j+"c");const result=h.result?(" · "+({WIN:"MENANG",LOSE:"KALAH",PUSH:"SERI",BLACKJACK:"BLACKJACK",BUST:"BUST"}[h.result]||h.result)):"";const klass=h.result==="WIN"||h.result==="BLACKJACK"?" result-win":h.result==="PUSH"?" result-push":h.result?" result-lose":"";hd.append(c,make("div","hand-info"+klass,value(h.cards)+result));if(v.phase==="result"&&h.payout)hd.append(make("div","hand-info result-win","+"+fmt(h.payout)));hs.append(hd);});box.append(hs);}
    $("seats").append(box);
  });
}
function render(){
  const v=view||empty(),r=rooms[room],p=me(),i=seatIndex(),active=v.phase==="playing"&&v.turn?.seat===i&&i>=0,h=active?p?.hands?.[v.turn.hand]:null;
  $("tableName").textContent=r.name.toUpperCase()+" TABLE";$("occupancy").textContent=v.seats.filter(Boolean).length+"/5 kursi";
  $("playerName").textContent=profile?.name||profile?.username||user?.displayName||"Memuat akun…";$("balance").textContent=profile?fmt(profile.saldo)+" poin":"—";$("level").textContent="Level "+(profile?calcLevel(profile.consumedSaldo):"—");
  document.querySelectorAll(".room").forEach(b=>{b.classList.toggle("active",b.dataset.room===room);b.disabled=busy||!!lock&&lock.room!==b.dataset.room;});
  renderBoard(v);
  const phase={waiting:"Menunggu taruhan",betting:"Waktu memasang poin",playing:active?"Giliran kamu!":"Giliran "+(v.seats[v.turn?.seat]?.name||"pemain"),result:"Hasil ronde"}[v.phase];
  $("phaseText").textContent=!snapshotReady&&!view?"Memuat meja…":phase;
  $("controlLabel").textContent=p?.stake?"Poin terpasang":"Saldo virtual kamu";$("controlValue").textContent=fmt(p?.stake||profile?.saldo||0)+" poin";
  const can=canUse(),betting=v.phase==="waiting"||v.phase==="betting";
  show("joinPanel",!p);show("betPanel",!!p&&!p.stake&&betting);show("playPanel",!!active);show("leaveBtn",!!p);show("waitPanel",!!p&&!active&&(!betting||!!p.stake));
  $("joinBtn").disabled=!can||v.seats.every(Boolean)||v.phase==="playing"||!!lock;
  $("joinHint").textContent=v.seats.every(Boolean)?"Meja penuh. Pilih meja lain.":v.phase==="playing"?"Ronde sedang berlangsung. Tunggu sebentar.":"Duduk untuk ikut ronde berikutnya.";
  $("leaveBtn").disabled=!can||v.phase==="playing"&&!!p?.stake;
  if($("betPanel").classList.contains("hidden")===false){$("chips").replaceChildren();for(const x of [1,2,5,10,20]){const n=r.min*x;if(n>r.max)continue;const b=make("button","chip"+(selected===n?" selected":""),fmt(n));b.disabled=!can||Number(profile?.saldo||0)<n;b.onclick=()=>{selected=n;render();};$("chips").append(b);}}
  $("betBtn").textContent="Pasang "+fmt(selected)+" poin";$("betBtn").disabled=!can||!!lock||Number(profile?.saldo||0)<selected;
  $("hitBtn").disabled=!can||!active;$("standBtn").disabled=!can||!active;$("doubleBtn").disabled=!can||!h||h.cards.length!==2||Number(profile?.saldo||0)<h.bet;$("splitBtn").disabled=!can||!h||p.hands.length!==1||h.cards.length!==2||h.cards[0].slice(0,-1)!==h.cards[1].slice(0,-1)||Number(profile?.saldo||0)<h.bet;
  $("waitPanel").textContent=v.phase==="result"?"Ronde selesai. Poin hasil sudah diperbarui.":v.phase==="playing"?"Menunggu giliran atau hasil ronde.":"Poin sudah dipasang. Tunggu kartu dibagikan.";
  updateTimer();
}
async function request(action,extra={},quiet=false){
  if(!configured||!user||busy)return false;
  busy=true;render();const r=room;
  try{
    const token=await user.getIdToken(),opId=crypto.randomUUID();
    const res=await fetch(WORKER_URL.replace(/\/$/,"")+"/action",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({room:r,action,round:view?.round||1,rev:view?.rev||0,opId,...extra})});
    const d=await res.json();if(d.serverTime)delta=d.serverTime-Date.now();if(d.view&&r===room)setView(d.view);
    if(!res.ok||!d.ok){message(d.error||"Tindakan gagal.");return false;}if(!quiet)message("");return true;
  }catch{message("Server belum terhubung. Pastikan Worker telah aktif.");return false;}
  finally{busy=false;render();}
}
document.querySelectorAll(".room").forEach(b=>b.onclick=async()=>{const target=b.dataset.room;if(target===room||busy||lock)return;if(me()){if(!await request("leave"))return;}selectRoom(target);});
$("joinBtn").onclick=()=>request("join");$("leaveBtn").onclick=()=>request("leave");$("betBtn").onclick=()=>request("bet",{amount:selected});
for(const action of ["hit","stand","double","split"])$(action+"Btn").onclick=()=>request(action);
$("homeLink").onclick=e=>{if(lock&&!confirm("Ronde masih berjalan. Pulang ke menu? Poin tetap akan dihitung otomatis; hindari memainkan game lain sampai ronde selesai."))e.preventDefault();};
$("historyBtn").onclick=async()=>{if(!user)return;$("historyDialog").showModal();$("historyList").textContent="Memuat…";try{const q=query(collection(db,"blackjackHistory",user.uid,"rounds"),orderBy("at","desc"),limit(10)),snap=await getDocs(q);$("historyList").replaceChildren();if(snap.empty)$("historyList").textContent="Belum ada ronde selesai.";snap.forEach(d=>{const x=d.data(),e=make("div","history-row"),left=make("div","",rooms[x.room]?.name+" · Ronde "+x.round);left.append(make("small","",new Date(x.at).toLocaleString("id-ID")),make("small","","Terpasang "+fmt(x.stake)+" · Kembali "+fmt(x.payout)));e.append(left,make("strong","",(x.net>0?"+":"")+fmt(x.net)+" poin"));$("historyList").append(e);});}catch{$("historyList").textContent="Riwayat belum dapat dimuat.";}}; 
$("closeHistory").onclick=()=>$("historyDialog").close();
initEffects();show("setup",!configured);render();
onAuthStateChanged(auth,u=>{unsub();unsubs.forEach(fn=>fn());unsubs=[];user=u;profile=null;profileReady=false;lock=null;lockReady=false;if(!u){location.replace("./index.html");return;}
  unsubs.push(onSnapshot(doc(db,"users",u.uid),s=>{profile=s.exists()?s.data():null;profileReady=true;if(!profile)message("Profil pengguna belum terdaftar.");render();},()=>{profileReady=false;message("Profil tidak dapat dibaca.");render();}));
  unsubs.push(onSnapshot(doc(db,"blackjackLocks",u.uid),s=>{lock=s.exists()?s.data():null;lockReady=true;if(lock&&Object.hasOwn(rooms,lock.room)&&lock.room!==room)selectRoom(lock.room);else render();},()=>{lockReady=false;message("Status ronde tidak dapat dibaca. Periksa Rules.");render();}));
  selectRoom(room);
});
setInterval(updateTimer,500);setInterval(()=>{if(me()&&!busy&&!document.hidden&&snapshotReady)request("heartbeat",{},true);},60000);
document.addEventListener("visibilitychange",()=>{if(!document.hidden){render();if(me()&&!busy)request("heartbeat",{},true);}});
