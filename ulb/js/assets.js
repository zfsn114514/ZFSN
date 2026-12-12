/**
 * assets.js — 图片预载
 * 所有素材都是原始游戏解包出来的 PNG 小图，体积只有几十 KB，一次性全部加载。
 * 加载失败会抛出带名字的错误，方便定位缺失文件。
 */

export const IMAGE_BASE = "./assets/img/";

const FILES = {
  // Sans 整身立绘（120×142，取自原版示例帧，表情差异直接画进同一张图，避免拼接出双下巴）
  sans_idle: "sans_idle.png",
  sans_blink: "sans_blink.png",
  sans_hurt: "sans_hurt.png",
  sans_glow: "sans_glow.png",
  soul: "soul.png",
  soul_hit: "soul_hit.png",
  // 龙骨炮：原版是多帧拼起来的张口动画（0 闭口 → 3 全开），不是单一贴图
  blaster_0: "blaster_0.png",
  blaster_1: "blaster_1.png",
  blaster_2: "blaster_2.png",
  blaster_3: "blaster_3.png",
  blaster: "blaster.png",
  // 小骨件：真正的骨头形状（两头带骨节、中间细杆），用来拼所有骨头/骨墙
  bone_small: "bone_small.png",
  hand: "hand.png",
  laser: "laser.png",
  bone_v: "bone_v.png",
  bone_h: "bone_h.png",
  bone_blue_v: "bone_blue_v.png",
  bone_blue_h: "bone_blue_h.png",
  bone_orange_v: "bone_orange_v.png",
  bone_orange_h: "bone_orange_h.png",
  bone_wall: "bone_wall.png",
  btn_fight: "btn_fight.png",
  btn_act: "btn_act.png",
  btn_item: "btn_item.png",
  btn_mercy: "btn_mercy.png",
  hpbar: "hpbar.png",
  dialog: "dialog.png",
  charbox: "charbox.png",
  meter: "meter.png",
  knife: "knife.png",
};

function loadOne(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败: " + url));
    img.src = url;
  });
}

/** 返回 { name: HTMLImageElement }，同时带上宽高缓存 */
export async function loadImages(onProgress) {
  const names = Object.keys(FILES);
  const out = {};
  let done = 0;
  await Promise.all(
    names.map(async (name) => {
      const img = await loadOne(IMAGE_BASE + FILES[name]);
      out[name] = img;
      done += 1;
      if (onProgress) onProgress(done / names.length);
    })
  );
  return out;
}
