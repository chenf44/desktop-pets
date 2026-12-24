/**
 * 拖拽与抛掷物理：弹簧跟手、松手初速估算、重力飞行、撞边反弹、贴面静止。
 * 纯函数：不读时钟、不碰窗口；输入坐标与 dt，输出下一帧状态，便于测试。
 * 规则对照 dsh-pet（MIT，PC2005-cloud/dsh-pet）的 shared/physics 实现，代码为本项目重写。
 */
'use strict';

const DEFAULT_PHYSICS = Object.freeze({
  gravity: 1400, // px/s²，越大落得越快
  restitution: 0.78, // 撞边后法向速度保留比例
  friction: 2.5, // 贴着接触面滑动时的衰减率 /s
  throwPower: 1, // 跟手与甩出力度的总增益
  ceilingBounce: true, // false = 飞出屏幕顶部后靠重力落回
});

const SPRING_K = 200; // 弹簧刚度：越大跟手越紧
const SPRING_C = 30; // 阻尼：c/(2√k)≈1.06，略过阻尼，不会来回晃
const MAX_STEP_DT = 0.05; // 单步最长时间，防卡顿后一步跳太远
const SUBSTEP_PX = 8; // 一步位移超过它就拆成多步，防高速穿过边界
const SUBSTEP_MAX = 64;

const TRAIL_KEEP_MS = 200; // 只保留最近这段指针轨迹
const RELEASE_WINDOW_MS = 150; // 用松手前这段时间估算初速
const RELEASE_STALE_MS = 150; // 松手前停顿超过它 = 轻轻放下
const MIN_SPAN_MS = 20;
const SEG_MIN_DT_MS = 8; // 采样过密时合并，避免抖动被放大成假峰值
const DEAD_ZONE_SPEED = 500; // 低于它不算甩出
const MAX_THROW_SPEED = 3600; // 甩出速度的渐近上限
const PEAK_WEIGHT = 0.5; // 初速 = 平均速度与峰值速度各占一半
const ACCEL_REF = 8000;
const ACCEL_GAIN_MAX = 0.6; // 松手时仍在加速，最多再放大 60%

const REST_NORMAL = 40; // 法向速度低于它就贴住不再弹，避免贴面抖动
const REST_NORMAL_EPS = 1;
const REST_TANGENT = 15; // 切向速度低于它视为停稳

/** 每条边的法向，指向可活动的一侧。 */
const NORMALS = Object.freeze({
  left: { nx: 1, ny: 0 },
  right: { nx: -1, ny: 0 },
  ceiling: { nx: 0, ny: 1 },
  floor: { nx: 0, ny: -1 },
});

/** 弹簧跟手的单轴速度步进；调用方随后 x += v * dt。 */
function springStep(v, x, target, dt, power = 1) {
  return v + ((target - x) * SPRING_K - v * SPRING_C) * power * dt;
}

/** 软限速：任意手速都单调可区分，但不会超过上限。 */
function softClampSpeed(speed) {
  if (!(speed > 0)) return 0;
  return MAX_THROW_SPEED * (1 - Math.exp(-speed / MAX_THROW_SPEED));
}

/** 丢掉保留窗口之外的旧采样。 */
function trimTrail(trail, now) {
  const cutoff = now - TRAIL_KEEP_MS;
  let i = 0;
  while (i < trail.length && trail[i].t < cutoff) i += 1;
  return i === 0 ? trail : trail.slice(i);
}

/**
 * 由指针轨迹估算松手初速。
 * @param trail 采样 {t(ms), x, y}，按时间递增。
 * @returns {vx, vy}（px/s），或 null 表示轻轻放下、不甩出。
 */
function estimateReleaseVelocity(trail, now, physics = DEFAULT_PHYSICS) {
  if (trail.length === 0) return null;
  if (now - trail[trail.length - 1].t > RELEASE_STALE_MS) return null;
  const win = trail.filter((s) => now - s.t <= RELEASE_WINDOW_MS);
  if (win.length < 2) return null;
  const first = win[0];
  const last = win[win.length - 1];
  const spanMs = last.t - first.t;
  if (spanMs < MIN_SPAN_MS) return null;
  const baseVx = ((last.x - first.x) / spanMs) * 1000;
  const baseVy = ((last.y - first.y) / spanMs) * 1000;
  const baseSpeed = Math.hypot(baseVx, baseVy);
  if (baseSpeed < 1e-6) return null;

  const segments = [];
  let prev = first;
  for (const s of win.slice(1)) {
    const dt = s.t - prev.t;
    if (dt >= SEG_MIN_DT_MS) {
      segments.push({ speed: (Math.hypot(s.x - prev.x, s.y - prev.y) / dt) * 1000, tEnd: s.t });
      prev = s;
    }
  }
  const peak = segments.length ? Math.max(...segments.map((g) => g.speed)) : baseSpeed;
  let accel = 0;
  if (segments.length >= 2) {
    const a = segments[0];
    const b = segments[segments.length - 1];
    accel = (b.speed - a.speed) / Math.max((b.tEnd - a.tEnd) / 1000, MIN_SPAN_MS / 1000);
  }
  const raw =
    ((1 - PEAK_WEIGHT) * baseSpeed + PEAK_WEIGHT * peak) *
    (1 + Math.min(Math.max(accel, 0) / ACCEL_REF, 1) * ACCEL_GAIN_MAX);
  const speed = softClampSpeed(raw) * physics.throwPower;
  if (speed < DEAD_ZONE_SPEED) return null;
  return { vx: (baseVx / baseSpeed) * speed, vy: (baseVy / baseSpeed) * speed };
}

/** 撞到一条边后的速度：法向反弹（太慢就贴住），切向按摩擦衰减。 */
function resolveContact(v, edge, physics, dt) {
  const { nx, ny } = NORMALS[edge];
  const tx = -ny;
  const ty = nx;
  const vn = v.vx * nx + v.vy * ny;
  const vt = v.vx * tx + v.vy * ty;
  const normal = Math.abs(vn) < REST_NORMAL ? 0 : Math.abs(vn) * physics.restitution;
  const tangent = vt * Math.max(0, 1 - physics.friction * dt);
  return { vx: normal * nx + tangent * tx, vy: normal * ny + tangent * ty };
}

/** 本步接触到的面是否都已贴住且几乎不滑动。 */
function isResting(edges, v) {
  if (edges.length === 0) return false;
  return edges.every((edge) => {
    const { nx, ny } = NORMALS[edge];
    return Math.abs(v.vx * nx + v.vy * ny) < REST_NORMAL_EPS && Math.abs(v.vx * -ny + v.vy * nx) < REST_TANGENT;
  });
}

/**
 * 窗口左上角的活动范围：让"身体"而不是整个透明画框贴到屏幕边。
 * @param area 屏幕工作区 {x, y, width, height}
 * @param box 窗口尺寸 {width, height}
 * @param body 身体在画框内的比例范围 {left, right, top, bottom}
 */
function boundsFor(area, box, body) {
  return {
    minX: area.x - box.width * body.left,
    maxX: area.x + area.width - box.width * body.right,
    minY: area.y - box.height * body.top,
    maxY: area.y + area.height - box.height * body.bottom,
  };
}

/** 把位置夹回活动范围内。 */
function clampToBounds(pos, b) {
  return { x: Math.min(Math.max(pos.x, b.minX), b.maxX), y: Math.min(Math.max(pos.y, b.minY), b.maxY) };
}

function stepOnce(s, dt, b, physics) {
  let { x, y, vx, vy } = s;
  vy += physics.gravity * dt;
  x += vx * dt;
  y += vy * dt;
  const contacts = [];
  let hit = null;
  const touch = (edge, speed) => {
    contacts.push(edge);
    if (hit === null || speed > hit.speed) hit = { edge, speed };
    const out = resolveContact({ vx, vy }, edge, physics, dt);
    vx = out.vx;
    vy = out.vy;
  };
  if (x < b.minX) {
    x = b.minX;
    touch('left', Math.abs(vx));
  } else if (x > b.maxX) {
    x = b.maxX;
    touch('right', Math.abs(vx));
  }
  if (y < b.minY) {
    if (physics.ceilingBounce) {
      y = b.minY;
      touch('ceiling', Math.abs(vy));
    }
  } else if (y >= b.maxY) {
    y = b.maxY;
    touch('floor', Math.abs(vy));
  }
  return { x, y, vx, vy, contacts, hit, atRest: isResting(contacts, { vx, vy }) };
}

/**
 * 飞行一帧：重力积分、撞边反弹；高速时自动拆成多个小步。
 * @returns 新状态，另带 hit（本帧最重的一次撞击或 null）与 atRest（是否已停稳）。
 */
function flightFrame(s, dtRaw, b, physics = DEFAULT_PHYSICS) {
  const dt = Math.min(Math.max(dtRaw, 0), MAX_STEP_DT);
  const travel = Math.hypot(s.vx, s.vy) * dt;
  const steps = travel > SUBSTEP_PX ? Math.min(SUBSTEP_MAX, Math.ceil(travel / SUBSTEP_PX)) : 1;
  const sub = dt / steps;
  let res = stepOnce(s, sub, b, physics);
  let hit = res.hit;
  for (let i = 1; i < steps && !res.atRest; i += 1) {
    res = stepOnce(res, sub, b, physics);
    if (res.hit !== null && (hit === null || res.hit.speed > hit.speed)) hit = res.hit;
  }
  return { ...res, hit };
}

module.exports = {
  DEFAULT_PHYSICS,
  DEAD_ZONE_SPEED,
  MAX_THROW_SPEED,
  springStep,
  softClampSpeed,
  trimTrail,
  estimateReleaseVelocity,
  resolveContact,
  isResting,
  boundsFor,
  clampToBounds,
  flightFrame,
};
