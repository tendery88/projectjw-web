/* 가나디 생각주머니 — 아주 작은 GPT를 브라우저에서 돌리고 학습한다.
 * train/train.py 의 GPT 와 계산이 똑같다(층 정규화 앞, 편향 없는 선형, tanh GELU, 묶인 글자 표).
 * 창(window) · 일꾼(worker) · node 어디서든 쓴다.
 */
(function (root) {
  "use strict";

  // ------------------------------------------------------------ 토큰
  class Tok {
    constructor(vocab) {
      this.vocab = vocab;
      this.idx = new Map(vocab.map((t, i) => [t, i]));
      this.PAD = this.idx.get("{패드}");
      this.END = this.idx.get("{끝}");
      this.ME = this.idx.get("{나}");
      this.nTags = vocab.findIndex(t => t[0] !== "{");
      this.acts = new Set(vocab.map((t, i) => t.startsWith("{할일:") ? i : -1).filter(i => i >= 0));   // 생각 끝에 붙는 할 일
      const r = (a, b) => [this.idx.get(String.fromCharCode(a)), this.idx.get(String.fromCharCode(b))];
      [this.cho0, this.cho1] = r(0x1100, 0x1112);
      [this.jung0, this.jung1] = r(0x1161, 0x1175);
      [this.jong0, this.jong1] = r(0x11a8, 0x11c2);
    }
    encode(s) {
      const out = [];
      const re = /\{[^}]*\}/g;
      let pos = 0, m;
      while ((m = re.exec(s))) {
        this._text(s.slice(pos, m.index), out);
        const t = this.idx.get(m[0]);
        if (t === undefined) throw new Error("모르는 꼬리표 " + m[0]);
        out.push(t);
        pos = re.lastIndex;
      }
      this._text(s.slice(pos), out);
      return out;
    }
    _text(s, out) {
      for (const c of s.toLowerCase().normalize("NFD")) {
        const t = this.idx.get(c);
        if (t !== undefined) out.push(t);
      }
    }
    decode(ids) { return ids.map(i => this.vocab[i]).join("").normalize("NFC"); }
    isCho(t) { return t >= this.cho0 && t <= this.cho1; }
    isJung(t) { return t >= this.jung0 && t <= this.jung1; }
    isJong(t) { return t >= this.jong0 && t <= this.jong1; }
    /** prev 다음에 나와도 되는가: 초성 뒤엔 중성만, 종성은 중성 바로 뒤에만, 꼬리표는 {끝}만(생각할 때는 {할일:X}도) */
    allowed(prev, t, acts) {
      if (this.isCho(prev)) return this.isJung(t);
      if (t < this.nTags) return t === this.END || (!!acts && this.acts.has(t));
      if (this.isJung(t)) return false;
      if (this.isJong(t)) return this.isJung(prev);
      return true;
    }
  }

  // ------------------------------------------------------------ 반 정밀도 풀기
  function halfToFloat(buf) {
    const h = new Uint16Array(buf), f = new Float32Array(h.length);
    for (let i = 0; i < h.length; i++) {
      const x = h[i], s = x & 0x8000 ? -1 : 1, e = (x >> 10) & 31, m = x & 1023;
      f[i] = e === 0 ? s * m * 5.960464477539063e-8 : e === 31 ? (m ? NaN : s * Infinity) : s * Math.pow(2, e - 15) * (1 + m / 1024);
    }
    return f;
  }

  // ------------------------------------------------------------ 행렬 셈
  // C[n,m] (+)= A[n,k] · W[k,m]
  function mm(C, A, W, n, k, m, acc) {
    if (!acc) C.fill(0, 0, n * m);
    for (let i = 0; i < n; i++) {
      const ci = i * m, ai = i * k;
      for (let p = 0; p < k; p++) {
        const a = A[ai + p];
        if (a === 0) continue;
        const wp = p * m;
        for (let j = 0; j < m; j++) C[ci + j] += a * W[wp + j];
      }
    }
  }
  // dW[k,m] += Aᵀ · dC
  function mmGradW(dW, A, dC, n, k, m) {
    for (let i = 0; i < n; i++) {
      const ci = i * m, ai = i * k;
      for (let p = 0; p < k; p++) {
        const a = A[ai + p];
        if (a === 0) continue;
        const wp = p * m;
        for (let j = 0; j < m; j++) dW[wp + j] += a * dC[ci + j];
      }
    }
  }
  // dA[n,k] (+)= dC · Wᵀ
  function mmGradA(dA, dC, W, n, k, m, acc) {
    for (let i = 0; i < n; i++) {
      const ci = i * m, ai = i * k;
      for (let p = 0; p < k; p++) {
        const wp = p * m;
        let s = 0;
        for (let j = 0; j < m; j++) s += dC[ci + j] * W[wp + j];
        dA[ai + p] = acc ? dA[ai + p] + s : s;
      }
    }
  }
  function layernorm(out, mean, rstd, x, w, b, n, d) {
    for (let i = 0; i < n; i++) {
      const o = i * d;
      let mu = 0;
      for (let j = 0; j < d; j++) mu += x[o + j];
      mu /= d;
      let v = 0;
      for (let j = 0; j < d; j++) { const t = x[o + j] - mu; v += t * t; }
      const r = 1 / Math.sqrt(v / d + 1e-5);
      if (mean) { mean[i] = mu; rstd[i] = r; }
      for (let j = 0; j < d; j++) out[o + j] = (x[o + j] - mu) * r * w[j] + b[j];
    }
  }
  function layernormBack(dx, dw, db, dout, x, mean, rstd, w, n, d) {
    for (let i = 0; i < n; i++) {
      const o = i * d, mu = mean[i], r = rstd[i];
      let s1 = 0, s2 = 0;
      for (let j = 0; j < d; j++) {
        const xh = (x[o + j] - mu) * r, dxh = dout[o + j] * w[j];
        dw[j] += dout[o + j] * xh; db[j] += dout[o + j];
        s1 += dxh; s2 += dxh * xh;
      }
      s1 /= d; s2 /= d;
      for (let j = 0; j < d; j++) {
        const xh = (x[o + j] - mu) * r;
        dx[o + j] += r * (dout[o + j] * w[j] - s1 - xh * s2);
      }
    }
  }
  const GC = Math.sqrt(2 / Math.PI);
  function gelu(y, x, n) {
    for (let i = 0; i < n; i++) { const v = x[i]; y[i] = 0.5 * v * (1 + Math.tanh(GC * (v + 0.044715 * v * v * v))); }
  }
  function geluBack(dx, x, dy, n) {
    for (let i = 0; i < n; i++) {
      const v = x[i], t = Math.tanh(GC * (v + 0.044715 * v * v * v));
      dx[i] = dy[i] * (0.5 * (1 + t) + 0.5 * v * (1 - t * t) * GC * (1 + 3 * 0.044715 * v * v));
    }
  }

  // ------------------------------------------------------------ 모델
  class GPT {
    constructor(meta, tok) {
      const c = meta.cfg;
      this.V = c.V; this.T = c.T; this.d = c.d; this.L = c.L; this.H = c.H;
      this.order = meta.order; this.shapes = meta.shapes;
      this.tok = tok;
      this.p = {};
    }
    load(buf) {   // 반 정밀도 한 덩어리 → 판마다 Float32Array
      const all = halfToFloat(buf);
      let o = 0;
      this.order.forEach((name, i) => {
        const n = this.shapes[i].reduce((a, b) => a * b, 1);
        this.p[name] = all.slice(o, o + n);
        o += n;
      });
      if (o !== all.length) throw new Error("뇌 크기가 맞지 않음 " + o + " / " + all.length);
      this.adam = null;
      return this;
    }
    exportHalf() {   // 저장용: 다시 반 정밀도로
      let n = 0;
      for (const k of this.order) n += this.p[k].length;
      const out = new Uint16Array(n), f = new Float32Array(1), u = new Uint32Array(f.buffer);
      let o = 0;
      for (const k of this.order) for (const v of this.p[k]) {
        f[0] = v; const x = u[0];
        const s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 127 + 15, m = x & 0x7fffff;
        out[o++] = e <= 0 ? s | (e < -10 ? 0 : ((m | 0x800000) >> (1 - e + 13))) : e >= 31 ? s | 0x7c00 : s | (e << 10) | (m >> 13);
      }
      return out.buffer;
    }

    // ---------------- 말하기 (한 토큰씩, 앞 계산은 K/V로 기억)
    newCache() {
      const { L, T, d } = this;
      return { n: 0, K: Array.from({ length: L }, () => new Float32Array(T * d)), Vv: Array.from({ length: L }, () => new Float32Array(T * d)) };
    }
    step(cache, t) {
      const { d, H, L, V } = this, hd = d / H, pos = cache.n, P = this.p;
      if (pos >= this.T) throw new Error("문맥이 너무 김");
      const x = new Float32Array(d), xn = new Float32Array(d), qkv = new Float32Array(3 * d), att = new Float32Array(d),
        a = new Float32Array(d), h = new Float32Array(4 * d), g = new Float32Array(4 * d), sc = new Float32Array(pos + 1);
      for (let j = 0; j < d; j++) x[j] = P.wte[t * d + j] + P.wpe[pos * d + j];
      for (let l = 0; l < L; l++) {
        layernorm(xn, null, null, x, P[`b${l}.ln1.w`], P[`b${l}.ln1.b`], 1, d);
        mm(qkv, xn, P[`b${l}.qkv`], 1, d, 3 * d);
        const K = cache.K[l], Vv = cache.Vv[l];
        K.set(qkv.subarray(d, 2 * d), pos * d);
        Vv.set(qkv.subarray(2 * d, 3 * d), pos * d);
        const s = 1 / Math.sqrt(hd);
        for (let hh = 0; hh < H; hh++) {
          const ho = hh * hd;
          let mx = -1e30;
          for (let j = 0; j <= pos; j++) {
            let v = 0;
            for (let e = 0; e < hd; e++) v += qkv[ho + e] * K[j * d + ho + e];
            sc[j] = v * s; if (sc[j] > mx) mx = sc[j];
          }
          let sum = 0;
          for (let j = 0; j <= pos; j++) { sc[j] = Math.exp(sc[j] - mx); sum += sc[j]; }
          for (let e = 0; e < hd; e++) {
            let v = 0;
            for (let j = 0; j <= pos; j++) v += sc[j] * Vv[j * d + ho + e];
            att[ho + e] = v / sum;
          }
        }
        mm(a, att, P[`b${l}.proj`], 1, d, d);
        for (let j = 0; j < d; j++) x[j] += a[j];
        layernorm(xn, null, null, x, P[`b${l}.ln2.w`], P[`b${l}.ln2.b`], 1, d);
        mm(h, xn, P[`b${l}.fc`], 1, d, 4 * d);
        gelu(g, h, 4 * d);
        mm(a, g, P[`b${l}.fc2`], 1, 4 * d, d);
        for (let j = 0; j < d; j++) x[j] += a[j];
      }
      layernorm(xn, null, null, x, P["lnf.w"], P["lnf.b"], 1, d);
      const lg = new Float32Array(V);
      for (let v = 0; v < V; v++) { let s = 0; for (let j = 0; j < d; j++) s += xn[j] * P.wte[v * d + j]; lg[v] = s; }
      cache.n++;
      return lg;
    }
    /** ctx(꼬리표 문자열)에 이어서 {끝}까지 말한다. */
    say(ctx, opt = {}) {
      const temp = opt.temp ?? 0.7, maxn = opt.max ?? 60, rnd = opt.rand || Math.random, tok = this.tok, acts = !!opt.acts;
      let ids = tok.encode(ctx);
      if (ids.length > this.T - maxn) ids = ids.slice(ids.length - (this.T - maxn));
      const cache = this.newCache();
      let lg;
      for (const t of ids) lg = this.step(cache, t);
      const out = [];
      let prev = ids[ids.length - 1], lp = 0;
      for (let k = 0; k < maxn && cache.n < this.T; k++) {
        let mx = -1e30;
        for (let v = 0; v < this.V; v++) {
          if (!tok.allowed(prev, v, acts)) lg[v] = -1e30;
          else if (lg[v] > mx) mx = lg[v];
        }
        let sum = 0;
        const pr = new Float32Array(this.V);
        for (let v = 0; v < this.V; v++) if (lg[v] > -1e29) { pr[v] = Math.exp((lg[v] - mx) / temp); sum += pr[v]; }
        let n;
        if (opt.greedy) { n = 0; for (let v = 1; v < this.V; v++) if (pr[v] > pr[n]) n = v; }
        else { let r = rnd() * sum; n = 0; for (; n < this.V - 1; n++) { r -= pr[n]; if (r <= 0) break; } }
        lp += Math.log(pr[n] / sum);
        if (n === tok.END) break;
        out.push(n); prev = n;
        if (acts && tok.acts.has(n)) break;   // 할 일을 정했으면 생각 끝
        lg = this.step(cache, n);
      }
      return { text: tok.decode(out), ids: out, logp: lp };
    }

    // ---------------- 학습 (한 줄씩 앞 · 뒤 계산, 기울기는 g에 모은다)
    zeroGrads() {
      if (!this.g) { this.g = {}; for (const k of this.order) this.g[k] = new Float32Array(this.p[k].length); }
      else for (const k of this.order) this.g[k].fill(0);
    }
    /** ids 한 줄, 대답 토큰만 센다(from 위치부터). 손실 합과 센 토큰 수를 돌려준다. */
    lossBack(ids, from, wscale = 1) {
      const { d, H, L, V } = this, hd = d / H, n = ids.length - 1, P = this.p, G = this.g;
      if (n < 1) return { loss: 0, cnt: 0 };
      const F = (k) => new Float32Array(k);
      const xs = [F(n * d)];   // 층마다 들어가는 x
      for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) xs[0][i * d + j] = P.wte[ids[i] * d + j] + P.wpe[i * d + j];
      const S = [];            // 층마다 저장
      let x = xs[0];
      const sc = 1 / Math.sqrt(hd);
      for (let l = 0; l < L; l++) {
        const s = { xn: F(n * d), m1: F(n), r1: F(n), qkv: F(n * 3 * d), p: F(H * n * n), att: F(n * d),
          x1: F(n * d), xn2: F(n * d), m2: F(n), r2: F(n), h: F(n * 4 * d), gg: F(n * 4 * d) };
        layernorm(s.xn, s.m1, s.r1, x, P[`b${l}.ln1.w`], P[`b${l}.ln1.b`], n, d);
        mm(s.qkv, s.xn, P[`b${l}.qkv`], n, d, 3 * d);
        for (let hh = 0; hh < H; hh++) {
          const ho = hh * hd, pb = hh * n * n;
          for (let i = 0; i < n; i++) {
            let mx = -1e30;
            for (let j = 0; j <= i; j++) {
              let v = 0;
              for (let e = 0; e < hd; e++) v += s.qkv[i * 3 * d + ho + e] * s.qkv[j * 3 * d + d + ho + e];
              s.p[pb + i * n + j] = v * sc; if (v * sc > mx) mx = v * sc;
            }
            let sum = 0;
            for (let j = 0; j <= i; j++) { const e = Math.exp(s.p[pb + i * n + j] - mx); s.p[pb + i * n + j] = e; sum += e; }
            for (let j = 0; j <= i; j++) s.p[pb + i * n + j] /= sum;
            for (let e = 0; e < hd; e++) {
              let v = 0;
              for (let j = 0; j <= i; j++) v += s.p[pb + i * n + j] * s.qkv[j * 3 * d + 2 * d + ho + e];
              s.att[i * d + ho + e] = v;
            }
          }
        }
        mm(s.x1, s.att, P[`b${l}.proj`], n, d, d);
        for (let i = 0; i < n * d; i++) s.x1[i] += x[i];
        layernorm(s.xn2, s.m2, s.r2, s.x1, P[`b${l}.ln2.w`], P[`b${l}.ln2.b`], n, d);
        mm(s.h, s.xn2, P[`b${l}.fc`], n, d, 4 * d);
        gelu(s.gg, s.h, n * 4 * d);
        const x2 = F(n * d);
        mm(x2, s.gg, P[`b${l}.fc2`], n, 4 * d, d);
        for (let i = 0; i < n * d; i++) x2[i] += s.x1[i];
        S.push(s); xs.push(x2); x = x2;
      }
      const xf = F(n * d), mf = F(n), rf = F(n);
      layernorm(xf, mf, rf, x, P["lnf.w"], P["lnf.b"], n, d);
      // 손실
      let cnt = 0;
      for (let i = from - 1; i < n; i++) cnt++;
      const dlg = F(n * V);
      let loss = 0;
      for (let i = Math.max(0, from - 1); i < n; i++) {
        const lg = new Float32Array(V);
        let mx = -1e30;
        for (let v = 0; v < V; v++) { let s = 0; for (let j = 0; j < d; j++) s += xf[i * d + j] * P.wte[v * d + j]; lg[v] = s; if (s > mx) mx = s; }
        let sum = 0;
        for (let v = 0; v < V; v++) { lg[v] = Math.exp(lg[v] - mx); sum += lg[v]; }
        const y = ids[i + 1];
        loss -= Math.log(lg[y] / sum);
        for (let v = 0; v < V; v++) dlg[i * V + v] = (lg[v] / sum - (v === y ? 1 : 0)) * wscale;
      }
      if (wscale === 0) return { loss, cnt };   // 손실만 잴 때
      // 뒤로
      const dxf = F(n * d);   // 묶인 글자 표: dxf = dlg · wte,  dwte += dlgᵀ · xf
      for (let i = 0; i < n; i++) for (let v = 0; v < V; v++) {
        const gv = dlg[i * V + v];
        if (gv === 0) continue;
        const wo = v * d, xo = i * d;
        for (let j = 0; j < d; j++) { dxf[xo + j] += gv * P.wte[wo + j]; G.wte[wo + j] += gv * xf[xo + j]; }
      }
      let dx = F(n * d);
      layernormBack(dx, G["lnf.w"], G["lnf.b"], dxf, x, mf, rf, P["lnf.w"], n, d);
      for (let l = L - 1; l >= 0; l--) {
        const s = S[l], xin = xs[l];
        // MLP
        mmGradW(G[`b${l}.fc2`], s.gg, dx, n, 4 * d, d);
        const dg = F(n * 4 * d);
        mmGradA(dg, dx, P[`b${l}.fc2`], n, 4 * d, d, false);
        const dh = F(n * 4 * d);
        geluBack(dh, s.h, dg, n * 4 * d);
        mmGradW(G[`b${l}.fc`], s.xn2, dh, n, d, 4 * d);
        const dxn2 = F(n * d);
        mmGradA(dxn2, dh, P[`b${l}.fc`], n, d, 4 * d, false);
        const dx1 = dx.slice();
        layernormBack(dx1, G[`b${l}.ln2.w`], G[`b${l}.ln2.b`], dxn2, s.x1, s.m2, s.r2, P[`b${l}.ln2.w`], n, d);
        // 주의
        mmGradW(G[`b${l}.proj`], s.att, dx1, n, d, d);
        const datt = F(n * d);
        mmGradA(datt, dx1, P[`b${l}.proj`], n, d, d, false);
        const dqkv = F(n * 3 * d);
        const dp = new Float32Array(n);
        for (let hh = 0; hh < H; hh++) {
          const ho = hh * hd, pb = hh * n * n;
          for (let i = 0; i < n; i++) {
            let dot = 0;
            for (let j = 0; j <= i; j++) {
              let v = 0;
              for (let e = 0; e < hd; e++) v += datt[i * d + ho + e] * s.qkv[j * 3 * d + 2 * d + ho + e];
              dp[j] = v;
              const pij = s.p[pb + i * n + j];
              dot += pij * v;
              for (let e = 0; e < hd; e++) dqkv[j * 3 * d + 2 * d + ho + e] += pij * datt[i * d + ho + e];
            }
            for (let j = 0; j <= i; j++) {
              const ds = s.p[pb + i * n + j] * (dp[j] - dot) * sc;
              if (ds === 0) continue;
              for (let e = 0; e < hd; e++) {
                dqkv[i * 3 * d + ho + e] += ds * s.qkv[j * 3 * d + d + ho + e];
                dqkv[j * 3 * d + d + ho + e] += ds * s.qkv[i * 3 * d + ho + e];
              }
            }
          }
        }
        mmGradW(G[`b${l}.qkv`], s.xn, dqkv, n, d, 3 * d);
        const dxn = F(n * d);
        mmGradA(dxn, dqkv, P[`b${l}.qkv`], n, d, 3 * d, false);
        const dx0 = dx1.slice();
        layernormBack(dx0, G[`b${l}.ln1.w`], G[`b${l}.ln1.b`], dxn, xin, s.m1, s.r1, P[`b${l}.ln1.w`], n, d);
        dx = dx0;
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) {
        G.wte[ids[i] * d + j] += dx[i * d + j];
        G.wpe[i * d + j] += dx[i * d + j];
      }
      return { loss, cnt };
    }
    /** AdamW 한 걸음 (기울기 자르기 포함) */
    adamStep(lr, scale = 1, wd = 0.0, clip = 1.0, only = null) {
      if (!this.adam) { this.adam = { t: 0, m: {}, v: {} }; for (const k of this.order) { this.adam.m[k] = new Float32Array(this.p[k].length); this.adam.v[k] = new Float32Array(this.p[k].length); } }
      const A = this.adam, b1 = 0.9, b2 = 0.95;
      let nrm = 0;
      for (const k of this.order) for (const v of this.g[k]) nrm += (v * scale) * (v * scale);
      nrm = Math.sqrt(nrm);
      const c = nrm > clip ? clip / nrm : 1;
      A.t++;
      const bc1 = 1 - Math.pow(b1, A.t), bc2 = 1 - Math.pow(b2, A.t);
      for (const k of this.order) {
        if (only && !only.test(k)) continue;
        const p = this.p[k], g = this.g[k], m = A.m[k], v = A.v[k], decay = p.length > 4096 && k !== "wpe" ? wd : 0;
        for (let i = 0; i < p.length; i++) {
          const gi = g[i] * scale * c;
          m[i] = b1 * m[i] + (1 - b1) * gi;
          v[i] = b2 * v[i] + (1 - b2) * gi * gi;
          p[i] -= lr * ((m[i] / bc1) / (Math.sqrt(v[i] / bc2) + 1e-8) + decay * p[i]);
        }
      }
      return nrm;
    }
    /** 모멘텀 SGD 한 걸음: 기울기가 있는 연결만 움직인다(잠 학습용, 원래 능력을 덜 흔든다). anchor>0 이면 원래 뇌 쪽으로 당긴다. */
    sgdStep(lr, scale = 1, clip = 1.0, anchor = 0) {
      if (!this.sgd) { this.sgd = { m: {}, p0: {} }; for (const k of this.order) { this.sgd.m[k] = new Float32Array(this.p[k].length); this.sgd.p0[k] = this.p[k].slice(); } }
      let nrm = 0;
      for (const k of this.order) for (const v of this.g[k]) nrm += (v * scale) * (v * scale);
      nrm = Math.sqrt(nrm);
      const c = nrm > clip ? clip / nrm : 1;
      for (const k of this.order) {
        const p = this.p[k], g = this.g[k], m = this.sgd.m[k], p0 = this.sgd.p0[k];
        for (let i = 0; i < p.length; i++) {
          m[i] = 0.9 * m[i] + g[i] * scale * c;
          p[i] -= lr * m[i];
          if (anchor) p[i] -= anchor * (p[i] - p0[i]);
        }
      }
      return nrm;
    }
    /** 장면(꼬리표 문자열) + 대답으로 학습 예시 만들기 */
    example(ctx, reply) {
      let a = this.tok.encode(ctx), b = this.tok.encode(reply + "{끝}");
      if (a.length + b.length > this.T) a = a.slice(a.length + b.length - this.T);
      return { ids: a.concat(b), from: a.length };
    }
    /** 예시 묶음으로 한 걸음 */
    trainStep(batch, lr) {
      this.zeroGrads();
      let loss = 0, cnt = 0;
      for (const ex of batch) { const r = this.lossBack(ex.ids, ex.from); loss += r.loss; cnt += r.cnt; }
      const nrm = this.adamStep(lr, 1 / Math.max(1, cnt));
      return { loss: loss / Math.max(1, cnt), norm: nrm };
    }
  }

  function rng(seed) {   // 정해진 순서로 섞기
    let s = seed >>> 0 || 1;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  /* 잠자며 배우기
   *  pos: [[장면, 대답, 무게]] 칭찬받은 말 · 배운 말
   *  neg: [[장면, 대답]] 꾸중 들은 말 (확률을 조금 낮춘다)
   *  replay: [[장면, 대답]] 원래 알던 말 (잊지 않게 섞는다)
   */
  function sleepTrain(gpt, m, onProg) {
    gpt.adam = null; gpt.sgd = null;
    const R = rng(m.seed || 7);
    const pos = m.pos.map(([c, r, w]) => Object.assign(gpt.example(c, r), { w: w || 1 }));
    const neg = m.neg.map(([c, r]) => gpt.example(c, r));
    const rep = m.replay.map(([c, r]) => gpt.example(c, r.replace("{끝}", "")));
    const steps = m.steps, lr = m.lr || 4e-4, t0 = Date.now();
    const measure = () => {
      let L = 0, n = 0;
      for (const ex of pos.slice(0, 8)) { const r = gpt.lossBack(ex.ids, ex.from, 0); L += r.loss; n += r.cnt; }
      return n ? L / n : null;
    };
    if (onProg) onProg({ step: 0, steps, loss: measure(), dream: null, sec: 0 });
    for (let s = 0; s < steps; s++) {
      gpt.zeroGrads();
      let cnt = 0;
      const batch = [];
      const np = m.posPer || 2, nr = m.repPer || 6;
      for (let k = 0; k < Math.min(np, pos.length); k++) batch.push(pos[Math.floor(R() * pos.length)]);
      for (let k = 0; k < nr; k++) batch.push(rep[Math.floor(R() * rep.length)]);
      for (const ex of batch) cnt += gpt.lossBack(ex.ids, ex.from, ex.w || 1).cnt;
      if (neg.length && s % 2 === 0) { const ex = neg[Math.floor(R() * neg.length)]; gpt.lossBack(ex.ids, ex.from, -0.3); }
      const cur = lr * (s < 3 ? (s + 1) / 3 : 1) * (0.3 + 0.7 * (1 - s / steps));
      if (m.opt === "sgd") gpt.sgdStep(cur, 1 / Math.max(1, cnt), 1.0, m.anchor || 0);
      else gpt.adamStep(cur, 1 / Math.max(1, cnt), 0, 1.0, m.only ? new RegExp(m.only) : null);
      if (onProg && (s % 3 === 2 || s === steps - 1)) {
        const dream = m.dreamCtx ? gpt.say(m.dreamCtx, { temp: 1.0, max: 30, rand: R }).text : null;
        onProg({ step: s + 1, steps, loss: measure(), dream, sec: (Date.now() - t0) / 1000 });
      }
    }
  }

  const Mind = { Tok, GPT, halfToFloat, sleepTrain, rng };
  root.Mind = Mind;
  if (typeof module !== "undefined" && module.exports) module.exports = Mind;
})(typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : globalThis);
