// Katuo Control Cloud API: never place Discord/Bot credentials in GitHub Pages.
const DISCORD = 'https://discord.com/api/v10';
const encoder = new TextEncoder();
function now() { return Math.floor(Date.now()/1000); }
function json(data, status=200, headers={}) { return new Response(JSON.stringify(data), {status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers}}); }
function err(message,status=400) { return json({error:message},status); }
function random() { const bytes=new Uint8Array(32);crypto.getRandomValues(bytes);return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''); }
async function sha(t){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(t)))).map(x=>x.toString(16).padStart(2,'0')).join('');}
async function enc(t,k){const iv=crypto.getRandomValues(new Uint8Array(12));const key=await crypto.subtle.importKey('raw',Uint8Array.from(k.match(/.{2}/g).map(x=>parseInt(x,16))),{name:'AES-GCM'},false,['encrypt']);const value=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(t)));return Array.from([...iv,...value],x=>x.toString(16).padStart(2,'0')).join('');}
async function dec(t,k){const raw=Uint8Array.from(t.match(/.{2}/g).map(x=>parseInt(x,16)));const key=await crypto.subtle.importKey('raw',Uint8Array.from(k.match(/.{2}/g).map(x=>parseInt(x,16))),{name:'AES-GCM'},false,['decrypt']);return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:raw.slice(0,12)},key,raw.slice(12)));}
async function authSession(request,env){const h=request.headers.get('authorization')||'';if(!h.startsWith('Bearer '))return null;const token=h.slice(7);if(!/^[a-f0-9]{64}$/.test(token))return null;const row=await env.DB.prepare('SELECT * FROM sessions WHERE session_hash=? AND expires_at>?').bind(await sha(token),now()).first();return row||null;}
async function membership(session,env){if(now()>=session.token_expires_at)throw new Error('SESSION_EXPIRED');const access=await dec(session.access_cipher,env.TOKEN_ENC_KEY);const r=await fetch(DISCORD+'/users/@me/guilds',{headers:{authorization:'Bearer '+access}});if(!r.ok)throw new Error('DISCORD_AUTH_EXPIRED');return r.json();}
function isManager(g){const perm=BigInt(g.permissions||'0');return Boolean(g.owner||(perm&8n)||(perm&32n));}
async function guildAccess(session,env,id,admin=false){const guilds=await membership(session,env);const guild=guilds.find(g=>g.id===id);if(!guild)throw new Error('NOT_IN_SERVER');if(admin&&!isManager(guild))throw new Error('ADMIN_REQUIRED');return guild;}
function cors(req,env){const origin=req.headers.get('origin');return origin===env.SITE_ORIGIN?{'access-control-allow-origin':origin,'access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS','vary':'origin'}:{};}
function setLoginCookie(value,maxAge){return `katuo_oauth_state=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;}
function getCookie(req,name){const part=(req.headers.get('cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));return part?part.slice(name.length+1):'';}
function redirect(url,cookie){return new Response(null,{status:302,headers:{location:url,'cache-control':'no-store',...(cookie?{'set-cookie':cookie}:{})}});}
async function botAllowed(req,env){const auth=req.headers.get('authorization')||'';const expected='Bearer '+String(env.BOT_SYNC_SECRET||'');if(!env.BOT_SYNC_SECRET||auth.length!==expected.length)return false;let diff=0;for(let i=0;i<auth.length;i++)diff|=auth.charCodeAt(i)^expected.charCodeAt(i);return diff===0;}
function legalId(v){return typeof v==='string'&&/^\d{15,22}$/.test(v);}
function int(v,min,max,defaultValue=0){const n=Number(v);return Number.isSafeInteger(n)&&n>=min&&n<=max?n:defaultValue;}
async function bodyJSON(req,max=750000){if(Number(req.headers.get('content-length')||0)>max)throw new Error('BODY_TOO_LARGE');const body=await req.text();if(body.length>max)throw new Error('BODY_TOO_LARGE');return JSON.parse(body);}
async function handleBot(req,env,p){if(!await botAllowed(req,env))return err('Unauthorized bot',401);
 await ensureV3Schema(env);
 if(p==='/api/bot/sync'&&req.method==='POST'){
  const d=await bodyJSON(req);if(!legalId(d.guild_id)||!Array.isArray(d.users)||d.users.length>100||!Array.isArray(d.achievements)||d.achievements.length>200||!Array.isArray(d.grants)||d.grants.length>400||!Array.isArray(d.cases)||d.cases.length>200)return err('Invalid sync data');
  const gid=d.guild_id,t=now(),statements=[];
  if(d.catalog_full===true){
    // A full catalog snapshot permits removals to propagate to the website.
    statements.push(env.DB.prepare('DELETE FROM achievement_grants WHERE guild_id=?').bind(gid));
    statements.push(env.DB.prepare('DELETE FROM achievements WHERE guild_id=?').bind(gid));
  }
  statements.push(env.DB.prepare('INSERT INTO guilds(guild_id,name,member_count,xp_enabled,cooldown_seconds,announce_levelup,synced_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET name=excluded.name,member_count=excluded.member_count,xp_enabled=excluded.xp_enabled,cooldown_seconds=excluded.cooldown_seconds,announce_levelup=excluded.announce_levelup,synced_at=excluded.synced_at').bind(gid,String(d.guild_name||'Discord Server').slice(0,100),int(d.member_count,0,100000000,0),Number(Boolean(d.settings?.enabled)),int(d.settings?.cooldown_seconds,10,3600,60),Number(Boolean(d.settings?.announce_levelup)),t));
  for(const u of d.users){if(!legalId(String(u.user_id)))continue;statements.push(env.DB.prepare('INSERT INTO user_xp(guild_id,user_id,display_name,xp,message_count) VALUES(?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET display_name=excluded.display_name,xp=excluded.xp,message_count=excluded.message_count').bind(gid,String(u.user_id),String(u.display_name||'Unknown').slice(0,80),int(u.xp,0,1000000000000),int(u.message_count,0,1000000000)));}
  for(const a of d.achievements){if(!Number.isSafeInteger(Number(a.id)))continue;statements.push(env.DB.prepare('INSERT INTO achievements(guild_id,badge_id,name,description,condition_type,required_xp,required_level,rarity,category,is_secret,icon,image_url,reward_role_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild_id,badge_id) DO UPDATE SET name=excluded.name,description=excluded.description,condition_type=excluded.condition_type,required_xp=excluded.required_xp,required_level=excluded.required_level,rarity=excluded.rarity,category=excluded.category,is_secret=excluded.is_secret,icon=excluded.icon,image_url=excluded.image_url,reward_role_id=excluded.reward_role_id').bind(gid,int(a.id,1,100000000),String(a.name||'Achievement').slice(0,100),String(a.description||'').slice(0,500),['xp','level','manual'].includes(a.condition_type)?a.condition_type:'manual',int(a.required_xp,0,1000000000000),int(a.required_level,0,100000),String(a.rarity||'common').slice(0,32),String(a.category||'level').slice(0,32),a.is_secret?1:0,String(a.icon||'').slice(0,50),String(a.image_url||'').slice(0,300),String(a.reward_role_id||'0').slice(0,22)));}
  for(const g of d.grants){if(!legalId(String(g.user_id)))continue;statements.push(env.DB.prepare('INSERT OR IGNORE INTO achievement_grants(guild_id,user_id,badge_id,unlocked_at) VALUES(?,?,?,?)').bind(gid,String(g.user_id),int(g.achievement_id,1,100000000),int(g.unlocked_at,0,4102444800)));}
  for(const c of d.cases){if(!legalId(String(c.user_id)))continue;statements.push(env.DB.prepare('INSERT INTO moderation_cases(guild_id,case_id,user_id,moderator_id,action,reason,created_at,quantity,voided_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild_id,case_id) DO UPDATE SET voided_at=excluded.voided_at,reason=excluded.reason,expires_at=excluded.expires_at').bind(gid,int(c.case_id,1,100000000),String(c.user_id),String(c.moderator_id||'0'),String(c.action||'unknown').slice(0,40),String(c.reason||'').slice(0,900),String(c.created_at||''),int(c.quantity,1,999,1),c.voided_at||null,c.expires_at||null));}
  if(Number.isInteger(d.settings?.xp_min)&&Number.isInteger(d.settings?.xp_max)){
   const lo=int(d.settings.xp_min,1,1000,15),hi=int(d.settings.xp_max,lo,1000,25);
   statements.push(env.DB.prepare('INSERT INTO guild_level_config(guild_id,xp_min,xp_max) VALUES(?,?,?) ON CONFLICT(guild_id) DO UPDATE SET xp_min=excluded.xp_min,xp_max=excluded.xp_max').bind(gid,lo,hi));
  }
  if(d.configuration_sync===true){
   const fields=['rules_channel_id','welcome_channel_id','log_channel_id','mod_notify_channel_id','achievement_notify_channel_id'];
   const setup=d.setup||{};
   const ids=fields.map(k=>legalId(String(setup[k]||''))?String(setup[k]):'0');
   statements.push(env.DB.prepare(`INSERT INTO guild_setup(guild_id,${fields.join(',')},welcome_enabled,goodbye_enabled,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET ${fields.map(k=>k+'=excluded.'+k).join(',')},welcome_enabled=excluded.welcome_enabled,goodbye_enabled=excluded.goodbye_enabled,updated_at=excluded.updated_at`).bind(gid,...ids,Number(setup.welcome_enabled!==false),Number(setup.goodbye_enabled!==false),t));
   if(!Array.isArray(d.channels)||d.channels.length>250||!Array.isArray(d.auto_replies)||d.auto_replies.length>60||!Array.isArray(d.custom_commands)||d.custom_commands.length>60)return err('Invalid configuration snapshot');
   statements.push(env.DB.prepare('DELETE FROM guild_channels WHERE guild_id=?').bind(gid));
   for(const c of d.channels){if(!legalId(String(c.id)))continue;statements.push(env.DB.prepare('INSERT INTO guild_channels(guild_id,channel_id,name,category,position) VALUES(?,?,?,?,?)').bind(gid,String(c.id),String(c.name||'channel').slice(0,100),String(c.category||'').slice(0,100),int(c.position,0,100000)));}
   statements.push(env.DB.prepare('DELETE FROM auto_replies WHERE guild_id=?').bind(gid));
   for(const r of d.auto_replies){if(typeof r.phrase!=='string'||r.phrase.length<2||r.phrase.length>100)continue;statements.push(env.DB.prepare('INSERT INTO auto_replies(guild_id,phrase,response,enabled,channel_id,match_mode,cooldown_seconds) VALUES(?,?,?,?,?,?,?)').bind(gid,r.phrase,String(r.response||'').slice(0,1800),Number(Boolean(r.enabled)),legalId(String(r.channel_id))?String(r.channel_id):'0',['exact','starts_with','contains'].includes(r.match_mode)?r.match_mode:'contains',int(r.cooldown_seconds,10,3600,60)));}
   statements.push(env.DB.prepare('DELETE FROM custom_commands WHERE guild_id=?').bind(gid));
   for(const c of d.custom_commands){if(!/^[a-z0-9_-]{2,28}$/.test(String(c.name)))continue;statements.push(env.DB.prepare('INSERT INTO custom_commands(guild_id,name,response) VALUES(?,?,?)').bind(gid,c.name,String(c.response||'').slice(0,1800)));}
   statements.push(env.DB.prepare('INSERT INTO guild_features(guild_id,auto_reply_enabled) VALUES(?,?) ON CONFLICT(guild_id) DO UPDATE SET auto_reply_enabled=excluded.auto_reply_enabled').bind(gid,Number(d.features?.auto_reply!==false)));
   // V3: copy authoritative Bot config only when the Bot explicitly sends a snapshot.
   if(d.roles!==undefined){
   if(!Array.isArray(d.roles)||d.roles.length>250||!Array.isArray(d.level_rewards)||d.level_rewards.length>50)return err('Invalid role snapshot');
   statements.push(env.DB.prepare('DELETE FROM guild_roles WHERE guild_id=?').bind(gid));
   for(const role of d.roles){if(!legalId(role.id))continue;statements.push(env.DB.prepare('INSERT INTO guild_roles(guild_id,role_id,name,position,color,manageable) VALUES(?,?,?,?,?,?)').bind(gid,role.id,String(role.name||'Role').slice(0,100),int(role.position,0,100000),String(role.color||'').slice(0,30),Number(Boolean(role.manageable))));}
   statements.push(env.DB.prepare('DELETE FROM level_role_rewards WHERE guild_id=?').bind(gid));
   for(const role of d.level_rewards){if(!legalId(String(role.role_id))||!Number.isInteger(role.level)||role.level<1||role.level>1000)continue;statements.push(env.DB.prepare('INSERT INTO level_role_rewards(guild_id,level,role_id) VALUES(?,?,?)').bind(gid,role.level,String(role.role_id)));}
   const rr=d.rules||{};
   statements.push(env.DB.prepare('INSERT INTO guild_rules(guild_id,text,version,message_id) VALUES(?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET text=excluded.text,version=excluded.version,message_id=excluded.message_id').bind(gid,String(rr.text||'').slice(0,3500),int(rr.version,0,1000000),legalId(String(rr.message_id))?String(rr.message_id):'0'));
   statements.push(env.DB.prepare('INSERT INTO guild_verification(guild_id,verified_role_id,welcome_text,goodbye_text) VALUES(?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET verified_role_id=excluded.verified_role_id,welcome_text=excluded.welcome_text,goodbye_text=excluded.goodbye_text').bind(gid,legalId(String(setup.verified_role_id))?String(setup.verified_role_id):'0',String(setup.welcome_text||'').slice(0,900),String(setup.goodbye_text||'').slice(0,900)));
   const am=d.automod||{},fieldsAm=['enabled','flood_enabled','flood_count','flood_seconds','duplicate_enabled','duplicate_count','duplicate_seconds','invite_enabled','action','timeout_minutes'];
   statements.push(env.DB.prepare('INSERT INTO guild_automod(guild_id,'+fieldsAm.join(',')+') VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild_id) DO UPDATE SET '+fieldsAm.map(k=>k+'=excluded.'+k).join(',')).bind(gid,...fieldsAm.map(k=>k==='action'?(['delete','timeout'].includes(am.action)?am.action:'delete'):int(am[k],0,10080,0))));
   } // V3 snapshot available
  }
  await env.DB.batch(statements);return json({ok:true,users:d.users.length,items:statements.length});
 }
 if(p==='/api/bot/jobs'&&req.method==='GET'){
   const jobs=await env.DB.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created_at ASC LIMIT 20").all();return json({jobs:(jobs.results||[]).map(x=>({id:x.id,guild_id:x.guild_id,actor_id:x.actor_id,action:x.action,payload:JSON.parse(x.payload)}))});
 }
 const match=p.match(/^\/api\/bot\/jobs\/([a-f0-9-]+)\/result$/);if(match&&req.method==='POST'){
   const d=await bodyJSON(req,2000);const status=d.ok?'done':'failed';await env.DB.prepare("UPDATE jobs SET status=?,result=?,finished_at=? WHERE id=? AND status='queued'").bind(status,String(d.result||'').slice(0,500),now(),match[1]).run();return json({ok:true});
 }
 return err('Not found',404);
}
async function queueJob(env,gid,actor,action,payload){const id=crypto.randomUUID();await env.DB.prepare('INSERT INTO jobs(id,guild_id,actor_id,action,payload,created_at) VALUES(?,?,?,?,?,?)').bind(id,gid,actor,action,JSON.stringify(payload),now()).run();return json({queued:true,job_id:id},202);}
async function handleAuthorized(req,env,p,session){if(p==='/api/me'&&req.method==='GET')return json({user:{id:session.discord_id,username:session.username,avatar:session.avatar}});
 if(p==='/api/logout'&&req.method==='POST'){await env.DB.prepare('DELETE FROM sessions WHERE session_hash=?').bind(session.session_hash).run();return json({ok:true});}
 const membershipList=await membership(session,env);
 if(p==='/api/servers'&&req.method==='GET'){
   const known=await env.DB.prepare('SELECT * FROM guilds ORDER BY name LIMIT 200').all();const filtered=(known.results||[]).map(row=>{const g=membershipList.find(m=>m.id===row.guild_id);return g?{id:row.guild_id,name:row.name,member_count:row.member_count,managed:isManager(g),last_sync:row.synced_at}:null;}).filter(Boolean);return json({servers:filtered});
 }
 const m=p.match(/^\/api\/servers\/(\d{15,22})\/(overview|leaderboard|achievements|cases|settings|jobs|setup|autoreplies|customcommands|rules|levelrewards|achievementroles|automod)$/);if(!m)return err('Not found',404);
 const gid=m[1],view=m[2],owned=membershipList.find(g=>g.id===gid);if(!owned)return err('Server access denied',403);
 const managed=isManager(owned);if(['cases','settings','jobs','setup','autoreplies','customcommands','rules','levelrewards','achievementroles','automod'].includes(view)&&!managed)return err('Admin access required',403);
 const valid=await env.DB.prepare('SELECT * FROM guilds WHERE guild_id=?').bind(gid).first();if(!valid)return err('Bot is not synced to this server yet',404);
 if(view==='overview'&&req.method==='GET'){
  const me=await env.DB.prepare('SELECT * FROM user_xp WHERE guild_id=? AND user_id=?').bind(gid,session.discord_id).first();const xp=me?.xp||0;const rank=me?await env.DB.prepare('SELECT COUNT(*) AS c FROM user_xp WHERE guild_id=? AND (xp>? OR (xp=? AND user_id<?))').bind(gid,xp,xp,session.discord_id).first():null;
  const counts=await env.DB.prepare('SELECT COUNT(*) AS c FROM user_xp WHERE guild_id=?').bind(gid).first();const badges=await env.DB.prepare('SELECT COUNT(*) AS c FROM achievement_grants WHERE guild_id=? AND user_id=?').bind(gid,session.discord_id).first();
  return json({server:valid,admin:managed,me:{xp,level:getLevel(xp),rank:rank?rank.c+1:null,message_count:me?.message_count||0,badges:badges.c},tracked_users:counts.c});
 }
 if(view==='leaderboard'&&req.method==='GET'){
  const rows=await env.DB.prepare('SELECT user_id,display_name,xp,message_count FROM user_xp WHERE guild_id=? ORDER BY xp DESC,user_id ASC LIMIT 100').bind(gid).all();return json({rows:(rows.results||[]).map((r,i)=>({...r,level:getLevel(r.xp),rank:i+1}))});
 }
 if(view==='achievements'&&req.method==='GET'){
  const rows=await env.DB.prepare('SELECT a.*,g.unlocked_at FROM achievements a LEFT JOIN achievement_grants g ON g.guild_id=a.guild_id AND g.badge_id=a.badge_id AND g.user_id=? WHERE a.guild_id=? ORDER BY a.badge_id').bind(session.discord_id,gid).all();return json({rows:(rows.results||[]).map(a=>(a.is_secret&&!managed&&!a.unlocked_at)?{badge_id:a.badge_id,name:'???',description:'シークレット実績',rarity:'secret',category:'secret',hidden:true,unlocked_at:null}:{...a,hidden:false})});
 }
 if(view==='cases'&&req.method==='GET'){const cases=await env.DB.prepare('SELECT * FROM moderation_cases WHERE guild_id=? ORDER BY case_id DESC LIMIT 100').bind(gid).all();return json({rows:cases.results||[]});}
 if(view==='settings'){
   if(req.method==='GET'){
     const xp=await env.DB.prepare('SELECT xp_min,xp_max FROM guild_level_config WHERE guild_id=?').bind(gid).first();
     return json({enabled:Boolean(valid.xp_enabled),cooldown_seconds:valid.cooldown_seconds,announce_levelup:Boolean(valid.announce_levelup),xp_min:xp?.xp_min??15,xp_max:xp?.xp_max??25,synced_at:valid.synced_at});
   }
   if(req.method==='PATCH'){
     const b=await bodyJSON(req,1000);const payload={};for(const k of ['enabled','announce_levelup'])if(Object.hasOwn(b,k)){if(typeof b[k]!=='boolean')return err('Invalid '+k);payload[k]=b[k];}
     if(Object.hasOwn(b,'cooldown_seconds')){if(!Number.isInteger(b.cooldown_seconds)||b.cooldown_seconds<10||b.cooldown_seconds>3600)return err('Cooldown must be 10 to 3600');payload.cooldown_seconds=b.cooldown_seconds;}
     for(const k of ['xp_min','xp_max'])if(Object.hasOwn(b,k)){
       if(!Number.isInteger(b[k])||b[k]<1||b[k]>1000)return err('XP amount must be between 1 and 1000');payload[k]=b[k];
     }
     if(Object.hasOwn(payload,'xp_min')||Object.hasOwn(payload,'xp_max')){
       const prev=await env.DB.prepare('SELECT xp_min,xp_max FROM guild_level_config WHERE guild_id=?').bind(gid).first();
       if((payload.xp_min??prev?.xp_min??15)>(payload.xp_max??prev?.xp_max??25))return err('XP minimum cannot exceed maximum');
     }
     if(!Object.keys(payload).length)return err('No settings provided');
     const id=crypto.randomUUID();await env.DB.prepare('INSERT INTO jobs(id,guild_id,actor_id,action,payload,created_at) VALUES(?,?,?,?,?,?)').bind(id,gid,session.discord_id,'level_settings',JSON.stringify(payload),now()).run();return json({queued:true,job_id:id},202);
   }
 }
 if(view==='setup'){
   if(req.method==='GET'){
     const conf=await env.DB.prepare('SELECT * FROM guild_setup WHERE guild_id=?').bind(gid).first();
     const channels=await env.DB.prepare('SELECT channel_id AS id,name,category,position FROM guild_channels WHERE guild_id=? ORDER BY category,position,name').bind(gid).all();
     const verification=await env.DB.prepare('SELECT * FROM guild_verification WHERE guild_id=?').bind(gid).first();
     const roles=await env.DB.prepare('SELECT role_id AS id,name,position,color,manageable FROM guild_roles WHERE guild_id=? ORDER BY position DESC,name').bind(gid).all();
     return json({config:{...(conf||{}),...(verification||{})},channels:channels.results||[],roles:roles.results||[],synced_at:valid.synced_at});
   }
   if(req.method==='PATCH'){
     const b=await bodyJSON(req,2500),fields=['rules_channel_id','welcome_channel_id','log_channel_id','mod_notify_channel_id','achievement_notify_channel_id'];
     const allowed=[...fields,'welcome_enabled','goodbye_enabled','verified_role_id','welcome_text','goodbye_text'];
     if(!Object.keys(b).length||Object.keys(b).some(k=>!allowed.includes(k)))return err('Unknown setup field');
     const channels=await env.DB.prepare('SELECT channel_id FROM guild_channels WHERE guild_id=?').bind(gid).all();const ids=new Set((channels.results||[]).map(x=>x.channel_id));
     for(const [k,v] of Object.entries(b)){
       if(fields.includes(k)&&!(typeof v==='string'&&(v==='0'||ids.has(v))))return err('Select a valid channel');
       if(k==='verified_role_id'){if(typeof v!=='string'||!(v==='0'||legalId(v)))return err('Invalid verified role');if(v!=='0'){const r=await env.DB.prepare('SELECT manageable FROM guild_roles WHERE guild_id=? AND role_id=?').bind(gid,v).first();if(!r?.manageable)return err('Role cannot be assigned by Bot');}continue;}
       if(k==='welcome_text'||k==='goodbye_text'){if(typeof v!=='string'||v.length>900)return err('Invalid message');continue;}
       if(!fields.includes(k)&&typeof v!=='boolean')return err('Invalid toggle');
     }
     return queueJob(env,gid,session.discord_id,'setup_channels',b);
   }
 }
 if(view==='autoreplies'){
   if(req.method==='GET'){
     const features=await env.DB.prepare('SELECT * FROM guild_features WHERE guild_id=?').bind(gid).first();
     const rows=await env.DB.prepare('SELECT phrase,response,enabled,channel_id,match_mode,cooldown_seconds FROM auto_replies WHERE guild_id=? ORDER BY phrase LIMIT 60').bind(gid).all();
     const channels=await env.DB.prepare('SELECT channel_id AS id,name,category FROM guild_channels WHERE guild_id=? ORDER BY category,position,name').bind(gid).all();
     return json({enabled:!features||Boolean(features.auto_reply_enabled),rows:rows.results||[],channels:channels.results||[]});
   }
   if(req.method==='PATCH'){
     const b=await bodyJSON(req,500);if(Object.keys(b).length!==1||typeof b.enabled!=='boolean')return err('Invalid setting');
     return queueJob(env,gid,session.discord_id,'feature_toggle',{name:'auto_reply',enabled:b.enabled});
   }
   if(req.method==='POST'){
     const b=await bodyJSON(req,5000),phrase=String(b.phrase||'').trim(),response=String(b.response||'');
     if(phrase.length<2||phrase.length>100||response.length<1||response.length>1800)return err('Invalid phrase or response');
     if(!['contains','exact','starts_with'].includes(b.match_mode))return err('Invalid match mode');
     if(!Number.isInteger(b.cooldown_seconds)||b.cooldown_seconds<10||b.cooldown_seconds>3600||typeof b.enabled!=='boolean')return err('Invalid settings');
     const channel=b.channel_id;if(typeof channel!=='string')return err('Invalid channel');
     if(channel!=='0'){
       const found=await env.DB.prepare('SELECT channel_id FROM guild_channels WHERE guild_id=? AND channel_id=?').bind(gid,channel).first();if(!found)return err('Unknown channel');
     }
     return queueJob(env,gid,session.discord_id,'autoreply_upsert',{phrase,response,enabled:b.enabled,match_mode:b.match_mode,cooldown_seconds:b.cooldown_seconds,channel_id:channel});
   }
   if(req.method==='DELETE'){
     const b=await bodyJSON(req,500);if(typeof b.phrase!=='string'||b.phrase.length<2||b.phrase.length>100)return err('Invalid phrase');
     return queueJob(env,gid,session.discord_id,'autoreply_remove',{phrase:b.phrase});
   }
 }
 if(view==='customcommands'){
   if(req.method==='GET'){
     const rows=await env.DB.prepare('SELECT name,response FROM custom_commands WHERE guild_id=? ORDER BY name LIMIT 60').bind(gid).all();
     return json({rows:rows.results||[]});
   }
   if(req.method==='POST'){
     const b=await bodyJSON(req,4000);if(!/^[a-z0-9_-]{2,28}$/.test(b.name||'')||typeof b.response!=='string'||b.response.length<1||b.response.length>1800)return err('Invalid custom command');
     return queueJob(env,gid,session.discord_id,'custom_upsert',{name:b.name,response:b.response});
   }
   if(req.method==='DELETE'){
     const b=await bodyJSON(req,500);if(!/^[a-z0-9_-]{2,28}$/.test(b.name||''))return err('Invalid command name');
     return queueJob(env,gid,session.discord_id,'custom_remove',{name:b.name});
   }
 }
 if(view==='rules'){
   if(req.method==='GET'){
     const rules=await env.DB.prepare('SELECT text,version,message_id FROM guild_rules WHERE guild_id=?').bind(gid).first();
     const settings=await env.DB.prepare('SELECT rules_channel_id FROM guild_setup WHERE guild_id=?').bind(gid).first();
     const verified=await env.DB.prepare('SELECT verified_role_id FROM guild_verification WHERE guild_id=?').bind(gid).first();
     const channels=await env.DB.prepare('SELECT channel_id AS id,name,category FROM guild_channels WHERE guild_id=? ORDER BY category,name').bind(gid).all();
     const roles=await env.DB.prepare('SELECT role_id AS id,name,manageable FROM guild_roles WHERE guild_id=? ORDER BY position DESC').bind(gid).all();
     return json({rules:rules||{},rules_channel_id:settings?.rules_channel_id||'0',verified_role_id:verified?.verified_role_id||'0',channels:channels.results||[],roles:roles.results||[]});
   }
   if(req.method==='POST'){
     const b=await bodyJSON(req,7000);if(Object.keys(b).length!==4||typeof b.text!=='string'||b.text.trim().length<1||b.text.length>3500||typeof b.publish!=='boolean'||!(b.channel_id==='0'||legalId(b.channel_id))||!(b.verified_role_id==='0'||legalId(b.verified_role_id)))return err('Invalid rule configuration');
     if(b.channel_id!=='0'){const ch=await env.DB.prepare('SELECT 1 FROM guild_channels WHERE guild_id=? AND channel_id=?').bind(gid,b.channel_id).first();if(!ch)return err('Channel not found');}
     if(b.verified_role_id!=='0'){const role=await env.DB.prepare('SELECT manageable FROM guild_roles WHERE guild_id=? AND role_id=?').bind(gid,b.verified_role_id).first();if(!role?.manageable)return err('Role cannot be assigned by Bot');}
     if(b.publish&&(b.channel_id==='0'||b.verified_role_id==='0'))return err('Select both a channel and role before publishing');
     return queueJob(env,gid,session.discord_id,b.publish?'rules_publish':'rules_save',
          {text:b.text,channel_id:b.channel_id,verified_role_id:b.verified_role_id});
   }
 }
 if(view==='levelrewards'){
   if(req.method==='GET'){
     const rewards=await env.DB.prepare('SELECT level,role_id FROM level_role_rewards WHERE guild_id=? ORDER BY level').bind(gid).all();
     const roles=await env.DB.prepare('SELECT role_id AS id,name,manageable FROM guild_roles WHERE guild_id=? ORDER BY position DESC').bind(gid).all();
     return json({rows:rewards.results||[],roles:roles.results||[]});
   }
   if(req.method==='POST'){
     const b=await bodyJSON(req,1500);if(Object.keys(b).length!==2||!Number.isInteger(b.level)||b.level<1||b.level>1000||!legalId(b.role_id))return err('Invalid level or role');
     const role=await env.DB.prepare('SELECT manageable FROM guild_roles WHERE guild_id=? AND role_id=?').bind(gid,b.role_id).first();if(!role?.manageable)return err('Role is not assignable by Bot');
     return queueJob(env,gid,session.discord_id,'level_reward_set',{level:b.level,role_id:b.role_id});
   }
   if(req.method==='DELETE'){
     const b=await bodyJSON(req,400);if(Object.keys(b).length!==1||!Number.isInteger(b.level)||b.level<1||b.level>1000)return err('Invalid level');
     return queueJob(env,gid,session.discord_id,'level_reward_remove',{level:b.level});
   }
 }
 if(view==='achievementroles'){
   if(req.method==='GET'){
     const badges=await env.DB.prepare('SELECT badge_id AS id,name,reward_role_id,condition_type FROM achievements WHERE guild_id=? ORDER BY badge_id LIMIT 200').bind(gid).all();
     const roles=await env.DB.prepare('SELECT role_id AS id,name,manageable FROM guild_roles WHERE guild_id=? ORDER BY position DESC').bind(gid).all();
     return json({rows:badges.results||[],roles:roles.results||[]});
   }
   if(req.method==='PATCH'){
     const b=await bodyJSON(req,600);if(Object.keys(b).length!==2||!Number.isInteger(b.badge_id)||b.badge_id<1||!(b.role_id==='0'||legalId(b.role_id)))return err('Invalid badge or role');
     if(b.role_id!=='0'){const role=await env.DB.prepare('SELECT manageable FROM guild_roles WHERE guild_id=? AND role_id=?').bind(gid,b.role_id).first();if(!role?.manageable)return err('Role is not assignable by Bot');}
     return queueJob(env,gid,session.discord_id,'achievement_role_set',{badge_id:b.badge_id,role_id:b.role_id});
   }
 }
 if(view==='automod'){
   if(req.method==='GET')return json({config:(await env.DB.prepare('SELECT * FROM guild_automod WHERE guild_id=?').bind(gid).first())||{}});
   if(req.method==='PATCH'){
     const b=await bodyJSON(req,1800);const booleanFields=['enabled','flood_enabled','duplicate_enabled','invite_enabled'];
     const numeric={flood_count:[2,20],duplicate_count:[2,20],flood_seconds:[2,120],duplicate_seconds:[2,120],timeout_minutes:[1,10080]};
     if(!Object.keys(b).length||Object.keys(b).some(k=>![...booleanFields,...Object.keys(numeric),'action'].includes(k)))return err('Unknown automod field');
     for(const [k,v] of Object.entries(b)){
       if(booleanFields.includes(k)&&typeof v!=='boolean')return err('Invalid '+k);
       if(numeric[k]&&(!Number.isInteger(v)||v<numeric[k][0]||v>numeric[k][1]))return err('Invalid '+k);
       if(k==='action'&&!['delete','timeout'].includes(v))return err('Invalid action');
     }
     return queueJob(env,gid,session.discord_id,'automod_settings',b);
   }
 }
 if(view==='jobs'&&req.method==='GET'){const rows=await env.DB.prepare('SELECT id,action,payload,status,result,created_at FROM jobs WHERE guild_id=? AND actor_id=? ORDER BY created_at DESC LIMIT 15').bind(gid,session.discord_id).all();return json({rows:rows.results||[]});}
 return err('Not found',404);
}

// Create-only migration; checks D1 for missing V2/V3 management tables.
// Never drops or replaces user XP, achievements, cases or OAuth data.
// Safe to repeat, including when an earlier migration was only partially applied.
const managementDDL=["CREATE TABLE IF NOT EXISTS guild_setup (\n guild_id TEXT PRIMARY KEY,\n rules_channel_id TEXT NOT NULL DEFAULT '0',\n welcome_channel_id TEXT NOT NULL DEFAULT '0',\n log_channel_id TEXT NOT NULL DEFAULT '0',\n mod_notify_channel_id TEXT NOT NULL DEFAULT '0',\n achievement_notify_channel_id TEXT NOT NULL DEFAULT '0',\n welcome_enabled INTEGER NOT NULL DEFAULT 1,\n goodbye_enabled INTEGER NOT NULL DEFAULT 1,\n updated_at INTEGER NOT NULL DEFAULT 0\n)","CREATE TABLE IF NOT EXISTS guild_channels (\n guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,\n name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',\n position INTEGER NOT NULL DEFAULT 0,\n PRIMARY KEY (guild_id, channel_id)\n)","CREATE TABLE IF NOT EXISTS auto_replies (\n guild_id TEXT NOT NULL, phrase TEXT NOT NULL, response TEXT NOT NULL,\n enabled INTEGER NOT NULL DEFAULT 1, channel_id TEXT NOT NULL DEFAULT '0',\n match_mode TEXT NOT NULL DEFAULT 'contains',cooldown_seconds INTEGER NOT NULL DEFAULT 60,\n PRIMARY KEY (guild_id,phrase)\n)","CREATE TABLE IF NOT EXISTS custom_commands (\n guild_id TEXT NOT NULL,name TEXT NOT NULL,response TEXT NOT NULL,\n PRIMARY KEY (guild_id,name)\n)","CREATE TABLE IF NOT EXISTS guild_features (\n guild_id TEXT PRIMARY KEY, auto_reply_enabled INTEGER NOT NULL DEFAULT 1\n)","CREATE TABLE IF NOT EXISTS guild_roles (\n guild_id TEXT NOT NULL,role_id TEXT NOT NULL,name TEXT NOT NULL,\n position INTEGER NOT NULL DEFAULT 0,color TEXT NOT NULL DEFAULT '',\n manageable INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(guild_id,role_id))","CREATE TABLE IF NOT EXISTS guild_verification (\n guild_id TEXT PRIMARY KEY,verified_role_id TEXT NOT NULL DEFAULT '0',\n welcome_text TEXT NOT NULL DEFAULT '',goodbye_text TEXT NOT NULL DEFAULT '')","CREATE TABLE IF NOT EXISTS guild_rules (\n guild_id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '',\n version INTEGER NOT NULL DEFAULT 0, message_id TEXT NOT NULL DEFAULT '0')","CREATE TABLE IF NOT EXISTS level_role_rewards (\n guild_id TEXT NOT NULL,level INTEGER NOT NULL,role_id TEXT NOT NULL,\n PRIMARY KEY(guild_id,level))","CREATE TABLE IF NOT EXISTS guild_level_config (\n guild_id TEXT PRIMARY KEY,xp_min INTEGER NOT NULL DEFAULT 15,\n xp_max INTEGER NOT NULL DEFAULT 25)","CREATE TABLE IF NOT EXISTS guild_automod (\n guild_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,\n flood_enabled INTEGER NOT NULL DEFAULT 1,flood_count INTEGER NOT NULL DEFAULT 5,\n flood_seconds INTEGER NOT NULL DEFAULT 10,duplicate_enabled INTEGER NOT NULL DEFAULT 1,\n duplicate_count INTEGER NOT NULL DEFAULT 3,duplicate_seconds INTEGER NOT NULL DEFAULT 30,\n invite_enabled INTEGER NOT NULL DEFAULT 1,action TEXT NOT NULL DEFAULT 'delete',\n timeout_minutes INTEGER NOT NULL DEFAULT 10)"];
const managementTableNames=["guild_setup","guild_channels","auto_replies","custom_commands","guild_features","guild_roles","guild_verification","guild_rules","level_role_rewards","guild_level_config","guild_automod"];
let managementSchemaPromise=null;
async function ensureV3Schema(env){
 if(managementSchemaPromise)return managementSchemaPromise;
 managementSchemaPromise=(async()=>{
  const baseline=await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='guilds'").first();
  if(!baseline)throw new Error('Base D1 schema missing; refusing automatic management migration');
  const placeholders=managementTableNames.map(()=>'?').join(',');
  const found=await env.DB.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type=\'table\' AND name IN ('+placeholders+')').bind(...managementTableNames).first();
  if(Number(found?.n)===managementTableNames.length)return;
  await env.DB.batch(managementDDL.map(statement=>env.DB.prepare(statement)));
  const verified=await env.DB.prepare('SELECT COUNT(*) AS n FROM sqlite_master WHERE type=\'table\' AND name IN ('+placeholders+')').bind(...managementTableNames).first();
  if(Number(verified?.n)!==managementTableNames.length)throw new Error('Management schema verification failed');
  console.info('Katuo Cloud V3 management schema ready',managementTableNames.length);
 })();
 try{return await managementSchemaPromise;}catch(e){managementSchemaPromise=null;throw e;}
}

function getLevel(xp){let n=Math.floor((Math.sqrt(2500+400*Math.max(0,xp))-50)/200);return Math.max(0,n);}
export default {async fetch(req,env){const url=new URL(req.url),p=url.pathname;const heads=cors(req,env);
 try{
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:heads});
  if(p==='/health')return json({ok:true,service:'Katuo Cloud API'},200,heads);
  if(p==='/auth/login'){
    const state=random();const params=new URLSearchParams({client_id:env.DISCORD_CLIENT_ID,redirect_uri:env.API_URL+'/auth/callback',response_type:'code',scope:'identify guilds',state,prompt:'consent'});
    return redirect('https://discord.com/oauth2/authorize?'+params,setLoginCookie(state,600));
  }
  if(p==='/auth/callback'){
    const state=url.searchParams.get('state')||'';const code=url.searchParams.get('code')||'';const cookie=getCookie(req,'katuo_oauth_state');if(!state||!code||!cookie||state!==cookie)return err('OAuth state validation failed',403);
    const tokenRes=await fetch(DISCORD+'/oauth2/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.DISCORD_CLIENT_ID,client_secret:env.DISCORD_CLIENT_SECRET,grant_type:'authorization_code',code,redirect_uri:env.API_URL+'/auth/callback'})});
    if(!tokenRes.ok)return err('Discord OAuth token exchange failed',502);const tk=await tokenRes.json();const userRes=await fetch(DISCORD+'/users/@me',{headers:{authorization:'Bearer '+tk.access_token}});if(!userRes.ok)return err('Discord user lookup failed',502);const user=await userRes.json();
    const grant=random();await env.DB.prepare('INSERT INTO login_grants(grant_hash,discord_id,username,avatar,access_cipher,token_expires_at,expires_at) VALUES(?,?,?,?,?,?,?)').bind(await sha(grant),String(user.id),String(user.global_name||user.username||'User'),String(user.avatar||''),await enc(tk.access_token,env.TOKEN_ENC_KEY),now()+Number(tk.expires_in||3600),now()+120).run();
    return redirect(env.SITE_URL+'#grant='+encodeURIComponent(grant),setLoginCookie('',0));
  }
  if(p.startsWith('/api/bot/')){const r=await handleBot(req,env,p);Object.entries(heads).forEach(([k,v])=>r.headers.set(k,v));return r;}
  if(p==='/api/auth/exchange'&&req.method==='POST'){
    const b=await bodyJSON(req,1000);if(!/^[a-f0-9]{64}$/.test(b.grant||''))return json({error:'Invalid grant'},400,heads);const hash=await sha(b.grant);const row=await env.DB.prepare('SELECT * FROM login_grants WHERE grant_hash=? AND expires_at>?').bind(hash,now()).first();if(!row)return json({error:'Grant expired'},401,heads);
    // Delete before issuing session to make the handoff grant one-time.
    const deleted=await env.DB.prepare('DELETE FROM login_grants WHERE grant_hash=? AND expires_at>?').bind(hash,now()).run();if(!deleted.meta.changes)return json({error:'Grant already used'},401,heads);
    const session=random(),ttl=Math.min(now()+604800,row.token_expires_at);await env.DB.prepare('INSERT INTO sessions(session_hash,discord_id,username,avatar,access_cipher,token_expires_at,expires_at) VALUES(?,?,?,?,?,?,?)').bind(await sha(session),row.discord_id,row.username,row.avatar,row.access_cipher,row.token_expires_at,ttl).run();return json({token:session,user:{id:row.discord_id,username:row.username,avatar:row.avatar},expires_at:ttl},200,heads);
  }
  if(!p.startsWith('/api/'))return err('Not found',404);
  const session=await authSession(req,env);if(!session)return json({error:'Please log in'},401,heads);
  await ensureV3Schema(env);
  const r=await handleAuthorized(req,env,p,session);Object.entries(heads).forEach(([k,v])=>r.headers.set(k,v));return r;
 }catch(e){console.error('Request failed',p,e?.message);const msg=e.message==='NOT_IN_SERVER'?'Server membership required':e.message==='ADMIN_REQUIRED'?'Admin privileges required':e.message==='SESSION_EXPIRED'||e.message==='DISCORD_AUTH_EXPIRED'?'Discord login expired, log in again':e.message==='BODY_TOO_LARGE'?'Request is too large':'Request could not be completed';return json({error:msg},['SESSION_EXPIRED','DISCORD_AUTH_EXPIRED'].includes(e.message)?401:500,heads);}}
};