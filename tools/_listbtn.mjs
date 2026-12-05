import fs from 'fs'; import path from 'path'; import crypto from 'crypto';
const ROOT='D:\\ZFSNwebsite\\gamehub\\games';
function walk(d,o=[]){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name); if(e.isDirectory())walk(p,o); else if(e.name.endsWith('.png'))o.push(p);} return o;}
const names=['nextbtn','playbtn','restart','playbtnbg','winbg','htpbox','lvlbox'];
const files=walk(ROOT).filter(p=>names.includes(path.basename(p,'.png')) && fs.statSync(p).size<400*1024);
const g=new Map();
for(const f of files){const h=crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); if(!g.has(h))g.set(h,[]); g.get(h).push(f);}
let i=0; for(const [h,l] of g){ const b=l[0].replace('D:\\ZFSNwebsite\\gamehub\\games\\',''); const st=fs.statSync(l[0]); console.log(`${String(i).padStart(2)}  ${path.basename(l[0])}  x${l.length}  ${st.size}b  ${b}`); i++; }
