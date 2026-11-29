import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await mkdtemp(path.join(os.tmpdir(),'zfsn-ai-test-'));
const port=18000+Math.floor(Math.random()*10000), secret='test-secret-'+randomUUID()+randomUUID();
const cfg=path.join(temp,'config.json'), dataDir=path.join(temp,'data');
let chatCalls=0;const chatModels=[];const ollama=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const b=JSON.parse(body);chatCalls++;chatModels.push(b.model);res.writeHead(200,{'content-type':'application/x-ndjson'});if(b.messages.at(-1).content==='use tool'&&chatCalls===1)res.end(JSON.stringify({message:{tool_calls:[{function:{name:'get_system_status',arguments:{}}}]},done:true})+'\n');else res.end(JSON.stringify({message:{content:'Local response'},done:false})+'\n'+JSON.stringify({message:{},done:true})+'\n');});
await new Promise(r=>ollama.listen(0,'127.0.0.1',r));const ollamaUrl=`http://127.0.0.1:${ollama.address().port}`;
await writeFile(cfg,JSON.stringify({host:'127.0.0.1',port,dataDir,bridgeSecret:secret,siteOrigin:'https://site.test',ollamaUrl,personas:[{id:'helper',name:'Helper',model:'test-model',avatar:'/assets/helper.png',systemPrompt:'help',toolPermissions:['get_system_status']}]}));
let child=spawn(process.execPath,[path.join(root,'local-ai/server.mjs')],{env:{...process.env,ZFSN_AI_CONFIG:cfg},stdio:'ignore'});
const base=`http://127.0.0.1:${port}`;
async function wait(){for(let i=0;i<60;i++){try{const r=await fetch(base+'/health');if(r.ok)return;}catch{} await new Promise(r=>setTimeout(r,100));}throw Error('server did not start');}
try{
 await wait();
 assert((await readdir(path.join(dataDir,'backups'))).some(x=>x.endsWith('.sqlite')),'startup SQLite backup exists');
 const payload=Buffer.from(JSON.stringify({sub:'u1',name:'Test',role:'user',aud:'zfsn-local-ai',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+60,jti:randomUUID()})).toString('base64url');
 const head=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'), input=head+'.'+payload, sig=createHmac('sha256',secret).update(input).digest('base64url'), assertion=input+'.'+sig;
 let response=await fetch(base+'/auth/exchange',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},body:JSON.stringify({assertion})});assert.equal(response.status,200);const cookie=response.headers.get('set-cookie').split(';')[0];
 response=await fetch(base+'/auth/exchange',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},body:JSON.stringify({assertion})});assert.equal(response.status,401,'assertion is one time');
 response=await fetch(base+'/api/session',{headers:{cookie}});assert.equal(response.status,200);assert.equal((await response.json()).authenticated,true);
 response=await fetch(base+'/api/personas',{headers:{cookie}});const seedPersonas=await response.json();assert.equal(seedPersonas.personas[0].id,'helper');assert.equal(seedPersonas.personas[0].avatar,'/assets/helper.png');
 /* 人格管理：管理员会话或桥接密钥都能读写；ID 不再限制为纯十六进制 */
 response=await fetch(base+'/api/admin/personas');assert.equal(response.status,403,'人格管理需要管理员会话或桥接密钥');
 response=await fetch(base+'/api/admin/personas',{headers:{'x-ai-bridge-secret':'wrong'}});assert.equal(response.status,403,'错误的桥接密钥不能读人格');
 response=await fetch(base+'/api/admin/personas',{headers:{'x-ai-bridge-secret':secret}});assert.equal(response.status,200);
 let personaAdmin=await response.json();assert.equal(personaAdmin.personas.length,1);assert.equal(personaAdmin.personas[0].id,'helper');assert.deepEqual(personaAdmin.tools.map(t=>t.name).includes('send_sticker'),true,'返回可用工具列表');
 response=await fetch(base+'/api/admin/personas',{method:'POST',headers:{'x-ai-bridge-secret':secret,'content-type':'application/json'},body:JSON.stringify({name:'缺 prompt'})});assert.equal(response.status,400,'缺 System Prompt 直接拒绝');
 response=await fetch(base+'/api/admin/personas',{method:'POST',headers:{'x-ai-bridge-secret':secret,'content-type':'application/json'},body:JSON.stringify({name:'第二人格',description:'测试用',system_prompt:'be brief',model:'auto',avatar:'https://cdn.example.com/avatar.webp',tool_permissions:['get_system_status','not_a_tool']})});assert.equal(response.status,201);const createdPersona=(await response.json()).persona;assert.equal(createdPersona.avatar,'https://cdn.example.com/avatar.webp');
 response=await fetch(base+'/api/admin/personas/helper',{method:'PATCH',headers:{'x-ai-bridge-secret':secret,'content-type':'application/json'},body:JSON.stringify({name:'Helper 2',model:'helper-model',avatar:'https://cdn.example.com/helper.jpg',tool_permissions:['get_system_status']})});assert.equal(response.status,200,'非十六进制 ID 的人格也能修改');
 response=await fetch(base+'/api/admin/personas',{method:'POST',headers:{'x-ai-bridge-secret':secret,'content-type':'application/json'},body:JSON.stringify({name:'坏头像',system_prompt:'be brief',avatar:'data:image/png;base64,AAA='})});assert.equal(response.status,400,'data URL 头像被拒绝');
 response=await fetch(base+'/api/admin/personas',{method:'POST',headers:{'x-ai-bridge-secret':secret,'content-type':'application/json'},body:JSON.stringify({name:'坏头像2',system_prompt:'be brief',avatar:'/evil.svg'})});assert.equal(response.status,400,'SVG 头像被拒绝');
 response=await fetch(base+'/api/personas',{headers:{cookie}});const publicPersonas=(await response.json()).personas;assert.equal(publicPersonas.find(p=>p.id==='helper').model,'helper-model','人格模型对外可见');assert.equal(publicPersonas.find(p=>p.id==='helper').avatar,'https://cdn.example.com/helper.jpg','头像对外可见');
 response=await fetch(base+'/api/admin/personas/'+createdPersona.id,{method:'DELETE',headers:{'x-ai-bridge-secret':secret}});assert.equal(response.status,200,'新建的人格能删除');assert.equal((await response.json()).removedConversations,0);
 response=await fetch(base+'/api/conversations',{method:'POST',headers:{origin:'https://site.test',cookie,'content-type':'application/json'},body:JSON.stringify({persona_id:'helper'})});assert.equal(response.status,201);const conv=(await response.json()).conversation;
 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{headers:{cookie}});assert.deepEqual((await response.json()).messages,[]);
 const form=new FormData();form.append('file',new Blob([Buffer.from([137,80,78,71,13,10,26,10,1,2,3])],{type:'image/png'}),'tiny.png');
 response=await fetch(base+'/api/files',{method:'POST',headers:{origin:'https://site.test',cookie},body:form});assert.equal(response.status,201);const uploaded=(await response.json()).file;
 response=await fetch(base+'/api/files/'+uploaded.id,{headers:{cookie}});assert.equal((await response.json()).file.name,'tiny.png');
 const pdfForm=new FormData();pdfForm.append('file',new Blob([Buffer.from('%PDF-1.4\n%test')],{type:'application/pdf'}),'note.pdf');
 response=await fetch(base+'/api/files',{method:'POST',headers:{origin:'https://site.test',cookie},body:pdfForm});assert.equal(response.status,415,'non-image attachment is rejected before chat');
 response=await fetch(base+'/api/files/'+uploaded.id);assert.equal(response.status,401,'file access requires a session');
 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{method:'POST',headers:{origin:'https://site.test',cookie,'content-type':'application/json'},body:JSON.stringify({content:'看图',attachments:[{file_id:uploaded.id,name:'tiny.png',mime:'image/png'}]})});assert.equal(response.status,200);const attachSse=await response.text();assert.match(attachSse,/event: vision_start/);
 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{headers:{cookie}});const attachMessages=await response.json();assert.equal(attachMessages.messages.length,1);const attachedUser=attachMessages.messages.find(x=>x.role==='user');assert.equal(attachedUser.attachments.length,1);assert.equal(attachedUser.attachments[0].file_id,uploaded.id);
 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{method:'POST',headers:{origin:'https://site.test',cookie,'content-type':'application/json'},body:JSON.stringify({content:'use tool'})});assert.equal(response.status,200);const sse=await response.text();assert.match(sse,/event: tool_start/);assert.match(sse,/event: delta/);assert.equal(chatCalls,2,'tool call returns to Ollama for the final response');assert.equal(chatModels.at(-1),'helper-model','对话用上了人格自己的模型');
 response=await fetch(base+'/api/conversations',{method:'POST',headers:{origin:'https://evil.test',cookie,'content-type':'application/json'},body:JSON.stringify({persona_id:'helper'})});assert.equal(response.status,403,'mutations reject foreign origins');
 /* 管理员能在后台浏览访客会话：列表给摘要，详情给消息，但不暴露附件直链 */
 response=await fetch(base+'/api/admin/conversations',{headers:{'x-ai-bridge-secret':secret}});assert.equal(response.status,200,'管理员会话列表');const chats=await response.json();const mine=chats.conversations.find(c=>c.id===conv.id);assert(mine,'列表里能看到这个会话');assert.equal(mine.user_name,'Test');assert.equal(mine.persona_name,'Helper 2');assert(mine.message_count>=1,'统计了消息数');
 response=await fetch(base+'/api/admin/conversations/'+conv.id,{headers:{'x-ai-bridge-secret':secret}});assert.equal(response.status,200,'管理员会话详情');const chatDetail=await response.json();assert.equal(chatDetail.conversation.id,conv.id);assert(chatDetail.messages.some(m=>m.role==='user'),'能看到对话内容');assert.equal(JSON.stringify(chatDetail).includes('/files/'),false,'详情里不给附件直链');
 response=await fetch(base+'/api/admin/conversations/'+conv.id);assert.equal(response.status,403,'没有管理员会话或密钥看不了聊天记录');
 response=await fetch(base+'/api/admin/conversations/'+conv.id,{headers:{origin:'https://evil.test','x-ai-bridge-secret':secret}});assert.equal(response.status,200,'密钥请求不受 Origin 限制');
 /* 删掉 config.json 里种下的人格后重启，不能被种子重新插回来 */
 response=await fetch(base+'/api/admin/personas/helper',{method:'DELETE',headers:{'x-ai-bridge-secret':secret}});assert.equal(response.status,200,'种子人格可以删除');
 child.kill();await new Promise(r=>setTimeout(r,300));
 child=spawn(process.execPath,[path.join(root,'local-ai/server.mjs')],{env:{...process.env,ZFSN_AI_CONFIG:cfg},stdio:'ignore'});
 await wait();
 response=await fetch(base+'/api/admin/personas',{headers:{'x-ai-bridge-secret':secret}});const afterRestart=await response.json();
 assert.equal(afterRestart.personas.some(p=>p.id==='helper'),false,'删掉的人格重启后不会被 config.json 种子重新插回来');
 console.log('Local AI API: assertion one-time use, session, personas, persona admin (bridge secret, per-persona model), deleted persona stays deleted, admin conversation browsing, conversation ownership and Origin checks passed.');
}finally{child.kill();ollama.close();await new Promise(r=>setTimeout(r,100));await rm(temp,{recursive:true,force:true});}
