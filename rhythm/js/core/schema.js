/* 谱面格式 v1 —— 校验与默认值
 *
 * 这个文件不碰 DOM、不碰 AudioContext，游戏、编辑器、Node 测试共用。
 * 时间单位统一为秒；BPM 只用于编辑器网格和谱面生成，运行时不再换算。
 */

import { TEXT_ALIGNS, TEXT_FONTS } from "./text.js";
import { SFX_IDS } from "./sfx-library.js";

export const SCHEMA_NAME = "zfsn.rhythm.chart";
export const SCHEMA_VERSION = 1;

export const COMPONENT_TYPES = ["soul", "frame", "spear", "text", "beam", "image"];
export const SPEAR_KINDS = ["normal", "reversal"];
export const FRAME_SHAPES = ["rect", "ellipse", "polygon"];
export const EASINGS = ["linear", "easeIn", "easeOut", "step"];
export const EVENT_TYPES = [
  "shake", "flash", "background", "zoom", "hue", "particles", "vignette", "sound"
];

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[a-z0-9][a-z0-9-_]{0,63}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const isBool = (v) => typeof v === "boolean";

function add(errors, path, message) {
  errors.push({ path, message });
}

function checkNumber(errors, value, path, min, max, { integer = false } = {}) {
  if (!isNum(value)) {
    add(errors, path, "必须是数字");
    return false;
  }
  if (integer && !Number.isInteger(value)) {
    add(errors, path, "必须是整数");
    return false;
  }
  if (value < min || value > max) {
    add(errors, path, `超出范围：${min} ~ ${max}`);
    return false;
  }
  return true;
}

function checkColor(errors, value, path, { optional = false } = {}) {
  if (optional && (value === undefined || value === null)) return true;
  if (typeof value !== "string" || !HEX.test(value)) {
    add(errors, path, "必须是 #RRGGBB 颜色");
    return false;
  }
  return true;
}

/* 图片/音频/字体只保存 URL，二进制走 /media 或站点静态目录。
   禁止 data URL，避免谱面 JSON 被撑爆，也避免把素材绕过授权流程塞进谱面。 */
function checkAssetUrl(errors, value, path, { optional = true } = {}) {
  if (optional && (value === undefined || value === null || value === "")) return true;
  if (!isStr(value)) {
    add(errors, path, "必须是非空 URL");
    return false;
  }
  if (/^data:/i.test(value)) {
    add(errors, path, "不要使用 data URL，请先上传素材");
    return false;
  }
  if (!/^(https?:\/\/|\/|\.{0,2}\/)/i.test(value)) {
    add(errors, path, "必须是 / 开头的站内路径或 http(s) URL");
    return false;
  }
  return true;
}

function checkGradient(errors, value, path) {
  if (value === undefined) return;
  if (!isObj(value)) {
    add(errors, path, "必须是 {from,to,angle} 对象");
    return;
  }
  checkColor(errors, value.from, `${path}.from`);
  checkColor(errors, value.to, `${path}.to`);
  checkNumber(errors, value.angle ?? 0, `${path}.angle`, -360, 360);
}

function checkKeyframes(errors, keys, path, duration) {
  if (keys === undefined) return;
  if (!Array.isArray(keys)) {
    add(errors, path, "必须是数组");
    return;
  }
  if (keys.length === 0) return;

  let last = -Infinity;
  keys.forEach((k, i) => {
    const p = `${path}[${i}]`;
    if (!isObj(k)) {
      add(errors, p, "必须是对象");
      return;
    }
    if (!checkNumber(errors, k.t, `${p}.t`, 0, duration)) return;
    if (k.t < last) add(errors, `${p}.t`, "关键帧必须按时间升序排列");
    last = k.t;

    let properties = 0;
    for (const key of ["x", "y", "w", "h", "rotation", "scale", "opacity"]) {
      if (k[key] !== undefined) {
        properties++;
        const min = key === "opacity" ? 0 : key === "scale" ? 0.01 : -10000;
        const max = key === "opacity" || key === "scale" ? 4 : 10000;
        checkNumber(errors, k[key], `${p}.${key}`, min, max);
      }
    }
    if (k.color !== undefined) {
      properties++;
      checkColor(errors, k.color, `${p}.color`);
    }
    if (k.ease !== undefined && !EASINGS.includes(k.ease)) {
      add(errors, `${p}.ease`, `必须是 ${EASINGS.join(" / ")} 之一`);
    }
    if (!properties) add(errors, p, "关键帧至少要记录一个属性");
  });
}

function checkSpear(errors, c, path, stage, duration) {
  if (!SPEAR_KINDS.includes(c.kind)) {
    add(errors, `${path}.kind`, `必须是 ${SPEAR_KINDS.join(" / ")} 之一`);
  }
  checkNumber(errors, c.start, `${path}.start`, 0, duration);
  if (!isObj(c.from)) {
    add(errors, `${path}.from`, "必须包含 x、y");
  } else {
    checkNumber(errors, c.from.x, `${path}.from.x`, -400, stage.width + 400);
    checkNumber(errors, c.from.y, `${path}.from.y`, -400, stage.height + 400);
  }
  if (c.kind === "reversal") {
    checkNumber(errors, c.triggerDistance ?? 150, `${path}.triggerDistance`, 20, 600);
    checkNumber(errors, c.pause ?? .45, `${path}.pause`, 0, 3);
    checkNumber(errors, c.turnDuration ?? .55, `${path}.turnDuration`, .1, 3);
    if (c.turnDirection !== undefined && c.turnDirection !== 1 && c.turnDirection !== -1) {
      add(errors, `${path}.turnDirection`, "必须是 1（顺时针）或 -1（逆时针）");
    }
  }
  checkNumber(errors, c.speed, `${path}.speed`, 10, 4000);
  checkNumber(errors, c.length, `${path}.length`, 4, 400);
  if (c.damage !== undefined) checkNumber(errors, c.damage, `${path}.damage`, 0, 99, { integer: true });
  if (c.blockable !== undefined && !isBool(c.blockable)) add(errors, `${path}.blockable`, "必须是布尔值");
  if (c.aim !== undefined) {
    if (c.aim !== "soul") checkNumber(errors, c.aim, `${path}.aim`, -Math.PI * 2, Math.PI * 2);
  }
  checkColor(errors, c.color, `${path}.color`, { optional: true });
  checkKeyframes(errors, c.keyframes, `${path}.keyframes`, duration);
}

function checkText(errors, c, path, stage, duration) {
  if (!isStr(c.text)) add(errors, `${path}.text`, "不能为空");
  else if (Array.from(c.text).length > 1000) add(errors, `${path}.text`, "最多 1000 个字符");
  checkNumber(errors, c.x, `${path}.x`, -400, stage.width + 400);
  checkNumber(errors, c.y, `${path}.y`, -400, stage.height + 400);
  checkNumber(errors, c.size ?? 28, `${path}.size`, 8, 160);
  checkColor(errors, c.color, `${path}.color`, { optional: true });
  if (c.align !== undefined && !TEXT_ALIGNS.includes(c.align)) {
    add(errors, `${path}.align`, `必须是 ${TEXT_ALIGNS.join(" / ")} 之一`);
  }
  if (c.font !== undefined && !Object.hasOwn(TEXT_FONTS, c.font) && c.font !== "custom") {
    add(errors, `${path}.font`, `必须是 ${Object.keys(TEXT_FONTS).join(" / ")} 或 custom`);
  }
  if (c.fontUrl !== undefined) checkAssetUrl(errors, c.fontUrl, `${path}.fontUrl`);
  if (c.font === "custom" && !isStr(c.fontUrl)) {
    add(errors, `${path}.fontUrl`, "使用 custom 字体时必须填写字体 URL");
  }
  checkNumber(errors, c.start ?? 0, `${path}.start`, 0, duration);
  if (c.end !== undefined) {
    checkNumber(errors, c.end, `${path}.end`, 0, duration);
    if (isNum(c.start) && isNum(c.end) && c.end <= c.start) {
      add(errors, `${path}.end`, "必须大于 start");
    }
  }
  if (c.opacity !== undefined) checkNumber(errors, c.opacity, `${path}.opacity`, 0, 1);
  if (c.rotation !== undefined) checkNumber(errors, c.rotation, `${path}.rotation`, -Math.PI * 2, Math.PI * 2);
  if (c.typewriter !== undefined) {
    if (!isObj(c.typewriter)) add(errors, `${path}.typewriter`, "必须是对象");
    else {
      if (c.typewriter.enabled !== undefined && !isBool(c.typewriter.enabled)) {
        add(errors, `${path}.typewriter.enabled`, "必须是布尔值");
      }
      checkNumber(errors, c.typewriter.charsPerSecond ?? 24, `${path}.typewriter.charsPerSecond`, 1, 80);
      checkNumber(errors, c.typewriter.punctuationPause ?? .18, `${path}.typewriter.punctuationPause`, 0, 2);
      if (c.typewriter.sound !== undefined && !isBool(c.typewriter.sound)) {
        add(errors, `${path}.typewriter.sound`, "必须是布尔值");
      }
    }
  }
  checkKeyframes(errors, c.keyframes, `${path}.keyframes`, duration);
}


function checkImage(errors, c, path, stage, duration) {
  checkAssetUrl(errors, c.src, `${path}.src`, { optional: true });
  checkNumber(errors, c.x, `${path}.x`, -400, stage.width + 400);
  checkNumber(errors, c.y, `${path}.y`, -400, stage.height + 400);
  checkNumber(errors, c.w ?? 240, `${path}.w`, 1, stage.width * 2);
  checkNumber(errors, c.h ?? 135, `${path}.h`, 1, stage.height * 2);
  if (c.rotation !== undefined) checkNumber(errors, c.rotation, `${path}.rotation`, -Math.PI * 2, Math.PI * 2);
  if (c.scale !== undefined) checkNumber(errors, c.scale, `${path}.scale`, .01, 8);
  if (c.opacity !== undefined) checkNumber(errors, c.opacity, `${path}.opacity`, 0, 1);
  if (c.start !== undefined) checkNumber(errors, c.start, `${path}.start`, 0, duration);
  if (c.end !== undefined) {
    checkNumber(errors, c.end, `${path}.end`, 0, duration);
    if (isNum(c.start) && isNum(c.end) && c.end <= c.start) {
      add(errors, `${path}.end`, "必须大于 start");
    }
  }
  checkKeyframes(errors, c.keyframes, `${path}.keyframes`, duration);
}

function checkBeam(errors, c, path, stage, duration) {  checkNumber(errors, c.x, `${path}.x`, -400, stage.width + 400);
  checkNumber(errors, c.y, `${path}.y`, -400, stage.height + 400);
  checkNumber(errors, c.rotation ?? 0, `${path}.rotation`, -Math.PI * 2, Math.PI * 2);
  checkNumber(errors, c.scale ?? 1, `${path}.scale`, .1, 4);
  checkNumber(errors, c.start, `${path}.start`, 0, duration);
  checkNumber(errors, c.enterDuration ?? .45, `${path}.enterDuration`, 0, 2);
  checkNumber(errors, c.warningDuration ?? .45, `${path}.warningDuration`, 0, 2);
  checkNumber(errors, c.chargeDuration ?? .65, `${path}.chargeDuration`, 0, 3);
  checkNumber(errors, c.fireDuration ?? .5, `${path}.fireDuration`, .05, 5);
  checkNumber(errors, c.fadeDuration ?? .35, `${path}.fadeDuration`, 0, 2);
  checkNumber(errors, c.beamWidth ?? 34, `${path}.beamWidth`, 4, 200);
  checkNumber(errors, c.beamLength ?? 900, `${path}.beamLength`, 20, 2000);
  checkColor(errors, c.color, `${path}.color`, { optional: true });
  if (c.damage !== undefined) checkNumber(errors, c.damage, `${path}.damage`, 0, 99, { integer: true });
  if (c.blockable !== undefined && !isBool(c.blockable)) add(errors, `${path}.blockable`, "必须是布尔值");
  if (c.aim !== undefined && c.aim !== "soul") add(errors, `${path}.aim`, '目前只支持 "soul"');
  if (c.opacity !== undefined) checkNumber(errors, c.opacity, `${path}.opacity`, 0, 1);
  checkKeyframes(errors, c.keyframes, `${path}.keyframes`, duration);
}

function checkEvent(errors, e, path, stage, duration) {
  checkNumber(errors, e.t, `${path}.t`, 0, duration);
  if (!EVENT_TYPES.includes(e.type)) {
    add(errors, `${path}.type`, `未知全局事件类型：${e.type}`);
    return;
  }
  if (e.sfx !== undefined && !SFX_IDS.includes(e.sfx)) {
    add(errors, `${path}.sfx`, `必须是合成音效 ID：${SFX_IDS.join(" / ")}`);
  }
  if (e.type === "shake") {
    checkNumber(errors, e.duration ?? .25, `${path}.duration`, .01, 5);
    checkNumber(errors, e.intensity ?? 6, `${path}.intensity`, 0, 40);
  } else if (e.type === "flash") {
    checkNumber(errors, e.duration ?? .18, `${path}.duration`, .01, 3);
    checkNumber(errors, e.alpha ?? .5, `${path}.alpha`, 0, 1);
    checkColor(errors, e.color, `${path}.color`, { optional: true });
  } else if (e.type === "background") {
    if (e.color === undefined && !e.image && e.gradient === undefined) {
      add(errors, path, "background 至少需要 color、image 或 gradient 之一");
    }
    checkColor(errors, e.color, `${path}.color`, { optional: true });
    checkAssetUrl(errors, e.image, `${path}.image`);
    checkGradient(errors, e.gradient, `${path}.gradient`);
  } else if (e.type === "zoom") {
    checkNumber(errors, e.duration ?? .3, `${path}.duration`, .01, 5);
    checkNumber(errors, e.scale ?? 1.08, `${path}.scale`, .2, 4);
  } else if (e.type === "hue") {
    checkNumber(errors, e.duration ?? .35, `${path}.duration`, .01, 5);
    checkNumber(errors, e.degrees ?? 40, `${path}.degrees`, -360, 360);
  } else if (e.type === "particles") {
    checkNumber(errors, e.x, `${path}.x`, -400, stage.width + 400);
    checkNumber(errors, e.y, `${path}.y`, -400, stage.height + 400);
    checkNumber(errors, e.count ?? 18, `${path}.count`, 1, 120, { integer: true });
    checkColor(errors, e.color, `${path}.color`, { optional: true });
  } else if (e.type === "vignette") {
    checkNumber(errors, e.duration ?? .4, `${path}.duration`, .01, 5);
    checkNumber(errors, e.intensity ?? .5, `${path}.intensity`, 0, 1);
  } else if (e.type === "sound") {
    if (!e.src && !e.sfx) add(errors, path, "sound 事件需要 src（上传音频）或 sfx（合成音效 ID）");
    checkAssetUrl(errors, e.src, `${path}.src`);
    checkNumber(errors, e.volume ?? .8, `${path}.volume`, 0, 1);
  }
}

/**
 * 校验一份谱面。返回 { ok, errors, warnings }，不修改输入。
 * 错误路径尽量精确到 components[3].keyframes[2].t，方便编辑器直接定位。
 */
export function validateChart(raw, options = {}) {
  const errors = [];
  const warnings = [];
  const stage = { width: 960, height: 600 };
  const duration = isObj(raw) && isObj(raw.meta) && isNum(raw.meta.duration) ? raw.meta.duration : 900;

  if (!isObj(raw)) {
    return { ok: false, errors: [{ path: "$", message: "谱面必须是 JSON 对象" }], warnings };
  }
  if (raw.schema !== SCHEMA_NAME) {
    add(errors, "schema", `必须是 "${SCHEMA_NAME}"`);
  }
  if (raw.version !== SCHEMA_VERSION) {
    add(errors, "version", `当前只支持版本 ${SCHEMA_VERSION}`);
  }

  if (!isObj(raw.meta)) {
    add(errors, "meta", "缺少元信息对象");
  } else {
    const m = raw.meta;
    if (!isStr(m.id) || !ID.test(m.id)) add(errors, "meta.id", "必须是 1~64 位小写字母/数字/-/_");
    if (!isStr(m.title)) add(errors, "meta.title", "不能为空");
    if (!isStr(m.artist)) add(errors, "meta.artist", "不能为空");
    checkNumber(errors, m.bpm, "meta.bpm", 20, 400);
    checkNumber(errors, m.duration, "meta.duration", 1, 900);
    checkNumber(errors, m.offset, "meta.offset", -30, 30);
    checkNumber(errors, m.difficulty, "meta.difficulty", 1, 10, { integer: true });
    if (m.description !== undefined && typeof m.description !== "string") {
      add(errors, "meta.description", "必须是字符串");
    }
    if (m.previewStart !== undefined) {
      const previewMax = isNum(m.duration) ? Math.min(m.duration, 900) : 900;
      checkNumber(errors, m.previewStart, "meta.previewStart", 0, previewMax);
    }
    if (!isObj(m.audio)) {
      add(errors, "meta.audio", "缺少音频引用");
    } else {
      if (m.audio.kind === "synth") {
        if (!isStr(m.audio.id)) add(errors, "meta.audio.id", "合成曲需要 id");
        if (m.audio.style !== undefined && typeof m.audio.style !== "string") {
          add(errors, "meta.audio.style", "必须是风格名字符串（neon / drive / storm）");
        }
      } else if (m.audio.kind === "url") {
        if (!isStr(m.audio.src)) add(errors, "meta.audio.src", "需要音频地址");
        else if (/^data:/i.test(m.audio.src)) add(errors, "meta.audio.src", "不要把音频转成 data URL，请上传后引用 URL");
        if (!isStr(m.audio.license)) warnings.push({
          path: "meta.audio.license",
          message: "建议填写素材授权说明（例如 CC0 / 本人原创）"
        });
      } else {
        add(errors, "meta.audio.kind", '必须是 "synth" 或 "url"');
      }
    }
  }

  if (!isObj(raw.stage)) {
    add(errors, "stage", "缺少舞台对象");
  } else {
    if (checkNumber(errors, raw.stage.width, "stage.width", 320, 1920)) stage.width = raw.stage.width;
    if (checkNumber(errors, raw.stage.height, "stage.height", 240, 1080)) stage.height = raw.stage.height;
    checkColor(errors, raw.stage.background, "stage.background", { optional: true });
    checkAssetUrl(errors, raw.stage.backgroundImage, "stage.backgroundImage");
    checkGradient(errors, raw.stage.backgroundGradient, "stage.backgroundGradient");
  }

  const seenIds = new Set();
  let soulCount = 0;
  let frameCount = 0;
  let soulDef = null;
  let frameDef = null;

  if (!Array.isArray(raw.components)) {
    add(errors, "components", "必须是数组");
  } else {
    if (raw.components.length < 1) add(errors, "components", "至少需要一个组件");
    if (raw.components.length > 2000) add(errors, "components", "组件数量不能超过 2000");
    raw.components.forEach((c, i) => {
      const p = `components[${i}]`;
      if (!isObj(c)) {
        add(errors, p, "必须是对象");
        return;
      }
      if (!isStr(c.id) || !ID.test(c.id)) add(errors, `${p}.id`, "ID 必须是 1~64 位小写字母/数字/-/_");
      else if (seenIds.has(c.id)) add(errors, `${p}.id`, `重复的组件 ID：${c.id}`);
      else seenIds.add(c.id);

      if (!COMPONENT_TYPES.includes(c.type)) {
        add(errors, `${p}.type`, `未知组件类型；当前支持 ${COMPONENT_TYPES.join(" / ")}`);
        return;
      }

      if (c.type === "soul") {
        soulCount++;
        soulDef = c;
        checkNumber(errors, c.x, `${p}.x`, 0, stage.width);
        checkNumber(errors, c.y, `${p}.y`, 0, stage.height);
        checkNumber(errors, c.hp, `${p}.hp`, 1, 999, { integer: true });
        checkNumber(errors, c.maxHp, `${p}.maxHp`, 1, 999, { integer: true });
        if (isNum(c.hp) && isNum(c.maxHp) && c.hp > c.maxHp) {
          add(errors, `${p}.hp`, "hp 不能大于 maxHp");
        }
        checkNumber(errors, c.hitRadius, `${p}.hitRadius`, 4, 80);
        checkColor(errors, c.color, `${p}.color`, { optional: true });
        checkKeyframes(errors, c.keyframes, `${p}.keyframes`, duration);
      } else if (c.type === "frame") {
        frameCount++;
        frameDef = c;
        if (c.shape !== undefined && !FRAME_SHAPES.includes(c.shape)) {
          add(errors, `${p}.shape`, `必须是 ${FRAME_SHAPES.join(" / ")} 之一`);
        }
        if (c.shape === "polygon") {
          if (!Array.isArray(c.points) || c.points.length < 3) {
            add(errors, `${p}.points`, "多边形至少需要 3 个点");
          } else {
            c.points.forEach((pt, pi) => {
              if (!isObj(pt)) add(errors, `${p}.points[${pi}]`, "必须是 {x,y}");
              else {
                checkNumber(errors, pt.x, `${p}.points[${pi}].x`, 0, 1);
                checkNumber(errors, pt.y, `${p}.points[${pi}].y`, 0, 1);
              }
            });
          }
        }
        checkNumber(errors, c.x, `${p}.x`, 0, stage.width);
        checkNumber(errors, c.y, `${p}.y`, 0, stage.height);
        checkNumber(errors, c.w, `${p}.w`, 20, stage.width);
        checkNumber(errors, c.h, `${p}.h`, 20, stage.height);
        if (isNum(c.x) && isNum(c.w) && c.x + c.w > stage.width) {
          add(errors, `${p}.w`, "frame 超出舞台右边界");
        }
        if (isNum(c.y) && isNum(c.h) && c.y + c.h > stage.height) {
          add(errors, `${p}.h`, "frame 超出舞台下边界");
        }
        checkNumber(errors, c.lineWidth, `${p}.lineWidth`, 1, 16);
        checkColor(errors, c.color, `${p}.color`, { optional: true });
        if (c.opacity !== undefined) checkNumber(errors, c.opacity, `${p}.opacity`, 0, 1);
        checkKeyframes(errors, c.keyframes, `${p}.keyframes`, duration);
      } else if (c.type === "image") {
        if (!c.src) warnings.push({ path: `${p}.src`, message: "图片地址为空，画面上只显示占位框" });
        checkImage(errors, c, p, stage, duration);
      } else if (c.type === "spear") {
        checkSpear(errors, c, p, stage, duration);
      } else if (c.type === "text") {
        checkText(errors, c, p, stage, duration);
      } else if (c.type === "beam") {
        checkBeam(errors, c, p, stage, duration);
      }
    });
  }

  if (soulCount !== 1) add(errors, "components", `必须且只能有一个 soul 组件，当前 ${soulCount} 个`);
  if (frameCount > 1) add(errors, "components", `frame 组件最多一个，当前 ${frameCount} 个`);
  if (soulDef && frameDef) {
    if (isNum(soulDef.x) && isNum(frameDef.x) && isNum(frameDef.w) &&
        (soulDef.x < frameDef.x || soulDef.x > frameDef.x + frameDef.w)) {
      add(errors, "components", "soul.x 必须在 frame 内");
    }
    if (isNum(soulDef.y) && isNum(frameDef.y) && isNum(frameDef.h) &&
        (soulDef.y < frameDef.y || soulDef.y > frameDef.y + frameDef.h)) {
      add(errors, "components", "soul.y 必须在 frame 内");
    }
  }

  if (raw.events !== undefined) {
    if (!Array.isArray(raw.events)) add(errors, "events", "必须是数组");
    else raw.events.forEach((e, i) => {
      const p = `events[${i}]`;
      if (!isObj(e)) return add(errors, p, "必须是对象");
      checkEvent(errors, e, p, stage, duration);
    });
  }

  if (raw.settings !== undefined) {
    if (!isObj(raw.settings)) add(errors, "settings", "必须是对象");
    else {
      const shield = raw.settings.shield;
      if (shield !== undefined) {
        if (!isObj(shield)) add(errors, "settings.shield", "必须是对象");
        else {
          checkNumber(errors, shield.radius, "settings.shield.radius", 10, 240);
          checkNumber(errors, shield.widthDeg, "settings.shield.widthDeg", 10, 360);
          checkNumber(errors, shield.transition, "settings.shield.transition", 0.01, 1);
        }
      }
      if (raw.settings.invincible !== undefined) {
        checkNumber(errors, raw.settings.invincible, "settings.invincible", 0, 10);
      }
    }
  }

  if (options.warnUnimplemented !== false) {
    // 目前没有需要额外提示“格式已预留但引擎未实现”的字段。
  }

  return { ok: errors.length === 0, errors, warnings };
}

export function normalizeChart(raw) {
  const v = validateChart(raw);
  if (!v.ok) {
    const err = new Error("谱面校验失败：" + v.errors.map((e) => `${e.path} ${e.message}`).join("；"));
    err.name = "ChartValidationError";
    err.errors = v.errors;
    throw err;
  }
  const chart = structuredClone(raw);
  chart.stage.background ??= "#07070b";
  chart.events ??= [];
  chart.settings ??= {};
  chart.settings.shield ??= {};
  chart.settings.shield.radius ??= 58;
  chart.settings.shield.widthDeg ??= 90;
  chart.settings.shield.transition ??= 0.09;
  chart.settings.invincible ??= 1;
  for (const e of chart.events) {
    if (e.type === "shake") {
      e.duration ??= .25;
      e.intensity ??= 6;
    } else if (e.type === "flash") {
      e.duration ??= .18;
      e.alpha ??= .5;
      e.color ??= "#ffffff";
    } else if (e.type === "zoom") {
      e.duration ??= .3;
      e.scale ??= 1.08;
    } else if (e.type === "hue") {
      e.duration ??= .35;
      e.degrees ??= 40;
    } else if (e.type === "particles") {
      e.count ??= 18;
      e.color ??= "#f5f5f5";
    } else if (e.type === "background") {
      e.color ??= "#07070b";
    } else if (e.type === "sound") {
      e.volume ??= .8;
    } else if (e.type === "vignette") {
      e.duration ??= .4;
      e.intensity ??= .5;
    }
  }
  for (const c of chart.components) {
    if (c.type === "soul") {
      c.color ??= "#5cff8a";
      c.hitRadius ??= 17;
    }
    if (c.type === "frame") {
      c.color ??= "#f5f5f5";
      c.lineWidth ??= 3;
      c.shape ??= "rect";
      c.opacity ??= 1;
      if (c.shape === "polygon" && !c.points) {
        c.points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
      }
    }
    if (c.type === "image") {
      c.src ??= "";
      c.x ??= chart.stage.width / 2;
      c.y ??= chart.stage.height / 2;
      c.w ??= 240;
      c.h ??= 135;
      c.rotation ??= 0;
      c.scale ??= 1;
      c.opacity ??= 1;
      c.start ??= 0;
      c.end ??= chart.meta.duration;
    }
    if (c.type === "spear") {
      c.color ??= c.kind === "reversal" ? "#ffd447" : "#f5f5f5";
      c.damage ??= 5;
      c.blockable ??= true;
      c.length ??= 34;
      c.aim ??= "soul";
      if (c.kind === "reversal") {
        c.triggerDistance ??= 150;
        c.pause ??= .45;
        c.turnDuration ??= .55;
        c.turnDirection ??= 1;
      }
    }
    if (c.type === "text") {
      c.text ??= "文字";
      c.x ??= chart.stage.width / 2;
      c.y ??= chart.stage.height / 2;
      c.size ??= 28;
      c.color ??= "#f5f5f5";
      c.align ??= "center";
      c.font ??= "mc";
      c.start ??= 0;
      c.end ??= chart.meta.duration;
      c.opacity ??= 1;
      c.rotation ??= 0;
      if (c.typewriter !== undefined) {
        c.typewriter.enabled ??= true;
        c.typewriter.charsPerSecond ??= 24;
        c.typewriter.punctuationPause ??= .18;
        c.typewriter.sound ??= false;
      }
    }
    if (c.type === "beam") {
      c.rotation ??= 0;
      c.scale ??= 1;
      c.enterDuration ??= .45;
      c.warningDuration ??= .45;
      c.chargeDuration ??= .65;
      c.fireDuration ??= .5;
      c.fadeDuration ??= .35;
      c.beamWidth ??= 34;
      c.beamLength ??= 900;
      c.color ??= "#8fffe1";
      c.damage ??= 8;
      c.blockable ??= true;
      c.aim ??= "soul";
      c.opacity ??= 1;
    }
  }
  return chart;
}

export function parseChart(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    const err = new Error("谱面不是合法 JSON：" + e.message);
    err.name = "ChartParseError";
    throw err;
  }
  return normalizeChart(raw);
}
