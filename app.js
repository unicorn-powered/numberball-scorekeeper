'use strict';

// Room transport: no Firebase calls or external imports occur until a valid
// Firebase config is supplied and a visitor chooses Create / Join.
const session={mode:'none',code:null,uid:null,unsubscribe:null,unsubConnection:null,connected:false,dataReady:false};
const conf=window.NUMBERBALL_FIREBASE_CONFIG||{};
const configured=['apiKey','authDomain','databaseURL','projectId','appId'].every(k=>typeof conf[k]==='string'&&conf[k].trim().length>0);
let cloud=null, activeWrite=false;
const normalizeRoomCode=s=>String(s||'').replace(/[^A-Za-z0-9]/g,'').toUpperCase().slice(0,8);
const validRoomCode=code=>/^[A-HJ-NP-Z2-9]{6}$/.test(code)||/^[A-HJ-NP-Z2-9]{8}$/.test(code);
const roomAlphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateId(){const a=new Uint32Array(3);crypto.getRandomValues(a);return Date.now().toString(36)+'-'+Array.from(a,v=>v.toString(36)).join('');}
function generateRoomCode(){const bytes=new Uint32Array(6);crypto.getRandomValues(bytes);return Array.from(bytes,x=>roomAlphabet[x%roomAlphabet.length]).join('');}
function normalise(raw){const v=raw||{}, players=Array.isArray(v.players)?v.players:Object.values(v.players||{}),events=Array.isArray(v.events)?v.events:Object.values(v.events||{}),rates=v.rates||{};
 const safePlayers=players.length>=2&&players.length<=4?players:defaults().players;
 const bill=v.tableSettlement;
 const endedAt=Number.isSafeInteger(Number(v.endedAt))&&Number(v.endedAt)>0?Number(v.endedAt):null;
 const tableSettlement=bill&&typeof bill==='object'&&safePlayers.some(p=>p.id===bill.payerId)&&Number.isSafeInteger(bill.costCents)&&bill.costCents>=0&&bill.costCents<=100000000?{payerId:bill.payerId,costCents:bill.costCents}:null;
 return {players:safePlayers,rates:{bonus:Number(rates.bonus??1),game:Number(rates.game??2),foul:Number(rates.foul??1)},events,revision:Number(v.revision||0),rateBackup:v.rateBackup||null,tableSettlement,endedAt,endedBy:typeof v.endedBy==='string'?v.endedBy:'',endedGames:endedAt&&v.endedGames!=null&&Number.isSafeInteger(Number(v.endedGames))&&Number(v.endedGames)>=0?Number(v.endedGames):null,settledAt:endedAt&&tableSettlement&&v.billNeedsReview!==true&&Number.isSafeInteger(Number(v.settledAt))&&Number(v.settledAt)>=endedAt?Number(v.settledAt):null,settledBy:typeof v.settledBy==='string'?v.settledBy:'',billNeedsReview:!!tableSettlement&&v.billNeedsReview===true,selected:state.selected};}
function roomPayload(draft){return {players:draft.players,rates:draft.rates,events:draft.events,revision:draft.revision,...(draft.rateBackup?{rateBackup:draft.rateBackup}:{}),...(draft.tableSettlement?{tableSettlement:draft.tableSettlement}:{}),...(draft.endedAt?{endedAt:draft.endedAt,endedBy:draft.endedBy||'',endedGames:draft.endedGames}: {}),...(draft.settledAt?{settledAt:draft.settledAt,settledBy:draft.settledBy||''}:{}),...(draft.billNeedsReview&&draft.tableSettlement?{billNeedsReview:true}:{})};}
function setBusy(busy,text=''){
 ['createBtn','joinBtn'].forEach(id=>{const el=$(id);if(el)el.disabled=busy});
 if(text){const err=$('createError');if(!$('createSessionDialog').open){$('joinError').textContent=text;$('joinError').hidden=false}else{err.textContent=text;err.hidden=false}}
}
function showWelcome(){showSessions()}
function startRoom(mode,code,initialState,createdAt=null){
 clearScoreboardPhotos();
 session.mode=mode;session.code=code;session.connected=false;session.dataReady=false;
 resetActivityWatch(code);
 state=normalise(initialState);
 state.selected=localStorage.getItem('sg_nb_selection_'+code)||state.players[0].id;
 $('sessionsScreen').hidden=true;$('appShell').hidden=false;window.scrollTo(0,0);
 $('roomCode').textContent=code;$('shareBtn').hidden=false;setConnectionStatus('connecting');
 localStorage.setItem(LAST_ROOM_KEY,code);rememberRoom(code,state,true,createdAt);
 const url=new URL(location.href);url.searchParams.set('room',code);
 if(location.protocol==='https:'||location.protocol==='http:')history.replaceState(null,'',url.pathname+url.search+url.hash);
 render();
}
function populateNewNames(){
 const count=Number($('newPlayerCount').value);
 const prior=Array.from($('newNameFields').querySelectorAll('[data-new-player-slot]')).map(slot=>({name:slot.querySelector('input')?.value||'',profileId:slot.querySelector('select')?.value||''}));
 const profiles=activeRosterProfiles();
 $('newNameFields').innerHTML=Array.from({length:count},(_,i)=>{
  const old=prior[i]||{};
  const profile=profiles.find(p=>p.id===old.profileId);
  const chooser=profiles.length?`<label class="field" for="newProfile_${i}">Saved profile (optional)</label><select id="newProfile_${i}" data-profile-pick="${i}"><option value="">Guest / enter name</option>${profiles.map(p=>`<option value="${escapeHtml(p.id)}" ${p.id===old.profileId?'selected':''}>${escapeHtml(p.name)}</option>`).join('')}</select>`:'';
  return `<div data-new-player-slot><label class="field" for="newName_${i}">Player ${i+1} name</label>${chooser}<input id="newName_${i}" name="newName_${i}" maxlength="28" autocomplete="off" placeholder="Enter player name" value="${escapeHtml(profile?profile.name:old.profileId?'':old.name||'')}" ${profile?'readonly':''} required></div>`;
 }).join('');
 $('newNameFields').querySelectorAll('[data-profile-pick]').forEach(select=>select.onchange=()=>{
  const index=Number(select.dataset.profilePick),input=$('newName_'+index);
  const chosen=profiles.find(p=>p.id===select.value);input.readOnly=!!chosen;
  if(chosen)input.value=chosen.name;
  else{input.value='';input.focus();}
 });
 $('newRosterHint').textContent=profiles.length?'Choose a saved player or enter a guest.':'Saved players will appear here. You can also type guest names.';
}
function openCreateDialog(){
 $('newPlayerCount').value='2';$('newNameFields').innerHTML='';populateNewNames();
 $('newBonusRate').value='1';$('newGameRate').value='2';$('newFoulRate').value='1';
 $('createError').hidden=true;$('createSessionDialog').showModal();
}
function openJoinDialog(code=''){
 $('joinCode').value=normalizeRoomCode(code);$('joinError').hidden=true;$('joinSessionDialog').showModal();
}
function setupLanding(){
 $('sessionNewBtn').onclick=openCreateDialog;
 $('sessionJoinBtn').onclick=()=>openJoinDialog();
 $('leaveBtn').onclick=showSessions;
 $('sessionSearch').oninput=renderSavedRooms;
 $('newPlayerCount').onchange=()=>{populateNewNames();$('createError').hidden=true};
 $('createForm').addEventListener('input',()=>{$('createError').hidden=true});
 $('sessionsList').onclick=async e=>{
  const forget=e.target.closest('[data-forget-room]');
  if(forget){forgetSavedRoom(forget.dataset.forgetRoom);renderSavedRooms();return;}
  const b=e.target.closest('[data-open-room]');if(b)await openSavedRoom(b.dataset.openRoom);
 };
 $('createForm').onsubmit=async e=>{
  e.preventDefault();$('createError').hidden=true;
  const count=Number($('newPlayerCount').value);
  const names=Array.from({length:count},(_,i)=>$('newName_'+i).value.trim());
  const profileIds=Array.from({length:count},(_,i)=>$('newProfile_'+i)?.value||'');
  const rates={bonus:Number($('newBonusRate').value),game:Number($('newGameRate').value),foul:Number($('newFoulRate').value)};
  const rawRates=['newBonusRate','newGameRate','newFoulRate'].map(id=>$(id).value.trim());
  let error='';
  if(!validInt(count,2,4))error='Choose 2, 3 or 4 players.';
  else if(names.some(n=>!n))error='Enter a name for every player.';
  else if(new Set(names.map(n=>n.toLowerCase())).size!==count)error='Player names must be different.';
  else if(new Set(profileIds.filter(Boolean)).size!==profileIds.filter(Boolean).length)error='Each saved profile can only be selected once per session.';
  else if(profileIds.some(id=>id&&!activeRosterProfiles().some(p=>p.id===id)))error='A saved profile is no longer active. Please select another player.';
  else if(rawRates.some(s=>s==='')||Object.values(rates).some(n=>!validInt(n)))error='Enter valid whole-number rates for Bonus, Game and Foul.';
  if(error){$('createError').textContent=error;$('createError').hidden=false;return}
  const draft=defaults(count);draft.players=draft.players.map((p,i)=>({...p,name:names[i],...(profileIds[i]?{profileId:profileIds[i]}:{})}));draft.rates=rates;
  try{setBusy(true);await createLiveRoom(draft);$('createSessionDialog').close();notify('Room created');}
  catch(err){$('createError').textContent=firebaseError(err);$('createError').hidden=false;console.warn(err)}
  finally{setBusy(false)}
 };
 $('joinCode').addEventListener('input',e=>{const v=normalizeRoomCode(e.target.value);if(e.target.value!==v)e.target.value=v});
 $('joinForm').onsubmit=async e=>{e.preventDefault();await joinFromInput($('joinCode').value)};
 $('roomCode').onclick=()=>copyText(session.code||'','Room code copied');
 $('shareBtn').onclick=async()=>{if(session.mode!=='live')return;
  const url=new URL(location.href);url.searchParams.set('room',session.code);
  try{if(navigator.share){await navigator.share({title:'Number Ball',text:'Join room '+session.code,url:url.href});return}}catch(e){if(e.name==='AbortError')return}
  await copyText(url.href,'Room link copied');
 };
 if(!configured){$('welcomeSetup').hidden=false;$('welcomeSetup').textContent='Firebase is not configured. Add your Firebase web settings before creating or joining a room.'}
 const linked=normalizeRoomCode(new URLSearchParams(location.search).get('room'));
 showSessions();
 initSavedRoster();
 if(validRoomCode(linked))openJoinDialog(linked);
}
async function copyText(text,message){if(!text){notify(message);return}try{await navigator.clipboard.writeText(text);notify(message)}catch(e){const inp=document.createElement('textarea');inp.value=text;inp.style.position='fixed';inp.style.top='-9999px';document.body.append(inp);inp.select();const worked=document.execCommand('copy');inp.remove();notify(worked?message:'Copy unavailable. Code: '+text)}}
function firebaseError(e){const msg=String(e?.message||e||'');if(!configured)return 'Firebase not configured. Edit firebase-config.js to enable live rooms.';if(/auth\/operation-not-allowed/i.test(msg))return 'Enable Anonymous in Firebase Authentication → Sign-in methods.';if(/permission.denied|PERMISSION_DENIED/i.test(msg))return 'Permission denied. Check database.rules.json was published in Firebase.';if(/network|offline|failed.to.fetch/i.test(msg))return 'Connection failed. Check your network and database URL.';return msg.slice(0,250)}
async function ensureFirebase(){if(!configured)throw Error('Firebase not configured. Add Firebase keys to firebase-config.js first.');
 if(!cloud){const ver='13.3.0';const [app,auth,database]=await Promise.all([
 import('https://www.gstatic.com/firebasejs/'+ver+'/firebase-app.js'),
 import('https://www.gstatic.com/firebasejs/'+ver+'/firebase-auth.js'),
 import('https://www.gstatic.com/firebasejs/'+ver+'/firebase-database.js')]);
 const fbApp=app.initializeApp(conf);cloud={authAPI:auth,dbAPI:database,auth:auth.getAuth(fbApp),db:database.getDatabase(fbApp)};}
 await cloud.auth.authStateReady();if(!cloud.auth.currentUser)await cloud.authAPI.signInAnonymously(cloud.auth);
 session.uid=cloud.auth.currentUser.uid;return cloud;
}
async function createLiveRoom(data){if(!Array.isArray(data.players)||data.players.length<2||data.players.length>4)throw Error('Choose 2–4 players');const fb=await ensureFirebase();
 for(let tries=0;tries<5;tries++){const code=generateRoomCode(),ref=fb.dbAPI.ref(fb.db,'rooms/'+code);
 try{
  const createdAt=Date.now();
  await fb.dbAPI.set(ref,{createdBy:session.uid,createdAt,data:roomPayload(data)});
  // Global profile history index; player IDs are immutable, and the room record is authoritative.
  const linked=data.players.filter(p=>validProfileId(p.profileId));
  if(linked.length){
   const links=Object.fromEntries(linked.map(p=>[`playerSessions/${p.profileId}/${code}`,{createdAt}]));
   try{await fb.dbAPI.update(fb.dbAPI.ref(fb.db),links);}
   catch(err){console.warn('Player history index failed',err);notify('Room created, but player history did not link. Check new Firebase rules.');}
  }
  await joinLiveRoom(code,data,createdAt);return;
 }catch(e){if(/permission.denied/i.test(String(e?.message||e))&&tries<4)continue;throw e;}}
 throw Error('Could not generate a unique room. Try again.');}
// Parent room metadata contains its original creation timestamp. Read the
// specific known room, never the full rooms collection. Legacy rules that
// only allow reading /data can still join without replacing cached dates.
async function fetchRoomRecord(fb,code){
 let snap;
 try{snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'rooms/'+code));}
 catch(error){
  if(!/permission.denied|PERMISSION_DENIED/i.test(String(error?.code||'')+' '+String(error?.message||error)))throw error;
  const legacy=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'rooms/'+code+'/data'));
  return legacy.exists()?{data:legacy.val(),createdAt:null}:null;
 }
 if(!snap.exists())return null;
 const raw=snap.val();
 return raw?.data&&typeof raw.data==='object'?{data:raw.data,createdAt:validCreationDate(raw.createdAt)}:null;
}
async function joinFromInput(raw){
 const code=normalizeRoomCode(raw);
 if(!validRoomCode(code)){$('joinError').textContent='Enter a valid six-character code (or older eight-character code).';$('joinError').hidden=false;if(!$('joinSessionDialog').open)openJoinDialog(raw);return;}
 try{setBusy(true);const fb=await ensureFirebase();const room=await fetchRoomRecord(fb,code);
  if(!room)throw Error('Room not found. Check the code.');
  await joinLiveRoom(code,room.data,room.createdAt);if($('joinSessionDialog').open)$('joinSessionDialog').close();
 }catch(e){if(!$('joinSessionDialog').open)openJoinDialog(code);$('joinError').textContent=firebaseError(e);$('joinError').hidden=false;notify('Could not join room');console.warn(e)}
 finally{setBusy(false)}
}
// V0.9.15 — One global player directory. Registered names are admin-editable; player IDs are immutable;
// only nicknames and notes can be edited by ordinary signed-in (anonymous) visitors.
// Anonymous sign-in does not authenticate a real-world person: this is a small-group convenience feature.
const ROSTER_STORE_KEY='sg_numberball_v0912_shared_roster';
const rosterState={code:null,name:'Players',profiles:[],sessions:{},unsubscribe:null,loading:false,expanded:false};
const validProfileId=id=>typeof id==='string'&&/^prof-[a-z0-9-]{10,80}$/.test(id);
function stableShortCode(id){let h=2166136261;for(const ch of String(id))h=Math.imul(h^ch.charCodeAt(0),16777619);let n=(h>>>0)%17576;return String.fromCharCode(65+Math.floor(n/676)%26,65+Math.floor(n/26)%26,65+n%26);}
function rosterProfiles(raw){return Object.entries(raw||{}).filter(([id,p])=>validProfileId(id)&&p&&typeof p.name==='string').map(([id,p])=>({id,name:p.name,nickname:String(p.nickname||'').slice(0,28),createdAt:Number(p.createdAt)||0,archivedAt:Number(p.archivedAt)>0?Number(p.archivedAt):null,note:String(p.note||'').slice(0,100),shortCode:/^[A-Z]{3}$/.test(p.shortCode||'')?p.shortCode:null})).sort((a,b)=>a.name.localeCompare(b.name));}
const activeRosterProfiles=()=>rosterState.profiles.filter(p=>!p.archivedAt);
// Stable public tags are friendly labels, never credentials.
function shortTags(){const used=new Set(), tags={};for(const p of [...rosterState.profiles].sort((a,b)=>a.id.localeCompare(b.id))){let n=stableShortCode(p.id);if(p.shortCode&&!used.has(p.shortCode))n=p.shortCode;let k=0;while(used.has(n)&&k<17576){const h=(n.charCodeAt(0)-65)*676+(n.charCodeAt(1)-65)*26+n.charCodeAt(2)-65+1;const v=h%17576;n=String.fromCharCode(65+Math.floor(v/676)%26,65+Math.floor(v/26)%26,65+v%26);k++;}used.add(n);tags[p.id]=n;}return tags;}
function renderRoster(){
 const tags=shortTags(),term=($('rosterSearch')?.value||'').trim().toLowerCase();
 const includeArchived=$('rosterIncludeArchived').checked;
 const active=activeRosterProfiles(),archived=rosterState.profiles.length-active.length;
 const visible=(includeArchived?rosterState.profiles:active).filter(p=>!term||p.name.toLowerCase().includes(term)||(p.nickname||'').toLowerCase().includes(term)||(tags[p.id]||'').toLowerCase().includes(term));
 $('rosterCount').textContent=rosterState.loading?'Loading…':`${active.length} active${archived?` · ${archived} archived`:''}`;
 $('rosterArchivedLabel').hidden=!archived;
 $('leaderboardBtn').disabled=rosterState.loading;
 $('rosterActive').hidden=!rosterState.expanded;
 $('rosterToggleBtn').setAttribute('aria-expanded',String(rosterState.expanded));
 $('rosterToggleBtn').innerHTML=rosterState.expanded?'Hide players <span aria-hidden="true">⌄</span>':'Browse players <span aria-hidden="true">⌄</span>';
 $('rosterToggleBtn').closest('.sharedRosterSection').classList.toggle('is-open',rosterState.expanded);
 $('rosterEmpty').hidden=true;$('rosterShareBtn').disabled=rosterState.loading;
 $('rosterPlayers').innerHTML=visible.length?visible.map(p=>`<button type="button" class="rosterProfile" data-profile-open="${escapeHtml(p.id)}"><span class="rosterAvatar">${escapeHtml(p.name.charAt(0).toUpperCase())}</span><span class="rosterPlayerName">${escapeHtml(p.name)}${p.archivedAt?'<small class="archivedTag">Archived</small>':''}</span><span class="rosterShort">${tags[p.id]}</span><span class="rosterArrow">›</span></button>`).join(''):`<p class="rosterNoPlayers">${term?'No matching profiles.':archived&&!includeArchived?'No active players. Include archived profiles to view their history.':'No shared profiles yet. Tap <b>Add player</b> to begin.'}</p>`;
 if($('createSessionDialog').open)populateNewNames();
}
function closeActiveRoster(){if(rosterState.unsubscribe){rosterState.unsubscribe();rosterState.unsubscribe=null;}rosterState.code=null;rosterState.profiles=[];rosterState.sessions={};renderRoster();}
async function initSavedRoster(){
 // Legacy ?players= links are no longer required to discover the shared list.
 const url=new URL(location.href);if(url.searchParams.has('players')&&(location.protocol==='https:'||location.protocol==='http:')){url.searchParams.delete('players');history.replaceState(null,'',url.pathname+url.search+url.hash);}
 if(rosterState.unsubscribe)return;
 rosterState.code='GLOBAL';rosterState.loading=true;renderRoster();
 try{
  const fb=await ensureFirebase();
  const unProfiles=fb.dbAPI.onValue(fb.dbAPI.ref(fb.db,'players'),snap=>{rosterState.profiles=rosterProfiles(snap.val());rosterState.loading=false;renderRoster();if(!$('appShell').hidden)render();},e=>{rosterState.loading=false;notify('Shared players unavailable: '+firebaseError(e));renderRoster();});
  rosterState.unsubscribe=()=>{unProfiles()};
 }catch(e){rosterState.loading=false;notify('Could not load shared players: '+firebaseError(e));renderRoster();}
}
async function ensurePlayerDirectory(){if(!rosterState.unsubscribe)await initSavedRoster();if(!rosterState.code)throw Error('Player directory is unavailable.');}
function createThreeLetterTag(){const used=new Set(Object.values(shortTags()));for(let i=0;i<300;i++){const bytes=new Uint32Array(3);crypto.getRandomValues(bytes);const code=Array.from(bytes,x=>String.fromCharCode(65+x%26)).join('');if(!used.has(code))return code;}throw Error('Could not allocate player tag');}
let profileDetailId=null,profileReadToken=0,profilePeriod='all',profileRoomCache=[];
let awardFilter='all',awardCategory='all',profilePhoto=null,photoStatus='loading',photoToken=0,photoEditToken=0,photoDraft=null,photoChanged=false,photoProcessing=false,photoSaving=false;
const PHOTO_LIMIT=50000;
function validProfilePhoto(value){return typeof value==='string'&&value.length<=PHOTO_LIMIT&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value);}
function drawProfilePhoto(prefix,name,photo){
 const img=$(prefix+'Image'),initials=$(prefix+'Initials');
 initials.textContent=String(name||'?').trim().split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]||'').join('').toUpperCase()||'?';
 if(validProfilePhoto(photo)){img.onerror=()=>{img.hidden=true;initials.hidden=false;};img.src=photo;img.hidden=false;initials.hidden=true;}
 else{img.removeAttribute('src');img.hidden=true;initials.hidden=false;}
}
// Reuse the existing photo node, subscribing to only the 2–4 current players.
const scoreboardPhotos=new Map();
function clearScoreboardPhotos(){
 const entries=[...scoreboardPhotos.values()];scoreboardPhotos.clear();
 for(const entry of entries)if(entry.unsubscribe)entry.unsubscribe();
}
function scoreboardPhotoMarkup(player,label){
 const id=validProfileId(player.profileId)?player.profileId:'';
 return `<span class="avatar scoreAvatar" data-score-avatar="${escapeHtml(id)}" aria-hidden="true"><span class="scoreAvatarInitial">${escapeHtml(label.primary[0]?.toUpperCase()||'P')}</span><img class="scoreAvatarImage" alt="" hidden></span>`;
}
function paintScoreboardPhotos(onlyId){
 if($('appShell').hidden)return;
 $('players').querySelectorAll('[data-score-avatar]').forEach(holder=>{
  const id=holder.dataset.scoreAvatar;if(onlyId&&id!==onlyId)return;
  const photo=scoreboardPhotos.get(id)?.value,img=holder.querySelector('.scoreAvatarImage'),initial=holder.querySelector('.scoreAvatarInitial');
  if(!img||!initial)return;
  if(validProfilePhoto(photo)){
   img.onerror=()=>{img.hidden=true;initial.hidden=false;};
   img.hidden=false;initial.hidden=true;
   if(img.getAttribute('src')!==photo)img.src=photo;
  }else{img.hidden=true;initial.hidden=false;img.removeAttribute('src');}
 });
}
function watchScoreboardPhotos(){
 if(session.mode!=='live'||$('appShell').hidden){clearScoreboardPhotos();return;}
 const wanted=new Set(state.players.map(p=>p.profileId).filter(validProfileId));
 for(const [id,entry] of scoreboardPhotos)if(!wanted.has(id)){scoreboardPhotos.delete(id);if(entry.unsubscribe)entry.unsubscribe();}
 const newEntries=[];
 for(const id of wanted)if(!scoreboardPhotos.has(id)){const entry={value:null,unsubscribe:null};scoreboardPhotos.set(id,entry);newEntries.push([id,entry]);}
 if(newEntries.length)void subscribeScoreboardPhotos(newEntries);
}
async function subscribeScoreboardPhotos(entries){
 let fb;
 try{fb=await ensureFirebase();}catch(e){return;}
 for(const [id,entry] of entries){
  if(scoreboardPhotos.get(id)!==entry)continue;
  const update=value=>{
   if(scoreboardPhotos.get(id)!==entry)return;
   const photo=validProfilePhoto(value)?value:null;
   if(entry.value===photo)return;
   entry.value=photo;paintScoreboardPhotos(id);
  };
  try{
   const unsubscribe=fb.dbAPI.onValue(fb.dbAPI.ref(fb.db,'playerAvatars/'+id),snap=>update(snap.val()),()=>update(null));
   if(scoreboardPhotos.get(id)===entry)entry.unsubscribe=unsubscribe;else unsubscribe();
  }catch(e){update(null);}
 }
}
async function loadProfilePhoto(p){
 const token=++photoToken;profilePhoto=null;photoStatus='loading';drawProfilePhoto('profileAvatar',p.name,null);
 try{
  const fb=await ensureFirebase(),snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'playerAvatars/'+p.id));
  if(token!==photoToken||profileDetailId!==p.id)return;
  profilePhoto=validProfilePhoto(snap.val())?snap.val():null;photoStatus='ready';
  drawProfilePhoto('profileAvatar',p.name,profilePhoto);
 }catch(e){if(token===photoToken&&profileDetailId===p.id)photoStatus='unavailable';}
 if(token===photoToken&&profileDetailId===p.id&&$('profileEditDialog').open&&!photoChanged&&!photoProcessing&&!photoSaving){
  photoDraft=profilePhoto;renderPhotoEditor(p.name);
 }
}
async function resizeProfilePhoto(file){
 if(!file||!/^image\/(jpeg|png|webp|gif|avif|heic|heif|bmp)$/i.test(file.type)||file.size>20*1024*1024)throw Error('Choose a supported image (JPEG, PNG or WebP recommended), up to 20 MB.');
 const url=URL.createObjectURL(file);
 try{
  const img=await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error('Could not open this image. Try a JPEG or PNG.'));i.src=url;});
  const side=Math.min(img.naturalWidth,img.naturalHeight);if(!side)throw Error('Invalid image size.');
  const canvas=document.createElement('canvas');canvas.width=canvas.height=240;
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('Image conversion is unavailable.');
  ctx.fillStyle='#17222c';ctx.fillRect(0,0,240,240);ctx.drawImage(img,(img.naturalWidth-side)/2,(img.naturalHeight-side)/2,side,side,0,0,240,240);
  for(const q of [.86,.75,.64,.52,.4,.28]){const photo=canvas.toDataURL('image/jpeg',q);if(validProfilePhoto(photo))return photo;}
  throw Error('This image could not be compressed. Try another photo.');
 }finally{URL.revokeObjectURL(url);}
}
function renderPhotoEditor(name){
 drawProfilePhoto('editAvatar',name,photoDraft);
 $('profilePhotoInput').disabled=photoStatus==='loading'||photoProcessing||photoSaving;
 $('profilePhotoRemove').disabled=!photoDraft||photoProcessing||photoSaving;
 $('profileEditSubmit').disabled=photoProcessing||photoSaving;
 $('profilePhotoStatus').textContent=photoProcessing?'Preparing photo…':photoStatus==='loading'?'Loading current photo…':photoStatus==='unavailable'?'Photo unavailable. Check your connection and the updated Firebase rules.':photoChanged?'Save profile to apply your photo change.':'Optional · square crop · visible on player profiles only.';
}
function profileEditUpdates(id,nickname,note,changed,photo){
 const updates={['players/'+id+'/nickname']:nickname,['players/'+id+'/note']:note};
 if(changed){if(photo!==null&&!validProfilePhoto(photo))throw Error('Invalid profile photo.');updates['playerAvatars/'+id]=photo;}
 return updates;
}
let profileView='overview', profileLoading=false, profileOpponent='', comparisonScope='shared', opponentCache=null, opponentReadToken=0;
const profileMoney=n=>(n<0?'−':'')+'$'+Math.abs(Number(n)||0).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2});
const profileSignedMoney=n=>(n>0?'+':'')+profileMoney(n);
function setupRoster(){
 renderRoster();
 $('rosterToggleBtn').onclick=()=>{rosterState.expanded=!rosterState.expanded;renderRoster();};
 $('rosterSearch').oninput=renderRoster;
 $('rosterIncludeArchived').onchange=renderRoster;
 setupLeaderboard();
 $('rosterAddBtn').onclick=()=>{$('profileNewName').value='';$('profileError').hidden=true;$('profileAddDialog').showModal();};
 $('rosterShareBtn').onclick=async()=>{try{const fb=await ensureFirebase();const snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'players'));rosterState.profiles=rosterProfiles(snap.val());renderRoster();notify('Players refreshed');}catch(e){notify(firebaseError(e))}};
 $('profileAddForm').onsubmit=async e=>{
  e.preventDefault();const n=$('profileNewName').value.trim();
  if(!n||n.length>28){$('profileError').textContent='Enter a player name of up to 28 characters.';$('profileError').hidden=false;return;}
  if(rosterState.profiles.some(p=>p.name.toLowerCase()===n.toLowerCase())){$('profileError').textContent=rosterState.profiles.some(p=>p.archivedAt&&p.name.toLowerCase()===n.toLowerCase())?'That player is archived. Ask Admin to restore their profile.':'That player name already exists.';$('profileError').hidden=false;return;}
  const b=$('profileAddSubmit');b.disabled=true;$('profileError').hidden=true;
  try{
   await ensurePlayerDirectory();const fb=await ensureFirebase();const id='prof-'+generateId();const shortCode=createThreeLetterTag();
   await fb.dbAPI.set(fb.dbAPI.ref(fb.db,`players/${id}`),{name:n,nickname:'',createdAt:Date.now(),createdBy:fb.auth.currentUser.uid,shortCode});
   $('profileAddDialog').close();notify(n+' added');
  }catch(err){$('profileError').textContent=firebaseError(err);$('profileError').hidden=false;console.warn(err)}finally{b.disabled=false;}
 };
 $('rosterPlayers').onclick=e=>{const btn=e.target.closest('[data-profile-open]');if(btn)openPlayerProfile(btn.dataset.profileOpen);};
 $('profileReloadBtn').onclick=()=>openPlayerProfile(profileDetailId);
 $('profileEditBtn').onclick=()=>{
  const p=rosterState.profiles.find(p=>p.id===profileDetailId);if(!p||photoSaving)return;
  photoEditToken++;photoDraft=profilePhoto;photoChanged=false;photoProcessing=false;
  $('profileEditName').value=p.name;$('profileEditNickname').value=p.nickname||'';$('profileEditNote').value=p.note||'';$('profileEditError').hidden=true;$('profilePhotoInput').value='';
  renderPhotoEditor(p.name);$('profileEditDialog').showModal();
 };
 $('profilePhotoInput').onchange=async()=>{
  const file=$('profilePhotoInput').files?.[0];if(!file)return;
  const token=++photoEditToken,id=profileDetailId,name=$('profileEditName').value;
  photoProcessing=true;$('profileEditError').hidden=true;renderPhotoEditor(name);
  try{const value=await resizeProfilePhoto(file);if(token!==photoEditToken||profileDetailId!==id||!$('profileEditDialog').open)return;photoDraft=value;photoChanged=true;}
  catch(err){if(token===photoEditToken&&$('profileEditDialog').open){$('profileEditError').textContent=err.message;$('profileEditError').hidden=false;}}
  finally{if(token===photoEditToken){photoProcessing=false;$('profilePhotoInput').value='';renderPhotoEditor(name);}}
 };
 $('profilePhotoRemove').onclick=()=>{if(photoProcessing||photoSaving)return;photoDraft=null;photoChanged=true;renderPhotoEditor($('profileEditName').value);};
 $('profileEditForm').onsubmit=async e=>{
  e.preventDefault();const p=rosterState.profiles.find(p=>p.id===profileDetailId);if(!p||photoProcessing||photoSaving)return;
  const nickname=$('profileEditNickname').value.trim(),note=$('profileEditNote').value.trim(),changed=photoChanged,photo=photoDraft;
  if(nickname.length>28||note.length>100){$('profileEditError').textContent='Nickname: maximum 28 characters. Note: maximum 100 characters.';$('profileEditError').hidden=false;return;}
  photoSaving=true;renderPhotoEditor(p.name);$('profileEditError').hidden=true;
  try{
   const fb=await ensureFirebase();await fb.dbAPI.update(fb.dbAPI.ref(fb.db),profileEditUpdates(p.id,nickname,note,changed,photo));
   if(profileDetailId===p.id){
    if(changed){photoToken++;profilePhoto=photo;photoStatus='ready';drawProfilePhoto('profileAvatar',p.name,photo);}
    $('profileEditDialog').close();$('profileDetailName').textContent=p.name;$('profileNote').textContent=note;$('profileNote').hidden=!note;
   }
   notify('Profile updated');
  }catch(err){$('profileEditError').textContent=firebaseError(err)+(changed?' Check that the new profile-photo Firebase rules are published.':'');$('profileEditError').hidden=false;}
  finally{photoSaving=false;renderPhotoEditor(p.name);}
 };
 $('awardFilter').onchange=()=>{awardFilter=$('awardFilter').value;if(!profileLoading)renderAchievements();};
 $('awardCategory').onchange=()=>{awardCategory=$('awardCategory').value;if(!profileLoading)renderAchievements();};
 document.querySelectorAll('[data-profile-period]').forEach(b=>b.onclick=()=>{
  profilePeriod=b.dataset.profilePeriod;if(!profileLoading)renderPlayerAnalytics();
 });
 document.querySelectorAll('[data-profile-view]').forEach(b=>b.onclick=()=>setProfileView(b.dataset.profileView));
 $('profileOpponent').onchange=()=>{profileOpponent=$('profileOpponent').value;opponentCache=null;opponentReadToken++;renderComparison();};
 $('profileComparisonScope').onchange=()=>{comparisonScope=$('profileComparisonScope').value;renderComparison();};

}
function periodStart(period,now=new Date()){
 const d=new Date(now);d.setHours(0,0,0,0);
 if(period==='today')return d.getTime();
 if(period==='week'){const weekday=(d.getDay()+6)%7;d.setDate(d.getDate()-weekday);return d.getTime();}
 if(period==='month'){d.setDate(1);return d.getTime();}
 return -Infinity;
}
function profileHistoryTotals(profileId,roomData,createdAt=0){
 const players=(Array.isArray(roomData.players)?roomData.players:Object.values(roomData.players||{})).filter(Boolean);
 const player=players.find(p=>p.profileId===profileId);if(!player)return null;
 const rates={bonus:Number(roomData.rates?.bonus??1),game:Number(roomData.rates?.game??2),foul:Number(roomData.rates?.foul??1)};
 const events=Array.isArray(roomData.events)?roomData.events:Object.values(roomData.events||{});
 const records=[],rounds=[];let round=[];
 for(const e of events){
  if(!e||!['game','bonus','foul','manual'].includes(e.kind))continue;
  const v=valuedEvent(e,rates,players);
  const rawTs=Date.parse(e.time||'');const ts=Number.isFinite(rawTs)?rawTs:Number(createdAt)||0;
  const won=e.kind==='game'&&e.actor===player.id;
  const actor=players.find(p=>p.id===e.actor);
  const payer=Array.isArray(e.payers)&&e.payers.length===1?players.find(p=>p.id===e.payers[0]):null;
  const penalty=bonusFoulAllocation(e,rates,players);
  const baoKind=penalty?.bao?'bonus':players.length>2&&['game','bonus'].includes(e.kind)&&actor&&payer&&actor.id!==payer.id?e.kind:null;
  const baoPayer=penalty?.bao?actor:payer,baoReceiver=penalty?.bao?players.find(p=>p.id===e.bonusRecipient):actor;
  const given=!!baoKind&&baoPayer?.id===player.id,received=!!baoKind&&baoReceiver?.id===player.id;
  const counter=given?baoReceiver:received?baoPayer:null;
  const baoAmount=baoKind?Math.abs(Number(v.deltas?.[baoPayer.id])||0):0;
  const gameNet=Number(v.deltas?.[player.id]||0);
  const foulCost=e.kind==='foul'&&e.actor===player.id?Number(v.poolDelta)||0:0;
  // A direct payment to/from this player, attributed to the actual payer.
  // Recalculated values are used; foul charges are never player-to-player.
  const transfers=[];
  if(actor&&penalty){
   if(actor.id===player.id){
    for(const [id,amount] of Object.entries(penalty.receivers))if(amount>0)transfers.push({id:players.find(p=>p.id===id)?.profileId||null,amount:-amount});
   }else if(gameNet>0)transfers.push({id:actor.profileId||null,amount:gameNet});
  }else if(actor&&e.kind!=='foul'){
   if(actor.id===player.id){
    for(const other of players.filter(q=>q.id!==player.id)){
     const n=-(Number(v.deltas?.[other.id])||0);
     if(n>0)transfers.push({id:other.profileId||null,amount:n});
    }
   }else if(gameNet<0)transfers.push({id:actor.profileId||null,amount:gameNet});
  }
  const record={ts,kind:e.kind,games:e.kind==='game'?1:0,won:won?1:0,bonuses:e.kind==='bonus'&&e.actor===player.id?1:0,fouls:e.kind==='foul'&&e.actor===player.id?Number(e.quantity)||0:0,bonusBallFouls:penalty&&actor?.id===player.id?1:0,bonusFoulReceived:penalty&&Object.hasOwn(penalty.receivers,player.id)?1:0,baoGame:given&&baoKind==='game'?1:0,baoBonus:given&&baoKind==='bonus'?1:0,baoGameReceived:received&&baoKind==='game'?1:0,baoBonusReceived:received&&baoKind==='bonus'?1:0,baoAmount,baoCounter:counter?{id:counter.profileId||null,name:counter.name}:null,transfers,gameNet,foulCost,net:gameNet-foulCost};
  record.baoEligibleGames=e.kind==='game'&&players.length>2?1:0;
  records.push(record);round.push(record);
  // Ledger is appended in scoring order; each Game win ends one round.
  // Do not treat an unfinished round as a completed game for trends.
  if(e.kind==='game'){rounds.push({ts,records:round,stats:sumProfileRecords(round)});round=[];}
 }
 return {player,records,rounds,players};
}
const emptyProfileStats=()=>({games:0,won:0,bonuses:0,fouls:0,bonusBallFouls:0,bonusFoulReceived:0,baoEligibleGames:0,baoGame:0,baoBonus:0,baoGameReceived:0,baoBonusReceived:0,gameNet:0,foulCost:0,net:0});
function sumProfileRecords(records){const stats=emptyProfileStats();for(const r of records)for(const k of Object.keys(stats))stats[k]+=Number(r[k]||0);return stats;}
function selectedProfileRounds(rooms){const from=periodStart(profilePeriod),now=Date.now();return rooms.flatMap(r=>r.rounds.filter(g=>g.ts>=from&&g.ts<=now).map(g=>({...g,room:r.room}))).sort((a,b)=>a.ts-b.ts);}
function sumRounds(rounds){return sumProfileRecords(rounds.flatMap(r=>r.records));}
function setProfileView(view){
 profileView=view;
 document.querySelectorAll('[data-profile-view]').forEach(b=>{const active=b.dataset.profileView===view;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
 document.querySelectorAll('[data-profile-panel]').forEach(panel=>panel.hidden=panel.dataset.profilePanel!==view||profileLoading);
 if(view==='compare')renderComparison();
}
function metricCards(items){return items.map(([label,value])=>`<div class="rosterMetric"><span>${escapeHtml(label)}</span><strong>${value}</strong></div>`).join('');}
function baoMetricCards(t){return metricCards([['Game Bao given',t.baoGame],['Bonus Bao given',t.baoBonus],['Game Bao received',t.baoGameReceived],['Bonus Bao received',t.baoBonusReceived]]);}
function renderBaoProfile(records,total){
 $('profileBaoSummary').innerHTML=baoMetricCards(total);
 const money=(test)=>records.reduce((s,r)=>s+(test(r)?r.baoAmount:0),0);
 $('profileBaoMoney').innerHTML=[
 ['Game Bao paid',money(r=>r.baoGame),false],['Bonus Bao paid',money(r=>r.baoBonus),false],
 ['Game Bao received',money(r=>r.baoGameReceived),true],['Bonus Bao received',money(r=>r.baoBonusReceived),true]
 ].map(([label,amount,positive])=>`<div><span>${label}</span><strong class="${positive?'positive':'negative'}">${profileSignedMoney(positive?amount:-amount)}</strong></div>`).join('');
 for(const [kind,given,target] of [['game',true,'profileGameGiven'],['bonus',true,'profileBonusGiven'],['game',false,'profileGameReceived'],['bonus',false,'profileBonusReceived']]){
  const key=kind==='game'?(given?'baoGame':'baoGameReceived'):(given?'baoBonus':'baoBonusReceived');
  const map=new Map();
  for(const r of records){if(!r[key]||!r.baoCounter)continue;const c=r.baoCounter, id=c.id||'guest:'+c.name;const name=rosterState.profiles.find(p=>p.id===c.id)?.name||c.name||'Unknown';const row=map.get(id)||{name,count:0,money:0};row.count++;row.money+=r.baoAmount;map.set(id,row);}
  const sorted=[...map.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name));
  const max=sorted[0]?.count||1;
  $(target).innerHTML=sorted.length?sorted.map(r=>`<div class="baoOpponent"><div><b>${escapeHtml(r.name)}</b><span>${r.count} · ${profileMoney(r.money)}</span></div><div class="baoBar"><i style="width:${100*r.count/max}%"></i></div></div>`).join(''):'<p class="profileGraphEmpty">No Bao recorded.</p>';
 }
}
function renderProfilePerformance(){
 const rounds=selectedProfileRounds(profileRoomCache), n=rounds.length;
 const recent=rounds.slice(-20),prior=rounds.slice(-40,-20);
 const a=sumRounds(prior),b=sumRounds(recent);
 const rate=(t,k,scale=1)=>{const denom=k.startsWith('bao')?t.baoEligibleGames:t.games;return denom?t[k]/denom*scale:null;};
 const format=(v,unit)=>v==null?'—':unit==='%'?v.toFixed(0)+'%':unit==='$'?profileSignedMoney(v):v.toFixed(2);
 const items=[['Win rate','won','%',true],['Bonuses / game','bonuses','',true],['Fouls / game','fouls','',false],['Game Bao given / eligible game','baoGame','',false],['Bonus Bao given / eligible game','baoBonus','',false],['Net / game','net','$',true]];
 $('profileTrendHint').textContent=n>=40?'Last 20 completed games vs previous 20.':n>20?`Last 20 completed games vs previous ${prior.length} (smaller sample).`:`Latest ${recent.length} completed games · need ${40-n} more for a 20-vs-20 comparison.`;
 $('profileTrend').innerHTML=n?items.map(([label,key,unit,higher])=>{
  const x=rate(a,key,unit==='%'?100:1), y=rate(b,key,unit==='%'?100:1);
  const delta=x==null||y==null?null:y-x,good=delta!==null&&Math.abs(delta)>0.000001&&(higher?delta>0:delta<0);
  const bad=delta!==null&&Math.abs(delta)>0.000001&&!good;
  const change=delta==null?(x==null&&prior.length?'Not applicable':'No baseline'):Math.abs(delta)<0.000001?'Unchanged':(delta>0?'+':'−')+(unit==='%'?Math.abs(delta).toFixed(1)+' pp':unit==='$'?profileMoney(Math.abs(delta)):Math.abs(delta).toFixed(2));
  return `<div class="trendRow"><div><b>${label}</b><span class="${good?'trendGood':bad?'trendBad':'muted'}">${change}</span></div><div class="trendValues"><span>${format(x,unit)}</span><span aria-hidden="true">→</span><strong>${format(y,unit)}</strong></div></div>`;
 }).join(''):'<p class="profileGraphEmpty">Complete a game to see your performance.</p>';
 let win=0,clean=0,noBao=0,maxWin=0,maxClean=0,maxNoBao=0,mostBonus=0;
 for(const {stats:t} of rounds){win=t.won?win+1:0;clean=t.fouls===0?clean+1:0;if(t.baoEligibleGames)noBao=t.baoGame===0?noBao+1:0;maxWin=Math.max(maxWin,win);maxClean=Math.max(maxClean,clean);maxNoBao=Math.max(maxNoBao,noBao);mostBonus=Math.max(mostBonus,t.bonuses);}
 const sessions=new Map();for(const r of rounds){const list=sessions.get(r.room)||[];list.push(r);sessions.set(r.room,list);}
 const sessionStats=[...sessions.values()].map(sumRounds);
 $('profileRecords').innerHTML=metricCards([['Best win streak',n?maxWin:'—'],['Best foul-free streak',n?maxClean:'—'],['Best No Game Bao streak',rounds.some(r=>r.stats.baoEligibleGames)?maxNoBao:'—'],['Most bonuses in a game',n?mostBonus:'—'],['Most wins in a session',n?Math.max(...sessionStats.map(t=>t.won)):'—'],['Best session net',n?profileSignedMoney(Math.max(...sessionStats.map(t=>t.net))):'—']]);
}
const AWARD_GROUPS=['Career milestones','Winning streaks','Bonus mastery','Cue control','Bao defence','Improvement','Foul Hall of Fame'];
function computeAchievements(rounds){
 // Stable keys let each metric share a calculation with every milestone tier.
 const rows=[
  ['Sharpshooter','🎯','Win 3 consecutive games','Winning streaks','winStreak',3,' wins'],
  ['Clean Sheet','🛡️','Play 5 consecutive foul-free games','Cue control','cleanStreak',5,' games'],
  ['Bonus Machine','⚡','Score 5 bonuses in one completed game','Bonus mastery','roundBonus',5,' bonuses'],
  ['On Fire','🔥','Win 5 consecutive games','Winning streaks','winStreak',5,' wins'],
  ['Comeback Kid','📈','Improve win rate by 10 percentage points over two 20-game windows','Improvement','improvement',10,' pp'],
  ['First Frame','🎱','Complete your first game','Career milestones','games',1,' games'],
  ['Regular','📅','Complete 10 games','Career milestones','games',10,' games'],
  ['Table Veteran','🏅','Complete 50 games','Career milestones','games',50,' games'],
  ['Century Club','💯','Complete 100 games','Career milestones','games',100,' games'],
  ['Marathon Player','🏁','Complete 250 games','Career milestones','games',250,' games'],
  ['First Victory','🏆','Win your first game','Career milestones','wins',1,' wins'],
  ['Ten Up','🔟','Win 10 games in your career','Career milestones','wins',10,' wins'],
  ['Fifty Wins','🥇','Win 50 games in your career','Career milestones','wins',50,' wins'],
  ['Unstoppable','👑','Win 10 consecutive games','Winning streaks','winStreak',10,' wins'],
  ['Double Trouble','✌️','Score 2 bonuses in one completed game','Bonus mastery','roundBonus',2,' bonuses'],
  ['Hat Trick','🎩','Score 3 bonuses in one completed game','Bonus mastery','roundBonus',3,' bonuses'],
  ['Bonus Collector','💎','Score 25 bonuses in completed games','Bonus mastery','bonuses',25,' bonuses'],
  ['Bonus Century','🌟','Score 100 bonuses in completed games','Bonus mastery','bonuses',100,' bonuses'],
  ['Steady Hand','🤝','Play 10 consecutive foul-free games','Cue control','cleanStreak',10,' games'],
  ['Ice Cool','🧊','Play 20 consecutive foul-free games','Cue control','cleanStreak',20,' games'],
  ['Perfect Finish','✨','Win a game with at least one bonus and no fouls','Cue control','perfect',1,' games'],
  ['Safety First','🔒','Give no Game Bao for 5 consecutive eligible games','Bao defence','noGameBao',5,' games'],
  ['Great Escape','🧱','Give no Game or Bonus Bao for 5 consecutive eligible games','Bao defence','noBao',5,' games'],
  ['Bao Fortress','🏰','Give no Game or Bonus Bao for 10 consecutive eligible games','Bao defence','noBao',10,' games'],
  ['Level Up','🚀','Improve win rate by 20 percentage points over two 20-game windows','Improvement','improvement',20,' pp'],
  ['Back on Track','🔄','Win a game after losing 5 consecutive games','Improvement','rebound',1,' comebacks'],
  ['Aiyo!','😅','Record your first foul in a completed game','Foul Hall of Fame','careerFouls',1,' fouls'],
  ['Small Donation','🪙','Record 10 career fouls','Foul Hall of Fame','careerFouls',10,' fouls'],
  ['Table Sponsor','💸','Record 25 career fouls','Foul Hall of Fame','careerFouls',25,' fouls'],
  ['Honorary Towkay','🕶️','Record 50 career fouls','Foul Hall of Fame','careerFouls',50,' fouls'],
  ['Foul Century','💯','Record 100 career fouls','Foul Hall of Fame','careerFouls',100,' fouls'],
  ['Foul Hat Trick','🎩','Commit 3 fouls in a single completed game','Foul Hall of Fame','roundFouls',3,' fouls'],
  ['Foul-a-Palooza','🎪','Commit 5 fouls in a single completed game','Foul Hall of Fame','roundFouls',5,' fouls'],
  ['Wrong Kind of Streak','🔁','Record at least one foul in 3 consecutive completed games','Foul Hall of Fame','foulStreak',3,' games'],
  ['Bonus Ball Betrayal','💥','Record your first bonus ball foul','Foul Hall of Fame','careerBonusFouls',1,' fouls'],
  ['Bonus Ball Nemesis','😈','Record 10 bonus ball fouls in completed games','Foul Hall of Fame','careerBonusFouls',10,' fouls'],
  ['Bao Delivery Service','📦','Give 3 Bonus Bao penalties through first-shot bonus ball fouls (3–4 players)','Foul Hall of Fame','careerFoulBao',3,' Bao'],
  ['Clean Victory','🏆','Win a completed game without committing a foul','Cue control','cleanWin',1,' games'],
  ['Clean Hundred','💎','Complete 100 foul-free games in your career','Cue control','careerClean',100,' games'],
  ['Reformed Foulster','🧘','Play 3 consecutive foul-free games after a game with a foul','Cue control','foulRecovery',3,' games'],
  ['Back in Control','🎯','Reduce fouls by at least 50% between consecutive 20-game windows (at least 4 fouls in the earlier window)','Improvement','foulReduction',50,'%']
 ];
 const awards=rows.map(([name,icon,text,group,key,target,unit])=>({name,icon,text,group,key,target,unit,best:0,earnedAt:null}));
 const sorted=rounds.filter(r=>r.ts<=Date.now()).sort((a,b)=>a.ts-b.ts);
 let win=0,clean=0,loss=0,noGameBao=0,noBao=0,bonuses=0,wins=0;
 let careerFouls=0,careerBonusFouls=0,careerFoulBao=0,careerClean=0,foulStreak=0,foulRecovery=0,sawFoul=false;
 const cumulative=[0],cumulativeFouls=[0];
 sorted.forEach((g,i)=>{
  const t=g.stats,rebound=t.won&&loss>=5?1:0;
  win=t.won?win+1:0;loss=t.won?0:loss+1;clean=t.fouls===0?clean+1:0;
  // Two-player games do not advance or reset the eligible Bao streaks.
  if(t.baoEligibleGames){noGameBao=t.baoGame===0?noGameBao+1:0;noBao=t.baoGame===0&&t.baoBonus===0?noBao+1:0;}
  bonuses+=Number(t.bonuses)||0;wins+=t.won?1:0;cumulative.push(wins);
  const roundFouls=Math.max(0,Number(t.fouls)||0);
  careerFouls+=roundFouls;careerBonusFouls+=Math.max(0,Number(t.bonusBallFouls)||0);
  // A first-shot bonus ball foul can count as Bonus Bao; do not confuse it
  // with ordinary bonus Bao or two-player bonus foul payments.
  careerFoulBao+=(Array.isArray(g.records)?g.records:[]).reduce((n,r)=>n+(r.kind==='foul'&&r.bonusBallFouls>0&&r.baoBonus>0?1:0),0);
  if(roundFouls>0){foulStreak++;sawFoul=true;foulRecovery=0;}
  else{careerClean++;foulStreak=0;if(sawFoul)foulRecovery++;}
  cumulativeFouls.push(careerFouls);
  const end=i+1,improvement=i>=39?(cumulative[end]-2*cumulative[end-20]+cumulative[end-40])*5:0;
  const priorFouls=end>=40?cumulativeFouls[end-20]-cumulativeFouls[end-40]:0;
  const recentFouls=end>=40?cumulativeFouls[end]-cumulativeFouls[end-20]:0;
  const foulReduction=priorFouls>=4?Math.max(0,Math.floor(100*(priorFouls-recentFouls)/priorFouls)):0;
  const metrics={games:end,wins,winStreak:win,cleanStreak:clean,roundBonus:Number(t.bonuses)||0,bonuses,perfect:t.won&&t.bonuses>0&&t.fouls===0?1:0,noGameBao,noBao,improvement,rebound,careerFouls,roundFouls,foulStreak,careerBonusFouls,careerFoulBao,careerClean,cleanWin:t.won&&roundFouls===0?1:0,foulRecovery,foulReduction};
  for(const a of awards){const value=metrics[a.key];a.best=Math.max(a.best,value);if(value>=a.target&&a.earnedAt===null)a.earnedAt=g.ts;}
 });
 return {awards,games:sorted.length};
}
function renderAchievements(){
 const rounds=profileRoomCache.flatMap(room=>room.rounds);
 const {awards,games}=computeAchievements(rounds),count=awards.filter(a=>a.earnedAt!==null).length;
 $('achievementCount').textContent=`${count} / ${awards.length} unlocked`;
 $('awardTabBtn').textContent='Awards'+(count?' · '+count:'');
 $('awardFilter').value=awardFilter;
 $('awardCategory').value=awardCategory;
 const card=a=>{
  const unlocked=a.earnedAt!==null,needsHistory=['improvement','foulReduction'].includes(a.key)&&games<40;
  const progress=needsHistory?`${games}/40 games`:`${Math.min(a.target,a.best)} / ${a.target}${a.unit}`;
  const bar=needsHistory?games/40:Math.min(1,a.best/a.target);
  return `<div class="awardCard ${unlocked?'earned':''}${a.group==='Foul Hall of Fame'?' foulHall':''}"><div class="awardIcon">${a.icon}</div><div class="awardBody"><div class="awardHead"><b>${a.name}</b><span class="awardBadge">${unlocked?'UNLOCKED':'LOCKED'}</span></div><p>${a.text}</p><div class="awardBar"><i style="width:${bar*100}%"></i></div><small>${unlocked?'Earned '+new Date(a.earnedAt).toLocaleDateString('en-SG'):progress}</small></div></div>`;
 };
 $('achievementCards').innerHTML=AWARD_GROUPS.filter(group=>awardCategory==='all'||group===awardCategory).map(group=>{
  const list=awards.filter(a=>a.group===group),visible=list.filter(a=>awardFilter==='all'||(a.earnedAt!==null)===(awardFilter==='unlocked'));
  return visible.length?`<section class="awardGroup"><div class="awardGroupHead"><h4>${group}</h4><span>${list.filter(a=>a.earnedAt!==null).length}/${list.length}</span></div>${group==='Foul Hall of Fame'?'<p class="foulHallNote">For laughs only — these are recorded mistakes, not performance targets.</p>':''}${visible.map(card).join('')}</section>`:'';
 }).join('')||'<p class="profileGraphEmpty">No matching achievements yet.</p>';
}
function updateOpponentOptions(){
 const options=rosterState.profiles.filter(p=>p.id!==profileDetailId),tags=shortTags();
 $('profileOpponent').innerHTML='<option value="">Choose a player…</option>'+options.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} · ${escapeHtml(tags[p.id]||'')}${p.archivedAt?' · Archived':''}</option>`).join('');
 if(!options.some(p=>p.id===profileOpponent))profileOpponent='';
 $('profileOpponent').value=profileOpponent;$('profileComparisonScope').value=comparisonScope;
}
async function readProfileRooms(profileId){
 const fb=await ensureFirebase();
 const snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'playerSessions/'+profileId));
 const all=Object.entries(snap.val()||{}).filter(([room,meta])=>validRoomCode(room)&&meta?.createdAt).sort((a,b)=>(b[1].createdAt||0)-(a[1].createdAt||0));
 const entries=all.slice(0,100),rooms=[];let errors=0;
 for(let i=0;i<entries.length;i+=10){
  const batch=await Promise.all(entries.slice(i,i+10).map(async([room,meta])=>{
   try{const snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'rooms/'+room+'/data'));if(!snap.exists()){errors++;return null;}const raw=snap.val(),t=profileHistoryTotals(profileId,raw,meta.createdAt);return t?{room,createdAt:Number(meta.createdAt)||0,raw,...t}:null;}
   catch(e){errors++;return null;}
  }));rooms.push(...batch.filter(Boolean));
 }
 return {rooms,errors,truncated:all.length>100};
}
async function loadComparisonOpponent(id){
 const token=++opponentReadToken;
 opponentCache={id,loading:true};
 try{const result=await readProfileRooms(id);if(token!==opponentReadToken||profileOpponent!==id)return;opponentCache={id,...result};}
 catch(e){if(token!==opponentReadToken||profileOpponent!==id)return;opponentCache={id,error:true};}
 renderComparison();
}
function renderComparison(){
 const el=$('profileCompareResult');if(profileLoading)return;
 if(!profileOpponent){el.innerHTML='<p class="profileGraphEmpty">Select an opponent to compare your results.</p>';return;}
 const me=rosterState.profiles.find(p=>p.id===profileDetailId),other=rosterState.profiles.find(p=>p.id===profileOpponent);if(!me||!other){el.innerHTML='<p class="profileGraphEmpty">Player no longer available. Refresh profiles.</p>';return;}
 const career=comparisonScope==='career';
 if(career&&opponentCache?.id!==other.id){el.innerHTML='<p class="profileGraphEmpty">Loading opponent history…</p>';loadComparisonOpponent(other.id);return;}
 if(career&&opponentCache?.loading){el.innerHTML='<p class="profileGraphEmpty">Loading opponent history…</p>';return;}
 if(career&&opponentCache?.error){el.innerHTML='<p class="profileGraphEmpty">Could not load opponent history. Refresh and try again.</p>';return;}
 const shared=profileRoomCache.filter(r=>r.players.some(p=>p.profileId===other.id)&&(comparisonScope!=='duel'||r.players.length===2));
 const sharedOther=shared.map(r=>({room:r.room,...profileHistoryTotals(other.id,r.raw,r.createdAt)}));
 const aShared=selectedProfileRounds(shared),bShared=selectedProfileRounds(sharedOther);
 const ar=career?selectedProfileRounds(profileRoomCache):aShared,br=career?selectedProfileRounds(opponentCache.rooms):bShared;
 const a=sumRounds(ar),b=sumRounds(br);
 const row=(label,x,y,better=null,format=v=>v==null?'—':String(v))=>{
  const both=x!=null&&y!=null,winA=both&&better!==null&&(better?x>y:x<y),winB=both&&better!==null&&(better?y>x:y<x);
  return `<div class="compareRow"><strong class="${winA?'trendGood':''}">${format(x)}</strong><span>${label}</span><strong class="${winB?'trendGood':''}">${format(y)}</strong></div>`;
 };
 const rate=(t,k)=>{const denom=k.startsWith('bao')?t.baoEligibleGames:t.games;return denom?t[k]/denom:null;},dec=v=>v==null?'—':v.toFixed(2),pct=v=>v==null?'—':Math.round(v*100)+'%';
 const valid=ar.length||br.length;
 const direct=(r,key,opp)=>r.flatMap(g=>g.records).filter(x=>x[key]&&x.baoCounter?.id===opp).length;
 const netDirect=aShared.flatMap(g=>g.records).reduce((s,r)=>s+r.transfers.filter(t=>t.id===other.id).reduce((n,t)=>n+t.amount,0),0);
 el.innerHTML=`<div class="compareHead"><strong>${escapeHtml(me.name)}</strong><span>VS</span><strong>${escapeHtml(other.name)}</strong></div><p class="compareCaption">${career?'Overall career · independent game totals':`${ar.length} shared completed game${ar.length===1?'':'s'} · ${new Set(ar.map(r=>r.room)).size} session${new Set(ar.map(r=>r.room)).size===1?'':'s'}`}</p>`+
 (career&&opponentCache.errors?'<p class="compareCaption">Some opponent sessions could not be loaded.</p>':'')+
 (career&&opponentCache.truncated?'<p class="compareCaption">Opponent: latest 100 linked sessions.</p>':'')+
 (!valid?'<p class="profileGraphEmpty">No completed games for this comparison.</p>':`
 <div class="compareRows">${row('Games played',a.games,b.games)}${row('Games won',a.won,b.won,career?null:true)}${row('Win rate',rate(a,'won'),rate(b,'won'),true,pct)}${row('Bonuses / game',rate(a,'bonuses'),rate(b,'bonuses'),true,dec)}${row('Fouls / game',rate(a,'fouls'),rate(b,'fouls'),false,dec)}${row('Game Bao / eligible game',rate(a,'baoGame'),rate(b,'baoGame'),null,dec)}${row('Bonus Bao / eligible game',rate(a,'baoBonus'),rate(b,'baoBonus'),null,dec)}${row('Net / game',rate(a,'net'),rate(b,'net'),true,v=>v==null?'—':profileSignedMoney(v))}</div>`)+
 (aShared.length?`<div class="profileSectionTitle"><h3>Direct record</h3><span>${aShared.length} shared games</span></div><div class="compareRows">${row('Game Bao given to other',direct(aShared,'baoGame',other.id),direct(bShared,'baoGame',me.id),false)}${row('Bonus Bao given to other',direct(aShared,'baoBonus',other.id),direct(bShared,'baoBonus',me.id),false)}${row('Direct net transfer',netDirect,-netDirect,null,profileSignedMoney)}</div><p class="rosterNote">Direct net covers game, bonus (including bonus ball foul payments) and adjustment transfers between these two players only, not foul-pool fees or table settlement. All results here use completed rounds and the selected date range.</p>`:'');
}
function bucketFor(ts){const d=new Date(ts);const dd=String(d.getDate()).padStart(2,'0'),mm=String(d.getMonth()+1).padStart(2,'0');
 if(profilePeriod==='all')return {key:`${d.getFullYear()}-${mm}`,label:`${mm}/${String(d.getFullYear()).slice(-2)}`};
 if(profilePeriod==='today')return {key:`${d.getFullYear()}-${mm}-${dd} ${String(d.getHours()).padStart(2,'0')}`,label:`${String(d.getHours()).padStart(2,'0')}:00`};
 return {key:`${d.getFullYear()}-${mm}-${dd}`,label:`${dd}/${mm}`};
}
function profileBuckets(records){const groups=new Map();for(const r of records.sort((a,b)=>a.ts-b.ts)){
 const {key,label}=bucketFor(r.ts);if(!groups.has(key))groups.set(key,{key,label,wins:0,losses:0,net:0});const item=groups.get(key);item.wins+=r.won;item.losses+=r.games-r.won;item.net+=r.net;
 }return Array.from(groups.values()).slice(-8);
}
function graphWinLoss(bins){
 const withGames=bins.filter(x=>x.wins+x.losses);if(!withGames.length)return '<div class="profileGraphEmpty">No completed games in this period yet.</div>';
 const max=Math.max(1,...withGames.map(x=>x.wins+x.losses)),n=withGames.length,gap=560/n,w=Math.min(39,gap*.26),base=142,scale=110/max;
 const bars=withGames.map((b,i)=>{const x=(i+.5)*gap;const win=b.wins*scale,lose=b.losses*scale;return `<rect x="${(x-w-3).toFixed(2)}" y="${(base-win).toFixed(2)}" width="${w.toFixed(2)}" height="${win.toFixed(2)}" rx="3" fill="#b89aff" style="fill:var(--nb-chart-win,#b89aff)"><title>${b.label}: ${b.wins} won</title></rect><rect x="${(x+3).toFixed(2)}" y="${(base-lose).toFixed(2)}" width="${w.toFixed(2)}" height="${lose.toFixed(2)}" rx="3" fill="#56667b" style="fill:var(--nb-chart-loss,#56667b)"><title>${b.label}: ${b.losses} lost</title></rect><text x="${x.toFixed(2)}" y="164" text-anchor="middle" fill="#9eafbf" font-size="10">${b.label}</text>`;}).join('');
 return `<svg viewBox="0 0 560 178" role="img" aria-label="Games won and games lost across ${n} periods"><line x1="0" y1="142" x2="560" y2="142" stroke="#334451" stroke-width="1"/>${bars}</svg><div style="display:flex;gap:12px;justify-content:center;font-size:10px;color:#abc0d0"><span style="color:var(--nb-chart-win,#b89aff)">■ Wins</span><span style="color:var(--nb-chart-loss,#8a98ab)">■ Losses</span></div>`;
}
function graphNet(bins){
 if(!bins.length)return '<div class="profileGraphEmpty">No results in this period yet.</div>';
 let cumulative=0;const points=bins.map(b=>({label:b.label,y:(cumulative+=b.net)}));const values=[0,...points.map(p=>p.y)];let min=Math.min(...values),max=Math.max(...values);if(max===min){max+=1;min-=1;}const range=max-min;
 const xAt=i=>34+(points.length===1?245:i*490/(points.length-1)),yAt=y=>134-(y-min)/range*101;
 const path='M '+points.map((p,i)=>`${xAt(i).toFixed(1)} ${yAt(p.y).toFixed(1)}`).join(' L ');
 const zeroY=yAt(0),dots=points.map((p,i)=>`<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.y).toFixed(1)}" r="4" fill="#a1f94b" style="fill:var(--nb-chart-net,#a1f94b)"><title>${p.label}: ${profileSignedMoney(p.y)}</title></circle><text x="${xAt(i).toFixed(1)}" y="163" text-anchor="middle" fill="#9eafbf" font-size="10">${p.label}</text>`).join('');
 return `<svg viewBox="0 0 560 175" role="img" aria-label="Cumulative winnings and losses after recorded foul fees"><line x1="28" x2="534" y1="${zeroY.toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="#435462" stroke-dasharray="4 4"/><path d="${path}" fill="none" stroke="#a1f94b" style="stroke:var(--nb-chart-net,#a1f94b)" stroke-width="3.3" stroke-linecap="round" stroke-linejoin="round"/>${dots}<text x="4" y="${Math.max(13,yAt(max)).toFixed(1)}" fill="#96aabc" font-size="11">${signed(max)}</text><text x="4" y="${Math.min(134,yAt(min)).toFixed(1)}" fill="#96aabc" font-size="11">${signed(min)}</text></svg>`;
}
function renderPlayerAnalytics(){
 document.querySelectorAll('[data-profile-period]').forEach(b=>{const active=b.dataset.profilePeriod===profilePeriod;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
 const from=periodStart(profilePeriod),now=Date.now();
 const rooms=profileRoomCache.map(r=>({...r,filtered:r.records.filter(x=>x.ts>=from&&x.ts<=now)})).filter(r=>r.filtered.length||(profilePeriod==='all'));
 const records=rooms.flatMap(r=>r.filtered).sort((a,b)=>a.ts-b.ts);
 const total=sumProfileRecords(records),completed=sumRounds(selectedProfileRounds(profileRoomCache));
 const winPct=total.games?Math.min(100,Math.max(0,Math.round(100*total.won/total.games))):0;
 const ratio=(n,digits=2)=>completed.games?(n/completed.games).toLocaleString('en-SG',{minimumFractionDigits:digits,maximumFractionDigits:digits}):'—';
 const netClass=total.net<0?'negative':total.net>0?'positive':'neutral';
 $('profileSummary').innerHTML=`<div class="profileNetHero ${netClass}"><span class="profileHeroLabel">NET AFTER FOULS</span><strong>${profileSignedMoney(total.net)}</strong><small>Game + bonus + adjustments − recorded foul fees</small></div><div class="profileWinHero"><div class="profileWinRing" style="--win-rate:${winPct}%"><span>${total.games?winPct+'%':'—'}</span></div><div><b>Win rate</b><small>${total.won} win${total.won===1?'':'s'} · ${total.games-total.won} loss${total.games-total.won===1?'':'es'}</small></div></div>`;
 const recentForm=profileRoomCache.flatMap(r=>r.rounds).filter(r=>r.ts<=now).sort((a,b)=>a.ts-b.ts).slice(-10);
 $('profileFormStrip').innerHTML=recentForm.length?recentForm.map(r=>`<span class="profileFormResult ${r.stats.won?'win':'loss'}" title="${r.stats.won?'Win':'Loss'} · ${new Date(r.ts).toLocaleDateString('en-SG')}">${r.stats.won?'W':'L'}</span>`).join(''):'<span class="muted">No completed games yet.</span>';
 const averages=[
  {label:'Bonuses / game',value:ratio(completed.bonuses),cls:'bonus',detail:`${completed.bonuses} in completed games`},
  {label:'Fouls / game',value:ratio(completed.fouls),cls:'foul',detail:`${completed.fouls} in completed games`},
  {label:'Net / game',value:completed.games?profileSignedMoney(completed.net/completed.games):'—',cls:completed.net<0?'negative':completed.net>0?'positive':'neutral',detail:'Including fouls'}
 ];
 $('profileAverages').innerHTML=averages.map(a=>`<div class="profileAvgCard ${a.cls}"><span>${a.label}</span><strong>${a.value}</strong><small>${a.detail}</small></div>`).join('');
 const items=[['Sessions',rooms.length],['Games played',total.games],['Games won',total.won],['Games lost',total.games-total.won],['Bonuses',total.bonuses],['Fouls',total.fouls],['Bonus ball fouls',total.bonusBallFouls],['Bonus foul payments received',total.bonusFoulReceived]];
 $('profileTotalsHeading').textContent=profilePeriod==='all'?'Career totals':'Period totals';
 $('profileLifetime').innerHTML=metricCards(items);
 $('profileBaoOverview').innerHTML=baoMetricCards(total);
 renderBaoProfile(records,total);
 renderProfilePerformance();
 renderAchievements();
 if(profileView==='compare')renderComparison();
 $('profileFinance').innerHTML=`<div><span>Game, bonus & adjustments</span><strong class="${total.gameNet<0?'negative':''}">${profileSignedMoney(total.gameNet)}</strong></div><div><span>Recorded foul charges</span><strong class="negative">−${profileMoney(total.foulCost)}</strong></div><div class="profileFinanceTotal"><span>Net after fouls</span><strong class="${netClass}">${profileSignedMoney(total.net)}</strong></div>`;
 const bins=profileBuckets(records);$('profileWinGraph').innerHTML=graphWinLoss(bins);$('profileNetGraph').innerHTML=graphNet(bins);
 $('profileSessionHistory').innerHTML=rooms.length?rooms.sort((a,b)=>b.createdAt-a.createdAt).map(r=>{const t=sumProfileRecords(r.filtered);const d=new Date(r.createdAt);return `<div class="rosterHistoryRow"><div><b>${escapeHtml(r.room)}</b><small>${d.toLocaleDateString('en-SG')} · ${t.won}/${t.games} wins · ${t.bonuses} bonus · ${t.fouls} fouls</small></div><strong class="${t.net<0?'minus':''}">${profileSignedMoney(t.net)}</strong></div>`;}).join(''):'<p class="rosterNoPlayers">No linked games in this period.</p>';
}
async function openPlayerProfile(profileId){
 const p=rosterState.profiles.find(x=>x.id===profileId);if(!p)return;
 if(profileDetailId!==profileId){profilePeriod='all';profileView='overview';profileOpponent='';comparisonScope='shared';awardFilter='all';awardCategory='all';}
 profileDetailId=profileId;loadProfilePhoto(p);profileLoading=true;profileRoomCache=[];opponentCache=null;opponentReadToken++;
 $('profileDetailName').textContent=p.name;$('profileShortCode').textContent='· '+(shortTags()[profileId]||'')+(p.archivedAt?' · ARCHIVED':'');
 $('profileNote').textContent=p.note||'';$('profileNote').hidden=!p.note;
 $('profileDetailHint').textContent='Loading linked sessions…';
 $('profileLoadState').hidden=false;$('profileLoadState').textContent='Loading player history…';
 updateOpponentOptions();setProfileView(profileView);
 if(!$('profileDialog').open)$('profileDialog').showModal();
 const token=++profileReadToken,code=rosterState.code;
 try{
  const result=await readProfileRooms(profileId);
  if(token!==profileReadToken||code!==rosterState.code)return;
  profileRoomCache=result.rooms;profileLoading=false;$('profileLoadState').hidden=true;
  $('profileDetailHint').textContent=`${result.rooms.length} linked session${result.rooms.length===1?'':'s'}${result.truncated?' · latest 100':''}${result.errors?` · ${result.errors} unavailable`:''}`;
  renderPlayerAnalytics();setProfileView(profileView);
 }catch(e){
  if(token!==profileReadToken||code!==rosterState.code)return;
  profileLoading=false;$('profileDetailHint').textContent='Could not load player history';
  $('profileLoadState').textContent='History unavailable. Tap Refresh to retry.';
  profileLoading=true;
 }
}

// V1.0.8 — league leaderboard. Individual per-profile indexes are already
// public to authenticated scorekeeper visitors; no admin collection read is made.
const leagueState={loading:false,token:0,rows:[],loadedAt:null,error:''};
const leagueMetrics={
 win:{label:'Win rate',unit:'%',higher:true},
 bonus:{label:'Bonuses / game',unit:'',higher:true},
 foul:{label:'Fouls / game',unit:'',higher:false},
 gameBao:{label:'Game Bao / eligible game',unit:'',higher:false},
 bonusBao:{label:'Bonus Bao / eligible game',unit:'',higher:false},
 improved:{label:'Win rate improvement',unit:'pp',higher:true},
 net:{label:'Total net after fouls',unit:'$',higher:true},
 netGame:{label:'Net / game after fouls',unit:'$',higher:true},
};
function setupLeaderboard(){
 $('leaderboardBtn').onclick=()=>{if(!$('leaderboardDialog').open)$('leaderboardDialog').showModal();loadLeaderboard();};
 $('leagueRefresh').onclick=loadLeaderboard;
 for(const id of ['leagueMetric','leaguePeriod','leagueTableSize','leagueMinimum','leagueIncludeArchived'])$(id).onchange=renderLeaderboard;
 $('leagueRows').onclick=e=>{const btn=e.target.closest('[data-league-player]');if(btn)openPlayerProfile(btn.dataset.leaguePlayer);};
 $('leaderboardDialog').addEventListener('close',()=>{if(leagueState.loading){leagueState.token++;leagueState.loading=false;}});
}
function leagueSum(rounds){
 const total=emptyProfileStats();
 for(const {stats} of rounds)for(const k of Object.keys(total))total[k]+=Number(stats[k]||0);
 return total;
}
function leagueRoundList(rooms,period,tableSize,now=Date.now()){
 const from=periodStart(period,new Date(now));
 return rooms.filter(r=>r.ts>=from&&r.ts<=now&&(!tableSize||r.playerCount===tableSize)).sort((a,b)=>a.ts-b.ts||a.room.localeCompare(b.room));
}
function leagueRate(rounds,metric){
 const t=leagueSum(rounds);
 const isBao=metric==='gameBao'||metric==='bonusBao';
 const sample=isBao?t.baoEligibleGames:t.games;
 let value=null;
 if(sample){
  switch(metric){
   case 'win':value=100*t.won/t.games;break;
   case 'bonus':value=t.bonuses/t.games;break;
   case 'foul':value=t.fouls/t.games;break;
   case 'gameBao':value=t.baoGame/t.baoEligibleGames;break;
   case 'bonusBao':value=t.baoBonus/t.baoEligibleGames;break;
   case 'net':value=t.net;break;
   case 'netGame':value=t.net/t.games;break;
   case 'improved':{
    if(rounds.length>=40){const previous=leagueSum(rounds.slice(-40,-20)),recent=leagueSum(rounds.slice(-20));
     value=100*(recent.won/recent.games-previous.won/previous.games);}
    break;
   }
  }
 }
 // Rank on the displayed precision, so equal displayed values are true ties.
 if(value!==null){const decimals=metric==='win'||metric==='improved'?1:2;value=Number(value.toFixed(decimals));}
 return {value,sample,total:t};
}
function leagueRanking(rows,metric,period,tableSize,minimum,includeArchived,now=Date.now()){
 const min=metric==='improved'?Math.max(minimum,40):minimum;
 const eligible=rows.filter(r=>includeArchived||!r.profile.archivedAt).map(r=>{
  const rounds=leagueRoundList(r.rounds,period,tableSize,now);
  const stat=leagueRate(rounds,metric);
  const partial=!!(r.failed||r.errors||r.truncated);
  const qualifies=stat.value!==null&&stat.sample>=min&&!partial;
  return {...r,...stat,partial,qualifies};
 });
 const higher=leagueMetrics[metric]?.higher!==false;
 const sort=(a,b)=>{
  if(a.value===null&&b.value!==null)return 1;if(b.value===null&&a.value!==null)return -1;
  return (a.value!==null&&b.value!==null?(higher?b.value-a.value:a.value-b.value):0)||a.profile.name.localeCompare(b.profile.name)||a.profile.id.localeCompare(b.profile.id);
 };
 const ranked=eligible.filter(r=>r.qualifies).sort(sort);
 let lastValue=null,lastRank=0;ranked.forEach((r,i)=>{if(i===0||r.value!==lastValue)lastRank=i+1;r.rank=lastRank;lastValue=r.value;});
 return {ranked,provisional:eligible.filter(r=>!r.qualifies).sort(sort),min};
}
function leagueFormat(metric,value){
 if(value===null)return '—';
 if(metric==='win')return value.toFixed(1)+'%';
 if(metric==='improved')return (value>0?'+':'')+value.toFixed(1)+' pp';
 if(metric==='net'||metric==='netGame')return profileSignedMoney(value);
 return value.toFixed(2);
}
function renderLeaderboard(){
 const metric=$('leagueMetric').value||'win',period=$('leaguePeriod').value||'all',size=Number($('leagueTableSize').value)||0;
 const minimum=Number($('leagueMinimum').value)||20,includeArchived=$('leagueIncludeArchived').checked;
 const meta=leagueMetrics[metric]||leagueMetrics.win;
 $('leagueRefresh').disabled=leagueState.loading;
 if(leagueState.loading)return;
 if(leagueState.error){$('leagueStatus').textContent=leagueState.error;$('leagueRows').innerHTML='<p class="leagueEmpty">Tap Refresh to try again.</p>';$('leagueNotes').textContent='';return;}
 if(!leagueState.loadedAt){$('leagueStatus').textContent='Load the leaderboard to begin.';return;}
 const {ranked,provisional,min}=leagueRanking(leagueState.rows,metric,period,size,minimum,includeArchived);
 $('leagueStatus').textContent=`${ranked.length} qualified · ${provisional.length} provisional · Updated ${new Date(leagueState.loadedAt).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit'})}`;
 const eligibleBao=metric==='gameBao'||metric==='bonusBao',tags=shortTags();
 const row=r=>{
  const p=r.profile;
  const qualifier=r.partial?(r.failed?'History unavailable':r.truncated?'History exceeds latest 100 sessions':'Incomplete history'):r.value===null?(metric==='improved'?'Need 40 games':eligibleBao?'No eligible games':'No completed games'):r.qualifies?'':`${r.sample}/${min} to qualify`;
  return `<button type="button" class="leagueRow ${r.qualifies&&r.rank<=3?'leagueTop'+r.rank:''}" data-league-player="${escapeHtml(p.id)}" aria-label="View ${escapeHtml(p.name)} profile"><span class="leagueRank">${r.rank?'#'+r.rank:'—'}</span><span class="leaguePlayer"><b>${escapeHtml(p.name)}${p.archivedAt?'<small class="archivedTag">Archived</small>':''}</b><small>${escapeHtml(tags[p.id]||p.shortCode||'')} · ${r.total.games} games · ${r.total.won} wins${eligibleBao?` · ${r.sample} eligible`:''}</small>${qualifier?`<small class="leagueQualify">${qualifier}</small>`:''}</span><span class="leagueScore"><strong>${leagueFormat(metric,r.value)}</strong></span><span class="leagueArrow" aria-hidden="true">›</span></button>`;
 };
 $('leagueRows').innerHTML=`<div class="leagueSectionHead"><h3>Ranked players</h3><span>${meta.label}</span></div>`+(ranked.length?ranked.map(row).join(''):`<p class="leagueEmpty">No qualified players yet. ${eligibleBao&&size===2?'1v1 tables do not have Bao.':`Minimum ${min} ${eligibleBao?'eligible ':''}completed games.`}</p>`)+
 (provisional.length?`<div class="leagueSectionHead"><h3>Provisional</h3><span>Not ranked</span></div>${provisional.map(row).join('')}`:'');
 const hints=[`Rankings use completed rounds in the selected date range. Minimum ${min} ${eligibleBao?'eligible ':''}games. Ties share the same rank.`];
 if(metric==='improved')hints.push('Improvement = win-rate change (percentage points) in the latest 20 vs previous 20 completed games.');
 if(eligibleBao)hints.push('Only 3- and 4-player games count toward Bao averages or qualification.');
 if(metric==='net'||metric==='netGame')hints.push('Net deducts recorded fouls, before actual table bill splitting or refunds.');
 if(size===0&&metric==='win')hints.push('A win in a 2-player table is statistically easier than a win in a 4-player table; filter by table size for a like-for-like comparison.');
 if(leagueState.rows.some(r=>r.partial||r.failed||r.errors||r.truncated))hints.push('Players with incomplete history or more than 100 linked sessions remain provisional. Refresh to retry failed reads.');
 $('leagueNotes').textContent=hints.join(' ');
}
async function loadLeaderboard(){
 const token=++leagueState.token;leagueState.loading=true;leagueState.rows=[];leagueState.error='';leagueState.loadedAt=null;
 $('leagueRefresh').disabled=true;$('leagueStatus').textContent='Loading registered players…';$('leagueRows').innerHTML='<p class="leagueEmpty">Fetching player indexes…</p>';$('leagueNotes').textContent='';
 try{
  const fb=await ensureFirebase();const snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'players'));
  if(token!==leagueState.token)return;
  const profiles=rosterProfiles(snap.val());rosterState.profiles=profiles;renderRoster();
  const books=[],roomMap=new Map();
  // Bound concurrency and fetch every unique room only once, not once per player.
  for(let i=0;i<profiles.length;i+=8){
   const batch=await Promise.all(profiles.slice(i,i+8).map(async profile=>{
    try{
     const snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'playerSessions/'+profile.id));
     const all=Object.entries(snap.val()||{}).filter(([code,meta])=>validRoomCode(code)&&meta?.createdAt).sort((a,b)=>Number(b[1].createdAt)-Number(a[1].createdAt)||a[0].localeCompare(b[0]));
     return {profile,entries:all.slice(0,100),truncated:all.length>100,failed:false};
    }catch(e){return {profile,entries:[],truncated:false,failed:true};}
   }));
   if(token!==leagueState.token)return;
   books.push(...batch);$('leagueStatus').textContent=`Loaded ${books.length}/${profiles.length} player indexes…`;
  }
  for(const book of books)for(const [code] of book.entries)if(!roomMap.has(code))roomMap.set(code,null);
  const codes=[...roomMap.keys()];
  for(let i=0;i<codes.length;i+=10){
   await Promise.all(codes.slice(i,i+10).map(async code=>{
    try{const snap=await fb.dbAPI.get(fb.dbAPI.ref(fb.db,'rooms/'+code+'/data'));roomMap.set(code,snap.exists()?snap.val():null);}catch(e){roomMap.set(code,null);}
   }));
   if(token!==leagueState.token)return;
   $('leagueStatus').textContent=`Loaded ${Math.min(i+10,codes.length)}/${codes.length} unique sessions…`;
  }
  leagueState.rows=books.map(book=>{
   const rounds=[];let errors=0;
   for(const [room,meta] of book.entries){
    const raw=roomMap.get(room);
    if(!raw){errors++;continue;}
    try{const t=profileHistoryTotals(book.profile.id,raw,meta.createdAt);
     if(!t){errors++;continue;}
     for(const r of t.rounds)rounds.push({ts:r.ts,room,playerCount:t.players.length,stats:r.stats});
    }catch(e){errors++;}
   }
   return {profile:book.profile,rounds,errors,truncated:book.truncated,failed:book.failed};
  });
  leagueState.loadedAt=Date.now();
 }catch(e){if(token===leagueState.token)leagueState.error='Could not load leaderboard: '+firebaseError(e);}
 finally{if(token===leagueState.token){leagueState.loading=false;renderLeaderboard();}}
}

// Compare event histories per active room. We deliberately ignore the first live
// snapshot, which is initial data rather than a newly recorded action.
let activityRoomCode=null, activityBaselineReady=false, activitySeen=new Set();
function eventIdentity(event,index){
 return typeof event?.id==='string'&&event.id?event.id:'legacy:'+index+':'+JSON.stringify(event);
}
function resetActivityWatch(code){
 activityRoomCode=code;activityBaselineReady=false;activitySeen.clear();
 const panel=$('activityPanel');panel?.classList.remove('activity-pulse');
 clearTimeout(pulseActivity.timeout);
 clearAnnouncements();
}
function pulseActivity(){
 if($('appShell').hidden)return;
 const panel=$('activityPanel');
 panel.classList.remove('activity-pulse');
 void panel.offsetWidth; // Restart the animation on back-to-back results.
 panel.classList.add('activity-pulse');
 clearTimeout(pulseActivity.timeout);
 pulseActivity.timeout=setTimeout(()=>panel.classList.remove('activity-pulse'),1100);
}
// A small rotating pool of table banter. We hash each event ID so the same
// scoring event gets the same phrase on every phone (no extra Firebase writes).
const announcementLines={
 bonus:[
  n=>`${n} pockets a bonus! ✨`,
  n=>`Oi! ${n} scores a bonus. ⚡`,
  n=>`Bonus unlocked. Nice one, ${n}! 💚`,
  n=>`${n} makes that bonus look easy. 🎱`,
  n=>`Extra points for ${n}! ✨`,
  n=>`The bonus belongs to ${n}! 🟢`,
  n=>`Smooth move! Bonus for ${n}. 😎`,
  n=>`${n} just made the scoreboard glow. 💚`,
  n=>`That’s a bonus for ${n}. Nicely done! 🌟`,
  n=>`Bonus alert: ${n} delivers! ⚡`
 ],
 game:[
  n=>`GG! ${n} takes the game! 🏆`,
  n=>`${n} seals the deal. Game won! 👑`,
  n=>`Winner, winner! ${n} takes it. 🎱`,
  n=>`Big finish! ${n} wins the game. 💜`,
  n=>`${n} claims this round! 🔥`,
  n=>`Game over. ${n} takes the crown! 👑`,
  n=>`That’s a wrap! ${n} wins. ✨`,
  n=>`Victory unlocked for ${n}! 🏆`,
  n=>`${n} takes the W. Well played! 😎`,
  n=>`Another game in the books for ${n}! 🎱`
 ],
 foul:[
  (n,q)=>`Oops! ${n} ${q>1?'clocked '+q+' fouls':'fouled'}. 💸`,
  (n,q)=>`Foul alert! ${n} adds ${q} to the count. 🚨`,
  (n,q)=>`${n} just fed the foul pool. 😅`,
  (n,q)=>`Aiyo ${n}, ${q>1?q+' fouls':'a foul'}! 💸`,
  (n,q)=>`That’s ${q>1?q+' fouls':'a foul'} on ${n}. 🚨`,
  (n,q)=>`${n} makes a donation to the foul pool! 💰`,
  (n,q)=>`The foul pool says thanks, ${n}. 😬`,
  (n,q)=>`Uh-oh! ${n} ${q>1?'recorded '+q+' fouls':'gets a foul'}. 🚨`,
  (n,q)=>`${n} just gave the table a little extra. 💸`,
  (n,q)=>`Red alert! ${n} ${q>1?'committed '+q+' fouls':'fouled'}. 🔴`
 ],
 manual:[
  n=>`Score adjusted for ${n}. ✍️`,
  n=>`A little bookkeeping for ${n}. 📒`,
  n=>`${n} gets a scoreboard adjustment. 🧾`,
  n=>`Numbers updated for ${n}. ✨`
 ]
};
const announcementStyles={
 bonus:{tag:'BONUS SCORED',icon:'✦'},
 game:{tag:'GAME WON',icon:'★'},
 foul:{tag:'FOUL ALERT',icon:'!'},
 manual:{tag:'SCORE ADJUSTED',icon:'↔'}
};
let announcementQueue=[],announcementTimer=null,announcementActive=false;
function clearAnnouncements(){
 clearTimeout(announcementTimer);announcementTimer=null;announcementQueue=[];announcementActive=false;
 const el=$('scoreAnnouncement');if(el){el.hidden=true;el.classList.remove('announceIn','announceOut');}
}
function eventPhrase(e){
 const lines=announcementLines[e?.kind];if(!lines)return null;
 if(e.kind==='foul'&&bonusFoulAllocation(e,state.rates,state.players))return {kind:'foul',text:name(e.actor)+' · '+foulActionLabel(e)+' · '+foulDescription(e)};
 const id=eventIdentity(e);let hash=2166136261;
 for(let i=0;i<id.length;i++)hash=Math.imul(hash^id.charCodeAt(i),16777619);
 const text=lines[(hash>>>0)%lines.length](name(e.actor),Math.max(1,Number(e.quantity)||1));
 return {kind:e.kind,text};
}
function showNextAnnouncement(){
 if(!$('appShell')||$('appShell').hidden){clearAnnouncements();return;}
 // Native dialogs render in a browser top-layer, above any z-index. Wait until
 // scoring forms close so a successful local score never gets a hidden banner.
 if(document.querySelector('dialog[open]')){
  announcementActive=true;
  announcementTimer=setTimeout(()=>{announcementActive=false;showNextAnnouncement();},160);
  return;
 }
 const info=announcementQueue.shift();if(!info){announcementActive=false;return;}
 announcementActive=true;
 const el=$('scoreAnnouncement'),style=announcementStyles[info.kind];
 el.dataset.kind=info.kind;
 $('announceIcon').textContent=style.icon;
 $('announceTag').textContent=style.tag;
 $('announceText').textContent=info.text; // never render player names as HTML
 el.hidden=false;el.classList.remove('announceOut','announceIn');
 void el.offsetWidth;el.classList.add('announceIn');
 announcementTimer=setTimeout(()=>{
  el.classList.remove('announceIn');el.classList.add('announceOut');
  announcementTimer=setTimeout(()=>{el.hidden=true;el.classList.remove('announceOut');showNextAnnouncement();},230);
 },3300);
}
function queueAnnouncements(events){
 if($('appShell').hidden)return;
 // Cap backlogs (e.g. when a device reconnects) to avoid minutes of notifications.
 for(const e of events.slice(-4)){
  const info=eventPhrase(e);if(info)announcementQueue.push(info);
 }
 if(announcementQueue.length>4)announcementQueue=announcementQueue.slice(-4);
 if(!announcementActive&&announcementQueue.length)showNextAnnouncement();
}
function applyLiveSnapshot(code,raw){
 const events=Array.isArray(raw?.events)?raw.events:Object.values(raw?.events||{});
 const incoming=new Set(events.map(eventIdentity));
 if(activityRoomCode!==code)resetActivityWatch(code);
 // First snapshot is existing history. Only newly appended event IDs get an alert.
 const newEvents=activityBaselineReady?events.filter((e,i)=>!e.correctedAt&&!activitySeen.has(eventIdentity(e,i))):[];
 activitySeen=incoming;activityBaselineReady=true;
 const selection=state.selected,wasEnded=!!state.endedAt,wasSettled=!!state.settledAt;
 state=normalise(raw);
 if(!wasEnded&&state.endedAt&&!$('appShell').hidden){
  for(const id of ['transferDialog','foulDialog','manualDialog','settingsDialog','orderDialog']){const el=$(id);if(el?.open)el.close();}
  $('scoreMenu').open=false;notify('Session ended · scoring locked for everyone');
 }else if(wasEnded&&!state.endedAt&&!$('appShell').hidden){notify('Session reopened · scoring resumed');}
 if(!wasSettled&&state.settledAt&&!$('appShell').hidden){
  if($('correctionDialog').open)$('correctionDialog').close();
  if($('settlementDialog').open){tableDraftDirty=false;syncTableFields();}
  notify('Session marked settled · edits locked');
 }else if(wasSettled&&!state.settledAt&&!$('appShell').hidden)notify('Settlement status reopened');

 state.selected=state.players.some(p=>p.id===selection)?selection:state.players[0].id;
 render();
 if(newEvents.length){pulseActivity();queueAnnouncements(newEvents);}
}
async function joinLiveRoom(code,initial,createdAt=null){const fb=await ensureFirebase();if(session.unsubscribe){session.unsubscribe();session.unsubscribe=null}if(session.unsubConnection){session.unsubConnection();session.unsubConnection=null}
 startRoom('live',code,initial,createdAt);
 session.unsubscribe=fb.dbAPI.onValue(fb.dbAPI.ref(fb.db,'rooms/'+code+'/data'),snap=>{
 if(session.mode!=='live'||session.code!==code)return;
 if(!snap.exists()){session.dataReady=false;setConnectionStatus('missing');return;}
 session.dataReady=true;setConnectionStatus();rememberRoom(code,snap.val(),false);
 applyLiveSnapshot(code,snap.val());
 },err=>{session.dataReady=false;setConnectionStatus('error');notify('Sync error: '+firebaseError(err))});
 session.unsubConnection=fb.dbAPI.onValue(fb.dbAPI.ref(fb.db,'.info/connected'),snap=>{
 if(session.mode!=='live'||session.code!==code)return;session.connected=!!snap.val();setConnectionStatus();
 });}
async function commit(mutator, rejectedMessage='Session changed. Refresh and try again.', {allowEnded=false,allowSettled=false}={}){if(session.mode!=='live'||activeWrite)return false;const code=session.code;activeWrite=true;
 try{
  const fb=await ensureFirebase();if(session.mode!=='live'||session.code!==code){notify('Room changed. Action cancelled.');return false;}const path=fb.dbAPI.ref(fb.db,'rooms/'+code+'/data');let rejected=false;
 const result=await fb.dbAPI.runTransaction(path,raw=>{
 if(!raw)return;
 const draft=normalise(raw);if((draft.endedAt&&!allowEnded)||(draft.settledAt&&!allowSettled)){rejected=true;return;}if(mutator(draft)===false){rejected=true;return;}
 draft.revision=(Number(raw.revision)||0)+1;return roomPayload(draft);
 },{applyLocally:false});
 if(!result.committed){notify(rejected?rejectedMessage:'Nothing to update');return false;}return true;
 }catch(e){notify('Not saved: '+firebaseError(e));console.error(e);return false;}
 finally{activeWrite=false;}
}


/* Private room library: only codes already used in this browser are indexed.
 * Existing Firebase room data and rules remain unchanged. */
function setConnectionStatus(override=''){
 const el=$('connectionStatus');if(!el)return;
 el.classList.remove('is-live','is-warning');
 if(override==='connecting'){el.textContent='○ Connecting…';return;}
 if(override==='missing'){el.textContent='○ Room unavailable';el.classList.add('is-warning');return;}
 if(override==='error'){el.textContent='○ Sync error';el.classList.add('is-warning');return;}
 if(session.mode!=='live'||!session.connected){el.textContent='○ Reconnecting…';el.classList.add('is-warning');return;}
 if(!session.dataReady){el.textContent='○ Connecting…';return;}
 el.textContent='● Live · Synced';el.classList.add('is-live');
}
// A room may have been saved by an older app without creation metadata.
 // Never substitute its last-opened timestamp for an unknown creation date.
function validCreationDate(value){
 const n=Number(value);return Number.isSafeInteger(n)&&n>0&&n<=8640000000000000?n:null;
}
function compareSavedRooms(a,b){
 const ac=a.createdAt||0,bc=b.createdAt||0;
 return bc-ac||(!ac&&!bc?(b.opened||0)-(a.opened||0):0)||a.code.localeCompare(b.code);
}
function sessionCreationLabel(value){
 const created=validCreationDate(value);
 return created?'Created '+new Date(created).toLocaleString('en-SG',{timeZone:'Asia/Singapore',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'Creation date unavailable';
}
function savedRooms(){
 let arr=[];try{const parsed=JSON.parse(localStorage.getItem(SAVED_ROOMS_KEY)||'[]');if(Array.isArray(parsed))arr=parsed;}catch(e){}
 arr=arr.filter(item=>item&&validRoomCode(item.code)).map(item=>({code:item.code,opened:Number(item.opened)||0,createdAt:validCreationDate(item.createdAt),players:Array.isArray(item.players)?item.players.slice(0,4).map(String):[],games:Number(item.games)||0,unavailable:!!item.unavailable,endedAt:Number(item.endedAt)||null,settledAt:Number(item.settledAt)||null}));
 const legacy=normalizeRoomCode(localStorage.getItem(LAST_ROOM_KEY));if(validRoomCode(legacy)&&!arr.some(item=>item.code===legacy))arr.push({code:legacy,opened:0,createdAt:null,players:[],games:0});
 return Array.from(new Map(arr.map(item=>[item.code,item])).values()).sort(compareSavedRooms);
}
function persistSavedRooms(rooms){try{localStorage.setItem(SAVED_ROOMS_KEY,JSON.stringify(rooms.slice(0,100)))}catch(e){console.warn('Could not save room history',e)}}
function rememberRoom(code,roomState,touch,createdAt=null){
 if(!validRoomCode(code))return;
 const rooms=savedRooms(),prior=rooms.find(r=>r.code===code)||{code,opened:0,players:[],games:0};
 const entry={...prior,opened:touch?Date.now():prior.opened,createdAt:validCreationDate(createdAt)??validCreationDate(prior.createdAt),unavailable:false};
 if(roomState&&typeof roomState==='object'){
   const players=Array.isArray(roomState.players)?roomState.players:Object.values(roomState.players||{});
   if(players.length>=2&&players.length<=4)entry.players=players.map(p=>registeredPlayerName(p)).slice(0,4);
   const events=Array.isArray(roomState.events)?roomState.events:Object.values(roomState.events||{});
   entry.games=events.filter(e=>e?.kind==='game').length;entry.endedAt=Number(roomState.endedAt)||null;entry.settledAt=entry.endedAt&&roomState.tableSettlement&&roomState.billNeedsReview!==true?Number(roomState.settledAt)||null:null;
 }
 persistSavedRooms([entry,...rooms.filter(r=>r.code!==code)].sort(compareSavedRooms));
}
function forgetSavedRoom(code){
 const rooms=savedRooms().filter(r=>r.code!==code);persistSavedRooms(rooms);
 if(localStorage.getItem(LAST_ROOM_KEY)===code){if(rooms.length)localStorage.setItem(LAST_ROOM_KEY,rooms.slice().sort((a,b)=>b.opened-a.opened)[0].code);else localStorage.removeItem(LAST_ROOM_KEY)}
}
function renderSavedRooms(){
 const all=savedRooms(),q=$('sessionSearch').value.trim().toLowerCase();
 const rooms=all.filter(r=>!q||(r.code.toLowerCase().includes(q)||r.players.some(name=>name.toLowerCase().includes(q))));
 $('sessionListStatus').textContent=`${all.length} saved room${all.length===1?'':'s'} on this device`;
 $('sessionsList').innerHTML=rooms.length?rooms.map(r=>{
  const names=r.players.length?r.players.join(' · '):'Open to load player names';
  const created=sessionCreationLabel(r.createdAt);
  return `<div class="savedRoom"><button type="button" class="savedRoomInfo" data-open-room="${escapeHtml(r.code)}" aria-label="Open room ${escapeHtml(r.code)}"><span class="savedRoomTop"><strong class="savedRoomCode">${escapeHtml(r.code)}</strong>${r.code===session.code?'<span class="savedRoomBadge">CURRENT</span>':''}${r.settledAt?'<span class="savedRoomBadge settledRoomBadge">SETTLED</span>':r.endedAt?'<span class="savedRoomBadge endedRoomBadge">ENDED</span>':'<span class="savedRoomBadge openRoomBadge">LIVE</span>'}</span><span class="savedRoomPeople">${escapeHtml(names)}</span><span class="savedRoomMeta">${r.games} completed game${r.games===1?'':'s'} · ${escapeHtml(created)}</span></button><button type="button" class="savedRoomForget" data-forget-room="${escapeHtml(r.code)}" aria-label="Remove room ${escapeHtml(r.code)} from this device">Forget</button></div>`;
 }).join(''):`<div class="empty">${q?'No matching sessions.':'No saved sessions yet. Create one or join with a room code.'}</div>`;
}
function showSessions(){
 clearAnnouncements();clearScoreboardPhotos();
 $('appShell').hidden=true;$('sessionsScreen').hidden=false;window.scrollTo(0,0);
 $('sessionSearch').value='';renderSavedRooms();refreshSavedRoomDetails();
 const url=new URL(location.href);url.searchParams.delete('room');
 if(location.protocol==='https:'||location.protocol==='http:')history.replaceState(null,'',url.pathname+url.search+url.hash);
}
async function openSavedRoom(code){
 if(session.mode==='live'&&session.code===code){$('sessionsScreen').hidden=true;$('appShell').hidden=false;window.scrollTo(0,0);render();return}
 await joinFromInput(code);
}
async function refreshSavedRoomDetails(){
 const rooms=savedRooms();if(!rooms.length||!configured)return;
 try{
  const fb=await ensureFirebase();
  await Promise.all(rooms.map(async room=>{
   try{const record=await fetchRoomRecord(fb,room.code);
    // A room forgotten while a fetch is in flight must stay forgotten.
    if(record&&savedRooms().some(r=>r.code===room.code))rememberRoom(room.code,record.data,false,record.createdAt);
   }catch(e){console.debug('Room metadata unavailable',room.code,e)}
  }));
  if(!$('sessionsScreen').hidden)renderSavedRooms();
 }catch(e){console.warn('Could not refresh session list',e)}
}

const LAST_ROOM_KEY='sg_numberball_v05_recent_room';
const SAVED_ROOMS_KEY='sg_numberball_v071_saved_rooms';
const $=id=>document.getElementById(id);
const defaultNames=['Player 1','Player 2','Player 3','Player 4'];
const defaults=(count=4)=>({players:defaultNames.slice(0,count).map((name,i)=>({id:'p'+(i+1),name})),rates:{bonus:1,game:2,foul:1},selected:'p1',events:[],revision:0,tableSettlement:null,endedAt:null,endedBy:'',endedGames:null,settledAt:null,settledBy:'',billNeedsReview:false});
let state=defaults();
const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>(n<0?'−':'')+Math.abs(n).toLocaleString('en-SG',{maximumFractionDigits:0});
const signed=n=>(n>0?'+':'')+fmt(n);
const cash=n=>(n<0?'−':'')+'$'+Math.abs(n).toLocaleString('en-SG',{maximumFractionDigits:0});
// The registered profile name is the source of truth for every non-scoreboard label.
// Some V0.9.x rooms saved a nickname as player.name; resolve by immutable profileId
// at display time rather than rewriting or migrating the original Firebase data.
function registeredPlayerName(player){
 if(!player)return 'Unknown';
 const profile=player.profileId?rosterState.profiles.find(p=>p.id===player.profileId):null;
 return String(profile?.name||player.name||'Unknown').trim()||'Unknown';
}
const name=id=>registeredPlayerName(state.players.find(p=>p.id===id));
// Read-only labels; never change the room's stored player name, profile ID or event owner.
function scoreboardPlayerLabel(player){
 const profile=player?.profileId?rosterState.profiles.find(p=>p.id===player.profileId):null;
 if(!profile)return {primary:player?.name||'Unknown',secondary:''};
 const registered=String(profile.name||player.name||'').trim(),nickname=String(profile.nickname||'').trim();
 return {primary:registered||player.name,secondary:nickname&&nickname.toLocaleLowerCase()!==registered.toLocaleLowerCase()?nickname:''};
} 
const gameNo=()=>1+state.events.filter(e=>e.kind==='game').length;
const validInt=(n,min=0,max=10000)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const zero=()=>Object.fromEntries(state.players.map(p=>[p.id,0]));
const save=()=>{if(session.mode==='live'&&session.code){try{localStorage.setItem('sg_nb_selection_'+session.code,state.selected)}catch(e){console.warn(e)}}};
function notify(msg){let el=$('toast');el.textContent=msg;el.classList.add('show');clearTimeout(notify.timeout);notify.timeout=setTimeout(()=>el.classList.remove('show'),2300)}
// Rate-based ledger. Legacy events with incomplete evidence retain their original value.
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

function makeFoulEvent(actor,quantity,mode,recipient,rates,players){
 const ids=players.map(p=>p.id),rate=Number(rates.foul);
 if(!ids.includes(actor)||!validInt(rate)||!validInt(quantity,1,50))throw Error('Choose a valid player and 1–50 fouls.');
 if(!['normal','first','all'].includes(mode))throw Error('Choose a valid foul type.');
 if(mode!=='normal'&&quantity!==1)throw Error('Record bonus-ball fouls one at a time.');
 const fee=quantity*rate,event={kind:'foul',actor,quantity,rate,amount:fee,payers:[],deltas:Object.fromEntries(ids.map(id=>[id,0])),poolDelta:fee};
 if(mode!=='normal'){
  event.bonusFoul=mode;event.bonusRate=Number(rates.bonus);
  if(mode==='first')event.bonusRecipient=recipient;
  const penalty=bonusFoulAllocation(event,rates,players);
  if(!penalty)throw Error('Choose a valid previous player or bonus rate.');
  event.deltas=penalty.deltas;event.amount=fee+penalty.total;
 }
 return event;
}
function foulDescription(e,rates=state.rates,players=state.players){
 const v=valuedEvent(e,rates,players),penalty=bonusFoulAllocation(e,rates,players);
 const to=id=>registeredPlayerName(players.find(p=>p.id===id));
 const fee='Foul pool +'+cash(v.poolDelta);
 if(!penalty)return fee;
 const recipients=Object.entries(penalty.receivers).map(([id,value])=>to(id)+' '+cash(value)).join(', ');
 return fee+' · '+(penalty.bao?'Bonus Bao to ': 'Bonus to ')+recipients;
}
function foulActionLabel(e){
 return e.bonusFoul==='first'?'Bonus ball foul · first shot':e.bonusFoul==='all'?'Bonus ball foul · all opponents':`Foul ×${Number(e.quantity)||1}`;
}
function valuedEvent(e,rates=state.rates,players=state.players){
 const ids=players.map(p=>p.id),old=e.deltas||{};
 if(e.kind==='foul'){
  const qty=Number(e.quantity);
  if(Number.isSafeInteger(qty)&&qty>=0){
   const poolDelta=qty*rates.foul,penalty=bonusFoulAllocation(e,rates,players);
   return {amount:poolDelta+(penalty?.total||0),poolDelta,recalculated:true,deltas:penalty?.deltas||{}};
  }
  return {amount:Number(e.poolDelta??e.amount??0),poolDelta:Number(e.poolDelta??e.amount??0),recalculated:false,deltas:{}};
 }
 if(e.kind==='bonus'||e.kind==='game'){
  const payers=Array.isArray(e.payers)?e.payers:[];
  const opponents=ids.filter(id=>id!==e.actor);
  const valid=ids.includes(e.actor)&&payers.length>0&&new Set(payers).size===payers.length&&payers.every(id=>opponents.includes(id));
  // All = exactly every opponent, Bao = exactly one opponent.
  const isAll=valid&&payers.length===opponents.length;
  const isBao=valid&&payers.length===1;
  if((isAll||isBao)&&Number.isFinite(Number(e.rate))){
   const rate=rates[e.kind],total=rate*opponents.length,deltas=Object.fromEntries(ids.map(id=>[id,0]));
   deltas[e.actor]=total;
   if(isAll)opponents.forEach(id=>deltas[id]-=rate);
   else deltas[payers[0]]-=total;
   return {amount:total,poolDelta:0,recalculated:true,deltas};
  }
 }
 return {amount:Number(e.total??e.amount??0),poolDelta:Number(e.poolDelta||0),recalculated:false,deltas:old};
}
function totals(){
 const balances=zero(),gameBalances=zero(),foulBalances=zero(),fouls=zero(),bonuses=zero(),games=zero(),bonusBallFouls=zero(),bonusFoulReceived=zero();let pool=0;
 for(const e of state.events){
   const value=valuedEvent(e);
   for(const [id,delta] of Object.entries(value.deltas)){
     if(Object.hasOwn(gameBalances,id)){balances[id]+=Number(delta)||0;gameBalances[id]+=Number(delta)||0;}
   }
   if(e.kind==='foul'&&Object.hasOwn(fouls,e.actor)){
     fouls[e.actor]+=Number(e.quantity)||0;
     foulBalances[e.actor]-=value.poolDelta;
     const penalty=bonusFoulAllocation(e,state.rates,state.players);
     if(penalty){bonusBallFouls[e.actor]++;for(const id of Object.keys(penalty.receivers))bonusFoulReceived[id]++;}
   }
   pool+=value.poolDelta;
   if(e.kind==='bonus'&&Object.hasOwn(bonuses,e.actor))bonuses[e.actor]++;
   if(e.kind==='game'&&Object.hasOwn(games,e.actor))games[e.actor]++;
 }
 return {balances,gameBalances,foulBalances,fouls,bonuses,games,bonusBallFouls,bonusFoulReceived,pool};
}
// Keep payout matching and any odd-cent split invariant when the playing
// direction changes. All financial tie-breaks use stable player IDs, never
// the current on-screen order.
const stableFinancialOrder=()=>state.players.slice().sort((a,b)=>a.id.localeCompare(b.id,'en'));
function netTransfers(balances){
 const ordered=stableFinancialOrder();
 const debt=ordered.map(p=>({id:p.id,amount:Math.max(0,-balances[p.id])})).filter(x=>x.amount>0);
 const credit=ordered.map(p=>({id:p.id,amount:Math.max(0,balances[p.id])})).filter(x=>x.amount>0);
 const lines=[];let i=0,j=0;
 while(i<debt.length&&j<credit.length){const amount=Math.min(debt[i].amount,credit[j].amount);if(amount>0)lines.push({from:debt[i].id,to:credit[j].id,amount});debt[i].amount-=amount;credit[j].amount-=amount;if(!debt[i].amount)i++;if(!credit[j].amount)j++;}
 return lines;
}
async function record(event){if(state.endedAt){notify('Session ended · scoring locked');return false;}event.time=new Date().toISOString();event.id=generateId();event.writer=session.uid||'offline';return commit(draft=>{if(!draft.players.some(p=>p.id===event.actor)||Object.keys(event.deltas||{}).length!==draft.players.length||!Object.keys(event.deltas||{}).every(id=>draft.players.some(p=>p.id===id)))return false;if(['bonus','game','foul'].includes(event.kind)&&draft.rates[event.kind]!==event.rate)return false;if(event.bonusFoul&&(draft.rates.bonus!==event.bonusRate||!bonusFoulAllocation(event,draft.rates,draft.players)))return false;const item={...event,calculationVersion:2,gameNo:1+draft.events.filter(e=>e.kind==='game').length};draft.events.push(item);});}
// A Bao "given" means exactly one other player paid the whole result.
// Crucially, the automatic 1-to-1 payment in 2-player mode is NOT Bao.
function soleBaoPayer(event){
 if(bonusFoulAllocation(event,state.rates,state.players)?.bao)return event.actor;
 if(state.players.length<3||!['game','bonus'].includes(event.kind)||!Array.isArray(event.payers)||event.payers.length!==1)return null;
 const payer=event.payers[0];
 if(payer===event.actor||!state.players.some(p=>p.id===payer)||!state.players.some(p=>p.id===event.actor))return null;
 return payer;
}
function renderBaoStats(){
 const counts=Object.fromEntries(state.players.map(p=>[p.id,{game:0,bonus:0}]));
 for(const e of state.events){
  const payer=soleBaoPayer(e);
  if(payer)counts[payer][e.kind==='game'?'game':'bonus']++;
 }
 const sums={game:0,bonus:0};
 $('baoRows').innerHTML=state.players.map(p=>{
  const c=counts[p.id];sums.game+=c.game;sums.bonus+=c.bonus;
  return `<tr><td><span class="statsName" title="${escapeHtml(name(p.id))}">${escapeHtml(name(p.id))}</span></td><td>${c.game}</td><td>${c.bonus}</td></tr>`;
 }).join('');
 $('baoTotals').innerHTML=`<td><span class="statsName">Total</span></td><td>${sums.game}</td><td>${sums.bonus}</td>`;
}
// Read-only round statistics. Events have a stored gameNo in all current rooms;
// older events without it are grouped by counting the preceding game wins.
// Use valuedEvent so rate corrections and old event formats match the scoreboard.
function roundStatsData(){
 const rounds=new Map();let inferredGame=1;
 const ids=state.players.map(p=>p.id);
 for(const e of state.events){
  const rawNo=Number(e.gameNo);
  const roundNo=Number.isSafeInteger(rawNo)&&rawNo>=1?rawNo:inferredGame;
  if(!rounds.has(roundNo))rounds.set(roundNo,{number:roundNo,events:[],winner:null,bonuses:0,fouls:0,bonusBallFouls:0,byPlayer:Object.fromEntries(ids.map(id=>[id,{games:0,bonuses:0,fouls:0,bonusBallFouls:0,bonusFoulReceived:0,gameBao:0,bonusBao:0,net:0,pool:0}]))});
  const r=rounds.get(roundNo);r.events.push(e);
  const actor=r.byPlayer[e.actor],v=valuedEvent(e);
  if(e.kind==='game'){
   r.winner=e.actor;
   if(actor)actor.games++;
   inferredGame=Math.max(inferredGame,roundNo+1);
  }
  if(e.kind==='bonus'){
   r.bonuses++;
   if(actor)actor.bonuses++;
  }
  if(e.kind==='foul'){
   const qty=Number(e.quantity)||0;
   r.fouls+=qty;
   if(actor){actor.fouls+=qty;actor.pool+=v.poolDelta;}
   const penalty=bonusFoulAllocation(e,state.rates,state.players);
   if(penalty){r.bonusBallFouls++;if(actor)actor.bonusBallFouls++;for(const id of Object.keys(penalty.receivers))r.byPlayer[id].bonusFoulReceived++;}
  }
  for(const id of ids)r.byPlayer[id].net+=Number(v.deltas[id])||0;
  const payer=soleBaoPayer(e);
  if(payer&&r.byPlayer[payer])r.byPlayer[payer][e.kind==='game'?'gameBao':'bonusBao']++;
 }
 return Array.from(rounds.values()).sort((a,b)=>b.number-a.number);
}
function renderRoundStats(){
 $('roundEditHint').textContent=state.settledAt?'Settlement confirmed. Undo settlement status before editing history.':'Tap a game to review results. Use Edit to correct a recorded action; scores, fouls and Bao recalculate.';
 const holder=$('roundStats');
 const hadRendered=holder.dataset.rendered==='true';
 const openBefore=new Set(Array.from(holder.querySelectorAll('.roundDetails[open]'),e=>e.dataset.round));
 const rounds=roundStatsData();
 $('roundStatsCount').textContent=rounds.length+' '+(rounds.length===1?'round':'rounds');
 if(!rounds.length){holder.innerHTML='<div class="roundEmpty">No results yet. Record a Game, Bonus or Foul to see round-by-round stats.</div>';holder.dataset.rendered='true';return;}
 holder.innerHTML=rounds.map((r,i)=>{
  const isOpen=hadRendered?openBefore.has(String(r.number)):i===0;
  const winner=r.winner?escapeHtml(name(r.winner))+' won':'In progress';
  const playerRows=state.players.map(p=>{
   const x=r.byPlayer[p.id];
   const netClass=x.net>0?'plus':x.net<0?'minus':'zero';
   const bao=(x.gameBao||x.bonusBao)?`<span class="roundBao">Bao paid: ★ ${x.gameBao} · ⚡ ${x.bonusBao}</span>`:'';
   return `<div class="roundPlayer"><div class="roundPlayerMain"><strong>${escapeHtml(name(p.id))}</strong><span class="roundNet ${netClass}" title="Game, bonus and adjustment balance">${signed(x.net)}</span></div><div class="roundPlayerNums"><span class="roundChip game">★ Game <b>${x.games}</b></span><span class="roundChip bonus">✦ Bonus <b>${x.bonuses}</b></span><span class="roundChip foul">! Foul <b>${x.fouls}</b></span>${x.bonusBallFouls?`<span class="roundChip foul">Bonus ball foul <b>${x.bonusBallFouls}</b></span>`:''}</div><div class="roundPlayerFoot"><span>Table foul pool: <em>${cash(x.pool)}</em></span>${bao}</div></div>`;
  }).join('');
  const logs=r.events.slice().reverse().map(e=>{
   const type=e.kind==='game'?'Game win':e.kind==='bonus'?'Bonus':e.kind==='foul'?foulActionLabel(e):'Adjustment';
   const amount=valuedEvent(e).amount;
   const payer=soleBaoPayer(e);
   let detail='';
   if(e.kind==='foul')detail=escapeHtml(foulDescription(e));
   else if(e.kind==='manual')detail=`From ${escapeHtml(name(e.payers?.[0]))}${e.reason?' · '+escapeHtml(e.reason):''}`;
   else if(payer)detail=`Bao paid by ${escapeHtml(name(payer))}`;
   else if(state.players.length===2)detail=`Paid by ${escapeHtml(name(e.payers?.[0]))}`;
   else detail=`All opponents paid`;
   const time=e.time&&Number.isFinite(Date.parse(e.time))?new Date(e.time).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit'}):'';
   return `<div class="roundLogItem"><div><strong>${escapeHtml(name(e.actor))} · ${type}</strong><small>${time?time+' · ':''}${detail}${e.correctedAt?' · <span class="correctedTag">Edited</span>':''}</small></div><span class="roundLogAmount ${e.kind==='foul'?'foul':e.kind==='manual'?'manual':''}">${e.kind==='foul'?(e.bonusFoul?'Total −':'Pool +'):e.kind==='manual'?'Move ':'+'}${cash(amount)}</span>${!state.settledAt?'<button type="button" class="roundEditBtn" data-edit-event="'+state.events.indexOf(e)+'" aria-label="Edit recorded result">Edit</button>':''}</div>`;
  }).join('');
  return `<details class="roundDetails" data-round="${r.number}" ${isOpen?'open':''}><summary class="roundSummary"><span class="roundSummaryLeft"><span class="roundIndex">GAME ${r.number}</span><strong class="roundWinner ${r.winner?'':'pending'}">${winner}</strong><span class="roundMeta">${r.bonuses} bonus${r.bonuses===1?'':'es'} · ${r.fouls} foul${r.fouls===1?'':'s'}${r.bonusBallFouls?' · '+r.bonusBallFouls+' bonus ball foul':''} · ${r.events.length} action${r.events.length===1?'':'s'}</span></span><span class="roundSummaryRight"><span class="roundEventCount">${r.winner?'Finished':'Live round'}</span><span class="roundChevron" aria-hidden="true">⌄</span></span></summary><div class="roundBody"><div class="roundPlayerList">${playerRows}</div><div class="roundLogHeading">This round's actions · newest first</div><div class="roundLog">${logs}</div></div></details>`;
 }).join('');
 holder.dataset.rendered='true';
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

function renderStats(t=totals()){
 // Draw just the visible pane; every tab reads the current live ledger on activation.
 if(statsView==='performance'){
  renderSessionChart($('sessionChart'),state.players,state.events,state.rates,session.code||state.players.map(p=>p.id).sort().join(','),state.endedAt,registeredPlayerName);
  renderSessionAnalysis($('sessionAnalysis'),state.players,state.events,state.rates,session.code||state.players.map(p=>p.id).sort().join(','),registeredPlayerName,state.selected);
  return;
 }
 if(statsView==='history'){renderRoundStats();return;}
 const sums={bonuses:0,games:0,fouls:0};
 $('statsRows').innerHTML=state.players.map(p=>{
  const bonus=t.bonuses[p.id]||0,game=t.games[p.id]||0,foul=t.fouls[p.id]||0;
  sums.bonuses+=bonus;sums.games+=game;sums.fouls+=foul;
  return `<tr><td><span class="statsName" title="${escapeHtml(name(p.id))}">${escapeHtml(name(p.id))}</span></td><td>${game}</td><td>${bonus}</td><td>${foul}</td></tr>`;
 }).join('');
 $('statsTotals').innerHTML=`<td><span class="statsName">Total</span></td><td>${sums.games}</td><td>${sums.bonuses}</td><td>${sums.fouls}</td>`;
 $('bonusFoulRows').innerHTML=state.players.map(p=>`<tr><td><span class="statsName">${escapeHtml(name(p.id))}</span></td><td>${t.bonusBallFouls[p.id]}</td><td>${t.bonusFoulReceived[p.id]}</td></tr>`).join('');
 $('bonusFoulTotals').innerHTML=`<td><span class="statsName">Total</span></td><td>${Object.values(t.bonusBallFouls).reduce((a,b)=>a+b,0)}</td><td>${Object.values(t.bonusFoulReceived).reduce((a,b)=>a+b,0)}</td>`;
 renderBaoStats();
}
const statsViews=[{key:'overview',tab:'statsOverviewTab',pane:'statsOverviewPane'},{key:'performance',tab:'statsPerformanceTab',pane:'statsPerformancePane'},{key:'history',tab:'statsHistoryTab',pane:'statsHistoryPane'}];
let statsView='overview',statsScroll={overview:0,performance:0,history:0};
function setStatsView(key,{reset=false,focus=false}={}){
 const target=statsViews.find(v=>v.key===key);if(!target)return false;
 if(!reset&&key===statsView){if(focus)$(target.tab).focus?.();return true;}
 const body=$('statsBody');
 if(reset)statsScroll={overview:0,performance:0,history:0};
 else if(key!==statsView)statsScroll[statsView]=body.scrollTop||0;
 statsView=key;
 for(const v of statsViews){
  const active=v.key===key,b=$(v.tab),panel=$(v.pane);
  b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;panel.hidden=!active;
 }
 // Render after unhiding so the SVG chart is measured at its actual width.
 renderStats();
 body.scrollTop=statsScroll[key]||0;
 if(focus)$(target.tab).focus?.();
 return true;
}
for(const v of statsViews)$(v.tab).onclick=()=>setStatsView(v.key);
$('statsViewTabs').onkeydown=e=>{
 const current=statsViews.findIndex(v=>v.tab===e.target.id);if(current<0)return;
 let next;
 if(e.key==='ArrowRight')next=(current+1)%statsViews.length;
 else if(e.key==='ArrowLeft')next=(current+statsViews.length-1)%statsViews.length;
 else if(e.key==='Home')next=0;
 else if(e.key==='End')next=statsViews.length-1;
 else return;
 e.preventDefault();setStatsView(statsViews[next].key,{focus:true});
};
$('statsBtn').onclick=()=>{
 delete $('roundStats').dataset.rendered;
 $('statsDialog').showModal();setStatsView('overview',{reset:true});
};
$('scoreMenu').querySelectorAll('button').forEach(button=>button.addEventListener('click',()=>{$('scoreMenu').open=false}));
document.addEventListener('pointerdown',e=>{const menu=$('scoreMenu');if(menu.open&&!menu.contains(e.target))menu.open=false;});
let compactHistoryExpanded=false;
function syncHistoryLayout(){
 const wide=window.matchMedia('(min-width:900px) and (orientation:landscape)').matches;
 const expanded=$('activityExpanded');expanded.hidden=wide?false:!compactHistoryExpanded;
 $('activityToggleBtn').setAttribute('aria-expanded',String(!expanded.hidden));
 $('activityPanel').classList.toggle('landscapeHistory',wide);
}
$('activityToggleBtn').onclick=()=>{compactHistoryExpanded=!compactHistoryExpanded;syncHistoryLayout();};
window.addEventListener('resize',syncHistoryLayout);
syncHistoryLayout();
// Appearance is device-local; it is never written into the room or Firebase.
const APPEARANCE_KEY='sg_nb_appearance_v1';
const themeNames={original:'Original',lowlight:'Low Light',scoreline:'Scoreline'};
const validAppearanceTheme=theme=>theme==='original'||theme==='lowlight'||theme==='scoreline';
function readAppearance(){
 try{const p=JSON.parse(localStorage.getItem(APPEARANCE_KEY)||'{}')||{};return {theme:validAppearanceTheme(p.theme)?p.theme:'original',layout:p.layout==='list'?'list':'cards'};}
 catch(e){return {theme:'original',layout:'cards'};}
}
let appearance=readAppearance();
function applyAppearance(){
 const root=document.documentElement;
 if(root){root.dataset.theme=appearance.theme;root.dataset.layout=appearance.layout;}
 $('homeThemeName').textContent=themeNames[appearance.theme];
 $('appearanceApplied').textContent='✓ '+themeNames[appearance.theme]+' · '+(appearance.layout==='list'?'List':'Cards')+' applied';
 for(const [id,theme] of [['themeOriginal','original'],['themeLowlight','lowlight'],['themeScoreline','scoreline']])$(id).setAttribute('aria-pressed',String(appearance.theme===theme));
 for(const [id,layout] of [['layoutCards','cards'],['layoutList','list'],['prefCards','cards'],['prefList','list']])$(id).setAttribute('aria-pressed',String(appearance.layout===layout));
 $('players').classList.toggle('listLayout',appearance.layout==='list');
 $('listColumns').hidden=appearance.layout!=='list';
}
function setAppearance(theme,layout){
 const next={theme:validAppearanceTheme(theme)?theme:appearance.theme,layout:['cards','list'].includes(layout)?layout:appearance.layout};
 const changed=next.layout!==appearance.layout;appearance=next;
 try{localStorage.setItem(APPEARANCE_KEY,JSON.stringify(appearance));}catch(e){}
 applyAppearance();
 if(changed&&!$('appShell').hidden)render();
}
for(const [id,theme] of [['themeOriginal','original'],['themeLowlight','lowlight'],['themeScoreline','scoreline']])$(id).onclick=()=>setAppearance(theme,appearance.layout);
for(const [id,layout] of [['layoutCards','cards'],['layoutList','list'],['prefCards','cards'],['prefList','list']])$(id).onclick=()=>setAppearance(appearance.theme,layout);
$('homeAppearanceBtn').onclick=$('appearanceBtn').onclick=()=>{$('scoreMenu').open=false;applyAppearance();$('appearanceDialog').showModal();};
applyAppearance();

function listPlayerMarkup(p,i,t,ended){
 const label=scoreboardPlayerLabel(p);
 const selected=!ended&&p.id===state.selected;
 const nextIndex=(state.players.findIndex(q=>q.id===state.selected)+1)%state.players.length;
 const next=!ended&&!selected&&i===nextIndex;
 const status=selected?'SELECTED':next?'NEXT IN ORDER':'';
 const wins=t.games[p.id]||0,fouls=t.fouls[p.id]||0;
 const score=t.gameBalances[p.id],fee=t.foulBalances[p.id];
 const accessible='Select '+label.primary+(label.secondary?' ('+label.secondary+')':'')+', position '+(i+1)+(status?', '+status.toLowerCase():'')+', score '+signed(score)+', foul fee '+signed(fee);
 return `<button type="button" class="player listPlayer ${selected?'active':''} ${next?'nextInOrder':''}" data-player="${escapeHtml(p.id)}" aria-label="${escapeHtml(ended?accessible.replace('Select ','Final score for '):accessible)}" aria-pressed="${selected}" ${ended?'disabled':''}><div class="listIdentity"><span class="listOrder" aria-hidden="true">${i+1}</span>${scoreboardPhotoMarkup(p,label)}<div class="listName"><span class="pname">${escapeHtml(label.primary)}</span>${label.secondary?`<span class="pRegisteredName">${escapeHtml(label.secondary)}</span>`:''}<span class="listMeta">${wins} win${wins===1?'':'s'}${status?`<span class="listState">${status}</span>`:''}</span></div></div><span class="pvalue ${score>0?'plus':score<0?'minus':''}">${signed(score)}</span><div class="listFoul"><span class="pfoul" title="Separate foul-pool contribution">${signed(fee)}</span><small>${fouls} foul${fouls===1?'':'s'}</small></div></button>`;
}
function render(){
 if(!state.players.some(p=>p.id===state.selected))state.selected=state.players[0].id;
 $('scoreBonusRate').textContent=fmt(state.rates.bonus);$('scoreGameRate').textContent=fmt(state.rates.game);$('scoreFoulRate').textContent=fmt(state.rates.foul);
 const actionHint=state.players.length===2?'1-to-1 payout':'All / Bao';$('bonusActionHint').textContent=actionHint;$('gameActionHint').textContent=actionHint;
 if($('foulDialog').open)updateFoulPreview();if($('orderDialog').open)renderOrderDraft();if($('correctionDialog').open)renderCorrectionPreview();
 const t=totals();if($('statsDialog').open)renderStats(t);if($('settlementDialog').open){if(!tableDraftDirty)syncTableFields();renderSettlement();}const ended=!!state.endedAt,settled=!!state.settledAt, completedGames=state.events.filter(e=>e.kind==='game').length;
 $('gameNo').textContent=String(ended?(state.endedGames??completedGames):gameNo()).padStart(2,'0');
 $('gameNoLabel').textContent=ended?'GAMES':'GAME';
 $('sessionEndedNotice').hidden=!ended;
 $('sessionEndedNotice').classList.toggle('isSettled',settled);
 $('sessionEndedTitle').textContent=settled?'SESSION SETTLED':'SESSION ENDED';
 $('sessionEndReadOnly').textContent=settled?'Payments confirmed':'Pending settlement';
 $('reopenSessionBtn').hidden=!ended||settled;
 $('reopenSessionMenuBtn').hidden=!ended||settled;
 $('endSessionBtn').hidden=ended;
 $('settlementStatusBtn').hidden=!settled;
 $('sessionBillReview').hidden=!state.billNeedsReview||ended;

 $('scorePlayerHeading').textContent=ended?'Final scores':`Who's scoring?`;
 $('scorePlayerGuide').textContent=settled?'Settled':ended?'Pending settlement':'Tap a player';
 $('dockSectionLabel').textContent=ended?'SESSION CLOSED':'SCORING FOR';
 $('sessionEndedCount').textContent=String(state.endedGames??completedGames)+' completed '+((state.endedGames??completedGames)===1?'game':'games');
 $('endSessionBtn').disabled=ended||completedGames===0;
 $('endSessionBtn').textContent=ended?'✓ Session ended':'■ End session';
 $('quickScoringPanel').classList.toggle('sessionLocked',ended);
 $('endedDockMessage').hidden=!ended;
 for(const id of ['gameBtn','bonusBtn','foulBtn','adjustBtn','undoBtn','settingsBtn','orderBtn','resetBtn'])$(id).disabled=ended||(id==='undoBtn'&&!state.events.length);
 $('poolStat').textContent=fmt(t.pool);$('selectedBadge').textContent=ended?`${completedGames} games completed`:name(state.selected);
 $('players').innerHTML=state.players.map((p,i)=>{if(appearance.layout==='list')return listPlayerMarkup(p,i,t,ended);const label=scoreboardPlayerLabel(p);return `<button type="button" class="player ${!ended&&p.id===state.selected?'active':''}" data-player="${escapeHtml(p.id)}" aria-label="Select ${escapeHtml(label.primary)}${label.secondary?' ('+escapeHtml(label.secondary)+')':''}" aria-pressed="${p.id===state.selected}" ${ended?'disabled':''}><div class="phead">${scoreboardPhotoMarkup(p,label)}<span class="indicator">${ended?'FINAL SCORE':p.id===state.selected?'● ACTIVE':'TAP TO SELECT'}</span></div><div class="pname">${escapeHtml(label.primary)}${label.secondary?`<span class="pRegisteredName">${escapeHtml(label.secondary)}</span>`:''}</div><div class="pscores"><span class="pvalue ${t.gameBalances[p.id]>0?'plus':t.gameBalances[p.id]<0?'minus':''}">${signed(t.gameBalances[p.id])}</span><span class="pfoul" title="Separate foul-pool contribution">(${signed(t.foulBalances[p.id])})</span></div><div class="pfoot"><span>★ ${t.games[p.id]} games</span><span>! ${t.fouls[p.id]} fouls</span></div></button>`;}).join('');
 $('players').querySelectorAll('[data-player]').forEach(b=>b.onclick=()=>{state.selected=b.dataset.player;save();render()});
 watchScoreboardPhotos();paintScoreboardPhotos();
 
 const events=state.events.slice().reverse().slice(0,30);
 $('activityCount').textContent=state.events.length+' RESULT'+(state.events.length===1?'':'S');
 $('history').innerHTML=events.length?events.map(e=>{
   let kind=e.kind==='bonus'?'Bonus':e.kind==='game'?'Game win':e.kind==='foul'?foulActionLabel(e):'Adjustment';
   let desc=e.kind==='foul'?escapeHtml(foulDescription(e)):e.kind==='manual'?`From ${escapeHtml(name(e.payers?.[0]))}`:state.players.length===2?`Paid by ${escapeHtml(name(e.payers?.[0]))}`:e.payers?.length===state.players.length-1?'All players':`Bao · ${escapeHtml(name(e.payers?.[0]))}`;
   let amount=valuedEvent(e).amount;
   return `<div class="entry"><div><b>${escapeHtml(name(e.actor))} · ${kind}</b><small>Game ${e.gameNo} · ${new Date(e.time).toLocaleTimeString('en-SG',{hour:'2-digit',minute:'2-digit'})} · ${desc}</small></div><span class="value">${e.kind==='foul'?'−':'+'}${fmt(amount)}</span></div>`;
 }).join(''):'<div class="empty">No results recorded yet.</div>';
 $('players').dataset.count=String(state.players.length);
 $('dockActionTip').textContent=ended?'Final results saved':state.players.length===2?'Game & bonus are one tap':'Choose All or Bao on the next screen';
 const latest=events[0];
 if(latest){
   const label=name(latest.actor);
   const kind=latest.kind==='game'?'Game won':latest.kind==='bonus'?'Bonus scored':latest.kind==='foul'?foulActionLabel(latest):'Adjustment';
   $('activityTickerKind').textContent='LATEST · GAME '+(latest.gameNo||'?');
   $('activityLine').textContent=label+' · '+kind;
   $('activityTickerIcon').textContent=latest.kind==='game'?'★':latest.kind==='bonus'?'✦':latest.kind==='foul'?'!':'↔';
   $('activityPanel').dataset.kind=latest.kind;
 }else{
   $('activityTickerKind').textContent='LATEST RESULT';
   $('activityLine').textContent='No results yet. Ready when you are.';
   $('activityTickerIcon').textContent='↗';
   $('activityPanel').removeAttribute('data-kind');
 }
}
// Player rotation changes only visual/order semantics. Player IDs, results and
// settlements stay attached to the same person. Saved through room transaction.
let orderDraft=[],orderBase=[];
const orderIsStale=()=>orderBase.length>0&&orderBase.join('|')!==state.players.map(p=>p.id).join('|');
function loadLatestOrder(){
 orderBase=state.players.map(p=>p.id);
 orderDraft=orderBase.slice();
 renderOrderDraft();
}
function renderOrderDraft(){
 $('orderList').innerHTML=orderDraft.map((id,index)=>{
  const player=state.players.find(p=>p.id===id);
  return `<div class="orderRow" role="listitem"><span class="orderPosition">${index+1}</span><span class="orderName">${escapeHtml(name(id))}</span><span class="orderButtons"><button type="button" data-order-move="up" data-player-id="${escapeHtml(id)}" aria-label="Move ${escapeHtml(name(id))} up" ${index===0?'disabled':''}>↑</button><button type="button" data-order-move="down" data-player-id="${escapeHtml(id)}" aria-label="Move ${escapeHtml(name(id))} down" ${index===orderDraft.length-1?'disabled':''}>↓</button></span></div>`;
 }).join('');
 $('orderSyncWarning').hidden=!orderIsStale();
 $('saveOrderBtn').disabled=orderIsStale()||orderDraft.join('|')===state.players.map(p=>p.id).join('|');
}
$('orderBtn').onclick=()=>{loadLatestOrder();$('orderDialog').showModal()};
$('orderReloadBtn').onclick=loadLatestOrder;
$('orderList').onclick=e=>{
 const button=e.target.closest('[data-order-move]');if(!button)return;
 const index=orderDraft.indexOf(button.dataset.playerId);
 const dest=index+(button.dataset.orderMove==='up'?-1:1);
 if(index<0||dest<0||dest>=orderDraft.length)return;
 [orderDraft[index],orderDraft[dest]]=[orderDraft[dest],orderDraft[index]];
 renderOrderDraft();
};
$('reverseOrderBtn').onclick=()=>{orderDraft.reverse();renderOrderDraft()};
$('saveOrderBtn').onclick=async()=>{
 const desired=orderDraft.slice();
 const original=orderBase.join('|');
 const current=state.players.map(p=>p.id);
 if(orderIsStale()){
  renderOrderDraft();notify('Another device changed the order. Reload latest order first.');return;
 }
 if(desired.join('|')===current.join('|')){$('orderDialog').close();return}
 const saved=await commit(draft=>{
  const liveOrder=draft.players.map(p=>p.id).join('|');
  // Compare the original order, not revision: scores can be recorded while
  // someone has this dialog open without blocking their order change.
  if(liveOrder!==original)return false;
  const byId=new Map(draft.players.map(p=>[p.id,p]));
  if(desired.length!==byId.size||new Set(desired).size!==desired.length||desired.some(id=>!byId.has(id)))return false;
  draft.players=desired.map(id=>byId.get(id));
 },'Another device changed the player order. Reload latest order and try again.');
 if(saved){$('orderDialog').close();notify('Player order updated for everyone');}
};
let actionKind='bonus',mode='all',baoPlayer=null;
const opponents=()=>state.players.filter(p=>p.id!==state.selected);
const fixedTotal=()=>state.rates[actionKind]*(state.players.length-1);
function payerAllocation(){if(state.players.length===2)return Object.fromEntries(opponents().map(p=>[p.id,state.rates[actionKind]]));if(mode==='all')return Object.fromEntries(opponents().map(p=>[p.id,state.rates[actionKind]]));return baoPlayer?{[baoPlayer]:fixedTotal()}:{};}
function setMode(value){mode=state.players.length===2?'all':value;if(mode==='all')baoPlayer=null;$('allMode').classList.toggle('active',mode==='all');$('baoMode').classList.toggle('active',mode==='bao');$('allMode').setAttribute('aria-pressed',String(mode==='all'));$('baoMode').setAttribute('aria-pressed',String(mode==='bao'));updateTransfer();}
function openTransfer(kind){
 actionKind=kind;baoPlayer=null;
 const oneToOne=state.players.length===2;
 $('transferTitle').textContent=kind==='bonus'?'Record bonus':'Record game win';
 $('transferExplain').textContent=oneToOne?`Two-player payout: ${name(opponents()[0].id)} pays ${name(state.selected)}.`:'Choose All or Bao. Bao is always one player only.';
 $('receiverLabel').textContent=name(state.selected);
 $('totalMath').textContent=oneToOne?`1 opponent · ${cash(state.rates[kind])} per win`:`${fmt(state.rates[kind])} × ${state.players.length-1} others`;
 $('transferTotal').textContent='+'+fmt(fixedTotal());
 $('transferModes').hidden=oneToOne;
 $('payerTiles').hidden=oneToOne;
 setMode('all');$('transferDialog').showModal();
}
function updateTransfer(){const amounts=payerAllocation(),chosen=Object.keys(amounts),oneToOne=state.players.length===2;
 if(!oneToOne){
  $('payerTiles').innerHTML=opponents().map(p=>{let yes=Object.hasOwn(amounts,p.id);return `<button class="payertile ${yes?'active':''}" type="button" data-payer="${escapeHtml(p.id)}" aria-pressed="${yes}"><b>${escapeHtml(name(p.id))}</b><span class="tilevalue">${yes?'−'+fmt(amounts[p.id]):'—'}</span><span class="tilenote">${yes?'✓ SELECTED':'TAP TO CHOOSE'}</span></button>`}).join('');
  $('payerTiles').querySelectorAll('[data-payer]').forEach(b=>b.onclick=()=>{if(mode==='all'){mode='bao';baoPlayer=b.dataset.payer;setMode('bao');}else{baoPlayer=b.dataset.payer;updateTransfer();}});
 }else $('payerTiles').innerHTML='';
 $('transferPreview').textContent=oneToOne?`${name(opponents()[0].id)} pays ${name(state.selected)} ${cash(fixedTotal())}.`:mode==='all'?`Each of the ${opponents().length} other players gets −${fmt(state.rates[actionKind])}.`:(baoPlayer?`${name(baoPlayer)} covers the entire ${fmt(fixedTotal())}.`:'Choose one player for Bao.');
 $('transferBreakdown').innerHTML=chosen.map(id=>`<div class="previewline"><span class="small">${escapeHtml(name(id))}</span><b>−${fmt(amounts[id])}</b></div>`).join('');
 $('transferSubmit').disabled=!chosen.length;$('transferSubmit').textContent=actionKind==='bonus'?'Record bonus':'Record game win';
}
let lastTwoPlayerAction={at:0,kind:null,actor:null};
async function oneTapResult(kind){
 if(state.players.length!==2){openTransfer(kind);return}
 if(activeWrite)return;
 // Guard against an unintentional rapid double-tap on an instant action.
 const actor=state.selected,other=opponents()[0];if(!other)return;
 const now=Date.now();
 if(now-lastTwoPlayerAction.at<750 && kind===lastTwoPlayerAction.kind && actor===lastTwoPlayerAction.actor)return;
 lastTwoPlayerAction={at:now,kind,actor};
 const rate=Number(state.rates[kind]),d=zero();d[actor]+=rate;d[other.id]-=rate;
 const amounts={[other.id]:rate};
 if(await record({kind,actor,total:rate,rate,payers:[other.id],payerAmounts:amounts,deltas:d,poolDelta:0,gameNo:gameNo()}))notify(kind==='game'?'Game win recorded':'Bonus recorded');
 else lastTwoPlayerAction={at:0,kind:null,actor:null};
}
$('allMode').onclick=()=>setMode('all');$('baoMode').onclick=()=>setMode('bao');
$('bonusBtn').onclick=()=>oneTapResult('bonus');$('gameBtn').onclick=()=>oneTapResult('game');
$('transferForm').onsubmit=async e=>{e.preventDefault();const amounts=payerAllocation(),ids=Object.keys(amounts),total=fixedTotal();if(!ids.length){notify('Choose one Bao player');return}const d=zero(),actor=state.selected;d[actor]+=total;ids.forEach(id=>d[id]-=amounts[id]);if(await record({kind:actionKind,actor,total,rate:state.rates[actionKind],payers:ids,payerAmounts:amounts,deltas:d,poolDelta:0,gameNo:gameNo()})){$('transferDialog').close();notify(actionKind==='bonus'?'Bonus recorded':'Game win recorded');}};
let foulMode='normal',foulActor=null,foulRoom=null;
function previousPlayerId(actor,players=state.players){
 const index=players.findIndex(p=>p.id===actor);return index<0?'':players[(index+players.length-1)%players.length]?.id||'';
}
function setFoulMode(mode){
 foulMode=mode==='first'&&state.players.length===2?'all':mode;
 for(const [id,value] of [['foulNormal','normal'],['foulFirst','first'],['foulLater','all']]){
  $(id).classList.toggle('active',foulMode===value);$(id).setAttribute('aria-pressed',String(foulMode===value));
 }
 $('foulQtyWrap').hidden=foulMode!=='normal';$('foulQty').disabled=foulMode!=='normal';
 $('foulRecipientWrap').hidden=foulMode!=='first';$('foulRecipient').disabled=foulMode!=='first';
 updateFoulPreview();
}
$('foulBtn').onclick=()=>{
 foulActor=state.selected;foulRoom=session.code;
 $('foulExplain').textContent=name(foulActor)+' selected';$('foulQty').value='1';
 $('foulFirst').hidden=state.players.length===2;
 $('foulLaterTitle').textContent=state.players.length===2?'Bonus ball foul':'Bonus ball · later shot';
 $('foulLaterNote').textContent=state.players.length===2?'Pay opponent':'Pay every other player';
 $('foulRecipient').innerHTML=state.players.filter(p=>p.id!==foulActor).map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(name(p.id))}</option>`).join('');
 $('foulRecipient').value=previousPlayerId(foulActor);
 setFoulMode('normal');$('foulDialog').showModal();
};
function foulDraft(){
 if(session.code!==foulRoom||state.endedAt||!state.players.some(p=>p.id===foulActor))throw Error('Session changed. Close and reopen.');
 const quantity=foulMode==='normal'?Number($('foulQty').value):1;
 return makeFoulEvent(foulActor,quantity,foulMode,$('foulRecipient').value,state.rates,state.players);
}
function updateFoulPreview(){
 try{
  const event=foulDraft(),v=valuedEvent(event),penalty=bonusFoulAllocation(event,state.rates,state.players);
  $('foulPreview').innerHTML=`<div class="previewline"><span>Foul pool (${event.quantity} foul${event.quantity===1?'':'s'})</span><b>+${cash(v.poolDelta)}</b></div>${
   penalty?Object.entries(penalty.receivers).map(([id,value])=>`<div class="previewline"><span>${penalty.bao?'Bonus Bao':'Bonus'} to ${escapeHtml(name(id))}</span><b>${cash(value)}</b></div>`).join(''):''
  }${penalty?`<div class="previewline foulPenaltyTotal"><strong>Total penalty</strong><b>−${cash(v.amount)}</b></div>`:''}`;
  $('foulSubmit').disabled=false;
 }catch(e){$('foulPreview').textContent=e.message;$('foulSubmit').disabled=true;}
 $('foulSubmit').textContent=foulMode==='normal'?'Record foul':'Record bonus ball foul';
}
$('foulNormal').onclick=()=>setFoulMode('normal');
$('foulFirst').onclick=()=>setFoulMode('first');
$('foulLater').onclick=()=>setFoulMode('all');
$('foulQty').oninput=updateFoulPreview;$('foulRecipient').onchange=updateFoulPreview;
$('foulForm').onsubmit=async e=>{
 e.preventDefault();if(activeWrite)return;
 let event;try{event=foulDraft();}catch(err){notify(err.message);return;}
 $('foulSubmit').disabled=true;
 try{if(await record(event)){$('foulDialog').close();notify(event.bonusFoul?'Bonus ball foul recorded':'Foul recorded');}}
 finally{if($('foulDialog').open)updateFoulPreview();}
};
function describeUndoEvent(e){
 const who=name(e.actor),amount=valuedEvent(e).amount;
 if(e.kind==='foul'){
  const quantity=Number(e.quantity)||1;
  return e.bonusFoul?`${who} · ${foulActionLabel(e)} (${foulDescription(e)}; total ${cash(amount)}).`:`${who} · ${quantity} foul${quantity===1?'':'s'} (${cash(amount)} to the foul pool).`;
 }
 if(e.kind==='manual'){
  const from=e.payers?.[0];
  return `Adjustment: ${name(from)} → ${who}, ${cash(amount)}${e.reason?' · '+e.reason:''}.`;
 }
 if(e.kind==='bonus'||e.kind==='game'){
  const all=e.payers?.length===state.players.length-1;
  const mode=state.players.length===2?`Paid by ${name(e.payers?.[0])}`:all?'All':`Bao · ${name(e.payers?.[0])}`;
  return `${who} · ${e.kind==='bonus'?'Bonus':'Game win'} (${mode}, ${cash(amount)}).`;
 }
 return `Last recorded result for ${who}.`;
}
$('undoBtn').onclick=()=>{
 if(!state.events.length)return;
 const index=state.events.length-1,last=state.events[index];
 const expected=eventIdentity(last,index),snapshot=stableEventSnapshot(last),revision=state.revision,roomCode=session.code;
 confirmAction('Undo last result?',`${describeUndoEvent(last)} This removes the result for everyone and recalculates the scores and foul pool.`,async()=>{
  // In a shared room another player might have added an event while this popup was open.
  // Never silently undo a different event from the one shown in the confirmation.
  if(session.code!==roomCode){notify('Room changed. Undo cancelled.');return;}
  if(await commit(draft=>{
   const i=draft.events.length-1;
   if(i<0||draft.revision!==revision||eventIdentity(draft.events[i],i)!==expected||stableEventSnapshot(draft.events[i])!==snapshot)return false;
   draft.events.pop();
  }))notify('Last result undone');
 },'Undo result');
};
$('adjustBtn').onclick=()=>{$('manualFrom').innerHTML=$('manualTo').innerHTML=state.players.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(name(p.id))}</option>`).join('');$('manualTo').value=state.selected;$('manualFrom').value=opponents()[0].id;$('manualAmount').value='5';$('manualReason').value='';$('manualDialog').showModal()};
$('manualForm').onsubmit=async e=>{e.preventDefault();const actor=$('manualTo').value,from=$('manualFrom').value,amount=Number($('manualAmount').value);if(from===actor){notify('Choose different players');return}if(!validInt(amount,1,10000)){notify('Whole numbers only');return}const d=zero();d[actor]+=amount;d[from]-=amount;if(await record({kind:'manual',actor,payers:[from],amount,deltas:d,poolDelta:0,gameNo:gameNo(),reason:$('manualReason').value.trim()})){$('manualDialog').close();notify('Adjustment recorded')}};
// Historical result correction: edit one result without inserting/removing
// a game or changing its type, event ID, original time, writer or game number.
const correctableKinds=['game','bonus','foul','manual'];
let correctionDraft=null;
function correctionPayload(old,draft,input){
 if(!old||!correctableKinds.includes(old.kind))throw Error('Unsupported result type');
 const ids=draft.players.map(p=>p.id),actor=input.actor;
 if(!ids.includes(actor))throw Error('Choose a valid player.');
 const others=ids.filter(id=>id!==actor),deltas=Object.fromEntries(ids.map(id=>[id,0]));
 const next={...old,actor,calculationVersion:2,payers:[],deltas,poolDelta:0};
 for(const k of ['total','amount','quantity','rate','payerAmounts','reason','bonusFoul','bonusRecipient','bonusRate'])delete next[k];
 if(old.kind==='foul'){
  const type=input.foulMode||old.bonusFoul||'normal',recipient=input.recipient||old.bonusRecipient;
  const quantity=type==='normal'?Number(input.quantity):1;
  Object.assign(next,makeFoulEvent(actor,quantity,type,recipient,draft.rates,draft.players));
 }else if(old.kind==='manual'){
  const payer=input.payer,amount=Number(input.amount);
  if(!others.includes(payer))throw Error('Choose different payer and recipient.');
  if(!validInt(amount,1,10000))throw Error('Enter a whole-number amount from 1 to 10000.');
  deltas[actor]=amount;deltas[payer]=-amount;Object.assign(next,{payers:[payer],amount,reason:String(input.reason||'').trim().slice(0,70)});
 }else{
  const rate=Number(draft.rates[old.kind]);if(!validInt(rate))throw Error('Invalid session scoring rate.');
  const total=rate*others.length,bao=ids.length>2&&input.mode==='bao';
  if(bao&&!others.includes(input.payer))throw Error('Choose a valid Bao payer.');
  const payers=bao?[input.payer]:others,payerAmounts=Object.fromEntries(payers.map(id=>[id,bao?total:rate]));
  deltas[actor]=total;for(const id of payers)deltas[id]=-payerAmounts[id];
  Object.assign(next,{rate,total,payers,payerAmounts});
 }
 return next;
}
function correctionSummary(e,rates=state.rates,players=state.players){
 const person=id=>registeredPlayerName(players.find(p=>p.id===id));
 const v=valuedEvent(e,rates,players);
 if(e.kind==='foul')return `${person(e.actor)} · ${foulActionLabel(e)} · ${foulDescription(e,rates,players)}`;
 if(e.kind==='manual')return `${person(e.payers?.[0])} → ${person(e.actor)} · Adjustment ${cash(v.amount)}${e.reason?' · '+e.reason:''}`;
 const payer=e.payers?.length===1?person(e.payers[0]):'All opponents';
 return `${person(e.actor)} · ${e.kind==='game'?'Game win':'Bonus'} · ${players.length>2&&e.payers?.length===1?'Bao: ':''}${payer} · ${cash(v.amount)}`;
}
function correctionSignature(e,draft){
 const v=valuedEvent(e,draft.rates,draft.players);
 return JSON.stringify([e.kind,e.actor,(Array.isArray(e.payers)?e.payers:[]).slice().sort(),e.kind==='foul'?Number(e.quantity)||0:0,Number(v.amount)||0,String(e.reason||''),e.bonusFoul||'',e.bonusRecipient||'',draft.players.map(p=>[p.id,Number(v.deltas?.[p.id])||0]).sort((a,b)=>a[0].localeCompare(b[0]))]);
}
function stableEventSnapshot(value){
 const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
 return JSON.stringify(canonical(value));
}
function applyCorrectionDraft(draft,expected,input,at=Date.now(),uid=''){
 if(draft.settledAt||draft.revision!==expected.revision)return false;
 const old=draft.events[expected.index];
 if(!old||stableEventSnapshot(old)!==expected.snapshot)return false;
 const next=correctionPayload(old,draft,input);
 if(correctionSignature(old,draft)===correctionSignature(next,draft))return false;
 const list=Array.isArray(old.correctionHistory)?old.correctionHistory.slice():Object.values(old.correctionHistory||{});
 const before={};for(const k of ['kind','actor','quantity','rate','total','amount','payers','payerAmounts','deltas','poolDelta','reason','bonusFoul','bonusRecipient','bonusRate','correctedAt','correctedBy'])if(old[k]!==undefined)before[k]=old[k];
 list.push({at,by:uid,before});
 next.correctedAt=at;next.correctedBy=uid;next.correctionHistory=list;
 draft.events[expected.index]=next;
 return true;
}
function correctionInputs(){return {actor:$('correctionActor').value,payer:$('correctionPayer').value,mode:$('correctionMode').value,quantity:$('correctionQty').value,foulMode:$('correctionFoulMode').value,recipient:$('correctionFoulRecipient').value,amount:$('correctionAmount').value,reason:$('correctionReason').value};}
function populateCorrectionFoulRecipients(preferred){
 const actor=$('correctionActor').value,others=state.players.filter(p=>p.id!==actor);
 $('correctionFoulRecipient').innerHTML=others.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(name(p.id))}</option>`).join('');
 $('correctionFoulRecipient').value=others.some(p=>p.id===preferred)?preferred:previousPlayerId(actor);
}
function populateCorrectionPayers(preferred){
 const actor=$('correctionActor').value,ids=state.players.filter(p=>p.id!==actor);
 $('correctionPayer').innerHTML=ids.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(name(p.id))}</option>`).join('');
 $('correctionPayer').value=ids.some(p=>p.id===preferred)?preferred:ids[0]?.id||'';
}
function renderCorrectionPreview(){
 if(!$('correctionDialog').open||!correctionDraft)return;
 const d=correctionDraft,old=d.event;
 $('correctionModeWrap').hidden=!(old.kind==='game'||old.kind==='bonus')||state.players.length===2;
 $('correctionPayerWrap').hidden=old.kind==='foul'||((old.kind==='game'||old.kind==='bonus')&&(state.players.length===2||$('correctionMode').value!=='bao'));
 const foul=old.kind==='foul',normalFoul=$('correctionFoulMode').value==='normal';
 $('correctionFoulModeWrap').hidden=!foul;
 $('correctionFoulRecipientWrap').hidden=!foul||$('correctionFoulMode').value!=='first';
 $('correctionQtyWrap').hidden=!foul||!normalFoul;
 $('correctionManualWrap').hidden=old.kind!=='manual';
 $('correctionQty').disabled=!foul||!normalFoul;$('correctionAmount').disabled=old.kind!=='manual';$('correctionReason').disabled=old.kind!=='manual';
 const error=$('correctionError'),btn=$('correctionSubmit');error.hidden=true;btn.disabled=false;
 if(session.code!==d.code||state.revision!==d.revision||state.settledAt){
  error.textContent='This session changed or was settled. Close and reopen the result before editing.';error.hidden=false;btn.disabled=true;return;
 }
 try{
  const next=correctionPayload(old,state,correctionInputs());
  $('correctionPreview').textContent=correctionSummary(next);
  btn.disabled=correctionSignature(old,state)===correctionSignature(next,state);
 }catch(e){error.textContent=e.message;error.hidden=false;btn.disabled=true;$('correctionPreview').textContent='Check the fields above.';}
}
function openCorrection(index){
 if(state.settledAt){notify('Undo settlement status before editing history.');return;}
 const old=state.events[index];if(!old||!correctableKinds.includes(old.kind))return;
 correctionDraft={code:session.code,revision:state.revision,index,snapshot:stableEventSnapshot(old),event:JSON.parse(JSON.stringify(old))};
 $('correctionTitle').textContent='Edit '+(old.kind==='game'?'game win':old.kind==='bonus'?'bonus':old.kind==='foul'?'foul':'adjustment');
 $('correctionOriginal').textContent=correctionSummary(old);
 $('correctionGameLabel').textContent='Game '+(old.gameNo||'?')+(old.correctedAt?' · Previously corrected':'');
 $('correctionActorLabel').textContent=old.kind==='manual'?'Recipient':old.kind==='foul'?'Player who fouled':'Winner / recipient';
 $('correctionPayerLabel').textContent=old.kind==='manual'?'Payer':'Bao payer';
 $('correctionActor').innerHTML=state.players.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(name(p.id))}</option>`).join('');
 $('correctionActor').value=state.players.some(p=>p.id===old.actor)?old.actor:state.players[0].id;
 $('correctionMode').value=state.players.length>2&&Array.isArray(old.payers)&&old.payers.length===1?'bao':'all';
 populateCorrectionPayers(old.payers?.[0]);
 $('correctionFoulMode').value=old.bonusFoul||'normal';populateCorrectionFoulRecipients(old.bonusRecipient);
 $('correctionQty').value=String(Number(old.quantity)||1);
 $('correctionAmount').value=String(Number(valuedEvent(old).amount)||1);
 $('correctionReason').value=String(old.reason||'');
 const prior=Array.isArray(old.correctionHistory)?old.correctionHistory:Object.values(old.correctionHistory||{});
 $('correctionAudit').innerHTML=prior.length?prior.slice().reverse().map(a=>{
  const date=Number(a.at)>0?new Date(Number(a.at)).toLocaleString('en-SG',{dateStyle:'short',timeStyle:'short'}):'Previous correction';
  return `<div><b>${escapeHtml(date)}</b><small>Before (current rates): ${escapeHtml(correctionSummary(a.before||old))}</small></div>`;
 }).join(''):'';
 $('correctionAuditSection').hidden=!prior.length;
 $('correctionDialog').showModal();renderCorrectionPreview();
}
$('roundStats').onclick=e=>{const btn=e.target.closest('[data-edit-event]');if(btn)openCorrection(Number(btn.dataset.editEvent));};
$('correctionActor').onchange=()=>{populateCorrectionPayers($('correctionPayer').value);populateCorrectionFoulRecipients($('correctionFoulRecipient').value);renderCorrectionPreview();};
for(const id of ['correctionMode','correctionPayer','correctionQty','correctionAmount','correctionReason','correctionFoulMode','correctionFoulRecipient']){$(id).oninput=renderCorrectionPreview;$(id).onchange=renderCorrectionPreview;}
$('correctionForm').onsubmit=e=>{
 e.preventDefault();if(!correctionDraft||$('correctionSubmit').disabled)return;
 const expected={...correctionDraft},input=correctionInputs();
 let next;try{next=correctionPayload(expected.event,state,input);}catch(err){notify(err.message);return;}
 confirmAction('Save historical correction?',`${correctionSummary(expected.event)} → ${correctionSummary(next)}. Original action type, game number and timestamp are preserved; all scores and statistics recalculate. Continue?`,async()=>{
  if(session.code!==expected.code){notify('Room changed. Edit cancelled.');return;}
  if(await commit(d=>applyCorrectionDraft(d,expected,input,Date.now(),session.uid||''),'Session changed or is settled. Reopen the result and try again.',{allowEnded:true})){
   if($('correctionDialog').open)$('correctionDialog').close();notify('Historical result corrected');
  }
 },'Save correction');
};
function buildNames(count){$('nameFields').innerHTML=Array.from({length:count},(_,i)=>`<label class="field" for="player_${i}">Player ${i+1}</label><input id="player_${i}" maxlength="28" required value="${escapeHtml(state.players[i]?name(state.players[i].id):defaultNames[i])}">`).join('')}
$('settingsBtn').onclick=()=>{$('playerCount').value=state.players.length;$('bonusRate').value=state.rates.bonus;$('gameRate').value=state.rates.game;$('foulRate').value=state.rates.foul;buildNames(state.players.length);$('settingsDialog').showModal()};$('playerCount').onchange=()=>buildNames(Number($('playerCount').value));
function confirmAction(title,body,callback,label='Confirm'){$('confirmTitle').textContent=title;$('confirmText').textContent=body;$('confirmYes').textContent=label;$('confirmYes').classList.toggle('undoConfirm',label==='Undo result');$('confirmDialog').showModal();$('confirmYes').onclick=()=>{$('confirmDialog').close();callback()};}
$('settingsForm').onsubmit=async e=>{e.preventDefault();const count=Number($('playerCount').value),rates={bonus:Number($('bonusRate').value),game:Number($('gameRate').value),foul:Number($('foulRate').value)};if(Object.values(rates).some(v=>!validInt(v))){notify('Use whole-number rates');return}const names=Array.from({length:count},(_,i)=>$('player_'+i).value.trim());if(names.some(x=>!x)||new Set(names.map(x=>x.toLowerCase())).size!==count){notify('Enter distinct player names');return}
 const apply=async()=>{if(await commit(draft=>{const old=draft.players;draft.players=names.map((name,i)=>({id:old[i]?.id||'p'+(i+1),name,...(old[i]?.profileId?{profileId:old[i].profileId}:{})}));if(Object.keys(rates).some(k=>rates[k]!==draft.rates[k])&&draft.events.length&&!draft.rateBackup){draft.rateBackup={rates:{...draft.rates},events:JSON.parse(JSON.stringify(draft.events)),savedAt:new Date().toISOString()};}draft.rates=rates;if(count!==old.length){draft.events=[];draft.tableSettlement=null;draft.billNeedsReview=false;}})){$('settingsDialog').close();notify('Session updated')}};
 if(count!==state.players.length&&state.events.length)confirmAction('Change players?',`Changing the count clears all previous results, fouls and pool totals.`,apply);
 else if(state.events.length&&Object.keys(rates).some(k=>rates[k]!==state.rates[k])){
  const changed=Object.keys(rates).filter(k=>rates[k]!==state.rates[k]).map(k=>`${k}: $${state.rates[k]} → $${rates[k]}`).join(' · ');
  const affected=state.events.filter(e=>['bonus','game','foul'].includes(e.kind)&&(rates[e.kind]!==state.rates[e.kind]||(e.bonusFoul&&rates.bonus!==state.rates.bonus)));
  const legacy=affected.filter(e=>!valuedEvent(e).recalculated).length;
  confirmAction('Recalculate entire session?',`${changed}. Revalue ${affected.length-legacy} past scoring events, including earlier games. ${legacy?legacy+' legacy event(s) lack details and will retain their original value. ':''}Manual adjustments remain fixed.`,apply);
 }else apply();};
$('endSessionBtn').onclick=()=>{
 const total=state.events.filter(e=>e.kind==='game').length;
 if(state.endedAt){notify('Session already ended');return;}
 if(total<1){notify('Finish a game before ending this session');return;}
 const last=state.events[state.events.length-1];
 if(last?.kind!=='game'){notify('There are results after the last game win. Finish the current game first.');return;}
 const expectedRevision=state.revision,code=session.code;
 confirmAction('End this session?',`You have finished ${total} game${total===1?'':'s'}. End the session now? Everyone will see the completed scoreboard. No Game ${total+1} will start, and Game, Bonus, Foul, Undo, Settings and Player Order will be locked. Stats, history and table settlement remain available.`,async()=>{
  if(session.code!==code){notify('Room changed. End cancelled.');return;}
  const doneAt=Date.now();
  if(await commit(draft=>{
   if(draft.revision!==expectedRevision||draft.endedAt)return false;
   const games=draft.events.filter(e=>e.kind==='game').length;
   if(!games||draft.events[draft.events.length-1]?.kind!=='game'||games!==total)return false;
   draft.endedAt=doneAt;draft.endedBy=session.uid||'';draft.endedGames=games;
  },'Session changed while confirmation was open. Check the latest score and try again.')){
   notify(`Session ended · ${total} games completed`);
  }
 },'End session');
};
// Reopen is only permitted before settlement is confirmed. Any participant
// connected to the room can act, like the existing end-session functionality.
function reopenRoomDraft(draft,expectedRevision,expectedEndedAt){
 if(draft.revision!==expectedRevision||draft.endedAt!==expectedEndedAt||!draft.endedAt||draft.settledAt)return false;
 draft.endedAt=null;draft.endedBy='';draft.endedGames=null;
 draft.settledAt=null;draft.settledBy='';
 draft.billNeedsReview=!!draft.tableSettlement;
 return true;
}
function reopenSession(){
 if(!state.endedAt||state.settledAt){notify('Undo settlement status first if already settled.');return;}
 const code=session.code,revision=state.revision,endedAt=state.endedAt,next=gameNo();
 confirmAction('Reopen session?',`Resume at Game ${next}? All results stay as recorded.${state.tableSettlement?' The saved table bill stays, but must be reviewed before marking settled.':''}`,async()=>{
  if(session.code!==code){notify('Room changed. Reopen cancelled.');return;}
  if(await commit(draft=>reopenRoomDraft(draft,revision,endedAt),'Session changed. Refresh and try again.',{allowEnded:true})){notify(`Session reopened · Game ${next}`);}
 },'Reopen session');
}
$('reopenSessionBtn').onclick=reopenSession;
$('reopenSessionMenuBtn').onclick=reopenSession;
$('settlementStatusBtn').onclick=()=>showSettlement();
function settleRoomDraft(draft,expectedRevision,bill,now=Date.now(),uid=''){
 if(draft.revision!==expectedRevision||!draft.endedAt||draft.settledAt||draft.billNeedsReview||!draft.tableSettlement||!sameBill(draft.tableSettlement,bill))return false;
 draft.settledAt=Math.max(now,draft.endedAt);draft.settledBy=uid;return true;
}
function unsettleRoomDraft(draft,expectedRevision,expectedSettledAt){
 if(draft.revision!==expectedRevision||!draft.endedAt||!draft.settledAt||draft.settledAt!==expectedSettledAt)return false;
 draft.settledAt=null;draft.settledBy='';return true;
}
$('resetBtn').onclick=()=>confirmAction('Reset session?',`Erase all ${state.events.length} results, scores and foul counts?`,async()=>{if(await commit(draft=>{draft.events=[];draft.tableSettlement=null;draft.billNeedsReview=false;}))notify('Session reset')});
for(const btn of document.querySelectorAll('[data-step-target]'))btn.onclick=()=>{const el=$(btn.dataset.stepTarget),min=Number(el.min||0),max=Number(el.max||10000);let v=Number(el.value);if(!Number.isFinite(v))v=min;el.value=String(Math.max(min,Math.min(max,Math.round(v)+Number(btn.dataset.step))));el.dispatchEvent(new Event('input',{bubbles:true}))};
// Table-fee settlement: store the bill and upfront payer in Firebase, never as
// scoring events. Monetary math uses integer cents to split odd totals fairly.
const moneyCents=n=>{
 const abs=Math.abs(n),whole=Math.floor(abs/100).toLocaleString('en-SG'),cents=abs%100;
 return (n<0?'−':'')+'$'+whole+(cents?'.'+String(cents).padStart(2,'0'):'');
};
const signedCents=n=>(n>0?'+':'')+moneyCents(n);
function parseMoneyCents(value){
 const raw=String(value??'').trim();
 if(!/^\d+(?:\.\d{1,2})?$/.test(raw))return null;
 const [whole,cent='']=raw.split('.');
 const n=Number(whole)*100+Number(cent.padEnd(2,'0'));
 return Number.isSafeInteger(n)&&n>=0&&n<=100000000?n:null;
}
function fieldBill(){
 const costCents=parseMoneyCents($('tableCost').value),payerId=$('tablePayer').value;
 return costCents!==null&&state.players.some(p=>p.id===payerId)?{costCents,payerId}:null;
}
function sameBill(a,b){return (!a&&!b)||!!(a&&b&&a.costCents===b.costCents&&a.payerId===b.payerId);}
let tableDraftDirty=false;
function syncTableFields(){
 const bill=state.tableSettlement;
 $('tablePayer').innerHTML=state.players.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(name(p.id))}</option>`).join('');
 $('tablePayer').value=bill?.payerId||state.players[0].id;
 $('tableCost').value=bill?String(Math.floor(bill.costCents/100))+(bill.costCents%100?'.'+String(bill.costCents%100).padStart(2,'0'):''):'';
}
// Integer-cent, largest-remainder allocation. Stable player IDs break ties,
// so card reorder cannot alter who owes an odd cent.
function allocateCents(total,weights){
 const ids=stableFinancialOrder().map(p=>p.id);
 const result=Object.fromEntries(ids.map(id=>[id,0]));
 if(!total||!ids.length)return result;
 const valid=ids.map(id=>Math.max(0,Number(weights[id])||0));
 const totalWeight=valid.reduce((n,w)=>n+w,0);
 const denom=totalWeight||ids.length;
 const raw=valid.map((w,i)=>total*(totalWeight?w:1)/denom);
 let used=0;
 const ranks=raw.map((n,i)=>({id:ids[i],i,frac:n-Math.floor(n)}));
 for(const [i,id] of ids.entries()){result[id]=Math.floor(raw[i]);used+=result[id];}
 ranks.sort((a,b)=>b.frac-a.frac||a.i-b.i);
 for(let i=0;i<total-used;i++)result[ranks[i].id]++;
 return result;
}
function tableLedger(t,bill){
 const ids=stableFinancialOrder().map(p=>p.id);
 const zero=()=>Object.fromEntries(ids.map(id=>[id,0]));
 const game=Object.fromEntries(state.players.map(p=>[p.id,Math.round(t.gameBalances[p.id]*100)]));
 const foul=Object.fromEntries(state.players.map(p=>[p.id,Math.max(0,Math.round(-t.foulBalances[p.id]*100))]));
 const pool=state.players.reduce((sum,p)=>sum+foul[p.id],0);
 const configured=!!bill,overPool=configured&&pool>bill.costCents;
 const surplus=overPool?pool-bill.costCents:0;
 const remaining=configured?Math.max(0,bill.costCents-pool):null;
 // Oversubscribed foul pool: everyone covers a proportional part of the
 // *actual* table bill. Any excess remains with its original contributor.
 // Even if an old room has the retired redistribution setting, ignore it.
 const share=overPool?allocateCents(bill.costCents,foul):allocateCents(remaining??0,Object.fromEntries(ids.map(id=>[id,1])));
 const excess=zero(),foulCharged=zero(),final=Object.fromEntries(ids.map(id=>[id,game[id]]));
 if(configured){
  for(const id of ids){
   foulCharged[id]=overPool?share[id]:foul[id];
   excess[id]=overPool?foul[id]-share[id]:0;
   final[id]=game[id]-foulCharged[id]-(overPool?0:share[id])+(id===bill.payerId?bill.costCents:0);
  }
 }
 const transfers=netTransfers(final);
 return {configured,overPool,bill,pool,surplus,remaining,game,foul,share,foulCharged,excess,final,transfers};
}
function settlementBreakdown(t,ledger){
 if(!ledger.configured)return '<div class="empty">Enter the total table bill and select who paid first. Until then, game settlements and foul contributions remain separate.</div>';
 return `<div class="breakdownList">${state.players.map(p=>{
  const id=p.id,isPayer=id===ledger.bill.payerId;
  const costs=ledger.overPool?
    `<span>Recorded fouls <b>${moneyCents(ledger.foul[id])}</b></span>`+
    `<span>Table by foul % <b>−${moneyCents(ledger.share[id])}</b></span>`+
    `<span>Surplus returned / not collected <b>+${moneyCents(ledger.excess[id])}</b></span>`:
    `<span>Fouls <b>−${moneyCents(ledger.foul[id])}</b></span><span>Table share <b>−${moneyCents(ledger.share[id])}</b></span>`;
  return `<div class="breakdownCard"><div class="breakdownTitle"><b>${escapeHtml(name(p.id))}${isPayer?' <span class="payerBadge">PAID TABLE</span>':''}</b><strong class="${ledger.final[id]>0?'plus':ledger.final[id]<0?'minus':''}">${signedCents(ledger.final[id])}</strong></div><div class="breakdownParts"><span>Game / bonus <b>${signedCents(ledger.game[id])}</b></span>${costs}${isPayer?`<span>Paid upfront <b>+${moneyCents(ledger.bill.costCents)}</b></span>`:''}</div></div>`;
 }).join('')}</div>`;
}
function settlementTransferLines(ledger){
 const lines=ledger.transfers;
 return lines.length?lines.map(x=>{
  let breakdown='Net of game / bonus and table fees';
  if(ledger.configured&&!ledger.overPool&&x.to===ledger.bill.payerId&&ledger.game[x.from]<=0){
   // When all payments are to the upfront payer, show the individual components.
   // Other netting configurations are explained by the player ledger below.
   const allToPayer=lines.every(v=>v.to===ledger.bill.payerId);
   if(allToPayer)breakdown=`Game/bonus ${moneyCents(-ledger.game[x.from])} + Fouls ${moneyCents(ledger.foul[x.from])} + Share ${moneyCents(ledger.share[x.from])}`;
  }
  return `<div class="settlerow"><div><b>${escapeHtml(name(x.from))}</b><span class="arrow">→</span><b>${escapeHtml(name(x.to))}</b><small>${escapeHtml(breakdown)}</small></div><strong>${moneyCents(x.amount)}</strong></div>`;
 }).join(''):'<div class="empty">No transfers needed.</div>';
}
function settlementComponents(ledger,transfer){
 // Per-person line item only works when all netted transfers go to the
 // table payer, and a player's game/bonus balance is not positive.
 if(!ledger.configured||ledger.overPool||transfer.to!==ledger.bill.payerId||ledger.game[transfer.from]>0||
    !ledger.transfers.every(x=>x.to===ledger.bill.payerId))return null;
 return `Game / bonus ${moneyCents(-ledger.game[transfer.from])} + Fouls ${moneyCents(ledger.foul[transfer.from])} + Table share ${moneyCents(ledger.share[transfer.from])}`;
}
function balanceWords(cents){return cents>0?`Receives ${moneyCents(cents)}`:cents<0?`Pays ${moneyCents(-cents)}`:'Settled ($0)';}
function settlementSummary(){
 const t=totals(),ledger=tableLedger(t,state.tableSettlement),lines=[
  state.settledAt?'🎱 NUMBER BALL — PAYMENT RECORD (MARKED SETTLED)':'🎱 NUMBER BALL — SETTLEMENT',
  `Room ${session.code||'—'} · ${gameNo()-1} completed ${gameNo()-1===1?'game':'games'}`,
  '',
  state.settledAt?'💸 RECORDED PAYMENT BREAKDOWN':'💸 WHO PAYS WHOM'
 ];
 if(ledger.transfers.length){
  for(const x of ledger.transfers){
   lines.push(`${name(x.from)} → ${name(x.to)}: ${moneyCents(x.amount)}`);
   const parts=settlementComponents(ledger,x);
   if(parts)lines.push(`  ${parts}`);
  }
 }else lines.push('No transfers required.');
 lines.push('');
 if(ledger.configured){
  lines.push('🧾 TABLE BILL',
   `Paid upfront: ${name(ledger.bill.payerId)} (${moneyCents(ledger.bill.costCents)})`,
   `Foul pool: ${moneyCents(ledger.pool)}`);
  if(ledger.overPool){
   lines.push(`Recorded foul surplus: ${moneyCents(ledger.surplus)}`,
    'Method: Table bill prorated by foul percentage; individual surplus returned / not collected.');
   for(const p of state.players)lines.push(`${name(p.id)}: ${moneyCents(ledger.foul[p.id])} fouls → ${moneyCents(ledger.share[p.id])} table cost · ${moneyCents(ledger.excess[p.id])} returned / not collected`);
  }else lines.push(`Remaining after fouls: ${moneyCents(ledger.remaining)}`,
   `Shared across ${state.players.length} players${new Set(Object.values(ledger.share)).size===1?`: ${moneyCents(ledger.share[state.players[0].id])} each`:' (rounded to the cent)'}`);
 }else lines.push('🧾 TABLE BILL','Not entered. Payments above are game/bonus only; fouls are separate.');
 lines.push('','👥 PLAYER BALANCES');
 for(const p of state.players)lines.push(`${name(p.id)}: ${balanceWords(ledger.final[p.id])}`);
 lines.push('','🎯 FOULS',...state.players.map(p=>`${name(p.id)}: ${t.fouls[p.id]} ${t.fouls[p.id]===1?'foul':'fouls'} = ${moneyCents(ledger.foul[p.id])}`),
  '',`Rates · Game ${cash(state.rates.game)} · Bonus ${cash(state.rates.bonus)} · Foul ${cash(state.rates.foul)}`,
  `Status: ${state.settledAt?'SETTLED':state.endedAt?'ENDED · PENDING SETTLEMENT':'LIVE · PREVIEW'}`,'All amounts in SGD.');
 return lines.join('\n');
}
function renderSettlement(){
 if(!$('settlementDialog').open)return;
 const t=totals(),raw=$('tableCost').value.trim();
 const draft=fieldBill(),bill=draft,stored=state.tableSettlement;
 tableDraftDirty=!!raw?!sameBill(draft,stored):!!stored;
 const invalid=!!raw&&!draft;
 const ledger=tableLedger(t,bill),status=$('tableSaveState');
 const settled=!!state.settledAt,ended=!!state.endedAt;
 $('tableCost').disabled=settled;$('tablePayer').disabled=settled;
 $('tableSaveBtn').disabled=settled||invalid||!raw||(!tableDraftDirty&&!state.billNeedsReview);
 $('tableSaveBtn').textContent=state.billNeedsReview&&!tableDraftDirty?'Confirm table bill':'Save table bill';
 $('tableClearBtn').disabled=settled||!stored;
 $('settleTransfersHeading').textContent=settled?'Recorded payment breakdown':'Who pays whom';$('copyBtn').textContent=settled?'Copy payment record':'Copy message';
 $('settlementStateTitle').textContent=settled?'Settled':ended?'Ended · pending settlement':'Live · not ended';
 $('settlementStateDetail').textContent=settled?'Payments marked complete. Undo this status to correct or reopen.':!ended?'End the session before marking payments complete.':state.billNeedsReview?'Review and confirm the saved table bill first.':!stored?'Save the table bill (enter 0 when no fee applies).':'When everyone has paid, mark the session settled.';
 $('markSettledBtn').hidden=settled;
 $('markSettledBtn').disabled=!ended||!stored||state.billNeedsReview||tableDraftDirty||invalid;
 $('undoSettledBtn').hidden=!settled;

 $('copyBtn').disabled=tableDraftDirty||invalid||state.billNeedsReview;
 $('exportBtn').disabled=tableDraftDirty||invalid||state.billNeedsReview;
 $('exportCsvBtn').disabled=tableDraftDirty||invalid||state.billNeedsReview;
 status.textContent=settled?'● Payments confirmed · bill locked':state.billNeedsReview&&!tableDraftDirty?'Table bill needs review · confirm before settling':invalid?'Enter a valid table bill (up to $1,000,000, two decimal places).':tableDraftDirty?'Preview only · Save table bill to sync and export':stored?'● Table bill saved · Synced':'Enter the bill to include table fees in settlement';
 status.classList.toggle('dirty',tableDraftDirty||invalid||state.billNeedsReview);
 $('settleMovement').textContent=moneyCents(netTransfers(Object.fromEntries(state.players.map(p=>[p.id,Math.round(t.gameBalances[p.id]*100)]))).reduce((s,x)=>s+x.amount,0));
 $('settlePool').textContent=moneyCents(ledger.pool);
 $('settleBill').textContent=ledger.configured?moneyCents(bill.costCents):'—';
 $('surplusRuleNotice').hidden=!ledger.overPool;
 $('settleSplit').textContent=ledger.overPool?moneyCents(ledger.surplus):ledger.configured?moneyCents(ledger.remaining):'—';
 $('settleSplitLabel').textContent=ledger.overPool?'Foul surplus':ledger.configured?`Split across ${state.players.length} players`:'Remaining after fouls';
 $('settleLines').innerHTML=settlementTransferLines(ledger);
 $('settleBreakdown').innerHTML=settlementBreakdown(t,ledger);
 $('settleFouls').innerHTML=state.players.map(p=>`<div class="settlerow"><div><b>${escapeHtml(name(p.id))}</b><small>${t.fouls[p.id]} foul${t.fouls[p.id]===1?'':'s'}${ledger.overPool?` · table ${moneyCents(ledger.share[p.id])} · excess ${moneyCents(ledger.excess[p.id])}`:''}</small></div><strong>${moneyCents(ledger.foul[p.id])}</strong></div>`).join('')+`<div class="settlerow"><b>Recorded foul pool</b><strong>${moneyCents(ledger.pool)}</strong></div>`;
 $('settleNotice').textContent=!ledger.configured?'Game balances are settled separately until a table bill is entered. Foul pool is reserved for the table.':ledger.overPool?'Table bill is allocated by foul percentage. Each player receives their own surplus back (or does not pay it if not yet collected). No surplus goes to other players.':'The table payer receives the full bill as a credit. Every player—including that payer—covers their own fouls plus an equal share of the remainder. Game / bonus balances are then netted.';
}
function showSettlement(){syncTableFields();$('settlementDialog').showModal();renderSettlement();}
$('settlementBtn').onclick=showSettlement;
$('tableCost').addEventListener('input',renderSettlement);
$('tablePayer').addEventListener('change',renderSettlement);
$('tableSaveBtn').onclick=async()=>{
 if(state.settledAt){notify('Undo settlement status before editing the bill');return;}const draft=fieldBill();if(!draft){notify('Enter a valid table bill and payer');return;}
 const roomCode=session.code,revision=state.revision;
 if(await commit(data=>{if(session.code!==roomCode||data.revision!==revision||!data.players.some(p=>p.id===draft.payerId))return false;data.tableSettlement=draft;data.billNeedsReview=false;},'Table bill changed; retry.',{allowEnded:true})){
  tableDraftDirty=false;notify('Table bill saved for everyone');
  renderSettlement();
 }
};
$('tableClearBtn').onclick=()=>{
 if(!state.tableSettlement||state.settledAt)return;const revision=state.revision,code=session.code;
 confirmAction('Clear table bill?','Remove the recorded table bill and upfront payer for everyone? Game and foul results will be kept.',async()=>{
  if(session.code!==code){notify('Room changed. Action cancelled.');return;}
  if(await commit(draft=>{if(draft.revision!==revision)return false;draft.tableSettlement=null;draft.billNeedsReview=false;},'Table bill changed; retry.',{allowEnded:true})){
   syncTableFields();tableDraftDirty=false;renderSettlement();notify('Table bill cleared');
  }
 },'Clear table bill');
};
$('markSettledBtn').onclick=()=>{
 if(!state.endedAt||state.settledAt||!state.tableSettlement||state.billNeedsReview||tableDraftDirty){notify('End the session and confirm the saved bill first.');return;}
 const code=session.code,revision=state.revision,bill={...state.tableSettlement};
 confirmAction('Mark payments complete?',`Confirm everyone has settled all payments, including the saved ${moneyCents(bill.costCents)} table bill. This locks corrections and bill changes. It only records status; no money is transferred by the app.`,async()=>{
  if(session.code!==code){notify('Room changed. Action cancelled.');return;}
  if(await commit(d=>settleRoomDraft(d,revision,bill,Date.now(),session.uid||''),'Session or bill changed. Review again.',{allowEnded:true}))notify('Session settled');
 },'Mark settled');
};
$('undoSettledBtn').onclick=()=>{
 if(!state.settledAt)return;
 const code=session.code,revision=state.revision,settledAt=state.settledAt;
 confirmAction('Undo settlement status?', 'Return this session to Ended / pending settlement. Existing scores and bill remain. Actual payments made outside the app are not reversed; agree on any changes with the group.',async()=>{
  if(session.code!==code){notify('Room changed. Action cancelled.');return;}
  if(await commit(d=>unsettleRoomDraft(d,revision,settledAt),'Session changed. Review again.',{allowEnded:true,allowSettled:true}))notify('Returned to pending settlement');
 },'Undo settled status');
};
$('copyBtn').onclick=async()=>{
 if(tableDraftDirty||state.billNeedsReview){notify('Review and save table bill first');return;}
 await copyText(settlementSummary(),'Settlement message copied');
};
const csv=value=>{
 let cell=String(value??'');
 // Player names entered by users must never be interpreted as spreadsheet formulas.
 if(/^\s*[=+@-]/.test(cell)&&!/^\s*-?\d+(?:\.\d+)?\s*$/.test(cell))cell="'"+cell;
 return '"'+cell.replaceAll('"','""')+'"';
};
function downloadTextFile(contents,filename,mime){
 const blob=new Blob([contents],{type:mime}),url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),5000);
}
function exportName(type,ext){
 const safe=normalizeRoomCode(session.code)||'session',date=new Date().toISOString().slice(0,10);
 return `number-ball-${safe}-${date}-${type}.${ext}`;
}
const centsNumber=n=>(n/100).toFixed(2);
function settlementCSV(){
 const t=totals(),ledger=tableLedger(t,state.tableSettlement);
 const rows=[
  ['NUMBER BALL - SETTLEMENT SUMMARY'],
  ['Session code',session.code||''],
  ['Completed games',gameNo()-1],
  ['Status',state.settledAt?'SETTLED (payment record)':state.endedAt?'ENDED · PENDING SETTLEMENT':'LIVE · PREVIEW'],
  ['Rates','Game $'+state.rates.game,'Bonus $'+state.rates.bonus,'Foul $'+state.rates.foul],
  ['Currency','SGD'],[],
  [state.settledAt?'1. RECORDED PAYMENT BREAKDOWN':'1. WHO PAYS WHOM'],
  ['Paying player','Receiving player','Amount (SGD)']
 ];
 if(ledger.transfers.length)rows.push(...ledger.transfers.map(x=>[name(x.from),name(x.to),centsNumber(x.amount)]));
 else rows.push(['No payments required']);
 rows.push([],['2. TABLE BILL'],
  ['Total table bill (SGD)',ledger.configured?centsNumber(ledger.bill.costCents):'Not entered'],
  ['Paid upfront by',ledger.configured?name(ledger.bill.payerId):'Not entered'],
  ['Foul pool (SGD)',centsNumber(ledger.pool)],
  ['Remaining after fouls (SGD)',ledger.configured?centsNumber(ledger.remaining):'—']);
 if(ledger.overPool)rows.push(['Foul pool excess (SGD)',centsNumber(ledger.surplus)],['Excess settlement','Return each player’s own excess; table cost prorated by foul percentage']);
 if(!ledger.configured)rows.push(['NOTE','Table not entered; game/bonus settlements only. Fouls are separate.']);
 rows.push([],['3. PLAYER BREAKDOWN'],
  ['Player','Game / bonus net (SGD)','Recorded fouls (SGD)','Table cost from fouls (SGD)','Equal table share (SGD)','Own surplus returned / not collected (SGD)','Paid upfront (SGD)','Final balance (SGD)']);
 for(const p of state.players){
  const id=p.id,valid=ledger.configured;
  rows.push([name(p.id),centsNumber(ledger.game[id]),centsNumber(ledger.foul[id]),valid?centsNumber(ledger.foulCharged[id]):'—',
    valid&&!ledger.overPool?centsNumber(ledger.share[id]):'0.00',
    ledger.overPool?centsNumber(ledger.excess[id]):'0.00',
    valid&&id===ledger.bill.payerId?centsNumber(ledger.bill.costCents):'0.00',centsNumber(ledger.final[id])]);
 }
 rows.push([],['4. FOUL COUNTS'],['Player','Number of fouls','Recorded foul amount (SGD)'],
  ...state.players.map(p=>[name(p.id),t.fouls[p.id],centsNumber(ledger.foul[p.id])]),
  ['Total','',centsNumber(ledger.pool)]);
 rows.push([],['HOW TO READ'],
  ['Positive final balance','Player receives money'],
  ['Negative final balance','Player pays money'],
  ['Table share','When pool <= bill: equal split of remainder. When pool > bill: proportional share of total table bill'],
  ['Netting','Payment instructions above combine game/bonus and all table costs']);
 return '\ufeff'+rows.map(row=>row.map(csv).join(',')).join('\r\n');
}
function eventLogCSV(){
 const rows=[['NUMBER BALL - DETAILED EVENT LOG'],['Session code',session.code||''],[],
 ['Event','Game #','Time','Player','Paid by / other players','Value (SGD)','Foul count','Foul pool change (SGD)','Note','Last corrected at','Corrections']];
 for(const e of state.events){
  const v=valuedEvent(e);
  rows.push([e.bonusFoul?foulActionLabel(e):e.kind,e.gameNo,e.time,name(e.actor),
    e.bonusFoul?Object.entries(v.deltas).filter(([id,amount])=>amount>0).map(([id,amount])=>`To ${name(id)}: ${moneyCents(Math.round(amount*100))}`).join('; '):e.kind==='bonus'||e.kind==='game'?Object.entries(v.deltas).filter(([id,amount])=>amount<0).map(([id,amount])=>`${name(id)}: ${moneyCents(Math.round(-amount*100))}`).join('; '):(e.payers||[]).map(name).join('; '),
    v.amount??'',e.quantity||'',v.poolDelta??'',e.reason||'',e.correctedAt?new Date(e.correctedAt).toISOString():'',Object.keys(e.correctionHistory||{}).length]);
 }
 return '\ufeff'+rows.map(row=>row.map(csv).join(',')).join('\r\n');
}
function reportHTML(){
 const t=totals(),ledger=tableLedger(t,state.tableSettlement);
 const esc=s=>escapeHtml(String(s??''));
 const payRows=ledger.transfers.length?ledger.transfers.map(x=>`<div class="payment"><div><strong>${esc(name(x.from))} <span class="arrow">→</span> ${esc(name(x.to))}</strong>${settlementComponents(ledger,x)?`<small>${esc(settlementComponents(ledger,x))}</small>`:''}</div><b>${moneyCents(x.amount)}</b></div>`).join(''):'<p class="none">No transfers required.</p>';
 const playerRows=state.players.map(p=>{
  const id=p.id,net=ledger.final[id];
  const breakdown=ledger.overPool?`${moneyCents(ledger.share[id])} to table; ${moneyCents(ledger.excess[id])} returned / not collected`:ledger.configured?moneyCents(ledger.foul[id]+ledger.share[id]):'—';
  return `<tr><td><strong>${esc(name(p.id))}</strong>${ledger.configured&&id===ledger.bill.payerId?'<small>Paid the table</small>':''}</td><td>${signedCents(ledger.game[id])}</td><td>${moneyCents(ledger.foul[id])}</td><td>${breakdown}</td><td class="net">${esc(balanceWords(net))}</td></tr>`;
 }).join('');
 const foulRows=state.players.map(p=>`<tr><td>${esc(name(p.id))}</td><td>${t.fouls[p.id]}</td><td>${moneyCents(ledger.foul[p.id])}</td></tr>`).join('');
 const billStatus=ledger.configured?`<strong>${moneyCents(ledger.bill.costCents)}</strong><span>Paid upfront by ${esc(name(ledger.bill.payerId))}</span>`:'<strong>Not entered</strong><span>Game-only transfers; fouls not collected above</span>';
 const remainingStatus=!ledger.configured?'Not entered':ledger.overPool?moneyCents(ledger.surplus):moneyCents(ledger.remaining);
 const warning=ledger.overPool?`<div class="note">Foul pool exceeds the bill by ${moneyCents(ledger.surplus)}. Each player pays only their percentage of the actual table bill. The rest of their fouls is returned to them (or not collected).</div>`:!ledger.configured?'<div class="note">No table bill is saved. Payment instructions are for games/bonuses only; foul contributions remain separate.</div>':'';
 const reportDate=esc(new Date().toLocaleString('en-SG',{dateStyle:'medium',timeStyle:'short'}));
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Number Ball - Settlement</title><style>
 :root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#05070b;color:#ebf3ff;font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif;line-height:1.45}main{max-width:820px;margin:30px auto;padding:0 20px 40px}header{border-bottom:1px solid #26313e;padding-bottom:20px;margin-bottom:22px}.eyebrow{color:#a1f94b;font-size:11px;letter-spacing:.2em;font-weight:750}h1{font-size:30px;letter-spacing:.035em;margin:8px 0 2px}.sub{color:#9aaabf;font-size:13px}h2{font-size:16px;margin:26px 0 12px}.payment{display:flex;justify-content:space-between;gap:16px;align-items:center;border:1px solid #2b3745;background:#10161e;border-radius:12px;margin:8px 0;padding:16px}.payment strong{font-size:17px}.payment b{font-size:25px;color:#a1f94b;white-space:nowrap}.payment small,td small{display:block;color:#9aaabf;font-size:11px;margin-top:4px}.arrow{color:#b69bff}.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.metric{padding:13px;border:1px solid #2a3544;background:#10161e;border-radius:12px}.metric label{display:block;font-size:12px;color:#9aaabf}.metric strong{display:block;font-size:22px;margin-top:4px}.metric span{font-size:11px;color:#9aaabf;display:block;margin-top:3px}.tablewrap{overflow:auto;border:1px solid #2a3544;border-radius:12px}table{width:100%;border-collapse:collapse;font-size:13px;text-align:left}th{font-size:11px;color:#9aaabf;font-weight:650;background:#131b25}td,th{padding:11px 12px;border-bottom:1px solid #25303d}tr:last-child td{border-bottom:0}td:not(:first-child),th:not(:first-child){text-align:right;white-space:nowrap}.net{font-weight:700}.warning{padding:14px;color:#ffe2b6;background:#2e2218;border:1px solid #a5773b;border-radius:10px}.note,.none{color:#aab9c9}.foot{font-size:12px;color:#97a9bb;border-top:1px solid #26313e;padding-top:16px;margin-top:26px}.actions{display:flex;justify-content:flex-end;margin-bottom:18px}.actions button{cursor:pointer;border:0;border-radius:10px;background:#a1f94b;color:#080e0e;font-weight:750;padding:11px 16px}.break{font-size:13px;color:#aab9c9} @media(max-width:570px){main{margin:0;padding:20px 13px 30px}.metrics{grid-template-columns:1fr 1fr}.payment b{font-size:22px}td,th{padding:9px 7px;font-size:11px}td small{font-size:10px}}
 @media print{:root{color-scheme:light}body{background:white;color:#111}main{max-width:none;margin:0;padding:0}.actions{display:none}.eyebrow{color:#222}.sub,.metric label,.metric span,.payment small,td small,.foot,.break,.note{color:#444}.payment,.metric{background:white;border-color:#bbb}.payment b{color:#111}th{background:#eee;color:#222}td,th{border-color:#ccc}.tablewrap{border-color:#bbb}header{border-color:#999}.warning{background:#fff3da;color:#444;border-color:#a77}h2{break-after:avoid}.payment,table,.metric{break-inside:avoid}}
 </style></head><body><main><div class="actions"><button onclick="window.print()">Print / Save as PDF</button></div><header><div class="eyebrow">🎱 NUMBER BALL · SETTLEMENT</div><h1>Settlement · ${state.settledAt?'Settled':state.endedAt?'Pending':'Live preview'}</h1><div class="sub">Room ${esc(session.code||'—')} · ${gameNo()-1} completed ${gameNo()-1===1?'game':'games'} · ${reportDate} · Amounts in SGD</div></header>
 <h2>${state.settledAt?'Recorded payment breakdown':'Who pays whom'}</h2>${payRows}${warning}
 <h2>Table bill</h2><div class="metrics"><div class="metric"><label>Total bill</label>${billStatus}</div><div class="metric"><label>Foul pool</label><strong>${moneyCents(ledger.pool)}</strong><span>Contributions toward table</span></div><div class="metric"><label>${ledger.overPool?'Foul surplus':'Remaining to split'}</label><strong>${remainingStatus}</strong><span>${ledger.overPool?'Returned / not collected':`${state.players.length} players, including upfront payer`}</span></div></div>
 <h2>Player breakdown</h2><div class="tablewrap"><table><thead><tr><th>Player</th><th>Game / bonus</th><th>Fouls</th><th>Table share</th><th>Final</th></tr></thead><tbody>${playerRows}</tbody></table></div>
 <p class="break">The upfront payer receives full credit for the table bill. ${ledger.overPool?'The actual table bill is divided proportionally by recorded fouls. Each player keeps (or is refunded) their own excess foul contribution. No surplus is distributed to other players.':'Each player pays their recorded fouls plus an equal share of any remainder.'} Game and bonus winnings are netted into the final payments.</p>
 <h2>Foul contributions</h2><div class="tablewrap"><table><thead><tr><th>Player</th><th>Fouls</th><th>Amount</th></tr></thead><tbody>${foulRows}</tbody></table></div>
 <div class="foot">Rates: Game ${cash(state.rates.game)} · Bonus ${cash(state.rates.bonus)} · Foul ${cash(state.rates.foul)}<p>Generated from Number Ball. This report is a snapshot of the settlement at the time of export.</p></div>
 </main></body></html>`;
}
$('exportBtn').onclick=()=>{
 if(tableDraftDirty||state.billNeedsReview){notify('Review and save table bill first');return;}
 downloadTextFile(reportHTML(),exportName('settlement','html'),'text/html;charset=utf-8');
 notify('Settlement report downloaded');
};
$('exportCsvBtn').onclick=()=>{
 if(tableDraftDirty||state.billNeedsReview){notify('Review and save table bill first');return;}
 downloadTextFile(settlementCSV(),exportName('settlement','csv'),'text/csv;charset=utf-8');
 notify('Settlement spreadsheet exported');
};
$('exportEventsBtn').onclick=()=>{
 downloadTextFile(eventLogCSV(),exportName('event-log','csv'),'text/csv;charset=utf-8');
 notify('Detailed event log exported');
};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$(b.dataset.close).close());
setupRoster();
setupLanding();