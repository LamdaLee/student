// 교육생 명단(개인정보) 화면 — 운영진 전용. app.js 의 관리 화면에서 불러 씁니다.
// - 10초마다 서버에서 목록을 다시 받아, 다른 운영진이 바꾼 내용이 바로 보입니다.
// - 사진은 서버에서 받아 이 탭의 메모리에만 두고, 명단 화면을 떠나면 지웁니다.
// - 10분 동안 손대지 않으면 화면을 가립니다. 인쇄도 막습니다(style.css 의 body.pii).
let ui; // app.js 의 도우미: h, api, toast, action, loading, fmtDateTime, state, rerender

const POLL_MS = 10_000;
const IDLE_MS = 10 * 60_000;
const ACK_KEY = "roster-ack";
const ACK_DAYS = 30;

// 서버(lib/roster.js)와 같은 칸·글자 수
const FIELDS = [
  ["name", "이름", 20],
  ["cls", "반", 10],
  ["sid", "학번", 20],
  ["team1", "1차 팀", 30],
  ["team2", "2차 팀", 30],
  ["birth", "생년월일", 20],
  ["phone", "전화번호", 20],
  ["duty", "역할", 50],
  ["snack", "간식", 100],
  ["major", "전공", 60],
  ["story", "소개", 500],
  ["note", "메모", 2000],
];
const MULTILINE = new Set(["story", "note"]);

export const CAUTIONS = [
  "이 명단은 교육 운영 목적으로만 봅니다. 운영진이 아닌 사람(훈련생 포함)에게 보여 주거나 전달하지 마세요.",
  "화면 캡처·사진 촬영, 엑셀·카톡·메모 앱으로 옮겨 적기, 외부 공유를 하지 마세요. 꼭 필요하면 담당자와 먼저 상의하세요.",
  "누가 언제 누구의 정보를 열어 보고 고쳤는지 모두 기록됩니다(명단 → 기록).",
  "공용 PC나 다른 사람 기기에서 썼다면 반드시 로그아웃하세요. 10분 동안 손대지 않으면 화면이 자동으로 가려집니다.",
  "상담 기록·메모에는 건강·가정사 같은 민감한 내용을 꼭 필요한 만큼만, 사실대로 적으세요. 본인이 열람을 요청할 수 있는 내용입니다.",
  "사진은 본인이 동의한 것만 올리고, 교체·삭제 요청이 있으면 바로 반영하세요.",
  "예전 명단 HTML 파일은 가져오기를 마친 뒤 내려받기 폴더·카톡·메일 등에서 지워 주세요.",
  "과정이 끝나면 '명단 전체 삭제'로 파기합니다(보관 기간은 기관 지침을 따릅니다).",
  "잘못 보냈거나 유출이 의심되면 바로 책임자에게 알려 주세요.",
];

const photoCache = new Map(); // `${id}:${photoVer}:${size}` → data URL (메모리에만)
let pollTimer = null;
let pollFn = null;
let lastActive = Date.now();
let people = [];
const filters = { q: "", cls: "", team: "", sort: "name" };

export function rosterInit(helpers) {
  ui = helpers;
  for (const ev of ["pointerdown", "keydown", "scroll", "touchstart"])
    window.addEventListener(ev, () => (lastActive = Date.now()), { passive: true, capture: true });
  setInterval(checkIdle, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    checkIdle();
    if (pollFn) pollFn();
  });
}

// 다른 화면으로 갈 때마다 부릅니다. 명단 화면 안에서 이동하면(keep) 사진만 남겨 둡니다.
export function rosterLeave(keep = false) {
  clearInterval(pollTimer);
  pollTimer = null;
  pollFn = null;
  if (!keep) {
    photoCache.clear();
    people = [];
    document.body.classList.remove("pii", "wide");
  }
}

function checkIdle() {
  if (!document.body.classList.contains("pii") || Date.now() - lastActive < IDLE_MS) return;
  rosterLeave(false);
  const { h } = ui;
  document.querySelector("#view").replaceChildren(
    h("h1", {}, "화면을 가렸습니다"),
    h(
      "section",
      { class: "card" },
      h("p", {}, "개인정보 보호를 위해 10분 동안 사용하지 않은 명단 화면을 가렸습니다."),
      h("button", { class: "btn primary block", onclick: () => ((lastActive = Date.now()), ui.rerender()) }, "다시 열기"),
      h("a", { class: "btn block", href: "#admin" }, "관리 화면으로"),
    ),
  );
}

function startPoll(fn) {
  clearInterval(pollTimer);
  pollFn = () => document.visibilityState === "visible" && fn().catch(() => {});
  pollTimer = setInterval(pollFn, POLL_MS);
}

const myName = () => ui.state.me.member.name;
const byKo = (a, b) => String(a).localeCompare(String(b), "ko", { numeric: true });

// ---------------- 주의사항 ----------------
function acked() {
  try {
    return Date.now() - Number(localStorage.getItem(ACK_KEY) || 0) < ACK_DAYS * 86_400_000;
  } catch {
    return false;
  }
}
function cautionList() {
  return ui.h("ol", { class: "caution" }, CAUTIONS.map((c) => ui.h("li", {}, c)));
}
function renderAck(body, next) {
  const { h } = ui;
  body.replaceChildren(
    h(
      "section",
      { class: "card caution-card" },
      h("h2", {}, "🔒 교육생 명단 열람 전 주의사항"),
      h("p", { class: "small" }, "이 화면에는 교육생의 이름·사진·연락처·생년월일·상담 기록이 있습니다. 아래 내용을 읽고 확인해 주세요."),
      cautionList(),
      h(
        "button",
        {
          class: "btn primary block",
          onclick: () => {
            try {
              localStorage.setItem(ACK_KEY, String(Date.now()));
            } catch {}
            window.scrollTo(0, 0);
            next();
          },
        },
        "위 내용을 확인했습니다",
      ),
      h("p", { class: "hint" }, `확인은 이 기기에서 ${ACK_DAYS}일 동안 유지됩니다.`),
    ),
  );
}

// ---------------- 사진 ----------------
const queue = [];
let active = 0;
function pump() {
  while (active < 4 && queue.length) {
    const job = queue.shift();
    active++;
    job()
      .catch(() => {})
      .finally(() => {
        active--;
        pump();
      });
  }
}
function photoBox(p, size = "thumb") {
  const { h } = ui;
  const box = h("div", { class: `rphoto${size === "full" ? " full" : ""}` });
  if (!p.hasPhoto) {
    box.append(h("span", {}, "사진 없음"));
    return box;
  }
  const img = h("img", { alt: `${p.name} 사진`, draggable: "false" });
  box.append(img);
  const key = `${p.id}:${p.photoVer}:${size}`;
  if (photoCache.has(key)) img.src = photoCache.get(key);
  else {
    queue.push(async () => {
      const r = await ui.api(`/api/admin/roster/${encodeURIComponent(p.id)}/photo/${size}`);
      if (r.photo) {
        photoCache.set(key, r.photo);
        img.src = r.photo;
      }
    });
    pump();
  }
  return box;
}

function readDataUrl(file) {
  return new Promise((ok, no) => {
    const fr = new FileReader();
    fr.onload = () => ok(fr.result);
    fr.onerror = () => no(new Error("파일을 읽지 못했습니다."));
    fr.readAsDataURL(file);
  });
}
function loadImage(src) {
  return new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => no(new Error("이 사진 형식은 열 수 없습니다. JPG나 PNG로 올려 주세요."));
    img.src = src;
  });
}
// 세로 3:4 로 가운데를 기준으로 잘라 JPEG 로 만듭니다(원본 600×800, 목록용 240×320).
function crop(img, w, hgt, quality) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = hgt;
  const s = Math.max(w / img.width, hgt / img.height);
  const dw = img.width * s;
  const dh = img.height * s;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, hgt);
  g.drawImage(img, (w - dw) / 2, (hgt - dh) / 2, dw, dh);
  return c.toDataURL("image/jpeg", quality);
}
async function makePhotos(src) {
  const img = await loadImage(src);
  return { photo: crop(img, 600, 800, 0.82), thumb: crop(img, 240, 320, 0.75) };
}

// ---------------- 공통 ----------------
async function loadPeople() {
  const r = await ui.api("/api/admin/roster");
  people = r.people;
  return people;
}
function datalists() {
  const { h } = ui;
  const opts = (key) => [...new Set(people.map((p) => p[key]).filter(Boolean))].sort(byKo).map((v) => h("option", { value: v }));
  return [h("datalist", { id: "dl-team1" }, opts("team1")), h("datalist", { id: "dl-team2" }, opts("team2")), h("datalist", { id: "dl-cls" }, opts("cls"))];
}
function fieldInput(key, label, max, value) {
  const { h } = ui;
  const attrs = { name: key, maxlength: String(max), "aria-label": label };
  if (key === "team1" || key === "team2" || key === "cls") attrs.list = `dl-${key}`;
  if (key === "phone") Object.assign(attrs, { type: "tel", inputmode: "tel", placeholder: "010-0000-0000", autocomplete: "off" });
  if (key === "birth") Object.assign(attrs, { placeholder: "예: 01.02.03", autocomplete: "off" });
  if (key === "name") attrs.required = true;
  const el = MULTILINE.has(key) ? h("textarea", { ...attrs, rows: key === "note" ? "4" : "2" }) : h("input", attrs);
  el.value = value ?? "";
  return el;
}
function crumbs(...items) {
  const { h } = ui;
  return h("div", { class: "row crumbs" }, h("a", { href: "#admin/roster" }, "← 교육생 명단"), ...items);
}

// ---------------- 진입 ----------------
export async function adminRoster(body, arg) {
  document.body.classList.add("pii", "wide");
  lastActive = Date.now();
  if (!acked()) return renderAck(body, () => adminRoster(body, arg));
  const pages = { new: rosterNew, team2: rosterTeam2, import: rosterImport, audit: rosterAudit, purge: rosterPurge };
  if (!arg) return rosterList(body);
  if (pages[arg]) return pages[arg](body);
  return rosterDetail(body, arg);
}

// ---------------- 목록 ----------------
async function rosterList(body) {
  const { h } = ui;
  await loadPeople();
  const live = h("span", { class: "live" });
  const changes = h("ul", { class: "changes" });
  const grid = h("div", { class: "rgrid" });
  const summary = h("p", { class: "muted small" });
  const q = h("input", { type: "search", placeholder: "이름·학번·팀·역할 검색", value: filters.q, "aria-label": "검색" });
  const cls = h("select", { "aria-label": "반" });
  const team = h("select", { "aria-label": "팀" });
  const sort = h(
    "select",
    { "aria-label": "정렬" },
    [["name", "이름순"], ["sid", "학번순"], ["team1", "1차 팀별"], ["team2", "2차 팀별"]].map(([v, l]) => h("option", { value: v }, l)),
  );
  sort.value = filters.sort;

  const fillSelects = () => {
    const keep = [cls.value || filters.cls, team.value || filters.team];
    const uniq = (k) => [...new Set(people.map((p) => p[k]).filter(Boolean))].sort(byKo);
    cls.replaceChildren(h("option", { value: "" }, "전체 반"), uniq("cls").map((c) => h("option", { value: c }, c)));
    team.replaceChildren(
      h("option", { value: "" }, "전체 팀"),
      h("optgroup", { label: "1차 팀" }, uniq("team1").map((t) => h("option", { value: `1:${t}` }, t))),
      h(
        "optgroup",
        { label: "2차 팀" },
        uniq("team2").map((t) => h("option", { value: `2:${t}` }, t)),
        h("option", { value: "2:" }, "2차 팀 미정"),
      ),
    );
    [cls.value, team.value] = keep;
  };

  const draw = () => {
    Object.assign(filters, { q: q.value.trim(), cls: cls.value, team: team.value, sort: sort.value });
    const [tk, tv] = filters.team ? [filters.team[0] === "1" ? "team1" : "team2", filters.team.slice(2)] : [];
    const list = people
      .filter((p) => !filters.cls || p.cls === filters.cls)
      .filter((p) => !tk || p[tk] === tv)
      .filter((p) => !filters.q || [p.name, p.sid, p.team1, p.team2, p.duty, p.major, p.cls].join(" ").toLowerCase().includes(filters.q.toLowerCase()))
      .sort((a, b) => byKo(a[filters.sort] || "￿", b[filters.sort] || "￿") || byKo(a.name, b.name));
    const noTeam2 = people.filter((p) => !p.team2).length;
    summary.textContent = `${people.length}명${list.length !== people.length ? ` 중 ${list.length}명 표시` : ""} · 사진 ${people.filter((p) => p.hasPhoto).length}명 · 2차 팀 미정 ${noTeam2}명`;
    grid.replaceChildren(
      ...list.map((p) =>
        h(
          "a",
          { class: "rcard", href: `#admin/roster/${encodeURIComponent(p.id)}` },
          photoBox(p),
          h(
            "div",
            { class: "rmeta" },
            h("div", { class: "rname" }, p.name, p.logCount ? h("span", { class: "tag wait" }, `상담 ${p.logCount}`) : null),
            h("div", { class: "rsub" }, [p.cls, p.sid].filter(Boolean).join(" · ")),
            h("div", { class: "rteams" }, h("span", { class: "t1" }, p.team1 || "1차 —"), h("span", { class: p.team2 ? "t2" : "t2 none" }, p.team2 || "2차 미정")),
            p.duty || p.major ? h("div", { class: "rsub" }, [p.duty, p.major].filter(Boolean).join(" · ")) : null,
          ),
        ),
      ),
    );
    if (!list.length)
      grid.append(h("p", { class: "muted" }, people.length ? "조건에 맞는 사람이 없습니다." : "아직 명단이 비어 있습니다. '가져오기'로 예전 명단 파일을 올리거나 '+ 등록'으로 한 명씩 추가하세요."));
  };
  for (const el of [cls, team, sort]) el.addEventListener("change", draw);
  q.addEventListener("input", draw);
  fillSelects();
  draw();

  const stamp = () => new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(Date.now());
  const setLive = (ok) => {
    live.className = ok ? "live" : "live off";
    live.textContent = ok ? `실시간 반영 중 · ${stamp()} 확인` : "연결이 끊겼어요. 다시 시도하는 중…";
  };
  setLive(true);
  let sig = JSON.stringify(people);
  startPoll(async () => {
    const before = new Map(people.map((p) => [p.id, p]));
    try {
      await loadPeople();
    } catch (err) {
      setLive(false);
      throw err;
    }
    setLive(true);
    const next = JSON.stringify(people);
    if (next === sig) return;
    sig = next;
    const notes = [];
    for (const p of people) {
      const old = before.get(p.id);
      if (!old) notes.push(`${p.updatedBy}님이 ${p.name} 등록`);
      else if (old.ver !== p.ver && p.updatedBy !== myName()) notes.push(`${p.updatedBy}님이 ${p.name} 정보 수정`);
      before.delete(p.id);
    }
    for (const gone of before.values()) notes.push(`${gone.name} 삭제됨`);
    for (const n of notes.slice(0, 5)) changes.prepend(h("li", {}, `🔄 ${stamp()} ${n}`));
    while (changes.children.length > 5) changes.lastChild.remove();
    fillSelects();
    draw();
  });

  body.replaceChildren(
    h(
      "div",
      { class: "row rhead" },
      h("h2", { class: "grow" }, "교육생 명단"),
      h("a", { class: "btn small primary", href: "#admin/roster/new" }, "+ 등록"),
      h("a", { class: "btn small", href: "#admin/roster/team2" }, "2차 팀 입력"),
      h("a", { class: "btn small", href: "#admin/roster/import" }, "가져오기"),
      h("a", { class: "btn small", href: "#admin/roster/audit" }, "기록"),
    ),
    h("div", { class: "row" }, live),
    changes,
    h("details", { class: "card caution-card" }, h("summary", {}, "🔒 개인정보 주의사항"), cautionList()),
    h("div", { class: "rtools" }, q, cls, team, sort),
    summary,
    grid,
    h("p", { class: "center" }, h("a", { class: "link-btn danger-link", href: "#admin/roster/purge" }, "과정 종료 후 명단 전체 삭제")),
  );
}

// ---------------- 한 사람 ----------------
async function rosterDetail(body, id) {
  const { h, api, toast, action } = ui;
  body.replaceChildren(crumbs(), ui.loading());
  let r;
  try {
    [r] = await Promise.all([api(`/api/admin/roster/${encodeURIComponent(id)}`), people.length ? null : loadPeople()]);
  } catch (err) {
    return body.replaceChildren(crumbs(), h("p", { class: "card bad" }, err.message));
  }
  let p = r.person;
  const inputs = Object.fromEntries(FIELDS.map(([k, l, max]) => [k, fieldInput(k, l, max, p[k])]));
  const dirtyNote = h("span", { class: "muted small grow" });
  const banner = h("div", { class: "hint-box warn", hidden: true });
  const lastEdit = () => `마지막 수정: ${p.updatedBy || "-"} · ${ui.fmtDateTime(p.updatedAt)}`;
  const editInfo = h("p", { class: "muted small" }, lastEdit());
  const changed = () => FIELDS.map(([k]) => k).filter((k) => inputs[k].value.trim() !== (p[k] ?? ""));
  const refreshDirty = () => {
    const c = changed();
    dirtyNote.textContent = c.length ? `저장하지 않은 변경: ${c.map((k) => FIELDS.find((f) => f[0] === k)[1]).join(", ")}` : "";
    dirtyNote.className = c.length ? "warn small grow" : "muted small grow";
  };
  const reload = () => rosterDetail(body, id);

  const form = h(
    "form",
    {
      class: "rform",
      oninput: refreshDirty,
      onsubmit: action(async () => {
        const c = changed();
        if (!c.length) return toast("바뀐 내용이 없습니다.");
        try {
          const res = await api(`/api/admin/roster/${encodeURIComponent(p.id)}/update`, {
            ver: p.ver,
            ...Object.fromEntries(c.map((k) => [k, inputs[k].value])),
          });
          for (const k of c) p[k] = inputs[k].value.trim();
          p = { ...p, ver: res.ver, updatedAt: res.updatedAt ?? p.updatedAt, updatedBy: myName() };
          const row = people.find((x) => x.id === p.id);
          if (row) Object.assign(row, { ver: p.ver, name: p.name, team1: p.team1, team2: p.team2, updatedBy: p.updatedBy });
          editInfo.textContent = lastEdit();
          title.textContent = p.name;
          refreshDirty();
          toast("저장했습니다.");
        } catch (err) {
          if (err.status === 409) showConflict(err.message);
          throw err;
        }
      }),
    },
    datalists(),
    h(
      "div",
      { class: "fgrid" },
      FIELDS.map(([k, l]) =>
        h("label", { class: `field${MULTILINE.has(k) ? " wide" : ""}${k === "team2" ? " hl" : ""}` }, h("span", {}, l, k === "name" ? " *" : ""), inputs[k]),
      ),
    ),
    h("div", { class: "row savebar" }, dirtyNote, h("button", { class: "btn primary" }, "저장")),
    editInfo,
  );
  const showConflict = (msg) => {
    banner.hidden = false;
    banner.replaceChildren(
      h("span", {}, msg || "다른 운영진이 이 사람의 정보를 바꿨습니다."),
      " ",
      h("button", { type: "button", class: "btn small", onclick: reload }, changed().length ? "새로 불러오기 (내 변경은 사라짐)" : "새로 불러오기"),
    );
  };

  // 사진
  const pbox = h("div", {}, photoBox(p, "full"));
  const file = h("input", { type: "file", accept: "image/*", hidden: true });
  file.addEventListener(
    "change",
    action(async () => {
      const f = file.files[0];
      file.value = "";
      if (!f) return;
      if (f.size > 20 * 1024 * 1024) throw new Error("20MB 이하 사진만 올릴 수 있어요.");
      const ph = await makePhotos(await readDataUrl(f));
      const res = await api(`/api/admin/roster/${encodeURIComponent(p.id)}/photo`, ph);
      p = { ...p, hasPhoto: true, ver: res.ver, photoVer: res.photoVer, updatedBy: myName(), updatedAt: Date.now() };
      photoCache.set(`${p.id}:${p.photoVer}:full`, ph.photo);
      photoCache.set(`${p.id}:${p.photoVer}:thumb`, ph.thumb);
      pbox.replaceChildren(photoBox(p, "full"));
      editInfo.textContent = lastEdit();
      toast("사진을 바꿨습니다.");
    }),
  );
  const photoCol = h(
    "div",
    { class: "pcol" },
    pbox,
    h("button", { type: "button", class: "btn small block", onclick: () => file.click() }, p.hasPhoto ? "사진 바꾸기" : "사진 올리기"),
    p.hasPhoto
      ? h(
          "button",
          {
            type: "button",
            class: "btn small block danger",
            onclick: action(async () => {
              if (!confirm(`${p.name}님의 사진을 지울까요?`)) return;
              await api(`/api/admin/roster/${encodeURIComponent(p.id)}/photo`, { photo: null });
              toast("사진을 지웠습니다.");
              reload();
            }),
          },
          "사진 지우기",
        )
      : null,
    file,
    h("p", { class: "hint" }, "본인이 동의한 사진만 올려 주세요. 세로 3:4로 가운데를 기준으로 잘립니다."),
  );

  // 상담 기록
  const ld = h("input", { type: "date", value: ui.state.me.today, "aria-label": "상담 날짜" });
  const lt = h("textarea", { rows: "3", maxlength: "1000", placeholder: "상담 내용 (꼭 필요한 내용만)", "aria-label": "상담 내용" });
  const logs = h(
    "ul",
    { class: "list" },
    r.logs.length
      ? r.logs.map((l) => {
          const del = h(
            "button",
            {
              class: "btn small danger",
              onclick: action(async () => {
                if (!del.dataset.sure) {
                  del.dataset.sure = "1";
                  del.textContent = "한 번 더 누르면 삭제";
                  return;
                }
                await api(`/api/admin/roster/${encodeURIComponent(p.id)}/logs/${encodeURIComponent(l.id)}/delete`, {});
                toast("삭제했습니다.");
                reload();
              }),
            },
            "삭제",
          );
          return h(
            "li",
            {},
            h("div", { class: "row" }, h("strong", { class: "grow" }, l.day || "날짜 없음"), h("span", { class: "muted small" }, l.createdBy), del),
            h("p", { class: "body" }, l.body),
          );
        })
      : h("li", { class: "muted" }, "아직 기록이 없습니다."),
  );
  const logForm = h(
    "form",
    {
      class: "logadd",
      onsubmit: action(async () => {
        if (changed().length && !confirm("저장하지 않은 정보 변경이 있습니다. 상담 기록을 추가하면 화면을 새로 불러와 그 변경은 사라집니다. 계속할까요?")) return;
        await api(`/api/admin/roster/${encodeURIComponent(p.id)}/logs`, { day: ld.value, body: lt.value });
        toast("상담 기록을 추가했습니다.");
        reload();
      }),
    },
    ld,
    lt,
    h("button", { class: "btn primary" }, "추가"),
  );

  // 삭제
  const confirmName = h("input", { placeholder: `확인을 위해 '${p.name}' 입력`, "aria-label": "삭제 확인 이름" });
  const delCard = h(
    "details",
    { class: "card" },
    h("summary", { class: "bad" }, "이 교육생 삭제"),
    h("p", { class: "small" }, "사진·상담 기록까지 모두 지워지며 되돌릴 수 없습니다. 중도 탈락 등으로 더 이상 필요하지 않을 때만 지워 주세요."),
    h(
      "form",
      {
        onsubmit: action(async () => {
          await api(`/api/admin/roster/${encodeURIComponent(p.id)}/delete`, { confirmName: confirmName.value });
          people = people.filter((x) => x.id !== p.id);
          toast("삭제했습니다.");
          location.hash = "#admin/roster";
        }),
      },
      confirmName,
      h("button", { class: "btn danger block" }, "영구 삭제"),
    ),
  );

  const title = h("span", {}, p.name);
  body.replaceChildren(
    crumbs(),
    banner,
    h("section", { class: "card" }, h("h2", {}, title, " ", h("span", { class: "muted small" }, [p.cls, p.sid].filter(Boolean).join(" · "))), h("div", { class: "rdetail" }, photoCol, form)),
    h("section", { class: "card" }, h("h2", {}, "상담 이력"), logForm, logs),
    delCard,
  );

  // 실시간: 다른 운영진이 바꾸면 내가 고치던 게 없을 때는 바로 반영, 있으면 알려 줍니다.
  startPoll(async () => {
    await loadPeople();
    const row = people.find((x) => x.id === p.id);
    if (!row) {
      banner.hidden = false;
      banner.replaceChildren(h("span", {}, "다른 운영진이 이 사람을 명단에서 삭제했습니다. "), h("a", { class: "btn small", href: "#admin/roster" }, "목록으로"));
      return rosterLeave(true);
    }
    if (row.ver === p.ver) return;
    if (!changed().length && !lt.value.trim() && document.activeElement?.tagName !== "INPUT") {
      toast(`${row.updatedBy}님이 바꾼 내용을 반영했습니다.`);
      return reload();
    }
    showConflict(`${row.updatedBy}님이 방금 이 사람의 정보를 바꿨습니다.`);
  });
}

// ---------------- 새로 등록 ----------------
async function rosterNew(body) {
  const { h, api, toast, action } = ui;
  if (!people.length) await loadPeople().catch(() => {});
  const inputs = Object.fromEntries(FIELDS.map(([k, l, max]) => [k, fieldInput(k, l, max, "")]));
  inputs.cls.value = filters.cls || "DM";
  body.replaceChildren(
    crumbs(),
    h(
      "form",
      {
        class: "card rform",
        onsubmit: action(async () => {
          const r = await api("/api/admin/roster", Object.fromEntries(FIELDS.map(([k]) => [k, inputs[k].value])));
          toast("등록했습니다. 사진은 여기서 올려 주세요.");
          location.hash = `#admin/roster/${encodeURIComponent(r.id)}`;
        }),
      },
      h("h2", {}, "교육생 등록"),
      datalists(),
      h(
        "div",
        { class: "fgrid" },
        FIELDS.map(([k, l]) => h("label", { class: `field${MULTILINE.has(k) ? " wide" : ""}${k === "team2" ? " hl" : ""}` }, h("span", {}, l, k === "name" ? " *" : ""), inputs[k])),
      ),
      h("button", { class: "btn primary block" }, "등록"),
      h("p", { class: "hint" }, "이름만 있으면 등록할 수 있고, 나머지는 나중에 채워도 됩니다. 같은 학번은 두 번 등록되지 않습니다."),
    ),
  );
  inputs.name.focus();
}

// ---------------- 2차 팀 한꺼번에 입력 ----------------
async function rosterTeam2(body) {
  const { h, api, toast, action } = ui;
  body.replaceChildren(crumbs(), ui.loading());
  await loadPeople();
  const rows = new Map(); // id → { input, orig, ver }
  const counts = h("div", { class: "row teamcounts" });
  const note = h("p", { class: "muted small" });
  const drawCounts = () => {
    const m = new Map();
    for (const { input } of rows.values()) {
      const v = input.value.trim() || "미정";
      m.set(v, (m.get(v) || 0) + 1);
    }
    counts.replaceChildren(...[...m.entries()].sort((a, b) => byKo(a[0], b[0])).map(([t, n]) => h("span", { class: t === "미정" ? "tag wait" : "tag" }, `${t} ${n}명`)));
  };
  const sorted = [...people].sort((a, b) => byKo(a.team1 || "￿", b.team1 || "￿") || byKo(a.name, b.name));
  const table = h(
    "table",
    { class: "t2table" },
    h("thead", {}, h("tr", {}, h("th", {}, "이름"), h("th", {}, "1차 팀"), h("th", {}, "2차 팀"))),
    h(
      "tbody",
      {},
      sorted.map((p) => {
        const input = h("input", { list: "dl-team2", maxlength: "30", value: p.team2, "aria-label": `${p.name} 2차 팀`, placeholder: "미정" });
        rows.set(p.id, { input, orig: p.team2, ver: p.ver, name: p.name });
        input.addEventListener("input", () => {
          input.classList.toggle("edited", input.value.trim() !== rows.get(p.id).orig);
          drawCounts();
        });
        return h("tr", {}, h("td", {}, h("strong", {}, p.name), h("div", { class: "muted small" }, p.sid)), h("td", { class: "muted" }, p.team1 || "—"), h("td", {}, input));
      }),
    ),
  );
  drawCounts();
  const save = action(async () => {
    const items = [...rows.entries()].filter(([, r]) => r.input.value.trim() !== r.orig).map(([id, r]) => ({ id, team2: r.input.value, ver: r.ver }));
    if (!items.length) return toast("바뀐 내용이 없습니다.");
    const res = await api("/api/admin/roster-team2", { items });
    toast(`${res.updated}명의 2차 팀을 저장했습니다.`);
    if (res.conflicts.length) alert(`다른 운영진이 먼저 바꾼 사람은 건너뛰었습니다: ${res.conflicts.join(", ")}\n화면을 새로 불러와 확인해 주세요.`);
    rosterTeam2(body);
  });
  body.replaceChildren(
    crumbs(),
    h(
      "section",
      { class: "card" },
      h("h2", {}, "2차 팀 입력"),
      h("p", { class: "muted small" }, "2차 팀 이름을 적고 아래 '저장'을 누르세요. 이미 쓴 팀 이름은 입력할 때 목록에서 고를 수 있어요. 비워 두면 '미정'입니다."),
      counts,
      datalists(),
      table,
      note,
      h("button", { class: "btn primary block", onclick: save }, "저장"),
    ),
  );
  // 실시간: 내가 손대지 않은 줄은 다른 운영진이 바꾼 값으로 맞춥니다.
  startPoll(async () => {
    await loadPeople();
    let n = 0;
    for (const p of people) {
      const r = rows.get(p.id);
      if (!r || r.ver === p.ver) continue;
      if (r.input.value.trim() === r.orig) {
        r.input.value = p.team2;
        Object.assign(r, { orig: p.team2, ver: p.ver });
      } else n++;
    }
    note.textContent = n ? `내가 고친 줄 중 ${n}명은 다른 운영진도 방금 바꿨습니다. 저장하면 그 사람들은 건너뜁니다.` : "";
    drawCounts();
  });
}

// ---------------- 예전 명단 파일 가져오기 ----------------
// 파일은 이 브라우저 안에서만 읽습니다(화면에 붙이거나 실행하지 않고, 안의 JSON 만 꺼냄).
function parseRosterFile(textContent) {
  let data;
  const m = /<script[^>]*id=["']?data["']?[^>]*>([\s\S]*?)<\/script>/i.exec(textContent);
  try {
    data = JSON.parse(m ? m[1] : textContent);
  } catch {
    throw new Error("명단 파일에서 데이터를 찾지 못했습니다. 'DM 교육생 명단' HTML 파일인지 확인해 주세요.");
  }
  const list = Array.isArray(data) ? data : data?.people;
  if (!Array.isArray(list) || !list.length || !list.every((p) => p && typeof p.name === "string"))
    throw new Error("명단 파일 형식이 올바르지 않습니다.");
  return list;
}

async function rosterImport(body) {
  const { h, api, toast, action } = ui;
  await loadPeople().catch(() => {});
  const file = h("input", { type: "file", accept: ".html,.htm,.json,text/html,application/json", "aria-label": "명단 파일" });
  const cls = h("input", { list: "dl-cls", value: "DM", maxlength: "10", "aria-label": "반" });
  const preview = h("div", {});
  const progress = h("p", { class: "muted" });
  let list = null;
  file.addEventListener(
    "change",
    action(async () => {
      preview.replaceChildren();
      list = null;
      const f = file.files[0];
      if (!f) return;
      if (f.size > 30 * 1024 * 1024) throw new Error("파일이 너무 큽니다.");
      list = parseRosterFile(await f.text());
      const have = new Set(people.map((p) => p.sid).filter(Boolean));
      const skip = list.filter((p) => p.sid && have.has(String(p.sid).trim())).length;
      preview.replaceChildren(
        h(
          "ul",
          { class: "hint" },
          h("li", {}, `${list.length}명 · 사진 ${list.filter((p) => p.photo).length}장 · 상담 기록 ${list.reduce((n, p) => n + (Array.isArray(p.log) ? p.log.length : 0), 0)}건`),
          h("li", {}, `팀: ${[...new Set(list.map((p) => p.team).filter(Boolean))].join(", ") || "없음"} → '1차 팀'으로 들어갑니다.`),
          skip ? h("li", { class: "warn" }, `이미 명단에 있는 학번 ${skip}명은 건너뜁니다(기존 내용 유지).`) : null,
        ),
        h("button", { class: "btn primary block", onclick: run }, `${list.length - skip}명 가져오기`),
      );
    }),
  );
  const run = action(async () => {
    if (!list) return;
    let added = 0;
    let skipped = 0;
    const failed = [];
    for (const [i, src] of list.entries()) {
      progress.textContent = `가져오는 중… ${i + 1} / ${list.length}`;
      try {
        let ph = {};
        if (typeof src.photo === "string" && src.photo.startsWith("data:image/")) ph = await makePhotos(src.photo);
        const r = await api("/api/admin/roster-import", {
          cls: cls.value,
          person: {
            sid: src.sid, name: src.name, team: src.team, team2: src.team2, birth: src.birth, phone: src.phone,
            role: src.role, snack: src.snack, major: src.major, story: src.story, note: src.note,
            log: Array.isArray(src.log) ? src.log.map((l) => ({ d: l?.d, t: l?.t })) : [],
            ...ph,
          },
        });
        if (r.skipped) skipped++;
        else added++;
      } catch (err) {
        failed.push(`${src.name}: ${err.message}`);
      }
    }
    list = null;
    file.value = "";
    progress.textContent = "";
    preview.replaceChildren(
      h(
        "div",
        { class: "card soft" },
        h("p", {}, h("strong", {}, `${added}명 추가`), skipped ? ` · ${skipped}명 건너뜀(이미 있음)` : "", failed.length ? ` · ${failed.length}명 실패` : ""),
        failed.length ? h("ul", { class: "hint bad" }, failed.map((f) => h("li", {}, f))) : null,
        h("p", { class: "warn" }, "⚠ 이제 원본 HTML 파일을 지워 주세요: 내려받기 폴더, 카톡·메일 첨부, 바탕화면, 휴지통까지."),
        h("a", { class: "btn primary block", href: "#admin/roster" }, "명단 보기"),
      ),
    );
    toast(`${added}명을 가져왔습니다.`);
  });
  body.replaceChildren(
    crumbs(),
    h(
      "section",
      { class: "card" },
      h("h2", {}, "예전 명단 파일 가져오기"),
      h("p", { class: "muted small" }, "'Digital Marketing 교육생 명단' HTML 파일(또는 그 안의 JSON)을 고르세요. 파일은 이 브라우저에서 읽고, 한 사람씩 서버에 저장합니다. 같은 학번이 이미 있으면 건너뜁니다."),
      h("p", { class: "muted small" }, "예전 파일에서 '파일로 저장'을 누르지 않은 변경이 있었다면, 그 파일을 열어 '파일로 저장'으로 최신 파일을 만든 뒤 가져오세요."),
      datalists(),
      h("label", { class: "field" }, h("span", {}, "반"), cls),
      h("label", { class: "field" }, h("span", {}, "명단 파일"), file),
      preview,
      progress,
    ),
  );
}

// ---------------- 열람·수정 기록 ----------------
async function rosterAudit(body) {
  const { h, api } = ui;
  body.replaceChildren(crumbs(), ui.loading());
  const r = await api("/api/admin/roster-audit");
  body.replaceChildren(
    crumbs(),
    h(
      "section",
      { class: "card" },
      h("h2", {}, "열람·수정 기록 ", h("span", { class: "muted small" }, "최근 300건")),
      h("p", { class: "muted small" }, "누가 언제 어떤 교육생 정보를 열어 보거나 바꿨는지 남깁니다. 바꾼 값 자체는 남기지 않습니다. 같은 사람을 10분 안에 다시 열면 한 번만 기록됩니다."),
      r.entries.length
        ? h(
            "ul",
            { class: "list audit" },
            r.entries.map((e) =>
              h(
                "li",
                { class: "row" },
                h("span", { class: "muted small" }, ui.fmtDateTime(e.at)),
                h("strong", {}, e.by),
                h("span", { class: `tag${e.action.includes("삭제") ? " absent" : e.action === "열람" ? "" : " done"}` }, e.action),
                h("span", { class: "grow" }, e.person, e.detail ? h("span", { class: "muted small" }, ` (${e.detail})`) : null),
              ),
            ),
          )
        : h("p", { class: "muted" }, "아직 기록이 없습니다."),
    ),
  );
}

// ---------------- 전체 삭제(파기) ----------------
async function rosterPurge(body) {
  const { h, api, toast, action } = ui;
  await loadPeople();
  const input = h("input", { placeholder: "전체 삭제", "aria-label": "확인 문구" });
  body.replaceChildren(
    crumbs(),
    h(
      "form",
      {
        class: "card",
        onsubmit: action(async () => {
          if (!confirm(`교육생 ${people.length}명의 정보·사진·상담 기록을 모두 지웁니다. 되돌릴 수 없습니다. 계속할까요?`)) return;
          const r = await api("/api/admin/roster-purge", { confirm: input.value });
          people = [];
          photoCache.clear();
          toast(`${r.deleted}명의 정보를 파기했습니다.`);
          location.hash = "#admin/roster";
        }),
      },
      h("h2", { class: "bad" }, "명단 전체 삭제 (파기)"),
      h("p", {}, `지금 명단 ${people.length}명의 정보·사진·상담 기록을 모두 지웁니다. 되돌릴 수 없습니다.`),
      h("p", { class: "muted small" }, "과정이 끝나 보관 기간이 지났을 때 사용하세요. 열람·수정 기록(값 없음)은 남습니다. 필요한 자료는 지우기 전에 기관 지침에 따라 처리해 주세요."),
      h("label", { class: "field" }, h("span", {}, "확인을 위해 '전체 삭제'라고 입력"), input),
      h("button", { class: "btn danger block" }, "명단 전체 삭제"),
    ),
  );
}
