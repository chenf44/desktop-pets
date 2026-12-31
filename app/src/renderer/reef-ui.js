/**
 * 海域窗口里的纸质界面：居民卡片、手帐本和它的入口纸签。
 * 只管"纸片上显示什么、点了按钮告诉谁"；海里的状态都从 reef.js 传进来的 hooks 里取。
 */
'use strict';

window.ReefUI = (function () {
  const { WORLD, BOND_NAMES, bondLevel } = window.SeaCore;
  const { dayNumber, awayNotes } = window.SeaJournal;

  const root = document.getElementById('ui');
  const tab = document.getElementById('tab');
  const card = document.getElementById('card');
  const book = document.getElementById('book');
  const CARD_IDLE_SECONDS = 7; // 鼠标离开卡片这么久后自己收起
  const BOOK_IDLE_SECONDS = 25;
  const CARD_SIZE = { w: 212, h: 124 };
  const BOOK_ROWS = 4; // 手帐里居民最多占这么多行；种类多于它就排成两栏

  /** reef.js 提供：sea()、mirrored()、pet(creature)、feed(creature)、created()、awayMs() */
  let hooks = null;
  let shown = null; // 卡片上现在是哪只居民
  let cardIdle = 0;
  let bookIdle = 0;
  let notes = [];
  let refreshTimer = 0;

  const hearts = (points) => {
    const level = bondLevel(points);
    return { html: `${'♥'.repeat(level)}<span class="empty">${'♥'.repeat(5 - level)}</span>`, name: BOND_NAMES[level] };
  };

  /** 把一种生物画进邮票里：取它游动的第一帧，放大一点让身体占满。 */
  function drawPortrait(canvas, species) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const image = species.img;
    const fw = image.naturalWidth / species.frames;
    const zoom = 1.32;
    const size = canvas.width * zoom;
    ctx.drawImage(image, 0, 0, fw, image.naturalHeight, (canvas.width - size) / 2, (canvas.height - size) / 2, size, size);
  }

  function refreshCard() {
    if (!shown) return;
    const bond = hearts(shown.bond);
    card.querySelector('.name').textContent = shown.label;
    card.querySelector('.state').textContent = hooks.sea().describe(shown);
    card.querySelector('.hearts').innerHTML = bond.html;
    card.querySelector('.bond-name').textContent = bond.name;
  }

  /** 在居民旁边打开它的卡片：优先放在上方，放不下就放下面。 */
  function openCard(creature) {
    shown = creature;
    cardIdle = 0;
    drawPortrait(card.querySelector('canvas'), creature.species);
    refreshCard();
    const x = hooks.mirrored() ? WORLD.w - creature.x : creature.x;
    const reach = creature.size * 0.36;
    const above = creature.y - reach - CARD_SIZE.h - 6;
    const top = above >= 6 ? above : Math.min(creature.y + reach + 8, WORLD.h - CARD_SIZE.h - 6);
    card.style.left = `${Math.round(Math.min(Math.max(x - CARD_SIZE.w / 2, 6), WORLD.w - CARD_SIZE.w - 30))}px`;
    card.style.top = `${Math.round(top)}px`;
    card.hidden = true; // 先藏再显，让弹出的小动画重新播一遍
    void card.offsetWidth;
    card.hidden = false;
  }

  function closeCard() {
    shown = null;
    card.hidden = true;
  }

  function refreshBook() {
    const sea = hooks.sea();
    const created = hooks.created();
    const date = new Date(created);
    book.querySelector('.day-num').textContent = String(dayNumber(created, Date.now()));
    book.querySelector('.founded').textContent = Number.isNaN(date.getTime()) ? '' : `${date.getMonth() + 1} 月 ${date.getDate()} 日建礁`;
    const list = book.querySelector('.residents');
    list.textContent = '';
    const kinds = [...new Set(sea.creatures.map((creature) => creature.species))];
    // 种类多了排成两栏（亲密度改写成"♥ 3"）；两栏也放不下时，最后一行写"还有几种"
    const two = kinds.length > BOOK_ROWS;
    const room = two ? BOOK_ROWS * 2 : BOOK_ROWS;
    const listed = kinds.length > room ? kinds.slice(0, room - 2) : kinds;
    list.classList.toggle('two', two);
    for (const species of listed) {
      const best = Math.max(...sea.creatures.filter((item) => item.species === species).map((item) => item.bond));
      const bond = hearts(best);
      const row = document.createElement('li');
      row.innerHTML = '<div class="stamp"><canvas width="48" height="48"></canvas></div><div class="who"></div><div class="hearts"></div>';
      row.querySelector('.who').textContent = species.count > 1 ? `${species.name} ×${species.count}` : species.name;
      if (two) row.querySelector('.hearts').textContent = `♥ ${bondLevel(best)}`;
      else row.querySelector('.hearts').innerHTML = bond.html;
      drawPortrait(row.querySelector('canvas'), species);
      list.appendChild(row);
    }
    if (listed.length < kinds.length) {
      const more = document.createElement('li');
      more.className = 'more';
      more.textContent = `还有 ${kinds.length - listed.length} 种居民，点它们可以看各自的卡片`;
      list.appendChild(more);
    }
    book.querySelector('.notes').textContent = '';
    for (const line of notes) {
      const p = document.createElement('div');
      p.textContent = line;
      book.querySelector('.notes').appendChild(p);
    }
    book.querySelector('footer').textContent = `一共投饵 ${sea.stats.fed} 粒 · 摸了 ${sea.stats.petted} 下`;
  }

  function toggleBook(open = book.hidden) {
    if (open) {
      closeCard();
      refreshBook();
      bookIdle = 0;
    }
    book.hidden = !open;
    tab.classList.toggle('open', open);
  }

  /** 海重新布置（换居民、换角落）后：收起纸片，重新写一遍"你不在的时候"。 */
  function reset() {
    closeCard();
    book.hidden = true;
    tab.classList.remove('open');
    root.classList.toggle('mirrored', hooks.mirrored());
    const sea = hooks.sea();
    const kinds = [...new Set(sea.creatures.map((creature) => creature.species))];
    notes = awayNotes(
      hooks.awayMs(),
      kinds.map((species) => ({ name: species.name, school: species.school, puffs: species.whenScared === 'puff', curious: species.curious })),
    );
  }

  /** 每帧调用：更新卡片上的状态文字，以及"没人理就自己收起"的计时。overUi 是鼠标正指着的纸片（没有则为 null）。 */
  function tick(dt, overUi) {
    refreshTimer += dt;
    if (refreshTimer > 0.25) {
      refreshTimer = 0;
      refreshCard();
      if (!book.hidden) book.querySelector('footer').textContent = `一共投饵 ${hooks.sea().stats.fed} 粒 · 摸了 ${hooks.sea().stats.petted} 下`;
    }
    if (shown) {
      cardIdle = overUi === card ? 0 : cardIdle + dt;
      if (cardIdle > CARD_IDLE_SECONDS) closeCard();
    }
    if (!book.hidden) {
      bookIdle = overUi === book ? 0 : bookIdle + dt;
      if (bookIdle > BOOK_IDLE_SECONDS) toggleBook(false);
    }
  }

  function init(provided) {
    hooks = provided;
    tab.addEventListener('click', () => toggleBook());
    card.addEventListener('click', (event) => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (!act || !shown) return;
      cardIdle = 0;
      if (act === 'close') closeCard();
      else if (act === 'pet') hooks.pet(shown);
      else if (act === 'feed') hooks.feed(shown);
      refreshCard();
    });
    book.addEventListener('click', (event) => {
      if (event.target.closest('[data-act="close"]')) toggleBook(false);
    });
  }

  /** 收起所有纸片（窗口调到太小时用）。 */
  function hide() {
    closeCard();
    book.hidden = true;
    tab.classList.remove('open');
  }

  /** 这个元素属于哪张纸片（卡片、手帐或纸签）；不属于任何一张则为 null。 */
  const panelOf = (element) => (element && element.closest ? element.closest('.ui') : null);

  return { init, reset, hide, tick, openCard, closeCard, toggleBook, panelOf, scale: (k) => root.style.setProperty('--k', String(k)) };
})();
