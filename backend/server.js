require('dotenv').config();
const express=require('express'),cors=require('cors'),helmet=require('helmet'),rateLimit=require('express-rate-limit'),multer=require('multer');
const admin=require('firebase-admin'),cloudinary=require('cloudinary').v2;
admin.initializeApp({credential:admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))});
const db=admin.firestore(),FV=admin.firestore.FieldValue;
cloudinary.config({cloud_name:process.env.CLOUDINARY_CLOUD_NAME,api_key:process.env.CLOUDINARY_API_KEY,api_secret:process.env.CLOUDINARY_API_SECRET});
const app=express();
app.use(helmet(),cors({origin:process.env.FRONTEND_ORIGIN}),express.json({limit:'100kb'}),rateLimit({windowMs:60000,max:150}));
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5e6},
  fileFilter:(r,f,cb)=>/^image\/(jpeg|png|webp)$/.test(f.mimetype)?cb(null,true):cb(Object.assign(new Error('Only JPG, PNG or WebP images up to 5 MB'),{status:400}))});
const E=(s,m)=>Object.assign(new Error(m),{status:s});
const W=f=>(q,s)=>f(q,s).catch(e=>{if(!e.status)console.error(e);s.status(e.status||500).json({error:e.status?e.message:'Server error'})});
const str=(v,max,name)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw E(400,`${name} is required (max ${max} characters)`);return v.trim()};
const num=(v,min,max,name)=>{v=Number(v);if(!Number.isInteger(v)||v<min||v>max)throw E(400,`${name} must be a whole number ${min}-${max}`);return v};
const pair=(a,b)=>[a,b].sort().join('_');
const log=(uid,action,detail={})=>db.collection('adminLogs').add({uid,action,detail,at:FV.serverTimestamp()});
const notify=(uid,type,text,link='')=>db.collection('notifications').add({uid,type,text,link,read:false,at:FV.serverTimestamp()});
const pub=d=>({id:d.id,...d.data()});

// ---- auth: verify ID token server-side; admin comes only from the verified custom claim
const needAuth=async(q,s,n)=>{try{
  const h=q.headers.authorization||'';if(!h.startsWith('Bearer '))throw E(401,'Sign in required');
  const t=await admin.auth().verifyIdToken(h.slice(7));
  const u=await db.doc('users/'+t.uid).get();
  if(u.exists&&u.data().suspended)throw E(403,'Your account is suspended');
  q.user={uid:t.uid,admin:t.admin===true,verified:t.email_verified===true,profile:u.exists?u.data():null};n();
}catch(e){s.status(e.status||401).json({error:e.status?e.message:'Invalid session, sign in again'})}};
const needAdmin=(q,s,n)=>q.user.admin?n():s.status(403).json({error:'Admins only'});
const needProfile=(q,s,n)=>q.user.profile?n():s.status(409).json({error:'Finish your profile first'});
const A=[needAuth,needProfile];

// ---- profiles
app.post('/api/users/profile',needAuth,W(async(q,s)=>{
  if(!q.user.verified)throw E(403,'Verify your email first, then reload');
  const username=str(q.body.username,20,'Username');if(!/^[A-Za-z0-9_]{3,20}$/.test(username))throw E(400,'Username: 3-20 letters, numbers or _');
  const gameUid=str(q.body.gameUid,20,'Game UID');if(!/^[A-Za-z0-9]{4,20}$/.test(gameUid))throw E(400,'Game UID: 4-20 letters or numbers');
  const displayName=str(q.body.displayName,30,'Display name');
  await db.runTransaction(async t=>{
    const ur=db.doc('users/'+q.user.uid),nr=db.doc('usernames/'+username.toLowerCase()),gr=db.doc('gameUids/'+gameUid.toLowerCase());
    const [u,n,g]=await t.getAll(ur,nr,gr);
    if(u.exists)throw E(409,'Profile already exists');if(n.exists)throw E(409,'Username taken');if(g.exists)throw E(409,'Game UID already registered');
    t.set(nr,{uid:q.user.uid});t.set(gr,{uid:q.user.uid});
    t.set(ur,{displayName,username,usernameLower:username.toLowerCase(),gameUid,photoURL:'',createdAt:FV.serverTimestamp(),
      totalPoints:0,totalKills:0,totalWins:0,totalMatches:0,suspended:false});});
  s.json({ok:true})}));
app.get('/api/users/me',needAuth,W(async(q,s)=>{
  if(!q.user.profile)throw E(404,'No profile');
  const rank=(await db.collection('users').where('totalPoints','>',q.user.profile.totalPoints).count().get()).data().count+1;
  s.json({uid:q.user.uid,admin:q.user.admin,rank,...q.user.profile})}));
app.patch('/api/users/me',...A,W(async(q,s)=>{ // only whitelisted fields; stats/role never accepted
  await db.doc('users/'+q.user.uid).update({displayName:str(q.body.displayName,30,'Display name')});s.json({ok:true})}));
app.post('/api/users/me/avatar',...A,upload.single('image'),W(async(q,s)=>{
  if(!q.file)throw E(400,'Choose an image');const url=await up(q.file,'avatars');
  await db.doc('users/'+q.user.uid).update({photoURL:url});s.json({url})}));
app.get('/api/users/:uid',needAuth,W(async(q,s)=>{
  const d=await db.doc('users/'+q.params.uid).get();if(!d.exists)throw E(404,'Player not found');
  const rank=(await db.collection('users').where('totalPoints','>',d.data().totalPoints).count().get()).data().count+1;
  const hist=await db.collection('matchResults').where('uids','array-contains',q.params.uid).orderBy('createdAt','desc').limit(20).get();
  s.json({uid:d.id,rank,...d.data(),history:hist.docs.map(x=>{const r=x.data();return{id:x.id,description:r.description,createdAt:r.createdAt,...r.players.find(p=>p.uid===q.params.uid)}})})}));
function up(file,folder){return new Promise((res,rej)=>cloudinary.uploader.upload_stream({folder:'esports/'+folder,resource_type:'image'},(e,r)=>e?rej(E(502,'Image upload failed')):res(r.secure_url)).end(file.buffer))}

// ---- leaderboard (rank computed from totals, never stored)
app.get('/api/leaderboard',needAuth,W(async(q,s)=>{
  const sort=['totalPoints','totalKills','totalWins'].includes(q.query.sort)?q.query.sort:'totalPoints';
  const limit=25,page=Math.max(0,parseInt(q.query.page)||0),term=(q.query.q||'').toLowerCase().trim();
  let ref=db.collection('users').where('suspended','==',false);
  if(term){ref=ref.where('usernameLower','>=',term).where('usernameLower','<',term+'\uf8ff').orderBy('usernameLower')}
  else ref=ref.orderBy(sort,'desc');
  const snap=await ref.offset(page*limit).limit(limit+1).get();
  s.json({players:snap.docs.slice(0,limit).map((d,i)=>({uid:d.id,rank:page*limit+i+1,...d.data()})),hasMore:snap.size>limit})}));

// ---- results: transactional scoring, processed flag prevents duplicates
function clean(body){
  const players=(body.players||[]).map(p=>({uid:str(p.uid,128,'Player'),kills:num(p.kills,0,200,'Kills'),placement:num(p.placement,1,200,'Placement'),points:num(p.points,-1000,10000,'Points')}));
  if(!players.length||new Set(players.map(p=>p.uid)).size!==players.length)throw E(400,'Add each player once');
  return{description:str(body.description,1000,'Description'),screenshotUrl:typeof body.screenshotUrl==='string'?body.screenshotUrl:'',players}}
function applyTo(t,refs,players,sign){players.forEach((p,i)=>{if(!refs[i].exists)throw E(400,'Unknown player '+p.uid);
  t.update(refs[i].ref,{totalPoints:FV.increment(sign*p.points),totalKills:FV.increment(sign*p.kills),totalWins:FV.increment(sign*(p.placement===1?1:0)),totalMatches:FV.increment(sign)})})}
async function writeResult(id,body,adminUid){
  const data=clean(body),rr=db.collection('matchResults').doc(id||undefined);
  await db.runTransaction(async t=>{
    const old=id?await t.get(rr):null;if(id&&!old.exists)throw E(404,'Result not found');
    const oldP=old?old.data().players:[];
    const all=[...new Set([...oldP,...data.players].map(p=>p.uid))].map(u=>db.doc('users/'+u));
    const snaps=await t.getAll(...all),by=Object.fromEntries(snaps.map(x=>[x.id,x]));
    applyTo(t,oldP.map(p=>by[p.uid]),oldP,-1);applyTo(t,data.players.map(p=>by[p.uid]),data.players,1);
    t.set(rr,{...data,uids:data.players.map(p=>p.uid),processed:true,verified:true,updatedBy:adminUid,
      ...(old?{updatedAt:FV.serverTimestamp()}:{createdAt:FV.serverTimestamp()})},{merge:true});});
  if(!id)await Promise.all(data.players.map(p=>notify(p.uid,'result','A new match result was published','#/results')));
  await log(adminUid,id?'result.edit':'result.publish',{id:rr.id});return rr.id}
app.get('/api/results',needAuth,W(async(q,s)=>{const r=await db.collection('matchResults').orderBy('createdAt','desc').limit(30).get();s.json(r.docs.map(pub))}));
app.post('/api/admin/results',needAuth,needAdmin,W(async(q,s)=>s.json({id:await writeResult(null,q.body,q.user.uid)})));
app.put('/api/admin/results/:id',needAuth,needAdmin,W(async(q,s)=>s.json({id:await writeResult(q.params.id,q.body,q.user.uid)})));
app.delete('/api/admin/results/:id',needAuth,needAdmin,W(async(q,s)=>{
  await db.runTransaction(async t=>{const rr=db.doc('matchResults/'+q.params.id),d=await t.get(rr);if(!d.exists)throw E(404,'Result not found');
    const P=d.data().players,snaps=await t.getAll(...P.map(p=>db.doc('users/'+p.uid)));
    P.forEach((p,i)=>{if(snaps[i].exists)t.update(snaps[i].ref,{totalPoints:FV.increment(-p.points),totalKills:FV.increment(-p.kills),totalWins:FV.increment(p.placement===1?-1:0),totalMatches:FV.increment(-1)})});
    t.delete(rr)});
  await log(q.user.uid,'result.delete',{id:q.params.id});s.json({ok:true})}));
app.post('/api/admin/upload',needAuth,needAdmin,upload.single('image'),W(async(q,s)=>{if(!q.file)throw E(400,'Choose an image');s.json({url:await up(q.file,'uploads')})}));

// ---- friends
app.post('/api/friends/request',...A,W(async(q,s)=>{
  const me=q.user.uid,to=str(q.body.to,128,'Player');if(to===me)throw E(400,"You can't add yourself");
  const id=pair(me,to);
  await db.runTransaction(async t=>{
    const [u,f,r]=await t.getAll(db.doc('users/'+to),db.doc('friendships/'+id),db.doc('friendRequests/'+id));
    if(!u.exists)throw E(404,'Player not found');if(f.exists)throw E(409,'Already friends');if(r.exists)throw E(409,'A request already exists');
    t.set(r.ref,{from:me,to,fromName:q.user.profile.displayName,at:FV.serverTimestamp()});});
  await notify(to,'friend','New friend request from '+q.user.profile.displayName,'#/friends');s.json({ok:true})}));
app.post('/api/friends/respond',...A,W(async(q,s)=>{
  const id=pair(q.user.uid,str(q.body.other,128,'Player')),rr=db.doc('friendRequests/'+id),r=await rr.get();
  if(!r.exists||r.data().to!==q.user.uid)throw E(404,'Request not found');
  const b=db.batch();b.delete(rr);if(q.body.accept)b.set(db.doc('friendships/'+id),{users:[r.data().from,q.user.uid],at:FV.serverTimestamp()});
  await b.commit();if(q.body.accept)await notify(r.data().from,'friend',q.user.profile.displayName+' accepted your friend request','#/friends');s.json({ok:true})}));
app.delete('/api/friends/:uid',...A,W(async(q,s)=>{await db.doc('friendships/'+pair(q.user.uid,q.params.uid)).delete();s.json({ok:true})}));
app.get('/api/friends',...A,W(async(q,s)=>{
  const me=q.user.uid,[f,r]=await Promise.all([db.collection('friendships').where('users','array-contains',me).get(),db.collection('friendRequests').where('to','==',me).get()]);
  const ids=f.docs.map(d=>d.data().users.find(u=>u!==me));
  const ps=ids.length?await db.getAll(...ids.map(i=>db.doc('users/'+i))):[];
  s.json({friends:ps.filter(p=>p.exists).map(p=>({uid:p.id,displayName:p.data().displayName,username:p.data().username,photoURL:p.data().photoURL})),requests:r.docs.map(d=>({from:d.data().from,fromName:d.data().fromName}))})}));

// ---- duels (official stats change only via admin-published results)
app.post('/api/duels',...A,W(async(q,s)=>{
  const me=q.user.uid,opp=str(q.body.opponent,128,'Opponent');if(opp===me)throw E(400,"You can't challenge yourself");
  const o=await db.doc('users/'+opp).get();if(!o.exists)throw E(404,'Player not found');
  const dup=await db.collection('duels').where('players','array-contains',me).where('status','==','pending').get();
  if(dup.docs.some(d=>d.data().challenger===me&&d.data().opponent===opp))throw E(409,'You already have a pending challenge with this player');
  await db.collection('duels').add({challenger:me,challengerName:q.user.profile.displayName,opponent:opp,opponentName:o.data().displayName,players:[me,opp],status:'pending',winner:null,resultId:null,createdAt:FV.serverTimestamp()});
  await notify(opp,'duel',q.user.profile.displayName+' challenged you to a duel','#/duels');s.json({ok:true})}));
app.patch('/api/duels/:id',...A,W(async(q,s)=>{
  const r=db.doc('duels/'+q.params.id),d=await r.get();if(!d.exists)throw E(404,'Duel not found');const D=d.data(),me=q.user.uid,a=q.body.action;
  if(D.status!=='pending')throw E(409,'This duel is no longer pending');
  if(a==='cancel'&&D.challenger===me)await r.update({status:'cancelled'});
  else if((a==='accept'||a==='reject')&&D.opponent===me){await r.update({status:a==='accept'?'accepted':'rejected'});
    await notify(D.challenger,'duel',q.user.profile.displayName+(a==='accept'?' accepted':' rejected')+' your duel','#/duels')}
  else throw E(403,'Not allowed');s.json({ok:true})}));
app.get('/api/duels',...A,W(async(q,s)=>{const r=await db.collection('duels').where('players','array-contains',q.user.uid).orderBy('createdAt','desc').limit(50).get();s.json(r.docs.map(pub))}));
app.post('/api/admin/duels/:id/verify',needAuth,needAdmin,W(async(q,s)=>{
  const w=str(q.body.winner,128,'Winner'),r=db.doc('duels/'+q.params.id),d=await r.get();if(!d.exists||d.data().status!=='accepted')throw E(409,'Only accepted duels can be verified');
  if(!d.data().players.includes(w))throw E(400,'Winner must be a duel player');
  await r.update({status:'completed',winner:w,verifiedBy:q.user.uid});await log(q.user.uid,'duel.verify',{id:q.params.id});s.json({ok:true})}));

// ---- announcements
app.get('/api/announcements',needAuth,W(async(q,s)=>{const r=await db.collection('announcements').orderBy('pinned','desc').orderBy('createdAt','desc').limit(30).get();s.json(r.docs.map(pub))}));
const ann=b=>({title:str(b.title,120,'Title'),body:str(b.body,5000,'Body'),imageUrl:typeof b.imageUrl==='string'?b.imageUrl:'',pinned:!!b.pinned});
app.post('/api/admin/announcements',needAuth,needAdmin,W(async(q,s)=>{const r=await db.collection('announcements').add({...ann(q.body),createdAt:FV.serverTimestamp()});
  await notify('*','announcement',q.body.title,'#/announcements');await log(q.user.uid,'announcement.create',{id:r.id});s.json({id:r.id})}));
app.put('/api/admin/announcements/:id',needAuth,needAdmin,W(async(q,s)=>{await db.doc('announcements/'+q.params.id).update(ann(q.body));s.json({ok:true})}));
app.delete('/api/admin/announcements/:id',needAuth,needAdmin,W(async(q,s)=>{await db.doc('announcements/'+q.params.id).delete();await log(q.user.uid,'announcement.delete',{id:q.params.id});s.json({ok:true})}));

// ---- notifications ('*' = broadcast)
app.get('/api/notifications',...A,W(async(q,s)=>{
  const [a,b]=await Promise.all(['uid','*'].map(k=>db.collection('notifications').where('uid','==',k==='uid'?q.user.uid:'*').orderBy('at','desc').limit(20).get()));
  s.json([...a.docs,...b.docs].map(pub).sort((x,y)=>(y.at?._seconds||0)-(x.at?._seconds||0)).slice(0,25))}));
app.post('/api/notifications/read',...A,W(async(q,s)=>{const r=await db.collection('notifications').where('uid','==',q.user.uid).where('read','==',false).get();
  const b=db.batch();r.docs.forEach(d=>b.update(d.ref,{read:true}));await b.commit();s.json({ok:true})}));

// ---- reports + admin
app.post('/api/reports',...A,W(async(q,s)=>{await db.collection('reports').add({reporter:q.user.uid,target:str(q.body.target,128,'Player'),reason:str(q.body.reason,500,'Reason'),status:'open',at:FV.serverTimestamp()});s.json({ok:true})}));
app.get('/api/admin/stats',needAuth,needAdmin,W(async(q,s)=>{const c=n=>db.collection(n).count().get().then(x=>x.data().count);
  const [players,results,duels,announcements,reports]=await Promise.all(['users','matchResults','duels','announcements','reports'].map(c));s.json({players,results,duels,announcements,reports})}));
app.get('/api/admin/users',needAuth,needAdmin,W(async(q,s)=>{const t=(q.query.q||'').toLowerCase();
  const r=await db.collection('users').where('usernameLower','>=',t).where('usernameLower','<',t+'\uf8ff').orderBy('usernameLower').limit(30).get();s.json(r.docs.map(pub))}));
app.patch('/api/admin/users/:uid/suspend',needAuth,needAdmin,W(async(q,s)=>{
  if(q.params.uid===q.user.uid)throw E(400,"You can't suspend yourself");const v=!!q.body.suspended;
  await db.doc('users/'+q.params.uid).update({suspended:v});await admin.auth().updateUser(q.params.uid,{disabled:v});await log(q.user.uid,v?'user.suspend':'user.restore',{uid:q.params.uid});s.json({ok:true})}));
app.get('/api/admin/reports',needAuth,needAdmin,W(async(q,s)=>{const r=await db.collection('reports').orderBy('at','desc').limit(50).get();s.json(r.docs.map(pub))}));
app.patch('/api/admin/reports/:id',needAuth,needAdmin,W(async(q,s)=>{await db.doc('reports/'+q.params.id).update({status:'resolved'});s.json({ok:true})}));
// ---- match registration & private rooms (collection: matches; credentials live only in matches/{id}/secret/creds, backend-only)
const mref=id=>db.doc('matches/'+id),R=(m,u)=>db.doc(`matches/${m}/registrations/${u}`);
const mpub=d=>{const{registeredUids,...m}=d.data();return{id:d.id,...m}};
function mfields(b){const f={name:str(b.name,80,'Match name'),date:str(b.date,10,'Date'),time:str(b.time,5,'Time'),lobby:str(b.lobby,60,'Lobby'),
  matchCount:num(b.matchCount,1,50,'Number of matches'),slots:num(b.slots,2,200,'Team slots'),rules:typeof b.rules==='string'?b.rules.slice(0,3000):''};
  if(!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||!/^\d{2}:\d{2}$/.test(f.time))throw E(400,'Enter a valid date and time');f.startAt=f.date+'T'+f.time;return f}
async function member(q,id){const m=await mref(id).get();if(!m.exists)throw E(404,'Match not found');
  if(!q.user.admin){const r=await R(id,q.user.uid).get();if(!r.exists||r.data().status!=='approved')throw E(403,'Only approved players can open this room')}return m}
async function notifyApproved(id,text){const a=await db.collection(`matches/${id}/registrations`).where('status','==','approved').get();await Promise.all(a.docs.map(d=>notify(d.id,'match',text,'#/room/'+id)));return a.size}
app.get('/api/matches',...A,W(async(q,s)=>{
  const r=await db.collection('matches').orderBy('startAt','desc').limit(50).get();
  const mine=r.docs.filter(d=>(d.data().registeredUids||[]).includes(q.user.uid));
  const regs=mine.length?await db.getAll(...mine.map(d=>R(d.id,q.user.uid))):[];
  const st=Object.fromEntries(regs.map(x=>[x.ref.parent.parent.id,x.data()?.status]));
  s.json(r.docs.map(d=>({...mpub(d),myStatus:st[d.id]||null})))}));
app.post('/api/matches/:id/register',...A,W(async(q,s)=>{
  const team=str(q.body.teamName,40,'Team name'),id=q.params.id;let host;
  await db.runTransaction(async t=>{const [m,r]=await t.getAll(mref(id),R(id,q.user.uid));
    if(!m.exists)throw E(404,'Match not found');if(m.data().status!=='open')throw E(409,'Registration is closed for this match');if(r.exists)throw E(409,'You already registered for this match');
    host=m.data().createdBy;
    t.set(r.ref,{uid:q.user.uid,teamName:team,displayName:q.user.profile.displayName,username:q.user.profile.username,gameUid:q.user.profile.gameUid,status:'pending',slot:null,createdAt:FV.serverTimestamp()});
    t.update(m.ref,{registeredUids:FV.arrayUnion(q.user.uid)})});
  if(host)await notify(host,'match',q.user.profile.displayName+' registered for a match','#/manage/'+id);s.json({ok:true})}));
app.get('/api/matches/:id/room',...A,W(async(q,s)=>{const m=await member(q,q.params.id);const st=await mref(m.id).collection('room').doc('state').get();
  s.json({match:mpub(m),room:st.exists?st.data():{published:false,roomId:'WAIT',password:'WAIT'}})}));
app.post('/api/matches/:id/chat',...A,W(async(q,s)=>{await member(q,q.params.id);
  await mref(q.params.id).collection('chat').add({uid:q.user.uid,name:q.user.profile.displayName,admin:q.user.admin,text:str(q.body.text,500,'Message'),createdAt:FV.serverTimestamp()});s.json({ok:true})}));
app.post('/api/matches/:id/proofs',...A,upload.single('image'),W(async(q,s)=>{await member(q,q.params.id);if(!q.file)throw E(400,'Choose a screenshot');
  const url=await up(q.file,'proofs');await mref(q.params.id).collection('proofs').add({uid:q.user.uid,name:q.user.profile.displayName,url,caption:(q.body.caption||'').toString().slice(0,200),createdAt:FV.serverTimestamp()});s.json({url})}));
app.post('/api/matches/:id/message-host',...A,W(async(q,s)=>{const m=await member(q,q.params.id);
  await notify(m.data().createdBy,'match',`${q.user.profile.displayName} (${m.data().name}): ${str(q.body.text,200,'Message')}`,'#/manage/'+m.id);s.json({ok:true})}));
// admin
app.post('/api/admin/matches',needAuth,needAdmin,W(async(q,s)=>{const f=mfields(q.body);
  const r=await db.collection('matches').add({...f,status:'open',approvedCount:0,registeredUids:[],slotList:[],standings:[],createdBy:q.user.uid,createdAt:FV.serverTimestamp()});
  await r.collection('room').doc('state').set({published:false,roomId:'WAIT',password:'WAIT'});
  await notify('*','announcement','New match open for registration: '+f.name,'#/matches');await log(q.user.uid,'match.create',{id:r.id});s.json({id:r.id})}));
app.put('/api/admin/matches/:id',needAuth,needAdmin,W(async(q,s)=>{await mref(q.params.id).update(mfields(q.body));s.json({ok:true})}));
app.patch('/api/admin/matches/:id/status',needAuth,needAdmin,W(async(q,s)=>{if(!['open','closed','live','completed'].includes(q.body.status))throw E(400,'Invalid status');
  await mref(q.params.id).update({status:q.body.status});if(q.body.status==='live')await notifyApproved(q.params.id,'Your match is live');s.json({ok:true})}));
app.get('/api/admin/matches/:id/registrations',needAuth,needAdmin,W(async(q,s)=>{const id=q.params.id;
  const [r,c,st]=await Promise.all([db.collection(`matches/${id}/registrations`).orderBy('createdAt').get(),mref(id).collection('secret').doc('creds').get(),mref(id).collection('room').doc('state').get()]);
  s.json({registrations:r.docs.map(d=>({uid:d.id,...d.data()})),creds:c.exists?c.data():{roomId:'',password:''},published:!!st.data()?.published})}));
app.patch('/api/admin/matches/:id/registrations/:uid',needAuth,needAdmin,W(async(q,s)=>{
  const id=q.params.id,u=q.params.uid,st=q.body.status;if(!['approved','rejected','pending'].includes(st))throw E(400,'Invalid status');
  const slot=q.body.slot===''||q.body.slot==null?null:num(q.body.slot,1,200,'Slot'),team=q.body.teamName?str(q.body.teamName,40,'Team name'):null;
  await db.runTransaction(async t=>{const [m,r]=await t.getAll(mref(id),R(id,u));if(!m.exists||!r.exists)throw E(404,'Registration not found');
    const was=r.data().status==='approved',M=m.data();
    if(st==='approved'){if(!was&&M.approvedCount>=M.slots)throw E(409,'All team slots are filled');
      if(slot){if(slot>M.slots)throw E(400,'Slot is outside this match');const dup=await t.get(db.collection(`matches/${id}/registrations`).where('slot','==',slot));
        if(dup.docs.some(d=>d.id!==u&&d.data().status==='approved'))throw E(409,'Slot '+slot+' is already assigned')}}
    t.update(r.ref,{status:st,slot:st==='approved'?slot:null,...(team?{teamName:team}:{})});
    if(st==='approved'&&!was)t.update(m.ref,{approvedCount:FV.increment(1)});if(st!=='approved'&&was)t.update(m.ref,{approvedCount:FV.increment(-1)})});
  const ap=await db.collection(`matches/${id}/registrations`).where('status','==','approved').get();
  await mref(id).update({slotList:ap.docs.map(d=>({uid:d.id,slot:d.data().slot,teamName:d.data().teamName,name:d.data().displayName})).sort((a,b)=>(a.slot||999)-(b.slot||999))});
  await notify(u,'match','Your match registration was '+st,'#/room/'+id);s.json({ok:true})}));
app.put('/api/admin/matches/:id/credentials',needAuth,needAdmin,W(async(q,s)=>{
  const id=q.params.id,pub=!!q.body.publish,ok=(v,n)=>pub?str(v,60,n):(typeof v==='string'?v.trim().slice(0,60):'');
  const roomId=ok(q.body.roomId,'Room ID'),password=ok(q.body.password,'Password'),sr=mref(id).collection('room').doc('state');
  if(!(await mref(id).get()).exists)throw E(404,'Match not found');const was=!!(await sr.get()).data()?.published;
  await mref(id).collection('secret').doc('creds').set({roomId,password});
  await sr.set(pub?{published:true,roomId,password,updatedAt:FV.serverTimestamp()}:{published:false,roomId:'WAIT',password:'WAIT',updatedAt:FV.serverTimestamp()});
  if(pub)await notifyApproved(id,was?'Room ID and password were updated':'Room ID and password are now available');
  await log(q.user.uid,pub?'room.publish':'room.hide',{id});s.json({ok:true})}));
app.post('/api/admin/matches/:id/notify',needAuth,needAdmin,W(async(q,s)=>s.json({sent:await notifyApproved(q.params.id,str(q.body.text,200,'Message'))})));
app.put('/api/admin/matches/:id/standings',needAuth,needAdmin,W(async(q,s)=>{
  const rows=(Array.isArray(q.body.rows)?q.body.rows:[]).slice(0,200).map(r=>({slot:num(r.slot,1,200,'Slot'),teamName:str(r.teamName,40,'Team'),kills:num(r.kills,0,1000,'Kills'),points:num(r.points,-1000,100000,'Points')})).sort((a,b)=>b.points-a.points||b.kills-a.kills);
  await mref(q.params.id).update({standings:rows});s.json({ok:true})}));

app.get('/health',(q,s)=>s.json({ok:true}));
app.use((e,q,s,n)=>s.status(e.status||400).json({error:e.message||'Bad request'}));
app.listen(process.env.PORT||3000);
