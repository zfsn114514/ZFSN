(function(){
// Shared by Worker and browser: typed, backward-compatible site settings.
const siteDefaults = { logoSize: 470, avatarSize: 200, backgroundImage: '', siteAvatar: '', danmaku: true, visitorThemeSwitcher: true, effects: { particles: true, trail: true, glow: true },
  menu: { home: '首页', works: '作品', bili: 'B站', steam: '游戏', guest: '留言' },
  typing: { background: 'aurora', glow: 45, fontSize: 27, lockIME: true, allowArticles: true, allowFontSize: true } };
const typingBackgrounds = ['aurora', 'grid', 'stars', 'scan', 'gradient', 'plain'];
function normalizeSite(value = {}, strict = false) {
  const result = { ...siteDefaults, menu: { ...siteDefaults.menu }, typing: { ...siteDefaults.typing } };
  const bad = () => { throw new Error('站点设置格式错误'); };
  for (const [key, min, max] of [['logoSize',80,720],['avatarSize',64,320]]) {
    if (value[key] === undefined) continue;
    if (!Number.isInteger(value[key]) || value[key]<min || value[key]>max) { if(strict)bad(); continue; }
    result[key]=value[key];
  }
  if (value.danmaku !== undefined) { if(typeof value.danmaku==='boolean')result.danmaku=value.danmaku;else if(strict)bad(); }
  if (value.visitorThemeSwitcher !== undefined) { if(typeof value.visitorThemeSwitcher==='boolean')result.visitorThemeSwitcher=value.visitorThemeSwitcher;else if(strict)bad(); }
  if(value.effects !== undefined) {
    if(!value.effects || typeof value.effects!=='object' || Array.isArray(value.effects)){if(strict)bad();}
    else for(const key of Object.keys(result.effects)) {
      if(value.effects[key]===undefined)continue;
      if(typeof value.effects[key]==='boolean')result.effects[key]=value.effects[key];else if(strict)bad();
    }
  }
  if(value.backgroundImage !== undefined) {
    if(typeof value.backgroundImage !== 'string'){if(strict)bad();return result;}
    const url = value.backgroundImage;
    if(url.length<=800 && (!url || /^(?:https:\/\/[^\s"'()\\<>]+|\/?assets\/[a-zA-Z0-9_./%-]+|\/?(?:api\/)?media\/[a-zA-Z0-9_./%-]+)$/.test(url)) && !url.includes('..')) result.backgroundImage=url;
    else if(strict)bad();
  }
  if(value.siteAvatar !== undefined) {
    if(typeof value.siteAvatar !== 'string'){if(strict)bad();return result;}
    const url = value.siteAvatar;
    if(url.length<=800 && (!url || /^(?:https:\/\/[^\s"'()\\<>]+|\/?assets\/[a-zA-Z0-9_./%-]+|\/?(?:api\/)?media\/[a-zA-Z0-9_./%-]+)$/.test(url)) && !url.includes('..')) result.siteAvatar=url;
    else if(strict)bad();
  }
  if(value.menu !== undefined) {
    if(!value.menu || typeof value.menu!=='object' || Array.isArray(value.menu)){if(strict)bad();}
    else for(const key of Object.keys(result.menu)){
      if(value.menu[key]===undefined)continue;
      if(typeof value.menu[key]!=='string' || !value.menu[key].trim() || value.menu[key].length>16 || /[\x00-\x1f<>]/.test(value.menu[key])){if(strict)bad();continue;}
      result.menu[key]=value.menu[key].trim();
    }
  }
  if(value.typing !== undefined) {
    if(!value.typing || typeof value.typing!=='object' || Array.isArray(value.typing)){if(strict)bad();return result;}
    const t = value.typing;
    if(t.background!==undefined){
      if(typingBackgrounds.indexOf(t.background)>=0) result.typing.background=t.background;
      else if(strict)bad();
    }
    if(t.glow!==undefined){
      if(Number.isInteger(t.glow) && t.glow>=0 && t.glow<=100) result.typing.glow=t.glow;
      else if(strict)bad();
    }
    if(t.fontSize!==undefined){
      if(Number.isInteger(t.fontSize) && t.fontSize>=16 && t.fontSize<=44) result.typing.fontSize=t.fontSize;
      else if(strict)bad();
    }
    for(const key of ['lockIME','allowArticles','allowFontSize']) {
      if(t[key]===undefined)continue;
      if(typeof t[key]==='boolean') result.typing[key]=t[key];
      else if(strict)bad();
    }
  }
  return result;
}

window.ZFSNSiteSettings={normalizeSite,siteDefaults,typingBackgrounds};
})();
