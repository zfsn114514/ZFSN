const vm=require('node:vm'),fs=require('node:fs');
let src=fs.readFileSync('assets/js/appearance.js','utf-8');
src=src.replace('if (!themes.includes(preferred)) preferred = null;',
  'console.log("pref=",JSON.stringify(preferred),"in=",themes.includes(preferred));if (!themes.includes(preferred)) preferred = null;console.log("after=",JSON.stringify(preferred));');
const storage={'zfsn_visitor_theme_v1':'cyberpunk'};const reqs=[];
const win={addEventListener(){}};
const sandbox={window:win,console,JSON,Promise,Error,queueMicrotask,CustomEvent:class{},
document:{documentElement:{dataset:{},style:{setProperty(){},removeProperty(){}}},head:{appendChild(l){reqs.push(l.href)},querySelectorAll:()=>[],querySelector:()=>null},querySelectorAll:()=>[],querySelector:()=>null,addEventListener(){},dispatchEvent(){}},
localStorage:{getItem:k=>storage[k]??null,setItem(){},removeItem(){}},location:{search:''},URLSearchParams:function(){this.get=()=>null}};
vm.createContext(sandbox);vm.runInContext(src,sandbox);
setTimeout(()=>{console.log('reqs=',reqs,'theme=',sandbox.document.documentElement.dataset.theme)},10);
