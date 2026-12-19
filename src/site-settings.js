// Shared by Worker and browser: typed, backward-compatible site settings.
// 首页「接入节点」默认卡片。后台可以整体替换/增删，这里同时充当兜底与「恢复默认」的样本。
export const nodeDefaults = [
  { icon: 'ai-hub', title: 'AI Hub', sub: 'LOCAL WORKSPACE', href: '/ai/', target: '_self', tone: 'accent', play: false },
  { icon: 'typing', title: '打字练习', sub: 'TYPING LAB', href: 'typing/', target: '_self', tone: 'accent', play: false },
  { icon: 'bili', title: '哔哩哔哩', sub: 'BILIBILI', href: 'https://space.bilibili.com/1220210222', target: '_blank', tone: 'blue', play: false },
  { icon: 'steam', title: 'Steam', sub: 'ZFSN114514', href: 'https://steamcommunity.com/id/ZFSN114514/', target: '_blank', tone: 'steel', play: false },
  { icon: 'xbox', title: 'Xbox', sub: 'ZFSN114514', href: 'https://www.xbox.com/zh-CN/play/user/ZFSN114514', target: '_blank', tone: 'green', play: false },
  { icon: 'pvz', title: '植物大战老马', sub: '浏览器直接玩', href: '/pvz/pvz-portable.html', target: '_self', tone: 'lime', play: true },
  { icon: 'minecraft', title: '方块世界 2D', sub: '原版贴图 · 沙盒生存', href: '/minecraft/', target: '_self', tone: 'teal', play: true },
  { icon: 'fnf', title: 'FNF 节奏对战', sub: 'Psych Engine · 教程 + Week 1', href: '/fnf/', target: '_self', tone: 'violet', play: true },
  { icon: 'rhythm', title: '节拍护盾', sub: '原创音游 · 护盾格挡', href: '/rhythm/', target: '_self', tone: 'green', play: true },
  { icon: 'board', title: '在线画板', sub: '白板 / 流程图 · 自动保存', href: '/board/', target: '_self', tone: 'rose', play: true },
  { icon: 'fizzdoc', title: '文件工具箱', sub: 'PDF / 图片 / 音视频 · 本地处理', href: '/fizzdoc/', target: '_self', tone: 'gold', play: false }
];
export const nodeTones = ['accent', 'blue', 'steel', 'green', 'lime', 'teal', 'rose', 'gold', 'violet'];
export const nodeMax = 12;

/* 主题清单：与 assets/js/appearance.js 的 themes 数组、admin 的单选顺序保持一致。 */
export const themeIds = ['classic', 'cyberpunk', 'nightcity', 'deepdive', 'eldenring', 'blockcraft', 'galaxy', 'sakura'];

/* 每个主题一套独立背景：
 *   color   自定义底色（空 = 用该主题自带底色）
 *   image   背景图（空 = 用站点通用背景图）
 *   video   动态背景视频/GIF（空 = 用站点通用动态背景）
 *   opacity / blur   动态背景的不透明度和模糊
 *   scrim   背景图上的压暗遮罩强度（0-100，越高字越清楚、图越暗）
 *   scope   home = 只有首页铺动态背景；all = 全站
 * 每项留空都回落到「站点通用」的那套设置，所以老配置行为完全不变。 */
export function themeBackgroundDefaults() {
  const out = {};
  for (const theme of themeIds) out[theme] = { color: '', image: '', video: '', opacity: 45, blur: 0, scrim: 78, brightness: 100, scope: 'home' };
  return out;
}

export const siteDefaults = { logoSize: 470, avatarSize: 200, backgroundImage: '', siteAvatar: '', danmaku: true, visitorThemeSwitcher: true, effects: { particles: true, trail: true, glow: true },
  themeBackgrounds: themeBackgroundDefaults(),
  // 首页动态背景：视频 / GIF 铺满首屏，透明度与模糊可调；只在首页生效（见 appearance.js）
  backgroundVideo: '', videoOpacity: 45, videoBlur: 0,
  /* 通用背景的遮罩强度与铺放范围。以前这两项写死成 78 与 home，
     现在并进统一表单：主题没单独设 scrim/scope 时就用这里的。 */
  backgroundScrim: 78, backgroundScope: 'home',
  /* 背景亮度（%）：20 很暗 → 180 很亮，100 保持原图。和遮罩叠加使用，
     遮罩负责压暗、亮度负责提亮，两个方向都能调。 */
  backgroundBrightness: 100,
  /* 后台上传过的背景图 / 动态背景归档：上传后留在这里，随时点选切换，
     和首页头像库同一套用法（当前使用中的路径仍存在 backgroundImage / themeBackgrounds 里）。 */
  backgroundLibrary: [],
  // 首页身份舱文案：左上角小标签 + 打字机轮播的几句自我介绍，后台可增删改
  hero: { kicker: '01 / IDENTITY', kickerSub: '个人终端',
    taglines: ['Silver hair. Red oni. Zero limits.', '二次元 / 游戏 / 创作', 'Welcome to my corner of the internet.'] },
  menu: { home: '首页', works: '作品', apps: '应用', bili: 'B站', steam: '游戏', guest: '留言' },
  // 打字练习页：后台可定默认背景、光效强度、字号，并决定访客能改什么
  typing: { background: 'aurora', glow: 45, fontSize: 27, lockIME: true, allowArticles: true, allowFontSize: true },
  nodes: nodeDefaults.map(n => ({ ...n })) };
export const typingBackgrounds = ['aurora', 'grid', 'stars', 'scan', 'gradient', 'plain'];

// 一个节点的清洗：标题必填，链接只放行站内路径 / 锚点 / http(s) / mailto，其余丢弃。
function cleanNode(raw, strict, bad) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { if (strict) bad(); return null; }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title || title.length > 24 || /[<>]/.test(title)) { if (strict) bad(); return null; }
  const href = typeof raw.href === 'string' ? raw.href.trim() : '';
  if (!href || href.length > 300 || !/^(?:https?:\/\/[^\s"'<>]+|\/[^\s"'<>]*|#[^\s"'<>]*|[A-Za-z0-9][A-Za-z0-9._~\/-]*)$/.test(href) || href.includes('..')) { if (strict) bad(); return null; }
  const sub = typeof raw.sub === 'string' ? raw.sub.trim().slice(0, 40) : '';
  const icon = typeof raw.icon === 'string' && raw.icon.trim() ? raw.icon.trim().slice(0, 16) : 'link';
  if (/[<>]/.test(icon)) { if (strict) bad(); return null; }
  if (raw.tone !== undefined && raw.tone !== '' && !nodeTones.includes(raw.tone)) { if (strict) bad(); }
  return { icon, title, sub, href, target: raw.target === '_blank' ? '_blank' : '_self',
    tone: nodeTones.includes(raw.tone) ? raw.tone : 'accent', play: raw.play === true };
}
/* 站点资源地址的放行规则：站内 assets/、上传后的 media/（含 /api/media/）、或 https 外链。
 * 主题背景（图 / 视频）与通用背景共用同一套规则，避免出现能写 javascript: 的口子。 */
const assetUrlRe = /^(?:https:\/\/[^\s"'()\\<>]+|\/?assets\/[a-zA-Z0-9_./%-]+|\/?(?:api\/)?media\/[a-zA-Z0-9_./%-]+)$/;
const videoExtRe = /\.(?:mp4|webm|ogv|m4v|gif)(?:[?#].*)?$/i;

export function normalizeSite(value = {}, strict = false) {
  const result = { ...siteDefaults, menu: { ...siteDefaults.menu }, typing: { ...siteDefaults.typing }, hero: { ...siteDefaults.hero, taglines: siteDefaults.hero.taglines.slice() }, nodes: nodeDefaults.map(n => ({ ...n })), themeBackgrounds: themeBackgroundDefaults(), backgroundLibrary: [] };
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
  /* 首页动态背景：只接受 mp4/webm/ogv/m4v/gif，且必须是站内或 https 资源。
   * 前端 video 元素按扩展名区分：视频走 <video>，gif 走 <img>。 */
  if(value.backgroundVideo !== undefined) {
    if(typeof value.backgroundVideo !== 'string'){if(strict)bad();}
    else {
      const url = value.backgroundVideo.trim();
      if(!url) result.backgroundVideo='';
      else if(url.length<=800 && /^(?:https:\/\/[^\s"'()\\<>]+|\/?assets\/[a-zA-Z0-9_./%-]+|\/?(?:api\/)?media\/[a-zA-Z0-9_./%-]+)$/.test(url) && !url.includes('..') && /\.(?:mp4|webm|ogv|m4v|gif)(?:[?#].*)?$/i.test(url)) result.backgroundVideo=url;
      else if(strict)bad();
    }
  }
  for(const [key,min,max] of [['videoOpacity',0,100],['videoBlur',0,24],['backgroundScrim',0,100],['backgroundBrightness',20,180]]) {
    if(value[key]===undefined)continue;
    if(Number.isInteger(value[key]) && value[key]>=min && value[key]<=max) result[key]=value[key];
    else if(strict)bad();
  }
  if (value.backgroundScope !== undefined) {
    if (value.backgroundScope === 'all' || value.backgroundScope === 'home') result.backgroundScope = value.backgroundScope;
    else if (strict) bad();
  }
  /* 背景库：只存「能通过资源白名单」的图/视频路径，按路径去重，最多 60 条。 */
  if (value.backgroundLibrary !== undefined) {
    const raw = value.backgroundLibrary;
    if (!Array.isArray(raw)) { if (strict) bad(); }
    else {
      const seen = new Set();
      for (const item of raw.slice(0, 120)) {
        if (result.backgroundLibrary.length >= 60) break;
        if (!item || typeof item !== 'object' || Array.isArray(item)) { if (strict) bad(); continue; }
        const path = typeof item.path === 'string' ? item.path.trim() : '';
        if (!path || path.length > 800 || path.includes('..') || !assetUrlRe.test(path)) { if (strict) bad(); continue; }
        const kind = item.kind === 'video' ? 'video' : 'image';
        if (kind === 'video' ? !videoExtRe.test(path) : videoExtRe.test(path)) { if (strict) bad(); continue; }
        const key = kind + ":" + path;
        if (seen.has(key)) continue;
        seen.add(key);
        const name = typeof item.name === 'string' ? item.name.replace(/[<>\x00-\x1f]/g, '').trim().slice(0, 80) : '';
        const ts = Number(item.ts);
        result.backgroundLibrary.push({ path, kind, name, ts: Number.isFinite(ts) ? ts : 0 });
      }
    }
  }
  /* 按主题背景：只认 themeIds 里的键，未知键直接忽略（不报错，方便回滚旧配置）。
   * 每个字段都按「越界即 invalid」处理，strict 时整份设置拒收。 */
  if (value.themeBackgrounds !== undefined) {
    const raw = value.themeBackgrounds;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { if (strict) bad(); }
    else for (const theme of themeIds) {
      const entry = raw[theme];
      if (entry === undefined) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { if (strict) bad(); continue; }
      const dst = result.themeBackgrounds[theme];
      if (entry.color !== undefined) {
        if (typeof entry.color === 'string' && (!entry.color || /^#[0-9a-f]{6}$/i.test(entry.color))) dst.color = entry.color.trim().toLowerCase();
        else if (strict) bad();
      }
      for (const key of ['image', 'video']) {
        if (entry[key] === undefined) continue;
        if (typeof entry[key] !== 'string') { if (strict) bad(); continue; }
        const url = entry[key].trim();
        const ok = !url || (url.length <= 800 && assetUrlRe.test(url) && !url.includes('..') &&
          (key === 'image' || videoExtRe.test(url)));
        if (ok) dst[key] = url;
        else if (strict) bad();
      }
      for (const [key, min, max] of [['opacity', 0, 100], ['blur', 0, 24], ['scrim', 0, 100], ['brightness', 20, 180]]) {
        if (entry[key] === undefined) continue;
        if (Number.isInteger(entry[key]) && entry[key] >= min && entry[key] <= max) dst[key] = entry[key];
        else if (strict) bad();
      }
      if (entry.scope !== undefined) {
        if (entry.scope === 'all' || entry.scope === 'home') dst.scope = entry.scope;
        else if (strict) bad();
      }
    }
  }
  if(value.siteAvatar !== undefined) {
    if(typeof value.siteAvatar !== 'string'){if(strict)bad();return result;}
    const url = value.siteAvatar;
    if(url.length<=800 && (!url || /^(?:https:\/\/[^\s"'()\\<>]+|\/?assets\/[a-zA-Z0-9_./%-]+|\/?(?:api\/)?media\/[a-zA-Z0-9_./%-]+)$/.test(url)) && !url.includes('..')) result.siteAvatar=url;
    else if(strict)bad();
  }
  if(value.hero !== undefined) {
    if(!value.hero || typeof value.hero!=='object' || Array.isArray(value.hero)){if(strict)bad();}
    else {
      const h = value.hero;
      for(const key of ['kicker','kickerSub']){
        if(h[key]===undefined)continue;
        if(typeof h[key]!=='string' || /[\x00-\x1f<>]/.test(h[key])){if(strict)bad();continue;}
        result.hero[key]=h[key].trim().slice(0,40);
      }
      if(h.taglines !== undefined){
        if(!Array.isArray(h.taglines) || h.taglines.length>12){if(strict)bad();}
        else {
          const list=[];
          for(const raw of h.taglines){
            if(typeof raw!=='string'){if(strict)bad();continue;}
            const line=raw.replace(/<[^>]*>/g,'').replace(/[\x00-\x1f<>]/g,'').trim().slice(0,90);
            if(line) list.push(line);
          }
          /* 全部清空表示恢复默认文案，不当作错误 */
          if(list.length) result.hero.taglines=list;
        }
      }
    }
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
  if(value.nodes !== undefined) {
    if(!Array.isArray(value.nodes) || value.nodes.length > nodeMax){if(strict)bad();}
    else {
      const list = [];
      for(const raw of value.nodes) {
        const item = cleanNode(raw, strict, bad);
        if(!item) continue;
        list.push(item);
      }
      /* 打字练习恢复：旧配置里没有它时，优先替换「节拍护盾」的位置，
         保持首页节点数与 nodeDefaults 一致；没有节拍护盾则插到第 2 位并裁掉末尾。
         ⚠ 这里的容量必须跟着 nodeDefaults.length 走，不能写死数字：
         早前写死 8，后来 nodeDefaults 扩到 10 个，回填与裁剪就都按 8 算，
         导致「文件工具箱」「节拍护盾」等末尾默认节点被静默丢弃。 */
      const typingDefault = nodeDefaults.find(n => n.icon === 'typing');
      const hasTyping = list.some(n => n.icon === 'typing' || /^\/?typing(?:\/|$)/i.test(n.href));
      if(typingDefault && !hasTyping) {
        const rhythmIndex = list.findIndex(n => n.icon === 'rhythm' || /^\/?rhythm(?:\/|$)/i.test(n.href));
        if(rhythmIndex >= 0) list[rhythmIndex] = { ...typingDefault };
        else {
          list.splice(Math.min(1, list.length), 0, { ...typingDefault });
          while(list.length > nodeDefaults.length) list.pop();
        }
      }
      /* FNF 入口：旧配置里没有它时插入首页前 8 个可见位（第 8 位），
         并把末尾裁回 nodeDefaults.length，保证旧访客也能在首页点到 /fnf/。 */
      const fnfDefault = nodeDefaults.find(n => n.icon === 'fnf');
      const hasFnf = list.some(n => n.icon === 'fnf' || /^\/?fnf(?:\/|$)/i.test(n.href));
      if(fnfDefault && !hasFnf) {
        list.splice(Math.min(7, list.length), 0, { ...fnfDefault });
        while(list.length > nodeDefaults.length) list.pop();
      }
      for(const d of nodeDefaults) {
        if(list.length >= nodeDefaults.length) break;
        if(!list.some(n => n.href === d.href || n.icon === d.icon)) list.push({ ...d });
      }
      if(list.length) result.nodes = list;
      else if(strict) bad();
    }
  }
  return result;
}
