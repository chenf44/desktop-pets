/**
 * 手帐里的文字：今天是建礁第几天，以及"你不在的时候"海里发生了什么。
 * 纯函数：时间和随机数都由调用方给，便于测试。
 * 本文件同时被 Node（测试）和渲染端（<script>）加载。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SeaJournal = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const SHORT_AWAY = 10 * MINUTE; // 离开不到这么久，不值得记一笔

  /** 建礁第几天：按本地日历日算，建礁当天是第 1 天。 */
  function dayNumber(created, now) {
    const start = new Date(created);
    const today = new Date(now);
    if (Number.isNaN(start.getTime()) || today < start) return 1;
    const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    return Math.round((midnight(today) - midnight(start)) / DAY) + 1;
  }

  /** "3 小时 12 分钟"这样的时长。 */
  function formatAway(ms) {
    if (ms >= 2 * DAY) return `${Math.floor(ms / DAY)} 天`;
    if (ms >= DAY) return `1 天 ${Math.floor((ms - DAY) / HOUR)} 小时`.replace(' 0 小时', '');
    const hours = Math.floor(ms / HOUR);
    const minutes = Math.floor((ms % HOUR) / MINUTE);
    if (hours === 0) return `${minutes} 分钟`;
    return minutes === 0 ? `${hours} 小时` : `${hours} 小时 ${minutes} 分钟`;
  }

  /**
   * 你不在的时候发生的事。
   * @param awayMs 距离上次打开过了多久（毫秒）；null 表示第一次打开
   * @param residents 现在住着的种类：[{ name, school, puffs, curious }]
   * @param rng 返回 [0,1) 的随机函数
   * @returns 两三句话
   */
  function awayNotes(awayMs, residents, rng = Math.random) {
    if (awayMs === null || awayMs === undefined) return ['今天是建礁的第一天，大家还在认地方。'];
    if (!(awayMs >= SHORT_AWAY)) return ['你只走开了一小会儿，大家都还没来得及想你。'];
    const hours = awayMs / HOUR;
    const times = (perHour, least = 1) => Math.max(least, Math.round(hours * perHour * (0.7 + 0.6 * rng())));
    const notes = [];
    const bold = [...residents].sort((a, b) => b.curious - a.curious)[0];
    if (bold && bold.curious >= 0.5) {
      notes.push(rng() < 0.5 ? `${bold.name}到水面附近等了你 ${times(1.5)} 回。` : `${bold.name}绕着礁石转了 ${times(9, 3)} 圈。`);
    }
    const puffer = residents.find((item) => item.puffs);
    if (puffer) notes.push(`${puffer.name}被自己的影子吓鼓了 ${times(0.8)} 次。`);
    const school = residents.find((item) => item.school);
    if (school) notes.push(`${school.name}们排着队巡了 ${times(4, 2)} 趟海草丛。`);
    notes.push(`海星挪了大约 ${times(2)} 厘米。`);
    if (hours >= 8) notes.push('夜里大家都挤在礁石后面睡觉。');
    // 每次只挑两件事说，免得像流水账
    const picked = [];
    const pool = [...notes];
    while (picked.length < 2 && pool.length > 0) picked.push(pool.splice(Math.floor(rng() * pool.length) % pool.length, 1)[0]);
    return [`你离开了 ${formatAway(awayMs)}。`, ...picked];
  }

  return { dayNumber, formatAway, awayNotes };
});
