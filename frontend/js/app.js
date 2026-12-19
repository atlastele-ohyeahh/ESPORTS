import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import {getAuth,onAuthStateChanged,signInWithEmailAndPassword,createUserWithEmailAndPassword,sendEmailVerification,sendPasswordResetEmail,signOut} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {getFirestore,doc,collection,query,orderBy,onSnapshot} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import {FIREBASE,API_URL} from './config.js';
const fapp=initializeApp(FIREBASE),auth=getAuth(fapp),fs=getFirestore(fapp),$=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date=t=>t?._seconds?new Date(t._seconds*1000).toLocaleDateString():'';
let me=null,unread=0;
function toast(m,err){const e=document.createElement('div');e.className='toast'+(err?' err':'');e.textContent=m;$('#toasts').append(e);setTimeout(()=>e.remove(),4000)}
async function api(path,{method='GET',body,form}={}){
  const h={Authorization:'Bearer '+await auth.currentUser.getIdToken()};if(body)h['Content-Type']='application/json';
  const r=await fetch(API_URL+path,{method,headers:h,body:form||(body&&JSON.stringify(body))});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(j.error||'Request failed'),{status:r.status});return j}
// Run an action once: disables the button while pending, toasts result
async function act(btn,fn,ok){if(btn.disabled)return;btn.disabled=true;try{await fn();if(ok)toast(ok);return true}catch(e){toast(e.message,1)}finally{btn.disabled=false}}
const av=p=>`<img class="av" alt="" src="${esc(p.photoURL)||'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E'}">`;
const stats=p=>`<div class="stats">${[['Rank','#'+(p.rank||'-')],['Points',p.totalPoints],['Kills',p.totalKills],['Wins',p.totalWins],['Matches',p.totalMatches]].map(([a,b])=>`<div class="stat"><span class="mut">${a}</span><b>${b}</b></div>`).join('')}</div>`;

// ---------- auth screens
function authView(mode='in'){
  $('#app').innerHTML=`<div class="auth card"><div class="brand" style="font-size:2rem">ARENA</div><p class="mut">Custom tournaments, ranked results, your squad.</p>
  <form id="f"><input name="email" type="email" placeholder="Email" required autocomplete="email"><input name="password" type="password" placeholder="Password (8+ characters)" minlength="8" required autocomplete="${mode==='up'?'new':'current'}-password">
  <button class="btn" style="width:100%">${mode==='up'?'Create account':'Sign in'}</button></form>
  <p class="row"><a href="#" id="sw">${mode==='up'?'I have an account':'Create an account'}</a><a href="#" id="fp">Forgot password</a></p></div>`;
  $('#sw').onclick=e=>{e.preventDefault();authView(mode==='up'?'in':'up')};
  $('#fp').onclick=async e=>{e.preventDefault();const em=$('[name=email]').value;if(!em)return toast('Enter your email first',1);try{await sendPasswordResetEmail(auth,em);toast('Reset link sent. Check your inbox.')}catch(x){toast(x.message,1)}};
  $('#f').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),b=e.submitter;b.disabled=true;
    try{if(mode==='up'){const c=await createUserWithEmailAndPassword(auth,f.get('email'),f.get('password'));await sendEmailVerification(c.user)}else await signInWithEmailAndPassword(auth,f.get('email'),f.get('password'))}
    catch(x){toast(x.message.replace('Firebase: ',''),1);b.disabled=false}}}
function verifyView(){$('#app').innerHTML=`<div class="auth card"><h2>Verify your email</h2><p>We sent a link to ${esc(auth.currentUser.email)}. Open it, then continue.</p>
  <button class="btn" id="ok">I've verified</button> <button class="btn ghost" id="rs">Resend email</button> <button class="btn ghost" id="lo">Sign out</button></div>`;
  $('#ok').onclick=async()=>{await auth.currentUser.reload();await auth.currentUser.getIdToken(true);boot(auth.currentUser)};
  $('#rs').onclick=e=>act(e.target,()=>sendEmailVerification(auth.currentUser),'Email sent');$('#lo').onclick=()=>signOut(auth)}
function setupView(){$('#app').innerHTML=`<div class="auth card"><h2>Set up your player profile</h2><form id="f">
  <label>Display name<input name="displayName" maxlength="30" required></label><label>Gaming username (unique)<input name="username" pattern="[A-Za-z0-9_]{3,20}" required></label>
  <label>In-game UID (unique)<input name="gameUid" pattern="[A-Za-z0-9]{4,20}" required></label><button class="btn" style="width:100%">Create profile</button></form></div>`;
  $('#f').onsubmit=async e=>{e.preventDefault();const b=e.submitter;if(await act(b,()=>api('/api/users/profile',{method:'POST',body:Object.fromEntries(new FormData(e.target))})))boot(auth.currentUser)}}

// ---------- pages
const pages={};
pages.home=async()=>{const [a,r]=await Promise.all([api('/api/announcements'),api('/api/results')]);
  return`<h1>Welcome back, ${esc(me.displayName)}</h1>${stats(me)}<h2 style="margin-top:20px">Latest announcement</h2>${a[0]?annCard(a[0]):'<p class="mut">No announcements yet.</p>'}
  <h2>Latest result</h2>${r[0]?resCard(r[0]):'<p class="mut">No results published yet.</p>'}`};
pages.dashboard=async()=>{const [u,d,f]=await Promise.all([api('/api/users/'+me.uid),api('/api/duels'),api('/api/friends')]);
  return`<h1>Dashboard</h1>${stats(u)}<div class="stats" style="margin:12px 0"><div class="stat"><span class="mut">Friends</span><b>${f.friends.length}</b></div><div class="stat"><span class="mut">Friend requests</span><b>${f.requests.length}</b></div><div class="stat"><span class="mut">Pending duels</span><b>${d.filter(x=>x.status==='pending').length}</b></div></div>
  <h2>Recent matches</h2>${histList(u.history)}`};
const histList=h=>h.length?h.map(m=>`<div class="card row"><div class="grow">${esc(m.description)}<div class="mut">${date(m.createdAt)}</div></div><span>#${m.placement}</span><span>${m.kills} kills</span><b>${m.points>0?'+':''}${m.points} pts</b></div>`).join(''):'<p class="mut">No matches yet. Your history appears after an admin publishes a result.</p>';
let lb={sort:'totalPoints',q:'',page:0};
async function lbBody(){const d=await api(`/api/leaderboard?sort=${lb.sort}&q=${encodeURIComponent(lb.q)}&page=${lb.page}`);
  const top=!lb.q&&lb.page===0?d.players.slice(0,3):[],rest=d.players.slice(top.length);
  return`${top.length?`<div class="podium">${[1,0,2].filter(i=>top[i]).map(i=>`<div class="card p${i+1}"><div class="rank">#${i+1}</div>${av(top[i])}<div><a href="#/profile/${top[i].uid}">${esc(top[i].username)}</a></div><b>${top[i].totalPoints} pts</b></div>`).join('')}</div>`:''}
  ${rest.map(p=>`<div class="card row ${p.uid===me.uid?'me':''}"><span class="rank">${p.rank}</span>${av(p)}<div class="grow"><a href="#/profile/${p.uid}">${esc(p.username)}</a><div class="mut">UID ${esc(p.gameUid)}</div></div>
   <span><b>${p.totalPoints}</b> pts</span><span class="mut">${p.totalKills}K ${p.totalWins}W ${p.totalMatches}M</span>
   ${p.uid!==me.uid?`<button class="btn sm ghost" data-add="${p.uid}">Add friend</button><button class="btn sm" data-duel="${p.uid}">Duel</button>`:''}</div>`).join('')||'<p class="mut">No players match your search.</p>'}
  <div class="row"><button class="btn ghost sm" data-pg="-1" ${lb.page?'':'disabled'}>Previous</button><button class="btn ghost sm" data-pg="1" ${d.hasMore?'':'disabled'}>Next</button></div>`}
pages.leaderboard=pages.players=async()=>`<h1>Leaderboard</h1><div class="row"><input id="q" class="grow" placeholder="Search players by username" value="${esc(lb.q)}"><select id="srt" style="width:auto">${[['totalPoints','Points'],['totalKills','Kills'],['totalWins','Wins']].map(([v,l])=>`<option value="${v}" ${lb.sort===v?'selected':''}>${l}</option>`).join('')}</select></div><div id="lb">${await lbBody()}</div>`;
const resCard=r=>`<div class="card"><div class="row"><b class="grow">${esc(r.description)}</b><span class="mut">${date(r.createdAt)}</span></div>${r.screenshotUrl?`<a href="${esc(r.screenshotUrl)}" target="_blank" rel="noopener"><img src="${esc(r.screenshotUrl)}" alt="Match screenshot" style="max-width:100%;border-radius:8px;margin:8px 0"></a>`:''}
  ${r.players.map(p=>`<div class="row mut"><span>#${p.placement}</span><a class="grow" href="#/profile/${p.uid}">${esc(p.name||p.uid.slice(0,6))}</a><span>${p.kills} kills</span><b>${p.points} pts</b></div>`).join('')}
  ${me.admin?`<div class="row"><button class="btn sm ghost" data-editres="${r.id}">Edit</button><button class="btn sm danger" data-delres="${r.id}">Delete</button></div>`:''}</div>`;
let resCache=[];pages.results=async()=>{resCache=await api('/api/results');return`<h1>Match results</h1>${resCache.map(resCard).join('')||'<p class="mut">No results yet.</p>'}`};
pages.friends=async()=>{const d=await api('/api/friends');return`<h1>Friends</h1><h2>Requests</h2>${d.requests.map(r=>`<div class="card row"><span class="grow">${esc(r.fromName)}</span><button class="btn sm" data-acc="${r.from}">Accept</button><button class="btn sm ghost" data-rej="${r.from}">Reject</button></div>`).join('')||'<p class="mut">No pending requests.</p>'}
  <h2>Your friends</h2>${d.friends.map(f=>`<div class="card row">${av(f)}<a class="grow" href="#/profile/${f.uid}">${esc(f.displayName)} <span class="mut">@${esc(f.username)}</span></a><button class="btn sm" data-duel="${f.uid}">Duel</button><button class="btn sm danger" data-unf="${f.uid}">Remove</button></div>`).join('')||'<p class="mut">No friends yet. Find players on the Leaderboard.</p>'}`};
pages.duels=async()=>{const d=await api('/api/duels'),G=(t,f)=>`<h2>${t}</h2>${d.filter(f).map(duelCard).join('')||'<p class="mut">None.</p>'}`;
  return`<h1>Duels</h1>${G('Pending',x=>x.status==='pending')}${G('Accepted',x=>x.status==='accepted')}${G('Completed',x=>x.status==='completed')}${G('History',x=>['rejected','cancelled'].includes(x.status))}`};
const duelCard=d=>`<div class="card row"><span class="grow">${esc(d.challengerName)} vs ${esc(d.opponentName)}<div class="mut">${date(d.createdAt)} · ${d.status}${d.winner?' · winner: '+esc(d.winner===d.challenger?d.challengerName:d.opponentName):''}</div></span>
  ${d.status==='pending'&&d.opponent===me.uid?`<button class="btn sm" data-dact="accept|${d.id}">Accept</button><button class="btn sm ghost" data-dact="reject|${d.id}">Reject</button>`:''}${d.status==='pending'&&d.challenger===me.uid?`<button class="btn sm ghost" data-dact="cancel|${d.id}">Cancel</button>`:''}
  ${d.status==='accepted'&&me.admin?`<button class="btn sm" data-vd="${d.id}|${d.challenger}">Challenger won</button><button class="btn sm" data-vd="${d.id}|${d.opponent}">Opponent won</button>`:''}</div>`;
const annCard=a=>`<div class="card">${a.pinned?'<span class="badge" style="background:var(--pu)">Pinned</span>':''}<h3>${esc(a.title)}</h3><div class="mut">${date(a.createdAt)}</div>${a.imageUrl?`<img src="${esc(a.imageUrl)}" alt="" style="max-width:100%;border-radius:8px;margin:8px 0">`:''}<p style="white-space:pre-wrap">${esc(a.body)}</p>
  ${me.admin?`<button class="btn sm danger" data-delann="${a.id}">Delete</button>`:''}</div>`;
pages.announcements=async()=>{const a=await api('/api/announcements');return`<h1>Announcements</h1>${me.admin?annForm():''}${a.map(annCard).join('')||'<p class="mut">Nothing posted yet.</p>'}`};
const annForm=()=>`<form class="card" id="annf"><h3>New announcement</h3><input name="title" placeholder="Title" required maxlength="120"><textarea name="body" rows="4" placeholder="Message" required></textarea><label class="mut">Image (optional)<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label><label class="row"><input type="checkbox" name="pinned" style="width:auto">Pin to top</label><button class="btn">Publish announcement</button></form>`;
pages.profile=async(uid)=>{const own=!uid||uid===me.uid,u=await api('/api/users/'+(uid||me.uid));
  return`<div class="row"><img class="av lg" alt="" src="${esc(u.photoURL)}"><div class="grow"><h1>${esc(u.displayName)}</h1><div class="mut">@${esc(u.username)} · UID ${esc(u.gameUid)} · joined ${date(u.createdAt)}</div></div>
  ${own?'':`<button class="btn sm ghost" data-add="${u.uid}">Add friend</button><button class="btn sm" data-duel="${u.uid}">Duel</button><button class="btn sm ghost" data-report="${u.uid}">Report</button>`}</div>${stats(u)}
  ${own?`<form class="card" id="pf" style="margin-top:12px"><h3>Edit profile</h3><input name="displayName" value="${esc(u.displayName)}" maxlength="30" required><label class="mut">Profile picture<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label><button class="btn">Save changes</button></form>`:''}
  <h2>Match history</h2>${histList(u.history)}${own?await roomsHtml():''}`};
pages.settings=async()=>`<h1>Settings</h1><div class="card"><p>Signed in as ${esc(auth.currentUser.email)}</p><button class="btn ghost" id="rp">Send password reset email</button> <button class="btn danger" id="lo">Sign out</button></div>`;
pages.admin=async()=>{if(!me.admin)return'<p>Admins only.</p>';const [s,rp]=await Promise.all([api('/api/admin/stats'),api('/api/admin/reports')]);
  return`<h1>Admin dashboard</h1><div class="stats">${Object.entries(s).map(([k,v])=>`<div class="stat"><span class="mut">${k}</span><b>${v}</b></div>`).join('')}</div>
  <h2 style="margin-top:20px">Publish match result</h2><form class="card" id="resf"><input type="hidden" name="id"><textarea name="description" rows="2" placeholder="Match description" required></textarea>
  <label class="mut">Screenshot<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label><div id="plist"></div><button type="button" class="btn ghost sm" id="addp">Add player row</button> <button class="btn">Publish result</button></form>
  <h2>Find players</h2><input id="uq" placeholder="Search by username"><div id="ul"></div>
  <h2>Reports</h2>${rp.map(r=>`<div class="card row"><span class="grow">${esc(r.reason)}<div class="mut">Target ${esc(r.target)} · ${r.status}</div></span>${r.status==='open'?`<button class="btn sm ghost" data-resrep="${r.id}">Resolve</button>`:''}</div>`).join('')||'<p class="mut">No reports.</p>'}`};

// ---------- shell + routing
const NAV=[['home','Home'],['dashboard','Dashboard'],['leaderboard','Leaderboard'],['players','Players'],['matches','Matches'],['results','Results'],['friends','Friends'],['duels','Duels'],['announcements','News'],['profile','My Profile'],['settings','Settings']];
async function route(){if(!me)return;stop();const [p,arg]=(location.hash.slice(2)||'home').split('/');const pg=pages[p]?p:'home';
  $('#app').innerHTML=`<div class="shell"><nav class="side"><div class="brand">ARENA</div>${[...NAV,...(me.admin?[['admin','Admin']]:[])].map(([k,l])=>`<a href="#/${k}" class="${k===pg?'on':''}">${l}${k==='announcements'&&unread?`<span class="badge">${unread}</span>`:''}</a>`).join('')}</nav><main><div class="skel"></div><div class="skel"></div></main></div>`;
  try{$('main').innerHTML=await pages[pg](arg);bind(pg);bindMatch(pg,arg)}catch(e){$('main').innerHTML=`<div class="card"><h2>Something went wrong</h2><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Try again</button></div>`}}
window.addEventListener('hashchange',route);
function bind(pg){
  const main=$('main'),re=()=>route();
  if(pg==='leaderboard'||pg==='players'){let t;$('#q').oninput=e=>{clearTimeout(t);t=setTimeout(async()=>{lb.q=e.target.value;lb.page=0;$('#lb').innerHTML=await lbBody()},300)};$('#srt').onchange=async e=>{lb.sort=e.target.value;lb.page=0;$('#lb').innerHTML=await lbBody()}}
  if(pg==='settings'){$('#lo').onclick=()=>signOut(auth);$('#rp').onclick=e=>act(e.target,()=>sendPasswordResetEmail(auth,auth.currentUser.email),'Reset email sent')}
  if(pg==='profile'&&$('#pf'))$('#pf').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),b=e.submitter;
    if(await act(b,async()=>{await api('/api/users/me',{method:'PATCH',body:{displayName:f.get('displayName')}});const img=f.get('image');if(img&&img.size){const x=new FormData();x.append('image',img);await api('/api/users/me/avatar',{method:'POST',form:x})}},'Profile saved')){me=await api('/api/users/me');re()}};
  if(pg==='announcements'&&$('#annf'))$('#annf').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);
    if(await act(e.submitter,async()=>{let imageUrl='';const img=f.get('image');if(img&&img.size){const x=new FormData();x.append('image',img);imageUrl=(await api('/api/admin/upload',{method:'POST',form:x})).url}
      await api('/api/admin/announcements',{method:'POST',body:{title:f.get('title'),body:f.get('body'),pinned:!!f.get('pinned'),imageUrl}})},'Announcement published'))re()};
  if(pg==='admin')bindAdmin(re);
  main.onclick=async e=>{const b=e.target.closest('button[data-add],[data-duel],[data-pg],[data-acc],[data-rej],[data-unf],[data-dact],[data-vd],[data-delres],[data-editres],[data-delann],[data-report],[data-resrep],[data-susp]');if(!b)return;const d=b.dataset;
    if(d.pg){lb.page+=+d.pg;return void($('#lb').innerHTML=await lbBody())}
    if(d.add)return void act(b,()=>api('/api/friends/request',{method:'POST',body:{to:d.add}}),'Friend request sent');
    if(d.duel)return void act(b,()=>api('/api/duels',{method:'POST',body:{opponent:d.duel}}),'Challenge sent');
    if(d.acc||d.rej){if(await act(b,()=>api('/api/friends/respond',{method:'POST',body:{other:d.acc||d.rej,accept:!!d.acc}}),d.acc?'Friend added':'Request rejected'))re();return}
    if(d.unf){if(confirm('Remove this friend?')&&await act(b,()=>api('/api/friends/'+d.unf,{method:'DELETE'}),'Friend removed'))re();return}
    if(d.dact){const [a,id]=d.dact.split('|');if(await act(b,()=>api('/api/duels/'+id,{method:'PATCH',body:{action:a}}),'Duel updated'))re();return}
    if(d.vd){const [id,w]=d.vd.split('|');if(await act(b,()=>api(`/api/admin/duels/${id}/verify`,{method:'POST',body:{winner:w}}),'Duel verified'))re();return}
    if(d.delres){if(confirm('Delete this result? Player stats will be recalculated.')&&await act(b,()=>api('/api/admin/results/'+d.delres,{method:'DELETE'}),'Result deleted'))re();return}
    if(d.editres){const r=resCache.find(x=>x.id===d.editres);sessionStorage.setItem('edit',JSON.stringify(r));location.hash='#/admin';return}
    if(d.delann){if(confirm('Delete this announcement?')&&await act(b,()=>api('/api/admin/announcements/'+d.delann,{method:'DELETE'}),'Announcement deleted'))re();return}
    if(d.report){const reason=prompt('What is the problem with this player?');if(reason)act(b,()=>api('/api/reports',{method:'POST',body:{target:d.report,reason}}),'Report sent');return}
    if(d.resrep){if(await act(b,()=>api('/api/admin/reports/'+d.resrep,{method:'PATCH'}),'Report resolved'))re();return}
    if(d.susp){const [u,v]=d.susp.split('|');if(await act(b,()=>api(`/api/admin/users/${u}/suspend`,{method:'PATCH',body:{suspended:v==='1'}}),v==='1'?'Account suspended':'Account restored'))$('#uq').dispatchEvent(new Event('input'))}}}
function bindAdmin(re){
  const row=(p={})=>{const d=document.createElement('div');d.className='row';d.innerHTML=`<input placeholder="Player UID" data-k="uid" value="${esc(p.uid)}" style="flex:2"><input type="number" placeholder="Kills" data-k="kills" min="0" value="${p.kills??0}" style="flex:1"><input type="number" placeholder="Place" data-k="placement" min="1" value="${p.placement??1}" style="flex:1"><input type="number" placeholder="Points" data-k="points" value="${p.points??0}" style="flex:1">`;$('#plist').append(d)};
  const edit=JSON.parse(sessionStorage.getItem('edit')||'null');sessionStorage.removeItem('edit');
  if(edit){$('[name=id]').value=edit.id;$('[name=description]').value=edit.description;edit.players.forEach(row);toast('Editing result. Stats will be recalculated on save.')}else row();
  $('#addp').onclick=()=>row();
  $('#resf').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),id=f.get('id');
    const players=[...$('#plist').children].map(r=>Object.fromEntries([...r.querySelectorAll('input')].map(i=>[i.dataset.k,i.da
