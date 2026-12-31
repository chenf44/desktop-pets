/**
 * 一片海的模拟：居民怎么游、怎么成群、被鼠标惊到怎么办、怎么抢饵。
 * 纯逻辑：不碰窗口和画布，随机数可注入；渲染端每帧调 step(dt) 再把结果画出来。
 * 坐标是"海域坐标"：固定 560×360，原点在左上，水聚在右下角；窗口放大缩小只是整体缩放。
 * 本文件同时被 Node（测试）和渲染端（<script>）加载。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SeaCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WORLD = Object.freeze({ w: 560, h: 360 });
  const WATER_SHAPE = 3; // 水域外形的方圆程度：2 是椭圆，越大越接近矩形
  const WATER_SOLID = 0.66; // 离角落这么近以内水是实的
  const SWIM_LIMIT = 0.76; // 居民活动范围：再往外水就淡了
  const STARTLE_SPEED = 900; // 鼠标快过这个速度（海域像素/秒）才吓得到鱼
  const STILL_SPEED = 60; // 慢过这个速度算"停着"
  const CURIOUS_AFTER = 1.1; // 鼠标停这么久后，好奇的居民才凑过来
  const BRAVE_SECONDS = 5; // 受惊平复后这段时间不会再被吓到，免得一直炸
  const FOOD_SINK = 24; // 饵下沉速度
  const FOOD_REST_SECONDS = 22; // 沉到沙上后保留多久
  const FULL_SECONDS = 4; // 吃到一粒后这么久不再抢，留给同伴
  const EMOTE_SECONDS = 1.4;
  /** 亲密度每升一级需要的累计互动次数（摸一下、喂到一粒各算一次）。 */
  const BOND_STEPS = Object.freeze([1, 4, 10, 20, 40]);
  const BOND_NAMES = Object.freeze(['刚认识', '有点眼熟', '熟悉了', '很亲近', '形影不离', '最好的朋友']);

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const smooth = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  /** 到右下角的归一化距离：0 在角上，1 在水域最外沿。 */
  function waterDepth(x, y) {
    const dx = Math.max(0, WORLD.w - x) / (WORLD.w * 1.02);
    const dy = Math.max(0, WORLD.h - y) / (WORLD.h * 1.02);
    return Math.pow(Math.pow(dx, WATER_SHAPE) + Math.pow(dy, WATER_SHAPE), 1 / WATER_SHAPE);
  }

  /** 水的不透明度：角落里是实的，向左上方渐渐化开。 */
  function waterAlpha(x, y) {
    return 1 - smooth(WATER_SOLID, 1, waterDepth(x, y));
  }

  /** 沙地表面的高度（与布景图里的沙丘大致对应），居民不会游到它下面。 */
  function floorY(x) {
    const u = x / WORLD.w;
    return WORLD.h * (1 - 0.215 - 0.1 * Math.exp(-Math.pow((u - 0.84) / 0.22, 2)));
  }

  /** 亲密度等级：0~5。 */
  function bondLevel(points) {
    let level = 0;
    while (level < BOND_STEPS.length && points >= BOND_STEPS[level]) level += 1;
    return level;
  }

  /** 把生物包里的性格参数整理成模拟用的数值。 */
  function temperOf(species) {
    return {
      speed: species.speed,
      dash: species.dash,
      agility: 1.2 + 1.6 * (1 - species.size / 260),
      shy: species.shy,
      curious: species.curious,
      puffs: species.whenScared === 'puff',
    };
  }

  class Sea {
    /**
     * @param speciesList 生物种类（seapack 整理后的形状）
     * @param rng 返回 [0,1) 的随机函数
     * @param bonds 存档里每只居民的亲密度：{ 居民 id: 累计互动次数 }
     */
    constructor(speciesList, rng = Math.random, bonds = {}) {
      this.rng = rng;
      this.savedBonds = bonds && typeof bonds === 'object' ? bonds : {};
      this.time = 0;
      this.creatures = [];
      this.schools = new Map();
      this.food = [];
      /** 给渲染端的一次性事件（冒泡、爱心等），渲染端取走后清空。 */
      this.events = [];
      this.cursor = { inside: false, x: 0, y: 0, speed: 0, still: 0, lastT: 0, idle: 0 };
      this.stats = { fed: 0, petted: 0 };
      this.nextFoodId = 1;
      for (const species of speciesList) {
        if (species.school && species.count > 1) this.schools.set(species.id, { target: this.randomSpot(species.size, null, species.home), timer: 0 });
        for (let i = 0; i < species.count; i += 1) this.spawn(species, i);
      }
    }

    rand(min, max) {
      return min + (max - min) * this.rng();
    }

    /**
     * 活动范围内随机一点；near 给了就优先选水平方向离它有段距离的，游起来像在巡游。
     * home 给了（恋家的种类，比如守着海葵的小丑鱼）就大多选在家附近，偶尔才出趟远门。
     */
    randomSpot(size, near = null, home = null) {
      const margin = size * 0.35;
      const fits = (x, y) => y <= floorY(x) - margin - 6 && y >= margin + 10 && x <= WORLD.w - margin - 6 && waterDepth(x, y) <= SWIM_LIMIT - 0.06;
      if (home && this.rng() < 0.85) {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const x = home.x + this.rand(-home.range, home.range);
          const y = home.y + this.rand(-home.range * 0.6, home.range * 0.4);
          if (fits(x, y)) return { x, y };
        }
      }
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const x = this.rand(WORLD.w * 0.1, WORLD.w - margin - 6);
        const y = near ? clamp(near.y + this.rand(-80, 80), 30, WORLD.h) : this.rand(30, WORLD.h);
        if (!fits(x, y)) continue;
        if (near && Math.abs(x - near.x) < 70 && attempt < 20) continue;
        return { x, y };
      }
      return { x: WORLD.w * 0.68, y: WORLD.h * 0.5 };
    }

    /** 新居民的出生点：成群的挨着鱼群，其余的尽量离已有居民远一点，开场不会挤成一团。 */
    spawnSpot(species) {
      const school = this.schools.get(species.id);
      if (school) return { x: school.target.x + this.rand(-30, 30), y: school.target.y + this.rand(-20, 20) };
      let best = null;
      let bestRoom = -1;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const spot = this.randomSpot(species.size, null, species.home);
        const room = this.creatures.reduce((min, other) => Math.min(min, Math.hypot(other.x - spot.x, other.y - spot.y)), Infinity);
        if (room > bestRoom) {
          best = spot;
          bestRoom = room;
        }
      }
      return best;
    }

    spawn(species, index) {
      const spot = this.spawnSpot(species);
      const id = `${species.id}-${index}`;
      const creature = {
        id,
        label: species.count > 1 ? `${species.name} ${index + 1} 号` : species.name,
        bond: Number.isFinite(this.savedBonds[id]) ? Math.max(0, Math.floor(this.savedBonds[id])) : 0,
        species,
        temper: temperOf(species),
        size: species.size,
        x: spot.x,
        y: spot.y,
        vx: 0,
        vy: 0,
        facing: this.rng() < 0.5 ? 1 : -1,
        flipFrom: 1,
        flip: 1, // 转身动画进度，1 = 已转完
        turnHold: 0,
        depth: this.rng(),
        depthGoal: this.rng(),
        phase: this.rng(),
        mood: 'calm', // calm / startled / curious / feeding
        nervous: 0,
        brave: 0,
        puff: 0,
        happy: 0,
        full: 0,
        scare: { x: 0, y: 0 },
        target: this.randomSpot(species.size, spot, species.home),
        pause: this.rand(0, 2),
        offset: { x: this.rand(-34, 34), y: this.rand(-24, 24) }, // 在鱼群里的站位
        emote: null,
        emoteCooldown: 0,
      };
      creature.flipFrom = creature.facing;
      this.creatures.push(creature);
      return creature;
    }

    /** 渲染端上报鼠标位置（海域坐标；now 为真实时钟的毫秒，只用来算鼠标速度）；离开窗口时传 null。 */
    setCursor(point, now) {
      const cursor = this.cursor;
      if (!point) {
        cursor.inside = false;
        cursor.speed = 0;
        cursor.still = 0;
        return;
      }
      if (cursor.inside) {
        const dt = Math.max((now - cursor.lastT) / 1000, 0.004);
        const speed = Math.hypot(point.x - cursor.x, point.y - cursor.y) / dt;
        cursor.speed = cursor.speed * 0.5 + speed * 0.5; // 平滑一下，单次抖动不算数
      } else {
        cursor.speed = 0;
        cursor.still = 0;
      }
      cursor.inside = true;
      cursor.idle = 0;
      cursor.x = point.x;
      cursor.y = point.y;
      cursor.lastT = now;
    }

    say(creature, kind) {
      if (creature.emoteCooldown > 0 && kind !== 'heart') return;
      creature.emote = { kind, age: 0 };
      creature.emoteCooldown = 6;
    }

    startle(creature, from, spread = true) {
      if (creature.brave > 0 || creature.nervous > 0.6) return;
      creature.nervous = 1;
      creature.scare = { x: from.x, y: from.y };
      creature.pause = 0;
      const away = this.escapeDir(creature);
      const kick = creature.temper.puffs ? creature.temper.speed * 1.5 : creature.temper.dash;
      creature.vx = away.x * kick;
      creature.vy = away.y * kick * 0.6;
      this.say(creature, 'alarm');
      this.events.push({ type: 'bubbles', x: creature.x, y: creature.y, count: creature.temper.puffs ? 7 : 4 });
      // 鱼群里一条受惊，附近的同伴跟着炸开
      if (spread && creature.species.school) {
        for (const mate of this.creatures) {
          if (mate !== creature && mate.species === creature.species && Math.hypot(mate.x - creature.x, mate.y - creature.y) < 150) {
            this.startle(mate, from, false);
          }
        }
      }
    }

    /** 逃的方向：背离吓到它的地方；那边是墙、沙地或水域边缘时，改成贴着边溜走。 */
    escapeDir(creature) {
      const dx = creature.x - creature.scare.x;
      const dy = creature.y - creature.scare.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ax = dx / dist;
      const ay = dy / dist;
      const margin = creature.size * 0.3;
      const ahead = (ux, uy) => ({ x: creature.x + ux * 70, y: creature.y + uy * 70 });
      const open = (ux, uy) => {
        const p = ahead(ux, uy);
        return p.x < WORLD.w - margin && p.y > margin + 8 && p.y < floorY(p.x) - margin && waterDepth(p.x, p.y) < SWIM_LIMIT;
      };
      if (open(ax, ay)) return { x: ax, y: ay };
      const sideways = [
        { x: -ay, y: ax },
        { x: ay, y: -ax },
      ].filter((dir) => open(dir.x, dir.y));
      if (sideways.length === 0) return { x: ax * 0.25, y: ay * 0.25 }; // 被堵在角落：缩着不动
      const farther = (dir) => Math.hypot(ahead(dir.x, dir.y).x - creature.scare.x, ahead(dir.x, dir.y).y - creature.scare.y);
      return sideways.sort((a, b) => farther(b) - farther(a))[0];
    }

    /** 投饵：在 x 附近落下几粒。返回落下的粒数。 */
    dropFood(x, count = 3) {
      let dropped = 0;
      for (let i = 0; i < count; i += 1) {
        const fx = clamp(x + this.rand(-26, 26), WORLD.w * 0.38, WORLD.w - 24); // 再往左水就淡了，居民过不去
        let fy = 12;
        while (waterDepth(fx, fy) > SWIM_LIMIT - 0.04 && fy < WORLD.h * 0.6) fy += 6; // 从水够实的地方开始落，居民够得着
        this.food.push({ id: this.nextFoodId, x: fx, y: fy - this.rand(0, 14), sway: this.rand(0, 6.28), rest: 0 });
        this.nextFoodId += 1;
        dropped += 1;
      }
      this.events.push({ type: 'plop', x, y: 20 });
      return dropped;
    }

    /** 点到一只居民：它会高兴地扭一下。 */
    poke(id) {
      const creature = this.creatures.find((item) => item.id === id);
      if (!creature) return null;
      creature.happy = 1.5;
      creature.nervous = 0;
      creature.brave = BRAVE_SECONDS;
      creature.bond += 1;
      this.stats.petted += 1;
      creature.emote = { kind: 'heart', age: 0 };
      this.events.push({ type: 'hearts', x: creature.x, y: creature.y - creature.size * 0.3, count: 3 });
      return creature;
    }

    /** 鼠标位置下最靠前的居民。 */
    hitTest(x, y) {
      let best = null;
      for (const creature of this.creatures) {
        const reach = creature.size * (0.86 + 0.22 * creature.depth) * (0.3 + 0.12 * creature.puff);
        if (Math.hypot(x - creature.x, y - creature.y) <= reach && (!best || creature.depth > best.depth)) best = creature;
      }
      return best;
    }

    nearestFood(creature) {
      let best = null;
      let bestDist = 460;
      for (const pellet of this.food) {
        const dist = Math.hypot(pellet.x - creature.x, pellet.y - creature.y);
        if (dist < bestDist) {
          best = pellet;
          bestDist = dist;
        }
      }
      return best;
    }

    stepFood(dt) {
      for (const pellet of this.food) {
        const ground = floorY(pellet.x) - 3;
        if (pellet.y < ground) {
          pellet.y = Math.min(pellet.y + FOOD_SINK * dt, ground);
          pellet.x += Math.sin(this.time * 2 + pellet.sway) * 6 * dt;
        } else {
          pellet.rest += dt;
        }
      }
      this.food = this.food.filter((pellet) => pellet.rest < FOOD_REST_SECONDS);
    }

    stepSchools(dt) {
      for (const [id, school] of this.schools) {
        school.timer -= dt;
        const members = this.creatures.filter((creature) => creature.species.id === id);
        if (members.length === 0) continue;
        const cx = members.reduce((sum, creature) => sum + creature.x, 0) / members.length;
        const cy = members.reduce((sum, creature) => sum + creature.y, 0) / members.length;
        if (school.timer <= 0 || Math.hypot(school.target.x - cx, school.target.y - cy) < 26) {
          school.target = this.randomSpot(members[0].size + 60, { x: cx, y: cy }, members[0].species.home);
          school.timer = this.rand(5, 11);
        }
      }
    }

    /** 这一帧它想往哪游、游多快。返回期望速度。 */
    desire(creature, dt) {
      const temper = creature.temper;
      const cursor = this.cursor;
      const seek = (tx, ty, speed, slowRadius) => {
        const dx = tx - creature.x;
        const dy = ty - creature.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 0.5) return { vx: 0, vy: 0, dist };
        const pace = speed * clamp(dist / slowRadius, 0.12, 1);
        return { vx: (dx / dist) * pace, vy: (dy / dist) * pace, dist };
      };

      if (creature.nervous > 0.3) {
        creature.mood = 'startled';
        const away = this.escapeDir(creature);
        // 河豚鼓成球就游不快了，只能慢慢漂开；别的鱼是窜出去
        const pace = temper.puffs ? temper.speed * 0.7 : temper.speed + (temper.dash - temper.speed) * creature.nervous;
        return { vx: away.x * pace, vy: away.y * pace * 0.6 };
      }

      const pellet = creature.full > 0 ? null : this.nearestFood(creature);
      if (pellet) {
        creature.mood = 'feeding';
        const mouthX = creature.x + creature.facing * creature.size * 0.3;
        if (Math.hypot(pellet.x - mouthX, pellet.y - creature.y) < creature.size * 0.2 + 7) {
          this.food = this.food.filter((item) => item !== pellet);
          creature.full = FULL_SECONDS;
          creature.happy = Math.max(creature.happy, 1.1);
          creature.bond += 1;
          this.stats.fed += 1;
          this.events.push({ type: 'eat', x: pellet.x, y: pellet.y });
          if (this.rng() < 0.6) creature.emote = { kind: 'heart', age: 0 };
        }
        return seek(pellet.x - creature.facing * creature.size * 0.25, pellet.y, temper.speed * 2.1, 40);
      }

      if (cursor.inside && cursor.still > CURIOUS_AFTER && temper.curious > 0.3) {
        const dist = Math.hypot(cursor.x - creature.x, cursor.y - creature.y);
        if (dist < 110 + 230 * temper.curious && waterDepth(cursor.x, cursor.y) < SWIM_LIMIT + 0.1) {
          if (creature.mood !== 'curious') this.say(creature, 'wonder');
          creature.mood = 'curious';
          // 停在鼠标旁边、脸朝着它的位置
          const side = creature.x < cursor.x ? -1 : 1;
          const gap = creature.size * 0.42 + 16;
          return seek(cursor.x + side * gap, cursor.y + 4, temper.speed * 1.5, 70);
        }
      }

      creature.mood = 'calm';
      const school = creature.species.school ? this.schools.get(creature.species.id) : null;
      if (school) {
        return seek(school.target.x + creature.offset.x, school.target.y + creature.offset.y, temper.speed, 46);
      }
      if (creature.pause > 0) {
        creature.pause -= dt;
        return { vx: creature.facing * 3, vy: 0 }; // 悬停时也微微前漂，不会像被钉住
      }
      const want = seek(creature.target.x, creature.target.y, temper.speed, 60);
      if (want.dist < 16) {
        creature.target = this.randomSpot(creature.size, creature, creature.species.home);
        creature.pause = this.rand(0.4, 2.6);
      }
      return want;
    }

    /** 把它留在水里：靠近水域边缘、沙地、窗口边时往回推。返回附加速度。 */
    contain(creature) {
      const margin = creature.size * (0.3 + 0.12 * creature.puff);
      let px = 0;
      let py = 0;
      const depth = waterDepth(creature.x, creature.y);
      if (depth > SWIM_LIMIT) {
        const over = (depth - SWIM_LIMIT) * 900;
        const dx = WORLD.w * 0.7 - creature.x;
        const dy = WORLD.h * 0.52 - creature.y;
        const dist = Math.hypot(dx, dy) || 1;
        px += (dx / dist) * over;
        py += (dy / dist) * over;
      }
      const ground = floorY(creature.x) - margin;
      if (creature.y > ground) py -= (creature.y - ground) * 9;
      if (creature.y < margin + 8) py += (margin + 8 - creature.y) * 9;
      const wall = WORLD.w - margin - 4;
      if (creature.x > wall) px -= (creature.x - wall) * 9;
      return { px, py };
    }

    /** 推进 dt 秒。 */
    step(dt) {
      const step = Math.min(dt, 0.05);
      if (!(step > 0)) return;
      this.time += step;
      const cursor = this.cursor;
      if (cursor.inside) {
        cursor.idle += step;
        if (cursor.idle > 0.12) cursor.speed *= Math.pow(0.02, step); // 一阵子没有新的移动上报 = 停住了
        cursor.still = cursor.speed < STILL_SPEED ? cursor.still + step : 0;
      }
      this.stepFood(step);
      this.stepSchools(step);

      for (const creature of this.creatures) {
        const temper = creature.temper;
        // 鼠标猛地冲到跟前：受惊。越胆小的范围越大
        if (cursor.inside && cursor.speed > STARTLE_SPEED) {
          const reach = 46 + 100 * temper.shy + creature.size * 0.3;
          if (Math.hypot(cursor.x - creature.x, cursor.y - creature.y) < reach) this.startle(creature, cursor);
        }
        const wasNervous = creature.nervous > 0;
        creature.nervous = Math.max(0, creature.nervous - step / (2 + 3 * temper.shy));
        if (wasNervous && creature.nervous === 0) creature.brave = BRAVE_SECONDS;
        creature.brave = Math.max(0, creature.brave - step);
        creature.full = Math.max(0, creature.full - step);
        creature.happy = Math.max(0, creature.happy - step);
        creature.emoteCooldown = Math.max(0, creature.emoteCooldown - step);
        if (creature.emote) {
          creature.emote.age += step;
          if (creature.emote.age > EMOTE_SECONDS) creature.emote = null;
        }
        if (temper.puffs) {
          const goal = creature.nervous > 0.18 ? 1 : 0;
          creature.puff = clamp(creature.puff + (goal - creature.puff) * Math.min(1, step * (goal ? 14 : 2.2)), 0, 1);
        }

        const want = this.desire(creature, step);
        let wantX = want.vx;
        let wantY = want.vy;
        // 别叠在一起：离得太近就互相让开一点
        for (const other of this.creatures) {
          if (other === creature) continue;
          const dx = creature.x - other.x;
          const dy = creature.y - other.y;
          const dist = Math.hypot(dx, dy) || 1;
          const room = (creature.size + other.size) * 0.3;
          if (dist < room) {
            const push = ((room - dist) / room) * 40;
            wantX += (dx / dist) * push;
            wantY += (dy / dist) * push;
          }
        }
        const keep = this.contain(creature);
        wantX += keep.px;
        wantY += keep.py;

        const turn = Math.min(1, temper.agility * (creature.nervous > 0.3 ? 2.2 : 1) * step);
        creature.vx += (wantX - creature.vx) * turn;
        creature.vy += (wantY - creature.vy) * turn;
        const limit = temper.dash * 1.2;
        const speed = Math.hypot(creature.vx, creature.vy);
        if (speed > limit) {
          creature.vx *= limit / speed;
          creature.vy *= limit / speed;
        }
        creature.x += creature.vx * step;
        creature.y += creature.vy * step;
        // 推力拦不住窜得很快的鱼：最后再硬拦一道，绝不游出窗口或钻进沙里
        const edge = creature.size * 0.2;
        if (creature.x > WORLD.w - edge) {
          creature.x = WORLD.w - edge;
          creature.vx = Math.min(creature.vx, 0);
        }
        const lowest = floorY(creature.x) - edge;
        if (creature.y > lowest) {
          creature.y = lowest;
          creature.vy = Math.min(creature.vy, 0);
        }
        if (creature.y < edge + 4) {
          creature.y = edge + 4;
          creature.vy = Math.max(creature.vy, 0);
        }

        // 朝向跟着水平速度走；方向变了要稳住一小会儿才转身，避免来回抖
        let heading = Math.abs(creature.vx) > 5 ? Math.sign(creature.vx) : creature.facing;
        if (creature.mood === 'curious' && Math.abs(creature.vx) < 12) heading = cursor.x >= creature.x ? 1 : -1; // 凑近后脸朝鼠标
        if (heading !== creature.facing) {
          creature.turnHold += step;
          if (creature.turnHold > 0.16) {
            creature.flipFrom = creature.facing;
            creature.facing = heading;
            creature.flip = 0;
            creature.turnHold = 0;
          }
        } else {
          creature.turnHold = 0;
        }
        creature.flip = Math.min(1, creature.flip + step / 0.26);

        // 远近慢慢变化，用来决定谁挡住谁
        if (Math.abs(creature.depthGoal - creature.depth) < 0.02) creature.depthGoal = this.rng();
        creature.depth += Math.sign(creature.depthGoal - creature.depth) * step * 0.05;

        // 尾巴拍得快慢跟着游速走
        const pace = clamp(Math.hypot(creature.vx, creature.vy) / Math.max(temper.speed, 1), 0, 3);
        creature.phase = (creature.phase + step * (creature.species.fps / creature.species.frames) * (0.55 + 0.75 * pace)) % 1;
      }
    }

    /** 每只居民现在的亲密度，用于存档。 */
    bonds() {
      const out = {};
      for (const creature of this.creatures) out[creature.id] = creature.bond;
      return out;
    }

    /** 一句话说它现在在干什么（给居民卡片用）。 */
    describe(creature) {
      if (creature.nervous > 0.3) return creature.temper.puffs ? '吓得鼓成了球' : '被吓到了，让它缓一缓';
      if (creature.happy > 0) return '很开心';
      if (creature.mood === 'feeding') return '在找吃的';
      if (creature.mood === 'curious') return '在盯着你的鼠标看';
      if (creature.full > 0) return '刚吃饱';
      if (creature.species.school) return '跟着同伴巡游';
      return creature.pause > 0 ? '在发呆' : '在巡游';
    }

    /** 取走积攒的一次性事件。 */
    drainEvents() {
      const events = this.events;
      this.events = [];
      return events;
    }
  }

  return { WORLD, WATER_SOLID, SWIM_LIMIT, STARTLE_SPEED, BOND_NAMES, waterDepth, waterAlpha, floorY, bondLevel, Sea };
});
