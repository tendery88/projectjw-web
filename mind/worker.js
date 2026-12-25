/* 생각 일꾼: 말하기와 잠자며 배우기를 화면과 따로 돌린다. */
importScripts("mind.js");
let tok = null, gpt = null;

onmessage = (e) => {
  const m = e.data;
  try {
    if (m.cmd === "init") {
      tok = new Mind.Tok(m.vocab);
      gpt = new Mind.GPT(m.meta, tok).load(m.weights);
      postMessage({ id: m.id, ok: true });
    } else if (m.cmd === "load") {
      gpt.load(m.weights);
      postMessage({ id: m.id, ok: true });
    } else if (m.cmd === "say") {
      // 몇 번 말해 보고 가장 자신 있는(토큰당 확률이 높은) 것을 고른다
      const cands = [];
      for (let i = 0; i < (m.n || 3); i++) {
        const r = gpt.say(m.ctx, { temp: m.temp ?? 0.75, max: m.max || 120, acts: m.acts });
        r.score = r.logp / (r.ids.length + 1);
        cands.push(r);
      }
      // 가장 자신 있는 것만 고르면 "멍?" 같은 짧은 말만 나온다 → 자신감이 비슷한 것들 중에서 고른다
      const top = Math.max(...cands.map(c => c.score));
      const ok = cands.filter(c => c.text.trim() && c.score > top - 0.35);
      const best = (ok.length ? ok : cands)[Math.floor(Math.random() * (ok.length || cands.length))];
      postMessage({ id: m.id, best, cands: cands.map(c => c.text) });
    } else if (m.cmd === "sleep") {
      if (m.weights) gpt.load(m.weights);   // 자라면서 새 뇌로 바뀔 때
      const before = {};
      for (const k of gpt.order) before[k] = gpt.p[k].slice();
      Mind.sleepTrain(gpt, m, (prog) => postMessage({ id: m.id, prog }));
      // 밤새 뇌가 얼마나 바뀌었나 (%): 바뀐 크기 / 원래 크기
      let d2 = 0, n2 = 0;
      for (const k of gpt.order) { const a = before[k], b = gpt.p[k]; for (let i = 0; i < a.length; i++) { const d = b[i] - a[i]; d2 += d * d; n2 += a[i] * a[i]; } }
      const out = gpt.exportHalf();
      postMessage({ id: m.id, done: true, weights: out, change: Math.sqrt(d2 / n2) * 100 }, [out]);
    }
  } catch (err) {
    postMessage({ id: m.id, error: String((err && err.stack) || err) });
  }
};
