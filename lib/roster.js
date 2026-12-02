// 교육생 명단(개인정보) API. 운영진만 쓸 수 있습니다(route 의 auth: "staff").
// - 목록에는 전화번호·생년월일을 싣지 않고, 한 사람을 열어 볼 때만 보내며 그때 열람 기록을 남깁니다.
// - 수정은 ver(버전)를 함께 보내서, 다른 운영진이 먼저 고친 내용을 덮어쓰지 않게 합니다.
// - 열람·등록·수정·삭제 기록(roster_audit)에는 어떤 칸을 바꿨는지만 남기고 값은 남기지 않습니다.
import { randomUUID } from "node:crypto";

// 칸 이름 → [최대 글자 수, 화면 이름, 최소 글자 수]
export const ROSTER_FIELDS = {
  cls: [10, "반"],
  sid: [20, "학번"],
  name: [20, "이름", 1],
  team1: [30, "1차 팀"],
  team2: [30, "2차 팀"],
  birth: [20, "생년월일"],
  phone: [20, "전화번호"],
  duty: [50, "역할"],
  snack: [100, "간식"],
  major: [60, "전공"],
  story: [500, "소개"],
  note: [2000, "메모"],
};
const FIELD_NAMES = Object.keys(ROSTER_FIELDS);
const VIEW_AUDIT_GAP_MS = 10 * 60_000; // 같은 사람이 같은 교육생을 10분 안에 다시 열면 열람 기록을 또 남기지 않음
const PHOTO_MAX = 400 * 1024; // 원본 사진(600×800 JPEG) 최대 바이트
const THUMB_MAX = 60 * 1024; // 목록용 작은 사진 최대 바이트
export const ROSTER_BODY_MAX = 1024 * 1024; // 사진이 들어가는 요청의 최대 크기
export const PURGE_PHRASE = "전체 삭제";

export function rosterRoutes({ route, db, now, fail, text, isDay }) {
  const version = (v) => (Number.isSafeInteger(Number(v)) && v !== null && v !== "" ? Number(v) : fail(400, "화면을 새로 불러온 뒤 다시 시도해 주세요."));
  const clean = (key, value) => {
    const [max, label, min = 0] = ROSTER_FIELDS[key];
    const v = text(value, label, { max, min });
    if (key === "phone" && !/^[0-9+\-\s()]*$/.test(v)) fail(400, "전화번호는 숫자와 - 만 써 주세요.");
    if (key !== "story" && key !== "note" && v.includes("\n")) fail(400, `${label}은(는) 한 줄로 입력해 주세요.`);
    return v;
  };

  // 사진: data:image/jpeg;base64,... 만 받습니다(화면에서 600×800 으로 줄여서 보냄).
  function jpeg(value, label, max) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(value ?? ""));
    if (!m) fail(400, `${label} 형식이 올바르지 않습니다.`);
    const bytes = Buffer.from(m[1], "base64");
    if (bytes.length > max) fail(413, `${label}이(가) 너무 큽니다.`);
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) fail(400, `${label}이(가) JPEG 이미지가 아닙니다.`);
    return m[1];
  }

  async function audit(ctx, action, person, detail = "") {
    await db.run(
      "INSERT INTO roster_audit (id, created_at, member_id, member_name, person_id, person_name, action, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [randomUUID(), now(), ctx.member.id, ctx.member.name, person?.id ?? null, person?.name ?? "", action, detail],
    );
  }

  async function person(id) {
    const p = await db.get("SELECT * FROM roster WHERE id = ?", [id]);
    if (!p) fail(404, "명단에 없는 사람입니다. 다른 운영진이 삭제했을 수 있어요.");
    return p;
  }

  // 학번은 반마다 따로 셉니다(DM·AX 에 같은 학번이 있을 수 있음).
  async function sidTaken(cls, sid, exceptId = "") {
    if (!sid) return false;
    return !!(await db.get("SELECT id FROM roster WHERE cls = ? AND sid = ? AND id <> ?", [cls, sid, exceptId]));
  }

  const light = (r) => ({
    id: r.id,
    cls: r.cls,
    sid: r.sid,
    name: r.name,
    team1: r.team1,
    team2: r.team2,
    duty: r.duty,
    major: r.major,
    hasPhoto: !!r.has_photo,
    photoVer: Number(r.photo_ver),
    logCount: Number(r.log_count),
    ver: Number(r.ver),
    updatedAt: Number(r.updated_at),
    updatedBy: r.updated_by,
  });
  const full = (r) => ({
    ...Object.fromEntries(FIELD_NAMES.map((k) => [k, r[k]])),
    id: r.id,
    hasPhoto: r.thumb != null,
    photoVer: Number(r.photo_ver),
    ver: Number(r.ver),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    updatedBy: r.updated_by,
  });

  // 다른 운영진이 바꾼 내용을 볼 수 있도록 표시를 남깁니다(버전 +1).
  const touch = (ctx, id) =>
    db.run("UPDATE roster SET ver = ver + 1, updated_at = ?, updated_by = ? WHERE id = ?", [now(), ctx.member.name, id]);

  // ---- 목록 (화면이 10초마다 다시 불러와 실시간으로 맞춥니다) ----
  route("GET", "/api/admin/roster", { auth: "staff" }, async () => {
    const rows = await db.all(
      `SELECT r.id, r.cls, r.sid, r.name, r.team1, r.team2, r.duty, r.major, r.photo_ver, r.ver, r.updated_at, r.updated_by,
        CASE WHEN r.thumb IS NULL THEN 0 ELSE 1 END AS has_photo,
        (SELECT COUNT(*) FROM roster_logs l WHERE l.person_id = r.id) AS log_count
       FROM roster r ORDER BY r.name`,
    );
    return { people: rows.map(light), serverTime: now() };
  });

  // ---- 한 사람 (전화번호·생년월일 포함 → 열람 기록) ----
  route("GET", "/api/admin/roster/:id", { auth: "staff" }, async (ctx) => {
    const p = await person(ctx.params.id);
    const logs = await db.all("SELECT id, day, body, created_at, created_by FROM roster_logs WHERE person_id = ? ORDER BY day DESC, created_at DESC", [p.id]);
    const recent = await db.get(
      "SELECT id FROM roster_audit WHERE member_id = ? AND person_id = ? AND action = '열람' AND created_at > ?",
      [ctx.member.id, p.id, now() - VIEW_AUDIT_GAP_MS],
    );
    if (!recent) await audit(ctx, "열람", p);
    return {
      person: full(p),
      logs: logs.map((l) => ({ id: l.id, day: l.day, body: l.body, createdAt: Number(l.created_at), createdBy: l.created_by })),
    };
  });

  route("GET", "/api/admin/roster/:id/photo/:size", { auth: "staff" }, async (ctx) => {
    const col = ctx.params.size === "full" ? "photo" : "thumb";
    const r = await db.get(`SELECT ${col} AS data, photo_ver FROM roster WHERE id = ?`, [ctx.params.id]);
    if (!r) fail(404, "명단에 없는 사람입니다.");
    return { photo: r.data ? `data:image/jpeg;base64,${r.data}` : null, photoVer: Number(r.photo_ver) };
  });

  // ---- 등록 ----
  async function insertPerson(ctx, input, photo) {
    const v = Object.fromEntries(FIELD_NAMES.map((k) => [k, clean(k, input[k])]));
    if (await sidTaken(v.cls, v.sid)) fail(409, `${v.cls ? `${v.cls}반에 ` : ""}학번 ${v.sid}이(가) 이미 있습니다.`);
    const id = randomUUID();
    const t = now();
    await db.run(
      `INSERT INTO roster (id, ${FIELD_NAMES.join(", ")}, photo, thumb, photo_ver, ver, created_at, updated_at, updated_by)
       VALUES (?, ${FIELD_NAMES.map(() => "?").join(", ")}, ?, ?, ?, 1, ?, ?, ?)`,
      [id, ...FIELD_NAMES.map((k) => v[k]), photo?.photo ?? null, photo?.thumb ?? null, photo ? 1 : 0, t, t, ctx.member.name],
    );
    return { id, name: v.name };
  }

  route("POST", "/api/admin/roster", { auth: "staff" }, async (ctx) => {
    const p = await insertPerson(ctx, ctx.body);
    await audit(ctx, "등록", p);
    return { ok: true, id: p.id };
  });

  // 예전 명단 HTML 파일에서 한 사람씩 가져옵니다. 같은 반에 같은 학번이 이미 있으면 건너뜁니다.
  // 다른 반에 학번·이름이 같은 사람이 있으면(반을 잘못 골라 가져온 경우) 건너뛰고 알려 주며,
  // fixClass 를 보내면 그 사람을 이 반으로 옮깁니다.
  route("POST", "/api/admin/roster-import", { auth: "staff", maxBody: ROSTER_BODY_MAX }, async (ctx) => {
    const src = ctx.body.person || {};
    const input = {
      cls: ctx.body.cls,
      sid: src.sid,
      name: src.name,
      team1: src.team1 ?? src.team,
      team2: src.team2,
      birth: src.birth,
      phone: src.phone,
      duty: src.duty ?? src.role,
      snack: src.snack,
      major: src.major,
      story: src.story,
      note: src.note,
    };
    const cls = text(input.cls, "반", { max: ROSTER_FIELDS.cls[0] });
    const sid = clean("sid", input.sid);
    if (await sidTaken(cls, sid)) return { ok: true, skipped: true };
    const name = clean("name", input.name);
    const twin = sid ? await db.get("SELECT id, cls, name FROM roster WHERE sid = ? AND name = ? AND cls <> ?", [sid, name, cls]) : null;
    if (twin) {
      if (!ctx.body.fixClass) return { ok: true, skipped: true, otherClass: twin.cls };
      await db.run("UPDATE roster SET cls = ?, ver = ver + 1, updated_at = ?, updated_by = ? WHERE id = ?", [cls, now(), ctx.member.name, twin.id]);
      await audit(ctx, "반 변경", twin, `${twin.cls || "없음"} → ${cls}`);
      return { ok: true, classFixed: true, id: twin.id };
    }
    const logs = Array.isArray(src.log) ? src.log : [];
    if (logs.length > 200) fail(400, "상담 기록이 너무 많습니다.");
    const cleanLogs = logs.map((l) => ({ day: isDay(l?.d) ? l.d : "", body: text(l?.t, "상담 내용", { max: 1000 }) }));
    const photo = src.photo && src.thumb ? { photo: jpeg(src.photo, "사진", PHOTO_MAX), thumb: jpeg(src.thumb, "작은 사진", THUMB_MAX) } : null;
    const p = await insertPerson(ctx, input, photo);
    for (const l of cleanLogs)
      await db.run("INSERT INTO roster_logs (id, person_id, day, body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)", [
        randomUUID(), p.id, l.day, l.body, now(), ctx.member.name,
      ]);
    await audit(ctx, "가져오기", p);
    return { ok: true, id: p.id };
  });

  // ---- 수정 ----
  route("POST", "/api/admin/roster/:id/update", { auth: "staff" }, async (ctx) => {
    const p = await person(ctx.params.id);
    const keys = FIELD_NAMES.filter((k) => ctx.body[k] !== undefined);
    const v = Object.fromEntries(keys.map((k) => [k, clean(k, ctx.body[k])]));
    const changed = keys.filter((k) => v[k] !== p[k]);
    if (!changed.length) return { ok: true, ver: Number(p.ver), unchanged: true };
    const cls = v.cls ?? p.cls;
    const sid = v.sid ?? p.sid;
    if ((changed.includes("sid") || changed.includes("cls")) && (await sidTaken(cls, sid, p.id)))
      fail(409, `${cls ? `${cls}반에 ` : ""}학번 ${sid}이(가) 이미 있습니다.`);
    const t = now();
    const r = await db.run(
      `UPDATE roster SET ${changed.map((k) => `${k} = ?`).join(", ")}, ver = ver + 1, updated_at = ?, updated_by = ? WHERE id = ? AND ver = ?`,
      [...changed.map((k) => v[k]), t, ctx.member.name, p.id, version(ctx.body.ver)],
    );
    if (!r.changes) {
      const cur = await person(p.id);
      fail(409, `${cur.updated_by}님이 먼저 수정했습니다. 새로 불러온 뒤 다시 고쳐 주세요.`);
    }
    await audit(ctx, "수정", { id: p.id, name: v.name ?? p.name }, changed.map((k) => ROSTER_FIELDS[k][1]).join(", "));
    return { ok: true, ver: Number(p.ver) + 1, updatedAt: t };
  });

  // 반 한꺼번에 바꾸기: { ids: [...], cls }
  route("POST", "/api/admin/roster-class", { auth: "staff" }, async (ctx) => {
    const ids = ctx.body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 300) fail(400, "바꿀 사람을 골라 주세요.");
    const cls = text(ctx.body.cls, "반", { max: ROSTER_FIELDS.cls[0] });
    const conflicts = [];
    let updated = 0;
    for (const id of ids.map(String)) {
      const p = await db.get("SELECT id, name, sid, cls FROM roster WHERE id = ?", [id]);
      if (!p || p.cls === cls) continue;
      if (await sidTaken(cls, p.sid, p.id)) {
        conflicts.push(p.name);
        continue;
      }
      await db.run("UPDATE roster SET cls = ?, ver = ver + 1, updated_at = ?, updated_by = ? WHERE id = ?", [cls, now(), ctx.member.name, p.id]);
      updated++;
    }
    if (updated) await audit(ctx, "반 변경", null, `${updated}명 → ${cls}`);
    return { ok: true, updated, conflicts };
  });

  // 2차 팀 한꺼번에 입력: [{ id, team2, ver }]
  route("POST", "/api/admin/roster-team2", { auth: "staff" }, async (ctx) => {
    const items = ctx.body.items;
    if (!Array.isArray(items) || items.length > 300) fail(400, "입력 형식이 올바르지 않습니다.");
    const conflicts = [];
    let updated = 0;
    for (const it of items) {
      const team2 = clean("team2", it?.team2);
      const r = await db.run(
        "UPDATE roster SET team2 = ?, ver = ver + 1, updated_at = ?, updated_by = ? WHERE id = ? AND ver = ? AND team2 <> ?",
        [team2, now(), ctx.member.name, String(it?.id ?? ""), version(it?.ver), team2],
      );
      if (r.changes) updated++;
      else {
        const cur = await db.get("SELECT name, team2 FROM roster WHERE id = ?", [String(it?.id ?? "")]);
        if (cur && cur.team2 !== team2) conflicts.push(cur.name);
      }
    }
    if (updated) await audit(ctx, "2차 팀 입력", null, `${updated}명`);
    return { ok: true, updated, conflicts };
  });

  route("POST", "/api/admin/roster/:id/photo", { auth: "staff", maxBody: ROSTER_BODY_MAX }, async (ctx) => {
    const p = await person(ctx.params.id);
    const remove = ctx.body.photo === null;
    const photo = remove ? null : jpeg(ctx.body.photo, "사진", PHOTO_MAX);
    const thumb = remove ? null : jpeg(ctx.body.thumb, "작은 사진", THUMB_MAX);
    await db.run("UPDATE roster SET photo = ?, thumb = ?, photo_ver = photo_ver + 1, ver = ver + 1, updated_at = ?, updated_by = ? WHERE id = ?", [
      photo, thumb, now(), ctx.member.name, p.id,
    ]);
    await audit(ctx, remove ? "사진 삭제" : "사진 변경", p);
    const r = await db.get("SELECT ver, photo_ver FROM roster WHERE id = ?", [p.id]);
    return { ok: true, ver: Number(r.ver), photoVer: Number(r.photo_ver) };
  });

  // ---- 상담 기록 ----
  route("POST", "/api/admin/roster/:id/logs", { auth: "staff" }, async (ctx) => {
    const p = await person(ctx.params.id);
    if (!isDay(ctx.body.day)) fail(400, "날짜를 골라 주세요.");
    const body = text(ctx.body.body, "상담 내용", { max: 1000 });
    await db.run("INSERT INTO roster_logs (id, person_id, day, body, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)", [
      randomUUID(), p.id, ctx.body.day, body, now(), ctx.member.name,
    ]);
    await touch(ctx, p.id);
    await audit(ctx, "상담 기록 추가", p);
    return { ok: true };
  });

  route("POST", "/api/admin/roster/:id/logs/:logId/delete", { auth: "staff" }, async (ctx) => {
    const p = await person(ctx.params.id);
    const r = await db.run("DELETE FROM roster_logs WHERE id = ? AND person_id = ?", [ctx.params.logId, p.id]);
    if (!r.changes) fail(404, "이미 지워진 기록입니다.");
    await touch(ctx, p.id);
    await audit(ctx, "상담 기록 삭제", p);
    return { ok: true };
  });

  // ---- 삭제 (되돌릴 수 없음: 사진·상담 기록까지 지웁니다) ----
  route("POST", "/api/admin/roster/:id/delete", { auth: "staff" }, async (ctx) => {
    const p = await person(ctx.params.id);
    if (String(ctx.body.confirmName ?? "").trim() !== p.name) fail(400, "확인을 위해 이름을 정확히 입력해 주세요.");
    await db.run("DELETE FROM roster_logs WHERE person_id = ?", [p.id]);
    await db.run("DELETE FROM roster WHERE id = ?", [p.id]);
    await audit(ctx, "삭제", p);
    return { ok: true };
  });

  // 과정이 끝나면 명단 전체를 파기합니다. 열람·수정 기록(값 없음)은 남깁니다.
  route("POST", "/api/admin/roster-purge", { auth: "staff" }, async (ctx) => {
    if (String(ctx.body.confirm ?? "").trim() !== PURGE_PHRASE) fail(400, `확인을 위해 '${PURGE_PHRASE}'라고 입력해 주세요.`);
    const n = await db.get("SELECT COUNT(*) AS n FROM roster");
    await db.run("DELETE FROM roster_logs");
    await db.run("DELETE FROM roster");
    await audit(ctx, "전체 삭제", null, `${Number(n.n)}명`);
    return { ok: true, deleted: Number(n.n) };
  });

  // ---- 열람·수정 기록 ----
  route("GET", "/api/admin/roster-audit", { auth: "staff" }, async () => {
    const rows = await db.all(
      "SELECT created_at, member_name, person_id, person_name, action, detail FROM roster_audit ORDER BY created_at DESC LIMIT 300",
    );
    return {
      entries: rows.map((r) => ({
        at: Number(r.created_at), by: r.member_name, personId: r.person_id, person: r.person_name, action: r.action, detail: r.detail,
      })),
    };
  });
}
