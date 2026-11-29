import { launch, page } from "./cdp.mjs";

const PORT = Number(process.argv[2] || 8911);
const BASE = "http://127.0.0.1:" + PORT;
const browser = await launch({ port: 9334, url: "about:blank" });

try {
  const hub = await page(browser, BASE + "/ai/", { waitMs: 1800 });
  const probe = await hub.evaluate(`(function(){
    var s=document.getElementById('server-form');
    var input=document.getElementById('server-url');
    var save=document.getElementById('save-server');
    var login=document.getElementById('login-button');
    var newChat=document.getElementById('new-chat');
    var send=document.getElementById('send-button');
    var stop=document.getElementById('stop-button');
    var prevented=null;
    if (s) {
      var test=function(e){prevented=e.defaultPrevented;};
      s.addEventListener('submit',test,{once:true});
      s.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
    }
    return {
      title: document.title,
      hasForm: !!s,
      inputReady: !!input,
      saveReady: !!save,
      loginReady: !!login,
      newChatReady: !!newChat,
      sendReady: !!send,
      stopReady: !!stop,
      formDefaultPrevented: prevented,
      inputReadOnly: input ? input.readOnly : null,
      apiExists: !!window.ZFSNAIHubAPI,
      online: !!(window.ZFSNAIHubAPI && window.ZFSNAIHubAPI.baseUrl),
      messageCount: document.querySelectorAll('.message').length,
      sendDisabled: send ? send.disabled : null,
      inputDisabled: input ? input.disabled : null,
      note: document.getElementById('input-note') ? document.getElementById('input-note').textContent : '',
      identity: document.getElementById('identity-state') ? document.getElementById('identity-state').textContent : '',
      errors: []
    };
  })()`);
  console.log(JSON.stringify(probe, null, 2));
  console.log("AI Hub 错误:", hub.errors.length ? hub.errors : "无");
  await hub.close();
} finally {
  await browser.close();
}
