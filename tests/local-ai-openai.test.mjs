import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await mkdtemp(path.join(os.tmpdir(),'zfsn-ai-openai-'));
const port=19000+Math.floor(Math.random()*9000), secret='test-secret-'+randomUUID()+randomUUID();

/* 模拟 Cloudflare 站点上的 /api/ai/settings：网关凭桥接密钥读取。 */
let siteCalls=0;
const site=http.createServer((req,res)=>{
 if(req.url==='/api/ai/settings'&&req.headers['x-ai-bridge-secret']===secret){
  siteCalls++;res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({ok:true,settings:{provider:'openai',baseUrl:openaiUrl,llmModel:'test-llm',vlmModel:'test-vlm',apiKey:'sk-test'}}));return;
 }
 res.writeHead(404);res.end('not found');
});
await new Promise(r=>site.listen(0,'127.0.0.1',r));
const siteUrl=`http://127.0.0.1:${site.address().port}`;

/* 模拟 OpenAI 兼容上游：文字模型走 SSE，视觉模型返回普通 JSON。 */
const requests=[];
const openai=http.createServer(async(req,res)=>{
 let raw='';for await(const c of req)raw+=c;
 const body=JSON.parse(raw||'{}');
 requests.push({url:req.url,model:body.model,authorization:req.headers.authorization||'',body});
 if(req.url!=='/chat/completions'){res.writeHead(404);res.end();return;}
 if(body.model==='test-vlm'){
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({choices:[{message:{content:'图片里是一只橘猫。'}}]}));return;
 }
 res.writeHead(200,{'content-type':'text/event-stream'});
 res.write('data: '+JSON.stringify({choices:[{delta:{content:'Hello'}}]})+'\n\n');
 res.write('data: '+JSON.stringify({choices:[{delta:{content:' from OpenAI'}}]})+'\n\n');
 res.end('data: [DONE]\n\n');
});
await new Promise(r=>openai.listen(0,'127.0.0.1',r));
const openaiUrl=`http://127.0.0.1:${openai.address().port}`;

const cfg=path.join(temp,'config.json'),dataDir=path.join(temp,'data');
await writeFile(cfg,JSON.stringify({host:'127.0.0.1',port,dataDir,bridgeSecret:secret,siteOrigin:'https://site.test',aiSettingsUrl:siteUrl+'/api/ai/settings',personas:[{id:'helper',name:'Helper',model:'auto',systemPrompt:'help',toolPermissions:[]}]}));
const child=spawn(process.execPath,[path.join(root,'local-ai/server.mjs')],{env:{...process.env,ZFSN_AI_CONFIG:cfg},stdio:'ignore'});
const base=`http://127.0.0.1:${port}`;
async function wait(){for(let i=0;i<60;i++){try{const r=await fetch(base+'/health');if(r.ok)return;}catch{} await new Promise(r=>setTimeout(r,100));}throw Error('server did not start');}
try{
 await wait();
 const health=await (await fetch(base+'/health')).json();
 assert.equal(health.provider,'openai','后台配置被读取并生效');

 const payload=Buffer.from(JSON.stringify({sub:'u1',name:'Test',role:'user',aud:'zfsn-local-ai',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+60,jti:randomUUID()})).toString('base64url');
 const head=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'), input=head+'.'+payload, sig=createHmac('sha256',secret).update(input).digest('base64url'), assertion=input+'.'+sig;
 const exchange=await fetch(base+'/auth/exchange',{method:'POST',headers:{origin:'https://site.test','content-type':'application/json'},body:JSON.stringify({assertion})});
 assert.equal(exchange.status,200);const cookie=exchange.headers.get('set-cookie').split(';')[0];

 let response=await fetch(base+'/api/conversations',{method:'POST',headers:{origin:'https://site.test',cookie,'content-type':'application/json'},body:JSON.stringify({persona_id:'helper'})});
 assert.equal(response.status,201);const conv=(await response.json()).conversation;

 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{method:'POST',headers:{origin:'https://site.test',cookie,'content-type':'application/json'},body:JSON.stringify({content:'你好'})});
 assert.equal(response.status,200);
 const text=await response.text();
 assert.match(text,/event: delta/);assert.match(text,/Hello/);assert.match(text,/from OpenAI/);
 const chatCall=requests.find(x=>x.model==='test-llm');
 assert.equal(chatCall.authorization,'Bearer sk-test','OpenAI 兼容接口带上 API Key');
 assert.equal(siteCalls,1,'网关读取一次后台配置并缓存');

 /* 附图：先 VLM 描述，再交给 LLM */
 const form=new FormData();form.append('file',new Blob([Buffer.from([137,80,78,71,13,10,26,10,1,2,3])],{type:'image/png'}),'cat.png');
 response=await fetch(base+'/api/files',{method:'POST',headers:{origin:'https://site.test',cookie},body:form});
 assert.equal(response.status,201);const file=(await response.json()).file;
 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{method:'POST',headers:{origin:'https://site.test',cookie,'content-type':'application/json'},body:JSON.stringify({content:'这张图里有什么',attachments:[{file_id:file.id,name:file.name,mime:file.mime}]})});
 assert.equal(response.status,200);
 const visionText=await response.text();
 assert.match(visionText,/event: vision_start/);
 assert.match(visionText,/event: vision/);
 assert.match(visionText,/图片里是一只橘猫/);
 const vlmCall=requests.find(x=>x.model==='test-vlm');
 assert.ok(vlmCall,'用 VLM 模型看图');
 const afterVision=requests.filter(x=>x.model==='test-llm').at(-1);
 assert.match(JSON.stringify(afterVision.body.messages),/附图理解/,'图片描述被送进 LLM 上下文');
 assert.match(JSON.stringify(afterVision.body.messages),/橘猫/);

 response=await fetch(base+`/api/conversations/${conv.id}/messages`,{headers:{cookie}});
 const messages=(await response.json()).messages;
 const userMessage=messages.find(x=>x.role==='user'&&Array.isArray(x.attachments)&&x.attachments.length);
 assert.ok(userMessage,'用户消息保存了图片附件');
 assert.equal(userMessage.attachments[0].file_id,file.id);
 assert.match(userMessage.attachments[0].url,/\/api\/files\//);
 console.log('Local AI OpenAI provider: settings bridge, LLM chat, VLM image understanding and attachment history passed.');
}finally{child.kill();site.close();openai.close();await new Promise(r=>setTimeout(r,120));await rm(temp,{recursive:true,force:true});}
