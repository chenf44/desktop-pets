/**
 * 动画调度：决定"现在播哪段、播完接哪段"。
 * 纯状态机：不碰窗口和视频，随机数可注入，便于测试。
 * 调度规则对照 dsh-pet（MIT，PC2005-cloud/dsh-pet）的动画链：
 *   - 自播链按权重在"待机 / 随机小动作"之间掷骰，不连抽同一段；
 *   - 点击、拖拽、撞击是打断，播完回到自播链；
 *   - 拖拽期间不推进自播链；
 *   - 睡觉是三段接力：入睡（一次）→ 循环 → 醒来（一次）。
 */
'use strict';

/** 从池里等概率抽一个，尽量避开刚播过的那个。 */
function pick(pool, avoid, rng) {
  if (!pool || pool.length === 0) return null;
  const candidates = pool.length > 1 ? pool.filter((name) => name !== avoid) : pool;
  return candidates[Math.floor(rng() * candidates.length) % candidates.length];
}

/** 按权重抽一项；权重全为 0 时返回 null。 */
function pickWeighted(items, rng) {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  if (!(total > 0)) return null;
  let roll = rng() * total;
  for (const item of items) {
    roll -= Math.max(0, item.weight);
    if (roll < 0) return item;
  }
  return items[items.length - 1];
}

class PetBrain {
  /**
   * @param animations 动画池 {idle, clicks, drag, impacts, categories, sleep, idleWeight}
   * @param rng 返回 [0,1) 的随机函数
   */
  constructor(animations, rng = Math.random) {
    this.a = animations;
    this.rng = rng;
    /** idle = 自播链；click / impact / manual = 一次性打断；drag；sleep-start / sleep-loop / sleep-end */
    this.mode = 'idle';
    this.current = null;
    this.sleepSet = null;
  }

  get asleep() {
    return this.mode === 'sleep-start' || this.mode === 'sleep-loop';
  }

  get canSleep() {
    return Array.isArray(this.a.sleep) && this.a.sleep.length > 0;
  }

  /** 生成一条播放指令并记下当前动画。 */
  cue(anim, loop, mode) {
    this.mode = mode;
    this.current = anim;
    return { anim, loop };
  }

  /** 自播链掷骰：待机，或某个分类里的一个随机动作。 */
  rollIdleChain() {
    const options = [{ kind: 'idle', weight: this.a.idleWeight }];
    for (const category of this.a.categories) {
      if (category.actions.length > 0) options.push({ kind: 'category', weight: category.weight, category });
    }
    const chosen = pickWeighted(options, this.rng);
    if (chosen && chosen.kind === 'category') {
      return this.cue(pick(chosen.category.actions, this.current, this.rng), false, 'idle');
    }
    return this.cue(pick(this.a.idle, this.current, this.rng), false, 'idle');
  }

  /** 启动时的第一段：先播待机。 */
  start() {
    return this.cue(pick(this.a.idle, null, this.rng), false, 'idle');
  }

  /** 当前这段播完了；返回下一条指令，或 null 表示什么都不做。 */
  onEnded() {
    switch (this.mode) {
      case 'drag':
      case 'sleep-loop':
        return null; // 循环段不靠"播完"推进
      case 'sleep-start':
        return this.cue(pick(this.sleepSet.loop, null, this.rng), true, 'sleep-loop');
      default:
        this.sleepSet = null;
        return this.rollIdleChain();
    }
  }

  /** 点了一下宠物。睡着时点击 = 叫醒。 */
  onClick() {
    if (this.mode === 'drag') return null;
    if (this.asleep) return this.wake();
    if (this.mode === 'sleep-end') return null; // 正在起身，不打断
    const anim = pick(this.a.clicks, this.current, this.rng);
    return anim ? this.cue(anim, false, 'click') : null;
  }

  /** 被抓起来：循环播放悬空姿势；没有拖拽动画就保持当前画面。 */
  onDragStart() {
    this.sleepSet = null;
    const anim = pick(this.a.drag, null, this.rng);
    if (!anim) {
      this.mode = 'drag';
      return null;
    }
    return this.cue(anim, true, 'drag');
  }

  /** 松手且已停稳：回到自播链。 */
  onDragEnd() {
    if (this.mode !== 'drag') return null;
    return this.cue(pick(this.a.idle, null, this.rng), false, 'idle');
  }

  /** 飞行中重重撞到边：播一次撞击反应；正在播的撞击不会被新的打断。 */
  onImpact() {
    if (this.mode === 'impact') return null;
    const anim = pick(this.a.impacts, this.current, this.rng);
    return anim ? this.cue(anim, false, 'impact') : null;
  }

  /** 右键菜单点播某一段。 */
  playManual(anim) {
    this.sleepSet = null;
    return this.cue(anim, false, 'manual');
  }

  /** 去睡觉；已经睡着或没有睡觉动画时返回 null。 */
  sleep() {
    if (!this.canSleep || this.asleep || this.mode === 'drag') return null;
    this.sleepSet = this.a.sleep[Math.floor(this.rng() * this.a.sleep.length) % this.a.sleep.length];
    return this.cue(pick(this.sleepSet.start, null, this.rng), false, 'sleep-start');
  }

  /** 叫醒；没睡着时返回 null。 */
  wake() {
    if (!this.asleep || !this.sleepSet) return null;
    return this.cue(pick(this.sleepSet.end, null, this.rng), false, 'sleep-end');
  }
}

module.exports = { PetBrain, pick, pickWeighted };
