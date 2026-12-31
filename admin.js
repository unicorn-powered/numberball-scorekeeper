'use strict';
// Private admin: read-all plus confirmed, archived deletion. All-room listing is protected by Realtime Database
// Security Rules checking root.child('admins').child(auth.uid) == true.
// This page uses its OWN named Firebase app, isolated from the scorekeeper's
// anonymous authentication and live scoring transactions.
const $ = id => document.getElementById(id);
const conf = window.NUMBERBALL_FIREBASE_CONFIG || {};
const configOK = ['apiKey','authDomain','databaseURL','projectId','appId'].every(k=>typeof conf[k]==='string'&&!!conf[k].trim());
let firebasePromise=null, authorised=false, busy=false;
let rooms=[], profiles=[], rosters=[], activeRoom=null,activeProfile=null,globalPlayerSessions={};
const escapeHtml = input => String(input??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
const dollars = n => (n<0?'−':'')+'$'+Math.abs(Number(n)||0).toLocaleString('en-SG',{maximumFractionDigits:0});
const signed = n => (n>0?'+':'')+dollars(n);
const dt = ts => Number.isFinite(Number(ts))&&Number(ts)>0 ? new Date(Number(ts)).toLocaleString('en-SG',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : 'Date unavailable';
const periodStart = (p, now=new Date()) => {const d=new Date(now);d.setHours(0,0,0,0);if(p==='today')return +d;if(p==='week'){d.setDate(d.getDate()-(d.getDay()+6)%7);return +d;}if(p==='month'){d.setDate(1);return +d;}return 0;};
const dateFromEvent = (e,fallback) => {const v=Date.parse(e?.time||'');return Number.isFinite(v)?v:fallback;};
const collect = raw => Array.isArray(raw)?raw.filter(Boolean):raw&&typeof raw==='object'?Object.values(raw).filter(Boolean):[];
function normaliseRoom(code,raw){
 const d=raw?.data||{};const players=collect(d.players).filter(p=>p&&typeof p.id==='string');const events=collect(d.events).filter(e=>e&&typeof e.kind==='string');
 const rates={game:Number(d.rates?.game??2),bonus:Number(d.rates?.bonus??1),foul:Number(d.rates?.foul??1)};
 const stats=Object.fromEntries(players.map(p=>[p.id,{game:0,bonus:0,foul:0,baoGame:0,baoBonus:0,bonusBallFouls:0,bonusFoulReceived:0,net:0,foulCost:0}]));
 let pool=0, wins=0, bonuses=0, fouls=0;
 for(const e of events){
  const v=valuedEvent(e,rates,players);
  if(e.kind==='game'){wins++;if(stats[e.actor])stats[e.actor].game++;}
  if(e.kind==='bonus'){bonuses++;if(stats[e.actor])stats[e.actor].bonus++;}
  if(e.kind==='foul'){const q=Math.max(0,Number(e.quantity)||0);fouls+=q;if(stats[e.actor]){stats[e.actor].foul+=q;stats[e.actor].foulCost+=Number(v.poolDelta)||0;}}
  if(players.length>2 && ['game','bonus'].includes(e.kind) && Array.isArray(e.payers)&&e.payers.length===1&&e.payers[0]!==e.actor && stats[e.payers[0]]){
   stats[e.payers[0]][e.kind==='game'?'baoGame':'baoBonus']++;
  }
  if(e.kind==='foul'){
   pool+=Number(v.poolDelta)||0;const penalty=bonusFoulAllocation(e,rates,players);
   if(penalty){stats[e.actor].bonusBallFouls++;if(penalty.bao)stats[e.actor].baoBonus++;for(const id of Object.keys(penalty.receivers))stats[id].bonusFoulReceived++;}
  }
  for(const [pid,delta] of Object.entries(v.deltas))if(stats[pid])stats[pid].net+=Number(delta)||0;
 }
 const createdAt=Number(raw?.createdAt)||0;
 const latest=Math.max(createdAt,...events.map(e=>dateFromEvent(e,createdAt)));
 return {code,raw,players,events,rates,stats,pool,gameCount:wins,bonusCount:bonuses,foulCount:fouls,createdAt,latest,bill:d.tableSettlement||null};
}
// Same Option A rate-recalculation semantics as the live scorekeeper.
// A bonus-ball foul is a single ledger event: one foul-pool fee and one
// player-to-player transfer. Store recipient IDs (not positions) for replay.
function bonusFoulAllocation(event,rates,players){
 if(event?.kind!=='foul'||!['first','all'].includes(event.bonusFoul)||Number(event.quantity)!==1)return null;
 const ids=players.map(p=>p.id),others=ids.filter(id=>id!==event.actor),rate=Number(rates.bonus);
 if(!ids.includes(event.actor)||!others.length||!Number.isSafeInteger(rate)||rate<0||rate>10000)return null;
 const first=event.bonusFoul==='first';
 if(first&&!others.includes(event.bonusRecipient))return null;
 const receivers=Object.fromEntries((first?[event.bonusRecipient]:others).map(id=>[id,first?rate*others.length:rate]));
 const total=rate*others.length,deltas=Object.fromEntries(ids.map(id=>[id,0]));
 deltas[event.actor]=-total;for(const [id,amount] of Object.entries(receivers))deltas[id]=amount;
 return {mode:event.bonusFoul,total,receivers,deltas,bao:first&&ids.length>2};
}
function valuedEvent(e,rates,players){
 const ids=players.map(p=>p.id),old=e.deltas||{};
 if(e.kind==='foul'){
  const qty=Number(e.quantity);
  if(Number.isSafeInteger(qty)&&qty>=0){
   const poolDelta=qty*rates.foul,penalty=bonusFoulAllocation(e,rates,players);
   return {amount:poolDelta+(penalty?.total||0),poolDelta,deltas:penalty?.deltas||{}};
  }
  return {amount:Number(e.poolDelta??e.amount??0),poolDelta:Number(e.poolDelta??e.amount??0),deltas:{}};
 }
 if(e.kind==='game'||e.kind==='bonus'){
  const payers=Array.isArray(e.payers)?e.payers:[];
  const opponents=ids.filter(id=>id!==e.actor);
  const valid=ids.includes(e.actor)&&payers.length>0&&new Set(payers).size===payers.length&&payers.every(id=>opponents.includes(id));
  const all=valid&&payers.length===opponents.length,bao=valid&&payers.length===1;
  if((all||bao)&&Number.isFinite(Number(e.rate))){
   const total=rates[e.kind]*opponents.length, deltas=Object.fromEntries(ids.map(id=>[id,0]));
   deltas[e.actor]=total;
   if(all)opponents.forEach(id=>deltas[id]-=rates[e.kind]);else deltas[payers[0]]-=total;
   return {amount:total,poolDelta:0,deltas};
  }
 }
 return {amount:Number(e.total??e.amount??0),poolDelta:Number(e.poolDelta||0),deltas:old};
}
function safeError(err){const msg=String(err?.code||err?.message||err||'Unknown error');
 if(/auth\/invalid-(credential|email)|auth\/wrong-password|auth\/user-not-found/.test(msg))return 'Wrong email or password. Use the admin user you created in Firebase Authentication.';
 if(/auth\/operation-not-allowed/.test(msg))return 'Enable Email/Password under Firebase Authentication → Sign-in method.';
 if(/auth\/too-many-requests/.test(msg))return 'Too many attempts. Try later.';
 if(/permission.denied|PERMISSION_DENIED/i.test(msg))return 'Not authorised to list rooms. Check the admin UID allowlist and publish the supplied Firebase rules.';
 return msg.slice(0,220);
}
async function getFirebase(){
 if(!configOK)throw Error('Firebase config missing. Keep your existing firebase-config.js beside admin.html.');
 if(!firebasePromise)firebasePromise=(async()=>{
  const v='13.3.0';const [app,auth,db]=await Promise.all([
   import('https://www.gstatic.com/firebasejs/'+v+'/firebase-app.js'),
   import('https://www.gstatic.com/firebasejs/'+v+'/firebase-auth.js'),
   import('https://www.gstatic.com/firebasejs/'+v+'/firebase-database.js')]);
  const instance=app.initializeApp(conf,'numberball-admin');
  return {authAPI:auth,dbAPI:db,auth:auth.getAuth(instance),db:db.getDatabase(instance)};
 })().catch(e=>{firebasePromise=null;throw e;});
 return firebasePromise;
}
function setStatus(msg,error=false){$('adminStatus').textContent=msg;$('adminStatus').classList.toggle('error',error);}
function showLogin(msg=''){
 authorised=false;rooms=[];rosters=[];profiles=[];activeRoom=null;activeProfile=null;
 $('dashboard').hidden=true;$('loginScreen').hidden=false;$('approvalPanel').hidden=true;
 $('loginError').hidden=!msg;$('loginError').textContent=msg;
 $('adminPassword').value='';
}
function showNotApproved(uid){
 authorised=false;$('dashboard').hidden=true;$('loginScreen').hidden=false;
 $('adminLoginForm').hidden=true;$('loginError').hidden=true;$('approvalPanel').hidden=false;
 $('adminUid').textContent=uid;
}
function showLoginForm(){showLogin();$('adminLoginForm').hidden=false;}
async function loadAll(){
 if(busy)return;busy=true;
 const refresh=$('refreshAdminBtn');refresh.disabled=true;setStatus('Checking admin access and fetching all rooms…');
 try{
  const fb=await getFirebase();const user=fb.auth.currentUser;if(!user){showLoginForm();return;}
  // Both collection reads are allowed ONLY by an allowlisted admin UID.
  const [roomsSnap,rostersSnap,profilesSnap,sessionIndexSnap]=await Promise.all([
   fb.dbAPI.get(fb.dbAPI.ref(fb.db,'rooms')),
   fb.dbAPI.get(fb.dbAPI.ref(fb.db,'rosters')),
   fb.dbAPI.get(fb.dbAPI.ref(fb.db,'players')),
   fb.dbAPI.get(fb.dbAPI.ref(fb.db,'playerSessions'))
  ]);
  const incoming=roomsSnap.val()||{};
  rooms=Object.entries(incoming).filter(([id,r])=>r&&typeof r==='object').map(([code,r])=>normaliseRoom(code,r)).sort((a,b)=>b.createdAt-a.createdAt||a.code.localeCompare(b.code));
  const rosterData=rostersSnap.val()||{};
  rosters=Object.entries(rosterData).filter(([id,r])=>r&&typeof r==='object').map(([id,r])=>({id,name:String(r.name||'Players'),raw:r}));
  profiles=Object.entries(profilesSnap.val()||{}).filter(([id,p])=>p&&p.name).map(([id,p])=>({id,name:String(p.name),nickname:String(p.nickname||''),note:String(p.note||''),createdAt:Number(p.createdAt)||0,archivedAt:Number(p.archivedAt)>0?Number(p.archivedAt):null,shortCode:String(p.shortCode||''),rosterId:rosters.find(r=>r.raw.profiles?.[id])?.id||null,rosterName:rosters.some(r=>r.raw.profiles?.[id])?'Imported player':'Shared player'}));
  globalPlayerSessions=sessionIndexSnap.val()||{};
  authorised=true;$('loginScreen').hidden=true;$('dashboard').hidden=false;
  $('adminSignedEmail').textContent=user.email||'Approved admin';
  renderDashboard();setStatus('Last loaded '+new Date().toLocaleTimeString('en-SG')+' · Admin access confirmed');
 }catch(err){
  console.warn('Admin read denied or failed',err);
  const fb=await getFirebase().catch(()=>null);const user=fb?.auth?.currentUser;
  if(user&&/permission.denied|PERMISSION_DENIED/i.test(String(err?.message||err))){showNotApproved(user.uid);}
  else if(user){showLogin(safeError(err));$('adminLoginForm').hidden=true;$('approvalPanel').hidden=false;$('adminUid').textContent=user.uid;}
  else showLogin(safeError(err));
 }finally{busy=false;refresh.disabled=false;}
}
function renderDashboard(){
 $('adminTotalRooms').textContent=rooms.length.toLocaleString('en-SG');
 $('adminTotalGames').textContent=rooms.reduce((s,r)=>s+r.gameCount,0).toLocaleString('en-SG');
 $('adminTotalFouls').textContent=rooms.reduce((s,r)=>s+r.foulCount,0).toLocaleString('en-SG');
 $('adminTotalProfiles').textContent=profiles.length.toLocaleString('en-SG');
 renderRooms();renderProfiles();
 if(activeRoom&&rooms.some(r=>r.code===activeRoom))renderRoomDetail(activeRoom);
 if(activeProfile&&profiles.some(p=>p.id===activeProfile))renderProfileDetail(activeProfile);
}
// Display the registered identity in administration too, even for older rooms
// where a nickname was originally saved into the room's player.name.
function adminPlayerName(player){
 if(!player)return 'Unknown';
 const registered=player.profileId?profiles.find(p=>p.id===player.profileId):null;
 return String(registered?.name||player.name||'Unknown');
}
function renderRooms(){
 const query=$('adminSearch').value.trim().toLowerCase(),start=periodStart($('adminPeriod').value);
 const filtered=rooms.filter(r=>r.createdAt>=start&&(!query||r.code.toLowerCase().includes(query)||r.players.some(p=>adminPlayerName(p).toLowerCase().includes(query))||dt(r.createdAt).toLowerCase().includes(query)));
 $('roomsCount').textContent=filtered.length+' of '+rooms.length+' rooms';
 $('adminRooms').innerHTML=filtered.length?filtered.map(r=>`<div class="adminRecord"><button type="button" class="card ${r.code===activeRoom?'active':''}" data-room="${escapeHtml(r.code)}"><span class="cardTop"><strong class="code">${escapeHtml(r.code)}</strong><span class="date">${escapeHtml(dt(r.createdAt))}</span></span><span class="names">${escapeHtml(r.players.map(adminPlayerName).join(' · ')||'No player names')}</span><span class="cardMeta">${r.gameCount} game${r.gameCount===1?'':'s'} · ${r.bonusCount} bonus · ${r.foulCount} fouls · ${r.events.length} actions</span><span class="roomStatus ${r.raw?.data?.settledAt?'settled':r.raw?.data?.endedAt?'ended':''}">${r.raw?.data?.settledAt?'SETTLED':r.raw?.data?.endedAt?'ENDED':'LIVE'}</span><span class="view">View full session →</span></button><button type="button" class="recordDelete" data-delete-room="${escapeHtml(r.code)}" aria-label="Delete session ${escapeHtml(r.code)}">Archive &amp; delete</button></div>`).join(''):'<div class="empty">No sessions match this filter.</div>';
}
// SESSION CHART — identical read-only implementation in the scoreboard and admin.
// Values are derived from the current rates and the event ledger, not stored balances.
function sessionChartData(players,events,rates){
 const ids=players.map(p=>p.id),zero=()=>Object.fromEntries(ids.map(id=>[id,0]));
 const rounds=new Map();let inferred=1;
 for(const e of events){
  if(!e||!['game','bonus','foul','manual'].includes(e.kind))continue;
  const raw=Number(e.gameNo),no=Number.isSafeInteger(raw)&&raw>=1?raw:inferred;
  if(!rounds.has(no))rounds.set(no,{number:no,winner:null,net:zero(),foul:zero(),wins:zero(),bonuses:zero(),foulCount:zero(),bonusBallFouls:zero(),gameBao:zero(),bonusBao:zero()});
  const r=rounds.get(no),v=valuedEvent(e,rates,players);
  for(const id of ids)r.net[id]+=Number(v.deltas?.[id])||0;
  if(e.kind==='bonus'&&ids.includes(e.actor))r.bonuses[e.actor]++;
  if(e.kind==='foul'&&ids.includes(e.actor)){
   r.foul[e.actor]+=Number(v.poolDelta)||0;
   r.foulCount[e.actor]+=Math.max(0,Number(e.quantity)||0);
   const penalty=bonusFoulAllocation(e,rates,players);
   if(penalty){r.bonusBallFouls[e.actor]++;if(penalty.bao)r.bonusBao[e.actor]++;}
  }
  if(ids.length>2&&['game','bonus'].includes(e.kind)&&ids.includes(e.actor)&&Array.isArray(e.payers)&&e.payers.length===1&&e.payers[0]!==e.actor&&ids.includes(e.payers[0]))r[e.kind==='game'?'gameBao':'bonusBao'][e.payers[0]]++;
  if(e.kind==='game'){if(ids.includes(e.actor)){r.winner=e.actor;r.wins[e.actor]++;}inferred=Math.max(inferred,no+1);}
 }
 const running=zero(),fees=zero(),wins=zero();
 return [...rounds.values()].sort((a,b)=>a.number-b.number).map(r=>{
  for(const id of ids){running[id]+=r.net[id];fees[id]+=r.foul[id];wins[id]+=r.wins[id];}
  return {...r,running:{...running},fees:{...fees},runningWins:{...wins}};
 });
}
function sessionChartValue(r,id,mode,afterFouls){
 if(!r)return 0;
 if(mode==='wins')return r.runningWins[id]||0;
 if(mode==='game')return (r.net[id]||0)-(afterFouls?(r.foul[id]||0):0);
 return (r.running[id]||0)-(afterFouls?(r.fees[id]||0):0);
}
function sessionChartScale(values,mode){
 // Nice, integer ticks; always show the zero line. Use a nonzero span for all-zero sessions.
 const min=Math.min(0,...values),max=Math.max(0,...values),range=Math.max(1,max-min);
 const ideal=range/4,base=10**Math.floor(Math.log10(ideal)),step=Math.max(1,[1,2,5,10].map(n=>n*base).find(n=>n>=ideal)||10*base);
 let lo=Math.floor(min/step)*step,hi=Math.ceil(max/step)*step;
 if(lo===hi){hi=step;if(mode!=='wins')lo=-step;}
 const ticks=[];for(let n=lo;n<=hi;n+=step)ticks.push(n);
 return {lo,hi,ticks};
}
const sessionChartShapes=['●','■','◆','▲'];
const sessionChartDash=['','6 3','2 3','9 3 2 3'];
const sessionChartViews=new WeakMap();
function sessionChartMoney(value,axis=false){
 const n=Math.round(value*100)/100,abs=Math.abs(n);
 const label=axis&&abs>=1000000?(abs/1000000).toLocaleString('en-SG',{maximumFractionDigits:1})+'m':axis&&abs>=1000?(abs/1000).toLocaleString('en-SG',{maximumFractionDigits:1})+'k':abs.toLocaleString('en-SG',{maximumFractionDigits:2});
 return (n<0?'−':n>0&&!axis?'+':'')+'$'+label;
}
function sessionChartMarker(x,y,i,size,selected){
 const cls='scPoint scSeries'+i+(selected?' scSelectedPoint':''),s=size;
 if(i===1)return '<rect class="'+cls+'" x="'+(x-s)+'" y="'+(y-s)+'" width="'+(2*s)+'" height="'+(2*s)+'" rx="1"/>';
 if(i===2)return '<path class="'+cls+'" d="M '+x+' '+(y-s*1.3)+' L '+(x+s*1.3)+' '+y+' L '+x+' '+(y+s*1.3)+' L '+(x-s*1.3)+' '+y+' Z"/>';
 if(i===3)return '<path class="'+cls+'" d="M '+x+' '+(y-s*1.4)+' L '+(x+s*1.25)+' '+(y+s)+' L '+(x-s*1.25)+' '+(y+s)+' Z"/>';
 return '<circle class="'+cls+'" cx="'+x+'" cy="'+y+'" r="'+s+'"/>';
}
function sessionChartMarkup(data,players,mode,afterFouls,selected,width,ended){
 const w=Math.max(252,Math.min(1000,Math.round(width)||500)),h=w<440?241:275;
 const left=52,right=w-17,top=15,bottom=h-39;
 const points=mode==='game'?data:[null,...data],n=points.length;
 const values=points.flatMap(r=>players.map(p=>sessionChartValue(r,p.id,mode,afterFouls)));
 const {lo,hi,ticks}=sessionChartScale(values,mode);
 const x=i=>n===1?(left+right)/2:left+(right-left)*i/(n-1);
 const y=v=>top+(hi-v)/(hi-lo)*(bottom-top);
 const roundVal=(r,p)=>sessionChartValue(r,p.id,mode,afterFouls);
 const selectedIndex=points.findIndex(r=>r?.number===selected);
 const step=n>1?(right-left)/(n-1):right-left;
 // Offset only coincident values in a round, not the numeric y coordinate.
 const offset=(r,j)=>{
  if(!r)return 0;
  const same=players.map((p,i)=>({i,v:roundVal(r,p)})).filter(p=>p.v===roundVal(r,players[j])).map(p=>p.i);
  return same.length>1?(same.indexOf(j)-(same.length-1)/2)*Math.min(6,step/(same.length+1)):0;
 };
 const px=(r,i,j)=>x(i)+offset(r,j),num=v=>Math.round(v*100)/100;
 const axis=mode==='wins'?'Games won':'SGD';
 const pendingIndex=points.findIndex(r=>r&&!r.winner);
 const guide=pendingIndex>=0?'<rect class="scPending" x="'+num(Math.max(left,x(pendingIndex)-step/2))+'" y="'+top+'" width="'+num(Math.min(right,x(pendingIndex)+step/2)-Math.max(left,x(pendingIndex)-step/2))+'" height="'+(bottom-top)+'"/>':'';
 const selectedGuide=selectedIndex>=0?'<line class="scCursor" x1="'+num(x(selectedIndex))+'" x2="'+num(x(selectedIndex))+'" y1="'+top+'" y2="'+bottom+'"/>':'';
 const grid=ticks.map(t=>'<line class="scGrid'+(t===0?' scZero':'')+'" x1="'+left+'" x2="'+right+'" y1="'+num(y(t))+'" y2="'+num(y(t))+'"/><text class="scTick" x="'+(left-7)+'" y="'+num(y(t)+4)+'" text-anchor="end">'+(mode==='wins'?t:sessionChartMoney(t,true))+'</text>').join('');
 const stride=Math.max(1,Math.ceil((n-1)/Math.max(1,Math.floor((right-left)/27))));
 const axisLabels=points.map((r,i)=>{if(i!==n-1&&i%stride!==0)return '';if(i!==n-1&&n-1-i<stride)return '';
  return '<text class="scTick" x="'+num(x(i))+'" y="'+(bottom+17)+'" text-anchor="middle">'+(r?r.number+(!r.winner?'*':''):'0')+'</text>';
 }).join('');
 const lines=players.map((p,j)=>points.slice(1).map((r,k)=>{
  const a=points[k];return '<line class="scLine scSeries'+j+(r&&!r.winner?' scUnfinished':'')+'" x1="'+num(px(a,k,j))+'" y1="'+num(y(roundVal(a,p)))+'" x2="'+num(px(r,k+1,j))+'" y2="'+num(y(roundVal(r,p)))+'" stroke-dasharray="'+sessionChartDash[j]+'"/>';
 }).join('')).join('');
 const marks=points.map((r,i)=>r?players.map((p,j)=>sessionChartMarker(num(px(r,i,j)),num(y(roundVal(r,p))),j,r.number===selected?4.8:3.8,r.number===selected)).join(''):'').join('');
 const hit=points.map((r,i)=>{if(!r)return '';const start=i===0?left-10:(x(i-1)+x(i))/2,end=i===n-1?right+10:(x(i)+x(i+1))/2;
  return '<rect class="scHit" data-sc-round="'+r.number+'" x="'+num(start)+'" y="'+top+'" width="'+num(end-start)+'" height="'+(bottom-top)+'"/>';
 }).join('');
 return '<svg class="scSvg" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+axis+' by game for all players; select a game below for exact values"><text class="scAxis" x="'+left+'" y="10">'+axis+'</text>'+guide+grid+selectedGuide+lines+marks+axisLabels+'<text class="scAxis" x="'+num((left+right)/2)+'" y="'+(h-4)+'" text-anchor="middle">Game</text>'+hit+'</svg>';
}
function renderSessionChart(host,players,events,rates,roomKey,ended,playerName){
 if(!host)return;
 const previous=sessionChartViews.get(host);
 const view=previous?.room===roomKey?previous:{room:roomKey,mode:'running',afterFouls:true,selected:null,follow:true};
 view.players=players.slice().sort((a,b)=>String(a.id).localeCompare(String(b.id),'en')).map(p=>({id:p.id,name:playerName(p)}));
 view.data=sessionChartData(players,events,rates);view.ended=!!ended;
 if(view.follow||!view.data.some(r=>r.number===view.selected)){view.selected=view.data.at(-1)?.number??null;view.follow=true;}
 sessionChartViews.set(host,view);
 // Keep the plot controls stable during live updates (focus, selection, keyboard).
 if(!previous||host.querySelector?.('.scControls')==null){
  host.innerHTML='<div class="scHead"><h3>Session performance</h3><span class="scCount"></span></div><div class="scControls"><div class="scModes" role="group" aria-label="Performance metric"><button type="button" data-sc-mode="running">Running net</button><button type="button" data-sc-mode="game">Per game</button><button type="button" data-sc-mode="wins">Wins</button></div><label class="scFee"><input type="checkbox" data-sc-fees checked> Include foul fees</label></div><div class="scPlot"></div><div class="scInspect"><div class="scInspectHead"><div><strong class="scRound"></strong><small class="scWinner"></small></div><label class="scPicker"><span>View game</span><select aria-label="View game" data-sc-select></select></label></div><div class="scLegend"></div></div><p class="scNote"></p>';
  host.onclick=e=>{
   const current=sessionChartViews.get(host);if(!current)return;
   const target=e.target.closest?.('[data-sc-mode],[data-sc-round]');if(!target)return;
   if(target.dataset.scMode){current.mode=target.dataset.scMode;paintSessionChart(host);}
   else if(target.dataset.scRound){current.selected=Number(target.dataset.scRound);current.follow=current.selected===current.data.at(-1)?.number;paintSessionChart(host);}
  };
  host.onchange=e=>{
   const current=sessionChartViews.get(host);if(!current)return;
   if(e.target.hasAttribute?.('data-sc-fees'))current.afterFouls=e.target.checked;
   else if(e.target.hasAttribute?.('data-sc-select')){current.selected=Number(e.target.value);current.follow=current.selected===current.data.at(-1)?.number;}
   else return;
   paintSessionChart(host);
  };
  if(typeof ResizeObserver!=='undefined'&&!host._scObserver){
   host._scObserver=new ResizeObserver(()=>{const v=sessionChartViews.get(host),p=host.querySelector?.('.scPlot');if(v&&p&&p.clientWidth>0&&p.clientWidth!==v.plotWidth)paintSessionChart(host);});
   host._scObserver.observe(host);
  }
 }
 paintSessionChart(host);
}
function paintSessionChart(host){
 const v=sessionChartViews.get(host);if(!v||!host.querySelector)return;
 const find=q=>host.querySelector(q),plot=find('.scPlot'),count=find('.scCount'),inspect=find('.scInspect'),note=find('.scNote');
 if(!plot||!count||!inspect||!note)return;
 const completed=v.data.filter(r=>r.winner).length,pending=v.data.some(r=>!r.winner);
 count.textContent=completed+' completed'+(pending?' · '+(v.ended?'unfinished round':'live round'):'');
 for(const b of host.querySelectorAll('[data-sc-mode]'))b.setAttribute('aria-pressed',String(b.dataset.scMode===v.mode));
 find('.scFee').hidden=v.mode==='wins';find('[data-sc-fees]').checked=v.afterFouls;
 if(!v.data.length){plot.innerHTML='<div class="scEmpty">Record a game, bonus or foul to see player performance.</div>';inspect.hidden=true;note.textContent='';return;}
 inspect.hidden=false;
 v.plotWidth=plot.clientWidth||Math.max(252,(host.clientWidth||520)-26);
 plot.innerHTML=sessionChartMarkup(v.data,v.players,v.mode,v.afterFouls,v.selected,v.plotWidth,v.ended);
 const r=v.data.find(r=>r.number===v.selected)||v.data.at(-1);
 find('.scRound').textContent='Game '+r.number+(!r.winner?' · '+(v.ended?'Unfinished':'Live'):'');
 find('.scWinner').textContent=r.winner?(v.players.find(p=>p.id===r.winner)?.name||'Player')+' won':'No winner recorded yet';
 const select=find('[data-sc-select]'),options=v.data.map(r=>'<option value="'+r.number+'">Game '+r.number+(r.winner?'':v.ended?' (unfinished)':' (live)')+'</option>').join('');
 if(select.dataset.options!==options){select.innerHTML=options;select.dataset.options=options;}select.value=String(r.number);
 const series=v.players.map((p,j)=>{
  const val=sessionChartValue(r,p.id,v.mode,v.afterFouls);
  return '<div class="scLegendItem"><span class="scLegendName"><span class="scLegendShape scSeries'+j+'" aria-hidden="true">'+sessionChartShapes[j]+'</span><span title="'+escapeHtml(p.name)+'">'+escapeHtml(p.name)+'</span></span><strong class="scValue scSeries'+j+'">'+(v.mode==='wins'?val:sessionChartMoney(val))+'</strong></div>';
 }).join('');
 find('.scLegend').innerHTML=series;
 note.textContent=(v.mode==='wins'?'Cumulative games won.':(v.mode==='game'?'Net for each individual game.':'Running total from the start of the session.')+' Includes game, bonus and adjustments'+(v.afterFouls?', less recorded foul fees.':'. Foul fees excluded.')+' Table bill excluded.')+(pending?' * Unfinished round shown separately.':'')+' Tap a game on the chart to inspect all players.';
}

// SESSION ASSESSMENT — descriptive, rule-based review of completed rounds.
// No invented shot statistics, predictions, AI calls or stored scores.
function sessionAssessmentTotals(rows,id){
 const t={games:rows.length,wins:0,bonuses:0,bonusGames:0,fouls:0,cleanGames:0,bonusBallFouls:0,gameBao:0,bonusBao:0,net:0,positiveGames:0,bestWinStreak:0,bestCleanStreak:0};
 let winStreak=0,cleanStreak=0;
 for(const r of rows){
  const won=r.winner===id,bonus=r.bonuses[id]||0,foul=r.foulCount[id]||0,net=sessionChartValue(r,id,'game',true);
  t.wins+=Number(won);t.bonuses+=bonus;t.bonusGames+=Number(bonus>0);t.fouls+=foul;t.cleanGames+=Number(foul===0);
  t.bonusBallFouls+=r.bonusBallFouls[id]||0;t.gameBao+=r.gameBao[id]||0;t.bonusBao+=r.bonusBao[id]||0;
  t.net+=net;t.positiveGames+=Number(net>0);
  winStreak=won?winStreak+1:0;cleanStreak=foul===0?cleanStreak+1:0;
  t.bestWinStreak=Math.max(t.bestWinStreak,winStreak);t.bestCleanStreak=Math.max(t.bestCleanStreak,cleanStreak);
 }
 return {...t,winRate:t.games?t.wins/t.games:0,bonusRate:t.games?t.bonuses/t.games:0,foulRate:t.games?t.fouls/t.games:0,cleanRate:t.games?t.cleanGames/t.games:0};
}
function sessionAssessmentData(players,rounds){
 const complete=rounds.filter(r=>r.winner&&players.some(p=>p.id===r.winner)),n=complete.length,half=Math.floor(n/2);
 const rows=players.map(p=>({id:p.id,...sessionAssessmentTotals(complete,p.id),early:half>=3?sessionAssessmentTotals(complete.slice(0,half),p.id):null,late:half>=3?sessionAssessmentTotals(complete.slice(-half),p.id):null}));
 const avg=key=>rows.length?rows.reduce((sum,p)=>sum+p[key],0)/rows.length:0;
 return {games:n,partial:rounds.some(r=>!r.winner),half,players:rows,benchmark:{winRate:players.length?1/players.length:0,bonusRate:avg('bonusRate'),foulRate:avg('foulRate'),cleanRate:avg('cleanRate')}};
}
const saPct=n=>(n*100).toFixed(0)+'%';
const saRate=n=>Number(n).toFixed(2);
function sessionAssessmentStatus(value,benchmark,higher){
 const diff=value-benchmark;
 if(Math.abs(diff)<1e-9)return {label:'At benchmark',cls:'saEven'};
 return (higher?diff>0:diff<0)?{label:'Better than benchmark',cls:'saGood'}:{label:'Needs attention',cls:'saWatch'};
}
function sessionAssessmentInsights(p,b){
 const strengths=[];
 if(p.winRate>b.winRate+1e-9)strengths.push({title:'Game results',text:p.wins+' wins in '+p.games+' games, above the equal-share win rate. Longest win streak: '+p.bestWinStreak+'.'});
 if(p.bonuses>0&&p.bonusRate>=b.bonusRate-1e-9)strengths.push({title:'Bonus scoring',text:'Scored bonuses in '+p.bonusGames+' of '+p.games+' games, with '+p.bonuses+' bonuses recorded.'});
 if(p.fouls===0)strengths.push({title:'Clean session',text:'No recorded fouls across all '+p.games+' completed games.'});
 else if(p.foulRate<b.foulRate-1e-9)strengths.push({title:'Foul control',text:'Fewer fouls per game than the table average, with '+p.cleanGames+' foul-free games and a best clean streak of '+p.bestCleanStreak+'.'});
 if(!strengths.length&&p.cleanGames>0)strengths.push({title:'Foul-free rounds',text:p.cleanGames+' of '+p.games+' games were foul-free. Build on those clean rounds.'});
 if(!strengths.length&&p.wins>0)strengths.push({title:'Recorded wins',text:'Won '+p.wins+' of '+p.games+' games. Use those results as a starting point.'});
 if(!strengths.length)strengths.push({title:'Build a baseline',text:'No clear above-benchmark result in these recorded metrics yet. Track the same metrics in the next session.'});
 let focus;
 if(p.bonusBallFouls>0){
  focus={title:'Bonus ball discipline',text:p.bonusBallFouls+' of '+p.fouls+' recorded fouls involved the bonus ball. Practise controlled legal contact and cue-ball positioning; aim for fewer bonus ball fouls per game next session.'};
 }else if(p.foulRate>b.foulRate+1e-9){
  focus={title:'Reduce fouls',text:saRate(p.foulRate)+' fouls per game versus '+saRate(b.foulRate)+' at this table. Practise controlled cue-ball routes and aim to lower your foul rate.'};
 }else if(p.bonusRate<b.bonusRate-1e-9){
  focus={title:'Bonus scoring',text:saRate(p.bonusRate)+' bonuses per game versus '+saRate(b.bonusRate)+' at this table. Practise potting and position play; aim to improve bonuses per game.'};
 }else if(p.winRate<b.winRate-1e-9){
  focus={title:'Game results',text:'Win rate was '+saPct(p.winRate)+' versus a '+saPct(b.winRate)+' equal share. Review your game-winning opportunities and practise final-ball decisions.'};
 }else if(p.fouls>0){
  focus={title:'Build consistency',text:'Keep the current scoring rates while aiming for more foul-free games in the next session.'};
 }else{
  focus={title:'Maintain clean play',text:'Try to repeat the foul-free session while improving your bonus scoring or win rate. Compare over a similar number of games.'};
 }
 return {strengths,focus};
}
const sessionAnalysisViews=new WeakMap();
function renderSessionAnalysis(host,players,events,rates,roomKey,playerName,preferred){
 if(!host)return;
 const old=sessionAnalysisViews.get(host),same=old?.room===roomKey;
 const ordered=players.slice().sort((a,b)=>String(a.id).localeCompare(String(b.id),'en')).map(p=>({id:p.id,name:playerName(p)}));
 const selected=(same&&ordered.some(p=>p.id===old.selected))?old.selected:ordered.some(p=>p.id===preferred)?preferred:ordered[0]?.id;
 const data=sessionAssessmentData(players,sessionChartData(players,events,rates));
 const view={room:roomKey,selected,ordered,data};
 sessionAnalysisViews.set(host,view);
 if(!old||host.querySelector?.('.saTabs')==null){
  host.innerHTML='<div class="scHead"><h3>Performance analysis</h3><span class="saSample"></span></div><div class="saTabs" role="group" aria-label="Select player for analysis"></div><div class="saContent"></div>';
  host.onclick=e=>{
   const btn=e.target.closest?.('[data-sa-player]'),current=sessionAnalysisViews.get(host);
   if(!btn||!current||!current.ordered.some(p=>p.id===btn.dataset.saPlayer))return;
   current.selected=btn.dataset.saPlayer;paintSessionAnalysis(host);
  };
 }
 paintSessionAnalysis(host);
}
function paintSessionAnalysis(host){
 const v=sessionAnalysisViews.get(host);if(!v||!host.querySelector)return;
 const tabs=host.querySelector('.saTabs'),content=host.querySelector('.saContent'),sample=host.querySelector('.saSample');
 if(!tabs||!content||!sample)return;
 const {data}=v;
 sample.textContent=data.games+' completed game'+(data.games===1?'':'s');
 const markup=v.ordered.map((p,i)=>'<button type="button" data-sa-player="'+escapeHtml(p.id)+'" title="'+escapeHtml(p.name)+'" aria-pressed="false"><span aria-hidden="true" class="scLegendShape scSeries'+i+'">'+sessionChartShapes[i]+'</span><span>'+escapeHtml(p.name)+'</span></button>').join('');
 if(tabs.dataset.key!==markup){tabs.innerHTML=markup;tabs.dataset.key=markup;}
 for(const btn of tabs.querySelectorAll('[data-sa-player]'))btn.setAttribute('aria-pressed',String(btn.dataset.saPlayer===v.selected));
 const p=data.players.find(p=>p.id===v.selected);
 if(!p||!data.games){content.innerHTML='<div class="scEmpty">Complete a game to unlock each player’s performance analysis.</div>';return;}
 const b=data.benchmark;
 const metrics=[
  {label:'Win rate',value:p.winRate,bench:b.winRate,higher:true,fmt:saPct,detail:p.wins+' / '+p.games+' games won',compare:'Equal share'},
  {label:'Bonuses / game',value:p.bonusRate,bench:b.bonusRate,higher:true,fmt:saRate,detail:p.bonuses+' bonuses potted',compare:'Table average'},
  {label:'Fouls / game',value:p.foulRate,bench:b.foulRate,higher:false,fmt:saRate,detail:p.fouls+' recorded fouls',compare:'Table average'},
  {label:'Foul-free games',value:p.cleanRate,bench:b.cleanRate,higher:true,fmt:saPct,detail:p.cleanGames+' / '+p.games+' games clean',compare:'Table average'}
 ];
 const cards=metrics.map(m=>{
  const s=sessionAssessmentStatus(m.value,m.bench,m.higher);
  return '<div class="saMetric"><small>'+m.label+'</small><strong>'+m.fmt(m.value)+'</strong><span class="saMetricDetail">'+m.detail+'</span><div class="saBenchmark"><span>'+m.compare+' '+m.fmt(m.bench)+'</span><b class="'+s.cls+'">'+s.label+'</b></div></div>';
 }).join('');
 const insight=sessionAssessmentInsights(p,b);
 const extra=[['Net after foul fees',sessionChartMoney(p.net)],['Positive-net games',p.positiveGames+' / '+p.games],['Bonus-scoring games',p.bonusGames+' / '+p.games],['Best win streak',p.bestWinStreak],['Best foul-free streak',p.bestCleanStreak],['Bonus ball fouls',p.bonusBallFouls]];
 if(v.ordered.length>2)extra.push(['Game Bao given',p.gameBao],['Bonus Bao given',p.bonusBao]);
 const momentum=p.early&&p.late?'<div class="saMomentum"><div class="saSubhead"><h4>Session momentum</h4><span>First '+data.half+' vs last '+data.half+' games</span></div>'+
  [['Win rate','winRate',saPct,true],['Bonuses / game','bonusRate',saRate,true],['Fouls / game','foulRate',saRate,false]].map(([label,key,fmt,higher])=>{
   const a=p.early[key],z=p.late[key],diff=z-a,cls=Math.abs(diff)<1e-9?'saEven':(higher?diff>0:diff<0)?'saGood':'saWatch';
   const trend=Math.abs(diff)<1e-9?'Unchanged':(higher?diff>0:diff<0)?'Improved':'Declined';
   return '<div class="saTrend"><span>'+label+'</span><span>'+fmt(a)+' <span aria-hidden="true">→</span> <strong>'+fmt(z)+'</strong></span><b class="'+cls+'">'+trend+'</b></div>';
  }).join('')+(data.games%2?'<p class="scNote">Middle game excluded for equal sample sizes.</p>':'')+'</div>':'<p class="saSmallNote">Complete at least 6 games for a first-half vs second-half comparison.</p>';
 content.innerHTML=(data.games<5?'<p class="saSmallNote">Small sample — treat these results as an early snapshot, not a skill rating.</p>':'')+
  (data.partial?'<p class="saSmallNote">Unfinished round excluded from the analysis.</p>':'')+
  '<div class="saMetrics">'+cards+'</div><div class="saReview"><div class="saSubhead"><h4>What went well</h4></div><ul>'+insight.strengths.map(s=>'<li><b>'+escapeHtml(s.title)+'</b><span>'+escapeHtml(s.text)+'</span></li>').join('')+'</ul></div>'+
  '<div class="saFocus"><div class="saSubhead"><h4>Next session focus</h4></div><b>'+escapeHtml(insight.focus.title)+'</b><p>'+escapeHtml(insight.focus.text)+'</p></div>'+momentum+
  '<div class="saExtras">'+extra.map(([label,value])=>'<div><span>'+label+'</span><strong>'+value+'</strong></div>').join('')+'</div>'+
  '<p class="scNote">Benchmarks use this table’s completed games. Net excludes the table bill. '+(v.ordered.length>2?'Bonus Bao includes first-shot bonus ball fouls. ':'')+'Recorded outcomes guide the practice suggestions; shot difficulty, attempts and technique are not measured.</p>';
}

function renderRoomDetail(code){
 const r=rooms.find(x=>x.code===code);if(!r)return;
 activeRoom=code;renderRooms();const el=$('roomDetail');el.hidden=false;
 el.querySelector?.('#adminSessionChart')?._scObserver?.disconnect();
 const pname=id=>adminPlayerName(r.players.find(p=>p.id===id));
 const total=r.players.reduce((s,p)=>s+(r.stats[p.id]?.net||0),0);
 const playerRows=r.players.map(p=>{const t=r.stats[p.id]||{};const n=Number(t.net)||0;return `<tr><td><b>${escapeHtml(adminPlayerName(p))}</b>${p.profileId?'<br><small style="color:#a2b8c8">Linked profile</small>':''}</td><td>${t.game||0}</td><td>${t.bonus||0}</td><td>${t.foul||0}${t.bonusBallFouls?'<br><small style="color:var(--muted)">'+t.bonusBallFouls+' bonus ball</small>':''}</td><td>${(t.baoGame||0)+(t.baoBonus||0)}</td><td class="${n<0?'negative':'positive'}">${escapeHtml(signed(n))}</td></tr>`;}).join('');
 const logs=[...r.events].reverse().map(e=>{
  let title='Recorded action';
  if(e.kind==='game')title=pname(e.actor)+' won the game';
  if(e.kind==='bonus')title=pname(e.actor)+' scored a bonus';
  if(e.kind==='foul')title=pname(e.actor)+(e.bonusFoul?' · Bonus ball foul ('+(e.bonusFoul==='first'?'first shot':'all opponents')+')':' fouled × '+(Number(e.quantity)||1));
  if(e.kind==='manual')title='Manual score adjustment';
  const v=valuedEvent(e,r.rates,r.players);
  let detail='Game '+(e.gameNo||'—');
  const penalty=bonusFoulAllocation(e,r.rates,r.players);
  if(penalty)detail+=' · Pool +'+dollars(v.poolDelta)+' · '+(penalty.bao?'Bonus Bao to ':'Bonus to ')+Object.entries(penalty.receivers).map(([id,amount])=>pname(id)+' '+dollars(amount)).join(', ');
  if(['game','bonus'].includes(e.kind)&&Array.isArray(e.payers))detail+=' · Paid by '+e.payers.map(pname).join(', ');
  if(e.kind==='manual'&&e.reason)detail+=' · '+String(e.reason);
  detail+=' · '+dt(dateFromEvent(e,r.createdAt));if(e.correctedAt)detail+=' · Edited '+dt(e.correctedAt);
  return `<div class="event"><div><b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></div><strong class="eventAmount">${escapeHtml(dollars(e.kind==='foul'&&e.bonusFoul?-v.amount:e.kind==='foul'?v.poolDelta:v.amount))}</strong></div>`;
 }).join('');
 const bill=r.bill&&Number.isSafeInteger(Number(r.bill.costCents))?`<div class="bill"><b>Table bill:</b> $${(Number(r.bill.costCents)/100).toFixed(2)} · Paid upfront by <b>${escapeHtml(pname(r.bill.payerId))}</b> · Foul pool ${escapeHtml(dollars(r.pool))}. Open the live scoreboard to view the current combined settlement.</div>`:'<div class="bill">Table bill not entered yet. Foul pool '+escapeHtml(dollars(r.pool))+'.</div>';
 const roomLink='./index.html?room='+encodeURIComponent(code);
 el.innerHTML=`<div class="detailHead"><div><p class="kicker">${r.raw?.data?.settledAt?'SETTLED':r.raw?.data?.endedAt?'ENDED · PENDING SETTLEMENT':'LIVE'} · Read-only session</p><h2>${escapeHtml(code)}</h2><p class="muted">Created ${escapeHtml(dt(r.createdAt))} · Last activity ${escapeHtml(dt(r.latest))}</p></div><div class="detailHeaderBtns"><a class="secondary" href="${roomLink}">Open scorekeeper ↗</a><button type="button" class="secondary danger deleteDanger" id="deleteRoomDetail">Delete session</button><button type="button" class="secondary" id="closeRoomDetail">Close</button></div></div><div class="detailGrid"><div class="detailCell"><small>Players</small><strong>${r.players.length}</strong></div><div class="detailCell"><small>Games won</small><strong style="color:var(--purple)">${r.gameCount}</strong></div><div class="detailCell"><small>Bonuses</small><strong style="color:var(--accent)">${r.bonusCount}</strong></div><div class="detailCell"><small>Foul pool</small><strong style="color:var(--pink)">${escapeHtml(dollars(r.pool))}</strong></div></div><div class="sectionTitle">Player breakdown · Game / Bonus / Fouls / Bao</div><div class="tableWrap"><table><thead><tr><th>Player</th><th>Game</th><th>Bonus</th><th>Foul</th><th>Bao given</th><th>Net*</th></tr></thead><tbody>${playerRows}</tbody></table></div><p class="muted" style="margin:9px 0 15px">* Net includes game wins, bonuses and manual adjustments, not table fees. Historical rates are recalculated using the current session rates. Net balance checksum: ${escapeHtml(signed(total))}.</p>${bill}<section class="sessionChart" id="adminSessionChart" aria-label="Session performance chart"></section><section class="sessionChart sessionAnalysis" id="adminSessionAnalysis" aria-label="Player performance analysis"></section><div class="sectionTitle">Activity · ${r.events.length} recorded actions</div><div class="events">${logs||'<div class="empty">No recorded activity yet.</div>'}</div>`;
 const chart=el.querySelector?.('#adminSessionChart');if(chart)renderSessionChart(chart,r.players,r.events,r.rates,r.code,r.raw?.data?.endedAt,adminPlayerName);
 const analysis=el.querySelector?.('#adminSessionAnalysis');if(analysis)renderSessionAnalysis(analysis,r.players,r.events,r.rates,r.code,adminPlayerName);
 $('closeRoomDetail').onclick=()=>{el.hidden=true;activeRoom=null;renderRooms();};
 $('deleteRoomDetail').onclick=()=>openDeleteConfirm('room',code);
}
function profileTotals(p,start){
 const linked=rooms.map(r=>({r,player:r.players.find(x=>x.profileId===p.id)})).filter(x=>x.player);
 const totals={games:0,wins:0,bonus:0,foul:0,baoGame:0,baoBonus:0,baoBonusReceived:0,bonusBallFouls:0,bonusFoulReceived:0,net:0,foulCost:0};
 const sessions=[];
 for(const {r,player} of linked){
  const line={room:r.code,createdAt:r.createdAt,games:0,wins:0,bonuses:0,fouls:0,net:0};
  for(const e of r.events){
   const ts=dateFromEvent(e,r.createdAt);if(ts<start)continue;
   const v=valuedEvent(e,r.rates,r.players);
   if(e.kind==='game'){totals.games++;line.games++;if(e.actor===player.id){totals.wins++;line.wins++;}}
   if(e.kind==='bonus'&&e.actor===player.id){totals.bonus++;line.bonuses++;}
   if(e.kind==='foul'&&e.actor===player.id){const q=Number(e.quantity)||0;totals.foul+=q;line.fouls+=q;totals.foulCost+=Number(v.poolDelta)||0;}
   if(r.players.length>2&&['game','bonus'].includes(e.kind)&&Array.isArray(e.payers)&&e.payers.length===1&&e.payers[0]===player.id&&e.actor!==player.id)totals[e.kind==='game'?'baoGame':'baoBonus']++;
   if(r.players.length>2&&e.kind==='bonus'&&e.actor===player.id&&Array.isArray(e.payers)&&e.payers.length===1&&e.payers[0]!==player.id&&r.players.some(x=>x.id===e.payers[0]))totals.baoBonusReceived++;
   const penalty=bonusFoulAllocation(e,r.rates,r.players);
   if(penalty){if(e.actor===player.id){totals.bonusBallFouls++;if(penalty.bao)totals.baoBonus++;}if(Object.hasOwn(penalty.receivers,player.id)){totals.bonusFoulReceived++;if(penalty.bao)totals.baoBonusReceived++;}}
   const n=Number(v.deltas?.[player.id])||0;totals.net+=n;line.net+=n;
  }
  if(line.games||line.bonuses||line.fouls||line.net||r.createdAt>=start)sessions.push(line);
 }
 return {totals,sessions:sessions.sort((a,b)=>b.createdAt-a.createdAt),linkedRooms:linked.length};
}
function renderProfiles(){
 const q=$('adminPlayerSearch').value.trim().toLowerCase(),status=$('adminProfileStatus').value||'all';
 const filtered=profiles.filter(p=>(status==='all'||(status==='active'&&!p.archivedAt)||(status==='archived'&&p.archivedAt))&&(p.name.toLowerCase().includes(q)||p.nickname.toLowerCase().includes(q)||p.shortCode.toLowerCase().includes(q)||p.id.toLowerCase().includes(q)));
 $('profilesCount').textContent=filtered.length+' of '+profiles.length+' profiles';
 $('adminProfiles').innerHTML=filtered.length?filtered.map(p=>`<div class="adminRecord"><button type="button" class="playerCard ${p.id===activeProfile?'active':''}" data-profile="${escapeHtml(p.id)}"><span class="tag">${escapeHtml(p.shortCode||'PLAYER')}</span><span class="playerName">${escapeHtml(p.name)}${p.archivedAt?'<small class="adminArchived">ARCHIVED</small>':''}</span><span class="playerNote">${rooms.filter(r=>r.players.some(x=>x.profileId===p.id)).length} linked sessions</span><span class="view">View history →</span></button><div class="playerActions"><button type="button" class="recordArchive" data-archive-profile="${escapeHtml(p.id)}" aria-label="${p.archivedAt?'Restore':'Archive'} player ${escapeHtml(p.name)}">${p.archivedAt?'Restore player':'Archive player'}</button><button type="button" class="recordDelete" data-delete-profile="${escapeHtml(p.id)}" aria-label="Permanently delete player ${escapeHtml(p.name)}">Delete permanently</button></div></div>`).join(''):'<div class="empty">No players match this search.</div>';
}
function renderProfileDetail(id){
 const p=profiles.find(p=>p.id===id);if(!p)return;
 activeProfile=id;renderProfiles();const el=$('playerDetail');el.hidden=false;
 const info=profileTotals(p,periodStart($('adminPlayerPeriod').value)),t=info.totals;
 const winrate=t.games?Math.round(t.wins/t.games*100):0;
 const rows=info.sessions.map(s=>`<tr><td><button type="button" class="secondary" data-room-from-profile="${escapeHtml(s.room)}">${escapeHtml(s.room)}</button><small style="display:block;color:var(--muted)">${escapeHtml(dt(s.createdAt))}</small></td><td>${s.games}</td><td>${s.wins}</td><td>${s.bonuses}</td><td>${s.fouls}</td><td class="${s.net<0?'negative':'positive'}">${escapeHtml(signed(s.net))}</td></tr>`).join('');
 el.innerHTML=`<div class="detailHead"><div><p class="kicker">Player profile · ${escapeHtml(p.shortCode||'')}${p.archivedAt?' · ARCHIVED':''}</p><h2>${escapeHtml(p.name)}</h2><p class="muted">${escapeHtml(p.note||'No note')} · ${info.linkedRooms} total linked sessions</p></div><div class="detailHeaderBtns"><button type="button" class="secondary" id="renamePlayerDetail">✎ Edit name</button><button type="button" class="secondary recordArchive" id="archivePlayerDetail">${p.archivedAt?'Restore player':'Archive player'}</button><button type="button" class="secondary danger deleteDanger" id="deletePlayerDetail">Delete permanently</button><button type="button" class="secondary" id="closePlayerDetail">Close</button></div></div><div class="detailGrid"><div class="detailCell"><small>Win rate</small><strong style="color:var(--accent)">${winrate}%</strong></div><div class="detailCell"><small>Won / Played</small><strong>${t.wins}/${t.games}</strong></div><div class="detailCell"><small>Bonuses</small><strong style="color:var(--purple)">${t.bonus}</strong></div><div class="detailCell"><small>Fouls</small><strong style="color:var(--pink)">${t.foul}</strong></div><div class="detailCell"><small>Game Bao given</small><strong>${t.baoGame}</strong></div><div class="detailCell"><small>Bonus Bao given</small><strong>${t.baoBonus}</strong></div><div class="detailCell"><small>Bonus Bao received</small><strong>${t.baoBonusReceived}</strong></div><div class="detailCell"><small>Bonus ball fouls</small><strong>${t.bonusBallFouls}</strong></div><div class="detailCell"><small>Bonus foul payments received</small><strong>${t.bonusFoulReceived}</strong></div><div class="detailCell"><small>Game / Bonus net</small><strong style="font-size:17px;color:${t.net<0?'var(--pink)':'var(--mint)'}">${escapeHtml(signed(t.net))}</strong></div></div><div class="sectionTitle">Linked sessions (selected date period)</div><div class="tableWrap"><table><thead><tr><th>Room</th><th>Played</th><th>Won</th><th>Bonus</th><th>Foul</th><th>Net</th></tr></thead><tbody>${rows||'<tr><td colspan="6">No linked results for this period.</td></tr>'}</tbody></table></div><p class="muted" style="margin-top:9px">Win rate is games won ÷ all completed games played in joined sessions. Guest players without a linked profile are not included. Table fees excluded.</p>`;
 $('closePlayerDetail').onclick=()=>{el.hidden=true;activeProfile=null;renderProfiles();};
 $('renamePlayerDetail').onclick=()=>openRenameProfile(p.id);
 $('archivePlayerDetail').onclick=()=>openArchiveConfirm(p.id);
 $('deletePlayerDetail').onclick=()=>openDeleteConfirm('profile',p.id);
 el.querySelectorAll('[data-room-from-profile]').forEach(btn=>btn.onclick=()=>{switchTab('rooms');$('adminSearch').value=btn.dataset.roomFromProfile;$('adminPeriod').value='all';renderRoomDetail(btn.dataset.roomFromProfile);$('roomDetail').scrollIntoView({block:'start',behavior:'smooth'});});
}
function switchTab(tab){const room=tab==='rooms';$('roomsPane').hidden=!room;$('profilesPane').hidden=room;$('roomsTab').setAttribute('aria-selected',String(room));$('profilesTab').setAttribute('aria-selected',String(!room));}
function csvCell(v){return '"'+String(v??'').replaceAll('"','""')+'"';}
function downloadIndex(){const data=[['ROOM CODE','CREATED AT','LAST ACTIVITY','PLAYERS','GAMES','BONUSES','FOULS','FOUL POOL SGD','ACTIONS'],...rooms.map(r=>[r.code,dt(r.createdAt),dt(r.latest),r.players.map(adminPlayerName).join('; '),r.gameCount,r.bonusCount,r.foulCount,r.pool,r.events.length])];const csv=data.map(row=>row.map(csvCell).join(',')).join('\r\n');const a=document.createElement('a');const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));a.href=url;a.download='number-ball-all-sessions-'+new Date().toISOString().slice(0,10)+'.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);}
async function signOut(){try{const fb=await getFirebase();await fb.authAPI.signOut(fb.auth);}catch(e){console.warn(e)}showLoginForm();}

// One-time, non-destructive import from V0.9.12–14 per-roster storage into the public directory.
// Existing links keep their permanent profile IDs; room records are never changed.
async function importLegacyPlayers(){
 if(!authorised)return;
 const fb=await getFirebase();const btn=$('adminImportBtn');btn.disabled=true;
 try{
  const old=rosters.flatMap(roster=>Object.entries(roster.raw.profiles||{}).filter(([id,p])=>p&&p.name).map(([id,p])=>({id,data:p,rosterId:roster.id})));
  const playerSnap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'players'));
  const currently=playerSnap.val()||{};
  const updates={};let added=0,linked=0;
  for(const {id,data,rosterId} of old){
   if(!/^prof-[a-z0-9-]{10,80}$/.test(id)||currently[id])continue;
   const name=String(data.name||'').trim();if(!name)continue;
   updates['players/'+id]={name:name.slice(0,28),nickname:String(data.nickname||'').slice(0,28),note:String(data.note||'').slice(0,100),createdAt:Number(data.createdAt)||Date.now(),createdBy:fb.auth.currentUser.uid,shortCode:String(data.shortCode||'').slice(0,3)};added++;
  }
  for(const r of rosters){for(const [code,meta] of Object.entries(r.raw.sessions||{})){
   if(!/^[A-HJ-NP-Z2-9]{6}$/.test(code)&&!/^[A-HJ-NP-Z2-9]{8}$/.test(code))continue;
   if(!rooms.some(room=>room.code===code))continue;
   for(const profileId of Object.keys(meta?.participants||{})){
    if(!/^prof-[a-z0-9-]{10,80}$/.test(profileId)||globalPlayerSessions[profileId]?.[code])continue;
    updates[`playerSessions/${profileId}/${code}`]={createdAt:Number(meta?.createdAt)||Date.now()};linked++;
   }
  }}
  if(!Object.keys(updates).length){setStatus('No old profiles or linked sessions to import. Already up to date.');return;}
  if(!window.confirm(`Import ${added} existing player profiles and update ${linked} linked session indexes? No old records will be deleted.`))return;
  await fb.dbAPI.update(fb.dbAPI.ref(fb.db),updates);
  await loadAll();setStatus(`Imported ${added} profiles and ${linked} session indexes. Existing rooms unchanged.`);
 }catch(e){setStatus('Import failed: '+safeError(e),true)}finally{btn.disabled=false;}
}
// Admin-only rename. No room history is rewritten: linked players use immutable profile IDs.
let pendingRename=null;
function openRenameProfile(id){
 if(!authorised)return;
 const p=profiles.find(x=>x.id===id);if(!p)return;
 pendingRename={id,oldName:p.name};
 $('renameCurrent').value=p.name;$('renameNew').value=p.name;
 $('renameError').hidden=true;$('renameConfirm').disabled=false;
 $('adminRenameDialog').showModal();$('renameNew').focus();$('renameNew').select();
}
async function saveRenamedProfile(e){
 e.preventDefault();
 if(!authorised||!pendingRename)return;
 const {id,oldName}=pendingRename;
 const name=$('renameNew').value.trim(),err=$('renameError');err.hidden=true;
 if(!name||name.length>28){err.textContent='Enter a name between 1 and 28 characters.';err.hidden=false;return;}
 if(name===oldName){$('adminRenameDialog').close();pendingRename=null;return;}
 if(profiles.some(p=>p.id!==id&&p.name.toLocaleLowerCase()===name.toLocaleLowerCase())){
  err.textContent='Another registered player already has that name. Choose a distinct name.';err.hidden=false;return;
 }
 const btn=$('renameConfirm');btn.disabled=true;$('renameCancel').disabled=true;
 try{
  const fb=await getFirebase();
  if(!fb.auth.currentUser)throw Error('Admin sign-in expired. Sign in again.');
  // The Firebase SDK can call a transaction with null before loading remote data.
  // Updating only the name child preserves the rest of the profile (nickname, IDs,
  // timestamps) even if another device edits those fields at the same time.
  const profileRef=fb.dbAPI.ref(fb.db,'players/'+id);
  const nameRef=fb.dbAPI.ref(fb.db,'players/'+id+'/name');
  const latest=await fb.dbAPI.get(profileRef);
  if(!latest.exists()||latest.val()?.name!==oldName){
   throw Error('This player has changed or been deleted. Refresh Admin and try again.');
  }
  const result=await fb.dbAPI.runTransaction(nameRef,current=>{
   // A null *initial cache guess* must not abort the transaction. We propose
   // the new name, letting Firebase retry with the server value. If the
   // whole profile was deleted, the existing parent validation rejects the
   // orphaned name write and prevents the profile being recreated.
   if(current==null)return name;
   if(current!==oldName)return; // real competing rename: abort safely.
   return name;
  },{applyLocally:false});
  if(!result.committed)throw Error('This player has changed or been deleted. Refresh Admin and try again.');
  $('adminRenameDialog').close();pendingRename=null;
  await loadAll();setStatus('Registered name updated to '+name+'. Linked game history and player ID are unchanged.');
 }catch(error){err.textContent=safeError(error);err.hidden=false;}
 finally{btn.disabled=false;$('renameCancel').disabled=false;}
}
// Archive / restore is distinct from permanent deletion: only archivedAt changes.
let pendingArchive=null,archiveBusy=false;
function openArchiveConfirm(id){
 if(!authorised||archiveBusy||deleteBusy)return;
 const p=profiles.find(x=>x.id===id);if(!p)return;
 const restoring=!!p.archivedAt;
 pendingArchive={id,name:p.name,archivedAt:p.archivedAt||null,restoring};
 $('archiveTitle').textContent=restoring?'Restore player':'Archive player';
 $('archiveTarget').innerHTML=`<strong>${escapeHtml(p.name)}${p.shortCode?' · '+escapeHtml(p.shortCode):''}</strong><span>${rooms.filter(r=>r.players.some(q=>q.profileId===id)).length} linked sessions${restoring?' · Archived '+escapeHtml(dt(p.archivedAt)):''}</span>`;
 $('archiveExplain').textContent=restoring?'This player will appear in the new-session player picker again. Their existing history remains linked.':'Hide this player from new-session player choices and the default leaderboard. Their profile, ID, history and scores will be kept. You can restore them anytime.';
 $('archiveConfirm').textContent=restoring?'Restore player':'Archive player';
 $('archiveConfirm').disabled=false;$('archiveCancel').disabled=false;$('archiveError').hidden=true;
 $('adminArchiveDialog').showModal();
}
async function confirmArchivePlayer(){
 const a=pendingArchive;if(!a||!authorised||archiveBusy)return;
 archiveBusy=true;$('archiveConfirm').disabled=true;$('archiveCancel').disabled=true;$('archiveError').hidden=true;
 try{
  const fb=await getFirebase();if(!fb.auth.currentUser)throw Error('Sign in again.');
  const ref=fb.dbAPI.ref(fb.db,'players/'+a.id);
  const latest=await fb.dbAPI.get(ref);
  if(!latest.exists()||String(latest.val()?.name||'')!==a.name||(Number(latest.val()?.archivedAt)||null)!==a.archivedAt)throw Error('Player status changed. Refresh Admin and review before continuing.');
  // Transaction on the marker preserves all other fields and avoids competing status changes.
  const next=a.restoring?null:Date.now();
  const marker=fb.dbAPI.ref(fb.db,'players/'+a.id+'/archivedAt');
  const result=await fb.dbAPI.runTransaction(marker,current=>{
   // A null initial cache guess is safe for restoring; the server compares the
   // actual value on retry. Archive must abort if another admin has archived it.
   const actual=Number(current)||null;
   if(actual!==a.archivedAt&&!(a.restoring&&actual===null))return;
   return next;
  },{applyLocally:false});
  if(!result.committed)throw Error('Player status changed. Refresh Admin and try again.');
  // Use the local status immediately; the normal refresh then reconciles with Firebase.
  const p=profiles.find(p=>p.id===a.id);if(p)p.archivedAt=next;
  $('adminArchiveDialog').close();pendingArchive=null;await loadAll();
  setStatus(`${a.name} ${a.restoring?'restored':'archived'}. Player history and identity preserved.`);
 }catch(e){$('archiveError').textContent=safeError(e);$('archiveError').hidden=false;$('archiveConfirm').disabled=false;}
 finally{archiveBusy=false;$('archiveCancel').disabled=false;}
}
let pendingDeletion=null,deleteBusy=false;
function openDeleteConfirm(kind,id){
 if(!authorised||deleteBusy||archiveBusy)return;
 const item=kind==='room'?rooms.find(r=>r.code===id):profiles.find(p=>p.id===id);
 if(!item)return;
 pendingDeletion={kind,id,expected:kind==='room'?id:item.name,revision:kind==='room'?Number(item.raw?.data?.revision||0):null};
 const label=kind==='room'?'session '+id:'profile '+item.name;
 $('deleteTitle').textContent='Delete '+(kind==='room'?'session':'profile');
 $('deleteExplain').textContent=kind==='room'?`This permanently removes ${label} from live rooms. All scores and recorded actions in that room are deleted from the live app. An admin-only archive is saved first. Do not delete a room while people are scoring.`:`This removes ${label} from everyone's player list. Existing scoring events are retained, but the profile and its linked-history index are removed. Use Archive player instead to keep the profile accessible. An admin-only archive is saved first.`;
 $('deleteTarget').innerHTML=kind==='room'?
  `<strong>${escapeHtml(id)}</strong><span>${escapeHtml(item.players.map(adminPlayerName).join(' · '))}</span><span>${escapeHtml(dt(item.createdAt))} · ${item.gameCount} completed games · ${item.raw?.data?.settledAt?'Settled':item.raw?.data?.endedAt?'Ended · pending settlement':'Live'}</span>`:
  `<strong>${escapeHtml(item.name)} ${item.shortCode?'· '+escapeHtml(item.shortCode):''}</strong><span>${rooms.filter(r=>r.players.some(p=>p.profileId===id)).length} linked sessions · Created ${escapeHtml(dt(item.createdAt))}</span><span>Profile ID: ${escapeHtml(id)}</span>`;
 $('deleteAcknowledged').checked=false;$('deleteAcknowledged').disabled=false;
 $('deleteConfirm').disabled=true;$('deleteError').hidden=true;$('adminDeleteDialog').showModal();
}
async function confirmAdminDeletion(){
 const d=pendingDeletion;if(!d||!authorised||deleteBusy||!$('deleteAcknowledged').checked)return;
 deleteBusy=true;$('deleteAcknowledged').disabled=true;
 const btn=$('deleteConfirm');btn.disabled=true;$('deleteCancel').disabled=true;$('deleteError').hidden=true;
 try{
  const fb=await getFirebase();const user=fb.auth.currentUser;if(!user)throw Error('Sign in again.');
  const path=d.kind==='room'?'rooms/'+d.id:'players/'+d.id;
  const latest=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,path));
  if(!latest.exists())throw Error('Already deleted. Refresh Admin.');
  if(d.kind==='profile'&&String(latest.val()?.name||'')!==d.expected)throw Error('This profile was renamed. Refresh Admin and review before deleting.');
  if(d.kind==='room'&&Number(latest.val()?.data?.revision||0)!==d.revision)throw Error('This room received new results since you opened it. Refresh Admin and review before deleting.');
  const now=Date.now(),backupRoot=d.kind==='room'?'rooms':'players';
  const updates={};updates[`trash/${backupRoot}/${d.id}-${now}`]={deletedAt:now,deletedBy:user.uid,originalId:d.id,data:latest.val()};
  updates[path]=null;
  if(d.kind==='room'){
   for(const [profileId,links] of Object.entries(globalPlayerSessions))if(links?.[d.id])updates[`playerSessions/${profileId}/${d.id}`]=null;
   for(const r of rosters)if(r.raw.sessions?.[d.id])updates[`rosters/${r.id}/sessions/${d.id}`]=null;
  }else{
   const profile=profiles.find(p=>p.id===d.id);
   if(profile?.rosterId)updates[`rosters/${profile.rosterId}/profiles/${d.id}`]=null;
   // Archive and clear the profile's old history index without altering any room's scoring events.
   if(globalPlayerSessions[d.id])updates['playerSessions/'+d.id]=null;
   // Photo is removed atomically with the profile, not retained in the trash backup.
   updates['playerAvatars/'+d.id]=null;
  }
  await fb.dbAPI.update(fb.dbAPI.ref(fb.db),updates);
  $('adminDeleteDialog').close();pendingDeletion=null;
  if(d.kind==='room'){activeRoom=null;$('roomDetail').hidden=true;}
  else{activeProfile=null;$('playerDetail').hidden=true;}
  await loadAll();setStatus('Deleted '+(d.kind==='room'?'session ':'profile ')+d.id+'. Archived securely in Firebase /trash.');
 }catch(e){$('deleteError').textContent=safeError(e);$('deleteError').hidden=false;btn.disabled=false;}
 finally{deleteBusy=false;$('deleteCancel').disabled=false;$('deleteAcknowledged').disabled=false;}
}
async function initialise(){
 $('adminLoginForm').onsubmit=async e=>{
  e.preventDefault();$('loginError').hidden=true;const btn=$('adminLoginBtn');btn.disabled=true;
  try{const fb=await getFirebase();await fb.authAPI.setPersistence(fb.auth,fb.authAPI.browserSessionPersistence);await fb.authAPI.signInWithEmailAndPassword(fb.auth,$('adminEmail').value.trim(),$('adminPassword').value);$('adminPassword').value='';await loadAll();}
  catch(err){$('loginError').textContent=safeError(err);$('loginError').hidden=false;}
  finally{btn.disabled=false;}
 };
 $('copyUidBtn').onclick=async()=>{try{await navigator.clipboard.writeText($('adminUid').textContent);$('copyUidBtn').textContent='Copied ✓';}catch(e){$('copyUidBtn').textContent='Select the UID above to copy';}};
 $('retryAccessBtn').onclick=()=>loadAll();$('loginSignOutBtn').onclick=signOut;
 $('adminLogoutBtn').onclick=signOut;$('refreshAdminBtn').onclick=loadAll;
 $('exportIndexBtn').onclick=downloadIndex;
 $('adminImportBtn').onclick=importLegacyPlayers;
 $('deleteCancel').onclick=()=>{$('adminDeleteDialog').close();pendingDeletion=null;};
 $('deleteAcknowledged').onchange=()=>{$('deleteConfirm').disabled=!pendingDeletion||deleteBusy||!$('deleteAcknowledged').checked;};
 $('adminDeleteDialog').addEventListener('cancel',e=>{if(deleteBusy)e.preventDefault();});
 $('adminDeleteDialog').addEventListener('close',()=>{if(!deleteBusy)pendingDeletion=null;});
 $('deleteConfirm').onclick=confirmAdminDeletion;
 $('archiveCancel').onclick=()=>{$('adminArchiveDialog').close();pendingArchive=null;};
 $('archiveConfirm').onclick=confirmArchivePlayer;
 $('adminArchiveDialog').addEventListener('cancel',e=>{if(archiveBusy)e.preventDefault();});
 $('adminArchiveDialog').addEventListener('close',()=>{if(!archiveBusy)pendingArchive=null;});
 $('adminRenameForm').onsubmit=saveRenamedProfile;
 $('renameCancel').onclick=()=>{$('adminRenameDialog').close();pendingRename=null;};
 $('roomsTab').onclick=()=>switchTab('rooms');$('profilesTab').onclick=()=>switchTab('profiles');
 $('adminSearch').oninput=renderRooms;$('adminPeriod').onchange=renderRooms;
 $('adminProfileStatus').onchange=renderProfiles;
 $('adminPlayerSearch').oninput=renderProfiles;$('adminPlayerPeriod').onchange=()=>{if(activeProfile)renderProfileDetail(activeProfile);};
 $('adminRooms').onclick=e=>{const del=e.target.closest('[data-delete-room]');if(del){openDeleteConfirm('room',del.dataset.deleteRoom);return;}const btn=e.target.closest('[data-room]');if(btn){renderRoomDetail(btn.dataset.room);$('roomDetail').scrollIntoView({block:'start',behavior:'smooth'});}};
 $('adminProfiles').onclick=e=>{const archive=e.target.closest('[data-archive-profile]');if(archive){openArchiveConfirm(archive.dataset.archiveProfile);return;}const del=e.target.closest('[data-delete-profile]');if(del){openDeleteConfirm('profile',del.dataset.deleteProfile);return;}const btn=e.target.closest('[data-profile]');if(btn){renderProfileDetail(btn.dataset.profile);$('playerDetail').scrollIntoView({block:'start',behavior:'smooth'});}};
 if(!configOK){showLogin('Firebase config missing: check firebase-config.js exists in the same folder.');return;}
 try{const fb=await getFirebase();await fb.auth.authStateReady();if(fb.auth.currentUser)await loadAll();else showLoginForm();}
 catch(err){showLogin(safeError(err));}
}
initialise();
