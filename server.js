'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),dns=require('dns').promises,net=require('net');
const {DatabaseSync}=require('node:sqlite');
let sharp=null; try{sharp=require('sharp')}catch(e){console.warn('sharp unavailable, thumbnails fallback to original')}
const PORT=+process.env.PORT||3000, HOST=process.env.HOST||'0.0.0.0';
const DEMO=process.env.DEMO_MODE==='1';
const DEMO_EMAIL=process.env.DEMO_EMAIL||'demo@qitu.example';
const DEMO_PASSWORD=process.env.DEMO_PASSWORD||'qitu-demo';
const isDemoUser=u=>DEMO&&u&&u.email===DEMO_EMAIL;
const DATA_DIR=process.env.DATA_DIR||path.join(__dirname,'data');
const UP_DIR=path.join(DATA_DIR,'uploads'), TH_DIR=path.join(DATA_DIR,'thumbs');
fs.mkdirSync(UP_DIR,{recursive:true}); fs.mkdirSync(TH_DIR,{recursive:true});
const SECRET=process.env.SESSION_SECRET||crypto.randomBytes(32).toString('hex');
if(!process.env.SESSION_SECRET)console.warn('[warn] SESSION_SECRET not set; sessions reset on restart. Set it in .env');
const db=new DatabaseSync(path.join(DATA_DIR,'app.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,username TEXT UNIQUE NOT NULL,email TEXT UNIQUE NOT NULL,pass_hash TEXT NOT NULL,is_admin INTEGER DEFAULT 0,quota_bytes INTEGER NOT NULL,created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS albums(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,name TEXT NOT NULL,visibility TEXT DEFAULT 'public',created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS images(id INTEGER PRIMARY KEY,public_id TEXT UNIQUE NOT NULL,user_id INTEGER NOT NULL,album_id INTEGER,title TEXT,original_name TEXT,hash TEXT NOT NULL,stored_name TEXT NOT NULL,thumb_name TEXT,format TEXT,mime TEXT,size INTEGER,width INTEGER,height INTEGER,visibility TEXT DEFAULT 'public',status TEXT DEFAULT 'approved',tags TEXT DEFAULT '',views INTEGER DEFAULT 0,created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS tokens(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,name TEXT,token_hash TEXT UNIQUE NOT NULL,last_used_at TEXT,created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS access_logs(id INTEGER PRIMARY KEY,image_id INTEGER,bytes INTEGER,referer TEXT,ip TEXT,created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS license(id INTEGER PRIMARY KEY CHECK(id=1),license_key TEXT,instance_id TEXT,product_id TEXT,status TEXT,activation INTEGER,activation_limit INTEGER,expires_at TEXT,activated_at TEXT,last_validated_at TEXT);`);
const DEFAULTS={site_name:'栖图 Qitu',registration_open:'1',default_quota_mb:'1024',max_file_mb:'20',allowed_formats:'jpg,jpeg,png,gif,webp,avif',daily_upload_limit:'200',upload_rate_per_min:'30',
cdn_domain:'',referer_enabled:'0',referer_whitelist:'',thumb_width:'480',convert_webp:'0',quality:'82',watermark_enabled:'0',watermark_text:'',
moderation_mode:'off',ai_enabled:'0',ai_api_base:'https://api.openai.com/v1',ai_api_key:'',ai_model:'gpt-4o-mini',ai_action:'pending',ai_categories:'色情裸露、暴力血腥、违禁品、广告二维码',storage_backend:'local',s3_endpoint:'',s3_bucket:'',s3_region:'',r2_account_id:'',r2_bucket:'',oss_endpoint:'',oss_bucket:'',cos_region:'',cos_bucket:''};
for(const[k,v]of Object.entries(DEFAULTS))db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k,v);
const getSettings=()=>{const o={...DEFAULTS};for(const r of db.prepare('SELECT key,value FROM settings').all())o[r.key]=r.value;return o};
const setSettings=o=>{const st=db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');for(const[k,v]of Object.entries(o))if(k in DEFAULTS)st.run(k,String(v))};
// ---- Qitu Pro license (Creem, no API key: /v1/client/licenses/*) ----
const PRO_PRODUCT_ID=process.env.CREEM_PRODUCT_ID||'prod_pt2DM0Afa83IBJzULbldk';
const BUY_URL=process.env.QITU_BUY_URL||('https://www.creem.io/product/'+PRO_PRODUCT_ID);
const CREEM_API=(process.env.CREEM_API_BASE||'https://api.creem.io').replace(/\/$/,'');
const licenseRow=()=>db.prepare('SELECT * FROM license WHERE id=1').get()||null;
const DEMO_PRO=DEMO&&process.env.DEMO_PRO==='1';
const isPro=()=>{if(DEMO_PRO)return true;const l=licenseRow();return !!(l&&l.status==='active'&&l.instance_id)};
const maskKey=k=>k?k.slice(0,4)+'…'+k.slice(-4):null;
function licenseJSON(){const l=licenseRow();return{edition:isPro()?'pro':'personal',demo_pro:DEMO_PRO,buy_url:BUY_URL,
  license:l?{key_masked:maskKey(l.license_key),product_id:l.product_id,status:l.status,activation:l.activation,
    activation_limit:l.activation_limit,expires_at:l.expires_at,activated_at:l.activated_at,last_validated_at:l.last_validated_at}:null}}
async function creemLicense(action,body){
  let r;try{r=await fetch(CREEM_API+'/v1/client/licenses/'+action,{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)})}
  catch(e){throw Object.assign(new Error('无法连接 Creem 验码服务，请检查服务器网络后重试'),{code:502})}
  const d=await r.json().catch(()=>({}));
  if(!r.ok){const msg=Array.isArray(d.message)?d.message.join('；'):(d.message||d.error||'');
    const map={'Activation limit reached':'该授权码激活次数已达上限（3 次），请先在旧设备上停用后再激活'};
    const friendly=map[msg]||(r.status===404?'授权码不存在，或该商品未开启无 API 密钥验码'
      :/disabled/i.test(msg)?'该授权码已被停用':/expired/i.test(msg)?'该授权码已过期'
      :'Creem 验码失败'+(msg?'：'+msg:'（HTTP '+r.status+'）'));
    throw Object.assign(new Error(friendly),{code:r.status===404?404:400})}
  return d;
}
function saveLicense(key,d){
  if(d.product_id!==PRO_PRODUCT_ID)throw Object.assign(new Error('该授权码不是栖图专业版的授权码'),{code:400});
  if(d.status!=='active'||!d.instance||d.instance.status!=='active')
    throw Object.assign(new Error('授权码状态异常：'+(d.status||'未知')),{code:400});
  db.prepare(`INSERT INTO license(id,license_key,instance_id,product_id,status,activation,activation_limit,expires_at,activated_at,last_validated_at)
    VALUES(1,?,?,?,?,?,?,?,?,datetime('now')) ON CONFLICT(id) DO UPDATE SET license_key=excluded.license_key,
    instance_id=excluded.instance_id,product_id=excluded.product_id,status=excluded.status,activation=excluded.activation,
    activation_limit=excluded.activation_limit,expires_at=excluded.expires_at,last_validated_at=datetime('now')`)
    .run(key,d.instance.id,d.product_id,d.status,d.activation??null,d.activation_limit??null,d.expires_at??null,
      (licenseRow()||{}).activated_at||new Date().toISOString());
}
// seed admin from env
if(process.env.ADMIN_EMAIL&&process.env.ADMIN_PASSWORD&&!db.prepare('SELECT id FROM users WHERE email=?').get(process.env.ADMIN_EMAIL)){
  db.prepare('INSERT INTO users(username,email,pass_hash,is_admin,quota_bytes) VALUES(?,?,?,?,?)')
    .run(process.env.ADMIN_USERNAME||'admin',process.env.ADMIN_EMAIL,hashPass(process.env.ADMIN_PASSWORD),1,(+getSettings().default_quota_mb)*1048576);
  console.log('seeded admin',process.env.ADMIN_EMAIL);
}
if(DEMO&&!db.prepare('SELECT id FROM users WHERE email=?').get(DEMO_EMAIL)){
  db.prepare('INSERT INTO users(username,email,pass_hash,is_admin,quota_bytes) VALUES(?,?,?,?,?)')
    .run('demo',DEMO_EMAIL,hashPass(DEMO_PASSWORD),0,200*1048576);
  console.log('seeded demo user',DEMO_EMAIL);
}
function cleanupDemo(){
  if(!DEMO)return;
  const demo=db.prepare('SELECT id FROM users WHERE email=?').get(DEMO_EMAIL);if(!demo)return;
  const old=db.prepare("SELECT * FROM images WHERE user_id=? AND created_at<datetime('now','-1 day')").all(demo.id);
  for(const img of old){db.prepare('DELETE FROM images WHERE id=?').run(img.id);
    if(!db.prepare('SELECT COUNT(*) c FROM images WHERE hash=?').get(img.hash).c){
      try{fs.unlinkSync(path.join(UP_DIR,img.stored_name))}catch{}
      if(img.thumb_name)try{fs.unlinkSync(path.join(TH_DIR,img.thumb_name))}catch{}}}
  if(old.length)console.log('demo cleanup removed',old.length,'images');
}
if(DEMO){cleanupDemo();setInterval(cleanupDemo,3600e3).unref()}
function hashPass(p){const s=crypto.randomBytes(16);const h=crypto.scryptSync(p,s,64);return s.toString('hex')+':'+h.toString('hex')}
function verifyPass(p,stored){try{const[s,h]=stored.split(':');return crypto.timingSafeEqual(crypto.scryptSync(p,Buffer.from(s,'hex'),64),Buffer.from(h,'hex'))}catch{return false}}
const b64u=b=>Buffer.from(b).toString('base64url');
function signJWT(payload){const h=b64u(JSON.stringify({alg:'HS256',typ:'JWT'})),b=b64u(JSON.stringify({...payload,exp:Math.floor(Date.now()/1000)+7*86400}));
  const sig=crypto.createHmac('sha256',SECRET).update(h+'.'+b).digest('base64url');return h+'.'+b+'.'+sig}
function verifyJWT(t){try{const[h,b,s]=t.split('.');const exp=crypto.createHmac('sha256',SECRET).update(h+'.'+b).digest('base64url');
  if(!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(exp)))return null;const p=JSON.parse(Buffer.from(b,'base64url'));return p.exp>Date.now()/1000?p:null}catch{return null}}
function authUser(req){
  const auth=req.headers.authorization||'';
  if(auth.startsWith('Bearer ih_')){const th=crypto.createHash('sha256').update(auth.slice(7)).digest('hex');
    const row=db.prepare('SELECT t.id tid,u.* FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=?').get(th);
    if(row){db.prepare("UPDATE tokens SET last_used_at=datetime('now') WHERE id=?").run(row.tid);return row}return null}
  let tok=auth.startsWith('Bearer ')?auth.slice(7):null;
  if(!tok){const m=(req.headers.cookie||'').match(/(?:^|;\s*)session=([^;]+)/);if(m)tok=decodeURIComponent(m[1])}
  if(!tok)return null;const p=verifyJWT(tok);if(!p)return null;
  return db.prepare('SELECT * FROM users WHERE id=?').get(p.uid)||null;
}
const pubUser=u=>u?{id:u.id,username:u.username,email:u.email,is_admin:!!u.is_admin,quota_bytes:u.quota_bytes,used_bytes:usedBytes(u.id),created_at:u.created_at}:null;
const usedBytes=uid=>db.prepare('SELECT COALESCE(SUM(size),0) s FROM images WHERE user_id=?').get(uid).s;
function send(res,code,obj,headers={}){const body=typeof obj==='string'||Buffer.isBuffer(obj)?obj:JSON.stringify(obj);
  res.writeHead(code,{'Content-Type':Buffer.isBuffer(obj)?'application/octet-stream':typeof obj==='string'?'text/plain; charset=utf-8':'application/json; charset=utf-8',...headers});res.end(body)}
const err=(res,code,msg)=>send(res,code,{error:msg});
function readBody(req,limit){return new Promise((resolve,reject)=>{const chunks=[];let n=0;
  req.on('data',c=>{n+=c.length;if(n>limit){reject(Object.assign(new Error('文件过大'),{code:413}));req.destroy()}else chunks.push(c)});
  req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject)})}
async function readJSON(req){const b=await readBody(req,1048576);try{return JSON.parse(b.toString()||'{}')}catch{return{}}}
function parseMultipart(buf,contentType){
  const m=/boundary=(.+)$/.exec(contentType||'');if(!m)throw new Error('缺少 boundary');
  const boundary=Buffer.from('--'+m[1].trim());const fields={},files={};let pos=buf.indexOf(boundary);
  while(pos!==-1){let start=pos+boundary.length;if(buf[start]===45&&buf[start+1]===45)break;
    if(buf[start]===13&&buf[start+1]===10)start+=2;
    const headEnd=buf.indexOf('\r\n\r\n',start);if(headEnd===-1)break;
    const head=buf.slice(start,headEnd).toString();const next=buf.indexOf(boundary,headEnd+4);if(next===-1)break;
    let data=buf.slice(headEnd+4,next);if(data[data.length-2]===13&&data[data.length-1]===10)data=data.slice(0,-2);
    const name=/name="([^"]+)"/.exec(head)?.[1];const filename=/filename="([^"]*)"/.exec(head)?.[1];
    if(name){if(filename!==undefined&&filename!=='')files[name]={filename,data};else if(filename===undefined)fields[name]=data.toString()}
    pos=next}
  return{fields,files};
}
const MIME={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',avif:'image/avif'};
function sniff(buf){
  if(buf.length>3&&buf[0]===0xff&&buf[1]===0xd8&&buf[2]===0xff)return'jpg';
  if(buf.slice(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'png';
  if(buf.slice(0,6).toString().startsWith('GIF8'))return'gif';
  if(buf.slice(0,4).toString()==='RIFF'&&buf.slice(8,12).toString()==='WEBP')return'webp';
  if(buf.slice(4,12).toString().includes('ftypavif')||buf.slice(4,12).toString().includes('ftypavis'))return'avif';
  return null;
}
const rateMap=new Map();
function rateOK(uid,limit){const now=Date.now();const arr=(rateMap.get(uid)||[]).filter(t=>now-t<60000);
  if(arr.length>=limit)return false;arr.push(now);rateMap.set(uid,arr);return true}
async function aiModerate(buf,mime,s){
  const base=(s.ai_api_base||'').replace(/\/$/,'');
  const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),25000);
  try{
    const r=await fetch(base+'/chat/completions',{method:'POST',signal:ctrl.signal,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.ai_api_key},
      body:JSON.stringify({model:s.ai_model||'gpt-4o-mini',temperature:0,messages:[
        {role:'system',content:'你是图片内容审核员。判断图片是否包含以下违规内容：'+(s.ai_categories||'色情裸露、暴力血腥、违禁品、广告二维码')+'。只返回 JSON：{"safe":true或false,"reason":"简短中文原因"}，不要返回其他文字。'},
        {role:'user',content:[{type:'text',text:'审核这张图片'},{type:'image_url',image_url:{url:'data:'+mime+';base64,'+buf.toString('base64')}}]}]})});
    if(!r.ok)throw new Error('AI 接口 HTTP '+r.status);
    const d=await r.json();const txt=d.choices?.[0]?.message?.content||'';
    const j=JSON.parse(txt.slice(txt.indexOf('{'),txt.lastIndexOf('}')+1));
    return{safe:j.safe!==false,reason:String(j.reason||'').slice(0,100)};
  }finally{clearTimeout(timer)}
}
async function processAndStore(user,buf,originalName,opts){
  const s=getSettings();
  const maxBytes=isDemoUser(user)?5*1048576:(+s.max_file_mb)*1048576;
  if(isDemoUser(user)&&db.prepare('SELECT COUNT(*) c FROM images WHERE user_id=?').get(user.id).c>=100)throw Object.assign(new Error('演示账号图片已达上限（100 张），旧图会在 24 小时后自动清理'),{code:429});
  if(buf.length>maxBytes)throw Object.assign(new Error(`文件超过上限 ${isDemoUser(user)?5:s.max_file_mb} MB`),{code:413});
  const fmt=sniff(buf);if(!fmt)throw Object.assign(new Error('不是支持的图片文件'),{code:400});
  const allowed=s.allowed_formats.split(',').map(x=>x.trim().toLowerCase());
  if(!allowed.includes(fmt)&&!(fmt==='jpg'&&allowed.includes('jpeg')))throw Object.assign(new Error(`格式 ${fmt} 不在白名单`),{code:400});
  const today=db.prepare("SELECT COUNT(*) c FROM images WHERE user_id=? AND date(created_at)=date('now')").get(user.id).c;
  if(today>=+s.daily_upload_limit)throw Object.assign(new Error('已达每日上传上限'),{code:429});
  if(!rateOK(user.id,+s.upload_rate_per_min))throw Object.assign(new Error('上传太频繁，请稍后再试'),{code:429});
  if(usedBytes(user.id)+buf.length>user.quota_bytes)throw Object.assign(new Error('存储配额不足'),{code:413});
  let width=null,height=null,stored=buf,storedFmt=fmt;
  if(sharp){const meta=await sharp(buf).metadata().catch(()=>null);if(!meta)throw Object.assign(new Error('图片损坏或无法解析'),{code:400});
    width=meta.width;height=meta.height;
    const wantWebp=s.convert_webp==='1'&&fmt!=='gif';
    const wmOn=s.watermark_enabled==='1'&&isPro();
      if(wantWebp||wmOn){
      let pipe=sharp(buf).rotate();
      if(wmOn&&s.watermark_text){
        const svg=`<svg width="${width}" height="${height}"><text x="${width-16}" y="${height-16}" font-size="${Math.max(16,Math.round(width/28))}" fill="rgba(255,255,255,0.85)" text-anchor="end" font-family="sans-serif">${s.watermark_text.replace(/[<>&"]/g,'')}</text></svg>`;
        pipe=pipe.composite([{input:Buffer.from(svg)}]);
      }
      stored=wantWebp?await pipe.webp({quality:+s.quality||82}).toBuffer()
        :(fmt==='png'?await pipe.png().toBuffer():await pipe.jpeg({quality:+s.quality||82}).toBuffer());
      if(wantWebp)storedFmt='webp'; else if(fmt!=='png')storedFmt='jpg';
    }
  }
  const hash=crypto.createHash('sha256').update(stored).digest('hex');
  const storedName=hash+'.'+storedFmt, storedPath=path.join(UP_DIR,storedName);
  const deduped=fs.existsSync(storedPath);
  if(!deduped)fs.writeFileSync(storedPath,stored);
  let thumbName=hash+'.webp';
  if(sharp&&!fs.existsSync(path.join(TH_DIR,thumbName))){
    await sharp(stored).rotate().resize({width:+s.thumb_width||480,withoutEnlargement:true}).webp({quality:78}).toFile(path.join(TH_DIR,thumbName)).catch(()=>{thumbName=null});
  }else if(!sharp)thumbName=null;
  let albumId=opts.album_id?+opts.album_id:null;
  if(albumId&&!db.prepare('SELECT id FROM albums WHERE id=? AND user_id=?').get(albumId,user.id))albumId=null;
  const visibility=opts.visibility==='private'?'private':'public';
  let status=(s.moderation_mode==='manual'&&visibility==='public'&&!user.is_admin)?'pending':'approved';
  let aiNote='';
  if(s.ai_enabled==='1'&&isPro()&&s.ai_api_key&&visibility==='public'&&!user.is_admin){
    try{const v=await aiModerate(stored,MIME[storedFmt],s);
      if(!v.safe){status=s.ai_action==='reject'?'rejected':'pending';aiNote='AI预审:'+(v.reason||'疑似违规')}}
    catch(e){status='pending';aiNote='AI预审失败转人工:'+e.message}
  }
  const publicId=crypto.randomBytes(9).toString('base64url');
  const title=(opts.title||originalName||'未命名').replace(/\.[^.]+$/,'').slice(0,120);
  const info=db.prepare(`INSERT INTO images(public_id,user_id,album_id,title,original_name,hash,stored_name,thumb_name,format,mime,size,width,height,visibility,status,tags)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(publicId,user.id,albumId,title,originalName||'',hash,storedName,thumbName,storedFmt,MIME[storedFmt],stored.length,width,height,visibility,status,((opts.tags||'')+(aiNote?(opts.tags?',':'')+aiNote:'')).slice(0,200));
  const img=db.prepare('SELECT * FROM images WHERE id=?').get(info.lastInsertRowid);
  return{...img,deduped};
}
function baseURL(req){const s=getSettings();if(s.cdn_domain)return s.cdn_domain.replace(/\/$/,'');
  const proto=req.headers['x-forwarded-proto']||'http';return proto+'://'+req.headers.host}
function imgJSON(req,img){
  const base=baseURL(req);const url=`${base}/i/${img.public_id}.${img.format}`;
  const album=img.album_id?db.prepare('SELECT name FROM albums WHERE id=?').get(img.album_id):null;
  const owner=db.prepare('SELECT username FROM users WHERE id=?').get(img.user_id);
  return{id:img.id,public_id:img.public_id,title:img.title,original_name:img.original_name,format:img.format,size:img.size,
    width:img.width,height:img.height,visibility:img.visibility,status:img.status,tags:img.tags,views:img.views,
    album_id:img.album_id,album_name:album?album.name:null,owner:owner?owner.username:null,created_at:img.created_at,
    url,thumb_url:img.thumb_name?`${base}/t/${img.public_id}.webp`:url,
    markdown:`![${img.title}](${url})`,html:`<img src="${url}" alt="${img.title}">`,bbcode:`[img]${url}[/img]`};
}
function isPrivateIP(ip){
  if(net.isIPv4(ip)){const[a,b]=ip.split('.').map(Number);
    return a===10||a===127||a===0||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===169&&b===254)||a>=224}
  const l=ip.toLowerCase();return l==='::1'||l.startsWith('fe80')||l.startsWith('fc')||l.startsWith('fd')||l.startsWith('::ffff:127')||l.startsWith('::ffff:10')||l.startsWith('::ffff:192.168');
}
async function fetchRemoteImage(urlStr,maxBytes,depth=0){
  if(depth>3)throw new Error('重定向过多');
  const u=new URL(urlStr);if(!['http:','https:'].includes(u.protocol))throw new Error('只支持 http/https');
  const host=u.hostname.replace(/^\[|\]$/g,'');
  if(host==='localhost'||host.endsWith('.local')||host.endsWith('.internal'))throw new Error('禁止抓取内网地址');
  const addrs=net.isIP(host)?[{address:host}]:await dns.lookup(host,{all:true});
  if(!addrs.length||addrs.some(a=>isPrivateIP(a.address)))throw new Error('禁止抓取内网地址');
  const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),15000);
  try{
    const r=await fetch(u,{redirect:'manual',signal:ctrl.signal,headers:{'User-Agent':'qitu/1.0'}});
    if([301,302,303,307,308].includes(r.status)){const loc=r.headers.get('location');if(!loc)throw new Error('重定向无地址');
      return fetchRemoteImage(new URL(loc,u).toString(),maxBytes,depth+1)}
    if(!r.ok)throw new Error('远程抓取失败 HTTP '+r.status);
    const buf=Buffer.from(await r.arrayBuffer());
    if(buf.length>maxBytes)throw new Error('远程文件过大');
    return{buf,name:path.basename(u.pathname)||'remote'};
  }finally{clearTimeout(timer)}
}

const MIME_STATIC={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
function serveImageFile(req,res,publicId,thumb){
  const img=db.prepare('SELECT * FROM images WHERE public_id=?').get(publicId);
  if(!img)return err(res,404,'图片不存在');
  const user=authUser(req);const isOwner=user&&(user.id===img.user_id||user.is_admin);
  if((img.visibility!=='public'||img.status!=='approved')&&!isOwner)return err(res,403,'该图片为私有或待审核');
  const s=getSettings();
  if(s.referer_enabled==='1'&&req.headers.referer&&!isOwner){
    try{const rh=new URL(req.headers.referer).hostname;const own=(req.headers.host||'').split(':')[0];
      const wl=s.referer_whitelist.split(/[\s,]+/).filter(Boolean);
      if(rh!==own&&!wl.some(w=>rh===w||rh.endsWith('.'+w)))return err(res,403,'防盗链：来源域名不在白名单');
    }catch{return err(res,403,'防盗链拦截')}
  }
  const file=thumb&&img.thumb_name?path.join(TH_DIR,img.thumb_name):path.join(UP_DIR,img.stored_name);
  if(!fs.existsSync(file))return err(res,404,'文件不存在');
  const data=fs.readFileSync(file);
  if(!thumb){db.prepare('UPDATE images SET views=views+1 WHERE id=?').run(img.id);
    db.prepare('INSERT INTO access_logs(image_id,bytes,referer,ip) VALUES(?,?,?,?)').run(img.id,data.length,req.headers.referer||'',req.socket.remoteAddress||'')}
  res.writeHead(200,{'Content-Type':thumb?'image/webp':img.mime,'Content-Length':data.length,
    'Cache-Control':img.visibility==='public'?'public, max-age=86400':'private, no-store','X-Content-Type-Options':'nosniff'});
  res.end(data);
}
const server=http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://x');const p=u.pathname;const method=req.method;
    // direct image / thumb
    let m=p.match(/^\/i\/([A-Za-z0-9_-]+)(?:\.\w+)?$/);if(m&&method==='GET')return serveImageFile(req,res,m[1],false);
    m=p.match(/^\/t\/([A-Za-z0-9_-]+)(?:\.\w+)?$/);if(m&&method==='GET')return serveImageFile(req,res,m[1],true);
    if(p==='/api/health')return send(res,200,{ok:true});
    if(p==='/api/site'&&method==='GET'){const s=getSettings();
      return send(res,200,{site_name:s.site_name,registration_open:s.registration_open==='1',max_file_mb:+s.max_file_mb,allowed_formats:s.allowed_formats,edition:isPro()?'pro':'personal',buy_url:BUY_URL,demo_mode:DEMO,demo_email:DEMO?DEMO_EMAIL:null,demo_password:DEMO?DEMO_PASSWORD:null})}
    if(p==='/api/auth/register'&&method==='POST'){if(DEMO)return err(res,403,'演示站不开放注册，请用演示账号 '+DEMO_EMAIL+' 登录试用');const s=getSettings();
      const userCount=db.prepare('SELECT COUNT(*) c FROM users').get().c;
      if(userCount>0&&!isPro())return err(res,403,'个人版为单管理员，开放多用户注册需要专业版');
      if(s.registration_open!=='1'&&userCount>0)return err(res,403,'注册已关闭');
      const{username,email,password}=await readJSON(req);
      if(!username||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email||'')||!password||password.length<8)return err(res,400,'请填写用户名、有效邮箱，密码至少 8 位');
      if(db.prepare('SELECT id FROM users WHERE email=? OR username=?').get(email,username))return err(res,409,'邮箱或用户名已存在');
      const isFirst=!db.prepare('SELECT id FROM users LIMIT 1').get();
      const info=db.prepare('INSERT INTO users(username,email,pass_hash,is_admin,quota_bytes) VALUES(?,?,?,?,?)')
        .run(username,email,hashPass(password),isFirst?1:0,(+s.default_quota_mb)*1048576);
      const user=db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
      return send(res,201,{user:pubUser(user)},{'Set-Cookie':`session=${signJWT({uid:user.id})}; HttpOnly; Path=/; Max-Age=${7*86400}; SameSite=Lax`});
    }
    if(p==='/api/auth/login'&&method==='POST'){const{email,password}=await readJSON(req);
      const user=db.prepare('SELECT * FROM users WHERE email=? OR username=?').get(email||'',email||'');
      if(!user||!verifyPass(password||'',user.pass_hash))return err(res,401,'账号或密码错误');
      return send(res,200,{user:pubUser(user)},{'Set-Cookie':`session=${signJWT({uid:user.id})}; HttpOnly; Path=/; Max-Age=${7*86400}; SameSite=Lax`});
    }
    if(p==='/api/auth/logout'&&method==='POST')return send(res,200,{ok:true},{'Set-Cookie':'session=; HttpOnly; Path=/; Max-Age=0'});
    if(p==='/api/me'&&method==='GET'){const user=authUser(req);return send(res,200,{user:pubUser(user)})}
    // public gallery / detail
    if(p==='/api/public/images'&&method==='GET'){
      const q='%'+(u.searchParams.get('q')||'')+'%',cat=u.searchParams.get('category')||'';
      const page=Math.max(1,+u.searchParams.get('page')||1),size=Math.min(48,+u.searchParams.get('pageSize')||12);
      let where="i.visibility='public' AND i.status='approved' AND i.user_id NOT IN (SELECT id FROM users WHERE email=?) AND (i.title LIKE ? OR i.tags LIKE ?)",args=[DEMO_EMAIL,q,q];
      if(cat){where+=' AND (a.name=? OR i.tags LIKE ?)';args.push(cat,'%'+cat+'%')}
      const total=db.prepare(`SELECT COUNT(*) c FROM images i LEFT JOIN albums a ON a.id=i.album_id WHERE ${where}`).get(...args).c;
      const rows=db.prepare(`SELECT i.* FROM images i LEFT JOIN albums a ON a.id=i.album_id WHERE ${where} ORDER BY i.created_at DESC,i.id DESC LIMIT ? OFFSET ?`).all(...args,size,(page-1)*size);
      const cats=db.prepare("SELECT DISTINCT a.name FROM albums a JOIN images i ON i.album_id=a.id WHERE i.visibility='public' AND i.status='approved'").all().map(r=>r.name);
      return send(res,200,{total,page,pageSize:size,categories:cats,items:rows.map(r=>imgJSON(req,r))});
    }
    m=p.match(/^\/api\/public\/images\/([A-Za-z0-9_-]+)$/);
    if(m&&method==='GET'){const img=db.prepare('SELECT * FROM images WHERE public_id=?').get(m[1]);if(!img)return err(res,404,'不存在');
      const user=authUser(req);const isOwner=user&&(user.id===img.user_id||user.is_admin);
      if((img.visibility!=='public'||img.status!=='approved')&&!isOwner)return err(res,403,'私有图片');
      return send(res,200,imgJSON(req,img))}
    // ---- authenticated below ----
    const user=authUser(req);
    const needAuth=()=>{if(!user){err(res,401,'请先登录');return true}return false};
    if(p==='/api/upload'&&method==='POST'){if(needAuth())return;
      const s=getSettings();const buf=await readBody(req,(+s.max_file_mb)*1048576+1048576);
      const{fields,files}=parseMultipart(buf,req.headers['content-type']);
      const f=files.file||Object.values(files)[0];if(!f)return err(res,400,'缺少文件字段 file');
      const img=await processAndStore(user,f.data,f.filename,fields);
      return send(res,201,{...imgJSON(req,img),deduped:img.deduped});
    }
    if(p==='/api/upload/url'&&method==='POST'){if(needAuth())return;
      const body=await readJSON(req);if(!body.url)return err(res,400,'缺少 url');
      const s=getSettings();const{buf,name}=await fetchRemoteImage(body.url,(+s.max_file_mb)*1048576);
      const img=await processAndStore(user,buf,name,body);
      return send(res,201,{...imgJSON(req,img),deduped:img.deduped});
    }
    if(p==='/api/images'&&method==='GET'){if(needAuth())return;
      const q='%'+(u.searchParams.get('q')||'')+'%';const page=Math.max(1,+u.searchParams.get('page')||1),size=Math.min(100,+u.searchParams.get('pageSize')||24);
      let where='user_id=? AND (title LIKE ? OR tags LIKE ? OR original_name LIKE ?)',args=[user.id,q,q,q];
      if(u.searchParams.get('album_id')){where+=' AND album_id=?';args.push(+u.searchParams.get('album_id'))}
      if(u.searchParams.get('format')){where+=' AND format=?';args.push(u.searchParams.get('format'))}
      if(u.searchParams.get('visibility')){where+=' AND visibility=?';args.push(u.searchParams.get('visibility'))}
      const sort={'new':'id DESC','old':'id ASC','size':'size DESC','views':'views DESC'}[u.searchParams.get('sort')]||'id DESC';
      const total=db.prepare(`SELECT COUNT(*) c FROM images WHERE ${where}`).get(...args).c;
      const rows=db.prepare(`SELECT * FROM images WHERE ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`).all(...args,size,(page-1)*size);
      return send(res,200,{total,page,pageSize:size,items:rows.map(r=>imgJSON(req,r))});
    }
    if(p==='/api/images/batch'&&method==='POST'){if(needAuth())return;const{ids,action,album_id,visibility}=await readJSON(req);
      if(!Array.isArray(ids)||!ids.length)return err(res,400,'请选择图片');
      let n=0;for(const id of ids){const img=db.prepare('SELECT * FROM images WHERE id=? AND user_id=?').get(id,user.id);if(!img)continue;
        if(action==='delete'){deleteImage(img)}else if(action==='move'){db.prepare('UPDATE images SET album_id=? WHERE id=?').run(album_id||null,id)}
        else if(action==='visibility'){db.prepare('UPDATE images SET visibility=? WHERE id=?').run(visibility==='private'?'private':'public',id)}
        n++}
      return send(res,200,{ok:true,affected:n});
    }
    m=p.match(/^\/api\/images\/(\d+)$/);
    if(m){if(needAuth())return;const img=db.prepare('SELECT * FROM images WHERE id=? AND user_id=?').get(+m[1],user.id);
      if(!img)return err(res,404,'不存在');
      if(method==='GET')return send(res,200,imgJSON(req,img));
      if(method==='PATCH'){const b=await readJSON(req);
        db.prepare('UPDATE images SET title=?,tags=?,visibility=?,album_id=? WHERE id=?').run(
          (b.title??img.title).slice(0,120),(b.tags??img.tags).slice(0,200),
          b.visibility==='private'?'private':b.visibility==='public'?'public':img.visibility,
          b.album_id===undefined?img.album_id:(b.album_id||null),img.id);
        return send(res,200,imgJSON(req,db.prepare('SELECT * FROM images WHERE id=?').get(img.id)))}
      if(method==='DELETE'){deleteImage(img);return send(res,200,{ok:true})}
    }
    function deleteImage(img){db.prepare('DELETE FROM images WHERE id=?').run(img.id);
      const refs=db.prepare('SELECT COUNT(*) c FROM images WHERE hash=?').get(img.hash).c;
      if(!refs){try{fs.unlinkSync(path.join(UP_DIR,img.stored_name))}catch{} if(img.thumb_name)try{fs.unlinkSync(path.join(TH_DIR,img.thumb_name))}catch{}}}
    if(p==='/api/albums'&&method==='GET'){if(needAuth())return;
      const rows=db.prepare(`SELECT a.*,COUNT(i.id) count,COALESCE(SUM(i.size),0) total_size,
        (SELECT public_id FROM images WHERE album_id=a.id ORDER BY id DESC LIMIT 1) cover_id,
        (SELECT thumb_name FROM images WHERE album_id=a.id ORDER BY id DESC LIMIT 1) cover_thumb
        FROM albums a LEFT JOIN images i ON i.album_id=a.id WHERE a.user_id=? GROUP BY a.id ORDER BY a.id DESC`).all(user.id);
      return send(res,200,{items:rows.map(r=>({...r,cover_url:r.cover_thumb?baseURL(req)+'/t/'+r.cover_id+'.webp':null}))});
    }
    if(p==='/api/albums'&&method==='POST'){if(needAuth())return;const{name,visibility}=await readJSON(req);
      if(!name)return err(res,400,'相册名不能为空');
      const info=db.prepare('INSERT INTO albums(user_id,name,visibility) VALUES(?,?,?)').run(user.id,name.slice(0,60),visibility==='private'?'private':'public');
      return send(res,201,db.prepare('SELECT * FROM albums WHERE id=?').get(info.lastInsertRowid));
    }
    m=p.match(/^\/api\/albums\/(\d+)$/);
    if(m){if(needAuth())return;const alb=db.prepare('SELECT * FROM albums WHERE id=? AND user_id=?').get(+m[1],user.id);if(!alb)return err(res,404,'不存在');
      if(method==='PATCH'){const b=await readJSON(req);
        db.prepare('UPDATE albums SET name=?,visibility=? WHERE id=?').run((b.name??alb.name).slice(0,60),b.visibility==='private'?'private':b.visibility==='public'?'public':alb.visibility,alb.id);
        return send(res,200,db.prepare('SELECT * FROM albums WHERE id=?').get(alb.id))}
      if(method==='DELETE'){db.prepare('UPDATE images SET album_id=NULL WHERE album_id=?').run(alb.id);
        db.prepare('DELETE FROM albums WHERE id=?').run(alb.id);return send(res,200,{ok:true})}
    }
    if(p==='/api/stats/overview'&&method==='GET'){if(needAuth())return;
      const days=Math.min(90,Math.max(1,+u.searchParams.get('days')||7));
      const one=(sql,...a)=>db.prepare(sql).get(...a);
      const series=[];for(let i=days-1;i>=0;i--){const d=new Date(Date.now()-i*864e5).toISOString().slice(0,10);
        series.push({date:d,uploads:one("SELECT COUNT(*) c FROM images WHERE user_id=? AND date(created_at)=?",user.id,d).c,
          views:one("SELECT COUNT(*) c FROM access_logs l JOIN images i ON i.id=l.image_id WHERE i.user_id=? AND date(l.created_at)=?",user.id,d).c,
          bytes:one("SELECT COALESCE(SUM(l.bytes),0) s FROM access_logs l JOIN images i ON i.id=l.image_id WHERE i.user_id=? AND date(l.created_at)=?",user.id,d).s})}
      return send(res,200,{used_bytes:usedBytes(user.id),quota_bytes:user.quota_bytes,
        total_images:one('SELECT COUNT(*) c FROM images WHERE user_id=?',user.id).c,
        today_uploads:one("SELECT COUNT(*) c FROM images WHERE user_id=? AND date(created_at)=date('now')",user.id).c,
        today_views:one("SELECT COUNT(*) c FROM access_logs l JOIN images i ON i.id=l.image_id WHERE i.user_id=? AND date(l.created_at)=date('now')",user.id).c,
        today_bytes:one("SELECT COALESCE(SUM(l.bytes),0) s FROM access_logs l JOIN images i ON i.id=l.image_id WHERE i.user_id=? AND date(l.created_at)=date('now')",user.id).s,
        series,top:db.prepare('SELECT * FROM images WHERE user_id=? ORDER BY views DESC LIMIT 5').all(user.id).map(r=>imgJSON(req,r))});
    }
    if(p==='/api/tokens'&&method==='GET'){if(needAuth())return;
      return send(res,200,{items:db.prepare('SELECT id,name,last_used_at,created_at FROM tokens WHERE user_id=? ORDER BY id DESC').all(user.id)})}
    if(p==='/api/tokens'&&method==='POST'){if(needAuth())return;
      if(!isPro()&&db.prepare('SELECT COUNT(*) c FROM tokens WHERE user_id=?').get(user.id).c>=1)
        return err(res,403,'个人版最多创建 1 个 API 令牌，不限令牌需要专业版');
      const{name}=await readJSON(req);
      const raw='ih_'+crypto.randomBytes(24).toString('base64url');
      const info=db.prepare('INSERT INTO tokens(user_id,name,token_hash) VALUES(?,?,?)')
        .run(user.id,(name||'未命名令牌').slice(0,60),crypto.createHash('sha256').update(raw).digest('hex'));
      return send(res,201,{id:info.lastInsertRowid,name:name||'未命名令牌',token:raw,note:'只显示这一次，请立即保存'});
    }
    m=p.match(/^\/api\/tokens\/(\d+)$/);
    if(m&&method==='DELETE'){if(needAuth())return;
      db.prepare('DELETE FROM tokens WHERE id=? AND user_id=?').run(+m[1],user.id);return send(res,200,{ok:true})}
    if(p==='/api/settings'&&method==='GET'){if(needAuth())return;const st=getSettings();st.ai_api_key_set=st.ai_api_key?'1':'0';st.ai_api_key='';return send(res,200,{settings:st,is_admin:!!user.is_admin})}
    if(p==='/api/settings'&&method==='PUT'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员可修改系统设置');
      const b=await readJSON(req);const incoming=b.settings||b;const cur=getSettings();
      if(!isPro()){
        if(String(incoming.watermark_enabled??cur.watermark_enabled)==='1'&&cur.watermark_enabled!=='1')
          return err(res,403,'水印为专业版功能，请先激活专业版');
        if(incoming.cdn_domain&&incoming.cdn_domain!==cur.cdn_domain)
          return err(res,403,'自定义图片域名 / CDN 为专业版功能，请先激活专业版');
        if(incoming.site_name&&incoming.site_name!==cur.site_name)
          return err(res,403,'去除品牌标识 / 白标为专业版功能，请先激活专业版');
      }
      if(!incoming.ai_api_key)delete incoming.ai_api_key;
      setSettings(incoming);const st=getSettings();st.ai_api_key_set=st.ai_api_key?'1':'0';st.ai_api_key='';return send(res,200,{settings:st})}
    if(p==='/api/moderation/ai-test'&&method==='POST'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员可测试 AI 配置');
      const s=getSettings();if(!s.ai_api_key)return err(res,400,'请先填写并保存 AI API Key');
      try{const r=await fetch(s.ai_api_base.replace(/\/$/,'')+'/models',{headers:{Authorization:'Bearer '+s.ai_api_key}});
        if(!r.ok)return err(res,502,'AI 接口返回 HTTP '+r.status+'，请检查地址与 Key');
        return send(res,200,{ok:true,model:s.ai_model})}catch(e){return err(res,502,'无法连接 AI 接口：'+e.message)}}
    if(p==='/api/license'&&method==='GET'){if(needAuth())return;return send(res,200,licenseJSON())}
    if(p==='/api/license/activate'&&method==='POST'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员可激活授权');
      const{key}=await readJSON(req);const clean=String(key||'').trim();
      if(!clean)return err(res,400,'请填写授权码');
      const existing=licenseRow();
      if(existing&&existing.license_key===clean&&existing.instance_id){
        const d=await creemLicense('validate',{key:clean,instance_id:existing.instance_id});
        saveLicense(clean,d);return send(res,200,licenseJSON())}
      const pre=await creemLicense('validate',{key:clean});
      if(pre.product_id!==PRO_PRODUCT_ID)return err(res,400,'该授权码不是栖图专业版的授权码');
      if(pre.status==='disabled')return err(res,400,'该授权码已被停用');
      if(pre.status==='expired')return err(res,400,'该授权码已过期');
      const d=await creemLicense('activate',{key:clean,instance_name:getSettings().site_name+' ('+(req.headers.host||'self-hosted')+')'});
      saveLicense(clean,d);return send(res,200,licenseJSON())}
    if(p==='/api/license/validate'&&method==='POST'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员');
      const l=licenseRow();if(!l||!l.license_key)return err(res,400,'尚未激活专业版');
      const d=await creemLicense('validate',{key:l.license_key,instance_id:l.instance_id});
      if(d.product_id!==PRO_PRODUCT_ID||d.status!=='active'||!d.instance||d.instance.status!=='active'){
        db.prepare('UPDATE license SET status=?,last_validated_at=datetime(\'now\') WHERE id=1').run(d.status||'disabled');
        return err(res,403,'授权已失效：'+(d.status||'未知状态'))}
      saveLicense(l.license_key,d);return send(res,200,licenseJSON())}
    if(p==='/api/license/deactivate'&&method==='POST'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员');
      const l=licenseRow();if(!l||!l.license_key)return err(res,400,'尚未激活专业版');
      await creemLicense('deactivate',{key:l.license_key,instance_id:l.instance_id});
      db.prepare('DELETE FROM license WHERE id=1').run();return send(res,200,licenseJSON())}
    if(p==='/api/moderation/queue'&&method==='GET'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员');
      const rows=db.prepare("SELECT * FROM images WHERE status='pending' ORDER BY id DESC").all();
      return send(res,200,{items:rows.map(r=>imgJSON(req,r))})}
    m=p.match(/^\/api\/moderation\/(\d+)$/);
    if(m&&method==='POST'){if(needAuth())return;if(!user.is_admin)return err(res,403,'仅管理员');
      const{action}=await readJSON(req);
      db.prepare('UPDATE images SET status=? WHERE id=?').run(action==='reject'?'rejected':'approved',+m[1]);
      return send(res,200,{ok:true})}
    if(p.startsWith('/api/'))return err(res,404,'接口不存在');
    // static
    const pubDir=path.join(__dirname,'public');
    let file=path.join(pubDir,p==='/'?'index.html':p);
    if(!file.startsWith(pubDir)||!fs.existsSync(file)||fs.statSync(file).isDirectory())file=path.join(pubDir,'index.html');
    res.writeHead(200,{'Content-Type':MIME_STATIC[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});
    res.end(fs.readFileSync(file));
  }catch(e){console.error(e);if(!res.headersSent)err(res,e.code||500,e.message||'服务器错误')}
});
server.listen(PORT,HOST,()=>console.log(`qitu listening on http://${HOST}:${PORT} data=${DATA_DIR}`));
