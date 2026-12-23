/* 생각주머니(아기 티라노 · 옛 가나디) — 게임 쪽.
 * 뇌(작은 GPT)는 worker.js에서 돈다. 여기서는 상태 · 기억 · 장면 꼬리표를 만들어 뇌에게 묻고, 잠잘 때 배울 것을 넘긴다.
 */
{
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const now = () => Date.now();
const Q = new URLSearchParams(location.search);
const FAST = +(Q.get("speed") || 1);          // 시험용: 시간 배속

const STAGES = ["egg", "babble", "baby", "kid", "adult"];
const STAGE_KO = { egg: "알", babble: "옹알이", baby: "아기", kid: "어린이", adult: "어른" };
const STAGE_SLEEPS = { babble: 0, baby: 1, kid: 3, adult: 6 };   // 이만큼 자면 그 단계
const BRAIN_FILE = { babble: "babble", baby: "baby", kid: "kid", adult: "adult" };
const REPLAY_FILE = { babble: "baby", baby: "baby", kid: "kid", adult: "adult" };
const PET_SIZE = { babble: 30, baby: 32, kid: 36, adult: 39 };   // 화면 칸 너비 중 몸 너비(%) — 걷기 끝 막기
// 도트 그림(img/s): 단계 그림 넷(알 · 갓난 · 아기 · 어린이 · 어른, a/b 두 칸) + 표정 그림 둘(A 시트 키 47 · F 시트 키 38)
const BODY = { babble: 34, baby: 36, kid: 41, adult: 44 };          // 단계 그림의 키(도트). 화면 높이 = 96도트로 그린다
const STAGE_IMG = { babble: "newborn", baby: "baby", kid: "kid", adult: "adult" };
const SPR_H = { adult_a: 44, adult_b: 45, angry: 47, baby_a: 36, baby_b: 36, bath: 40, curious: 40, eat: 47, egg_a: 25, egg_b: 26, happy: 49,
  hungry: 41, idle: 47, kid_a: 41, kid_b: 41, love: 38, med: 37, newborn_a: 34, newborn_b: 34, pet: 40, play: 39, proud: 40, sad: 47, sick: 47,
  sleep: 47, sulky: 38, surprised: 40, talk: 38, think: 50, wave: 38 };
const SHEET_A = new Set(["idle", "happy", "eat", "sleep", "sad", "sick", "angry", "think"]);
const stageFor = (sleeps) => sleeps >= 6 ? "adult" : sleeps >= 3 ? "kid" : sleeps >= 1 ? "baby" : "babble";

const FACE = {   // "@" = 지금 단계의 서 있는 그림(두 칸 번갈아)
  idle: ["@"], happy: ["happy", "proud"], love: ["love"], pet: ["pet"], hungry: ["hungry"], eat: ["eat"], sleep: ["sleep"], sleepy: ["sleep"],
  sad: ["sad"], scold: ["sad", "sulky"], curious: ["curious", "think"], sick: ["sick"], play: ["play"], bath: ["bath"], med: ["med"],
  wave: ["wave"], sulky: ["sulky", "angry"], talk: ["talk"], hatch: ["surprised"],
};

// ------------------------------------------------------------ 저장
const KEY = "ganadi-mind.save.v1";
function fresh() {
  return { v: 1, born: now(), stage: "egg", sleeps: 0, full: 70, joy: 70, energy: 80, clean: 100, bond: 10, sick: false,
    poops: 0, poopAt: 0, badSince: 0, mem: { pet: "티노", like: pick(["공", "고구마", "치즈", "담요", "사과", "산책", "고기 뼈", "딸기"]) },
    diary: [], learned: [], dreams: [], last: now(), asleep: false, prev: null, eggTaps: 0, relearn: false, talks: 0,
    thoughts: [], pending: null };
}
let S;
function load() {
  const hot = window.claude?.hot?.data;
  if (hot && hot.v === 1) return patch(hot);
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1 && !Q.has("fresh")) return patch(s); } catch (e) {}
  return fresh();
}
function patch(s) {   // 예전 저장에 없던 칸
  s.thoughts = s.thoughts || [];
  if (s.pending === undefined) s.pending = null;
  if (s.mem && s.mem.pet === "가나디") s.mem.pet = "티노";   // v5: 강아지 가나디 → 아기 티라노 티노
  return s;
}
function save() {
  S.last = now();
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
}
window.claude?.hot?.snapshot?.(() => S);

// 뇌 무게는 크니까 IndexedDB에
const idb = {
  db: null,
  open() {
    return new Promise((res) => {
      try {
        const r = indexedDB.open("ganadi-mind", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("kv");
        r.onsuccess = () => { this.db = r.result; res(true); };
        r.onerror = () => res(false);
      } catch (e) { res(false); }
    });
  },
  get(k) {
    return new Promise((res) => {
      if (!this.db) return res(null);
      try { const q = this.db.transaction("kv").objectStore("kv").get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }
      catch (e) { res(null); }
    });
  },
  put(k, v) {
    try { if (this.db) this.db.transaction("kv", "readwrite").objectStore("kv").put(v, k); } catch (e) {}
  },
};

// ------------------------------------------------------------ 파일
let loadedKB = 0;
async function fetchBuf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + " " + r.status);
  const rd = r.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value); n += value.length; loadedKB += value.length / 1024;
    const lp = $("loadp"); if (lp) lp.textContent = Math.round(loadedKB) + " KB";
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}
const json = async (u) => JSON.parse(new TextDecoder().decode(await fetchBuf(u)));
const replayCache = {};
async function replayFor(stage) {
  const f = REPLAY_FILE[stage];
  return replayCache[f] || (replayCache[f] = await json(`model/replay_${f}.json`));
}

// ------------------------------------------------------------ 일꾼
let W, wid = 0;
const waits = new Map();
function ask(msg, onProg, transfer) {
  return new Promise((res, rej) => {
    const id = ++wid;
    waits.set(id, { res, rej, onProg });
    W.postMessage(Object.assign({ id }, msg), transfer || []);
  });
}
function startWorker() {
  W = new Worker("worker.js");
  W.onmessage = (e) => {
    const m = e.data, w = waits.get(m.id);
    if (!w) return;
    if (m.prog) { w.onProg && w.onProg(m.prog); return; }
    waits.delete(m.id);
    m.error ? w.rej(new Error(m.error)) : w.res(m);
  };
}
let busy = false;   // 뇌는 한 번에 하나만
let BRAIN_VER = 1;  // 뇌 파일을 새로 학습하면 meta.ver가 오르고, 저장된 뇌는 버리고 배운 것을 다시 익힌다

// ------------------------------------------------------------ 장면 꼬리표
function tags(over = {}) {
  const st = {
    배: S.full > 75 ? 0 : S.full > 50 ? 1 : S.full > 25 ? 2 : 3,
    기: S.joy < 20 ? 0 : S.joy < 45 ? 1 : S.joy < 75 ? 2 : 3,
    졸: S.energy > 75 ? 0 : S.energy > 50 ? 1 : S.energy > 25 ? 2 : 3,
    병: S.sick ? 1 : 0, 똥: S.poops > 0 ? 1 : 0,
    정: S.bond < 25 ? 0 : S.bond < 60 ? 1 : 2,
    때: timeOfDay(),
  };
  Object.assign(st, over);
  let h = `{배${st.배}}{기${st.기}}{졸${st.졸}}{병${st.병}}{똥${st.똥}}{정${st.정}}{${st.때}}`;
  if (S.mem.owner) h += "{주인=}" + S.mem.owner;
  h += "{나=}" + (S.mem.pet || "티노");
  if (S.mem.like) h += "{좋아=}" + S.mem.like;
  if (S.mem.ownLike) h += "{주인좋아=}" + S.mem.ownLike;
  return h + "{기억끝}";
}
function timeOfDay() {
  const h = new Date().getHours();
  return h >= 6 && h < 11 ? "아침" : h >= 11 && h < 17 ? "낮" : h >= 17 && h < 21 ? "저녁" : "밤";
}
function prevPart() {
  const p = S.prev;
  return p && now() - p.at < 90000 && p.o ? "{주}" + p.o + "{나}" + p.r : "";
}
const clean = (s) => s.replace(/[{}]/g, "").trim().slice(0, 40);

// ------------------------------------------------------------ 말 알아듣기 (기억 · 가르치기)
const NAME = "([가-힣a-zA-Z]{1,5}?)";
const END = "\\s*(?:이야|야|이라고|라고|이에요|예요|입니다)";
// 낱말 끝의 을 · 를 · 이 · 가 떼기 (치킨이 → 치킨, 피자를 → 피자, 고양이 → 고양이)
const ENDS_I = /^(고양이|원숭이|오이|종이|놀이|어린이|구름이|별이|달이|콩이|솜이|깜이|토리|방울이)$/;
const hasJong = (c) => { const o = c.charCodeAt(0) - 0xac00; return o >= 0 && o < 11172 && o % 28 !== 0; };
function stripJosa(w) {
  w = w.trim();
  if (w.length >= 2 && /[을를]$/.test(w)) return w.slice(0, -1);
  if (w.length >= 2 && w.endsWith("가") && !hasJong(w[w.length - 2])) return w.slice(0, -1);
  if (w.length >= 3 && w.endsWith("이") && hasJong(w[w.length - 2]) && !ENDS_I.test(w)) return w.slice(0, -1);
  return w;
}
// 내가 물어본 것에 대한 짧은 답에서 이름 · 좋아하는 것 꺼내기
const NOPE = /^(비밀|몰라|글쎄|싫어|아니|응|음|맞춰\s*봐|안\s*알려\s*줄래|왜|뭐)$/;
function answerName(line) {
  let s = line.replace(/[!?.~,…ㅋㅎㅠㅜ]+/g, " ").trim();
  s = s.replace(/^(?:음+|어+|아+|내\s*이름은?|제\s*이름은?|나는|난|저는|전)\s+/, "").replace(/^(?:내\s*이름은?|제\s*이름은?|나는|난|저는)/, "").trim();
  s = s.replace(/\s*(?:이라고\s*해|라고\s*해|이라고|라고|이에요|예요|입니다|이야|야|이요)$/, "").trim();
  if (s.length >= 2) s = s.replace(/요$/, "");
  return /^[가-힣a-zA-Z]{1,6}$/.test(s) && !NOPE.test(s) ? s : null;
}
function answerThing(line) {
  let s = line.replace(/[!?.~,…ㅋㅎㅠㅜ]+/g, " ").trim();
  for (let k = 0; k < 3; k++) s = s.replace(/^(?:음+|어+|아니(?:야)?|요즘은?|이제는?|나는|난|저는|내가|제일|가장|그건)\s+/, "");
  s = s.replace(/\s*(?:제일|가장|더|진짜|정말|많이)?\s*(?:좋아해|좋아하지|좋아요|좋아|최고)?\s*(?:이야|야|이에요|예요|요)?$/, "").trim();
  const w = stripJosa(s.split(/\s+/)[0] || "");
  return /^[가-힣a-zA-Z]{1,7}$/.test(w) && !NOPE.test(w) ? w : null;
}
function listen(line) {
  const out = {};
  let m;
  if ((m = line.match(new RegExp("(?:내\\s*이름은|나는|난|날|나를)\\s*" + NAME + END + "(?=\\s|$|[!.~?,]|\\s*불러)")))) {
    if (!/^(누구|뭐|최고|바보|사람|강아지|공룡|티라노)$/.test(m[1])) out.owner = m[1];
  }
  if ((m = line.match(new RegExp("(?:네\\s*이름은|(?:넌|너는)\\s*(?:이제부터|오늘부터))\\s*" + NAME + "\\s*(?:이야|야)")))) out.pet = m[1];
  if ((m = line.match(/^(?:나는|난|저는)\s*([가-힣a-zA-Z]{1,7})\s*(?:제일\s*|진짜\s*|정말\s*|가장\s*)?좋아/)) ||
      (m = line.match(/내가\s*(?:제일\s*)?좋아하는\s*(?:건|것은|거는|게)\s*([가-힣a-zA-Z]{1,7}?)\s*(?:이야|야|이에요|예요)/))) {
    const w = stripJosa(m[1]);
    if (w && !/^(너|네|티노|티라노|누구|뭐|너무|정말|진짜|다|그거|이거)$/.test(w)) out.ownLike = w;
  } else if ((m = line.match(new RegExp("좋아하는\\s*(?:건|것은|거는|게)\\s*" + NAME + "\\s*(?:이야|야)")))) out.like = m[1];
  if ((m = line.match(/^(?:따라\s*해\s*봐|따라\s*해)\s*[:,]?\s*(.{1,14})$/)) || (m = line.match(/^(.{1,14}?)\s*(?:라고\s*)?(?:해\s*봐|말해\s*봐)$/))) {
    out.teach = m[1].replace(/["'“”]/g, "").trim();
  }
  return out;
}

// ------------------------------------------------------------ 말하기
let lastSaid = null;   // {ctx, reply, at, kind}
async function speak(ctx, over, kind, label, hold) {
  if (busy) return null;
  busy = true; lockUI();
  try {
    const r = await ask({ cmd: "say", ctx, n: 3, temp: 0.75 });
    const text = r.best.text.trim() || "...";
    lastSaid = { ctx, reply: r.best.text, at: now(), kind };
    showPeek(ctx, r.cands, r.best.text, label);
    await typeOut(r.best.ids, text, hold);
    setFace(faceFor(text, over));
    showFeedback();
    return text;
  } finally { busy = false; lockUI(); }
}
function faceFor(t, over) {
  if (over) return over;
  if (/사랑|좋아해|좋아!|최고|조아/.test(t)) return "love";
  if (/미안|힝|흐앙|잘못|잉\.|서운/.test(t)) return "scold";
  if (/배고|밥|맘마|꼬르륵|냠/.test(t)) return "hungry";
  if (/졸려|코\.|하암|자고/.test(t)) return "sleepy";
  if (/아파|아야|아포|열이/.test(t)) return "sick";
  if (/안녕|반가|왔다|안뇽/.test(t)) return "wave";
  if (/신나|와아|우와|재밌|헤헤|히히|꺄/.test(t)) return "happy";
  if (/\?/.test(t)) return "curious";
  return "talk";
}
let typing = 0;
async function typeOut(ids, text, hold = 9000) {
  const b = $("bubble"), my = ++typing;
  b.classList.add("on");
  const tok = window.__tok;
  for (let k = 1; k <= ids.length; k++) {
    if (my !== typing) return;
    b.textContent = tok.decode(ids.slice(0, k));
    placeFb();
    await new Promise(r => setTimeout(r, 38));
  }
  b.textContent = text;
  placeFb();
  clearTimeout(b._t);
  b._t = setTimeout(() => { b.classList.remove("on"); $("fb").classList.remove("on"); }, hold);
}
function placeFb() { $("room").style.setProperty("--bh", $("bubble").offsetHeight + "px"); }
function showFeedback() { if (S.stage !== "egg") $("fb").classList.add("on"); }

// ------------------------------------------------------------ 스스로 생각하기 → 할 일 → (먼저 말 걸기)
// 뇌에게 {생각}{나}로 물으면 생각 한 줄과 {할일:X} 하나를 낸다. X에 따라 방 안을 걸어 다니고, 말을 걸고, 낮잠을 잔다.
const ACT_KO = { 밥그릇: "밥그릇 보러 가기", 혼자놀기: "혼자 놀기", 낮잠: "낮잠", 말걸기: "말 걸기", 창밖: "창밖 보기",
  돌아다니기: "돌아다니기", 주인보기: "주인 쳐다보기", 혼잣말: "혼잣말" };
const ASK_WAIT = 60000;     // 내가 물어본 뒤 이만큼 안에 말하면 그 답으로 듣는다
let ownerAt = 0;            // 주인이 마지막으로 무언가 한 때
let acting = false, faceHold = 0, petX = 50, dozeTill = 0;
let nextThink = now() + 12000;

function walkTo(x) {
  const half = (PET_SIZE[S.stage] || 34) / 2 + 1;    // 몸이 방 밖으로 나가지 않게
  x = clamp(x, half, 100 - half);
  const p = $("pet"), dist = Math.abs(x - petX);
  if (dist < 2) return wait(0);
  p.classList.toggle("flip", x < petX);
  const ms = Math.round(500 + dist * 55);
  p.style.transition = `left ${ms}ms linear, width .6s`;
  p.style.left = x + "%";
  p.classList.add("walk");
  petX = x;
  $("room").style.setProperty("--px", x + "%");
  return wait(ms).then(() => p.classList.remove("walk"));
}
function holdFace(k, ms) { setFace(k); faceHold = now() + ms; }

let cloudT = 0;
function showCloud(text, ms = 7000) {
  const c = $("cloud");
  if (!c) return;
  c.textContent = text;
  c.classList.add("on");
  clearTimeout(cloudT);
  cloudT = setTimeout(() => c.classList.remove("on"), ms);
}

// 뇌가 할 일을 못 정했을 때(옹알이 뇌 등) 상태로 정하기
function ruleAct() {
  if (S.sick || S.energy < 25) return "낮잠";
  if (S.full < 25) return "밥그릇";
  if (S.poops) return "주인보기";
  if (S.bond >= 25 && S.joy < 45 && Math.random() < 0.5) return "말걸기";
  return pick(["혼자놀기", "돌아다니기", "창밖", "혼잣말", "주인보기"]);
}

async function think() {
  if (busy || acting || S.asleep || S.stage === "egg") return;
  acting = true;
  try {
    const ctx = tags() + "{생각}{나}";
    showCloud("…", 3000);
    busy = true;
    let r;
    try { r = await ask({ cmd: "say", ctx, n: 3, temp: 0.8, acts: true }); } finally { busy = false; }
    const raw = r.best.text;
    const m = raw.match(/\{할일:([^}]+)\}/);
    let a = m && ACT_KO[m[1]] ? m[1] : ruleAct();
    const thought = raw.replace(/\{[^}]*\}/g, "").trim() || "…";
    showPeek(ctx, r.cands, raw, "스스로 생각 → " + ACT_KO[a] + (m ? "" : " (뇌가 못 정해서 상태로 정함)"));
    showCloud(thought);
    S.thoughts.unshift({ at: now(), t: thought, a, by: m ? "brain" : "rule" });
    S.thoughts = S.thoughts.slice(0, 30);
    renderThoughts();
    await wait(1200);
    await doAct(a, m && m[1] === "말걸기" ? raw : null);
    save();
  } catch (e) { console.error(e); }
  finally { acting = false; }
}

async function doAct(a, thoughtRaw) {
  if (S.asleep) return;
  switch (a) {
    case "밥그릇":
      await walkTo(18);
      holdFace(S.full < 50 ? "hungry" : "curious", 6000);
      bowlPeek();
      break;
    case "혼자놀기":
      await walkTo(28 + Math.random() * 44);
      holdFace("play", 5000); hop(); await wait(700); hop();
      S.joy = clamp(S.joy + 4, 0, 100); S.energy = clamp(S.energy - 2, 0, 100);
      break;
    case "낮잠":
      if (S.energy < 35 || S.sick) { await walkTo(50); goSleep(true); }    // 기운이 낮으면 진짜 잠 = 학습
      else { holdFace("sleep", 9000); dozeTill = now() + 9000; S.energy = clamp(S.energy + 6, 0, 100); }
      break;
    case "말걸기":
      await walkTo(50);
      await talkFirst(thoughtRaw);
      break;
    case "창밖":
      await walkTo(24);
      $("pet").classList.add("flip");
      holdFace("curious", 6000);
      break;
    case "돌아다니기":
      await walkTo(16 + Math.random() * 68);
      await wait(400);
      await walkTo(16 + Math.random() * 68);
      break;
    case "주인보기":
      await walkTo(50);
      $("pet").classList.remove("flip");
      holdFace(S.sick ? "sick" : S.poops ? "sulky" : "wave", 6000);
      S.bond = clamp(S.bond + 0.5, 0, 100);
      break;
    case "혼잣말":
      await speak(tags() + "{혼자}{나}", null, "idle", "혼잣말");
      break;
  }
  renderMeters();
}
function bowlPeek() { const b = $("bowl"); if (!b) return; b.classList.remove("peek"); void b.offsetWidth; b.classList.add("peek"); }

// 먼저 말 걸기 → 60초 안에 주인이 말하면 그 답으로 이어 듣는다
function askKind(q) {
  if (/이[름음]|누구|누가/.test(q)) return "name";
  if (S.mem.ownLike && q.includes(S.mem.ownLike)) return "recall";
  if (/좋아|조아|최애/.test(q) && /\?|뭐|머|뭘/.test(q)) return "like";
  return "other";
}
async function talkFirst(thoughtRaw) {
  // 방금 "이름 물어봐야지"라고 생각했으면 그 생각을 보고 묻는다
  const ctx = tags() + (thoughtRaw ? "{생각}{나}" + thoughtRaw : "") + "{말걸기}{나}";
  const q = await speak(ctx, "talk", "ask", "먼저 말 걸기", ASK_WAIT / 2);
  if (q === null) return;
  S.pending = { q: lastSaid.reply.trim(), kind: askKind(q), at: now() };
  faceHold = now() + 4000;
  renderPending();
}
async function onAnswer(line) {
  const p = S.pending;
  const ctx = tags() + "{말걸기}{나}" + p.q + "{주}" + line + "{나}";   // 기억은 반응을 들은 다음에 넣는다(학습 자료와 같은 차례)
  S.pending = null; renderPending();
  S.talks++;
  S.bond = clamp(S.bond + 2, 0, 100);
  S.joy = clamp(S.joy + 3, 0, 100);
  const r = await speak(ctx, null, "say", `내 물음 "${p.q}"에 주인이 답함: ${line}`);
  if (r === null) { S.pending = p; renderPending(); return; }
  const heard = listen(line);
  let got = "";
  if (p.kind === "name") {
    const n = heard.owner || answerName(line);
    if (n) { S.mem.owner = n; got = "주인 이름 " + n; }
  } else if (p.kind === "like" || (p.kind === "recall" && /아니|요즘|이제|바뀌/.test(line))) {
    const w = heard.ownLike || answerThing(line);
    if (w) { S.mem.ownLike = w; got = "주인이 좋아하는 것 " + w; }
  }
  if (heard.pet) S.mem.pet = heard.pet;
  if (got) { heart(); S.thoughts.unshift({ at: now(), t: "기억했다: " + got, a: "기억", by: "memo" }); renderThoughts(); }
  S.prev = { o: line, r: lastSaid.reply, at: now() };
  renderAll(); save();
}
function renderPending() {
  const p = S.pending && now() - S.pending.at < ASK_WAIT ? S.pending : null;
  $("say").placeholder = p ? `${S.mem.pet}${hasJong(S.mem.pet.slice(-1)) ? "이" : "가"} 물어봤어요: "${p.q}" (대답해 주세요)` : `${S.mem.pet}에게 말하기 (예: 안녕, 내 이름은 민수야)`;
  document.body.classList.toggle("asking", !!p);
}

// ------------------------------------------------------------ 주인이 말할 때
async function onSay(line) {
  line = clean(line);
  if (!line || S.stage === "egg" || S.asleep || busy) return;
  ownerAt = now();
  if (S.pending && now() - S.pending.at < ASK_WAIT) return onAnswer(line);
  S.pending = null;
  const heard = listen(line);
  if (heard.owner) S.mem.owner = heard.owner;
  if (heard.pet) S.mem.pet = heard.pet;
  if (heard.like) S.mem.like = heard.like;
  if (heard.ownLike) S.mem.ownLike = heard.ownLike;
  S.talks++;
  S.bond = clamp(S.bond + 1.5, 0, 100);
  S.joy = clamp(S.joy + 2, 0, 100);
  const ctx = tags() + prevPart() + "{말}{주}" + line + "{나}";
  const r = await speak(ctx, null, "say", "주인: " + line);
  if (r === null) return;
  S.prev = { o: line, r: lastSaid.reply, at: now() };
  if (heard.teach) {
    // 가르친 말: 따라 하는 대답과, 혼잣말로도 하도록
    const x = heard.teach;
    const pairs = [[ctx, x, 1], [tags({ 기: 2 }) + "{혼자}{나}", x, 0.8]];
    addDiary({ kind: "teach", label: x, pairs });
  }
  renderAll(); save();
}
function addDiary(e) {
  S.diary = S.diary.filter(d => !(d.kind === e.kind && d.label === e.label));
  S.diary.push(Object.assign({ at: now() }, e));
  if (S.diary.length > 24) S.diary.shift();
  renderDiary();
}

// ------------------------------------------------------------ 돌보기
const ACTS = [
  ["밥", "배부름", () => act("밥", () => { if (S.full > 90) return "full"; S.full = clamp(S.full + 35, 0, 100); bowl(); S.poopAt = S.poopAt || now() + (150 + Math.random() * 90) * 1000 / FAST; }, "eat")],
  ["간식", "기분 조금", () => act("간식", () => { S.full = clamp(S.full + 12, 0, 100); S.joy = clamp(S.joy + 10, 0, 100); S.bond = clamp(S.bond + 2, 0, 100); }, "eat")],
  ["놀기", "기운이 들어요", () => act("놀기", () => { if (S.energy > 15) { S.joy = clamp(S.joy + 25, 0, 100); S.energy -= 10; S.full -= 5; S.bond = clamp(S.bond + 3, 0, 100); } }, "play")],
  ["쓰담", "친해져요", () => act("쓰담", () => { S.joy = clamp(S.joy + 8, 0, 100); S.bond = clamp(S.bond + 4, 0, 100); }, "pet")],
  ["산책", "기분 많이", () => act("놀기", () => { if (S.energy > 15) { walkScene(); S.joy = clamp(S.joy + 20, 0, 100); S.energy -= 15; S.full -= 8; S.clean -= 10; S.bond = clamp(S.bond + 3, 0, 100); } }, "happy")],
  ["씻기", "응가 치우기", () => act("씻기", () => { S.clean = 100; S.poops = 0; S.joy -= 3; renderPoops(); }, "bath")],
  ["약", "아플 때", () => act("약", () => { if (S.sick) { S.sick = false; S.badSince = 0; } else S.joy -= 5; }, "med")],
  ["칭찬", "방금 한 말", () => feedback(true)],
  ["꾸중", "방금 한 말", () => feedback(false)],
  ["재우기", "자면서 배워요", () => goSleep(false)],
];
async function act(ev, fx, face) {
  if (S.stage === "egg" || S.asleep || busy) return;
  ownerAt = now();
  const before = tags();
  const r = fx();
  const over = r === "full" ? { 배: 0 } : {};
  hop();
  setFace(face);
  const ctx = (r === "full" ? tags(over) : before) + prevPart() + `{${ev}}{나}`;
  await speak(ctx, face, "event", "사건: " + ev);
  S.prev = null;
  renderAll(); save();
}
async function feedback(good) {
  if (S.stage === "egg" || S.asleep || busy) return;
  ownerAt = now();
  $("fb").classList.remove("on");
  if (lastSaid && now() - lastSaid.at < 60000) {
    const short = lastSaid.reply.length > 24 ? lastSaid.reply.slice(0, 24) + "…" : lastSaid.reply;
    if (good) addDiary({ kind: "praise", label: short, pairs: [[lastSaid.ctx, lastSaid.reply, 1]] });
    else addDiary({ kind: "scold", label: short, neg: [[lastSaid.ctx, lastSaid.reply]] });
    lastSaid = null;
  }
  if (good) { S.joy = clamp(S.joy + 6, 0, 100); S.bond = clamp(S.bond + 2, 0, 100); heart(); }
  else { S.joy = clamp(S.joy - 8, 0, 100); S.bond = clamp(S.bond - 1, 0, 100); }
  setFace(good ? "happy" : "scold");
  await speak(tags() + `{${good ? "칭찬" : "꾸중"}}{나}`, good ? "happy" : "scold", "event", good ? "사건: 칭찬" : "사건: 꾸중");
  lastSaid = null;   // 칭찬에 대한 대답을 또 칭찬하지는 않게
  $("fb").classList.remove("on");
  renderAll(); save();
}

// ------------------------------------------------------------ 잠 = 배우기
async function goSleep(auto) {
  if (S.stage === "egg" || S.asleep || busy) return;
  if (!auto && S.energy > 60) {
    await speak(tags() + prevPart() + "{말}{주}잘 자{나}", null, "say", "주인: 잘 자");
    return;
  }
  busy = true;
  S.asleep = true; S.pending = null; renderPending(); save();
  $("cloud")?.classList.remove("on");
  $("fb").classList.remove("on"); $("bubble").classList.remove("on");
  document.body.classList.add("sleeping");
  setFace("sleep"); lockUI(); renderAll();
  const t0 = now();
  const nextSleeps = S.sleeps + 1, next = stageFor(nextSleeps), grow = next !== S.stage;
  const items = S.diary.slice();
  let pos = items.flatMap(d => d.pairs || []), neg = items.flatMap(d => d.neg || []);
  if (grow || S.relearn) {   // 새 뇌로 바뀌면 지금까지 배운 것을 다시 익힌다
    pos = pos.concat(S.learned.flatMap(d => d.pairs || []));
    neg = neg.concat(S.learned.flatMap(d => d.neg || []));
  }
  const dreamCtx = tags({ 졸: 2, 기: 2 }) + "{혼자}{나}";
  const lines = [], losses = [];
  $("dream").innerHTML = "꿈나라로 가는 중…";
  try {
    let weights = null;
    if (grow) weights = await fetchBuf(`model/${BRAIN_FILE[next]}.bin`);
    if (pos.length || neg.length) {
      // 아기 뇌는 여려서 살살, 어린이 · 어른은 조금 세게 (tools/sleepgrid.js로 고른 값)
      const soft = next === "babble" || next === "baby";
      const steps = soft ? clamp(16 + 4 * items.length, 24, 48) : clamp(12 + 4 * items.length, 16, grow ? 48 : 40);
      const res = await ask({ cmd: "sleep", weights, pos, neg, replay: await replayFor(next), steps, lr: soft ? 2e-4 : 4e-4, posPer: 2, repPer: 6, dreamCtx, seed: nextSleeps * 31 + 7 },
        (p) => {
          if (p.loss != null) losses.push(p.loss);
          if (p.dream) lines.push(p.dream);
          $("dream").innerHTML = `${esc(p.dream || "…")}<small>꿈에서 배우는 중 ${p.step}/${p.steps} · 배운 말이 낯선 정도 ${p.loss == null ? "-" : p.loss.toFixed(2)}</small>`;
          drawCurve(losses);
        }, weights ? [weights] : []);
      idb.put("brain", { stage: next, buf: res.weights, ver: BRAIN_VER });
    } else {
      if (weights) { await ask({ cmd: "load", weights: weights.slice(0) }); idb.put("brain", { stage: next, buf: weights, ver: BRAIN_VER }); }
      for (let i = 0; i < 3; i++) {
        const r = await ask({ cmd: "say", ctx: dreamCtx, n: 1, temp: 1.0 });
        lines.push(r.best.text);
        $("dream").innerHTML = `${esc(r.best.text)}<small>오늘은 새로 배울 말이 없어요. 쿨쿨…</small>`;
        await wait(1500);
      }
    }
  } catch (e) {
    console.error(e);
    $("dream").innerHTML = "<small>꿈이 흐려졌어요 (학습 실패)</small>";
  }
  await wait(Math.max(0, 5000 - (now() - t0)));
  // 일어나기
  const from = S.stage;
  S.sleeps = nextSleeps; S.stage = next; S.relearn = false;
  S.learned = S.learned.concat(items).slice(-60);
  S.diary = [];
  S.energy = 100; S.full = clamp(S.full - 10, 0, 100); S.asleep = false; S.prev = null;
  S.dreams.unshift({ at: now(), n: nextSleeps, learned: items.map(d => d.label), kinds: items.map(d => d.kind), before: losses[0], after: losses[losses.length - 1], curve: losses, lines: lines.slice(-3) });
  S.dreams = S.dreams.slice(0, 6);
  save();
  document.body.classList.remove("sleeping");
  busy = false;
  renderAll();
  if (grow) { hop(); heart(); }
  await speak(tags() + "{깸}{나}", grow ? "happy" : "wave", "event", grow ? `자랐어요: ${STAGE_KO[from]} → ${STAGE_KO[next]}` : "사건: 깸");
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------ 시간 흐르기
let lastTick = now();
function tick() {
  const t = now(), dm = Math.min(5, (t - lastTick) / 60000) * FAST;
  lastTick = t;
  if (S.stage === "egg") { if (t - S.born > 25000 / FAST) hatch(); renderClock(); return; }
  if (!S.asleep) {
    S.full = clamp(S.full - 3.2 * dm, 0, 100);
    S.energy = clamp(S.energy - 2.6 * dm, 0, 100);
    S.joy = clamp(S.joy - (1.8 + (S.full < 25 ? 1.5 : 0) + (S.poops ? 1 : 0) + (S.sick ? 3 : 0)) * dm, 0, 100);
    S.bond = clamp(S.bond - 0.15 * dm, 0, 100);
    if (S.poopAt && t > S.poopAt) { S.poops++; S.poopAt = 0; S.clean = clamp(S.clean - 30, 0, 100); renderPoops(); }
    const bad = S.poops >= 2 || S.full < 5;
    if (bad && !S.badSince) S.badSince = t;
    if (!bad) S.badSince = 0;
    if (!S.sick && S.badSince && t - S.badSince > 180000 / FAST) S.sick = true;
    if (S.energy <= 0 && !busy) goSleep(true);
    if (S.pending && t - S.pending.at >= ASK_WAIT) { S.pending = null; renderPending(); }
    // 15~30초마다 스스로 생각한다 (주인이 방금 무언가 했거나, 내 물음에 답을 기다리는 동안은 쉰다)
    const quiet = t - ownerAt > 15000 / FAST && (!lastSaid || t - lastSaid.at > 8000 / FAST);
    if (t > nextThink && !busy && !acting && !S.pending && t > dozeTill && quiet && document.visibilityState === "visible") {
      nextThink = t + Math.max(2500, (15000 + Math.random() * 15000) / FAST);
      think();
    }
  }
  renderMeters(); renderClock();
  if (!busy && !acting && t > faceHold && t > dozeTill && !$("bubble").classList.contains("on")) setFace(moodFace());
  if (Math.random() < 0.05) save();
}
function offline() {   // 꺼 둔 동안은 순하게
  const m = Math.min(600, (now() - S.last) / 60000);
  if (S.asleep) S.asleep = false;   // 자다가 껐으면 그냥 깬 것으로(배울 것은 남겨 둠)
  if (S.stage === "egg" || m < 1) return;
  S.full = Math.max(Math.min(S.full, 30), S.full - m * 0.8);
  S.joy = Math.max(Math.min(S.joy, 25), S.joy - m * 0.5);
  S.energy = Math.min(100, S.energy + m * 0.5);
}
function moodFace() {
  if (S.asleep) return "sleep";
  if (S.sick) return "sick";
  if (S.energy < 25) return "sleepy";
  if (S.full < 25) return "hungry";
  if (S.joy < 20) return "sulky";
  if (S.joy > 80) return "happy";
  return "idle";
}

// ------------------------------------------------------------ 알
function hatch() {
  if (S.stage !== "egg") return;
  S.stage = "babble"; save();
  $("egg").hidden = true; $("pet").hidden = false;
  setFace("hatch"); hop();
  renderAll();
  setTimeout(() => speak(tags() + "{깸}{나}", "happy", "event", "알에서 나옴"), 900);
}

// ------------------------------------------------------------ 그리기
let curFace = "", curImg = "";
let frameB = false;
function setFace(k) {
  if (S.stage === "egg") return;
  if (k === curFace && curImg) return;
  curFace = k;
  curImg = pick(FACE[k] || FACE.idle);
  drawPet();
}
function drawPet() {
  if (S.stage === "egg") { $("eggimg").src = `img/s/egg_${frameB ? "b" : "a"}.png`; return; }
  const st = S.stage, body = BODY[st] || 36;
  const name = curImg === "@" || !curImg ? `${STAGE_IMG[st]}_${frameB ? "b" : "a"}` : curImg;
  const sheet = curImg === "@" || !curImg ? body : SHEET_A.has(name) ? 47 : 38;
  const pet = $("pet"), img = $("petimg");
  pet.style.setProperty("--ph", (body / 96 * 100) + "%");
  img.style.setProperty("--ih", ((SPR_H[name] || sheet) / sheet * 100) + "%");
  const src = `img/s/${name}.png`;
  if (!img.src.endsWith(src)) img.src = src;
}
function hop() { const p = $("pet"); p.classList.remove("hop"); void p.offsetWidth; p.classList.add("hop"); }
function heart() { const h = $("heart"); h.classList.remove("go"); void h.offsetWidth; h.classList.add("go"); }
function bowl() { $("bowl").classList.add("full"); setTimeout(() => $("bowl").classList.remove("full"), 4000); }
let walkUntil = 0;
function walkScene() { walkUntil = now() + 9000; renderClock(); setTimeout(renderClock, 9100); }
function renderPoops() {
  $("poops").innerHTML = Array.from({ length: Math.min(S.poops, 4) }, (_, i) =>
    `<img class="poop" src="img/p/poop.png" alt="응가" style="left:${64 + i * 8}%">`).join("");
}
const SKY = { 아침: ["#bfe8ff", "#ffe9a8", "#ffd2a6", "#eaa977"], 낮: ["#8fd3ff", "#ffe066", "#ffcf9f", "#e8a97a"],
  저녁: ["#ffb38a", "#ff7b5a", "#f5b99a", "#d9936b"], 밤: ["#1d2150", "#f4f1c9", "#5b5689", "#3d3a66"] };
function renderClock() {
  const d = new Date(), tod = timeOfDay(), r = $("room").style;
  const room = now() < walkUntil ? "walk" : { 아침: "morning", 낮: "day", 저녁: "evening", 밤: "night" }[tod] || "day";
  r.setProperty("--roomimg", `url(img/r/${room}.png)`);
  $("clock").textContent = `${tod} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function renderMeters() {
  const M = [["배부름", S.full], ["기분", S.joy], ["기운", S.energy], ["깨끗함", S.clean], ["친밀", S.bond]];
  $("meters").innerHTML = M.map(([n, v]) =>
    `<div class="m"><b><span>${n}</span><span>${Math.round(v)}</span></b><div class="bar"><i class="${v < 25 ? "low" : ""}" style="width:${v}%"></i></div></div>`).join("") +
    (S.sick ? `<div class="m"><b><span style="color:var(--acc)">아파요</span></b><div class="note">약을 주세요</div></div>` : "");
}
function renderMemo() {
  const rows = [["내 이름", S.mem.owner || "아직 몰라요"], ["내가 좋아하는 것", S.mem.ownLike || "아직 몰라요"], ["아기 공룡 이름", S.mem.pet], ["아기 공룡이 좋아하는 것", S.mem.like || "-"],
    ["잔 횟수", S.sleeps + "번"], ["배운 말", [...new Set(S.learned.filter(d => d.kind === "teach").map(d => d.label))].slice(-6).join(", ") || "-"]];
  $("memo").innerHTML = rows.map(([a, b]) => `<dt>${a}</dt><dd>${esc(b)}</dd>`).join("");
}
const KIND = { teach: ["가르친 말", ""], praise: ["칭찬", ""], scold: ["꾸중 · 덜 하게", "neg"] };
function renderDiary() {
  $("diary").innerHTML = S.diary.length ? S.diary.map((d, i) =>
    `<li><em class="${KIND[d.kind][1]}">${KIND[d.kind][0]}</em><span>${esc(d.label)}</span><button data-del="${i}" aria-label="빼기">×</button></li>`).join("")
    : `<li class="empty" style="background:none">아직 없어요.</li>`;
}
function renderThoughts() {
  const el = $("thoughts");
  if (!el) return;
  el.innerHTML = S.thoughts.length ? S.thoughts.slice(0, 12).map(x => {
    const d = new Date(x.at);
    return `<li><em class="${x.by === "memo" ? "neg" : ""}">${esc(x.a === "기억" ? "기억" : ACT_KO[x.a] || x.a)}</em><span>${esc(x.t)}</span><small>${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}</small></li>`;
  }).join("") : `<li class="empty" style="background:none">조용히 있으면 스스로 생각해요.</li>`;
}
function renderDreams() {
  const d = S.dreams;
  if (!d.length) return;
  drawCurve(d[0].curve || []);
  $("dreams").innerHTML = d.slice(0, 4).map(x =>
    `<p><b class="jua" style="color:var(--ink)">${x.n}번째 밤</b> · ${x.learned.length ? "배운 것 " + x.learned.length + "개" : "푹 잠"}${x.before != null ? ` · 낯섦 ${x.before.toFixed(2)} → ${x.after.toFixed(2)}` : ""}<br>꿈: ${x.lines.map(esc).join(" / ") || "-"}</p>`).join("");
}
function drawCurve(ls) {
  const s = $("curve"), w = s.clientWidth || 300, h = 70, top = 20;
  if (ls.length < 2) { s.innerHTML = ""; return; }
  const mx = Math.max(...ls), mn = Math.min(0, ...ls);
  const pts = ls.map((v, i) => `${(i / (ls.length - 1)) * (w - 8) + 4},${h - 6 - ((v - mn) / (mx - mn || 1)) * (h - 6 - top)}`).join(" ");
  s.setAttribute("viewBox", `0 0 ${w} ${h}`);
  s.innerHTML = `<polyline points="${pts}" fill="none" stroke="var(--acc)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="4" y="12" font-size="12" fill="var(--soft)">배운 말이 낯선 정도 (낮을수록 익숙)</text>`;
}
const TAGKO = {
  배: ["배부름", "배 조금 참", "배고픔", "몹시 배고픔"], 기: ["시무룩", "그저 그럼", "기분 좋음", "신남"], 졸: ["쌩쌩", "조금 피곤", "졸림", "몹시 졸림"],
  병: ["건강", "아픔"], 똥: ["깨끗", "응가 있음"], 정: ["낯가림", "친해지는 중", "단짝"],
};
function showPeek(ctx, cands, best, label) {
  const tg = [...ctx.matchAll(/\{([가-힣]+)(\d)\}/g)].map(m => TAGKO[m[1]] ? TAGKO[m[1]][+m[2]] : m[0]);
  const tod = (ctx.match(/\{(아침|낮|저녁|밤)\}/) || [])[1];
  const mem = [];
  const g = (k) => { const m = ctx.match(new RegExp(`\\{${k}=\\}([^{]*)`)); return m && m[1]; };
  if (g("주인")) mem.push("주인 " + g("주인"));
  mem.push("나 " + g("나"));
  if (g("좋아")) mem.push("좋아함 " + g("좋아"));
  const ids = window.__tok.encode(ctx).length;
  $("peekbody").innerHTML = `<p>${esc(label)}</p>
    <div class="tags">${tg.map(t => `<span>${esc(t)}</span>`).join("")}<span>${esc(tod)}</span>${mem.map(t => `<span class="who">${esc(t)}</span>`).join("")}</div>
    <p>이 장면을 자모 ${ids}개로 읽고, 다음 자모를 하나씩 골라 대답을 지었어요. 세 번 말해 보고 가장 자신 있는 것을 골랐어요.</p>
    <ol>${cands.map(c => `<li class="${c === best ? "pick" : ""}">${esc(c.replace(/\{할일:([^}]+)\}/, " → $1") || "…")}</li>`).join("")}</ol>`;
}
function renderStage() {
  $("stagechip").textContent = STAGE_KO[S.stage];
  $("daychip").textContent = `${S.sleeps + 1}일째`;
  const order = ["babble", "baby", "kid", "adult"], cur = order.indexOf(S.stage);
  $("steps").innerHTML = order.map((s, i) => `<span class="${i < cur ? "done" : i === cur ? "on" : ""}" title="잠 ${STAGE_SLEEPS[s]}번">${STAGE_KO[s]}</span>`).join("");
  drawPet();
  // 뇌 그림: 단계가 오를수록 불이 켜진다
  const lit = [0.15, 0.15, 0.4, 0.7, 1][STAGES.indexOf(S.stage)];
  let svg = "", k = 0;
  const cols = [14, 30, 46, 62], rows = 4;
  for (let c = 0; c < 3; c++) for (let a = 0; a < rows; a++) for (let b = 0; b < rows; b++)
    svg += `<line x1="${cols[c] + 2}" y1="${18 + a * 14}" x2="${cols[c + 1] + 2}" y2="${18 + b * 14}" stroke="var(--acc2)" stroke-width="1" opacity="${((c * 16 + a * 4 + b) * 37 % 100) / 100 < lit ? 0.7 : 0.08}"/>`;
  for (let c = 0; c < 4; c++) for (let a = 0; a < rows; a++)
    svg += `<circle cx="${cols[c] + 2}" cy="${18 + a * 14}" r="4" fill="${(k++ * 53 % 100) / 100 < lit ? "var(--acc)" : "var(--line)"}"/>`;
  $("neurons").innerHTML = svg;
}
function renderAll() { renderStage(); renderMeters(); renderMemo(); renderDiary(); renderDreams(); renderClock(); renderPoops(); renderThoughts(); renderPending(); }
function lockUI() {
  const off = busy || S.asleep || S.stage === "egg";
  for (const b of document.querySelectorAll("#acts button, #sendbtn")) b.disabled = off;
}

// ------------------------------------------------------------ 시작
async function start() {
  S = load();
  offline();
  const ICON = ["food", "snack", "play", "pet", "walk", "bath", "med", "praise", "scold", "sleep"];
  $("acts").innerHTML = ACTS.map(([n, s], i) => `<button data-act="${i}"><img src="img/i/${ICON[i]}.png" alt="">${n}<small>${s}</small></button>`).join("");
  // 기계 단추: 왼쪽 밥 · 가운데 쓰담 · 오른쪽 놀기 (알일 땐 셋 다 알 두드리기)
  [["hwA", 0], ["hwB", 3], ["hwC", 2]].forEach(([id, i]) => { $(id).onclick = () => { if (S.stage === "egg") $("egg").onclick(); else if (!S.asleep) ACTS[i][2](); }; });
  setInterval(() => { if (curImg === "@" || S.stage === "egg") { frameB = !frameB; drawPet(); } }, 700);
  const HINTS = ["안녕", "내 이름은 민수야", "나는 피자 좋아해", "따라해 사랑해", "기분 어때?", "뭐 좋아해?", "내가 뭐 좋아하게?", "네 이름은 콩이야", "나 오늘 힘들어", "놀자"];
  $("hints").innerHTML = HINTS.map(h => `<button type="button">${h}</button>`).join("");
  $("hints").onclick = (e) => { if (e.target.tagName === "BUTTON") { $("say").value = e.target.textContent; $("say").focus(); } };
  $("acts").onclick = (e) => { const b = e.target.closest("button"); if (b) ACTS[+b.dataset.act][2](); };
  $("talk").onsubmit = (e) => { e.preventDefault(); const v = $("say").value; $("say").value = ""; onSay(v); };
  $("fbgood").onclick = () => feedback(true);
  $("fbbad").onclick = () => feedback(false);
  $("diary").onclick = (e) => { const b = e.target.closest("[data-del]"); if (b) { S.diary.splice(+b.dataset.del, 1); renderDiary(); save(); } };
  $("egg").onclick = () => { S.eggTaps++; $("egg").style.animationDuration = Math.max(0.3, 1.8 - S.eggTaps * 0.5) + "s"; if (S.eggTaps >= 3) hatch(); };
  $("reset").onclick = () => {
    if ($("reset").dataset.sure) { localStorage.removeItem(KEY); idb.put("brain", null); location.reload(); return; }
    $("reset").dataset.sure = 1; $("reset").textContent = "정말 처음부터? 한 번 더 누르면 지워져요";
    setTimeout(() => { delete $("reset").dataset.sure; $("reset").textContent = "처음부터 다시 키우기"; }, 4000);
  };

  try {
    await idb.open();
    const [meta, vocab] = await Promise.all([json("model/meta.json"), json("model/vocab.json")]);
    window.__tok = new Mind.Tok(vocab.vocab);
    const n = meta.order.length && meta.shapes.reduce((a, s) => a + s.reduce((x, y) => x * y, 1), 0);
    $("params").textContent = Math.round(n / 10000) + "만";
    const stage = S.stage === "egg" ? "babble" : S.stage;
    let weights = null;
    const saved = await idb.get("brain");
    BRAIN_VER = meta.ver || 1;
    if (saved && saved.stage === stage && saved.buf && saved.ver === BRAIN_VER) weights = saved.buf;
    else {
      weights = await fetchBuf(`model/${BRAIN_FILE[stage]}.bin`);
      if (S.learned.length) S.relearn = true;   // 저장된 뇌가 없으면 다음 잠에 다시 익힌다
    }
    startWorker();
    await ask({ cmd: "init", meta, vocab: vocab.vocab, weights: weights.slice(0) });
  } catch (e) {
    $("load").innerHTML = "뇌를 불러오지 못했어요<small>" + esc(e.message) + "</small>";
    return;
  }
  $("load").remove();
  if (S.stage === "egg") { $("egg").hidden = false; $("pet").hidden = true; }
  else { $("egg").hidden = true; $("pet").hidden = false; $("pet").classList.add("bob"); setFace(moodFace()); }
  $("pet").classList.add("bob");
  renderAll(); lockUI();
  setInterval(tick, 1000);
  addEventListener("pagehide", save);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") save(); });
  // 시험용 손잡이
  window.__gm = { S: () => S, say: onSay, act: (i) => ACTS[i][2](), sleep: () => goSleep(true), tick, busy: () => busy || acting,
    think, doAct, talk: talkFirst, pending: () => S.pending, answerName, answerThing, listen, quiet: () => { ownerAt = now(); nextThink = now() + 1e9; }, wake: () => { nextThink = 0; ownerAt = 0; } };
}
start();
}
