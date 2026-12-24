/**
 * 渲染端：只做三件事——按主进程的指令播放透明视频、判断鼠标是否在身体上、上报按下与松开。
 * 播哪一段、播完接哪一段都由主进程决定。
 */
'use strict';

const stage = document.getElementById('stage');
const videos = [document.getElementById('video-a'), document.getElementById('video-b')];
/** 当前前台是哪个视频元素：0 或 1。 */
let front = 0;
/** 换源世代号：新指令到来后，旧指令迟到的加载结果直接作废。 */
let generation = 0;
let body = { left: 0.25, right: 0.75, top: 0.15, bottom: 0.88 };
let interactive = false;
let pressing = false;
let currentAnim = '';

function insideBody(event) {
  const x = event.clientX / window.innerWidth;
  const y = event.clientY / window.innerHeight;
  return x >= body.left && x <= body.right && y >= body.top && y <= body.bottom;
}

function setInteractive(on) {
  if (interactive === on) return;
  interactive = on;
  document.body.classList.toggle('over-body', on);
  window.pet.setInteractive(on);
}

window.pet.onInit((data) => {
  body = data.body;
  stage.style.setProperty('--feet', `${Math.round(body.bottom * 100)}%`);
  document.title = data.name;
});

window.pet.onPlay(({ id, url, loop, anim }) => {
  generation += 1;
  const mine = generation;
  const incoming = videos[front === 0 ? 1 : 0];
  const outgoing = videos[front];
  incoming.onended = null;
  incoming.onerror = () => {
    if (mine === generation) window.pet.playFailed(`${anim}（无法解码）`);
  };
  incoming.loop = loop;
  incoming.src = url;
  incoming.load();
  const onReady = () => {
    incoming.removeEventListener('loadeddata', onReady);
    if (mine !== generation) return; // 已被更新的指令覆盖
    incoming.classList.add('is-front');
    outgoing.classList.remove('is-front');
    // 被换下的那段若继续播完，会误报"播完"并掐断当前动画
    outgoing.onended = null;
    outgoing.onerror = null;
    outgoing.pause();
    front = front === 0 ? 1 : 0;
    currentAnim = anim;
    incoming.onended = loop ? null : () => window.pet.ended(id);
    incoming.play().catch((error) => window.pet.playFailed(`${anim}（${error.message}）`));
  };
  incoming.addEventListener('loadeddata', onReady);
});

window.pet.onSquash((strength) => {
  stage.style.setProperty('--squash', String(strength));
  stage.classList.remove('squash');
  void stage.offsetWidth; // 强制重排，让同一个动画能连续触发
  stage.classList.add('squash');
});

// 透明区域点击穿透时，系统仍会把鼠标移动转发进来：据此判断何时接管鼠标
window.addEventListener('mousemove', (event) => {
  if (!pressing) setInteractive(insideBody(event));
});
window.addEventListener('mouseleave', () => {
  if (!pressing) setInteractive(false);
});

window.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !insideBody(event)) return;
  pressing = true;
  document.body.classList.add('pressing');
  document.body.setPointerCapture(event.pointerId); // 拖出窗口后仍能收到松开
  window.pet.pointerDown();
});

function release() {
  if (!pressing) return;
  pressing = false;
  document.body.classList.remove('pressing');
  window.pet.pointerUp();
}
window.addEventListener('pointerup', release);
window.addEventListener('pointercancel', release);
document.body.addEventListener('lostpointercapture', release);

window.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (insideBody(event)) window.pet.contextMenu();
});

/** 供自检读取的播放状态。 */
window.__petStatus = () => {
  const video = videos[front];
  return {
    anim: currentAnim,
    paused: video.paused,
    time: Number(video.currentTime.toFixed(2)),
    width: video.videoWidth,
    height: video.videoHeight,
  };
};
