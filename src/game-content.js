/* 游戏 PK 的服务端内容生成。
 * 双方必须拿到完全相同的文本 / 雷区，所以内容只在服务端生成，再原样下发给两个客户端。
 * 单机模式仍由各页面自己的词库生成；这里只维护 PK 需要的固定局内容。
 */

const ZH_WORDS = [
  ["中国", "zhongguo"], ["打字", "dazi"], ["练习", "lianxi"], ["键盘", "jianpan"],
  ["速度", "sudu"], ["准确", "zhunque"], ["拼音", "pinyin"], ["英文", "yingwen"],
  ["世界", "shijie"], ["时间", "shijian"], ["朋友", "pengyou"], ["学习", "xuexi"],
  ["工作", "gongzuo"], ["生活", "shenghuo"], ["音乐", "yinyue"], ["电影", "dianying"],
  ["游戏", "youxi"], ["电脑", "diannao"], ["屏幕", "pingmu"], ["输入", "shuru"],
  ["程序", "chengxu"], ["代码", "daima"], ["网络", "wangluo"], ["未来", "weilai"],
  ["记忆", "jiyi"], ["星空", "xingkong"], ["月光", "yueguang"], ["大海", "dahai"],
  ["城市", "chengshi"], ["旅行", "lvxing"], ["汉字", "hanzi"], ["声音", "shengyin"],
  ["设计", "sheji"], ["创作", "chuangzuo"], ["照片", "zhaopian"], ["留言", "liuyan"],
  ["提示", "tishi"], ["设置", "shezhi"], ["主题", "zhuti"], ["界面", "jiemian"],
  ["夜空", "yekong"], ["灯塔", "dengta"], ["海风", "haifeng"], ["清晨", "qingchen"],
  ["黄昏", "huanghun"], ["坚持", "jianchi"], ["成长", "chengzhang"], ["热爱", "reai"]
];

/* 中文单句：按词拆开，汉字在上、拼音在下；拼音连续输入，不要求空格。 */
const ZH_SENTENCES = [
  [
    ["今天", "jintian"], ["的", "de"], ["天气", "tianqi"], ["很", "hen"], ["好", "hao"],
    ["适合", "shihe"], ["安静", "anjing"], ["地", "de"], ["练习", "lianxi"], ["打字", "dazi"]
  ],
  [
    ["把", "ba"], ["每", "mei"], ["一个", "yige"], ["字", "zi"], ["打", "da"], ["准", "zhun"],
    ["比", "bi"], ["打", "da"], ["得", "de"], ["快", "kuai"], ["更", "geng"], ["重要", "zhongyao"]
  ],
  [
    ["窗外", "chuangwai"], ["的", "de"], ["雨", "yu"], ["声", "sheng"], ["让", "rang"],
    ["人", "ren"], ["心里", "xinli"], ["变得", "biande"], ["很", "hen"], ["平静", "pingjing"]
  ],
  [
    ["保持", "baochi"], ["自己", "ziji"], ["的", "de"], ["节奏", "jiezou"],
    ["不要", "buyao"], ["被", "bei"], ["别人", "bieren"], ["的", "de"], ["速度", "sudu"],
    ["打乱", "daluan"]
  ],
  [
    ["清晨", "qingchen"], ["的", "de"], ["第一", "diyi"], ["缕", "lv"], ["光", "guang"],
    ["照", "zhao"], ["在", "zai"], ["书桌", "shuzhuo"], ["上", "shang"], ["面", "mian"]
  ],
  [
    ["慢", "man"], ["一点", "yidian"], ["也", "ye"], ["没有", "meiyou"], ["关系", "guanxi"],
    ["只", "zhi"], ["要", "yao"], ["每", "mei"], ["一次", "yici"], ["都", "dou"], ["在", "zai"], ["前进", "qianjin"]
  ]
];

const EN_WORDS = (
  "the of and to in is you that it he was for on are as with his they be at one have this " +
  "from or had by word but what some we can out other were all there when up use your how " +
  "said an each she which do their time if will way about many then them write would like " +
  "so these her long make thing see him two has look more day could go come did number " +
  "sound no most people my over know water than call first who may down side been now find " +
  "any new work part take get place made live where after back little only round man year " +
  "came show every good me give our under name very through just form much great think"
).split(/\s+/);

const EN_SENTENCES = [
  "The quick brown fox jumps over the lazy dog.",
  "Simplicity is the soul of efficiency.",
  "Small steps every day build impossible things.",
  "Type with rhythm and the words will follow.",
  "Good code is easy to read and hard to break.",
  "Every expert was once a beginner.",
  "A calm mind types faster than a hurried one.",
  "Moonlight on the river looks like broken silver."
];

function pick(list, rng) {
  const r = typeof rng === "function" ? rng() : Math.random();
  return list[Math.floor(r * list.length) % list.length];
}

function shuffle(list, rng) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor((typeof rng === "function" ? rng() : Math.random()) * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function tokensForWordPairs(pairs) {
  return pairs.map(function (p) { return { text: p[1], han: p[0] }; });
}

function tokensForSentence(words) {
  return words.map(function (p) { return { text: p[1], han: p[0] }; });
}

function englishSentenceTokens(sentence) {
  return String(sentence).split(/\s+/).filter(Boolean).map(function (w) { return { text: w }; });
}

export function buildTypingContent(mode, rng) {
  if (mode === "pinyin" || mode === "zh-words") {
    const words = shuffle(ZH_WORDS, rng).slice(0, 10);
    return { tokens: tokensForWordPairs(words), noGap: false, title: "中文单词" };
  }
  if (mode === "zh-sentence") {
    const words = pick(ZH_SENTENCES, rng);
    return { tokens: tokensForSentence(words), noGap: true, title: "中文单句" };
  }
  if (mode === "sentence" || mode === "en-sentence") {
    const sentence = pick(EN_SENTENCES, rng);
    return { tokens: englishSentenceTokens(sentence), noGap: false, title: "英文单句", text: sentence };
  }
  if (mode === "words" || mode === "en-words") {
    const words = shuffle(EN_WORDS, rng).slice(0, 20);
    return { tokens: words.map(function (w) { return { text: w }; }), noGap: false, title: "英文单词" };
  }
  return null;
}

function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function buildMinesweeperContent(difficulty, custom, rng) {
  const presets = {
    beginner: { rows: 9, cols: 9, mines: 10 },
    intermediate: { rows: 16, cols: 16, mines: 40 },
    expert: { rows: 16, cols: 30, mines: 99 }
  };
  let cfg;
  if (difficulty === "custom") {
    cfg = {
      rows: clampInt(custom && custom.rows, 5, 24, 12),
      cols: clampInt(custom && custom.cols, 5, 40, 12),
      mines: clampInt(custom && custom.mines, 1, 999, 24)
    };
  } else {
    cfg = Object.assign({}, presets[difficulty] || presets.beginner);
  }
  const total = cfg.rows * cfg.cols;
  cfg.mines = Math.min(cfg.mines, total - 9);
  const startIndex = Math.floor(cfg.rows / 2) * cfg.cols + Math.floor(cfg.cols / 2);
  const banned = new Set();
  const sr = Math.floor(startIndex / cfg.cols);
  const sc = startIndex % cfg.cols;
  for (let dr = -1; dr <= 1; dr += 1) {
    for (let dc = -1; dc <= 1; dc += 1) {
      const r = sr + dr;
      const c = sc + dc;
      if (r >= 0 && r < cfg.rows && c >= 0 && c < cfg.cols) banned.add(r * cfg.cols + c);
    }
  }
  const pool = [];
  for (let i = 0; i < total; i += 1) if (!banned.has(i)) pool.push(i);
  const shuffled = shuffle(pool, rng);
  const mineIndexes = shuffled.slice(0, cfg.mines).sort(function (a, b) { return a - b; });
  return {
    difficulty: difficulty === "custom" ? "custom" : (presets[difficulty] ? difficulty : "beginner"),
    config: Object.assign({}, cfg, { startIndex: startIndex, mineIndexes: mineIndexes }),
    rows: cfg.rows,
    cols: cfg.cols,
    mines: cfg.mines,
    startIndex: startIndex,
    mineIndexes: mineIndexes,
    title: difficulty === "custom" ? "自定义雷区" : (difficulty === "intermediate" ? "中级" : difficulty === "expert" ? "高级" : "初级")
  };
}

export { ZH_WORDS, ZH_SENTENCES, EN_WORDS, EN_SENTENCES };
