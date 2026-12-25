/* 전기 신호 뇌 (v8)
 * 말 뇌(작은 GPT)와 따로, 감각 · 행동 · 낱말이 신경 세포처럼 "켜지고", 켜진 차례대로 이어짐이 생긴다.
 *  - 낮: 먼저 켜진 세포 → 뒤에 켜진 세포 쪽 이어짐이 "오늘 흔적"(Tr)에 조금씩 쌓인다 (함께 켜지면 이어진다 · 앞뒤가 있으면 예측이 된다)
 *  - 예감: 지금 켜진 세포들에서 이어짐을 따라가 곧 켜질 세포를 미리 켠다. 맞으면 "역시!", 안 켜지면 놀라고 이어짐이 약해진다
 *  - 좋고 싫음: 내 행동 다음에 칭찬 · 쓰다듬 · 기분 좋음이 자주 켜졌으면 그 행동이 좋아진다(값)
 *  - 잠: 하루를 차례대로 다시 틀어(되새김) 흔적을 오래 가는 이어짐(W)으로 굳히고, 약한 것은 가지치기
 *  - 꿈: 이어짐을 따라 잡음 섞어 헤매다 한 번도 같이 켜진 적 없는 두 낱말을 처음으로 잇는다 = 새 생각
 * 문구(예감 · 놀람)는 train/gen_spark.py와 똑같이 만든다.
 */
(function () {
  const MAX = 96;
  const FIXED = [
    ["배고픔", "몸"], ["배부름", "몸"], ["졸림", "몸"], ["기운참", "몸"], ["기분좋음", "몸"], ["기분나쁨", "몸"], ["아픔", "몸"], ["응가", "몸"],
    ["아침", "때"], ["낮", "때"], ["저녁", "때"], ["밤", "때"],
    ["주인말", "주인"], ["밥받음", "주인"], ["간식받음", "주인"], ["놀아줌", "주인"], ["쓰다듬", "주인"], ["씻겨줌", "주인"], ["약받음", "주인"], ["칭찬", "주인"], ["꾸중", "주인"],
    ["밥그릇", "나"], ["혼자놀기", "나"], ["낮잠", "나"], ["말걸기", "나"], ["창밖", "나"], ["돌아다니기", "나"], ["주인보기", "나"], ["혼잣말", "나"], ["찾아보기", "나"],
  ];
  const SEED_WORDS = ["공", "고기", "사과", "별", "구름", "꽃"];
  const ACTS = ["밥그릇", "혼자놀기", "낮잠", "말걸기", "창밖", "돌아다니기", "주인보기", "혼잣말", "찾아보기"];
  // 예감 종류 → 미리 켜지는 세포
  const HUNCH_OF = { 밥받음: "food", 간식받음: "snack", 배고픔: "hungry", 졸림: "sleepy", 주인말: "owner", 놀아줌: "play", 칭찬: "praise", 응가: "poop", 씻겨줌: "bath", 꾸중: "scold" };
  const HUNCH_TXT = { food: "곧 밥 줄 것 같아", snack: "곧 간식 줄 것 같아", hungry: "곧 배고파질 것 같아", sleepy: "곧 졸릴 것 같아",
    play: "곧 놀아 줄 것 같아", praise: "곧 칭찬 받을 것 같아", poop: "곧 응가 할 것 같아", bath: "곧 씻을 것 같아", scold: "곧 혼날 것 같아" };
  const MISS_TXT = { food: "밥 줄 줄 알았는데 안 줬어", snack: "간식 줄 줄 알았는데 안 줬어", hungry: "배고파질 줄 알았는데 괜찮네",
    sleepy: "졸릴 줄 알았는데 괜찮네", play: "놀아 줄 줄 알았는데 아니었어", praise: "칭찬 받을 줄 알았는데 아니었어",
    poop: "응가 할 줄 알았는데 아니네", bath: "씻을 줄 알았는데 아니네", scold: "혼날 줄 알았는데 안 혼났어" };
  const DID = { 혼자놀기: "혼자 놀았", 돌아다니기: "돌아다녔", 창밖: "창밖을 봤", 혼잣말: "혼잣말 했", 밥그릇: "밥그릇에 갔",
    낮잠: "낮잠 잤", 말걸기: "말 걸었", 찾아보기: "찾아봤", 주인보기: "주인을 봤" };
  const GOOD = { 칭찬: 1, 쓰다듬: 0.8, 놀아줌: 0.8, 기분좋음: 1, 간식받음: 0.6, 밥받음: 0.4, 주인말: 0.4 };
  const BAD = { 꾸중: 1, 기분나쁨: 1, 아픔: 0.6 };
  const WIN = 120e3, TAU = 40e3, RATE = 0.22, NOW_WIN = 60e3;
  const HUNCH_AT = 0.32, HUNCH_LIFE = 150e3, SURPRISE_AT = 0.45, OUTCOME_LIFE = 90e3;
  const hasJong = (c) => { const o = c.charCodeAt(0) - 0xac00; return o >= 0 && o < 11172 && o % 28 !== 0; };
  const ga = (w) => w + (hasJong(w.slice(-1)) ? "이" : "가");

  class Spark {
    constructor(saved) {
      this.names = []; this.group = [];
      this.W = new Float32Array(MAX * MAX); this.Tr = new Float32Array(MAX * MAX);
      this.last = new Float64Array(MAX); this.glow = new Float64Array(MAX);
      this.seq = []; this.hunches = []; this.outcomes = []; this.surprises = [];
      this.stats = { hit: 0, miss: 0, fires: 0, nights: 0 }; this.dreams = []; this.sense = {};
      this.V = {};   // 행동마다 "해 보니 얼마나 좋았나"의 기대값 (해 볼 때마다 결과 쪽으로 30%씩 다가감)
      if (saved && saved.names) this.load(saved);
      else { FIXED.forEach(([n, g]) => this.add(n, g)); SEED_WORDS.forEach(w => this.add(w, "낱말")); }
    }
    // ---------------------------------------------------------------- 저장 (드문 행렬로)
    toJSON() {
      const sp = (A) => { const o = []; for (let k = 0; k < A.length; k++) if (Math.abs(A[k]) >= 0.005) o.push(k, Math.round(A[k] * 1000) / 1000); return o; };
      return { names: this.names, group: this.group, W: sp(this.W), Tr: sp(this.Tr), last: Array.from(this.last.slice(0, this.names.length)),
        seq: this.seq.slice(-400), hunches: this.hunches, stats: this.stats, dreams: this.dreams.slice(0, 8), sense: this.sense, V: this.V };
    }
    load(s) {
      this.names = s.names.slice(); this.group = s.group.slice();
      const de = (arr, A) => { for (let k = 0; k + 1 < (arr || []).length; k += 2) A[arr[k]] = arr[k + 1]; };
      de(s.W, this.W); de(s.Tr, this.Tr);
      (s.last || []).forEach((v, i) => this.last[i] = v);
      this.seq = s.seq || []; this.hunches = s.hunches || []; this.stats = Object.assign(this.stats, s.stats || {});
      this.dreams = s.dreams || []; this.sense = s.sense || {}; this.V = s.V || {};
    }
    add(name, g) {
      let i = this.names.indexOf(name);
      if (i >= 0) return i;
      if (this.names.length >= MAX) {   // 꽉 차면 가장 덜 이어진 낱말 세포를 비운다
        let worst = -1, ws = 1e9;
        for (let k = 0; k < this.names.length; k++) {
          if (this.group[k] !== "낱말") continue;
          let s = 0; for (let j = 0; j < MAX; j++) s += Math.abs(this.W[k * MAX + j]) + Math.abs(this.W[j * MAX + k]) + Math.abs(this.Tr[k * MAX + j]);
          if (s < ws) { ws = s; worst = k; }
        }
        i = worst;
        for (let j = 0; j < MAX; j++) { this.W[i * MAX + j] = this.W[j * MAX + i] = this.Tr[i * MAX + j] = this.Tr[j * MAX + i] = 0; }
        this.names[i] = name; this.group[i] = g; this.last[i] = 0;
        return i;
      }
      this.names.push(name); this.group.push(g);
      return this.names.length - 1;
    }
    idx(name) { return this.names.indexOf(name); }
    w(i, j) { return this.W[i * MAX + j] + this.Tr[i * MAX + j]; }
    words() { return this.names.filter((n, i) => this.group[i] === "낱말"); }

    // ---------------------------------------------------------------- 켜지기
    /** 세포 하나가 켜진다. 돌려줌: { confirmed: 예감 종류 | null, hunch: 새 예감 | null } */
    fire(name, t, g = "낱말", amp = 1) {
      const i = this.add(name, g), out = { confirmed: null, hunch: null };
      // 1) 앞서 켜졌던 세포 → 지금 세포 (먼저 · 나중 = 예측), 거의 동시면 양쪽
      for (let k = 0; k < this.names.length; k++) {
        if (k === i || !this.last[k]) continue;
        const dt = t - this.last[k];
        if (dt < 0 || dt > WIN) continue;
        const a = RATE * amp * Math.exp(-dt / TAU);
        const kj = k * MAX + i;
        this.Tr[kj] += a * (1 - Math.min(1, Math.abs(this.W[kj] + this.Tr[kj])));
        if (dt < 4000) { const jk = i * MAX + k; this.Tr[jk] += 0.6 * a * (1 - Math.min(1, Math.abs(this.W[jk] + this.Tr[jk]))); }
      }
      // 2) 이걸 기다리던 예감이 있었나
      const h = this.hunches.find(x => x.i === i && t <= x.until);
      if (h) { out.confirmed = h.k; this.stats.hit++; this.hunches = this.hunches.filter(x => x !== h); }
      this.last[i] = t; this.glow[i] = t; this.stats.fires++;
      this.seq.push([t, i]); if (this.seq.length > 600) this.seq.splice(0, this.seq.length - 600);
      // 3) 내가 한 행동이면 결과를 지켜본다 (기대한 만큼 좋았나)
      if (ACTS.includes(name)) this.outcomes.push({ a: name, at: t, E: this.value(name) });
      // 4) 예감: 지금 켜져 있는 세포들에서 이어짐을 따라가 본다
      out.hunch = this.predict(t);
      return out;
    }
    active(t) {   // 최근에 켜진 세포와 그 세기(시간이 지나면 흐려짐)
      const a = [];
      for (let k = 0; k < this.names.length; k++) if (this.last[k] && t - this.last[k] < NOW_WIN) a.push([k, Math.exp(-(t - this.last[k]) / 30e3)]);
      return a;
    }
    expect(t) {
      const act = this.active(t), e = new Float32Array(this.names.length);
      for (const [k, s] of act) for (let j = 0; j < this.names.length; j++) e[j] += s * this.w(k, j);
      return e;
    }
    predict(t) {
      const e = this.expect(t);
      let best = null;
      for (const [n, kind] of Object.entries(HUNCH_OF)) {
        const j = this.idx(n);
        if (j < 0 || e[j] < HUNCH_AT) continue;
        if (this.last[j] && t - this.last[j] < 180e3) continue;   // 방금 켜진 건 예감하지 않는다
        if (this.hunches.some(x => x.i === j)) continue;
        if (!best || e[j] > best.s) best = { k: kind, i: j, s: e[j], at: t, until: t + HUNCH_LIFE, said: false };
      }
      if (best) { this.hunches.push(best); this.hunches = this.hunches.slice(-4); }
      return best;
    }
    // 1초마다: 지난 예감 · 행동 결과를 확인 → 놀람
    tick(t) {
      for (const h of this.hunches.filter(x => t > x.until)) {
        this.stats.miss++;
        // 틀린 예감: 그 예감을 만든 이어짐을 조금 약하게 (놀라면 더 배운다)
        for (const [k, s] of this.active(h.at + 1000)) this.Tr[k * MAX + h.i] -= 0.08 * s;
        if (h.s >= SURPRISE_AT && h.k !== "owner") this.surprises.push({ t, kind: "miss", k: h.k, text: MISS_TXT[h.k] });
        if (h.s >= SURPRISE_AT && h.k === "owner") this.surprises.push({ t, kind: "miss", k: "owner", text: null });
      }
      this.hunches = this.hunches.filter(x => t <= x.until);
      for (const o of this.outcomes.filter(x => t - x.at > OUTCOME_LIFE)) {
        let O = 0;
        for (const [tt, j] of this.seq) if (tt > o.at && tt <= o.at + OUTCOME_LIFE) O += (GOOD[this.names[j]] || 0) - (BAD[this.names[j]] || 0);
        O = Math.max(-1, Math.min(1, O));
        const d = O - o.E;
        this.V[o.a] = (this.V[o.a] || 0) + 0.3 * d;   // 기대를 결과 쪽으로 (틀린 만큼 배운다)
        if (d > 0.55) { this.surprises.push({ t, kind: "good", a: o.a, text: DID[o.a] + "는데 생각보다 좋았어" }); this.fire("기분좋음", t, "몸", 1.5); }
        else if (o.E > 0.3 && d < -0.45) this.surprises.push({ t, kind: "bad", a: o.a, text: DID[o.a] + "는데 생각보다 별로였어" });
      }
      this.outcomes = this.outcomes.filter(x => t - x.at <= OUTCOME_LIFE);
      this.surprises = this.surprises.filter(x => t - x.t < 10 * 60e3).slice(-3);
    }
    /** 몸 · 때 감각: 들어설 때 켜지고, 이어지는 동안 3분마다 다시 켜진다 */
    feel(states, t) {
      const outs = [];
      for (const [n, on] of Object.entries(states)) {
        const was = this.sense[n];
        if (on && (!was || t - was > 180e3)) { this.sense[n] = t; outs.push(this.fire(n, t, FIXED.find(f => f[0] === n)?.[1] || "몸")); }
        if (!on) delete this.sense[n];
      }
      return outs;
    }
    value(a) { return this.V[a] || 0; }   // 이 행동을 하면 좋은 일이 올 거라는 기대 (-1 ~ 1)
    values() { return ACTS.map(a => [a, this.value(a)]); }
    /** 주인 말 속 낱말에서 가장 세게 이어진 다른 낱말 */
    assoc(words, t) {
      let best = null;
      for (const w of words) {
        const i = this.idx(w); if (i < 0) continue;
        for (let j = 0; j < this.names.length; j++) {
          if (j === i || this.group[j] !== "낱말" || words.includes(this.names[j])) continue;
          const s = this.w(i, j) + this.w(j, i);
          if (s > 0.12 && (!best || s > best.s)) best = { w: this.names[j], s, from: w };
        }
      }
      return best;
    }
    hunchText(h, owner) { return h.k === "owner" ? ga(owner || "주인") + " 곧 올 것 같아" : HUNCH_TXT[h.k]; }
    missText(s, owner) { return s.k === "owner" && s.kind === "miss" ? ga(owner || "주인") + " 올 줄 알았는데 안 왔어" : s.text; }
    links(th = 0.05) { let n = 0; for (let k = 0; k < this.W.length; k++) if (Math.abs(this.W[k]) >= th) n++; return n; }

    // ---------------------------------------------------------------- 잠: 되새김 → 굳히기 → 가지치기 → 꿈
    sleep(rand = Math.random) {
      const N = this.names.length, before = this.W.slice();
      // 되새김: 오늘 하루를 차례대로 다시 틀며 흔적을 굳힌다 (같은 차례 두 번째 → 이어짐이 더 굳는다)
      const replay = this.seq.slice(-120).map(x => x[1]);
      let made = 0;
      for (let k = 0; k < N; k++) for (let j = 0; j < N; j++) {
        const kj = k * MAX + j, tr = this.Tr[kj];
        if (!tr) continue;
        const old = this.W[kj];
        this.W[kj] = Math.max(-1, Math.min(1, old + 0.7 * tr));
        if (Math.abs(old) < 0.05 && Math.abs(this.W[kj]) >= 0.05) made++;
      }
      // 고르게 하기: 모든 이어짐을 조금 낮추고 아주 약한 것은 끊는다 (잠의 가지치기)
      let cut = 0;
      for (let k = 0; k < N * MAX; k++) {
        if (!this.W[k]) continue;
        this.W[k] *= 0.96;
        if (Math.abs(this.W[k]) < 0.025) { this.W[k] = 0; cut++; }
      }
      this.Tr.fill(0);
      // 꿈: 낱말에서 시작해 이어짐을 따라 잡음 섞어 헤맨다
      const wi = []; for (let k = 0; k < N; k++) if (this.group[k] === "낱말") wi.push(k);
      let dream = null;
      if (wi.length >= 2) {
        // 오늘 켜졌던 낱말에서 시작하는 걸 좋아한다
        const today = wi.filter(k => replay.includes(k));
        let cur = (today.length ? today : wi)[Math.floor(rand() * (today.length || wi.length))];
        const path = [cur];
        for (let s = 0; s < 14; s++) {
          const ps = []; let sum = 0;
          for (let j = 0; j < N; j++) { if (j === cur) continue; const p = Math.max(0, this.W[cur * MAX + j] + this.W[j * MAX + cur]) + 0.04; ps.push([j, p]); sum += p; }
          let r = rand() * sum;
          for (const [j, p] of ps) { r -= p; if (r <= 0) { cur = j; break; } }
          path.push(cur);
        }
        const seen = [...new Set(path.filter(k => this.group[k] === "낱말"))];
        if (seen.length < 2) { const other = wi.filter(k => k !== seen[0]); seen.push(other[Math.floor(rand() * other.length)]); }
        // 그중 아직 안 이어진 두 낱말을 처음으로 잇는다
        let pair = null, pw = 1e9;
        for (let x = 0; x < seen.length; x++) for (let y = x + 1; y < seen.length; y++) {
          const s = Math.abs(this.W[seen[x] * MAX + seen[y]]) + Math.abs(this.W[seen[y] * MAX + seen[x]]);
          if (s < pw) { pw = s; pair = [seen[x], seen[y]]; }
        }
        const [a, b] = pair;
        this.W[a * MAX + b] = Math.max(this.W[a * MAX + b], 0.2); this.W[b * MAX + a] = Math.max(this.W[b * MAX + a], 0.2);
        dream = { a: this.names[a], b: this.names[b], path: path.map(k => this.names[k]), at: Date.now(), told: 0 };
        this.dreams.unshift(dream); this.dreams = this.dreams.slice(0, 8);
      }
      let d2 = 0, n2 = 0;
      for (let k = 0; k < this.W.length; k++) { const d = this.W[k] - before[k]; d2 += d * d; n2 += before[k] * before[k]; }
      this.seq = []; this.hunches = []; this.outcomes = []; this.surprises = []; this.stats.nights++;
      return { replay, made, cut, dream, change: n2 ? Math.sqrt(d2 / n2) * 100 : 100 };
    }
  }
  const SparkMod = { Spark, ACTS, FIXED, MAX, HUNCH_OF };
  if (typeof module !== "undefined" && module.exports) module.exports = SparkMod;
  else self.SparkBrain = SparkMod;
})();
