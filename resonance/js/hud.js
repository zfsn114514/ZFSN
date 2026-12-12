/* HUD：只负责把引擎状态写到 DOM，不读游戏逻辑。 */

const $ = (id) => document.getElementById(id);

export class Hud {
  constructor() {
    this.el = {
      hud: $("hud"),
      hpBar: $("hpBar"),
      phaseLab: $("phaseLab"),
      timeLab: $("timeLab"),
      pips: $("pips"),
      btnMute: $("btnMute"),
      btnPause: $("btnPause"),
      dash: $("btnDash"),
      toast: $("toast"),
      ver: $("verLab")
    };
    this._toastTimer = 0;
  }

  mount(boss) {
    this.el.pips.innerHTML = "";
    boss.phases.forEach((p, i) => {
      const d = document.createElement("div");
      d.className = "pip";
      d.dataset.i = String(i);
      d.title = p.name;
      this.el.pips.appendChild(d);
    });
    this.el.ver.textContent = `v${boss.version || 1}`;
    this.show(false);
  }

  show(on) { this.el.hud.hidden = !on; }

  update(s) {
    const ratio = Math.max(0, s.hp / s.maxHp);
    this.el.hpBar.style.width = (ratio * 100).toFixed(1) + "%";
    this.el.hpBar.style.filter = ratio < 0.3 ? "saturate(1.4) brightness(1.15)" : "";
    this.el.phaseLab.textContent = s.phaseName || "—";
    this.el.timeLab.textContent = s.timeLeft.toFixed(1) + "s";
    const pips = this.el.pips.children;
    for (let i = 0; i < pips.length; i++) {
      pips[i].className = "pip" + (i < s.phaseIdx ? " done" : i === s.phaseIdx ? " now" : "");
    }
  }

  /** 换阶段时只更新标签与指示点，不动血条（血条由 update 按真实血量写） */
  phase(idx, name) {
    this.el.phaseLab.textContent = name || "—";
    const pips = this.el.pips.children;
    for (let i = 0; i < pips.length; i++) {
      pips[i].className = "pip" + (i < idx ? " done" : i === idx ? " now" : "");
    }
  }

  dashReady(ready) {    if (!this.el.dash) return;
    this.el.dash.classList.toggle("cd", !ready);
  }

  muteState(muted) {
    if (!this.el.btnMute) return;
    this.el.btnMute.style.color = muted ? "rgba(255,255,255,.28)" : "";
  }

  toast(msg, ms = 1800) {
    const t = this.el.toast;
    t.textContent = msg;
    t.classList.add("on");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove("on"), ms);
  }
}
