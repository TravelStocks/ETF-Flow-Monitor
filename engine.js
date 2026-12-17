'use strict';

// 分钟价量引擎。日期与时间一律按北京时间，成交量单位为手，金额单位为元。
const ETFEngine = (() => {
  const rules = Object.freeze({factor: 5, minimum: 30_000_000, strong: 200_000_000});
  const pad = n => String(n).padStart(2, '0');
  const times = Array.from({length: 241}, (_, i) => {
    const m = 570 + i + (i > 120 ? 90 : 0);
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  });
  const validDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

  function parseDay(rows) {
    if (!Array.isArray(rows)) throw Error('分时记录格式异常');
    const day = {};
    let n = 0, prevVolume = 0, prevCents = 0;
    for (const row of rows) {
      const [raw, p, v, a] = row.trim().split(/\s+/);
      if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(raw)) throw Error('分时时间戳异常');
      const t = raw.slice(0, 2) + ':' + raw.slice(2);
      if (t < '09:30' || t > '15:00' || (t > '11:30' && t <= '13:00')) continue;
      if (t !== times[n++]) throw Error('分时缺失或乱序');
      const price = Number(p), volume = Number(v), cents = Math.round(Number(a) * 100);
      const dv = volume - prevVolume, da = (cents - prevCents) / 100;
      if (!Number.isFinite(price) || !Number.isFinite(volume) || !Number.isSafeInteger(cents) ||
          price < 0 || dv < 0 || da < 0 || (!price && (volume || cents)) ||
          Math.abs(da - dv * 100 * price) > Math.max(da * 0.30, price * 200)) {
        throw Error('分时量额校验失败');
      }
      day[t] = [price, dv, da];
      prevVolume = volume;
      prevCents = cents;
    }
    if (!n) throw Error('没有盘中分时记录');
    return day;
  }

  function parse(payload, code) {
    if (!/^[15]\d{5}$/.test(code) || payload?.code !== 0) throw Error('证券代码或行情响应异常');
    const symbol = (String(code).startsWith('5') ? 'sh' : 'sz') + code;
    const raw = payload.data?.[symbol]?.data;
    const data = Array.isArray(raw) ? raw : [raw];
    if (!data.length) throw Error('缺少分时数据');
    const days = {};
    for (const item of data) {
      const d = String(item?.date);
      if (!/^\d{8}$/.test(d)) throw Error('交易日期异常');
      const date = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6);
      if (!validDate(date) || days[date]) throw Error('交易日期无效或重复');
      days[date] = parseDay(item.data);
    }
    return Object.fromEntries(Object.keys(days).sort().map(date => [date, days[date]]));
  }

  function signals(code, daily, until) {
    const current = daily.at(-1), history = daily.slice(0, -1);
    const events = [];
    let prev = 0, cents = 0;
    for (const time of times) {
      if (time > until) break;
      const [price, volume, amount] = current[time];
      cents += Math.round(amount * 100);
      if (amount >= rules.minimum && volume > 0) {
        const sample = history.map(day => day[time][1]).sort((a, b) => a - b);
        const base = sample.length === 4 ? (sample[1] + sample[2]) / 2 : sample[1];
        if (base > 0 && volume >= rules.factor * base) {
          const direction = prev ? Math.sign(price - prev) : 0;
          events.push({code, time, price, amount, volume, base, direction});
        }
      }
      prev = price;
    }
    return {events, turnover: cents / 100};
  }

  function markClues(events) {
    const counts = new Map();
    for (const e of events) {
      const key = e.time + '/' + e.direction;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const e of events) {
      e.same = counts.get(e.time + '/' + e.direction);
      e.clue = e.same >= 2 || e.amount >= rules.strong ? e.direction : 0;
    }
  }

  // 不把旧交易日、缺失样本或滞后过多的标的当成今日零成交。
  function build(pool, cache, stamp) {
    const today = stamp.slice(0, 10), clock = stamp.slice(11, 16);
    if (!validDate(today) || !/T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?\+08:00$/.test(stamp.slice(10)) ||
        !Number.isFinite(Date.parse(stamp))) throw Error('需要有效北京时间');
    const candidates = [];
    for (const {code} of pool) {
      const days = cache[code];
      if (!days) continue;
      const dates = Object.keys(days).sort().slice(-5);
      if (dates.length !== 5 || dates.some(d => !validDate(d)) || dates[4] > today) continue;
      const daily = dates.map(d => days[d]);
      if (daily.some((day, i) => {
        if (!day) return true;
        const keys = Object.keys(day);
        return !keys.length || (i < 4 && keys.length !== times.length) ||
          keys.some((t, j) => t !== times[j] || !Array.isArray(day[t]) || day[t].length !== 3 ||
            !day[t].every(v => Number.isFinite(v) && v >= 0));
      })) continue;
      const limit = dates[4] === today ? clock : '15:00';
      const end = Object.keys(daily[4]).filter(t => t <= limit).length - 1;
      candidates.push({code, daily, date: dates[4], prior: dates[3], end});
    }
    if (!candidates.length) throw Error('未收到有效的五日分时行情');
    const date = candidates.map(c => c.date).sort().at(-1);
    const current = candidates.filter(c => c.date === date && c.end >= 0);
    if (!current.length) throw Error('等待首个有效分钟');
    const latest = Math.max(...current.map(c => c.end));
    const valid = current.filter(c => c.end >= latest - 1);
    const until = times[Math.min(...valid.map(c => c.end))];
    const counts = new Map();
    for (const c of valid) counts.set(c.prior, (counts.get(c.prior) || 0) + 1);
    const prior = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    const selected = new Map(valid.filter(c => c.prior === prior).map(c => [c.code, c.daily]));
    const events = [];
    let oldCents = 0, oldVolume = 0;
    const funds = pool.map(f => {
      const daily = selected.get(f.code);
      if (!daily) return {...f, turnover: null, status: '行情缺失或滞后'};
      const result = signals(f.code, daily, until);
      events.push(...result.events);
      for (const e of signals(f.code, daily.slice(0, 4), until).events) {
        oldCents += Math.round(e.amount * 100);
        oldVolume += e.volume;
      }
      return {...f, turnover: result.turnover, status: '腾讯财经'};
    });
    events.sort((a, b) => a.time.localeCompare(b.time) || b.amount - a.amount);
    markClues(events);
    const previous = {date: prior, amount: oldCents / 100, volume: oldVolume, samples: 3};
    return {date, until, checked: stamp, funds, previous, events, rules};
  }
  return {parse, build};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ETFEngine;
