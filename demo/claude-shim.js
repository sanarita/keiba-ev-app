/*
 * デモ用の代役（shim）
 * 本物のアプリは Claude のアーティファクト上で動き、window.claude.use('db')（保存先）と
 * window.claude.use('mcp')（GDBコネクタ）を使います。GitHub Pages では Claude が無いので、
 * ここで同じ形の窓口を用意し、架空データ（sample-data.js）を返します。
 * - 保存先：メモリ上のみ（再読み込みで元に戻る）
 * - レース：今日の日付・今の時刻に合わせて発走時刻をずらし、終わったレースには架空の着順を付ける
 */
(function () {
  // 【理由】日付は端末の今日に合わせる：アプリは「今日のレース」を中心に表示するため
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  const D = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const Dc = D.replace(/-/g, '');
  const nowMin = now.getHours() * 60 + now.getMinutes();

  // 【理由】乱数は固定の種から作る：同じ日なら何度開いても同じ結果になるようにする
  let seed = +Dc % 2147483647;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;

  // 架空データの日付を今日に置き換え、各会場の4Rまでが終わった状態になるよう時刻をずらす
  const races = JSON.parse(JSON.stringify(window.DEMO_RACES || []).replace(/__DATE__/g, D).replace(/__D__/g, Dc));
  const byVenue = {};
  races.forEach(r => (byVenue[r.venue] = byVenue[r.venue] || []).push(r));
  Object.values(byVenue).forEach(list => {
    list.sort((a, b) => a.race_no - b.race_no);
    const t5 = list[4] ? list[4].start.split(':').map(Number) : [12, 0];
    const shift = (nowMin + 10) - (t5[0] * 60 + t5[1]); // 5Rが10分後に発走する
    list.forEach(r => {
      const [h, m] = r.start.split(':').map(Number);
      let t = h * 60 + m + shift;
      t = Math.max(0, Math.min(23 * 60 + 50, t));
      r.start = `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
    });
  });

  // 終わったレースに架空の着順を付ける（勝つ確率に沿って順に選ぶ）
  const results = {};
  races.forEach(r => {
    const [h, m] = r.start.split(':').map(Number);
    if (h * 60 + m > nowMin - 5) return;
    const pool = r.horses.map(x => ({ no: x.horse_no, p: x.win_prob }));
    const order = [];
    while (pool.length) {
      const z = pool.reduce((a, x) => a + x.p, 0);
      let u = rnd() * z, i = 0;
      while (i < pool.length - 1 && (u -= pool[i].p) > 0) i++;
      order.push(pool.splice(i, 1)[0].no);
    }
    results[r.race_id] = {
      race_id: r.race_id, date: D, sport: 'nar', venue: r.venue, race_no: r.race_no, surface: 'ダート',
      fs: r.field_size, winner: order[0], top: order.map((no, i) => ({ no, rank: i + 1 })), src: 'demo', at: Date.now()
    };
  });

  // オッズ解析（急な動き）の架空データ：これからのレースの馬から作る
  const fmt = t => `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
  const sets = {};
  [3, 5, 10, 30].forEach(w => ['drop', 'rise'].forEach(dir => {
    const rows = [];
    races.forEach(r => r.horses.forEach(x => {
      if (rnd() > 0.12) return;
      const b = x.win_odds, k = dir === 'drop' ? 0.65 + rnd() * 0.25 : 1.15 + rnd() * 0.5;
      const t = Math.max(0, nowMin - Math.floor(rnd() * 60));
      rows.push([fmt(t), r.venue, r.race_no, x.horse_no, x.name, b, Math.max(1.1, Math.round(b * k * 10) / 10)]);
    }));
    rows.sort((a, b) => b[0].localeCompare(a[0]));
    sets[`nar_${w}_${dir}`] = rows.slice(0, 25).map(a => a.join('|')).join(';');
  }));

  // ---- 保存先（window.claude.use('db')）の代役 ----
  const store = {
    results, odds: {}, races: {}, marks: {}, weights: {}, scratch: {}, adj: {}, win5: {}, glogic: {}, ext: {},
    omv: { [D]: { date: D, at: now.toISOString(), utc: false, sets } }
  };
  const listeners = {};
  const snap = name => { const docs = Object.entries(store[name] || {}).map(([id, v]) => ({ id, data: () => JSON.parse(JSON.stringify(v)) })); return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false } }; };
  const emit = name => (listeners[name] || []).forEach(cb => setTimeout(() => cb(snap(name)), 0));
  const db = {
    collection(name) {
      store[name] = store[name] || {};
      return {
        onSnapshot(cb) { (listeners[name] = listeners[name] || []).push(cb); setTimeout(() => cb(snap(name)), 0); return () => {}; },
        doc(id) {
          return {
            async set(v) { store[name][id] = JSON.parse(JSON.stringify(v)); emit(name); },
            async update(v) { if (!store[name][id]) throw { code: 'not-found' }; Object.assign(store[name][id], JSON.parse(JSON.stringify(v))); emit(name); },
            async delete() { delete store[name][id]; emit(name); },
            async get() { const v = store[name][id]; return { exists: !!v, id, data: () => v && JSON.parse(JSON.stringify(v)) }; }
          };
        }
      };
    }
  };

  // ---- GDBコネクタ（window.claude.use('mcp')）の代役 ----
  const detail = r => ({
    race: Object.assign({}, r, {
      horses: r.horses.map(x => Object.assign({}, x, {
        distance_fit: { verdict: x._fit },
        recent_runs: [{ date: D.slice(0, 8) + '01', weight: x._pw, distance: r.distance, finish: 1 + Math.floor(rnd() * 8) }]
      }))
    })
  });
  const tools = {
    list_dates: () => ({ nar: [D], jra: [] }),
    get_day_races: () => ({ sport: 'nar', date: D, note: 'デモ用の架空データです', races }),
    get_race_detail: ({ race_id }) => { const r = races.find(x => x.race_id === race_id); if (!r) throw new Error('not found'); return detail(r); }
  };
  const mcp = { async callTool(server, tool, input) { return { structuredContent: tools[tool](input || {}) }; } };

  window.claude = { use: async k => (k === 'db' ? db : k === 'mcp' ? mcp : null) };
})();
