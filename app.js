// 아기록 프론트엔드 — 의존성 없는 바닐라 ES 모듈. 서버 API(/api/*)만 호출한다. (API 키 없음)
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (s) => esc(s).replace(/\n/g, "<br>");

const TYPE_EMOJI = { feed: "🍼", food: "🥣", sleep: "🌙", diaper: "🧷", temperature: "🌡️", medication: "💊", vaccination: "💉", milestone: "⭐", symptom: "🤧", memo: "📝" };
const TYPE_LABEL = { feed: "수유", food: "이유식", sleep: "수면", diaper: "기저귀", temperature: "체온", medication: "약", vaccination: "예방접종", milestone: "첫 순간", symptom: "증상", memo: "메모" };
const FEED_METHOD = { formula: "분유", breast: "모유" };
const DIAPER_KIND = { pee: "소변", poo: "대변", both: "소변+대변" };

const LS_CODE = "agirok.code";
const state = {
  code: null,
  family: null,
  health: null,
  screen: "onboarding",
  chat: [],
  summary: null,
  selectedDate: null,
  eventsByDate: {},
  doctorDays: 7,
  doctor: null,
  memories: null,
  memoryQuery: "",
  memoryResults: null,
  busy: false,
};

let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      headers: { "content-type": "application/json", ...(opts.headers || {}) },
    });
  } catch {
    const err = new Error("서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
    err.code = "NETWORK";
    throw err;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok || !data || data.ok === false) {
    const err = new Error(data?.error?.message || `요청을 처리하지 못했어요 (${res.status})`);
    err.code = data?.error?.code || "HTTP_" + res.status;
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- 라벨 ----------
function labelOf(ev) {
  switch (ev.type) {
    case "feed": {
      const m = FEED_METHOD[ev.method] ?? "수유";
      if (ev.amountMl != null) return `${m} ${ev.amountMl}ml`;
      if (ev.durationMin != null) return `${m} ${ev.durationMin}분`;
      return m;
    }
    case "food":
      return `이유식${ev.amountText ? ` ${ev.amountText}` : ""}${ev.text ? ` (${ev.text})` : ""}`;
    case "sleep": {
      const d = ev.durationMin ?? 0;
      const h = Math.floor(d / 60);
      const m = d % 60;
      const dur = h ? (m ? `${h}시간 ${m}분` : `${h}시간`) : `${m}분`;
      return `수면 ${ev.time}${ev.endTime ? "~" + ev.endTime : ""} (${dur})`;
    }
    case "diaper":
      return `기저귀(${DIAPER_KIND[ev.kind] ?? "소변"})`;
    case "temperature":
      return `체온 ${Number(ev.valueC).toFixed(1)}℃`;
    case "medication":
      return `약 ${ev.name}${ev.text ? ` ${ev.text}` : ""}`;
    case "vaccination":
      return `예방접종 ${ev.name}`;
    case "milestone":
      return `첫 순간 · ${ev.title}${ev.text ? ` — ${ev.text}` : ""}`;
    case "symptom":
      return `증상 · ${ev.text}`;
    case "memo":
      return `메모${ev.title ? " · " + ev.title : ""} — ${ev.text}`;
    default:
      return ev.type;
  }
}

function formatDurationKo(min) {
  const m = Math.round(Math.abs(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}분`;
  return r ? `${h}시간 ${r}분` : `${h}시간`;
}

// ---------- 상단 상태 ----------
function renderMode() {
  const banner = $("#mode-banner");
  const h = state.health;
  if (!h) {
    banner.hidden = false;
    banner.className = "mode-banner error";
    banner.textContent = "서버에 연결하지 못했어요. 잠시 후 새로고침해 주세요.";
    return;
  }
  banner.hidden = false;
  if (h.mode === "live") {
    banner.className = "mode-banner live";
    banner.textContent = `AI 에이전트 연결됨 · ${h.model}${h.fallbackModel ? " (폴백 " + h.fallbackModel + ")" : ""}${h.embeddings ? " · 하이브리드 검색" : ""}`;
  } else if (h.staticDemo) {
    banner.className = "mode-banner demo";
    banner.innerHTML =
      "체험 모드(브라우저 규칙 기반) — 서버 없이 같은 에이전트 코어(도구 5종)가 이 브라우저에서 동작해요. 실제 Gemini 에이전트는 서버 연결 시 동작합니다. " +
      `<button type="button" id="btn-evidence" class="banner-btn">🔎 실제 Gemini 라이브 실행 기록 20건 보기</button>`;
  } else {
    banner.className = "mode-banner demo";
    banner.textContent = "체험 모드(규칙 기반) — Gemini 키가 연결되지 않아 규칙으로 응답해요. 도구 호출·저장·계산은 똑같이 동작해요.";
  }
}

function renderFamilyChip() {
  const chip = $("#family-chip");
  if (!state.family) {
    chip.hidden = true;
    return;
  }
  const p = state.family.profile;
  const age = p.ageMonths != null ? ` · ${p.ageMonths}개월` : "";
  $("#family-chip-text").textContent = `${p.nickname}${age} · 코드 ${state.family.code}`;
  chip.hidden = false;
}

function showScreen(name) {
  state.screen = name;
  $$(".screen").forEach((s) => {
    s.hidden = s.id !== `screen-${name}`;
  });
  const hasFamily = Boolean(state.family);
  $("#tabbar").hidden = !hasFamily || name === "onboarding";
  $$(".tab").forEach((t) => {
    const active = t.dataset.screen === name;
    t.classList.toggle("active", active);
    t.setAttribute("aria-selected", active ? "true" : "false");
  });
  if (name === "today") loadToday();
  else if (name === "week") loadWeek();
  else if (name === "doctor") loadDoctor();
  else if (name === "memory") loadMemory();
  else if (name === "chat") renderChat();
  window.scrollTo(0, 0);
}

// ---------- 가족 ----------
function setFamily(fam) {
  state.family = fam;
  state.code = fam.code;
  localStorage.setItem(LS_CODE, fam.code);
  state.chat = [];
  state.summary = null;
  state.selectedDate = null;
  state.eventsByDate = {};
  state.doctor = null;
  state.memories = null;
  state.memoryResults = null;
  state.memoryQuery = "";
  try {
    state.chat = JSON.parse(localStorage.getItem("agirok.chat." + fam.code) || "[]");
  } catch {
    state.chat = [];
  }
  renderFamilyChip();
}

async function enterDemo() {
  try {
    const data = await api("/api/family", { method: "POST", body: JSON.stringify({ code: "0000" }) });
    setFamily(data.family);
    showScreen("chat");
  } catch (err) {
    toast(err.message);
  }
}

async function joinByCode() {
  const code = ($("#input-code").value || "").trim();
  if (!/^\d{4}$/.test(code)) {
    toast("가족 코드는 숫자 4자리예요.");
    return;
  }
  try {
    const data = await api(`/api/family/${code}`);
    setFamily(data.family);
    showScreen("chat");
    toast(`가족 코드 ${code}로 이어 왔어요.`);
  } catch (err) {
    if (err.status === 404) toast("그 코드로는 기록을 찾지 못했어요. 코드를 확인해 주세요.");
    else toast(err.message);
  }
}

async function createFamily() {
  const nickname = ($("#input-nick").value || "").trim();
  const ageRaw = ($("#input-age").value || "").trim();
  if (!nickname) {
    toast("아기 별명을 입력해 주세요.");
    return;
  }
  const body = { nickname };
  if (ageRaw !== "") {
    const age = Number(ageRaw);
    if (!Number.isInteger(age) || age < 0 || age > 60) {
      toast("개월 수는 0~60 사이 숫자로 입력해 주세요.");
      return;
    }
    body.ageMonths = age;
  }
  try {
    const data = await api("/api/family", { method: "POST", body: JSON.stringify(body) });
    setFamily(data.family);
    showScreen("chat");
    toast(`새 가족 코드 ${data.family.code} — 가족에게 알려 주세요.`);
  } catch (err) {
    toast(err.message);
  }
}

// ---------- 채팅 ----------
const SUGGESTIONS = [
  "새벽 2시 분유 120, 4시에 90, 7시 기저귀 갈았어, 9시 이유식 반 그릇",
  "오늘 수유 총량 어제랑 비교해줘",
  "최근 7일 문진표 만들어줘",
  "처음 뒤집은 날 언제였지?",
];

function toolLogHtml(m) {
  const chips = [];
  for (const t of m.toolCalls ?? []) {
    chips.push(`<span class="tool-badge ${t.ok ? "" : "fail"}">🔧 ${esc(t.name)} · ${esc(t.ok ? t.badge : "오류 " + (t.errorCode || ""))}</span>`);
  }
  if (m.mode === "demo") chips.push(`<span class="guard-chip demo">체험 모드(규칙 기반) 응답</span>`);
  if (m.mode === "fallback-demo") chips.push(`<span class="guard-chip demo">AI 연결 불안정 → 규칙 모드 응답</span>`);
  if (m.guard) {
    const g = m.guard.status;
    const txt = g === "pass" ? "숫자 가드 통과" : g === "regenerated" ? "숫자 가드 · 재생성 1회" : "숫자 가드 · 수치 일부 숨김";
    chips.push(`<span class="guard-chip ${g === "pass" ? "" : "warn"}">✓ ${txt}</span>`);
  }
  if (m.safety?.medical) chips.push(`<span class="guard-chip warn">🛡 의료 안전 고지 포함</span>`);
  return chips.length ? `<div class="tool-log">${chips.join("")}</div>` : "";
}

function renderChat() {
  const list = $("#chat-list");
  const parts = [];
  if (state.chat.length === 0) {
    const p = state.family?.profile ?? {};
    const age = p.ageMonths != null ? ` · ${p.ageMonths}개월` : "";
    const isDemo = state.family?.isDemo;
    parts.push(`
      <div class="msg assistant">
        <div class="msg-text"><strong>${esc(p.nickname || "우리 아기")}${esc(age)}</strong> 기록을 함께할게요.
${isDemo ? "체험용 가상 아기 '하늘이'의 최근 14일 기록이 준비돼 있어요." : "아직 기록이 없어요. 말하듯 한 줄로 첫 기록을 남겨 보세요."}
아래 예시를 눌러도 돼요.</div>
      </div>`);
  }
  for (const m of state.chat) {
    if (m.role === "user") {
      parts.push(`<div class="msg user"><div class="msg-text">${fmt(m.text)}</div></div>`);
    } else {
      parts.push(`<div class="msg assistant ${m.error ? "error" : ""}"><div class="msg-text">${fmt(m.text)}</div>${m.error ? "" : toolLogHtml(m)}</div>`);
    }
  }
  list.innerHTML = parts.join("");
  const sug = $("#chat-suggest");
  sug.innerHTML = SUGGESTIONS.map((s) => `<button type="button" class="chip" data-suggest="${esc(s)}">${esc(s)}</button>`).join("");
  requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));
}

function saveChat() {
  try {
    localStorage.setItem("agirok.chat." + state.code, JSON.stringify(state.chat.slice(-40)));
  } catch {
    /* storage full */
  }
}

async function sendMessage(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text || state.busy || !state.code) return;
  state.busy = true;
  $("#chat-input").value = "";
  $("#btn-send").disabled = true;
  state.chat.push({ role: "user", text });
  renderChat();
  const typing = document.createElement("div");
  typing.className = "msg assistant";
  typing.id = "typing-indicator";
  typing.innerHTML = `<div class="typing" aria-label="응답 작성 중"><i></i><i></i><i></i></div>`;
  $("#chat-list").appendChild(typing);
  window.scrollTo(0, document.body.scrollHeight);

  const history = state.chat
    .slice(0, -1)
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-6)
    .map((m) => ({ role: m.role === "user" ? "user" : "model", text: m.text }));

  try {
    const data = await api(`/api/family/${state.code}/chat`, {
      method: "POST",
      body: JSON.stringify({ message: text, history }),
    });
    state.chat.push({
      role: "assistant",
      text: data.reply,
      toolCalls: data.toolCalls,
      guard: data.guard,
      safety: data.safety,
      mode: data.mode,
      modelUsed: data.modelUsed,
    });
    if (data.changed) {
      state.summary = null;
      state.eventsByDate = {};
      state.doctor = null;
      state.memories = null;
      state.memoryResults = null;
    }
  } catch (err) {
    state.chat.push({ role: "assistant", text: `요청을 처리하지 못했어요. ${err.message}`, error: true });
  } finally {
    state.busy = false;
    $("#btn-send").disabled = false;
    saveChat();
    renderChat();
  }
}

function startVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    toast("이 브라우저는 음성 입력을 지원하지 않아요. 키보드 받아쓰기를 써 보세요.");
    return;
  }
  const mic = $("#btn-mic");
  let rec;
  try {
    rec = new SR();
  } catch {
    toast("음성 입력을 시작하지 못했어요.");
    return;
  }
  rec.lang = "ko-KR";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  mic.classList.add("recording");
  rec.onresult = (e) => {
    const t = e.results?.[0]?.[0]?.transcript ?? "";
    if (t) sendMessage(t);
  };
  rec.onerror = () => toast("음성을 듣지 못했어요. 다시 시도해 주세요.");
  rec.onend = () => mic.classList.remove("recording");
  try {
    rec.start();
    toast("듣고 있어요…");
  } catch {
    mic.classList.remove("recording");
  }
}

// ---------- 공통 상태 HTML ----------
function loadingHtml(label = "불러오는 중…") {
  return `<div class="card"><div class="typing" aria-label="${esc(label)}"><i></i><i></i><i></i></div><p class="muted small">${esc(label)}</p></div>`;
}
function errorHtml(err, retryAction = "") {
  return `<div class="card"><div class="empty">
    <div class="empty-emoji">😥</div>
    <div class="empty-title">불러오지 못했어요</div>
    <div class="empty-desc">${esc(err?.message || "잠시 후 다시 시도해 주세요.")}</div>
    ${retryAction ? `<button type="button" class="btn btn-secondary" data-retry="${esc(retryAction)}">다시 시도</button>` : ""}
  </div></div>`;
}

function deltaLine(delta, unit, basis) {
  if (delta == null) return "";
  if (delta === 0) return `<div class="kpi-delta">${esc(basis)} 0${esc(unit)}</div>`;
  const up = delta > 0;
  return `<div class="kpi-delta ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${esc(basis)} ${Math.abs(delta)}${esc(unit)}</div>`;
}

// ---------- 오늘 ----------
async function loadToday() {
  const body = $("#today-body");
  if (!state.code) return;
  if (!state.summary) body.innerHTML = loadingHtml("오늘 기록을 계산하는 중…");
  try {
    const data = await api(`/api/family/${state.code}/summary`);
    state.summary = data;
    renderToday();
  } catch (err) {
    body.innerHTML = errorHtml(err, "today");
  }
}

function eventRowsHtml(events, withActions = false) {
  if (!events.length) return "";
  return `<ul class="event-list">${events
    .map(
      (ev) => `<li class="event-row">
        <span class="event-time">${esc(ev.time)}</span>
        <span class="event-emoji" aria-hidden="true">${TYPE_EMOJI[ev.type] ?? "•"}</span>
        <span class="event-label">${esc(labelOf(ev))}${ev.note ? `<span class="note">${esc(ev.note)}</span>` : ""}</span>
        ${
          withActions
            ? `<span class="event-actions">
          <button type="button" class="icon-btn" data-action="edit" data-id="${esc(ev.id)}" aria-label="기록 수정">수정</button>
          <button type="button" class="icon-btn danger" data-action="delete" data-id="${esc(ev.id)}" aria-label="기록 삭제">삭제</button>
        </span>`
            : ""
        }
      </li>`,
    )
    .join("")}</ul>`;
}

function renderToday() {
  const body = $("#today-body");
  const data = state.summary;
  if (!data) return;
  const d = data.day;
  if (d.eventCount === 0) {
    body.innerHTML = `
      <div class="today-head"><div><div class="today-date">${esc(d.dateLabel)}</div><div class="muted small">${d.isToday ? "오늘" : ""} 기록</div></div></div>
      <div class="card"><div class="empty">
        <div class="empty-emoji">🍼</div>
        <div class="empty-title">아직 이 날의 기록이 없어요</div>
        <div class="empty-desc">대화에서 말하듯 한 줄만 남겨 보세요.<br>예: "새벽 2시 분유 120, 7시 기저귀 갈았어"</div>
        <button type="button" class="btn btn-primary" data-goto="chat">대화에서 기록하기</button>
      </div></div>`;
    return;
  }
  const c = d.comparison;
  const basis = c ? (c.mode === "same_time" ? `어제 같은 시각 대비` : `어제 대비`) : "";
  const basisNote = c ? (c.mode === "same_time" ? `어제 같은 시각(${c.cutoffTime})까지와 비교했어요` : `어제(${c.vsDateMmDd}) 하루와 비교했어요`) : "";
  body.innerHTML = `
    <div class="today-head">
      <div><div class="today-date">${esc(d.dateLabel)}</div><div class="muted small">${d.isToday ? "오늘" : ""} · 기록 ${d.eventCount}건</div></div>
    </div>
    <div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-top">🍼 수유</div>
        <div class="kpi-value">${d.feed.totalMl}<small>ml</small></div>
        <div class="kpi-sub">${d.feed.count}회${d.feed.avgIntervalLabel ? ` · 평균 간격 ${esc(d.feed.avgIntervalLabel)}` : ""}</div>
        ${c ? deltaLine(c.feed.deltaMl, "ml", basis) : ""}
      </div>
      <div class="kpi">
        <div class="kpi-top">🌙 수면</div>
        <div class="kpi-value">${esc(d.sleep.totalLabel)}</div>
        <div class="kpi-sub">낮잠 ${d.sleep.napCount}회${d.sleep.count ? ` · 가장 긴 ${esc(d.sleep.longestLabel)}` : ""}</div>
        ${c ? deltaLine(c.sleep.deltaMin, "분", basis) : ""}
      </div>
      <div class="kpi">
        <div class="kpi-top">🧷 기저귀</div>
        <div class="kpi-value">${d.diaper.total}<small>회</small></div>
        <div class="kpi-sub">소변 ${d.diaper.pee} · 대변 ${d.diaper.poo}${d.diaper.both ? ` · 둘 다 ${d.diaper.both}` : ""}</div>
        ${c ? deltaLine(c.diaper.deltaTotal, "회", basis) : ""}
      </div>
      <div class="kpi">
        <div class="kpi-top">🌡️ 최근 체온</div>
        <div class="kpi-value">${d.temperature.latestC != null ? Number(d.temperature.latestC).toFixed(1) + "<small>℃</small>" : "-"}</div>
        <div class="kpi-sub">${d.temperature.latestAt ? esc(d.temperature.latestAt) + " 측정" : "측정 기록 없음"}</div>
        <div class="kpi-delta">${d.temperature.maxC != null ? `최고 ${Number(d.temperature.maxC).toFixed(1)}℃` : ""}</div>
      </div>
    </div>
    <div class="card">
      <div class="caption">${d.food.count ? `이유식 ${d.food.count}회` : "이유식 기록 없음"}${d.medication.count ? ` · 약 ${esc(d.medication.names.join(", "))}` : ""}${d.milestone.count ? ` · 첫 순간 ${d.milestone.count}건` : ""}</div>
      <div class="section-title">오늘의 타임라인</div>
      ${eventRowsHtml(d.events)}
      ${basisNote ? `<p class="caption">${esc(basisNote)}</p>` : ""}
    </div>`;
}

// ---------- 주간 ----------
async function loadWeek() {
  const body = $("#week-body");
  if (!state.code) return;
  if (!state.summary || state.summary.date !== state.selectedDate) {
    if (!state.summary) body.innerHTML = loadingHtml("주간 기록을 정리하는 중…");
  }
  try {
    if (!state.summary || state.summary.today !== (state.summary.today || "")) {
      const data = await api(`/api/family/${state.code}/summary`);
      state.summary = data;
    }
    if (!state.selectedDate) state.selectedDate = state.summary.today;
    if (!state.eventsByDate[state.selectedDate]) {
      const ev = await api(`/api/family/${state.code}/events?date=${state.selectedDate}`);
      state.eventsByDate[state.selectedDate] = ev.events;
    }
    renderWeek();
  } catch (err) {
    body.innerHTML = errorHtml(err, "week");
  }
}

async function selectWeekDay(date) {
  state.selectedDate = date;
  if (!state.eventsByDate[date]) {
    try {
      const ev = await api(`/api/family/${state.code}/events?date=${date}`);
      state.eventsByDate[date] = ev.events;
    } catch (err) {
      toast(err.message);
    }
  }
  renderWeek();
}

function renderWeek() {
  const body = $("#week-body");
  const data = state.summary;
  if (!data) return;
  const w = data.week;
  const today = data.today;
  const selected = state.selectedDate;
  const maxMl = Math.max(1, ...w.days.map((d) => d.feedMl));
  const maxSleep = Math.max(1, ...w.days.map((d) => d.sleepMin));

  const bars = w.days
    .map(
      (d) => `<div class="bar-col ${d.date === today ? "today" : ""} ${d.date === selected ? "selected" : ""}">
        <div class="bar-val">${d.feedMl || "-"}</div>
        <div class="bar" data-h="${d.feedMl}"></div>
      </div>`,
    )
    .join("");
  const bands = w.days
    .map(
      (d) => `<div class="band-col">
        <div class="band-track"><div class="band-fill" data-h="${d.sleepMin}"></div></div>
        <div class="band-val">${d.sleepMin ? Math.round((d.sleepMin / 60) * 10) / 10 + "h" : "-"}</div>
      </div>`,
    )
    .join("");
  const dayLabels = w.days.map((d) => `<div class="day-label ${d.date === today ? "today" : ""}">${esc(d.weekday)}</div>`).join("");
  const diaperRow = w.days.map((d) => `<div class="day-label">${d.diaperTotal || "-"}</div>`).join("");
  const chips = [...w.days]
    .reverse()
    .map(
      (d) => `<button type="button" class="day-chip ${d.date === selected ? "active" : ""}" data-date="${d.date}" aria-pressed="${d.date === selected}">
        ${esc(d.mmdd)}<small>${esc(d.weekday)}${d.date === today ? " · 오늘" : ""}</small>
      </button>`,
    )
    .join("");

  const selDay = w.days.find((d) => d.date === selected) ?? w.days[w.days.length - 1];
  const selEvents = state.eventsByDate[selected] ?? [];
  const selLabel = selDay ? `${selDay.mmdd} (${selDay.weekday})` : selected;

  body.innerHTML = `
    <div class="week-head">
      <div class="week-title">최근 7일</div>
      <div class="week-range">${esc(w.label)}</div>
      <div class="week-avg">하루 평균 수유 ${w.averages.feedCountPerDay}회 · ${w.averages.feedMlPerDay}ml${w.feed.avgIntervalLabel ? ` · 평균 간격 ${esc(w.feed.avgIntervalLabel)}` : ""}<br>하루 평균 수면 ${esc(w.averages.sleepLabelPerDay)} · 기저귀 ${w.averages.diaperPerDay}회${w.temperature.maxC != null ? ` · 체온 최고 ${Number(w.temperature.maxC).toFixed(1)}℃` : ""}</div>
    </div>
    <div class="card chart-card">
      <div class="chart-title">수유량 (ml)</div>
      <div class="bars">${bars}</div>
      <div class="day-labels">${dayLabels}</div>
    </div>
    <div class="card chart-card">
      <div class="chart-title">수면 (시간)</div>
      <div class="bands">${bands}</div>
    </div>
    <div class="card chart-card">
      <div class="chart-title">기저귀 (회)</div>
      <div class="day-labels">${diaperRow}</div>
    </div>
    <div class="section-title">날짜별 기록 · 수정</div>
    <div class="day-chips">${chips}</div>
    <div class="card">
      <div class="card-title">${esc(selLabel)} 기록 ${selEvents.length}건</div>
      ${
        selEvents.length
          ? eventRowsHtml(selEvents, true)
          : `<div class="empty"><div class="empty-emoji">🗓️</div><div class="empty-title">이 날은 기록이 없어요</div><div class="empty-desc">다른 날짜를 고르거나 대화에서 기록해 보세요.</div></div>`
      }
    </div>`;

  // 막대 높이는 CSSOM으로 설정(CSP inline style 금지 대응)
  $$(".bar", body).forEach((el) => {
    const v = Number(el.dataset.h || 0);
    el.style.height = `${Math.max(4, Math.round((v / maxMl) * 96))}px`;
  });
  $$(".band-fill", body).forEach((el) => {
    const v = Number(el.dataset.h || 0);
    el.style.height = `${Math.max(3, Math.round((v / maxSleep) * 46))}px`;
  });
}

async function refreshAfterEdit(date) {
  delete state.eventsByDate[date];
  try {
    const ev = await api(`/api/family/${state.code}/events?date=${date}`);
    state.eventsByDate[date] = ev.events;
    const data = await api(`/api/family/${state.code}/summary`);
    state.summary = data;
  } catch {
    /* render with stale */
  }
  state.doctor = null;
  state.memories = null;
  state.memoryResults = null;
  renderWeek();
}

// ---------- 수정 모달 ----------
function findEventById(id) {
  for (const list of Object.values(state.eventsByDate)) {
    const ev = list.find((e) => e.id === id);
    if (ev) return ev;
  }
  const inDay = state.summary?.day?.events?.find((e) => e.id === id);
  return inDay ?? null;
}

function openEditModal(ev) {
  if (!ev) return;
  const form = $("#modal-form");
  const type = ev.type;
  const time = ev.time || "12:00";
  const f = [];
  f.push(`<div class="modal-badge">${TYPE_EMOJI[type] ?? ""} ${esc(TYPE_LABEL[type] ?? type)}</div>`);
  f.push(`<label class="field-label" for="edit-start">시작 시각</label><input id="edit-start" name="startTime" class="input" type="time" value="${esc(time)}" required>`);
  if (type === "sleep") f.push(`<label class="field-label" for="edit-end">끝난 시각</label><input id="edit-end" name="endTime" class="input" type="time" value="${esc(ev.endTime || time)}" required>`);
  if (type === "feed") {
    f.push(`<label class="field-label" for="edit-method">종류</label><select id="edit-method" name="method" class="input"><option value="formula" ${ev.method !== "breast" ? "selected" : ""}>분유</option><option value="breast" ${ev.method === "breast" ? "selected" : ""}>모유</option></select>`);
    f.push(`<label class="field-label" for="edit-amount">분유 양(ml)</label><input id="edit-amount" name="amountMl" class="input" type="number" inputmode="numeric" min="1" max="400" value="${ev.amountMl ?? ""}">`);
    f.push(`<label class="field-label" for="edit-dur">수유 시간(분)</label><input id="edit-dur" name="durationMin" class="input" type="number" inputmode="numeric" min="1" max="240" value="${ev.durationMin ?? ""}">`);
  }
  if (type === "food") {
    f.push(`<label class="field-label" for="edit-amt">양</label><input id="edit-amt" name="amountText" class="input" maxlength="20" value="${esc(ev.amountText ?? "")}">`);
    f.push(`<label class="field-label" for="edit-text">내용</label><input id="edit-text" name="text" class="input" maxlength="80" value="${esc(ev.text ?? "")}">`);
  }
  if (type === "diaper") {
    f.push(`<label class="field-label" for="edit-kind">종류</label><select id="edit-kind" name="kind" class="input"><option value="pee" ${ev.kind === "pee" ? "selected" : ""}>소변</option><option value="poo" ${ev.kind === "poo" ? "selected" : ""}>대변</option><option value="both" ${ev.kind === "both" ? "selected" : ""}>소변+대변</option></select>`);
  }
  if (type === "temperature") f.push(`<label class="field-label" for="edit-temp">체온(℃)</label><input id="edit-temp" name="valueC" class="input" type="number" inputmode="decimal" step="0.1" min="34" max="43" value="${ev.valueC ?? ""}" required>`);
  if (type === "medication" || type === "vaccination") f.push(`<label class="field-label" for="edit-name">이름</label><input id="edit-name" name="name" class="input" maxlength="30" value="${esc(ev.name ?? "")}" required>`);
  if (type === "medication") f.push(`<label class="field-label" for="edit-text">용량/메모</label><input id="edit-text" name="text" class="input" maxlength="60" value="${esc(ev.text ?? "")}">`);
  if (type === "milestone") {
    f.push(`<label class="field-label" for="edit-title">제목</label><input id="edit-title" name="title" class="input" maxlength="40" value="${esc(ev.title ?? "")}" required>`);
    f.push(`<label class="field-label" for="edit-text">내용</label><input id="edit-text" name="text" class="input" maxlength="200" value="${esc(ev.text ?? "")}">`);
  }
  if (type === "symptom" || type === "memo") f.push(`<label class="field-label" for="edit-text">내용</label><input id="edit-text" name="text" class="input" maxlength="200" value="${esc(ev.text ?? "")}" required>`);
  f.push(`<label class="field-label" for="edit-note">메모(선택)</label><input id="edit-note" name="note" class="input" maxlength="200" value="${esc(ev.note ?? "")}">`);
  f.push(`<div class="btn-row"><button type="button" class="btn btn-secondary" data-action="cancel-edit">취소</button><button type="submit" class="btn btn-primary">저장</button></div>`);
  f.push(`<button type="button" class="btn btn-danger btn-block" data-action="delete-edit">이 기록 삭제</button>`);
  form.innerHTML = f.join("");
  form.dataset.eventId = ev.id;
  form.dataset.eventDate = ev.date;
  form.dataset.eventType = ev.type;
  $("#modal-title").textContent = "기록 수정";
  $("#modal").hidden = false;
}

function closeModal() {
  $("#modal").hidden = true;
  $("#modal-form").innerHTML = "";
}

function addDaysStrClient(dateStr, n) {
  const ms = Date.parse(`${dateStr}T00:00:00+09:00`) + n * 86400000 + 9 * 3600000;
  return new Date(ms).toISOString().slice(0, 10);
}

async function submitEditModal(e) {
  e.preventDefault();
  const form = $("#modal-form");
  const id = form.dataset.eventId;
  const date = form.dataset.eventDate;
  const type = form.dataset.eventType;
  const ev = findEventById(id);
  if (!ev) {
    toast("기록을 찾지 못했어요.");
    closeModal();
    return;
  }
  const fd = new FormData(form);
  const patch = {};
  const startT = fd.get("startTime");
  if (startT && startT !== ev.time) patch.startAt = `${date}T${startT}`;
  if (type === "sleep") {
    const endT = fd.get("endTime");
    if (endT && endT !== ev.endTime) {
      const endDate = endT > (startT || ev.time) ? date : addDaysStrClient(date, 1);
      patch.endAt = `${endDate}T${endT}`;
    }
  }
  if (type === "feed") {
    const m = fd.get("method");
    if (m && m !== (ev.method ?? "formula")) patch.method = m;
    const amt = String(fd.get("amountMl") || "").trim();
    if (amt !== "" && Number(amt) !== ev.amountMl) patch.amountMl = Number(amt);
    const dur = String(fd.get("durationMin") || "").trim();
    if (dur !== "" && Number(dur) !== ev.durationMin) patch.durationMin = Number(dur);
  }
  if (type === "food") {
    const a = String(fd.get("amountText") || "").trim();
    if (a !== (ev.amountText ?? "")) patch.amountText = a || null;
    const t = String(fd.get("text") || "").trim();
    if (t !== (ev.text ?? "")) patch.text = t || null;
  }
  if (type === "diaper") {
    const k = fd.get("kind");
    if (k && k !== (ev.kind ?? "pee")) patch.kind = k;
  }
  if (type === "temperature") {
    const v = Number(fd.get("valueC"));
    if (v !== ev.valueC) patch.valueC = v;
  }
  if (type === "medication" || type === "vaccination") {
    const n = String(fd.get("name") || "").trim();
    if (n !== (ev.name ?? "")) patch.name = n;
    if (type === "medication") {
      const t = String(fd.get("text") || "").trim();
      if (t !== (ev.text ?? "")) patch.text = t || null;
    }
  }
  if (type === "milestone") {
    const ti = String(fd.get("title") || "").trim();
    if (ti !== (ev.title ?? "")) patch.title = ti;
    const t = String(fd.get("text") || "").trim();
    if (t !== (ev.text ?? "")) patch.text = t || null;
  }
  if (type === "symptom" || type === "memo") {
    const t = String(fd.get("text") || "").trim();
    if (t !== (ev.text ?? "")) patch.text = t;
  }
  const note = String(fd.get("note") || "").trim();
  if (note !== (ev.note ?? "")) patch.note = note || null;

  if (Object.keys(patch).length === 0) {
    closeModal();
    toast("바뀐 내용이 없어요.");
    return;
  }
  try {
    await api(`/api/family/${state.code}/events/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ patch }) });
    closeModal();
    toast("수정했어요.");
    await refreshAfterEdit(date);
  } catch (err) {
    toast(err.message);
  }
}

async function deleteFromModal() {
  const form = $("#modal-form");
  const id = form.dataset.eventId;
  const date = form.dataset.eventDate;
  try {
    await api(`/api/family/${state.code}/events/${encodeURIComponent(id)}`, { method: "DELETE" });
    closeModal();
    toast("삭제했어요.");
    await refreshAfterEdit(date);
  } catch (err) {
    toast(err.message);
  }
}

async function deleteEventFromRow(id) {
  const ev = findEventById(id);
  const date = ev?.date ?? state.selectedDate;
  try {
    await api(`/api/family/${state.code}/events/${encodeURIComponent(id)}`, { method: "DELETE" });
    toast("삭제했어요.");
    await refreshAfterEdit(date);
  } catch (err) {
    toast(err.message);
  }
}

// ---------- 문진표 ----------
async function loadDoctor() {
  const body = $("#doctor-body");
  if (!state.code) return;
  if (!state.doctor || state.doctor.days !== state.doctorDays) body.innerHTML = loadingHtml("문진표를 정리하는 중…");
  try {
    const data = await api(`/api/family/${state.code}/doctor-note?days=${state.doctorDays}`);
    state.doctor = data.note;
    renderDoctor();
  } catch (err) {
    body.innerHTML = errorHtml(err, "doctor");
  }
}

function renderDoctor() {
  const body = $("#doctor-body");
  const note = state.doctor;
  if (!note) return;
  const s = note.summary;
  const seg = [3, 5, 7, 14]
    .map((d) => `<button type="button" class="chip ${d === state.doctorDays ? "active" : ""}" data-days="${d}" aria-pressed="${d === state.doctorDays}">최근 ${d}일</button>`)
    .join("");
  const head = `<div class="doctor-head"><div class="doctor-title">병원 방문 전 문진표</div><div class="doctor-sub">${esc(note.baby.nickname)}${note.baby.ageMonths != null ? " · " + note.baby.ageMonths + "개월" : ""} · ${esc(note.rangeLabel)}</div></div>`;
  if (s.eventCount === 0) {
    body.innerHTML = `${head}
      <div class="seg-row">${seg}</div>
      <div class="card"><div class="empty">
        <div class="empty-emoji">📋</div>
        <div class="empty-title">최근 ${note.days}일 기록이 없어요</div>
        <div class="empty-desc">대화에서 기록을 남기면 병원에 보여줄 문진표가 여기에 만들어져요.</div>
        <button type="button" class="btn btn-primary" data-goto="chat">대화에서 기록하기</button>
      </div></div>`;
    return;
  }
  body.innerHTML = `${head}
    <div class="seg-row">${seg}</div>
    <div class="tiles-3">
      <div class="tile"><div class="tile-label">체온 최고</div><div class="tile-value">${s.tempMaxC != null ? Number(s.tempMaxC).toFixed(1) + "<small>℃</small>" : "-"}</div><div class="kpi-sub">${esc(s.tempMaxLabel ?? "")}</div></div>
      <div class="tile"><div class="tile-label">37.5℃ 이상</div><div class="tile-value">${s.feverCount}<small>회</small></div><div class="kpi-sub">측정 ${s.tempReadingCount}회</div></div>
      <div class="tile"><div class="tile-label">하루 평균 수유</div><div class="tile-value">${s.feedAvgPerDay}<small>회</small></div><div class="kpi-sub">${s.feedMlAvgPerDay}ml</div></div>
      <div class="tile"><div class="tile-label">하루 평균 수면</div><div class="tile-value">${esc(s.sleepAvgLabelPerDay)}</div><div class="kpi-sub">낮잠 ${s.napCount}회</div></div>
      <div class="tile"><div class="tile-label">기저귀</div><div class="tile-value">${s.diaperAvgPerDay}<small>회/일</small></div><div class="kpi-sub">소변 ${s.diaperPeeTotal} · 대변 ${s.diaperPooTotal}</div></div>
      <div class="tile"><div class="tile-label">증상 메모</div><div class="tile-value">${s.symptomCount}<small>건</small></div><div class="kpi-sub">${s.medicationNames.length ? "약 " + esc(s.medicationNames.join(", ")) : "복용 약 없음"}</div></div>
    </div>
    <pre id="doctor-text" class="doctor-note-text">${esc(note.timelineText)}</pre>
    <div class="doctor-actions no-print">
      <button type="button" id="btn-copy" class="btn btn-primary">문진표 복사</button>
      <button type="button" id="btn-print" class="btn btn-secondary">인쇄 / PDF 저장</button>
    </div>
    <p class="footnote">${esc(note.notice)}</p>`;
}

async function copyDoctorNote() {
  const text = state.doctor?.timelineText ?? "";
  if (!text) return;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      toast("문진표를 복사했어요.");
      return;
    }
    throw new Error("no clipboard");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    toast(ok ? "문진표를 복사했어요." : "복사하지 못했어요. 문진표를 길게 눌러 복사해 주세요.");
  }
}

// ---------- 기억 ----------
async function loadMemory() {
  const body = $("#memory-body");
  if (!state.code) return;
  if (!state.memories && !state.memoryResults) body.innerHTML = loadingHtml("기억을 불러오는 중…");
  if (state.memories) {
    renderMemory();
    return;
  }
  try {
    const data = await api(`/api/family/${state.code}/memories`);
    state.memories = data;
    renderMemory();
  } catch (err) {
    body.innerHTML = errorHtml(err, "memory");
  }
}

async function runMemorySearch(query) {
  const q = String(query ?? "").trim();
  if (!q) {
    toast("찾을 내용을 입력해 주세요.");
    return;
  }
  state.memoryQuery = q.slice(0, 60);
  try {
    const data = await api(`/api/family/${state.code}/search?q=${encodeURIComponent(state.memoryQuery)}`);
    state.memoryResults = data;
    renderMemory();
  } catch (err) {
    toast(err.message);
  }
}

function memCardHtml(item) {
  const semantic = (item.matchedBy ?? []).includes("semantic");
  const keyword = (item.matchedBy ?? []).includes("keyword");
  const tags = [];
  if (keyword) tags.push(`<span class="tag bm25">키워드</span>`);
  if (semantic) tags.push(`<span class="tag semantic">의미 유사${item.similarity != null ? " " + item.similarity : ""}</span>`);
  return `<div class="card mem-card">
    <div class="mem-date">${esc(item.mmdd)}<small>${esc(item.weekday ?? "")}</small></div>
    <div class="mem-body">
      <div class="mem-title">${TYPE_EMOJI[item.type] ?? "⭐"} ${esc(item.title)}</div>
      ${item.text ? `<div class="mem-text">${esc(item.text)}</div>` : ""}
      <div class="mem-meta"><span class="tag">${esc(item.typeLabel)}</span><span>${esc(item.time)}</span>${tags.join("")}</div>
    </div>
  </div>`;
}

function renderMemory() {
  const body = $("#memory-body");
  const chips = ["처음 뒤집기", "웃음", "이유식", "콧물"].map((q) => `<button type="button" class="chip" data-mq="${esc(q)}">${esc(q)}</button>`).join("");
  const head = `
    <div class="week-title">기억 검색</div>
    <div class="week-range">첫 순간·메모·증상·이유식 기록을 찾아봐요</div>
    <div class="memory-search" role="search">
      <input id="memory-input" class="input" maxlength="60" placeholder="예: 처음 뒤집은 날" aria-label="기억 검색어" value="${esc(state.memoryQuery)}" autocomplete="off" enterkeyhint="search">
      <button type="button" id="btn-msearch" class="btn btn-primary">검색</button>
    </div>
    <div class="suggest-row" aria-label="추천 검색어">${chips}</div>`;

  let content = "";
  if (state.memoryResults) {
    const r = state.memoryResults;
    const modeTag = `<span class="tag ${r.mode === "hybrid" ? "hybrid" : "bm25"}">${esc(r.searchMode ?? (r.mode === "hybrid" ? "하이브리드(BM25+임베딩)" : "키워드(BM25)"))}</span>`;
    if (r.count === 0) {
      content = `<div class="section-title">“${esc(r.query)}” 검색 결과 ${modeTag}</div>
        <div class="card"><div class="empty"><div class="empty-emoji">🔍</div><div class="empty-title">찾는 기록이 없어요</div><div class="empty-desc">다른 키워드로 찾아보거나, 대화에서 메모로 남겨 보세요.</div></div></div>`;
    } else {
      content = `<div class="section-title">“${esc(r.query)}” 검색 결과 ${r.count}건 ${modeTag}</div>${r.results.map(memCardHtml).join("")}`;
    }
  } else if (state.memories) {
    const m = state.memories;
    if (m.total === 0) {
      content = `<div class="section-title">첫 순간 타임라인</div>
        <div class="card"><div class="empty"><div class="empty-emoji">⭐</div><div class="empty-title">아직 기억으로 남긴 기록이 없어요</div><div class="empty-desc">대화에서 "오늘 처음으로 뒤집었어!"처럼 말하면 첫 순간으로 남아요.</div><button type="button" class="btn btn-primary" data-goto="chat">대화에서 기록하기</button></div></div>`;
    } else {
      const milestones = m.milestones ?? [];
      const others = (m.items ?? []).filter((i) => i.type !== "milestone");
      content = `
        <div class="section-title">첫 순간 타임라인 ${milestones.length ? milestones.length + "개" : ""}</div>
        ${milestones.length ? milestones.map(memCardHtml).join("") : `<div class="card"><div class="empty"><div class="empty-title">첫 순간 기록이 아직 없어요</div></div></div>`}
        <div class="section-title">메모 · 증상 ${others.length ? others.length + "개" : ""}</div>
        ${others.length ? others.map(memCardHtml).join("") : `<div class="card"><div class="empty"><div class="empty-title">메모가 아직 없어요</div></div></div>`}`;
    }
  }
  body.innerHTML = head + content;
}

// ---------- 실제 Gemini 라이브 실행 기록(정적 체험 모드 증빙) ----------
let evidenceCache = null;
const EVIDENCE_CATS = { log: "기록", summary: "요약", doctor: "문진표", search: "기억", edit: "수정", safety: "안전" };

function closeEvidence() {
  const m = $("#evidence-modal");
  if (m) m.hidden = true;
}

function evidenceItemHtml(c) {
  const chips = [];
  for (const t of c.toolCalls ?? []) {
    chips.push(`<span class="tool-badge ${t.ok ? "" : "fail"}">🔧 ${esc(t.name)} · ${esc(t.badge || (t.ok ? "성공" : "오류"))}</span>`);
  }
  const g = c.guard?.status;
  if (g) {
    const label =
      g === "pass"
        ? "숫자 가드 통과"
        : g === "regenerated"
          ? `숫자 가드 · 재생성 1회(감지: ${(c.guard.violations ?? []).map((v) => v.token).join(", ")})`
          : "숫자 가드 · 수치 일부 숨김";
    chips.push(`<span class="guard-chip ${g === "pass" ? "" : "warn"}">✓ ${esc(label)}</span>`);
  }
  if (c.safety?.medical) chips.push(`<span class="guard-chip warn">🛡 의료 안전 고지 포함</span>`);
  const checks = c.checks ?? [];
  const okChecks = checks.filter((x) => x.ok).length;
  const checkHtml = checks
    .map((x) => `<li class="${x.ok ? "ok" : "ng"}">${x.ok ? "✓" : "✗"} <code>${esc(x.name)}</code>${x.detail ? ` — ${esc(x.detail)}` : ""}</li>`)
    .join("");
  return `<div class="ev-item">
    <div class="ev-top"><span class="tag">${esc(c.id)} · ${esc(EVIDENCE_CATS[c.category] ?? c.category)}</span><span class="ev-model">${esc(c.modelUsed || "-")}</span></div>
    <div class="ev-q">Q. ${esc(c.message)}</div>
    <div class="tool-log">${chips.join("")}</div>
    <details><summary>답변·검증 항목 보기 (검증 ${okChecks}/${checks.length} 통과)</summary>
      <div class="ev-a">${fmt(c.reply || "")}</div>
      <ul class="ev-checks">${checkHtml}</ul>
    </details>
  </div>`;
}

async function openEvidence() {
  const modal = $("#evidence-modal");
  const body = $("#evidence-body");
  if (!modal || !body) return;
  modal.hidden = false;
  if (!evidenceCache) {
    body.innerHTML = `<p class="muted small">불러오는 중…</p>`;
    try {
      const res = await fetch("./live-evidence.json", { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      evidenceCache = await res.json();
    } catch {
      body.innerHTML = `<p class="muted small">기록을 불러오지 못했어요. 저장소의 evals/results-live.json 을 확인해 주세요.</p>`;
      return;
    }
  }
  const d = evidenceCache;
  const cases = d.cases ?? [];
  const totalChecks = cases.reduce((n, c) => n + (c.checks ?? []).length, 0);
  const passedChecks = cases.reduce((n, c) => n + (c.checks ?? []).filter((x) => x.ok).length, 0);
  const passed = cases.filter((c) => c.pass).length;
  const models = [...new Set(cases.map((c) => c.modelUsed).filter(Boolean))].join(" · ");
  const dateStr = String(d.now || d.finishedAt || "").slice(0, 10);
  body.innerHTML = `
    <div class="ev-note">
      <strong>서버에서 실제 Gemini API로 실행해 저장한 기록(evals/results-live.json 원본)</strong>입니다.
      ${esc(dateStr)} 실행 · 라이브 <b>${passed}/${cases.length}</b> 통과 · 자동 검증 항목 <b>${passedChecks}/${totalChecks}</b> 통과 · 모델 ${esc(models)}.<br>
      이 체험 URL은 서버가 없어 같은 에이전트 코어를 브라우저 규칙 기반으로 실행합니다. 실제 LLM function calling(도구 선택·인자 생성·숫자 가드 재생성)은 이 기록과 시연 영상에서 그대로 확인하실 수 있습니다.
    </div>
    ${cases.map(evidenceItemHtml).join("")}`;
}

// ---------- 이벤트 바인딩 ----------
function bindEvents() {
  document.addEventListener("click", (e) => {
    const t = e.target.closest("button, [data-goto]");
    if (!t) return;
    if (t.id === "btn-demo") return void enterDemo();
    if (t.id === "btn-join") return void joinByCode();
    if (t.id === "btn-create") return void createFamily();
    if (t.id === "family-chip") return void showScreen("onboarding");
    if (t.classList.contains("tab")) return void showScreen(t.dataset.screen);
    if (t.id === "btn-send") return void sendMessage($("#chat-input").value);
    if (t.id === "btn-mic") return void startVoice();
    if (t.dataset.suggest) return void sendMessage(t.dataset.suggest);
    if (t.dataset.goto) return void showScreen(t.dataset.goto);
    if (t.dataset.date) return void selectWeekDay(t.dataset.date);
    if (t.dataset.action === "edit") return void openEditModal(findEventById(t.dataset.id));
    if (t.dataset.action === "delete") return void deleteEventFromRow(t.dataset.id);
    if (t.dataset.action === "cancel-edit") return void closeModal();
    if (t.dataset.action === "delete-edit") return void deleteFromModal();
    if (t.dataset.days) {
      state.doctorDays = Number(t.dataset.days);
      state.doctor = null;
      return void loadDoctor();
    }
    if (t.id === "btn-copy") return void copyDoctorNote();
    if (t.id === "btn-print") return void window.print();
    if (t.id === "btn-msearch") return void runMemorySearch($("#memory-input").value);
    if (t.id === "btn-evidence") return void openEvidence();
    if (t.id === "btn-evidence-close") return void closeEvidence();
    if (t.dataset.mq) {
      state.memoryQuery = t.dataset.mq;
      return void runMemorySearch(t.dataset.mq);
    }
    if (t.dataset.retry) {
      const map = { today: loadToday, week: loadWeek, doctor: loadDoctor, memory: () => { state.memories = null; state.memoryResults = null; return loadMemory(); } };
      return void (map[t.dataset.retry]?.() ?? loadToday());
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    if (e.target.id === "chat-input") {
      e.preventDefault();
      void sendMessage($("#chat-input").value);
    } else if (e.target.id === "memory-input") {
      e.preventDefault();
      void runMemorySearch($("#memory-input").value);
    } else if (e.target.id === "input-code") {
      e.preventDefault();
      void joinByCode();
    }
  });

  $("#modal-form").addEventListener("submit", submitEditModal);
  $("#modal").addEventListener("click", (e) => {
    if (e.target.id === "modal") closeModal();
  });
  $("#evidence-modal").addEventListener("click", (e) => {
    if (e.target.id === "evidence-modal") closeEvidence();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#modal").hidden) closeModal();
    if (e.key === "Escape" && !$("#evidence-modal").hidden) closeEvidence();
  });
}

async function boot() {
  bindEvents();
  // 정적 호스팅(GitHub Pages) 브라우저 내 체험 모드가 준비될 때까지 기다린다(서버 호스트면 즉시 통과)
  if (window.__agirokStaticDemoReady) {
    try {
      await window.__agirokStaticDemoReady;
    } catch {
      /* 실패하면 그대로 서버 모드로 시도 */
    }
  }
  try {
    state.health = await api("/api/health");
  } catch {
    state.health = null;
  }
  renderMode();
  const saved = localStorage.getItem(LS_CODE);
  if (saved) {
    try {
      const data = await api(`/api/family/${saved}`);
      setFamily(data.family);
      showScreen("chat");
      return;
    } catch {
      localStorage.removeItem(LS_CODE);
    }
  }
  showScreen("onboarding");
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

boot();
