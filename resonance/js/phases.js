/* 阶段管理：把 boss.json 的阶段 + attacks.json 的发射配方，编译成一条条「时间点 → 发射」的事件表。
 * 引擎每帧只需要问一句：这一帧有几条要发射、有没有换阶段。
 */

export class PhaseRunner {
  /** @param {object} boss boss.json
   *  @param {object} attacks attacks.json（已合并模组）
   *  @param {object} templates templates.json（已合并模组） */
  constructor(boss, attacks, templates) {
    this.boss = boss;
    this.attacks = attacks;
    this.templates = templates;
    this.phases = boss.phases;
    this.reset();
  }

  reset() {
    this.pi = 0;
    this.t = 0;
    this.elapsed = 0;   // 全局用时（用于胜利结算）
    this.finished = false;
    this._build();
  }

  get phase() { return this.phases[this.pi]; }
  get timeLeft() { return Math.max(0, this.phase.duration - this.t); }
  get progress() { return Math.min(1, this.t / this.phase.duration); }

  _build() {
    const phase = this.phase;
    const list = [];
    phase.attacks.forEach((ref) => {
      const id = typeof ref === "string" ? ref : ref.id;
      const atk = this.attacks[id];
      if (!atk) return; // schema 已校验，这里再兜一层
      const at = (typeof ref === "object" && ref.at != null) ? ref.at : (atk.at ?? 0);
      const rep = atk.repeat || { interval: 0, count: 1 };
      for (let k = 0; k < rep.count; k++) {
        list.push({ t: at + k * rep.interval, atk, templateId: atk.template });
      }
    });
    list.sort((a, b) => a.t - b.t);
    this.events = list;
    this.ei = 0;
  }

  /** 阶段重置到指定下标（重开时用） */
  jumpTo(i) {
    this.pi = i;
    this.t = 0;
    this._build();
  }

  /**
   * 推进时间。返回本帧要做的事。
   * @returns {{fired: object[], changed: boolean, won: boolean}}
   */
  update(dt) {
    const out = { fired: [], changed: false, won: false };
    if (this.finished) return out;

    this.t += dt;
    this.elapsed += dt;

    while (this.ei < this.events.length && this.events[this.ei].t <= this.t) {
      const ev = this.events[this.ei++];
      out.fired.push(ev);
    }

    if (this.t >= this.phase.duration) {
      if (this.pi >= this.phases.length - 1) {
        this.finished = true;
        out.won = true;
      } else {
        const carry = this.t - this.phase.duration;
        this.pi += 1;
        this.t = carry;
        this._build();
        out.changed = true;
      }
    }
    return out;
  }

  /** 供 debug 时间轴使用：当前阶段剩余事件 */
  upcoming(n = 8) {
    return this.events.slice(this.ei, this.ei + n).map((e) => ({ t: e.t, id: e.atk.id }));
  }
}
