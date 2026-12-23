/* 찾아보기: 한국어 위키백과에서 낱말 뜻을 찾아 티노가 따라 말하기 좋은 한 줄로 줄인다.
 * 게임(브라우저)과 학습 자료 만들기(train/build_facts.js, node)가 같은 코드를 쓴다.
 *   Look.say(제목, 요약 글, 동음이의?) → "땅 위로 떨어지는 물방울이래" 같은 전해 들은 말 (못 줄이면 null)
 *   await Look.find("화산") → { w, say, title, url } 또는 null
 */
(function (root) {
  const MAX = 20;   // 뜻 한 줄의 글자 수(띄어쓰기 빼고) — 뇌가 한 번에 따라 말할 수 있는 만큼
  const hasJong = (c) => { const o = c.charCodeAt(0) - 0xac00; return o >= 0 && o < 11172 && o % 28 !== 0; };
  const isHan = (c) => { const o = c.charCodeAt(0); return o >= 0xac00 && o <= 0xd7a3; };
  const len = (s) => s.replace(/\s/g, "").length;

  function plain(s) {
    s = s.replace(/\r/g, "");
    for (let k = 0; k < 4; k++) s = s.replace(/\([^()]*\)|（[^（）]*）|\[[^\[\]]*\]|《[^《》]*》|〈[^〈〉]*〉/g, "");
    s = s.replace(/[「」『』“”"'‘’]/g, "").replace(/·/g, " ").replace(/[ \t]+/g, " ");
    return s.replace(/ ([,.])/g, "$1").trim();
  }
  // 따라 말할 수 있는 글자만 (한글 · 숫자 · 띄어쓰기). 다른 글자가 섞인 낱말은 뺀다
  function keepable(s) {
    return s.split(" ").filter(w => w && /^[가-힣0-9]+$/.test(w)).join(" ");
  }
  // 긴 뜻은 앞을 잘라 낸다. 한국말은 끝에 "무엇인지"가 오니까 뒤를 남긴다
  // 잘라 낸 뒤 첫 낱말이 앞말에 매달린 꼴이면(수 · 중 · 하는 · 등의 …) 거기서 자르지 않는다
  const BAD_START = /^(수|중|중의|등|등의|등을|등지에|및|또는|혹은|한|하는|된|되는|있는|없는|이상|이상의|약|편|그|이|즉|의|것|것을|것이|때|곳|데|크기|크기의|하여|해|따위)$/;
  function trimFront(s, max = MAX) {
    if (len(s) <= max) return s;
    const ws = s.split(" ");
    let first = -1;
    for (let i = 1; i < ws.length; i++) {
      const rest = ws.slice(i).join(" ");
      if (len(rest) > max) continue;
      if (first < 0) first = i;
      if (ws[i].length >= 2 && !BAD_START.test(ws[i])) return rest;
    }
    if (max === MAX) return trimFront(s, MAX + 3);
    return first > 0 ? ws.slice(first).join(" ") : ws[ws.length - 1];
  }
  // 끝말을 전해 들은 말로: 명사 → "~이래/~래", 움직씨 "~ㄴ다/~다" → "~대"
  function quote(stem, kind) {
    stem = stem.replace(/[,.\s]+$/, "");
    if (!stem) return null;
    const last = stem[stem.length - 1];
    if (kind === "noun") {
      if (!isHan(last) || /(?:[의를을에]|마다|에서)$/.test(stem.split(" ").pop()) && stem.split(" ").pop().length >= 2) return null;
      return (stem + (hasJong(last) ? "이래" : "래")).replace(/이다래$/, "이래");
    }
    if (/다$/.test(stem)) return stem.slice(0, -1) + "대";
    return null;
  }

  function say(title, text, disambig) {
    if (!text) return null;
    let s = plain(text);
    const t = plain(title || "");
    if (disambig) {   // 동음이의: "눈(目)은 ... 이다." 줄마다 보통 풀이로 먼저, 안 되면 "비: ... 물방울" 꼴
      for (const ln of String(text).split("\n").slice(0, 8)) {
        if (/다른\s*뜻|가리킨다\.?$|다음과 같다/.test(ln)) continue;
        const r = say(title, ln, false);
        if (r) return r;
      }
      const lines = s.split(/\n|(?=\s[가-힣]{1,8}\s?:\s)/);
      const ln = lines.map(x => x.trim()).find(x => /^[가-힣0-9 ]{1,12}\s?:\s?.{4,}/.test(x));
      if (!ln) return null;
      let d = ln.replace(/^[^:]*:\s*/, "").split(/[.。]/)[0];
      d = keepable(d.replace(/,/g, ","));
      if (len(d) < 3) return null;
      return quote(trimFront(d), "noun");
    }
    s = s.split("\n")[0];
    // 첫 문장
    const sm = s.match(/^.*?(?:다|요)\.(?=\s|$)/);
    let sen = (sm ? sm[0] : s).replace(/\.$/, "");
    sen = sen.replace(/(?:으로|로)\s*이\s*문서에서는.*$/, "");
    // 임자말 떼기: "X는 / X은" (또는 · 혹은 은 건너뜀)
    let pred = null;
    const re = /([가-힣A-Za-z0-9]+)(은|는)\s/g;
    let m;
    while ((m = re.exec(sen))) {
      if (/^(또|혹|이|그|저|이것|그것)$/.test(m[1])) continue;
      pred = sen.slice(m.index + m[0].length);
      break;
    }
    if (pred == null) return null;
    pred = pred.replace(/\s+/g, " ").trim();
    let stem = null, kind = "noun", c;
    if ((c = pred.match(/^(.+?)(?:을|를)\s*(?:말한다|가리킨다|뜻한다|이른다|일컫는다|통틀어\s*이르는\s*말이다|이르는\s*말이다)/))) stem = c[1];
    else if ((c = pred.match(/^(.+?[가-힣])\s*(?:이다|이며|이고|이자|이었다|입니다|이었으며)(?=[\s,.]|$)/))) stem = c[1];
    else if ((c = pred.match(/^(.+?[가-힣])(?:였다|였으며)(?=[\s,.]|$)/)) && !hasJong(c[1].slice(-1)) && !/[하되]$/.test(c[1])) stem = c[1];
    else if ((c = pred.match(/^(.+?[가-힣])다(?=[\s,.]|$)/)) && !hasJong(c[1].slice(-1)) && !/[하되이]$|마$|(?:^|\s)(?:크|작|예쁘|바쁘|기쁘|아프|나쁘|슬프|고프|빠르|다르|모르|부르|이르|흐르|가르|오르|자르|마르|고르|누르|기르|쓰|끄|뜨|따르)$/.test(c[1])) stem = c[1];
    else if (c && /(?:^|\s)(?:크|작|예쁘|바쁘|기쁘|아프|나쁘|슬프|빠르|다르)$/.test(c[1])) { stem = c[1] + "다"; kind = "verb"; }
    else if (/다$/.test(pred)) { stem = pred; kind = "verb"; }
    else { stem = pred; kind = "noun"; }
    stem = keepable(stem.replace(/,\s*/g, ", ").replace(/,/g, " ,").replace(/ ,/g, ","));
    stem = stem.replace(/,/g, "");
    if (len(stem) < 2) return null;
    stem = trimFront(stem);
    if (len(stem) < 2 || len(stem) > MAX + 4) return null;
    return quote(stem, kind);
  }

  const API = "https://ko.wikipedia.org/w/api.php?format=json&formatversion=2&origin=*&action=query&redirects=1&prop=extracts|pageprops&exintro=1&explaintext=1&ppprop=disambiguation";
  async function get(u, fetchFn) {
    const r = await (fetchFn || fetch)(u, { headers: { "Api-User-Agent": "tiny-pet-game/0.1 (educational toy)" } });
    if (!r.ok) throw new Error("위키백과 " + r.status);
    return r.json();
  }
  function fromPage(p) {
    if (!p || p.missing || !p.extract) return null;
    const dis = !!(p.pageprops && "disambiguation" in p.pageprops);
    const s = say(p.title, p.extract, dis);
    return s ? { title: p.title, say: s, url: "https://ko.wikipedia.org/wiki/" + encodeURIComponent(p.title.replace(/ /g, "_")) } : null;
  }
  // 낱말 하나 찾기: 제목 그대로 → 없으면 검색 첫 결과
  async function find(word, fetchFn) {
    const w = String(word).trim();
    if (!w) return null;
    let d = await get(API + "&titles=" + encodeURIComponent(w), fetchFn);
    let p = d.query && d.query.pages && d.query.pages[0];
    let f = fromPage(p);
    if (!f) {
      d = await get(API.replace("&redirects=1", "&redirects=1&generator=search&gsrlimit=1&gsrsearch=" + encodeURIComponent(w)), fetchFn);
      p = d.query && d.query.pages && d.query.pages[0];
      // 검색 결과는 낱말이 제목에 들어 있을 때만 (지어낸 말에 엉뚱한 글을 집어 오지 않게)
      const sq = (x) => String(x || "").replace(/\s/g, "").toLowerCase();
      f = p && (sq(p.title).includes(sq(w)) || sq(w).includes(sq(p.title))) ? fromPage(p) : null;
    }
    return f ? Object.assign({ w }, f) : null;
  }
  // 여러 낱말을 한 번에(학습 자료 만들 때): 20개씩
  async function findMany(words, fetchFn) {
    const out = {};
    for (let i = 0; i < words.length; i += 20) {
      const part = words.slice(i, i + 20);
      const d = await get(API + "&exlimit=20&titles=" + encodeURIComponent(part.join("|")), fetchFn);
      const back = {};
      for (const r of (d.query.redirects || []).concat(d.query.normalized || [])) back[r.to] = (back[r.to] || []).concat(back[r.from] || [r.from]);
      for (const p of d.query.pages || []) {
        const f = fromPage(p);
        if (!f) continue;
        for (const w of (back[p.title] || [p.title])) if (part.includes(w)) out[w] = f;
        if (part.includes(p.title)) out[p.title] = f;
      }
    }
    return out;
  }

  const Look = { say, find, findMany, MAX };
  root.Look = Look;
  if (typeof module !== "undefined" && module.exports) module.exports = Look;
})(typeof self !== "undefined" ? self : typeof window !== "undefined" ? window : globalThis);
