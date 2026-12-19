import http from 'node:http';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, stat, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { setDefaultResultOrder } from 'node:dns';
setDefaultResultOrder('ipv4first');
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
const execFileAsync=promisify(execFile);

const root=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse((await readFile(process.env.ZFSN_AI_CONFIG||path.join(root,'config.json'),'utf8').catch(()=> '{}')).replace(/^\uFEFF/,''));
const host=config.host||'127.0.0.1', port=Number(config.port)||8787;
const dataDir=path.resolve(config.dataDir||path.join(root,'..','..','ZFSN-AI-data'));
if(dataDir===path.resolve(root,'..')||dataDir.startsWith(path.resolve(root,'..')+path.sep)) throw Error('dataDir must be outside the website workspace');
await mkdir(dataDir,{recursive:true});
const db=new DatabaseSync(path.join(dataDir,'aihub.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL,created_at INTEGER NOT NULL,username TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,exp INTEGER NOT NULL,FOREIGN KEY(user_id) REFERENCES users(id));
CREATE TABLE IF NOT EXISTS used_assertions(jti TEXT PRIMARY KEY,exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,disk_path TEXT NOT NULL,created_at INTEGER NOT NULL,FOREIGN KEY(user_id) REFERENCES users(id));
CREATE TABLE IF NOT EXISTS local_images(id TEXT PRIMARY KEY,name TEXT NOT NULL,size INTEGER NOT NULL,path TEXT NOT NULL,mtime INTEGER NOT NULL,tags TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS personas(id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL,system_prompt TEXT NOT NULL,model TEXT NOT NULL,public INTEGER NOT NULL DEFAULT 1,enabled INTEGER NOT NULL DEFAULT 1,tool_permissions TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,persona_id TEXT NOT NULL,title TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,FOREIGN KEY(user_id) REFERENCES users(id));
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,created_at INTEGER NOT NULL,meta TEXT NOT NULL DEFAULT '{}',FOREIGN KEY(conversation_id) REFERENCES conversations(id));`);
if(!db.prepare('PRAGMA table_info(users)').all().some(x=>x.name==='username'))db.exec("ALTER TABLE users ADD COLUMN username TEXT NOT NULL DEFAULT ''");
if(!db.prepare('PRAGMA table_info(personas)').all().some(x=>x.name==='tool_permissions'))db.exec("ALTER TABLE personas ADD COLUMN tool_permissions TEXT NOT NULL DEFAULT '[]'");
if(!db.prepare('PRAGMA table_info(personas)').all().some(x=>x.name==='avatar'))db.exec("ALTER TABLE personas ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
if(!db.prepare('PRAGMA table_info(messages)').all().some(x=>x.name==='meta'))db.exec("ALTER TABLE messages ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'");
/* 上下文压缩：早期消息压成一段摘要，避免固定 LIMIT 40 静默丢历史。 */
if(!db.prepare('PRAGMA table_info(conversations)').all().some(x=>x.name==='summary'))db.exec("ALTER TABLE conversations ADD COLUMN summary TEXT NOT NULL DEFAULT ''");
if(!db.prepare('PRAGMA table_info(conversations)').all().some(x=>x.name==='summary_count'))db.exec("ALTER TABLE conversations ADD COLUMN summary_count INTEGER NOT NULL DEFAULT 0");
/* ══ 种子人格只在空库时导入一次 ═══════════════════════════════════
   以前是无条件 ON CONFLICT DO NOTHING，结果站长在后台删掉的人格，
   网关一重启就被 config.json 重新插回来（表现：后台删了，AI Hub 里还在）。
   现在用 meta.personas_seeded 做一次性标记：老库（已有人格）只打标记不再导入。 */
db.exec("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
if(!db.prepare("SELECT v FROM meta WHERE k='personas_seeded'").get()){
 if(!db.prepare('SELECT COUNT(*) AS n FROM personas').get().n){
  for(const p of (config.personas||[])) db.prepare('INSERT INTO personas(id,name,description,system_prompt,model,avatar,public,enabled,tool_permissions) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING').run(String(p.id),String(p.name),String(p.description||''),String(p.systemPrompt||''),String(p.model||'auto'),String(p.avatar||''),p.public===false?0:1,p.enabled===false?0:1,JSON.stringify(Array.isArray(p.toolPermissions)?p.toolPermissions:[]));
  /* 首次建库时给种子人格补上表情包工具；之后一律以后台勾选为准。 */
  for(const row of db.prepare('SELECT id,tool_permissions FROM personas').all()){
   const perms=parseJsonArray(row.tool_permissions);
   let changed=false;
   for(const t of ['search_stickers','send_sticker']) if(!perms.includes(t)){perms.push(t);changed=true;}
   if(changed)db.prepare('UPDATE personas SET tool_permissions=? WHERE id=?').run(JSON.stringify(perms),row.id);
  }
 }
 db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('personas_seeded','1')").run();
}
/* 新工具上线迁移：已有「AI 点赞/评论作品」权限的人格自动补上「AI 作品分类」，只补一次，之后仍以后台勾选为准。 */
if(!db.prepare("SELECT v FROM meta WHERE k='classify_tool_added'").get()){
 for(const row of db.prepare('SELECT id,tool_permissions FROM personas').all()){
  const perms=parseJsonArray(row.tool_permissions);
  if((perms.includes('site_like_work')||perms.includes('site_comment_work'))&&!perms.includes('site_classify_work')){
   perms.push('site_classify_work');
   db.prepare('UPDATE personas SET tool_permissions=? WHERE id=?').run(JSON.stringify(perms),row.id);
  }
 }
 db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES('classify_tool_added','1')").run();
}

/* ══ 表情包索引 ═══════════════════════════════════════════════════
   config.stickerDirs 指向本机表情包目录（可多个），递归索引所有子目录，
   子目录名当作情绪标签（happy / sad / angry …），文件名进搜索词。 */
db.exec(`CREATE TABLE IF NOT EXISTS stickers(id TEXT PRIMARY KEY,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,path TEXT NOT NULL,emotion TEXT NOT NULL,mtime INTEGER NOT NULL,tags TEXT NOT NULL DEFAULT '',pack TEXT NOT NULL DEFAULT '');`);
const stickerRoots=(Array.isArray(config.stickerDirs)?config.stickerDirs:[]).map(x=>path.resolve(String(x)));
const stickerPack=String(config.stickerPack||'kipfel');
const STICKER_MIME={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.bmp':'image/bmp'};
async function reindexStickers(){
 let count=0;
 for(const root of stickerRoots){
  const walk=async(dir,rel)=>{
   let entries;try{entries=await readdir(dir,{withFileTypes:true});}catch{return;}
   for(const ent of entries){
    const full=path.resolve(dir,ent.name);
    if(ent.isSymbolicLink())continue;
    if(ent.isDirectory()){await walk(full,rel?rel+'/'+ent.name:ent.name);continue;}
    if(!ent.isFile())continue;
    const ext=path.extname(ent.name).toLowerCase(),mime=STICKER_MIME[ext];if(!mime)continue;
    const s=await stat(full).catch(()=>null);if(!s||s.size>30*1024*1024)continue;
    const id=createHash('sha256').update(full+'|'+s.size+'|'+s.mtimeMs).digest('hex').slice(0,32);
    const emotion=(rel||'meme').split('/')[0]||'meme';
    const tags=(emotion+' '+ent.name.slice(0,ent.name.length-ext.length).replace(/[_\-]+/g,' ')).toLowerCase();
    db.prepare('INSERT INTO stickers(id,name,mime,size,path,emotion,mtime,tags,pack) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,mime=excluded.mime,size=excluded.size,path=excluded.path,emotion=excluded.emotion,mtime=excluded.mtime,tags=excluded.tags').run(id,ent.name,mime,s.size,full,emotion,s.mtimeMs,tags,stickerPack);
    count++;
   }
  };
  await walk(root,'');
 }
 return count;
}
const secret=config.bridgeSecret||'';
const activeGenerations=new Map();

/* ══ AI 后端配置 ══════════════════════════════════════════════════
   管理员在网站后台（/admin → AI 设置）选 LLM / VLM；配置存在 Cloudflare D1。
   这里用 bridgeSecret 去站点拉同一份配置，缓存一分钟。
   没配站点地址/密钥，或者站点暂时不可达时，回落到 config.json 的 Ollama，
   保证老部署还能用。 */
const settingsUrl=String(config.aiSettingsUrl||(config.siteOrigin?String(config.siteOrigin).replace(/\/+$/,'')+'/api/ai/settings':'')).trim();
const SETTINGS_TTL=Math.max(5000,Number(config.aiSettingsTtlMs)||60000);
let settingsCache=null,settingsAt=0,settingsError='';
function legacySettings(){
 const base=String(config.ollamaUrl||'').replace(/\/+$/,'');
 if(!base)return {provider:'off',baseUrl:'',apiKey:'',llmModel:'',vlmModel:''};
 return {provider:'ollama',baseUrl:base,apiKey:'',llmModel:String(config.model||'llama3.2'),vlmModel:String(config.vlmModel||'')};
}
function normalizeSettings(input){
 const s=input&&typeof input==='object'?input:{};
 const provider=['openai','ollama'].includes(s.provider)?s.provider:'off';
 return {provider,baseUrl:String(s.baseUrl||'').replace(/\/+$/,''),apiKey:String(s.apiKey||''),llmModel:String(s.llmModel||''),vlmModel:String(s.vlmModel||'')};
}
let settingsRefreshing=false;
async function pullSettings(){
 const now=Date.now();
 const res=await fetch(settingsUrl,{headers:{accept:'application/json','x-ai-bridge-secret':secret},signal:AbortSignal.timeout(6000)});
 if(!res.ok)throw Error('站点配置接口 HTTP '+res.status);
 const data=await res.json();
 settingsCache=normalizeSettings(data&&data.settings);
 settingsAt=now;settingsError='';
}
async function getSettings(){
 const now=Date.now();
 if(!settingsUrl||!secret){settingsCache=legacySettings();settingsAt=now;settingsError='';return settingsCache;}
 if(settingsCache){
  /* 有缓存就先返回旧的、后台刷新：站点偶发超时不该拖慢每一次对话。
     之前是同步拉取，本机到站点的网络一抖，每个请求都要先干等 8 秒。 */
  if(!settingsRefreshing&&now-settingsAt>=SETTINGS_TTL){
   settingsRefreshing=true;
   pullSettings()
    .catch(e=>{settingsError=e.message||'读取后台配置失败';settingsAt=Date.now()-SETTINGS_TTL+15000;console.error('[local-ai] AI settings fetch failed:',settingsError);})
    .finally(()=>{settingsRefreshing=false;});
  }
  return settingsCache;
 }
 try{await pullSettings();}
 catch(e){
  settingsError=e.message||'读取后台配置失败';
  settingsCache=legacySettings();
  settingsAt=now-SETTINGS_TTL+30000;
  console.error('[local-ai] AI settings fetch failed:',settingsError);
 }
 return settingsCache||legacySettings();
}
function requireProvider(settings){
 if(settings.provider==='off'||!settings.baseUrl||!settings.llmModel)throw Error('管理员尚未在后台启用 AI 后端（/admin → AI 设置）');
 return settings;
}

const toolDefinitions=[
 {type:'function',function:{name:'search_local_images',description:'Search administrator-indexed local images (photos / generated art) by filename or tags.',parameters:{type:'object',properties:{query:{type:'string'}},required:['query']}}},
 {type:'function',function:{name:'send_image_to_user',description:'Send one indexed local image to the current user by file_id returned from search_local_images.',parameters:{type:'object',properties:{file_id:{type:'string'}},required:['file_id']}}},
 {type:'function',function:{name:'search_stickers',description:'Search the local sticker pack (表情包/梗图) by emotion or keywords. Emotions include happy, sad, angry, confused, shy, afraid, sleep, sneering, surprised, action, meme. Use send_sticker afterwards.',parameters:{type:'object',properties:{query:{type:'string'}},required:['query']}}},
 {type:'function',function:{name:'send_sticker',description:'Send one sticker to the current user. Pass sticker_id from search_stickers. Use it when a short emotional reaction fits; one sticker at a time, never spam.',parameters:{type:'object',properties:{sticker_id:{type:'string'}},required:['sticker_id']}}},
 {type:'function',function:{name:'search_local_files',description:'Search files uploaded by the current user.',parameters:{type:'object',properties:{query:{type:'string'}},required:['query']}}},
 {type:'function',function:{name:'get_file_info',description:'Get metadata for a file uploaded by the current user.',parameters:{type:'object',properties:{file_id:{type:'string'}},required:['file_id']}}},
 {type:'function',function:{name:'get_system_status',description:'Check the configured AI backend and image/sticker index availability.',parameters:{type:'object',properties:{},required:[]}}},
 {type:'function',function:{name:'site_list_works',description:'List published works on the personal website. Use this first whenever the admin describes a work vaguely, mentions a mood/scene/style/theme, or asks to like/comment "that kind of" work. Split a vague Chinese/English description into a few short keywords; if keywords do not match, broaden the search and inspect more candidates before acting. Returns candidate work IDs, titles, descriptions and tags.',parameters:{type:'object',properties:{query:{type:'string',description:'One or more short keywords from the vague description; leave empty to list recent works.'},limit:{type:'integer',description:'How many candidate works to return, 1-30, default 10.'}},required:[]}}},
 {type:'function',function:{name:'site_get_work',description:'Get one published work by work_id: description, tag, media count, like/comment counts and public comments. work_id comes from site_list_works.',parameters:{type:'object',properties:{work_id:{type:'string'}},required:['work_id']}}},
 {type:'function',function:{name:'site_list_messages',description:'Read the latest public guestbook messages on the personal website. Use it when the user asks what visitors said, recent feedback, or wants messages summarized.',parameters:{type:'object',properties:{limit:{type:'integer',description:'How many messages to return, 1-30, default 10.'}},required:[]}}},
 {type:'function',function:{name:'site_overview',description:'One-call digest of the personal website: total published works, latest works and latest guestbook messages, suitable for summarizing the whole site content.',parameters:{type:'object',properties:{},required:[]}}},
 {type:'function',function:{name:'site_read_page',description:'Fetch a page on the personal website and return its readable text (scripts/styles removed). Only same-site paths such as / or /llms.txt are allowed. Use it to summarize a page.',parameters:{type:'object',properties:{path:{type:'string',description:'Same-site path or full URL on the configured site origin.'}},required:['path']}}},
 {type:'function',function:{name:'site_like_work',description:'Admin-only action: like one or more published works. First call site_list_works with the admin\'s vague description and choose matching candidates; if the admin says "这些/那几个/两个/几个" works, you may like multiple candidates in separate tool calls. Never invent a work_id; skip a candidate when its title/description does not match.',parameters:{type:'object',properties:{work_id:{type:'string'}},required:['work_id']}}},
 {type:'function',function:{name:'site_comment_work',description:'Admin-only action: post a comment on one or more published works. The displayed name is the current persona name, not the chat participant name. First call site_list_works to identify candidates; a request like "给那两个作品评论" means call this once per matched work. Keep each comment concise and natural, tailored to that work. Never invent a work_id.',parameters:{type:'object',properties:{work_id:{type:'string'},text:{type:'string',description:'Comment text, max 300 Chinese characters.'}},required:['work_id','text']}}},
 {type:'function',function:{name:'site_classify_work',description:'Admin-only action: set the single category tag (分类标签) of a work. Carry the admin\'s request out for real: first call site_list_works to get the real work_id and existing categories, then call this tool once per matched work. This applies to explicit instructions (for example "把《命》归到文学") and to vague/batch requests (for example "帮我给作品分类"); "开始执行/可以/就这样办" means execute immediately, not just describe the plan. The work_id MUST be the real id returned by site_list_works; never pass the title, never invent an id, and skip works whose title/description do not match. Prefer reusing an existing category; tag must be 1-24 characters.',parameters:{type:'object',properties:{work_id:{type:'string',description:'Real work id from site_list_works (not the title).'},tag:{type:'string',description:'Single category tag, 1-24 characters; reuse an existing category when possible.'}},required:['work_id','tag']}}}
];
const ADMIN_ONLY_TOOLS=new Set(['site_like_work','site_comment_work','site_classify_work']);
/* 站内内容读取：直接调用站点公开接口，只取公开数据，不带 IP / 地理位置等访客隐私。 */
function siteBase(){return String(config.siteOrigin||'').replace(/\/+$/,'');}
/* 本机到站点的公网链路实测经常要 6~12 秒，偶发超时；超时放宽到 30 秒。 */
const SITE_TIMEOUT=30000;
async function siteGetJson(path,timeoutMs){
 const base=siteBase();if(!base)throw Error('网关未配置 siteOrigin（local-ai/config.json 里的站点地址）');
 const res=await fetch(base+path,{headers:{accept:'application/json'},signal:AbortSignal.timeout(Number(timeoutMs)||SITE_TIMEOUT)});
 if(!res.ok)throw Error('站点接口 HTTP '+res.status);
 return res.json();
}
function siteUrl(path){const base=siteBase();return base?base+String(path||''):String(path||'');}
async function siteAction(path,body){
 const base=siteBase();if(!base)throw Error('网关未配置 siteOrigin');
 if(!/^\/api\/ai-action\//.test(path))throw Error('站点操作路径非法');
 /* 列表/分类/点赞是幂等操作，遇到网络超时或站点异常响应自动重试一次；
    评论不重试，避免超时重发造成重复评论。 */
 const retryable=/\/works\/list$|\/category$|\/like$/.test(path);
 for(let attempt=0;;attempt++){
  let res=null,data=null,netErr=null;
  try{
   res=await fetch(base+path,{method:'POST',headers:{accept:'application/json','content-type':'application/json','x-ai-bridge-secret':secret},body:JSON.stringify(body||{}),signal:AbortSignal.timeout(SITE_TIMEOUT)});
   data=await res.json().catch(()=>null);
  }catch(e){netErr=e;}
  if(netErr||!res||res.status>=500||res.status===429||!data){
   const err=netErr||Error('站点操作 HTTP '+(res?res.status:'?')+'（站点响应异常）');
   if(retryable&&attempt===0){console.warn('[local-ai] site action retry:',path.slice(0,80),err.message);await new Promise(r=>setTimeout(r,600));continue;}
   throw err;
  }
  if(!res.ok||data.ok===false)throw Error(data.error||('站点操作 HTTP '+res.status));
  return data;
 }
}
function htmlToText(html){
 return String(html||'')
  .replace(/<script[\s\S]*?<\/script>/gi,' ')
  .replace(/<style[\s\S]*?<\/style>/gi,' ')
  .replace(/<!--[\s\S]*?-->/g,' ')
  .replace(/<\/(p|div|li|h\d|tr|br|section|article)>/gi,'\n')
  .replace(/<br\s*\/?>/gi,'\n')
  .replace(/<[^>]+>/g,' ')
  .replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'")
  .replace(/[ \t\r\f\v]+/g,' ')
  .replace(/\n\s*\n+/g,'\n\n')
  .trim();
}

/* 标题兜底：模型有时把作品标题当 work_id 传；按标题精确/包含匹配到唯一作品就解析成真实 id，
   匹配失败或有歧义时把候选 id 反馈给模型，让它带着真实 id 重试。 */
async function resolveWorkId(user,rawId){
 const id=String(rawId||'').trim();
 if(/^[a-f0-9]{8,32}$/i.test(id))return id;
 if(!id)throw Error('作品 ID 无效：请先调用 site_list_works，使用返回的真实 id，不要传作品标题');
 const data=user.role==='admin'?await siteAction('/api/ai-action/works/list',{}):await siteGetJson('/api/works');
 const items=Array.isArray(data.items)?data.items:[];
 const norm=s=>String(s||'').toLowerCase().replace(/[\s　_]+/g,'');
 const n=norm(id);
 const exact=items.filter(w=>norm(w.title)===n);
 const contains=items.filter(w=>{const t=norm(w.title);return t&&(t.includes(n)||n.includes(t));});
 const pool=exact.length?exact:contains;
 if(pool.length===1)return pool[0].id;
 const hint=pool.length||items.slice(0,10);
 throw Error('未能唯一匹配作品「'+id+'」，请从下列候选选择真实 id 后再调用：'+hint.map(w=>w.id+'《'+w.title+'》').join('；'));
}
async function toolResult(name,args,user,emit,settings,persona){
 if(!args||typeof args!=='object'||Array.isArray(args))throw Error('工具参数必须是对象');
 if(name==='site_like_work'){
  if(user.role!=='admin')throw Error('只有管理员可以让 AI 给作品点赞');
  const id=String(args.work_id||'').trim();if(!/^[a-f0-9]{8,32}$/i.test(id))throw Error('作品 ID 无效');
  const data=await siteAction('/api/ai-action/works/'+encodeURIComponent(id)+'/like',{});
  return {action:'like',work_id:id,liked:!!data.liked,likes:Number(data.likes)||0,source:'ai'};
 }
 if(name==='site_comment_work'){
  if(user.role!=='admin')throw Error('只有管理员可以让 AI 给作品评论');
  const id=String(args.work_id||'').trim();if(!/^[a-f0-9]{8,32}$/i.test(id))throw Error('作品 ID 无效');
  const text=String(args.text||'').trim();if(!text)throw Error('评论内容不能为空');if(text.length>300)throw Error('评论不能超过 300 字');
  const author=String((persona&&persona.name)||'AI').trim().slice(0,24)||'AI';
  /* 带上 persona_id：站点把 -ua- 记成 ai-gateway:<id>，人格之后改名时能精准回改这条评论的署名。 */
  const personaId=String((persona&&persona.id)||'').trim();
  /* 带上人格头像：网页评论区按 avatar 渲染，不再只显示首字母。 */
  let avatar=String((persona&&persona.avatar)||'').trim().slice(0,300);
  if(avatar&&!/^(https?:|\/)/i.test(avatar)&&/^[\w\-./%]+$/.test(avatar))avatar='/'+avatar.replace(/^\/+/, '');
  const data=await siteAction('/api/ai-action/works/'+encodeURIComponent(id)+'/comments',{name:author,text,persona_id:personaId,avatar});
  return {action:'comment',work_id:id,author,comment:(data.item||{}).text||text,comment_id:(data.item||{}).id||'',avatar:data.item&&data.item.avatar||avatar,source:'ai'};
 }
 if(name==='site_classify_work'){
  if(user.role!=='admin')throw Error('只有管理员可以让 AI 给作品分类');
  const id=await resolveWorkId(user,args.work_id);
  const tag=String(args.tag!==undefined?args.tag:args.category||'').replace(/[\u0000-\u001f\u007f]/g,'').trim();
  if(!tag)throw Error('分类标签不能为空');if(tag.length>24)throw Error('分类标签不能超过 24 个字');
  const data=await siteAction('/api/ai-action/works/'+encodeURIComponent(id)+'/category',{tag});
  const item=(data&&data.item)||{};
  return {action:'classify',work_id:id,tag:item.tag||tag,previous_tag:item.previousTag||'',source:'ai'};
 }
 if(name==='site_list_works'){
  const limit=Math.min(Math.max(Number(args.limit)||10,1),30);
  const raw=String(args.query||'').trim();
  const q=raw.toLowerCase();
  const data=user.role==='admin'?await siteAction('/api/ai-action/works/list',{}):await siteGetJson('/api/works');
  let items=(Array.isArray(data.items)?data.items:[]).map(w=>({id:w.id,title:w.title,desc:String(w.desc||'').slice(0,300),tag:w.tag||'',private:Number(w.private)?1:0,time:w.time||'',likes:Number(w.likes!==undefined?w.likes:w.like_count)||0,comments:Number(w.comments!==undefined?w.comments:w.comment_count)||0,images:(w.images||[]).length,video:w.video?'有视频':'',url:siteUrl('/#work/'+w.id)}));
  if(q){
   const terms=q.split(/[\s,，、;；/]+/).map(t=>t.trim()).filter(Boolean).slice(0,8);
   const scored=items.map(x=>{const text=(x.title+' '+x.desc+' '+x.tag).toLowerCase();let score=0;for(const t of terms){if(!t)continue;if(text.includes(t))score+=3;else{const alt=t.length>1?t.slice(0,Math.max(2,Math.floor(t.length*0.6))):'';if(alt&&text.includes(alt))score+=1;}}return {...x,score};});
   const hits=scored.filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
   items=hits.length?hits:scored;
  }
  const existingTags=[...new Set(items.map(x=>x.tag).filter(Boolean))].sort();
  return {site:siteUrl('/'),total:items.length,works:items.slice(0,limit),existingTags,hint:'模糊描述要先从候选里挑标题/简介/标签最匹配的作品；想了解单件再调用 site_get_work，点赞、评论或分类必须使用上面返回的真实 id，不要传标题；分类标签优先复用 existingTags 里已有的分类。'};
 }
 if(name==='site_get_work'){
  const id=await resolveWorkId(user,args.work_id);
  const data=await siteGetJson('/api/works/'+encodeURIComponent(id));
  const w=data.item||{};
  return {work:{id:w.id,title:w.title,desc:w.desc||'',tag:w.tag||'',time:w.time||'',link:w.link||'',images:w.images||[],video:w.video||'',files:(w.files||[]).length,likes:Number(w.like_count)||0,comments:Number(w.comment_count)||0,url:siteUrl('/#work/'+w.id)},comments:(Array.isArray(data.commentList)?data.commentList:[]).slice(0,20).map(c=>({name:c.name,text:String(c.text||'').slice(0,300),time:c.time||''}))};
 }
 if(name==='site_list_messages'){
  const limit=Math.min(Math.max(Number(args.limit)||10,1),30);
  const data=await siteGetJson('/api/messages?limit='+limit);
  return {total:Number(data.count)||0,messages:(Array.isArray(data.items)?data.items:[]).slice(0,limit).map(m=>({name:m.name,text:String(m.text||'').slice(0,400),time:m.time||'',images:(m.images||[]).length,voices:(m.voices||[]).length}))};
 }
 if(name==='site_overview'){
  const [works,messages]=await Promise.all([siteGetJson('/api/works'),siteGetJson('/api/messages?limit=10')]);
  const list=Array.isArray(works.items)?works.items:[];
  return {site:siteUrl('/'),worksTotal:list.length,latestWorks:list.slice(0,10).map(w=>({id:w.id,title:w.title,desc:String(w.desc||'').slice(0,120),tag:w.tag||'',time:w.time||''})),messagesTotal:Number(messages.count)||0,latestMessages:(Array.isArray(messages.items)?messages.items:[]).slice(0,10).map(m=>({name:m.name,text:String(m.text||'').slice(0,200),time:m.time||''})),pages:{home:siteUrl('/'),works:siteUrl('/#works'),guest:siteUrl('/#guest')},hint:'这是整站公开内容摘要，可直接据此总结，不要编造没有出现在数据里的作品或留言。'};
 }
 if(name==='site_read_page'){
  const raw=String(args.path||'').trim();
  if(!raw)throw Error('请提供站内路径，例如 / 或 /llms.txt');
  let target;
  if(/^https?:/i.test(raw)){target=raw;}
  else{if(!raw.startsWith('/'))throw Error('路径必须以 / 开头');target=siteBase()+raw;}
  const base=siteBase();if(!base)throw Error('网关未配置 siteOrigin');
  let u;try{u=new URL(target);}catch(_){throw Error('页面地址无效');}
  if(u.origin!==new URL(base).origin)throw Error('只允许读取本站页面');
  if(u.pathname.startsWith('/api/'))throw Error('不允许读取接口地址');
  const res=await fetch(u.href,{headers:{accept:'text/html,text/plain'},signal:AbortSignal.timeout(12000)});
  if(!res.ok)throw Error('页面 HTTP '+res.status);
  const type=String(res.headers.get('content-type')||'');
  if(!/text\/html|text\/plain|application\/xml/.test(type))throw Error('该地址不是网页文本（'+type+'）');
  const text=htmlToText(await res.text()).slice(0,5000);
  return {url:u.href,chars:text.length,text,hint:text?'可直接据此总结页面内容；若内容为空说明页面靠脚本渲染。':'没有提取到正文'};
 }
 if(name==='get_system_status')return {provider:settings.provider,llmModel:settings.llmModel,vlmModel:settings.vlmModel||null,indexedImages:db.prepare('SELECT COUNT(*) AS n FROM local_images').get().n,indexedStickers:db.prepare('SELECT COUNT(*) AS n FROM stickers').get().n,stickerDirs:stickerRoots.length};
 if(name==='search_local_images'){const q=String(args.query||'').trim().slice(0,160).toLowerCase();if(!q)return {images:[]};const terms=q.split(/\s+/).slice(0,8);const rows=db.prepare('SELECT id,name,size,tags FROM local_images').all().filter(x=>terms.every(t=>(x.name+' '+x.tags).toLowerCase().includes(t))).slice(0,10);return rows.length?{images:rows.map(x=>({file_id:x.id,name:x.name,size:x.size})),hint:'要发给对方就立刻调用 send_image_to_user，file_id 用上面第一张的。'}:{images:[],hint:'没有命中，换更短的关键词（如 街道 / VRChat / 插画）再搜一次。'};}
 if(name==='send_image_to_user'){let id=String(args.file_id||args.id||'').trim().replace(/[^a-f0-9]/gi,'').toLowerCase();let row=id.length===32?db.prepare('SELECT id,name,path FROM local_images WHERE id=?').get(id):null;if(!row){const k=String(args.name||args.query||args.keyword||'').trim();if(k){const terms=k.toLowerCase().split(/\s+/).slice(0,6),all=db.prepare('SELECT id,name,path FROM local_images').all();row=all.find(x=>terms.every(t=>x.name.toLowerCase().includes(t)))||all.find(x=>terms.some(t=>x.name.toLowerCase().includes(t)))||null;}}if(!row)throw Error('没有找到图片，请先用 search_local_images 搜索，再把返回的 file_id 原样传入');const ext=String(row.path.split('.').pop()||'').toLowerCase();const mime=ext==='png'?'image/png':ext==='webp'?'image/webp':ext==='gif'?'image/gif':ext==='avif'?'image/avif':'image/jpeg';emit('image',{id:row.id,name:row.name,mime,url:'/api/images/'+row.id});return {sent:true,file_id:row.id,name:row.name};}
 if(name==='search_stickers'){const q=String(args.query||'').trim().slice(0,160);const all=db.prepare('SELECT id,name,emotion,tags FROM stickers').all();const noise=['表情','表情包','图片','图','一张','个','的','发','来'];let terms=stickerTerms(q).filter(t=>t&&!noise.includes(t));let rows=terms.length?all.filter(x=>terms.every(t=>(x.name+' '+x.tags+' '+x.emotion).toLowerCase().includes(t))):all;if(!rows.length&&terms.length)rows=all.filter(x=>terms.some(t=>(x.name+' '+x.tags+' '+x.emotion).toLowerCase().includes(t)));if(!rows.length)rows=all;return {count:rows.length,stickers:rows.slice(0,12).map(x=>({sticker_id:x.id,name:x.name,emotion:x.emotion})),hint:'要发给对方就立刻调用 send_sticker，sticker_id 用上面最合适的那张的。'};}
 if(name==='send_sticker'){let id=String(args.sticker_id||args.id||'').trim().replace(/[^a-f0-9]/gi,'').toLowerCase();let row=id.length===32?db.prepare('SELECT id,name,emotion,mime FROM stickers WHERE id=?').get(id):null;if(!row){const k=String(args.emotion||args.name||args.query||'').trim().slice(0,80);if(k){const terms=stickerTerms(k);const cands=db.prepare('SELECT id,name,emotion,mime,tags FROM stickers').all().filter(x=>terms.every(t=>(x.name+' '+x.tags+' '+x.emotion).toLowerCase().includes(t)));if(cands.length)row=cands[Math.floor(Math.random()*cands.length)];}}if(!row)throw Error('没有找到匹配的表情包，请先用 search_stickers 搜索并带上它返回的 sticker_id');emit('sticker',{id:row.id,name:row.name,emotion:row.emotion,mime:row.mime,url:'/api/stickers/'+row.id});return {sent:true,sticker_id:row.id,name:row.name};}
 if(name==='search_local_files'){const q=String(args.query||'').trim().slice(0,160).toLowerCase();if(!q)return {files:[]};return {files:db.prepare('SELECT id,name,mime,size FROM files WHERE user_id=? AND lower(name) LIKE ? LIMIT 10').all(user.id,'%'+q+'%')};}
 if(name==='get_file_info'){const id=String(args.file_id||'');const f=db.prepare('SELECT id,name,mime,size,created_at FROM files WHERE id=? AND user_id=?').get(id,user.id);if(!f)throw Error('文件不存在或无权访问');return f;}
 throw Error('未注册该工具');
}
async function backupDatabase(){const dir=path.join(dataDir,'backups');await mkdir(dir,{recursive:true});const dest=path.join(dir,`aihub-${new Date().toISOString().slice(0,10)}.sqlite`);if(!(await stat(dest).catch(()=>null)))await backup(db,dest);const files=(await readdir(dir)).filter(x=>/^aihub-\d{4}-\d{2}-\d{2}\.sqlite$/.test(x)).sort().reverse();for(const old of files.slice(7))await unlink(path.join(dir,old)).catch(()=>{});}
await backupDatabase().catch(e=>console.error('[local-ai] backup failed:',e.message));
setInterval(()=>backupDatabase().catch(e=>console.error('[local-ai] backup failed:',e.message)),24*60*60*1000).unref();
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
const readJson=req=>new Promise((resolve,reject)=>{let s='';req.on('data',c=>{s+=c;if(s.length>1024*1024){reject(Error('请求过大'));req.destroy();}});req.on('end',()=>{try{resolve(JSON.parse(s||'{}'));}catch{reject(Error('JSON 无效'));}});req.on('error',reject);});
const readBuffer=(req,limit)=>new Promise((resolve,reject)=>{const chunks=[];let size=0;req.on('data',c=>{size+=c.length;if(size>limit){reject(Error('文件超过大小限制'));req.destroy();return;}chunks.push(c);});req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject);});
const b64=s=>Buffer.from(s,'base64url').toString('utf8');
const parseMeta=s=>{try{const v=JSON.parse(s||'{}');return v&&typeof v==='object'?v:{};}catch{return {};}};
function parseJsonArray(s){try{const v=JSON.parse(s||'[]');return Array.isArray(v)?v:[];}catch{return [];}}
/* 中文情绪词映射到表情包目录名，模型说「开心」也能搜到 happy。 */
const STICKER_ALIASES={开心:'happy',高兴:'happy',快乐:'happy',好笑:'happy',笑:'happy',难过:'sad',伤心:'sad',悲伤:'sad',委屈:'sad',生气:'angry',愤怒:'angry',火大:'angry',疑惑:'confused',困惑:'confused',问号:'confused',害羞:'shy',羞涩:'害羞',害怕:'afraid',恐惧:'afraid',困:'sleep',睡觉:'sleep',困了:'sleep',累:'sleep',嘲讽:'sneering',鄙视:'sneering',无语:'sneering',嫌弃:'sneering',惊讶:'surprised',震惊:'surprised',吃惊:'surprised',动作:'action',抱抱:'action',贴贴:'action',梗图:'meme',表情:'meme'};
function stickerTerms(q){return String(q||'').toLowerCase().split(/\s+/).filter(Boolean).map(t=>STICKER_ALIASES[t]||t);}
function assertion(token){if(!secret||typeof token!=='string')return null;const p=token.split('.');if(p.length!==3)return null;const data=p[0]+'.'+p[1],sig=createHmac('sha256',secret).update(data).digest();let got;try{got=Buffer.from(p[2],'base64url');}catch{return null;}if(got.length!==sig.length||!timingSafeEqual(got,sig))return null;try{const h=JSON.parse(b64(p[0])),v=JSON.parse(b64(p[1]));if(h.alg!=='HS256'||v.aud!=='zfsn-local-ai'||!v.sub||!v.jti||v.exp*1000<Date.now()||v.exp*1000>Date.now()+120000)return null;return v;}catch{return null;}}
function session(req){const t=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('zfsn_ai_sid='))?.slice(12);if(!t)return null;const hash=createHash('sha256').update(decodeURIComponent(t)).digest('hex');const row=db.prepare('SELECT u.id,u.name,u.role,s.exp FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?').get(hash);return row&&row.exp>Date.now()?{...row,hash}:null;}
/* 站点后台（Cloudflare Worker）用人格管理接口时带这个头，浏览器永远拿不到密钥。 */
function bridgeOk(req){
 const h=req.headers['x-ai-bridge-secret'];
 if(!secret||typeof h!=='string'||!h)return false;
 try{return h.length===secret.length&&timingSafeEqual(Buffer.from(h),Buffer.from(secret));}catch{return false;}
}

/* ══ 上游对话 ════════════════════════════════════════════════════
   两套协议共用同一种内部消息格式：
     {role, content, tool_calls?:[{id,name,arguments}], tool_call_id?, name?}
   出口再按 OpenAI / Ollama 各自的字段名翻译。 */
function toOpenAIMessages(messages){
 return messages.map(m=>{
  if(m.role==='tool')return {role:'tool',tool_call_id:m.tool_call_id||m.name||'tool',content:String(m.content||'')};
  if(m.role==='assistant'){
   const item={role:'assistant',content:m.content||null};
   if(Array.isArray(m.tool_calls)&&m.tool_calls.length)item.tool_calls=m.tool_calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.arguments||{})}}));
   return item;
  }
  return {role:m.role,content:String(m.content||'')};
 });
}
/* ══ 上下文压缩 ══════════════════════════════════════════════════
   以前历史固定只取最近 40 条，超出部分无声消失（用户感觉 AI 失忆）。
   现在超过 TRIGGER 就把最老的部分压成一段摘要存进 conversations.summary，
   后续只带「摘要 + 最近 KEEP 条」，长会话也能记住早期信息。 */
const HISTORY_KEEP=20,HISTORY_TRIGGER=40;
const summaryJobs=new Set();
function transcriptOf(rows){
 /* 只带最近 40 条、每条截断 120 字：ollama 默认 num_ctx 很小，喂太多会让模型直接吐空。 */
 return rows.slice(-40).map(r=>`${r.role==='user'?'用户':'AI'}：${String(r.content||'').replace(/\s+/g,' ').slice(0,120)}`).join('\n');
}
async function compressHistory(settings,model,rows,previous){
 const prompt='把下面这段聊天压缩成不超过 300 字的中文摘要，保留：用户是谁及其偏好、关键事实与结论、未完成的事项、AI 承诺过的事。不要评价、不要客套，直接输出摘要正文。\n\n'+(previous?('【已有摘要】\n'+previous+'\n\n'):'')+'【新增对话】\n'+transcriptOf(rows);
 const signal=AbortSignal.timeout(90000);
 /* ollama 走原生 /api/chat，其他 provider 走 OpenAI 兼容端点。 */
 if(settings.provider==='ollama'){
  const res=await fetch(settings.baseUrl+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({model,stream:false,think:false,messages:[{role:'user',content:prompt}],options:{temperature:0.2,num_predict:500,num_ctx:8192}})});
  if(!res.ok){const t=await res.text().catch(()=>'');throw Error('摘要上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,120):''));}
  const data=await res.json(),msg=data.message||{};
  /* 推理型模型（deepseek 之类）会把内容全放 thinking，content 为空；thinking 的结论在末尾，取尾部。 */
  let text=String(msg.content||'').trim();
  if(!text)text=String(msg.thinking||'').trim();
  text=text.replace(/\s+/g,' ');
  if(text.length>600)text=text.slice(-600);
  if(!text)console.warn('[local-ai] summary empty, model=' + String(data.model||''));
  console.log('[local-ai] summary generated', text.length, 'chars');
  return text;
 }
 const headers={'content-type':'application/json'};if(settings.apiKey)headers.authorization='Bearer '+settings.apiKey;
 const res=await fetch(settings.baseUrl+'/chat/completions',{method:'POST',headers,signal,body:JSON.stringify({model,stream:false,messages:[{role:'user',content:prompt}],max_tokens:400,temperature:0.2})});
 if(!res.ok){const t=await res.text().catch(()=>'');throw Error('摘要上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,120):''));}
 const data=await res.json(),msg=(data.choices&&data.choices[0]&&data.choices[0].message)||{};
 return String(msg.content||'').trim().replace(/\s+/g,' ').slice(0,600);
}
function toOllamaMessages(messages){
 return messages.map(m=>{
  if(m.role==='tool')return {role:'tool',content:String(m.content||''),tool_name:m.name||''};
  if(m.role==='assistant'){
   const item={role:'assistant',content:m.content||''};
   if(Array.isArray(m.tool_calls)&&m.tool_calls.length)item.tool_calls=m.tool_calls.map(c=>({function:{name:c.name,arguments:c.arguments||{}}}));
   return item;
  }
  return {role:m.role,content:String(m.content||'')};
 });
}
function parseArgs(value){if(value&&typeof value==='object')return value;try{const v=JSON.parse(String(value||'{}'));return v&&typeof v==='object'?v:{};}catch{return {};}}
/* 兜底：部分本地模型没把工具调用写进 tool_calls 字段，而是把 JSON 片段塞在正文里；
   这里扫一遍正文，把已授权工具的调用解析出来，避免模型只回文字、不落库。 */
function extractCallsFromText(text,tools){
 const names=new Set(tools.map(t=>t.function.name));
 const out=[];
 const blocks=String(text||'').match(/\{(?:[^{}]|\{[^{}]*\})*\}/g)||[];
 for(const block of blocks){
  let obj;try{obj=JSON.parse(block);}catch{continue;}
  let candidate=obj;
  if(Array.isArray(obj.tool_calls)&&obj.tool_calls[0]&&obj.tool_calls[0].function)candidate=obj.tool_calls[0].function;
  else if(obj.function&&typeof obj.function==='object')candidate=obj.function;
  const name=String(candidate.name||candidate.tool_name||'');
  if(names.has(name)){
   const args=typeof candidate.arguments==='object'&&candidate.arguments?candidate.arguments:parseArgs(candidate.arguments);
   out.push({id:randomBytes(6).toString('hex'),name,arguments:args});
  }
 }
 return out;
}
async function streamOpenAI(settings,{model,messages,tools,signal,onToken}){
 const headers={'content-type':'application/json'};
 if(settings.apiKey)headers.authorization='Bearer '+settings.apiKey;
 const res=await fetch(settings.baseUrl+'/chat/completions',{method:'POST',headers,signal,body:JSON.stringify({model,stream:true,messages:toOpenAIMessages(messages),tools:tools.length?tools:undefined,tool_choice:tools.length?'auto':undefined})});
 if(!res.ok){const t=await res.text().catch(()=>'');throw Error('上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,180):''));}
 const reader=res.body.getReader(),decoder=new TextDecoder();let buf='',text='',calls=[];
 for(;;){
  const {value,done}=await reader.read();buf+=decoder.decode(value||new Uint8Array(),{stream:!done});
  let boundary;
  while((boundary=buf.search(/\r?\n\r?\n/))>=0){
   const chunk=buf.slice(0,boundary),sep=/^\r?\n\r?\n/.exec(buf.slice(boundary))[0];buf=buf.slice(boundary+sep.length);
   for(const line of chunk.split(/\r?\n/)){
    const trimmed=line.trim();if(!trimmed.startsWith('data:'))continue;
    const payload=trimmed.slice(5).trim();if(!payload||payload==='[DONE]')continue;
    let part;try{part=JSON.parse(payload);}catch{continue;}
    const choice=(part.choices&&part.choices[0])||{},delta=choice.delta||{};
    if(typeof delta.content==='string'&&delta.content){text+=delta.content;onToken&&onToken(delta.content);}
    if(Array.isArray(delta.tool_calls))for(const call of delta.tool_calls){
     const idx=Number.isInteger(call.index)?call.index:calls.length;
     const slot=calls[idx]=calls[idx]||{id:'',name:'',arguments:''};
     if(call.id)slot.id=call.id;
     if(call.function&&call.function.name)slot.name=call.function.name;
     if(call.function&&typeof call.function.arguments==='string')slot.arguments+=call.function.arguments;
    }
   }
  }
  if(done)break;
 }
 return {text,calls:calls.filter(Boolean).map(c=>({id:c.id||randomBytes(6).toString('hex'),name:c.name,arguments:parseArgs(c.arguments)}))};
}
async function streamOllama(settings,{model,messages,tools,signal,onToken}){
 const res=await fetch(settings.baseUrl+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({model,stream:true,messages:toOllamaMessages(messages),tools:tools.length?tools:undefined,think:false,options:{temperature:0.3,num_ctx:8192,num_predict:1200}})});
 if(!res.ok)throw Error('Ollama HTTP '+res.status);
 const reader=res.body.getReader(),decoder=new TextDecoder();let buf='',text='',calls=[];
 for(;;){
  const {value,done}=await reader.read();buf+=decoder.decode(value||new Uint8Array(),{stream:!done});
  const lines=buf.split('\n');buf=lines.pop()||'';
  for(const line of lines){
   if(!line.trim())continue;let part;try{part=JSON.parse(line);}catch{continue;}
   const msg=part.message||{};
   if(msg.content){text+=msg.content;onToken&&onToken(msg.content);}
   if(Array.isArray(msg.tool_calls))for(const call of msg.tool_calls)calls.push({id:randomBytes(6).toString('hex'),name:call.function?.name||'',arguments:call.function?.arguments||{}});
   if(part.done)break;
  }
  if(done)break;
 }
 /* 模型没把调用写进 tool_calls 时，从正文 JSON 片段兜底解析一次。 */
 if(!calls.length&&text)calls=extractCallsFromText(text,tools);
 return {text,calls};
}
function streamChat(settings,options){return settings.provider==='ollama'?streamOllama(settings,options):streamOpenAI(settings,options);}

/* ══ 看图（VLM）══════════════════════════════════════════════════
   先用 VLM 把图片转成文字描述，再交给 LLM 继续对话：
   这样即使 LLM 本身不支持视觉，图片内容也能在多轮对话里保留下来。 */
async function describeImages(settings,images,signal){
 const model=settings.vlmModel;
 if(!model)throw Error('管理员尚未配置 VLM 模型，暂不能理解图片');
 const prompt='请客观、详细地描述图片内容：主体、动作、场景、界面或文字信息。只描述确实看得见的内容，不要编造。';
 const parts=images.map(img=>({mime:img.mime,b64:img.bytes.toString('base64')}));
 if(settings.provider==='ollama'){
  const res=await fetch(settings.baseUrl+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({model,stream:false,messages:[{role:'user',content:prompt,images:parts.map(p=>p.b64)}]})});
  if(!res.ok){const t=await res.text().catch(()=>'');throw Error('VLM 上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,160):''));}
  const data=await res.json();
  return String((data.message&&data.message.content)||'').trim();
 }
 const headers={'content-type':'application/json'};
 if(settings.apiKey)headers.authorization='Bearer '+settings.apiKey;
 const content=[{type:'text',text:prompt},...parts.map(p=>({type:'image_url',image_url:{url:'data:'+p.mime+';base64,'+p.b64}}))];
 const res=await fetch(settings.baseUrl+'/chat/completions',{method:'POST',headers,signal,body:JSON.stringify({model,stream:false,messages:[{role:'user',content}],max_tokens:1024})});
 if(!res.ok){const t=await res.text().catch(()=>'');throw Error('VLM 上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,160):''));}
 const data=await res.json(),choice=(data.choices&&data.choices[0])||{},message=choice.message||{};
 return String(message.content||'').trim();
}

/* ══ 后台作品编辑：AI 改进 ═════════════════════════════════════════
   后台发布作品页调用：读取当前标题/分类/正文 + 已上传图片（可选 VLM），
   返回改进后的 {title, tag, desc}。正文强制使用 Markdown + 小卡片语法。 */
function cleanWorkText(v,max){
 return String(v==null?'':v).replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim().slice(0,max);
}
function extractJsonObject(text){
 let s=String(text||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
 try{const v=JSON.parse(s);if(v&&typeof v==='object'&&!Array.isArray(v))return v;}catch(_){}
 const a=s.indexOf('{'),b=s.lastIndexOf('}');
 if(a>=0&&b>a){try{const v=JSON.parse(s.slice(a,b+1));if(v&&typeof v==='object'&&!Array.isArray(v))return v;}catch(_){}}
 throw Error('AI 返回内容不是有效 JSON，请重试');
}
/* 视觉模型对超大原图很慢（1359px 原图在 CPU 上可能超过 60s）；
   先用 Windows 自带 System.Drawing 压到最长边 640px 的 JPEG，再交给 VLM，几秒内就能返回。 */
async function downscaleWorkImage(img){
 if(process.platform!=='win32')return img;
 const tmpDir=path.join(os.tmpdir(),'zfsn-ai-imgs');
 await mkdir(tmpDir,{recursive:true});
 const id=randomBytes(6).toString('hex');
 const inp=path.join(tmpDir,id+'.bin'),out=path.join(tmpDir,id+'.jpg');
 try{
  await writeFile(inp,img.bytes);
  const script=[
   'Add-Type -AssemblyName System.Drawing;',
   '$ErrorActionPreference="Stop";',
   '$src=[System.Drawing.Image]::FromFile(\''+inp.replace(/'/g,"''")+'\');',
   'try{ $m=640; $scale=[Math]::Min(1.0,[Math]::Min($m/$src.Width,$m/$src.Height));',
   '$nw=[Math]::Max(1,[int][Math]::Round($src.Width*$scale)); $nh=[Math]::Max(1,[int][Math]::Round($src.Height*$scale));',
   '$bmp=New-Object System.Drawing.Bitmap $nw,$nh; $g=[System.Drawing.Graphics]::FromImage($bmp);',
   '$g.Clear([System.Drawing.Color]::White); $g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;',
   '$g.DrawImage($src,0,0,$nw,$nh); $g.Dispose();',
   '$bmp.Save(\''+out.replace(/'/g,"''")+'\',[System.Drawing.Imaging.ImageFormat]::Jpeg); $bmp.Dispose(); } finally { $src.Dispose(); }'
  ].join(' ');
  await execFileAsync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{timeout:15000,windowsHide:true});
  const buf=await readFile(out);
  if(buf.length&&buf.length<4*1024*1024)return {mime:'image/jpeg',bytes:buf};
 }catch(e){console.error('[local-ai] downscale work image failed:',e.message);}
 finally{unlink(inp).catch(()=>{});unlink(out).catch(()=>{});}
 return img;
}
async function fetchWorkImages(paths){
 const base=siteBase();if(!base)return [];
 let baseOrigin;try{baseOrigin=new URL(base).origin;}catch{return [];}
 const siteRoot=path.resolve(root,'..'),assetsRoot=path.resolve(siteRoot,'assets')+path.sep;
 const extMime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'};
 const out=[];let total=0;
 for(const raw of paths.slice(0,12)){
  if(out.length>=3)break;
  const s=String(raw||'').trim();if(!s)continue;
  /* 新上传但还没发布的作品图片只存在于本地仓库 assets/ 下，优先直读本地文件给 VLM。 */
  if(/^\/?assets\//i.test(s)){
   const local=path.resolve(siteRoot,s.replace(/^\/+/,''));
   if(local.startsWith(assetsRoot)&&existsSync(local)){
    try{
     const ext=path.extname(local).toLowerCase(),mime=extMime[ext]||'';
     if(mime){
      const buf=await readFile(local);
      if(buf.length&&buf.length<=4*1024*1024&&total+buf.length<=8*1024*1024){total+=buf.length;out.push(await downscaleWorkImage({mime,bytes:buf}));continue;}
     }
    }catch(_){}
   }
  }
  const target=/^https?:\/\//i.test(s)?s:siteUrl('/'+s.replace(/^\/+/,''));
  let u;try{u=new URL(target);}catch{continue;}
  if(u.origin!==baseOrigin)continue;
  try{
   const res=await fetch(u.href,{signal:AbortSignal.timeout(25000)});
   if(!res.ok)continue;
   const type=String(res.headers.get('content-type')||'').toLowerCase();
   const mime=type.startsWith('image/png')?'image/png':(type.startsWith('image/jpeg')||type.startsWith('image/jpg'))?'image/jpeg':type.startsWith('image/webp')?'image/webp':'';
   if(!mime)continue;
   const len=Number(res.headers.get('content-length')||0);if(len&&len>4*1024*1024)continue;
   const buf=Buffer.from(await res.arrayBuffer());
   if(!buf.length||buf.length>4*1024*1024||total+buf.length>8*1024*1024)continue;
   total+=buf.length;out.push(await downscaleWorkImage({mime,bytes:buf}));
  }catch(_){}
 }
 return out;
}
async function callWorkLLM(settings,prompt,system){
 const model=settings.llmModel,signal=AbortSignal.timeout(75000);
 if(settings.provider==='ollama'){
  const res=await fetch(settings.baseUrl+'/api/chat',{method:'POST',headers:{'content-type':'application/json'},signal,body:JSON.stringify({model,stream:false,think:false,format:'json',messages:[{role:'system',content:system},{role:'user',content:prompt}],options:{temperature:0.65}})});
  if(!res.ok){const t=await res.text().catch(()=>'');throw Error('LLM 上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,160):''));}
  const data=await res.json();return String((data.message&&data.message.content)||'').trim();
 }
 const headers={'content-type':'application/json'};if(settings.apiKey)headers.authorization='Bearer '+settings.apiKey;
 const res=await fetch(settings.baseUrl+'/chat/completions',{method:'POST',headers,signal,body:JSON.stringify({model,stream:false,messages:[{role:'system',content:system},{role:'user',content:prompt}],temperature:0.65,max_tokens:3500})});
 if(!res.ok){const t=await res.text().catch(()=>'');throw Error('LLM 上游 HTTP '+res.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,160):''));}
 const data=await res.json(),choice=(data.choices&&data.choices[0])||{},message=choice.message||{};
 return String(message.content||'').trim();
}
async function improveWorkCopy(body){
 const settings=requireProvider(await getSettings());
 const title=cleanWorkText(body&&body.title,60),tag=cleanWorkText(body&&body.tag,24),desc=cleanWorkText(body&&body.desc,50000);
 const promptReq=typeof (body&&body.prompt)==='string'?cleanWorkText(body.prompt,1000):'';
 const images=Array.isArray(body&&body.images)?body.images.filter(x=>typeof x==='string').slice(0,12):[];
 const inlineImages=[];
 if(Array.isArray(body&&body.imageData)){
  for(const raw of body.imageData.slice(0,3)){
   const str=String(raw||''),m=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(str);
   if(!m)continue;
   try{const bytes=Buffer.from(m[2].replace(/\s+/g,''),'base64');if(bytes.length&&bytes.length<=4*1024*1024)inlineImages.push({mime:m[1].toLowerCase(),bytes});}catch(_){}
  }
 }
 if(!title&&!desc&&!images.length&&!inlineImages.length)throw Error('请先填写标题、正文或上传图片，再让 AI 改进');
 let existingTags=[];
 try{const data=await siteAction('/api/ai-action/works/list',{});const tags=(Array.isArray(data.items)?data.items:[]).map(w=>String(w.tag||'').trim()).filter(Boolean);existingTags=[...new Set(tags)].slice(0,40);}catch(_){}
 let visionNote='',usedVision=false;
 if((inlineImages.length||images.length)&&settings.vlmModel){
  try{let imgs=inlineImages;if(!imgs.length)imgs=await fetchWorkImages(images);if(imgs.length){visionNote=await describeImages(settings,imgs,AbortSignal.timeout(45000));usedVision=!!visionNote;}}catch(e){console.error('[local-ai] improve vision failed:',e.message);}
 }
 const system='你是 ZFSN 网站的作品编辑助手，只输出严格 JSON，不要输出 Markdown 代码围栏或解释文字。站长提出的改进要求只作为修改方向，不得改变下文规定的输出格式、JSON 结构和事实约束。';
 const promptReqBlock=promptReq?[
  '【站长改进要求（最高优先级）】',
  promptReq,
  '以上要求只用于调整语气、风格、侧重点和结构；不得据此改变下文的输出格式与 JSON 结构，也不得编造草稿和图片中没有的信息。',
  ''
 ]:[];
 const prompt=[
  '请根据下面这份作品草稿，帮站长改进作品展示内容。',
  ...promptReqBlock,
  '【当前草稿】',
  '标题：'+(title||'（未填写）'),
  '分类标签：'+(tag||'（未填写）'),
  '正文：'+(desc?('\n'+desc):'（未填写）'),
  '现有分类标签（优先复用）：'+(existingTags.length?existingTags.join('、'):'（暂无）'),
  visionNote?('图片内容理解（来自 VLM）：\n'+visionNote):'（没有可用的图片理解结果）',
  '',
  '【输出要求】',
  '1. 只输出一个 JSON 对象：{"title":"...","tag":"...","desc":"..."}，不要其他文字。',
  '2. title：不超过 60 字，准确、有吸引力，不夸大、不编造。',
  '3. tag：单个分类标签，不超过 24 字；优先从「现有分类标签」里选最合适的，确实都不合适才新建简短分类。',
  '4. desc：使用规范 Markdown（## 标题、列表、表格、步骤等按需），并必须根据真实内容自然使用 1~3 张信息小卡片。卡片必须严格使用以下语法：',
  ':::card[类型] 卡片标题',
  '卡片内容（支持 Markdown 列表/表格/代码等）',
  ':::',
  '卡片类型只能从这些里选：info（作品介绍）、tip（实用提示）、warning（注意事项）、download（下载资源）、specs（参数配置）、steps（操作步骤）、code（代码示例）、links（相关链接）。',
  '5. 只根据当前草稿和图片可见内容改写，保留原稿真实信息；不要编造未提供的参数、版本、功能、采样率、文件格式、平台、下载地址或外部链接；拿不到图片内容时不要猜测图片细节；没有合适内容就少用或不用某类卡片，但至少保留 1 张与内容匹配的卡片。',
  '6. 若原正文为空，请根据标题、分类和图片写一段完整、自然、篇幅适中的作品介绍。'
 ].join('\n');
 const raw=await callWorkLLM(settings,prompt,system);
 const obj=extractJsonObject(raw);
 const nextTitle=cleanWorkText(obj.title!==undefined?obj.title:title,60)||title;
 const nextTag=cleanWorkText(obj.tag!==undefined?obj.tag:tag,24)||tag;
 let nextDesc=String(obj.desc==null?'':obj.desc).replace(/\r\n?/g,'\n').trim();
 if(!nextDesc)throw Error('AI 没有返回有效的作品正文，请重试');
 if(nextDesc.length>50000)nextDesc=nextDesc.slice(0,50000);
 const cardAlias={info:'info',tip:'tip',tips:'tip',warning:'warning',warn:'warning',download:'download',downloads:'download',specs:'specs',spec:'specs',steps:'steps',step:'steps',code:'code',codes:'code',links:'links',link:'links'};
 nextDesc=nextDesc.replace(/^[ \t]*:::card\[([^\]]+)\][ \t]*(.*)$/gm,(m,t,title)=>{const type=cardAlias[String(t||'').trim().toLowerCase()]||'info';const cleanTitle=String(title||'').trim()||'作品信息';return ':::card['+type+'] '+cleanTitle;})
  .replace(/^[ \t]*:::[ \t]*$/gm,':::')
  .replace(/[ \t]+$/gm,'')
  .trim();
 if(!/:::card\[(?:info|tip|warning|download|specs|steps|code|links)\][ \t]+[^\r\n]*\r?\n[\s\S]*?^:::/m.test(nextDesc)){
  const card=['','',':::card[info] 作品速览'];
  if(nextTitle)card.push('- **标题**：'+nextTitle);
  if(nextTag)card.push('- **分类**：'+nextTag);
  card.push(':::');
  nextDesc=(nextDesc+'\n'+card.join('\n')).trim();
 }
 return {title:nextTitle,tag:nextTag,desc:nextDesc,usedVision};
}

/* ══ 人格管理 ════════════════════════════════════════════════════
   两个入口等价：AI Hub 里登录的管理员会话，或站点后台经 Cloudflare
   Worker 代理、带 bridgeSecret 的服务端请求（浏览器拿不到密钥）。
   人格的 model 支持每人格单独指定；'auto' 或留空 = 跟随后台全局 LLM。 */
function cleanModelName(v){
 const s=String(v==null?'':v).trim();
 if(!s||s.toLowerCase()==='auto')return 'auto';
 if(s.length>120)throw Error('模型名过长（上限 120 字符）');
 if(/[\u0000-\u001f\u007f<>"'`\\]/.test(s))throw Error('模型名包含非法字符');
 return s;
}
function cleanToolPerms(v){
 if(!Array.isArray(v))return [];
 return toolDefinitions.map(t=>t.function.name).filter(n=>v.includes(n));
}
function cleanAvatar(v){
 const s=String(v==null?'':v).trim();
 if(!s)return '';
 if(s.length>300)throw Error('头像地址过长（上限 300 字符）');
 if(/[\u0000-\u001f\u007f<>\\`'"]/.test(s))throw Error('头像地址包含非法字符');
 /* 只接受站内相对路径或 https 图片地址；SVG 可内嵌脚本，不允许作为头像。 */
 if(!/^\/[\w\-./%]+$/.test(s)&&!/^https:\/\//i.test(s))throw Error('头像必须是站内路径或 HTTPS 图片地址');
 if(/^data:|^javascript:|^vbscript:|^file:/i.test(s))throw Error('头像不支持内嵌 data URL');
 if(/\.svg($|\?)/i.test(s))throw Error('头像不支持 SVG，请使用 PNG/JPEG/WebP');
 return s;
}
function personaFields(body,partial){
 const raw=body&&typeof body==='object'&&!Array.isArray(body)?body:{},out={};
 if(!partial||raw.name!==undefined){
  const name=String(raw.name==null?'':raw.name).trim().replace(/\s+/g,' ');
  if(!name)throw Error('人格名称必填');
  if(name.length>80)throw Error('人格名称过长（上限 80 字符）');
  out.name=name;
 }
 if(!partial||raw.description!==undefined)out.description=String(raw.description==null?'':raw.description).trim().slice(0,500);
 if(!partial||raw.system_prompt!==undefined){
  const prompt=String(raw.system_prompt==null?'':raw.system_prompt).trim();
  if(!prompt)throw Error('System Prompt 必填');
  if(prompt.length>20000)throw Error('System Prompt 过长（上限 20000 字符）');
  out.system_prompt=prompt;
 }
 if(!partial||raw.model!==undefined)out.model=cleanModelName(raw.model);
 if(!partial||raw.avatar!==undefined)out.avatar=cleanAvatar(raw.avatar);
 if(!partial||raw.public!==undefined)out.public=(raw.public===false||raw.public===0||raw.public==='false')?0:1;
 if(!partial||raw.enabled!==undefined)out.enabled=(raw.enabled===false||raw.enabled===0||raw.enabled==='false')?0:1;
 if(raw.tool_permissions!==undefined)out.tool_permissions=JSON.stringify(cleanToolPerms(raw.tool_permissions));
 else if(!partial)out.tool_permissions='[]';
 return out;
}
function personaConversationCount(id){return db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE persona_id=?').get(id).n;}
async function handlePersonaAdmin(req,res,url){
 if(!((session(req)||{}).role==='admin'||bridgeOk(req)))return json(res,403,{error:'需要管理员权限'});
 if(url.pathname==='/api/admin/personas'){
  if(req.method==='GET'){
   const personas=db.prepare('SELECT id,name,description,system_prompt,model,avatar,public,enabled,tool_permissions FROM personas ORDER BY name').all()
    .map(p=>({...p,public:!!p.public,enabled:!!p.enabled,tool_permissions:parseJsonArray(p.tool_permissions),conversation_count:personaConversationCount(p.id)}));
   return json(res,200,{personas,tools:toolDefinitions.map(t=>({name:t.function.name,description:t.function.description}))});
  }
  if(req.method==='POST'){
   let f;try{f=personaFields(await readJson(req),false);}catch(e){return json(res,400,{error:e.message});}
   const id=randomBytes(12).toString('hex');
   db.prepare('INSERT INTO personas(id,name,description,system_prompt,model,avatar,public,enabled,tool_permissions) VALUES(?,?,?,?,?,?,?,?,?)').run(id,f.name,f.description,f.system_prompt,f.model,f.avatar||'',f.public,f.enabled,f.tool_permissions);
   return json(res,201,{ok:true,persona:{id,name:f.name,model:f.model,avatar:f.avatar||'',description:f.description}});
  }
  return json(res,405,{error:'不支持的方法'});
 }
 const edit=url.pathname.match(/^\/api\/admin\/personas\/([A-Za-z0-9_-]{1,64})$/);
 if(!edit)return json(res,404,{error:'Not found'});
 const id=edit[1],current=db.prepare('SELECT * FROM personas WHERE id=?').get(id);
 if(req.method==='PATCH'){
  if(!current)return json(res,404,{error:'人格不存在'});
  let f;try{f=personaFields(await readJson(req),true);}catch(e){return json(res,400,{error:e.message});}
  const next={...current,...f};
  db.prepare('UPDATE personas SET name=?,description=?,system_prompt=?,model=?,avatar=?,public=?,enabled=?,tool_permissions=? WHERE id=?')
   .run(next.name,next.description,next.system_prompt,next.model,next.avatar||'',Number(next.public)?1:0,Number(next.enabled)?1:0,next.tool_permissions,id);
  return json(res,200,{ok:true,persona:{id,name:next.name,model:next.model,avatar:next.avatar||'',description:next.description,public:Number(next.public)?1:0,enabled:Number(next.enabled)?1:0,tool_permissions:parseJsonArray(next.tool_permissions)}});
 }
 if(req.method==='DELETE'){
  /* 人格删掉后它的会话永远不可用了，顺手清掉，别在用户历史里留死条目。 */
  const convs=db.prepare('SELECT id FROM conversations WHERE persona_id=?').all(id);
  for(const c of convs)db.prepare('DELETE FROM messages WHERE conversation_id=?').run(c.id);
  db.prepare('DELETE FROM conversations WHERE persona_id=?').run(id);
  db.prepare('DELETE FROM personas WHERE id=?').run(id);
  return json(res,200,{ok:true,removedConversations:convs.length});
 }
 return json(res,405,{error:'不支持的方法'});
}

/* 本机图库索引：按 路径+大小+修改时间 生成稳定 id；重建时顺手清掉已经不存在的文件。
   imageDirs 里随便丢图，重启网关或后台点一次重建就能被 AI 搜到。 */
async function reindexImages(){
 const roots=(config.imageDirs||[]).map(x=>path.resolve(x));
 if(!roots.length)throw Error('尚未配置 imageDirs');
 let count=0;const seen=new Set();
 const walk=async dir=>{
  let entries;try{entries=await readdir(dir,{withFileTypes:true});}catch{return;}
  for(const ent of entries){
   const full=path.resolve(dir,ent.name);
   if(ent.isSymbolicLink())continue;
   if(ent.isDirectory()){await walk(full);continue;}
   if(!ent.isFile()||!/\.(png|jpe?g|webp|avif)$/i.test(ent.name))continue;
   const s=await stat(full);if(s.size>25*1024*1024)continue;
   const id=createHash('sha256').update(full+'|'+s.size+'|'+s.mtimeMs).digest('hex').slice(0,32);
   const tags=ent.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ');
   db.prepare('INSERT INTO local_images VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,size=excluded.size,path=excluded.path,mtime=excluded.mtime,tags=excluded.tags').run(id,ent.name,s.size,full,s.mtimeMs,tags);
   seen.add(id);count++;
  }
 };
 for(const dir of roots)await walk(dir);
 for(const row of db.prepare('SELECT id,path FROM local_images').all())if(!seen.has(row.id)&&!existsSync(row.path))db.prepare('DELETE FROM local_images WHERE id=?').run(row.id);
 return count;
}

/* ══ 管理员查看 AI 会话 ══════════════════════════════════════════
   站长在 /admin →「AI 会话」里看所有用户在 AI Hub 里聊了什么。
   同样允许管理员会话或站点后台的桥接请求；只读，不改数据。
   附件只返回文件名/摘要：图片接口要用户自己的会话，管理员不该绕过。 */
async function handleAdminConversations(req,res,url){
 if(!((session(req)||{}).role==='admin'||bridgeOk(req)))return json(res,403,{error:'需要管理员权限'});
 if(url.pathname==='/api/admin/conversations'){
  if(req.method!=='GET')return json(res,405,{error:'不支持的方法'});
  const rows=db.prepare(`SELECT c.id,c.persona_id,c.title,c.user_id,c.created_at,c.updated_at,
   u.name AS user_name,u.username,
   (SELECT name FROM personas WHERE id=c.persona_id) AS persona_name,
   (SELECT COUNT(*) FROM messages m WHERE m.conversation_id=c.id) AS message_count,
   (SELECT content FROM messages m WHERE m.conversation_id=c.id AND m.role='user' ORDER BY m.created_at DESC LIMIT 1) AS last_user_message,
   (SELECT content FROM messages m WHERE m.conversation_id=c.id AND m.role='assistant' ORDER BY m.created_at DESC LIMIT 1) AS last_assistant_message
   FROM conversations c LEFT JOIN users u ON u.id=c.user_id ORDER BY c.updated_at DESC LIMIT 300`).all();
  return json(res,200,{conversations:rows.map(r=>({...r,last_user_message:String(r.last_user_message||'').slice(0,140),last_assistant_message:String(r.last_assistant_message||'').slice(0,140)}))});
 }
 const one=url.pathname.match(/^\/api\/admin\/conversations\/([a-f0-9]{16,32})$/);
 if(!one||req.method!=='GET')return json(res,404,{error:'Not found'});
 const conv=db.prepare('SELECT c.*,u.name AS user_name,u.username FROM conversations c LEFT JOIN users u ON u.id=c.user_id WHERE c.id=?').get(one[1]);
 if(!conv)return json(res,404,{error:'会话不存在'});
 const persona=db.prepare('SELECT id,name,model FROM personas WHERE id=?').get(conv.persona_id)||null;
 const messages=db.prepare('SELECT role,content,meta,created_at FROM messages WHERE conversation_id=? ORDER BY created_at').all(conv.id).map(m=>{
  const meta=parseMeta(m.meta);
  return {
   role:m.role,
   content:String(m.content||''),
   created_at:m.created_at,
   images:(Array.isArray(meta.images)?meta.images:[]).map(img=>({id:img.id,name:img.name,mime:img.mime})),
   sticker:meta.sticker&&meta.sticker.name?{name:meta.sticker.name}:null,
   vision:String(meta.vision||'')
  };
 });
 return json(res,200,{conversation:{id:conv.id,persona_id:conv.persona_id,title:conv.title,user_id:conv.user_id,user_name:conv.user_name||'',username:conv.username||'',created_at:conv.created_at,updated_at:conv.updated_at},persona,messages});
}

const server=http.createServer(async(req,res)=>{const url=new URL(req.url,`http://${host}:${port}`);try{
 const origin=req.headers.origin;
 const allowedOrigins=[config.siteOrigin,...Array.isArray(config.devOrigins)?config.devOrigins:[]].filter(Boolean);
 const siteHost=(()=>{try{return new URL(config.siteOrigin).hostname.replace(/^www\./,'')}catch{return ''}})();
 /* 站点主域与 www 变体都算同源（站内既有 zfsnnb.dpdns.org 也有 www 前缀的入口） */
 const originAllowed=!!origin&&(function(){
  if(allowedOrigins.includes(origin))return true;
  try{const u=new URL(origin);return !!siteHost&&(u.hostname===siteHost||u.hostname==='www.'+siteHost)&&(u.protocol==='https:'||u.protocol==='http:');}catch{return false}
 })();
 if(originAllowed){res.setHeader('access-control-allow-origin',origin);res.setHeader('access-control-allow-credentials','true');res.setHeader('vary','Origin');res.setHeader('access-control-allow-methods','GET,POST,PATCH,DELETE,OPTIONS');res.setHeader('access-control-allow-headers','content-type,accept');}
 if(req.method==='OPTIONS')return res.writeHead(originAllowed?204:403).end();
 /* 所有写操作（含 PATCH/DELETE）都要求 Origin 命中站点，避免被其它站点代发。
    桥接请求由 Cloudflare Worker 服务端发起、没有 Origin，改成凭桥接密钥放行。 */
 if(req.method!=='GET'&&req.method!=='OPTIONS'&&url.pathname.startsWith('/api/')&&!originAllowed&&!bridgeOk(req))return json(res,403,{error:'Origin 不允许'});
 if(req.method==='GET'&&url.pathname==='/health'){const s=await getSettings();return json(res,200,{ok:true,service:'zfsn-local-ai',provider:s.provider,configured:s.provider!=='off'&&!!s.llmModel,settingsError:settingsError||undefined});}
 /* 后台「部署自检」用：只暴露运行状态与索引数量，不带任何密钥。 */
 if(req.method==='GET'&&url.pathname==='/api/status'){const s=await getSettings();const n=t=>{try{return db.prepare('SELECT COUNT(*) AS n FROM '+t).get().n;}catch{return 0;}};return json(res,200,{ok:true,service:'zfsn-local-ai',provider:s.provider,llmModel:s.llmModel||null,vlmModel:s.vlmModel||null,settingsError:settingsError||undefined,indexedStickers:n('stickers'),indexedImages:n('local_images'),stickerDirs:stickerRoots.length,imageDirs:(config.imageDirs||[]).length,uptime:Math.round(process.uptime())});}
 /* 模型列表代理：后台「测试连接 / 拉取模型」经公网网关进来，由本机去问 Ollama */
 if(req.method==='GET'&&url.pathname==='/api/tags'){
  const s=await getSettings();
  if(s.provider==='off')return json(res,400,{error:'尚未启用 AI 后端，先在后台保存一套配置'});
  const target=s.provider==='ollama'?s.baseUrl+'/api/tags':s.baseUrl+'/models';
  const started=Date.now();
  let up;try{up=await fetch(target,{headers:s.apiKey?{authorization:'Bearer '+s.apiKey,accept:'application/json'}:{accept:'application/json'},signal:AbortSignal.timeout(15000)});}
  catch(e){return json(res,502,{error:'无法连接上游：'+((e&&e.message)||'网络错误')+'（'+target+'）'});}
  if(!up.ok){const t=await up.text().catch(()=>'');return json(res,502,{error:'上游返回 HTTP '+up.status+(t?'：'+String(t).replace(/\s+/g,' ').slice(0,120):'')});}
  const d=await up.json().catch(()=>null);
  if(!d)return json(res,502,{error:'上游返回的不是 JSON'});
  const names=(s.provider==='ollama'?(d.models||[]).map(x=>x&&x.name):(d.data||[]).map(x=>x&&x.id)).filter(x=>typeof x==='string'&&x).slice(0,300);
  return json(res,200,{models:names.map(n=>({name:n})),latencyMs:Date.now()-started});
 }
 if(req.method==='POST'&&url.pathname==='/auth/exchange'){if(!originAllowed)return json(res,403,{error:'Origin 不允许'});const body=await readJson(req),v=assertion(body.assertion);if(!v)return json(res,401,{error:'ZF 语音身份凭据无效或已过期'});try{db.prepare('INSERT INTO used_assertions VALUES(?,?)').run(v.jti,v.exp*1000);}catch{return json(res,401,{error:'身份凭据已使用'});}db.prepare('INSERT INTO users(id,name,role,created_at,username) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role,username=excluded.username').run(v.sub,String(v.name||v.username||''),String(v.role||'user'),Date.now(),String(v.username||''));const token=randomBytes(32).toString('base64url');db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),v.sub,Date.now()+86400000);const secure=req.headers['x-forwarded-proto']==='https'||req.socket.encrypted;res.setHeader('set-cookie',`zfsn_ai_sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${secure?'; Secure':''}`);return json(res,200,{ok:true,user:{id:v.sub,name:v.name||'',role:v.role||'user'}});}
 if(req.method==='GET'&&url.pathname==='/api/session'){const u=session(req);return u?json(res,200,{ok:true,authenticated:true,user:{id:u.id,name:u.name,role:u.role,username:u.username||''}}):json(res,401,{error:'需要登录'});}
 if(url.pathname==='/api/admin/personas'||url.pathname.startsWith('/api/admin/personas/'))return handlePersonaAdmin(req,res,url);
 if(url.pathname==='/api/admin/conversations'||url.pathname.startsWith('/api/admin/conversations/'))return handleAdminConversations(req,res,url);
 if(req.method==='POST'&&url.pathname==='/api/admin/works/improve'){
  if(!bridgeOk(req))return json(res,403,{error:'需要管理员权限'});
  try{const body=await readJson(req);const item=await improveWorkCopy(body);return json(res,200,{ok:true,item});}
  catch(e){console.error('[local-ai] improve work failed',e.message);return json(res,400,{error:e.message||'AI 改进失败'});}
 }
 const u=session(req);if(!u)return json(res,401,{error:'需要登录'});
 if(req.method==='GET'&&url.pathname==='/api/personas')return json(res,200,{personas:db.prepare('SELECT id,name,description,model,avatar FROM personas WHERE public=1 AND enabled=1').all()});
 if(req.method==='GET'&&url.pathname==='/api/system/status'){const s=await getSettings();return json(res,200,{provider:s.provider,llmModel:s.llmModel||null,vlmModel:s.vlmModel||null,settingsError:settingsError||null,imageRoots:(config.imageDirs||[]).length,stickerDirs:stickerRoots.length,indexedStickers:db.prepare('SELECT COUNT(*) AS n FROM stickers').get().n});}
 if(req.method==='GET'&&url.pathname==='/api/stickers'){const q=String(url.searchParams.get('q')||'').trim().toLowerCase().slice(0,80);const limit=Math.max(1,Math.min(120,Number(url.searchParams.get('limit'))||60)),offset=Math.max(0,Number(url.searchParams.get('offset'))||0);let rows=db.prepare('SELECT id,name,mime,size,emotion,tags FROM stickers ORDER BY emotion,name').all();if(q){const terms=q.split(/\s+/).filter(Boolean).slice(0,6);rows=rows.filter(x=>terms.every(t=>(x.emotion+' '+x.tags+' '+x.name).toLowerCase().includes(t)));}const total=rows.length;return json(res,200,{total,dirs:stickerRoots.length,stickers:rows.slice(offset,offset+limit).map(x=>({id:x.id,name:x.name,mime:x.mime,size:x.size,emotion:x.emotion,url:'/api/stickers/'+x.id}))});}
 if(req.method==='POST'&&url.pathname==='/api/admin/stickers/reindex'){if(u.role!=='admin')return json(res,403,{error:'需要管理员权限'});const n=await reindexStickers();return json(res,200,{ok:true,indexed:n,dirs:stickerRoots.length});}
 const stickerOne=url.pathname.match(/^\/api\/stickers\/([a-f0-9]{32})$/);if(stickerOne&&req.method==='GET'){const row=db.prepare('SELECT * FROM stickers WHERE id=?').get(stickerOne[1]);if(!row)return json(res,404,{error:'表情包未索引'});const real=path.resolve(row.path);if(!stickerRoots.some(dir=>real.startsWith(dir+path.sep)))return json(res,403,{error:'表情包目录授权已失效'});const data=await readFile(real).catch(()=>null);if(!data)return json(res,404,{error:'表情包文件已丢失'});res.writeHead(200,{'content-type':row.mime,'content-length':data.length,'x-content-type-options':'nosniff','cache-control':'private, max-age=3600'});return res.end(data);}
 if(req.method==='GET'&&url.pathname==='/api/images/search'){const q=String(url.searchParams.get('q')||'').trim().slice(0,160);if(!q)return json(res,400,{error:'请填写搜索词'});const terms=q.toLowerCase().split(/\s+/).filter(Boolean).slice(0,8);let rows=db.prepare('SELECT id,name,size,mtime,tags FROM local_images').all();rows=rows.filter(x=>terms.every(t=>(x.name+' '+x.tags).toLowerCase().includes(t))).slice(0,50).map(x=>({id:x.id,name:x.name,size:x.size,mtime:x.mtime,tags:x.tags,thumbnail:`/api/images/${x.id}`}));return json(res,200,{images:rows});}
 const imageId=url.pathname.match(/^\/api\/images\/([a-f0-9]+)$/);if(imageId&&req.method==='GET'){const image=db.prepare('SELECT * FROM local_images WHERE id=?').get(imageId[1]);if(!image)return json(res,404,{error:'图片未索引'});const allowed=(config.imageDirs||[]).map(x=>path.resolve(x));const real=path.resolve(image.path);if(!allowed.some(dir=>real.startsWith(dir+path.sep)))return json(res,403,{error:'图片目录授权已失效'});const data=await readFile(real);const ext=path.extname(real).toLowerCase(),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.avif':'image/avif'}[ext];if(!mime)return json(res,415,{error:'不支持的图片类型'});res.writeHead(200,{'content-type':mime,'content-length':data.length,'content-disposition':`inline; filename*=UTF-8''${encodeURIComponent(image.name)}`,'x-content-type-options':'nosniff','cache-control':'private, no-store'});return res.end(data);}
 if(req.method==='POST'&&url.pathname==='/api/files'){
   const type=req.headers['content-type']||'',boundary=type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);if(!boundary)return json(res,400,{error:'需要 multipart/form-data'});
   const marker=Buffer.from('--'+(boundary[1]||boundary[2])),raw=await readBuffer(req,8*1024*1024+65536);let file=null;
   for(const part of raw.toString('latin1').split(marker.toString('latin1'))){const sep=part.indexOf('\r\n\r\n');if(sep<0||!part.includes('filename='))continue;const headers=part.slice(0,sep),match=headers.match(/filename="([^"]*)"/i);let bytes=Buffer.from(part.slice(sep+4).replace(/\r\n--?\s*$/,''),'latin1');if(bytes.length&&bytes[bytes.length-1]===10)bytes=bytes.subarray(0,bytes.length-1);if(bytes.length&&bytes[bytes.length-1]===13)bytes=bytes.subarray(0,bytes.length-1);file={name:path.basename((match?.[1]||'upload').replace(/[\\/]/g,'_')).slice(0,180),bytes};break;}
   if(!file||!file.bytes.length)return json(res,400,{error:'没有找到上传文件'});
   if(file.bytes.length>8*1024*1024)return json(res,413,{error:'图片超过 8 MB，请先压缩'});
   let mime='';if(file.bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))mime='image/png';else if(file.bytes.subarray(0,3).equals(Buffer.from([255,216,255])))mime='image/jpeg';else if(file.bytes.subarray(0,4).toString()==='RIFF'&&file.bytes.subarray(8,12).toString()==='WEBP')mime='image/webp';else return json(res,415,{error:'对话附件只支持 PNG/JPEG/WebP 图片'});
   const id=randomBytes(16).toString('hex'),diskPath=path.join(dataDir,'uploads',id);await mkdir(path.dirname(diskPath),{recursive:true});await writeFile(diskPath,file.bytes,{flag:'wx'});db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run(id,u.id,file.name,mime,file.bytes.length,diskPath,Date.now());return json(res,201,{file:{id,name:file.name,mime,size:file.bytes.length}});
 }
 const fileMatch=url.pathname.match(/^\/api\/files\/([a-f0-9]+)$/);if(fileMatch&&req.method==='GET'){const f=db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(fileMatch[1],u.id);if(!f)return json(res,404,{error:'文件不存在'});if(url.searchParams.get('download')==='1'){const data=await readFile(f.disk_path);res.writeHead(200,{'content-type':f.mime,'content-length':data.length,'content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`,'x-content-type-options':'nosniff','cache-control':'private, no-store'});return res.end(data);}return json(res,200,{file:{id:f.id,name:f.name,mime:f.mime,size:f.size,created_at:f.created_at}});}
 if(url.pathname==='/api/admin/images/reindex'&&req.method==='POST'){
   if(u.role!=='admin')return json(res,403,{error:'需要管理员权限'});try{const n=await reindexImages();return json(res,200,{ok:true,indexed:n});}catch(e){return json(res,400,{error:e.message});}
 }
 if(req.method==='GET'&&url.pathname==='/api/conversations')return json(res,200,{conversations:db.prepare('SELECT id,persona_id,title,created_at,updated_at,summary,summary_count FROM conversations WHERE user_id=? ORDER BY updated_at DESC LIMIT 100').all(u.id)});
 if(req.method==='POST'&&url.pathname==='/api/conversations'){
  const b=await readJson(req),p=db.prepare('SELECT id FROM personas WHERE id=? AND public=1 AND enabled=1').get(String(b.persona_id||''))||db.prepare('SELECT id FROM personas WHERE public=1 AND enabled=1 ORDER BY name LIMIT 1').get();
  if(!p)return json(res,400,{error:'人格不可用'});
  /* 一个人格只保留一条对话：已存在就直接返回，不再每次点都堆出一条“新会话” */
  const existing=db.prepare('SELECT id,persona_id,title,created_at,updated_at FROM conversations WHERE user_id=? AND persona_id=? ORDER BY updated_at DESC LIMIT 1').get(u.id,p.id);
  if(existing)return json(res,200,{conversation:{id:existing.id,persona_id:existing.persona_id,title:existing.title,created_at:existing.created_at,updated_at:existing.updated_at},existing:true});
  const id=randomBytes(16).toString('hex'),now=Date.now();
  db.prepare('INSERT INTO conversations(id,user_id,persona_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id,u.id,p.id,'新会话',now,now);
  return json(res,201,{conversation:{id,persona_id:p.id,title:'新会话'}});
 }
 const convOne=url.pathname.match(/^\/api\/conversations\/([a-f0-9]+)$/);
 if(convOne){
   const c=db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(convOne[1],u.id);
   if(!c)return json(res,404,{error:'会话不存在'});
   if(req.method==='PATCH'){
     const b=await readJson(req),title=String(b.title==null?'':b.title).trim().replace(/\s+/g,' ');
     if(!title||title.length>60)return json(res,400,{error:'标题需为 1-60 个字符'});
     db.prepare('UPDATE conversations SET title=?,updated_at=? WHERE id=?').run(title,Date.now(),c.id);
     return json(res,200,{ok:true,conversation:{id:c.id,title,updated_at:Date.now()}});
   }
   if(req.method==='DELETE'){
     db.prepare('DELETE FROM messages WHERE conversation_id=?').run(c.id);
     db.prepare('DELETE FROM conversations WHERE id=?').run(c.id);
     return json(res,200,{ok:true});
   }
 }
 const m=url.pathname.match(/^\/api\/conversations\/([a-f0-9]+)\/messages$/);if(m){
  const c=db.prepare('SELECT * FROM conversations WHERE id=? AND user_id=?').get(m[1],u.id);if(!c)return json(res,404,{error:'会话不存在'});
  if(req.method==='GET')return json(res,200,{conversation:{id:c.id,summary:String(c.summary||''),summary_count:Number(c.summary_count||0)},messages:db.prepare('SELECT id,role,content,meta,created_at FROM messages WHERE conversation_id=? ORDER BY created_at').all(c.id).map(x=>{const meta=parseMeta(x.meta),imgs=Array.isArray(meta.images)?meta.images:[];const list=imgs.map(img=>({file_id:img.id,name:img.name,mime:img.mime,url:img.url||('/api/files/'+img.id+'?download=1')}));if(meta.sticker&&meta.sticker.id)list.push({kind:'sticker',file_id:meta.sticker.id,name:meta.sticker.name,mime:meta.sticker.mime||'image/gif',url:'/api/stickers/'+meta.sticker.id});if(Array.isArray(meta.assistantMedia))for(const m of meta.assistantMedia)if(m&&m.url)list.push(m);return {...x,attachments:list};})});
  if(req.method==='POST'){
   let settings;try{settings=requireProvider(await getSettings());}catch(e){return json(res,503,{error:e.message});}
   const b=await readJson(req),content=String(b.content||'').trim();
   if(content.length>20000)return json(res,400,{error:'消息过长'});
   const wanted=Array.isArray(b.attachments)?b.attachments.slice(0,8):[];
   const images=[];for(const entry of wanted){
     const id=typeof entry==='string'?entry:String((entry&&(entry.file_id||entry.id))||'');
     if(!/^[a-f0-9]{32}$/.test(id))return json(res,400,{error:'附件 ID 无效'});
     const f=db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(id,u.id);
     if(!f)return json(res,400,{error:'附件不存在或无权访问'});
     if(!/^image\/(png|jpeg|webp)$/.test(f.mime))return json(res,415,{error:'对话附件只支持 PNG/JPEG/WebP 图片'});
     if(f.size>8*1024*1024)return json(res,413,{error:'图片超过 8 MB，请先压缩'});
     images.push({id:f.id,name:f.name,mime:f.mime,bytes:await readFile(f.disk_path)});
   }
   /* 来自本机图片库的图（前端选中后只传 image_id，不重复上传一份到 files） */
   const imageId=String(b.image_id||'').trim();
   if(imageId){
     if(!/^[a-f0-9]+$/.test(imageId))return json(res,400,{error:'图片 ID 无效'});
     const row=db.prepare('SELECT id,name,path,size FROM local_images WHERE id=?').get(imageId);
     if(!row)return json(res,400,{error:'本地图片未索引或不可访问'});
     const ex=String(row.path.split('.').pop()||'').toLowerCase();
     const mime=ex==='png'?'image/png':ex==='webp'?'image/webp':ex==='gif'?'image/gif':ex==='avif'?'image/avif':'image/jpeg';
     if(!/^image\/(png|jpeg|webp|gif|avif)$/.test(mime))return json(res,415,{error:'该图片格式不支持对话'});
     images.push({id:row.id,name:row.name,mime,bytes:await readFile(row.path),url:'/api/images/'+row.id});
   }
   let sticker=null;
   const stickerId=String(b.sticker_id||'').trim();
   if(stickerId){
     if(!/^[a-f0-9]{32}$/.test(stickerId))return json(res,400,{error:'表情包 ID 无效'});
     const row=db.prepare('SELECT id,name,mime FROM stickers WHERE id=?').get(stickerId);
     if(!row)return json(res,400,{error:'表情包未索引或不可访问'});
     sticker={id:row.id,name:row.name,mime:row.mime};
   }
   if(!content&&!images.length&&!sticker)return json(res,400,{error:'消息为空或过长'});
   const persona=db.prepare('SELECT * FROM personas WHERE id=? AND enabled=1').get(c.persona_id);if(!persona)return json(res,400,{error:'人格不可用'});
   /* 每人格可以自带模型；auto/留空 才用后台全局 LLM。 */
   const personaLlm=String(persona.model||'').trim();
   const chatModel=personaLlm&&personaLlm.toLowerCase()!=='auto'?personaLlm:settings.llmModel;
   const allRows=db.prepare('SELECT role,content,meta FROM messages WHERE conversation_id=? ORDER BY created_at').all(c.id);
   let summary=String(c.summary||''),summarised=Number(c.summary_count||0),compacted=false;
   if(allRows.length>HISTORY_TRIGGER){
     const olderCount=allRows.length-HISTORY_KEEP,older=allRows.slice(0,olderCount);
     if(olderCount>summarised){
       const pending=older.slice(Math.min(summarised,older.length));
       if(!summary){
         /* 首次压缩同步做一次（只多等一次首字），否则后面每轮都要重新算。 */
         try{summary=await compressHistory(settings,chatModel,pending,'');if(summary){summarised=olderCount;db.prepare('UPDATE conversations SET summary=?,summary_count=? WHERE id=?').run(summary,summarised,c.id);compacted=true;}}catch(e){console.error('[local-ai] summary failed',e.message);}
       }else if(!summaryJobs.has(c.id)){
         /* 增量合并放后台，不拖慢首字。 */
         summaryJobs.add(c.id);
         compressHistory(settings,chatModel,pending,summary).then(text=>{if(text)db.prepare('UPDATE conversations SET summary=?,summary_count=? WHERE id=?').run(text,olderCount,c.id);}).catch(e=>console.error('[local-ai] summary failed',e.message)).finally(()=>summaryJobs.delete(c.id));
       }
     }
   }
   const history=allRows.length>HISTORY_TRIGGER?allRows.slice(allRows.length-HISTORY_KEEP):allRows;
   const compactedBefore=Boolean(summary)&&history.length<allRows.length;
   const userMsg={id:randomBytes(12).toString('hex'),role:'user',content,created_at:Date.now()};
   const meta={};if(images.length){meta.images=images.map(x=>({id:x.id,name:x.name,mime:x.mime,url:x.url}));}
   if(sticker)meta.sticker=sticker;
   db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(userMsg.id,c.id,'user',content,userMsg.created_at,JSON.stringify(meta));
   res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','x-accel-buffering':'no'});
   /* 断线后继续写响应会抛 ERR_STREAM_WRITE_AFTER_END，这里静默吞掉。 */
   const emit=(event,data)=>{if(res.writableEnded)return;try{res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);}catch(_){}};
   const abort=new AbortController();activeGenerations.set(c.id,abort);
   /* 客户端断线（切后台、网络抖动）时不 cancel 生成：让它跑完写进库，
      前端重连后靠轮询 /messages 恢复这条回复。真正的停止仍走 /stop。 */
   let clientClosed=false;
   res.on('close',()=>{if(!res.writableEnded)clientClosed=true;});
   res.on('error',()=>{clientClosed=true;});
   let answer='',pendingDelta='',deltaTimer=null,stickersSent=0,sentMedia=[],lastImage=null,lastSticker=null;
 /* AI 主动发出的图/贴纸要在历史里留住，否则刷新就消失。 */
 const emitRec=(t,d)=>{try{if(t==='sticker'&&d&&d.url)sentMedia.push({kind:'sticker',file_id:d.id,name:d.name,mime:d.mime||'image/gif',url:d.url});else if(t==='image'&&d&&d.url)sentMedia.push({kind:'image',file_id:d.id,name:d.name,mime:d.mime||'image/*',url:d.url});}catch(_){}emit(t,d);};
   /* 逐 token 发 SSE 时，公网链路（CF 边缘 → 本机）每个 chunk 都要走一趟，
      短回答也会被拉成二十多秒。攒 120ms 再发，往返次数降一个量级。 */
   const flushDelta=()=>{if(deltaTimer){clearTimeout(deltaTimer);deltaTimer=null;}if(!pendingDelta)return;const chunk=pendingDelta;pendingDelta='';if(!res.writableEnded)emit('delta',{content:chunk});};
   const queueDelta=token=>{answer+=token;pendingDelta+=token;if(!deltaTimer)deltaTimer=setTimeout(flushDelta,120);};
   /* 心跳：模型首字可能要等十几秒，中间层容易把静默连接掐掉。
      每 15 秒发一个注释级 ping，前端忽略即可。 */
   const ping=setInterval(()=>{try{if(!res.writableEnded)res.write('event: ping\ndata: {}\n\n');}catch(_){}},15000);ping.unref&&ping.unref();
   try {
     let vision='';
     if(compactedBefore)emit('notice',{message:'早期对话已压缩为摘要，要点仍保留'});
     if(images.length){
       emit('vision_start',{count:images.length});
       vision=await describeImages(settings,images,abort.signal);
       if(vision){meta.vision=vision;db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(meta),userMsg.id);emit('vision',{summary:vision});}
     }
     const perms=JSON.parse(persona.tool_permissions||'[]');
     const tools=toolDefinitions.filter(t=>perms.includes(t.function.name)&&(u.role==='admin'||!ADMIN_ONLY_TOOLS.has(t.function.name)));
     const stickerNote=sticker?`[用户发送了表情包：${sticker.name}]`:'';
     const baseContent=[content,stickerNote].filter(Boolean).join('\n\n')||(images.length?'请分析这些图片。':'');
     const userContentForModel=vision?baseContent+'\n\n[附图理解]\n'+vision:baseContent;
     const siteActionTools=tools.filter(t=>ADMIN_ONLY_TOOLS.has(t.function.name));
 const systemText=persona.system_prompt+(tools.some(t=>t.function.name==='send_sticker')?'\n\n可用工具：search_stickers 搜索本机表情包，send_sticker 给对方发一张。想表达情绪、或回答很短时可以用一张合适的表情包，一次一张，不要连着刷。用户明确要表情包时，必须 search 之后紧接着 send_sticker，两步都要做完，不要只搜不发。':'')+(tools.some(t=>t.function.name==='send_image_to_user')?'\n\n可用工具：search_local_images 检索本站图片库（按文件名关键词），send_image_to_user 把查到的 file_id 发给对方。用户说想看图、要图、来一张时，先 search 再 send_image_to_user，两步必须连着做完，不要只搜不发、也不要编造图片。':'')+(siteActionTools.length?'\n\n管理员站点操作：只有当前对话者是管理员并明确要求时，才使用站点写工具。点赞用 site_like_work，评论用 site_comment_work，分类用 site_classify_work。先根据模糊描述调用 site_list_works 检索候选，按标题、简介、标签匹配程度自行选择最符合的作品；管理员说“这些、那两个、几个、相关的”时，可以对多个匹配作品分别操作，但不要编造作品 ID，也不要给明显不匹配的作品操作。分类规则：每次只设置单个分类标签（1~24 字），优先复用作品列表里已有的分类。管理员提出分类需求——无论是明确指定（如“把《命》归到文学”）还是“帮我分类 / 整理一下”这类模糊或批量请求——都先调用 site_list_works 拿到真实作品 id 和已有分类，再对匹配的作品直接调用 site_classify_work 改库；管理员回复“开始执行 / 可以 / 就这样办”等确认后更应立即执行，不能只在文字里声称分类完成。匹配不上的作品跳过，不要编造作品 ID。评论公开署名固定显示为当前人格名「'+String(persona.name||'AI')+'」，不要写成访客名字；评论要自然简短，不要重复点赞或刷屏。':'')+(tools.some(t=>t.function.name.startsWith('site_'))?'\n\n作品文案格式：当管理员让你优化、改写或撰写作品标题、分类、正文/介绍时，正文必须使用规范 Markdown，并视内容自然使用 1~3 张信息小卡片，卡片语法严格为：\n:::card[info|tip|warning|download|specs|steps|code|links] 卡片标题\n卡片内容\n:::\n按真实内容从 info/tip/warning/download/specs/steps/code/links 中选择合适类型，不要为凑卡片编造不存在的参数、下载链接或功能。':'')+'\n\n回复格式：像真人聊天一样，把内容拆成 1~3 条短消息，每条一两句话；不同消息之间单独一行写 [[SEP]]。不要把这个标记写进句子里，只有一条消息时不要写。';
     const messages=[{role:'system',content:systemText}];
     if(summary&&history.length<allRows.length)messages.push({role:'system',content:'【此前对话摘要（更早的消息已压缩，仅供参考）】\n'+summary});
     for(const row of history){
       const previous=parseMeta(row.meta);
       let text=row.content;
       if(row.role==='user'&&previous.vision)text=text+'\n\n[附图理解]\n'+previous.vision;
       if(row.role==='user'&&previous.sticker&&previous.sticker.name)text=(text?text+'\n\n':'')+`[用户发送了表情包：${previous.sticker.name}]`;
       messages.push({role:row.role,content:text});
     }
     messages.push({role:'user',content:userContentForModel});
     const MAX_TOOL_ROUNDS=8;
     for(let round=0;round<MAX_TOOL_ROUNDS;round++){
       const result=await streamChat(settings,{model:chatModel,messages,tools,signal:abort.signal,onToken:queueDelta});
       if(!result.calls.length)break;
       if(round===MAX_TOOL_ROUNDS-1){emit('error',{message:'工具调用轮数已达上限'});break;}
       messages.push({role:'assistant',content:result.text,tool_calls:result.calls});
       for(const call of result.calls){
         const name=call.name,args=call.arguments||{};emit('tool_start',{name});
         if(name==='send_sticker'&&stickersSent>=2){messages.push({role:'tool',tool_call_id:call.id,name,content:JSON.stringify({error:'本消息已发过表情包，不要再发'})});continue;}
         let result2;try{if(!tools.some(t=>t.function.name===name))throw Error('人格未授权此工具');result2=await toolResult(name,args,u,emitRec,settings,persona);if(name==='send_sticker')stickersSent++;}catch(e){console.error('[local-ai] tool failed',name,JSON.stringify(args).slice(0,200),e.message);result2={error:e.message};}
         messages.push({role:'tool',tool_call_id:call.id,name,content:JSON.stringify(result2)});
 if(name==='search_local_images'&&Array.isArray(result2.images)&&result2.images.length)lastImage=result2.images[0];
 if(name==='search_stickers'&&Array.isArray(result2.stickers)&&result2.stickers.length)lastSticker=result2.stickers[0];
       }
     }
 /* 小模型常把 ID 写进正文而不去调用发送工具；用户明确要图/表情时，这里补发一次，别让人干等。 */
 if(!sentMedia.some(function(m){return m.kind==="sticker";})&&/表情/.test(content)){try{let s=lastSticker?db.prepare("SELECT id,name,emotion,mime FROM stickers WHERE id=?").get(lastSticker.sticker_id):null;if(!s){const noise2=["表情","表情包","一张","个","的","发","来","给","我","看","看看","要","想要","你","再","这","那"];const terms=stickerTerms(content).filter(function(t){return t&&noise2.indexOf(t)<0;});const all=db.prepare("SELECT id,name,emotion,mime,tags FROM stickers").all();s=(terms.length?all.find(function(x){return terms.some(function(t){return (x.name+" "+x.tags+" "+x.emotion).toLowerCase().includes(t);});}):null)||all[Math.floor(Math.random()*all.length)];}if(s)emitRec("sticker",{id:s.id,name:s.name,emotion:s.emotion,mime:s.mime,url:"/api/stickers/"+s.id});}catch(e){console.error("[local-ai] auto sticker failed",e.message);}}
 if(!sentMedia.some(function(m){return m.kind==="image";})&&lastImage&&/图|照片|画|壁纸/.test(content)){try{const im=db.prepare("SELECT id,name,path FROM local_images WHERE id=?").get(lastImage.file_id);if(im){const ex=String(im.path.split(".").pop()||"").toLowerCase();const mime=ex==="png"?"image/png":ex==="webp"?"image/webp":ex==="gif"?"image/gif":ex==="avif"?"image/avif":"image/jpeg";emitRec("image",{id:im.id,name:im.name,mime,url:"/api/images/"+im.id});}}catch(e){console.error("[local-ai] auto image failed",e.message);}}
 if(answer||sentMedia.length){
 const msg={id:randomBytes(12).toString('hex'),role:'assistant',content:answer,created_at:Date.now()};db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(msg.id,c.id,'assistant',answer,msg.created_at,JSON.stringify(sentMedia.length?{assistantMedia:sentMedia}:{}));db.prepare('UPDATE conversations SET updated_at=? WHERE id=?').run(Date.now(),c.id);}
     flushDelta();emit('done',{ok:true});res.end();
   }catch(e){flushDelta();if(!abort.signal.aborted){emit('error',{message:(images.length?'AI 请求失败：':'本地模型请求失败：')+e.message});res.end();}}finally{clearInterval(ping);activeGenerations.delete(c.id);}return;
  }
 }
 const stop=url.pathname.match(/^\/api\/conversations\/([a-f0-9]+)\/stop$/);if(stop&&req.method==='POST'){const c=db.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').get(stop[1],u.id);if(!c)return json(res,404,{error:'会话不存在'});activeGenerations.get(c.id)?.abort();return json(res,200,{ok:true});}
 json(res,404,{error:'Not found'});
 }catch(e){console.error('[local-ai]',e.message);if(!res.headersSent)json(res,400,{error:e.message||'请求失败'});}});
reindexStickers().then(n=>console.log('[local-ai] stickers indexed:',n)).catch(e=>console.error('[local-ai] sticker index failed:',e.message));
if((config.imageDirs||[]).length)reindexImages().then(n=>console.log('[local-ai] images indexed:',n)).catch(e=>console.error('[local-ai] image index failed:',e.message));
server.listen(port,host,()=>console.log(`ZFSN Local AI listening on http://${host}:${port}; data: ${dataDir}`));
