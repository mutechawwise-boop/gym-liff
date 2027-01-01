import { pushMemberCard, pushLineMessage } from "./lib/line.js";
import { activeCoach, issueCoachSession, passwordHash, newSalt } from "./lib/coach-auth.js";
import { supabase } from "./lib/supabase.js";

// Legacy timestamps only suppress reminders belonging to the current cycle.
function notifiedInCycle(member, column) {
  const value = member[column];
  if (!value) return false;
  if (!member.membership_start_date) return true; // ambiguous legacy data: do not resend
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return true;
  const local = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
  return local >= member.membership_start_date;
}

function getBangkokDateString() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function calculateDaysRemaining(expiryDate, todayDate) {
  const expiry = new Date(`${expiryDate}T00:00:00Z`);
  const today = new Date(`${todayDate}T00:00:00Z`);

  return Math.round(
    (expiry.getTime() - today.getTime()) /
      (1000 * 60 * 60 * 24)
  );
}

// Coach enrollment and Owner management reuse this existing serverless function.
// These helpers never trust a LINE user ID supplied directly by the browser.
async function coachRows(query) { const r=await supabase.request(`gym_coaches?${query}`);if(!r.ok)throw new Error("Coach lookup failed");return r.json(); }
async function credentials(query){const r=await supabase.request(`gym_coach_credentials?${query}`);if(!r.ok)throw new Error("Coach credentials table missing; apply SQL migration");return r.json();}
async function handleCoachAccess(request,json,isOwner){
 let body;try{body=await request.json()}catch{return json({success:false,error:"Invalid JSON"},400)}
 const action=body?.action;
 if(action==="register"){
  const name=String(body.name||"").trim(),username=String(body.username||"").trim().toLowerCase(),password=String(body.password||"");
  if(name.length<2||name.length>100||!/^[a-z0-9_]{4,32}$/.test(username)||password.length<12||password.length>128)return json({success:false,error:"ชื่อ 2-100 ตัวอักษร ชื่อผู้ใช้ 4-32 ตัว (a-z, 0-9, _) และรหัสผ่าน 12-128 ตัว"},400);
  const exists=await credentials(`username=eq.${encodeURIComponent(username)}&select=coach_id&limit=1`);if(exists.length)return json({success:false,error:"ชื่อผู้ใช้นี้ถูกใช้แล้ว"},409);
  const r=await supabase.request("gym_coaches?select=id",{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({display_name:name,role:"coach",is_active:false})});if(!r.ok)return json({success:false,error:"สร้างคำขอไม่สำเร็จ"},400);
  const [coach]=await r.json();const salt=newSalt();const hash=await passwordHash(password,salt);
  const cr=await supabase.request("gym_coach_credentials",{method:"POST",body:JSON.stringify({coach_id:coach.id,username,password_salt:salt,password_hash:hash})});if(!cr.ok){await supabase.request(`gym_coaches?id=eq.${coach.id}`,{method:"DELETE"});return json({success:false,error:"บันทึกบัญชีไม่สำเร็จ"},500)}
  return json({success:true,state:"pending"},201);
 }
 if(action==="login"){
  const username=String(body.username||"").trim().toLowerCase(),password=String(body.password||"");if(!username||!password)return json({success:false,error:"กรุณากรอกชื่อผู้ใช้และรหัสผ่าน"},400);
  const rows=await credentials(`username=eq.${encodeURIComponent(username)}&select=coach_id,password_salt,password_hash&limit=1`);
  if(!rows.length)return json({success:false,error:"ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"},401);
  const item=rows[0];const hash=await passwordHash(password,item.password_salt);if(hash.length!==item.password_hash.length||![...hash].every((c,i)=>c===item.password_hash[i]))return json({success:false,error:"ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"},401);
  const coaches=await coachRows(`id=eq.${item.coach_id}&select=id,display_name,is_active&limit=1`);if(!coaches[0]?.is_active)return json({success:false,error:"บัญชียังไม่ได้รับอนุมัติ หรือถูกระงับสิทธิ์"},403);
  return json({success:true,role:"coach",displayName:coaches[0].display_name,session:await issueCoachSession(coaches[0].id)});
 }
 if(!isOwner)return json({success:false,error:"Owner only"},403);
 if(action==="list"){const coaches=await coachRows("select=id,display_name,role,is_active,created_at&order=created_at.desc");return json({success:true,coaches});}
 if(action==="set_active"){const id=Number(body.id);if(!Number.isSafeInteger(id)||id<1||typeof body.isActive!=="boolean")return json({success:false,error:"Invalid input"},400);const r=await supabase.request(`gym_coaches?id=eq.${id}&select=id,is_active`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({is_active:body.isActive,updated_at:new Date().toISOString()})});if(!r.ok)return json({success:false,error:"Cannot update Coach"},500);const rows=await r.json();return json({success:!!rows.length,coach:rows[0]});}
 return json({success:false,error:"Unknown action"},400);
}
// Coach attendance is branch-aware. The server determines the branch for regular classes.
async function handleCoachAttendance(request, json, isOwner, coach) {
  const url = new URL(request.url);
  const date = getBangkokDateString();
  const view = url.searchParams.get("view");
  const requestedBranch = url.searchParams.get("branch_id");
  if (requestedBranch && !/^[1-9]\d*$/.test(requestedBranch)) {
    return json({ success: false, error: "Invalid branch" }, 400);
  }
if (request.method === "GET" && view === "requests") {
  if (!coach && !isOwner) {
    return json({
      success: false,
      error: "ไม่มีสิทธิ์เข้าถึง"
    }, 403);
  }

  let query =
    "gym_coach_attendance_requests?select=*&order=created_at.desc";

  if (!isOwner) {
    query += "&coach_id=eq." + encodeURIComponent(coach.id);
  }

  if (requestedBranch) {
    query += "&branch_id=eq." + encodeURIComponent(requestedBranch);
  }

  const r = await supabase.request(query);

  if (!r.ok) {
    return json({
      success: false,
      error: "โหลดรายการคำขอไม่สำเร็จ"
    }, 500);
  }

  return json({
    success: true,
    requests: await r.json()
  });
}
  if (request.method === "POST" && view === "request") {
  if (!coach || isOwner) {
    return json({
      success: false,
      error: "เฉพาะโค้ชเท่านั้น"
    }, 403);
  }

  const body = await request.json();
  const requestType = body.request_type;
  const reason = String(body.reason || "").trim();
  const requestedData = body.requested_data;

  if (!["edit", "missing"].includes(requestType)) {
    return json({
      success: false,
      error: "ประเภทคำขอไม่ถูกต้อง"
    }, 400);
  }

  if (!reason || reason.length > 1000) {
    return json({
      success: false,
      error: "กรุณาระบุเหตุผลไม่เกิน 1000 ตัวอักษร"
    }, 400);
  }

  if (!requestedData ||
      typeof requestedData !== "object" ||
      Array.isArray(requestedData)) {
    return json({
      success: false,
      error: "กรุณาระบุข้อมูลที่ต้องการแก้ไข"
    }, 400);
  }

  let checkinId = null;
  let originalData = null;
  let branchId = null;

  if (requestType === "edit") {
    checkinId = Number(body.checkin_id);

    if (!Number.isSafeInteger(checkinId) ||
        checkinId < 1) {
      return json({
        success: false,
        error: "รายการเช็กอินไม่ถูกต้อง"
      }, 400);
    }

    const originalResponse = await supabase.request(
      `gym_coach_class_checkins?id=eq.${checkinId}&coach_id=eq.${coach.id}&select=*&limit=1`
    );

    if (!originalResponse.ok) {
      return json({
        success: false,
        error: "ตรวจสอบข้อมูลเดิมไม่สำเร็จ"
      }, 500);
    }

    const rows = await originalResponse.json();

    if (!rows.length) {
      return json({
        success: false,
        error: "ไม่พบรายการเช็กอินของคุณ"
      }, 404);
    }

    originalData = rows[0];
    branchId = originalData.branch_id;

  } else {
    branchId = Number(body.branch_id);

    if (!Number.isSafeInteger(branchId) ||
        branchId < 1) {
      return json({
        success: false,
        error: "กรุณาเลือกสาขา"
      }, 400);
    }

    const branchResponse = await supabase.request(
      `gym_branches?id=eq.${branchId}&active=eq.true&select=id&limit=1`
    );

    if (!branchResponse.ok) {
      return json({
        success: false,
        error: "ตรวจสอบสาขาไม่สำเร็จ"
      }, 500);
    }

    if (!(await branchResponse.json()).length) {
      return json({
        success: false,
        error: "ไม่พบสาขาที่เปิดใช้งาน"
      }, 400);
    }
  }

if (requestType === "missing") {
  const scheduleType = requestedData?.schedule_type;

  if (!["scheduled", "special"].includes(scheduleType)) {
    return json({
      success: false,
      error: "กรุณาเลือกรูปแบบคลาส"
    }, 400);
  }

  if (scheduleType === "scheduled") {
    const sessionId = Number(requestedData.session_id);

    if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
      return json({
        success: false,
        error: "กรุณาเลือกคลาสจากตารางสอน"
      }, 400);
    }

    const sessionResponse = await supabase.request(
      `class_sessions?id=eq.${sessionId}&branch_id=eq.${branchId}&session_date=eq.${encodeURIComponent(requestedData.work_date)}&select=id,display_name,start_time&limit=1`
    );

    if (!sessionResponse.ok) {
      return json({
        success: false,
        error: "ตรวจสอบตารางสอนไม่สำเร็จ"
      }, 500);
    }

    const sessions = await sessionResponse.json();

    if (!sessions.length) {
      return json({
        success: false,
        error: "คลาสไม่ตรงกับสาขาหรือวันที่เลือก"
      }, 400);
    }
    
const matchedSession = sessions[0];

requestedData.class_name = matchedSession.display_name;
requestedData.scheduled_start_time =
  String(matchedSession.start_time || "").slice(0, 5);

  }
}

  const data = {
    coach_id: coach.id,
    checkin_id: checkinId,
    branch_id: branchId,
    request_type: requestType,
    original_data: originalData,
    requested_data: requestedData,
    reason: reason,
    status: "pending"
  };

  const result = await supabase.request(
    "gym_coach_attendance_requests?select=id,status",
    {
      method: "POST",
      headers: {
        Prefer: "return=representation"
      },
      body: JSON.stringify(data)
    }
  );

  if (!result.ok) {
    return json({
      success: false,
      error: "ส่งคำขอไม่สำเร็จ"
    }, 500);
  }

  return json({
    success: true,
    message: "ส่งคำขอสำเร็จ รอ Owner ตรวจสอบ",
    record: (await result.json())[0]
  });
}
  // Owner-only review. The SQL RPC performs the change and status update atomically.
  if (request.method === "POST" && view === "review") {
    if (!isOwner) return json({ success: false, error: "Owner only" }, 403);
    let body;
    try { body = await request.json(); }
    catch { return json({ success: false, error: "Invalid JSON" }, 400); }
    const requestId = Number(body?.request_id);
    const decision = body?.decision;
    const ownerNote = body?.owner_note == null ? "" : body.owner_note;
    if (!Number.isSafeInteger(requestId) || requestId < 1 ||
        !["approved", "rejected"].includes(decision) ||
        typeof ownerNote !== "string" || ownerNote.length > 2000) {
      return json({ success: false, error: "ข้อมูลการตรวจสอบไม่ถูกต้อง" }, 400);
    }
    const r = await supabase.request("rpc/gym_review_coach_attendance_request", {
      method: "POST",
      body: JSON.stringify({ p_request_id: requestId, p_decision: decision,
        p_owner_note: ownerNote })
    });
    if (!r.ok) {
      const details = await r.text();
      console.error("Coach attendance review failed:", details);
      return json({ success: false,
        error: details.includes("already reviewed") ? "คำขอนี้ถูกตรวจสอบไปแล้ว" :
          details.includes("already checked in") ? "คลาสนี้มีรายการเช็กอินแล้ว" :
          "ตรวจสอบคำขอไม่สำเร็จ กรุณาตรวจสอบข้อมูลและติดตั้ง SQL สำหรับ Owner Review" }, 409);
    }
    return json({ success: true, result: await r.json() });
  }

  if (request.method === "GET" && view === "branches") {
    if (!coach && !isOwner) return json({ success: false, error: "ไม่มีสิทธิ์" }, 403);
    const r = await supabase.request("gym_branches?select=id,code,name,active&active=eq.true&order=id.asc");
    if (!r.ok) return json({ success: false, error: "โหลดสาขาไม่สำเร็จ" }, 500);
    return json({ success: true, view: "branches", api_version: "coach-branches-fix-20261121", branches: await r.json() });
  }

  if (request.method === "GET" && view === "coaches") {
    if (!isOwner) return json({ success: false, error: "Owner only" }, 403);
    const rows = await coachRows("select=id,display_name&order=display_name.asc");
    return json({ success: true, coaches: rows });
  }

  if (request.method === "GET" && view === "classes") {
    if (!coach) return json({ success: false, error: "Coach only" }, 403);
    const selectedDate = url.searchParams.get("date") || date;
    const parsedDate = new Date(`${selectedDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) ||
        Number.isNaN(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== selectedDate ||
        selectedDate > date) {
      return json({ success: false, error: "วันที่เลือกไม่ถูกต้อง" }, 400);
    }
    const branchFilter = requestedBranch ? `&branch_id=eq.${requestedBranch}` : "";
    // Historical requests must include classes that are no longer open.
    const statusFilter = selectedDate === date ? "&status=eq.open" : "";
    const r = await supabase.request(`class_sessions?select=id,branch_id,display_name,start_time,end_time,session_date,classes(name)&session_date=eq.${selectedDate}${statusFilter}${branchFilter}&order=start_time.asc`);
    if (!r.ok) return json({ success: false, error: "โหลดตารางเรียนไม่สำเร็จ" }, 500);
    return json({ success: true, classes: await r.json(), selected_date: selectedDate });
  }

  if (request.method === "GET" && view === "history") {
    if (!coach) {
      return json({
        success: false,
        error: "Coach only"
      }, 403);
    }

    const month = url.searchParams.get("month");

    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || "")) {
      return json({
        success: false,
        error: "Invalid month"
      }, 400);
    }

    const [year, mm] = month.split("-").map(Number);
    const from = month + "-01";
    const to = new Date(Date.UTC(year, mm, 1))
      .toISOString().slice(0, 10);

    const coachFilter = `coach_id=eq.${coach.id}&`;
    const branchFilter = requestedBranch
      ? `branch_id=eq.${requestedBranch}&`
      : "";

    const r = await supabase.request(
      `gym_coach_class_checkins?${coachFilter}${branchFilter}work_date=gte.${from}&work_date=lt.${to}&select=*&order=checked_in_at.desc&limit=4000`
    );

    if (!r.ok) {
      return json({
        success: false,
        error: "โหลดประวัติการสอนไม่สำเร็จ"
      }, 500);
    }

    return json({
      success: true,
      records: await r.json()
    });
  }


  if (request.method === "GET" && view === "teaching-log") {
    if (!isOwner) return json({success:false,error:"Owner only"},403);
    const id=Number(url.searchParams.get("session_id"));
    if(!Number.isSafeInteger(id)||id<1)return json({success:false,error:"Invalid session"},400);
    const r=await supabase.request(`gym_coach_class_checkins?class_session_id=eq.${id}&select=coach_id,teaching_content,checked_in_at&order=checked_in_at.asc`);
    if(!r.ok)return json({success:false,error:"โหลดเนื้อหาการสอนไม่สำเร็จ"},500);
    const names=new Map((await coachRows("select=id,display_name")).map(c=>[String(c.id),c.display_name]));
    return json({success:true,records:(await r.json()).map(x=>({...x,coach_name:names.get(String(x.coach_id))||"Coach #"+x.coach_id}))});
  }
  if(request.method === "POST" && view === "teaching-log") {
    if(!coach||isOwner)return json({success:false,error:"Coach only"},403);
    const b=await request.json(),id=Number(b.checkin_id),content=typeof b.teaching_content==="string"?b.teaching_content.trim():"";
    if(!Number.isSafeInteger(id)||id<1||!content||content.length>2000)return json({success:false,error:"กรุณาระบุเนื้อหา 1–2000 ตัวอักษร"},400);
    const r=await supabase.request(`gym_coach_class_checkins?id=eq.${id}&coach_id=eq.${coach.id}&select=id`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({teaching_content:content})});
    if(!r.ok)return json({success:false,error:"บันทึกไม่สำเร็จ"},500);
    if(!(await r.json()).length)return json({success:false,error:"ไม่พบรายการของคุณ"},404);
    return json({success:true});
  }
  if (request.method === "GET" && view === "monthly") {
    if (!isOwner) return json({ success: false, error: "Owner only" }, 403);
    const month = url.searchParams.get("month");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || "")) return json({ success: false, error: "Invalid month" }, 400);
    const [year, mm] = month.split("-").map(Number);
    const from = month + "-01";
    const to = new Date(Date.UTC(year, mm, 1)).toISOString().slice(0, 10);
    const coachId = url.searchParams.get("coach_id");
    if (coachId && !/^[1-9]\d*$/.test(coachId)) return json({ success: false, error: "Invalid coach" }, 400);
    const coachFilter = coachId ? `coach_id=eq.${coachId}&` : "";
    const branchFilter = requestedBranch ? `branch_id=eq.${requestedBranch}&` : "";
    const r = await supabase.request(`gym_coach_class_checkins?${coachFilter}${branchFilter}work_date=gte.${from}&work_date=lt.${to}&select=*&order=checked_in_at.asc&limit=4000`);
    if (!r.ok) return json({ success: false, error: "โหลดรายงานคลาสไม่สำเร็จ" }, 500);
    return json({ success: true, records: await r.json() });
  }

  if (request.method === "GET" && view) return json({ success: false, error: "Unknown coach attendance view" }, 400);

  if (request.method === "GET") {
    if (!coach && !isOwner) return json({ success: false, error: "ไม่มีสิทธิ์" }, 403);
    const coachFilter = isOwner ? "" : `coach_id=eq.${coach.id}&`;
    const branchFilter = requestedBranch ? `branch_id=eq.${requestedBranch}&` : "";
    const r = await supabase.request(`gym_coach_class_checkins?${coachFilter}${branchFilter}work_date=eq.${date}&select=*&order=checked_in_at.asc&limit=200`);
    if (!r.ok) return json({ success: false, error: "โหลดการเช็กอินไม่สำเร็จ" }, 500);
    return json({ success: true, records: await r.json() });
  }

  if (!coach) return json({ success: false, error: "Coach only" }, 403);
  let body;
  try { body = await request.json(); }
  catch { return json({ success: false, error: "Invalid JSON" }, 400); }
  if (body?.action !== "checkin") return json({ success: false, error: "รองรับเฉพาะการเช็กอินรายคลาส" }, 400);
  if (body.kind !== "regular" && body.kind !== "private") return json({ success: false, error: "Invalid class kind" }, 400);

  const teachingContent = typeof body.teaching_content === "string" ? body.teaching_content.trim() : "";
  if (!teachingContent || teachingContent.length > 2000) return json({success:false,error:"กรุณากรอกเนื้อหาการสอน 1–2000 ตัวอักษร"},400);
  const kind = body.kind;
  let name, startTime = null, sessionId = null, branchId = null;
  if (kind === "regular") {
    sessionId = Number(body.classSessionId);
    if (!Number.isSafeInteger(sessionId) || sessionId < 1) return json({ success: false, error: "กรุณาเลือกคลาสประจำวัน" }, 400);
    const r = await supabase.request(`class_sessions?id=eq.${sessionId}&session_date=eq.${date}&status=eq.open&select=id,branch_id,display_name,start_time,classes(name)&limit=1`);
    if (!r.ok) return json({ success: false, error: "ตรวจสอบคลาสไม่สำเร็จ" }, 500);
    const rows = await r.json();
    if (!rows.length) return json({ success: false, error: "ไม่พบคลาสนี้ในตารางวันนี้" }, 400);
    const session = rows[0];
    branchId = Number(session.branch_id);
    if (!Number.isSafeInteger(branchId) || branchId < 1) return json({ success: false, error: "คลาสนี้ยังไม่ได้กำหนดสาขา" }, 409);
    if (body.branchId != null && Number(body.branchId) !== branchId) return json({ success: false, error: "สาขาที่เลือกไม่ตรงกับคลาส" }, 400);
    name = session.display_name || session.classes?.name || "คลาส";
    startTime = session.start_time;
  } else {
    name = String(body.privateName || "").trim();
    startTime = String(body.privateTime || "").trim();
    if (name.length < 2 || name.length > 100 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) return json({ success: false, error: "กรุณาระบุชื่อ Private 2–100 ตัวอักษร และเวลา HH:MM" }, 400);
    // Backward compatibility: old Coach UI has no branch selector and means Lak Si.
    if (body.branchId == null || body.branchId === "") {
      const r = await supabase.request("gym_branches?code=eq.lak-si&active=eq.true&select=id&limit=1");
      if (!r.ok) return json({ success: false, error: "ตรวจสอบสาขาไม่สำเร็จ" }, 500);
      const rows = await r.json();
      branchId = Number(rows[0]?.id);
    } else {
      branchId = Number(body.branchId);
    }
    if (!Number.isSafeInteger(branchId) || branchId < 1) return json({ success: false, error: "กรุณาเลือกสาขา" }, 400);
  }

  const branchResponse = await supabase.request(`gym_branches?id=eq.${branchId}&active=eq.true&select=id&limit=1`);
  if (!branchResponse.ok) return json({ success: false, error: "ตรวจสอบสาขาไม่สำเร็จ" }, 500);
  if (!(await branchResponse.json()).length) return json({ success: false, error: "สาขานี้ไม่ได้เปิดใช้งาน" }, 403);

  const data = { teaching_content: teachingContent, coach_id: coach.id, branch_id: branchId, work_date: date, kind, class_session_id: sessionId, class_name: name, scheduled_start_time: startTime, checked_in_at: new Date().toISOString() };
  const r = await supabase.request("gym_coach_class_checkins?select=id,checked_in_at,branch_id", { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(data) });
  if (!r.ok) {
    const detail = await r.text();
    return json({ success: false, error: detail.includes("23505") ? "เช็กอินคลาสนี้แล้ว" : "บันทึกไม่สำเร็จ กรุณาตรวจสอบ SQL migration" }, detail.includes("23505") ? 409 : 500);
  }
  return json({ success: true, record: (await r.json())[0] });
}

export default {
  async fetch(request) {
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store"
        }
      });

if (!["GET", "POST"].includes(request.method)) {
  return json({ error: "Method not allowed" }, 405);
}




    try {
      const adminKey = request.headers.get("x-admin-key");

const isOwner = Boolean(process.env.OWNER_KEY) && adminKey === process.env.OWNER_KEY;
const authenticatedCoach = isOwner ? null : await activeCoach(request);
const isCoach = Boolean(authenticatedCoach);

// Coach requests may be submitted without a shared password; management is Owner-only.
      const requestUrl = new URL(request.url);
      // Payment slip links are minted on demand. Never trust a storage path from the client.
      if (requestUrl.searchParams.get('mode') === 'payment-slip') {
        if (!isOwner) return json({error:'ไม่มีสิทธิ์เปิดดูหลักฐานการชำระเงิน'},403);
        if (request.method !== 'GET') return json({error:'Method not allowed'},405);
        const ref = requestUrl.searchParams.get('ref') || '';
        const match = /^(registration|renewal)-([1-9]\d{0,17})$/.exec(ref);
        if (!match) return json({error:'รายการชำระเงินไม่ถูกต้อง'},400);
        const [,type,id] = match;
        try {
          const path = type === 'registration'
            ? 'member_registration?id=eq.'+id+'&select=slip_url&limit=1'
            : 'membership_transactions?id=eq.'+id+'&transaction_type=eq.renewal&select=slip_url&limit=1';
          const r = await supabase.request(path);
          if (!r.ok) return json({error:'ตรวจสอบหลักฐานไม่สำเร็จ กรุณาลองใหม่'},502);
          const [row] = await r.json();
          if (!row?.slip_url) return json({error:'ไม่พบหลักฐานการชำระเงิน'},404);
          const slipUrl = await supabase.createSignedUrl('payment-slips',row.slip_url,3600);
          if (!slipUrl) return json({error:'สร้างลิงก์สลิปไม่สำเร็จ กรุณาลองใหม่'},502);
          return json({success:true,slipUrl});
        } catch {
          console.error('Payment slip refresh failed');
          return json({error:'เปิดหลักฐานไม่สำเร็จ กรุณาลองใหม่'},502);
        }
      }
      if (requestUrl.searchParams.get('mode') === 'membership-notifications') {
        if (!isOwner) return json({success:false,error:'Owner only'},403);
        if (request.method === 'POST') {
          const body = await request.json().catch(()=>null);
          const id = String(body?.id || '');
          if (!/^[1-9]\d*$/.test(id)) return json({success:false,error:'Invalid ID'},400);
          const db = async (path, method='GET', payload) => {
            const r=await supabase.request(path,{method,headers:{Prefer:'return=representation'},...(payload===undefined?{}:{body:JSON.stringify(payload)})});
            if(!r.ok) throw Error('Database error ('+r.status+')'); return r.json();
          };
          const path='membership_notification_logs?id=eq.'+id;
          const l=(await db(path))[0];
          if(!l || l.notification_type!=='expired' || !['failed','pending'].includes(l.status)) return json({success:false,error:'รายการนี้ไม่สามารถส่งซ้ำได้'},409);
          const memberPath='members?id=eq.'+encodeURIComponent(l.member_id);
          const eligible=m=>m && !notifiedInCycle(m,'expiry_expired_notified_at') && m.membership_expiry_date && [m.id,m.membership_plan,m.membership_start_date,m.membership_expiry_date,'expired'].join(':')===l.notification_key && (m.membership_expiry_date<=getBangkokDateString() || ((String(m.membership_plan).startsWith('class_pass_')||m.membership_plan==='private_session')&&m.remaining_sessions!=null&&Number(m.remaining_sessions)<=0));
          let m=(await db(memberPath))[0];
          if(!eligible(m)) return json({success:false,error:'สมาชิกต่ออายุแล้วหรือสถานะเปลี่ยนไป'},409);
          if(!m.line_user_id) return json({success:false,error:'ไม่พบ LINE ของสมาชิก'},409);
          const claimed=await db(path+'&status=eq.'+l.status,'PATCH',{status:'sending',attempt_count:l.attempt_count+1,updated_at:new Date().toISOString(),error_message:null});
          if(!claimed.length) return json({success:false,error:'รายการกำลังถูกดำเนินการ'},409);
          m=(await db(memberPath))[0];
          if(!eligible(m)){await db(path,'PATCH',{status:'skipped',updated_at:new Date().toISOString()});return json({success:false,error:'สถานะสมาชิกเปลี่ยนไป'},409);}
          const en=l.language==='en', name=m.nickname||m.full_name||'สมาชิก';
          const used=m.membership_expiry_date>getBangkokDateString();
          const reason=used?(en?'Your package sessions have been used up.':'แพ็กเกจของคุณใช้ครบจำนวนครั้งแล้ว'):(en?'Your membership has expired.':'สมาชิกของคุณหมดอายุแล้ว');
          try {await pushLineMessage(m.line_user_id,`🥋 GAMBIT JIUJITSU\n\n${en?'Hello':'สวัสดีคุณ'} ${name}\n${reason}\n${en?'Expiry date':'วันที่หมดอายุ'}: ${m.membership_expiry_date}\n\n${en?'You can renew through our membership system.':'สามารถต่ออายุสมาชิกผ่านระบบได้ครับ'}`);} catch(e){
            await db(path,'PATCH',{status:'failed',error_message:String(e.message||e).slice(0,500),updated_at:new Date().toISOString()});return json({success:false,error:'ส่ง LINE ไม่สำเร็จ'},502);
          }
          await db(path,'PATCH',{status:'sent',sent_at:new Date().toISOString(),updated_at:new Date().toISOString(),error_message:null});
          await db(memberPath+'&membership_plan=eq.'+encodeURIComponent(m.membership_plan)+'&membership_start_date='+ (m.membership_start_date?'eq.'+encodeURIComponent(m.membership_start_date):'is.null')+'&membership_expiry_date=eq.'+encodeURIComponent(m.membership_expiry_date),'PATCH',{expiry_expired_notified_at:new Date().toISOString()});
          return json({success:true});
        }
        const month = requestUrl.searchParams.get('month') || getBangkokDateString().slice(0,7);
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || Number(month.slice(0,4)) < 2000 || Number(month.slice(0,4)) > 2099) return json({success:false,error:'Invalid month'},400);
        const start = month+'-01';
        const next = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),1)).toISOString().slice(0,10);
        const range = 'created_at=gte.'+encodeURIComponent(start+'T00:00:00+07:00')+'&created_at=lt.'+encodeURIComponent(next+'T00:00:00+07:00');
        const read = async path => {const r=await supabase.request(path);if(!r.ok){const detail=await r.json().catch(()=>({}));const code=String(detail.code||'').replace(/[^a-zA-Z0-9_]/g,'').slice(0,40);throw Error('โหลดประวัติแจ้งเตือนไม่สำเร็จ: '+path.split('?')[0]+' ('+r.status+(code?' / '+code:'')+')');}return r.json();};
        const all = async path => {const rows=[];for(let offset=0;;offset+=500){const batch=await read(path+'&limit=500&offset='+offset);rows.push(...batch);if(batch.length<500)return rows;}};
        const fields='id,member_id,member_nickname,membership_plan,expiry_date,notification_type,notification_key,status,attempt_count,error_message,created_at,updated_at,sent_at';
        const [runs,logs,failed] = await Promise.all([
          read('membership_notification_runs?select=*&order=started_at.desc,id.desc&limit=1'),
          all('membership_notification_logs?select='+fields+'&'+range+'&order=created_at.desc,id.desc'),
          all('membership_notification_logs?select='+fields+'&notification_type=eq.expired&status=in.(failed,sending,pending)&order=created_at.desc,id.desc')
        ]);
        const current=[];
        const ids=[...new Set(failed.map(x=>String(x.member_id)))].filter(x=>/^\d+$/.test(x));
        for(let i=0;i<ids.length;i+=100){current.push(...await read('members?select=id,nickname,full_name,membership_plan,membership_start_date,membership_expiry_date,remaining_sessions,expiry_expired_notified_at&id=in.('+ids.slice(i,i+100).join(',')+')'));}
        const members=new Map(current.map(m=>[String(m.id),m]));
        const today=getBangkokDateString();
        const actionable=failed.filter(l=>{const m=members.get(String(l.member_id));if(!m||notifiedInCycle(m,'expiry_expired_notified_at')||!m.membership_expiry_date)return false;const key=[m.id,m.membership_plan,m.membership_start_date,m.membership_expiry_date,'expired'].join(':');const used=(String(m.membership_plan).startsWith('class_pass_')||m.membership_plan==='private_session')&&m.remaining_sessions!=null&&Number(m.remaining_sessions)<=0;return key===l.notification_key&&(m.membership_expiry_date<=today||used);}).map(l=>({...l,member_nickname:members.get(String(l.member_id)).nickname||members.get(String(l.member_id)).full_name||l.member_nickname}));
        return json({success:true,latestRun:runs[0]||null,logs,actionable,today});
      }

      if(requestUrl.searchParams.get('mode')==='private-live-quote'){
        if(!isOwner)return json({error:'Owner only'},403);
        if(request.method!=='POST')return json({error:'POST only'},405);
        const b=await request.json(),id=String(b.id||'');
        if(!/^[1-9]\d{0,17}$/.test(id))return json({error:'Invalid ID'},400);
        const get=async path=>{const r=await supabase.request(path);if(!r.ok)throw Error('Database lookup failed');return (await r.json())[0];};
        const path='gym_private_requests?id=eq.'+id+'&status=eq.pending';
        let q=await get(path+'&select=*');if(!q)return json({error:'ไม่พบคำขอ'},404);
        const member=await get('members?id=eq.'+q.member_id+'&select=line_user_id,membership_expiry_date');
        if(!/^U[a-f0-9]{32}$/i.test(member?.line_user_id||''))return json({error:'ไม่พบบัญชี LINE สมาชิก'},409);
        const token=process.env.LINE_CHANNEL_ACCESS_TOKEN;if(!token)return json({error:'LINE token missing'},503);
        if(!q.quote_retry){
          const amount=Number(b.amount),start=String(b.start||''),end=String(b.end||''),sessions=q.membership_plan==='private_session'?Number(b.sessions):null,method=b.method,terms=String(b.terms||'');
          const validDate=x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
          if(!Number.isFinite(amount)||amount<=0||amount>99999999||Math.abs(amount*100-Math.round(amount*100))>0.00001||!validDate(start)||!validDate(end)||end<start||start<getBangkokDateString()||(member.membership_expiry_date&&start<=String(member.membership_expiry_date).slice(0,10))||(sessions!==null&&(!Number.isSafeInteger(sessions)||sessions<1||sessions>10000))||!['cash','transfer'].includes(method)||terms.length>1000)return json({error:'ตรวจสอบราคา จำนวนครั้ง และวันที่ (ต้องไม่ซ้อนแพ็กเกจเดิม)'},400);
          const r=await supabase.request(path+'&quote_retry=is.null',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({quote_amount:amount,quote_start:start,quote_end:end,quote_sessions:sessions,quote_method:method,quote_terms:terms,quote_retry:crypto.randomUUID()})});
          if(!r.ok)return json({error:'บันทึกยอดไม่สำเร็จ'},502);q=(await r.json())[0];if(!q)return json({error:'มีการบันทึกแล้ว กรุณารีเฟรช'},409);
        }
        const plan=q.membership_plan==='private_session'?'Private รายครั้ง':'Private รายเดือน';
        const payUrl='https://liff.line.me/2010879060-PKqAwFmt?privatePay='+encodeURIComponent(id);
        const lineText=(text,size='sm',color='#18181B',weight='regular')=>({type:'text',text:String(text),size,color,weight,wrap:true});
        const lineRow=(label,value)=>({type:'box',layout:'horizontal',spacing:'sm',contents:[{...lineText(label,'xs','#71717A'),flex:4},{...lineText(value),flex:6,align:'end'}]});
        const message={type:'flex',altText:'GAMBIT JIUJITSU แจ้งยอด '+plan+' '+Number(q.quote_amount).toLocaleString('th-TH')+' บาท',contents:{type:'bubble',size:'mega',header:{type:'box',layout:'vertical',backgroundColor:'#18181B',paddingAll:'20px',spacing:'sm',contents:[lineText('GAMBIT JIUJITSU','sm','#FFFFFF','bold'),lineText('แจ้งยอดต่ออายุสมาชิก','xs','#D4D4D8'),lineText(Number(q.quote_amount).toLocaleString('th-TH',{minimumFractionDigits:2})+' บาท','xxl','#FFFFFF','bold')]},body:{type:'box',layout:'vertical',spacing:'md',contents:[lineText(plan,'lg','#18181B','bold'),lineRow('จำนวนครั้ง',q.quote_sessions??'ไม่จำกัด'),lineRow('วันเริ่มต้น',q.quote_start),lineRow('วันหมดอายุ',q.quote_end),lineRow('วิธีชำระ',q.quote_method==='cash'?'เงินสด':'เงินโอน'),...(q.quote_terms?[{type:'separator'},lineText(q.quote_terms,'xs','#52525B')]:[])]},footer:{type:'box',layout:'vertical',spacing:'sm',contents:[{type:'button',style:'primary',color:'#18181B',action:{type:'uri',label:'ชำระเงิน / แนบหลักฐาน',uri:payUrl}},lineText('ตรวจสอบยอดก่อนชำระเงิน','xs','#71717A')]}}};
        if(q.payment_submitted_at)return json({error:'สมาชิกส่งหลักฐานแล้ว'},409);
        const retry=q.quote_sent_at?crypto.randomUUID():q.quote_retry;
        const result=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':retry},body:JSON.stringify({to:member.line_user_id,messages:[message]})});
        if(!result.ok&&!(result.status===409&&result.headers.get('x-line-accepted-request-id')))return json({error:'บันทึกยอดแล้ว แต่ LINE ส่งไม่สำเร็จ ('+result.status+') กรุณารีเฟรชและส่งซ้ำ'},502);
        const saved=await supabase.request(path,{method:'PATCH',body:JSON.stringify({quote_sent_at:new Date().toISOString()})});
        if(!saved.ok)return json({error:'LINE รับข้อความแล้ว แต่บันทึกสถานะไม่สำเร็จ'},502);
        return json({success:true});
      }
      if(requestUrl.searchParams.get('mode')==='private-live-approve'){
        if(!isOwner)return json({error:'Owner only'},403);
        if(request.method!=='POST')return json({error:'POST only'},405);
        const b=await request.json(),id=String(b.id||'');
        if(!/^[1-9]\d{0,17}$/.test(id)||!Number.isFinite(Date.parse(b.submitted))||b.confirmed!==true)return json({error:'ข้อมูลไม่ถูกต้อง'},400);
        const r=await supabase.request('rpc/gym_approve_private_live',{method:'POST',body:JSON.stringify({p_id:id,p_submitted:b.submitted})});
        const d=await r.json();if(!r.ok)return json({error:d.message||'อนุมัติไม่สำเร็จ'},409);
        let notified=false;
        try{const mr=await supabase.request('members?id=eq.'+d.member_id+'&select=*');if(!mr.ok)throw Error('member lookup');const m=(await mr.json())[0];const message=await pushMemberCard(m.line_user_id,m,'ต่ออายุสมาชิกสำเร็จ',{preview:true});const lr=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{Authorization:'Bearer '+process.env.LINE_CHANNEL_ACCESS_TOKEN,'Content-Type':'application/json','X-Line-Retry-Key':d.retry},body:JSON.stringify({to:m.line_user_id,messages:[message]})});notified=lr.ok||(lr.status===409&&!!lr.headers.get('x-line-accepted-request-id'));}catch(e){console.error('Private card delivery failed',e.message);}
        return json({success:true,notified});
      }
      if(requestUrl.searchParams.get('mode')==='regular-renewal-reject'){
        if(!isOwner)return json({error:'Owner only'},403);
        if(request.method!=='POST')return json({error:'POST only'},405);
        const b=await request.json(),id=String(b.id||''),reason=typeof b.reason==='string'?b.reason.trim():'';
        if(!/^[1-9]\d{0,17}$/.test(id)||!reason||reason.length>500||b.confirmed!==true)return json({error:'ข้อมูลไม่ถูกต้อง'},400);
        const r=await supabase.request(`membership_transactions?id=eq.${id}&transaction_type=eq.renewal&payment_status=eq.pending`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({payment_status:'rejected',rejected_at:new Date().toISOString(),rejection_reason:reason})});
        if(!r.ok)return json({error:'ปฏิเสธไม่สำเร็จ กรุณาตรวจสอบ SQL'},502);
        const [t]=await r.json();if(!t)return json({error:'รายการถูกจัดการแล้ว กรุณารีเฟรช'},409);
        let notified=false;try{await pushLineMessage(t.line_user_id,`GAMBIT JIUJITSU\nคำขอต่ออายุถูกยกเลิก\nเหตุผล: ${reason}\nสามารถส่งคำขอใหม่ได้`);notified=true;}catch(e){console.error('Renewal rejection LINE failed');}
        return json({success:true,notified});
      }
      // Owner cancellation (all pending Private stages), separate from legacy proof-resubmission.
      if(requestUrl.searchParams.get('mode')==='private-live-cancel'){
        if(!isOwner)return json({error:'Owner only'},403);
        if(request.method!=='POST')return json({error:'POST only'},405);
        const b=await request.json().catch(()=>null),id=String(b?.id||''),reason=typeof b?.reason==='string'?b.reason.trim():'';
        const ts=v=>v===null||(typeof v==='string'&&v.length<=80&&Number.isFinite(Date.parse(v)));
        const uuid=v=>v===null||(typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
        if(!/^[1-9]\d{0,17}$/.test(id)||!reason||reason.length>500||b?.confirmed!==true||!uuid(b.quote_retry)||!ts(b.quote_sent_at)||!ts(b.payment_submitted_at))return json({error:'ข้อมูลไม่ถูกต้อง กรุณารีเฟรช'},400);
        const match=(column,value)=>'&'+column+'='+(value===null?'is.null':'eq.'+encodeURIComponent(value));
        const path='gym_private_requests?id=eq.'+id+'&status=eq.pending'+match('quote_retry',b.quote_retry)+match('quote_sent_at',b.quote_sent_at)+match('payment_submitted_at',b.payment_submitted_at);
        const r=await supabase.request(path,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({status:'rejected',rejected_at:new Date().toISOString(),rejection_reason:reason})});
        if(!r.ok){console.error('Private cancellation DB error',r.status);return json({error:'ปฏิเสธไม่สำเร็จ กรุณาตรวจสอบ SQL ของ Private V2'},502);}
        const [q]=await r.json();if(!q)return json({error:'รายการเปลี่ยนสถานะแล้ว กรุณารีเฟรชและตรวจสอบอีกครั้ง'},409);
        let notified=false;
        try{
          const mr=await supabase.request('members?id=eq.'+encodeURIComponent(q.member_id)+'&select=line_user_id');
          if(!mr.ok)throw Error('Member lookup');
          const [m]=await mr.json();
          if(!/^U[a-f0-9]{32}$/i.test(m?.line_user_id||''))throw Error('Missing LINE user');
          await pushLineMessage(m.line_user_id,'GAMBIT JIUJITSU\nคำขอต่ออายุ Private ถูกปฏิเสธและยกเลิก\nเหตุผล: '+reason+'\nสามารถส่งคำขอใหม่ได้');
          notified=true;
        }catch(e){console.error('Private cancellation LINE failed');}
        return json({success:true,notified});
      }
      if(requestUrl.searchParams.get('mode')==='private-live-reject'){
        if(!isOwner)return json({error:'Owner only'},403);
        if(request.method!=='POST')return json({error:'POST only'},405);
        const b=await request.json(),id=String(b.id||''),reason=String(b.reason||'').trim(),submitted=String(b.submitted||'');
        if(!/^[1-9]\d{0,17}$/.test(id)||!reason||reason.length>500||!Number.isFinite(Date.parse(submitted)))return json({error:'ข้อมูลไม่ถูกต้อง'},400);
        const r=await supabase.request('gym_private_requests?id=eq.'+id+'&status=eq.pending&payment_submitted_at=eq.'+encodeURIComponent(submitted),{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({payment_submitted_at:null,payment_rejection_reason:reason})});
        if(!r.ok)return json({error:'บันทึกไม่สำเร็จ'},502);
        if(!(await r.json()).length)return json({error:'รายการเปลี่ยนแล้ว กรุณารีเฟรช'},409);
        return json({success:true});
      }
      if(requestUrl.searchParams.get('mode')==='private-live-slip'){
        if(!isOwner)return json({error:'Owner only'},403);const id=requestUrl.searchParams.get('id')||'';if(!/^[1-9]\d{0,17}$/.test(id))return json({error:'Invalid ID'},400);
        const r=await supabase.request('gym_private_requests?id=eq.'+id+'&select=payment_slip');if(!r.ok)return json({error:'Lookup failed'},502);return json({slip:(await r.json())[0]?.payment_slip||null});
      }
      if(requestUrl.searchParams.get('mode')==='private-requests'){
        if(!isOwner)return json({error:'Owner only'},403);
        if(request.method!=='GET')return json({error:'Method not allowed'},405);
        const r=await supabase.request('gym_private_requests?select=id,member_id,member_name,membership_plan,note,status,created_at,quote_amount,quote_start,quote_end,quote_sessions,quote_method,quote_terms,quote_retry,quote_sent_at,payment_submitted_at,payment_rejection_reason&status=eq.pending&order=created_at.desc&limit=100');
        if(!r.ok)return json({error:'โหลดคำขอ Private ไม่สำเร็จ'},502);
        return json({rows:await r.json()});
      }

      if (requestUrl.searchParams.get("mode") === "renewal-line-test") {
        if (!isOwner || process.env.VERCEL_ENV !== "preview" || request.method !== "POST") return json({error:"Owner preview only"},403);
        const b=await request.json(), id=String(b.id||"");
        if(!/^\d{1,18}$/.test(id)||!['private','regular'].includes(b.source)||!['quote','review'].includes(b.event))return json({error:'Invalid request'},400);
        const get=async path=>{const r=await supabase.request(path);if(!r.ok)throw Error('Lookup failed');return (await r.json())[0];};
        const priv=b.source==='private', key=priv?'request_id':'transaction_id';
        const req=await get((priv?'gym_renewal_request_test':'membership_transactions')+'?id=eq.'+id+'&select=member_id,membership_plan');
        const allowed=process.env.GAMBIT_TEST_LINE_USER_ID;
        if(!req||String(req.member_id)!=='18'||!/^U[a-f0-9]{32}$/i.test(allowed||''))return json({error:'อนุญาตเฉพาะ Cholmark และต้องตั้งค่า GAMBIT_TEST_LINE_USER_ID'},403);
        const member=await get('members?id=eq.18&select=line_user_id');
        if(member?.line_user_id!==allowed)return json({error:'บัญชีทดสอบไม่ตรงกัน'},403);
        const q=await get((priv?'gym_private_request_quote_test':'gym_renewal_quote_test')+'?'+key+'=eq.'+id+'&select=*');
        if(!q||(priv&&!q.notified_at))return json({error:'ยังไม่เปิดยอด'},409);
        let eventKey='quote:'+String(priv?q.created_at:q.updated_at), heading='แจ้งยอดชำระ (ทดสอบ)', reason='',approved=false;
        if(b.event==='review'){
          const slip=await get((priv?'gym_private_slip_test':'gym_renewal_slip_test')+'?'+key+'=eq.'+id+'&select=review_status,review_reason,reviewed_at');
          if(!slip||!['approved','rejected'].includes(slip.review_status)||!slip.reviewed_at)return json({error:'ยังไม่ได้ตรวจสอบ'},409);
          approved=slip.review_status==='approved';eventKey='review:'+slip.reviewed_at; heading=slip.review_status==='approved'?'อนุมัติการชำระเงิน (ทดสอบ)':'กรุณาแนบหลักฐานใหม่ (ทดสอบ)';reason=slip.review_reason||'';
        } else if(!['cash','transfer'].includes(q.payment_method))return json({error:'ยังไม่ได้กำหนดวิธีชำระเงิน'},409);
        if(b.resend_id!==undefined){
          if(b.event!=='quote'||typeof b.resend_id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(b.resend_id))return json({error:'Invalid resend'},400);
          const slip=await get((priv?'gym_private_slip_test':'gym_renewal_slip_test')+'?'+key+'=eq.'+id+'&select=review_status');
          if(slip)return json({error:'มีหลักฐานแล้ว กรุณาโหลดรายการใหม่'},409);
          eventKey+=':resend:'+b.resend_id;
        }
        const token=process.env.LINE_CHANNEL_ACCESS_TOKEN;if(!token)return json({error:'LINE token missing'},503);
        const {createHash}=await import('node:crypto');const h=createHash('sha256').update(b.source+':'+id+':'+eventKey).digest('hex');const retry=h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
        const plan=({private_session:'Private รายครั้ง',private_monthly:'Private รายเดือน',session:'รายครั้ง',monthly:'รายเดือน',class_pass_4:'Class Pass 4 ครั้ง',class_pass_8:'Class Pass 8 ครั้ง',class_pass_12:'Class Pass 12 ครั้ง',adult_monthly:'Adult Monthly',kids_monthly:'Kids Monthly',drop_in:'Drop In'})[priv?req.membership_plan:q.package_type]||'แพ็กเกจสมาชิก';
        let message={type:'template',altText:heading,template:{type:'buttons',text:(heading+'\n'+plan+' · '+Number(q.amount).toLocaleString('th-TH')+' บาท\n'+(q.payment_method==='cash'?'เงินสด':q.payment_method==='transfer'?'เงินโอน':'ไม่ระบุวิธี')+'\n'+q.start_date+' – '+q.expiry_date+(reason?'\n'+reason:'')).slice(0,160),actions:[{type:'uri',label:'ดูยอด / แนบหลักฐาน',uri:'https://liff.line.me/2010879060-7cTqfuRJ'}]}};
        if(approved){const t=(text,extra={})=>({type:'text',text:String(text),wrap:true,...extra});message={type:'flex',altText:'อนุมัติการชำระเงิน (ทดสอบ)',contents:{type:'bubble',header:{type:'box',layout:'vertical',backgroundColor:'#111111',contents:[t('GAMBIT JIUJITSU',{color:'#FFFFFF',weight:'bold'}),t('✓ อนุมัติการชำระเงิน',{color:'#FFFFFF',size:'lg',weight:'bold'}),t('ทดสอบ — ยังไม่เปิดสิทธิ์จริง',{color:'#DDDDDD',size:'xs'})]},body:{type:'box',layout:'vertical',spacing:'md',contents:[t('Cholmark · GJ-0018',{weight:'bold',size:'xl'}),t(plan),t('จำนวนสิทธิ์: '+(q.total_sessions??(req.membership_plan==='drop_in'?1:req.membership_plan?.startsWith('class_pass_')?req.membership_plan.split('_')[2]:'ไม่จำกัด'))),t('ยอดชำระ: '+Number(q.amount).toLocaleString('th-TH')+' บาท'),t('วิธีชำระ: '+(q.payment_method==='cash'?'เงินสด':'เงินโอน')),t('เริ่ม: '+(q.start_date||'รอกำหนดวัน')),t('หมดอายุ: '+(q.expiry_date||'รอกำหนดวัน'))]},footer:{type:'box',layout:'vertical',contents:[{type:'button',style:'primary',color:'#111111',action:{type:'uri',label:'ดูบัตรสมาชิก (ทดสอบ)',uri:'https://liff.line.me/2010879060-MtUHKxVP'}}]}}};}
        const result=await fetch('https://api.line.me/v2/bot/message/push',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':retry},body:JSON.stringify({to:allowed,messages:[message]})});
        if(!result.ok&&!(result.status===409&&result.headers.get('x-line-accepted-request-id')))return json({error:'LINE ส่งไม่สำเร็จ ('+result.status+')'},502);
        return json({success:true,duplicate:result.status===409});
      }
      if (requestUrl.searchParams.get("mode") === "payment-review-test") {
        if (!isOwner || process.env.VERCEL_ENV !== "preview") return json({error:"Owner preview only"},403);
        const get=async path=>{const r=await supabase.request(path);if(!r.ok)throw Error("Lookup failed");return r.json();};
        if(request.method==="GET" && !requestUrl.searchParams.has("id")) {
          const rows=[];
          for(const [source,table,key,qt] of [["private","gym_private_slip_test","request_id","gym_private_request_quote_test"],["regular","gym_renewal_slip_test","transaction_id","gym_renewal_quote_test"]]) {
            const slips=await get(`${table}?select=${key},amount,submitted_at,review_status,review_reason&order=submitted_at.desc&limit=100`);
            for(const slip of slips){const id=String(slip[key]);if(!/^\d+$/.test(id))continue;
              const [q]=await get(`${qt}?${key}=eq.${id}&select=*`);
              const [r]=await get(source==="private"?`gym_renewal_request_test?id=eq.${id}&select=member_name,membership_plan`:`membership_transactions?id=eq.${id}&select=membership_plan,members(display_name,nickname,full_name)`);
              rows.push({...slip,id,source,quote:q||null,name:r?.member_name||r?.members?.nickname?.trim()||r?.members?.full_name?.trim()||"สมาชิก",plan:r?.membership_plan||q?.package_type});
            }
          }return json({rows});
        }
        const b=request.method==="POST"?await request.json():Object.fromEntries(requestUrl.searchParams);
        const id=String(b.id||"");if(!/^\d{1,18}$/.test(id)||!['private','regular'].includes(b.source))return json({error:"Invalid ID"},400);
        const table=b.source==='private'?'gym_private_slip_test':'gym_renewal_slip_test',key=b.source==='private'?'request_id':'transaction_id';
        if(request.method==='GET'){const [r]=await get(`${table}?${key}=eq.${id}&select=slip_data`);return r?json(r):json({error:'Not found'},404);}
        const reason=String(b.reason||'').trim();if(!['approved','rejected'].includes(b.status)||reason.length>1000||(b.status==='rejected'&&!reason))return json({error:'Invalid review'},400);
        const r=await supabase.request(`${table}?${key}=eq.${id}&review_status=eq.pending&submitted_at=eq.${encodeURIComponent(String(b.submitted_at||''))}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({review_status:b.status,review_reason:reason||null,reviewed_at:new Date().toISOString()})});
        if(!r.ok)return json({error:'Review failed'},502);if(!(await r.json()).length)return json({error:'รายการเปลี่ยนแล้ว กรุณาโหลดใหม่'},409);return json({success:true});
      }
      if (requestUrl.searchParams.get("mode") === "private-notify-test") {
        if (!isOwner || process.env.VERCEL_ENV !== "preview") return json({error:"Owner preview only"},403);
        if(request.method!=="POST")return json({error:"POST only"},405);
        const b=await request.json(), id=String(b.id||"");
        if(!/^[1-9]\d{0,15}$/.test(id))return json({error:"Invalid ID"},400);
        const qr=await supabase.request(`gym_private_request_quote_test?request_id=eq.${id}&select=*`);
        if(!qr.ok)return json({error:"Lookup failed"},502);
        const [q]=await qr.json(); if(!q)return json({error:"Quote not found"},404);
        if(q.notified_at)return json({error:"แจ้งยอดแล้ว"},409);
        const r=await supabase.request(`gym_private_request_quote_test?request_id=eq.${id}&notified_at=is.null`,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({notified_at:new Date().toISOString()})});
        if(!r.ok)return json({error:"บันทึกไม่สำเร็จ"},502);
        if(!(await r.json()).length)return json({error:"แจ้งยอดแล้ว"},409);
        return json({success:true});
      }
      if (requestUrl.searchParams.get("mode") === "private-request-quote-test") {
        if (!isOwner || process.env.VERCEL_ENV !== "preview") return json({success:false,error:"Owner preview only"},403);
        if (request.method !== "POST") return json({success:false,error:"POST only"},405);
        const b=await request.json(), id=String(b.id||"");
        if (!/^[1-9]\d{0,15}$/.test(id)) return json({success:false,error:"Invalid ID"},400);
        const r=await supabase.request(`gym_renewal_request_test?id=eq.${id}&select=*&limit=1`);
        if(!r.ok) return json({success:false,error:"Lookup failed"},502);
        const [q]=await r.json();
        if(!q || !["private_monthly","private_session"].includes(q.membership_plan)) return json({success:false,error:"ไม่พบคำขอ Private"},404);
        const session=q.membership_plan==="private_session", count=session?Number(b.count):null, price=Number(b.price), a=b.start_date,z=b.expiry_date,terms=String(b.terms||"");
        const cents=Math.round(price*100), total=cents*(session?count:1);
        const validDate=d=>typeof d==="string" && /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+"T00:00:00Z"))&&new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d;
        if(!Number.isSafeInteger(cents)||cents<=0||Math.abs(price*100-cents)>1e-6||(session&&(!Number.isSafeInteger(count)||count<1||count>10000))||!Number.isSafeInteger(total)||total>=1e12||!validDate(a)||!validDate(z)||a<getBangkokDateString()||z<a||terms.length>1000) return json({success:false,error:"ตรวจสอบราคา จำนวนครั้ง และวันที่"},400);
        const [mr,pr]=await Promise.all([supabase.request(`members?id=eq.${q.member_id}&select=membership_expiry_date&limit=1`),supabase.request(`gym_membership_packages?member_id=eq.${q.member_id}&select=start_date,expiry_date`)]);
        if(!mr.ok||!pr.ok)return json({success:false,error:"ตรวจสอบแพ็กเกจเดิมไม่สำเร็จ"},502);
        const [m]=await mr.json(), packages=await pr.json();
        if(!m||(m.membership_expiry_date&&a<=m.membership_expiry_date)||packages.some(p=>a<=p.expiry_date&&z>=p.start_date))return json({success:false,error:"วันที่ซ้อนกับแพ็กเกจเดิม"},409);
        if(!["cash","transfer"].includes(b.payment_method))return json({error:"เลือกวิธีชำระเงิน"},400);
        const quote={payment_method:b.payment_method,request_id:id,unit_price:cents/100,total_sessions:count,amount:total/100,start_date:a,expiry_date:z,terms};
        const save=await supabase.request("gym_private_request_quote_test",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify(quote)});
        if(!save.ok)return json({success:false,error:save.status===409?"บันทึกราคาแล้ว":"บันทึกราคาไม่สำเร็จ"},save.status===409?409:502);
        return json({success:true,quote});
      }
      if (requestUrl.searchParams.get("mode") === "package-quote-test") {
        if (!isOwner) return json({success:false,error:"Owner only"},403);
        if (request.method !== "POST") return json({success:false,error:"POST only"},405);
        if (process.env.VERCEL_ENV !== "preview") return json({success:false,error:"Preview only"},403);
        const b = await request.json();
        const id = String(b.transaction_id || ""), type = b.package_type;
        const amount = Number(b.amount), a = b.start_date, z = b.expiry_date;
        const terms = typeof b.terms === "string" ? b.terms : "";
        const session = ["session","private_session"].includes(type);
        const count = session ? Number(b.total_sessions) : null;
        const dateOK = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d+"T00:00:00Z")) && new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d;
        if (!/^[1-9]\d{0,17}$/.test(id) || !["monthly","session","private_monthly","private_session"].includes(type) || !Number.isFinite(amount) || amount<=0 || amount>=1e10 || Math.abs(amount*100-Math.round(amount*100))>1e-6 || !dateOK(a) || !dateOK(z) || a<getBangkokDateString() || z<a || terms.length>1000 || (session && (!Number.isSafeInteger(count)||count<1||count>2147483647))) return json({success:false,error:"ข้อมูลแพ็กเกจไม่ถูกต้อง"},400);
        const tr=await supabase.request(`membership_transactions?id=eq.${id}&transaction_type=eq.renewal&payment_status=eq.pending&select=member_id&limit=1`);
        if(!tr.ok)return json({success:false,error:"Transaction lookup failed"},502);
        const [t]=await tr.json(); if(!t?.member_id)return json({success:false,error:"ไม่พบคำขอที่รอดำเนินการ"},404);
        const [mr,pr]=await Promise.all([supabase.request(`members?id=eq.${t.member_id}&select=membership_expiry_date&limit=1`),supabase.request(`gym_membership_packages?member_id=eq.${t.member_id}&select=start_date,expiry_date,transaction_id`)]);
        if(!mr.ok||!pr.ok)return json({success:false,error:"Package lookup failed"},502);
        const [m]=await mr.json();const packages=await pr.json();
        if(!m||(m.membership_expiry_date&&a<=m.membership_expiry_date)||packages.some(p=>String(p.transaction_id)===id||(a<=p.expiry_date&&z>=p.start_date)))return json({success:false,error:"วันที่ซ้อนหรือรายการซ้ำ"},409);
        if(!["cash","transfer"].includes(b.payment_method))return json({error:"เลือกวิธีชำระเงิน"},400);
        const quote={payment_method:b.payment_method,transaction_id:id,package_type:type,amount,start_date:a,expiry_date:z,total_sessions:count,terms,updated_at:new Date().toISOString()};
        const r=await supabase.request("gym_renewal_quote_test?on_conflict=transaction_id",{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(quote)});
        if(!r.ok)return json({success:false,error:"บันทึกร่างทดสอบไม่สำเร็จ"},502);
        return json({success:true,quote});
      }
      if (requestUrl.searchParams.get("mode") === "package-preview") {
        if (!isOwner) return json({success:false,error:"Owner only"},403);
        if (request.method !== "GET") return json({success:false,error:"Read only"},405);
        const id = requestUrl.searchParams.get("transaction_id") || "";
        if (!/^[1-9]\d{0,17}$/.test(id)) return json({success:false,error:"Invalid transaction ID"},400);
        const tr = await supabase.request(`membership_transactions?id=eq.${id}&transaction_type=eq.renewal&payment_status=eq.pending&select=id,member_id,amount,payment_status,approved_at,membership_plan,membership_start_date,membership_expiry_date&limit=1`);
        if (!tr.ok) return json({success:false,error:"Transaction lookup failed"},502);
        const [t] = await tr.json();
        if (!t || !t.member_id) return json({success:false,error:"ไม่พบรายการที่เชื่อมกับสมาชิก"},404);
        const [mr,pr] = await Promise.all([
          supabase.request(`members?id=eq.${t.member_id}&select=id,full_name,nickname,membership_expiry_date&limit=1`),
          supabase.request(`gym_package_status?member_id=eq.${t.member_id}&select=id,transaction_id,package_type,start_date,expiry_date,remaining_sessions,package_status&order=start_date.asc`)
        ]);
        if (!mr.ok || !pr.ok) return json({success:false,error:"Package lookup failed"},502);
        const [member] = await mr.json();
        if (!member) return json({success:false,error:"Member not found"},404);
        return json({success:true,transaction:t,member,packages:await pr.json()});
      }
      if (requestUrl.searchParams.get('mode') === 'my-coach-payroll') {
        if (!isCoach) return json({success:false,error:'Coach only'},403);
        if (request.method !== 'GET') return json({success:false,error:'Read only'},405);
        const coach=authenticatedCoach, id=String(coach?.id||''), month=requestUrl.searchParams.get('month')||'';
        if (!/^[1-9]\d{0,17}$/.test(id)) return json({success:false,error:'Coach only'},403);
        if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return json({success:false,error:'เดือนที่เลือกไม่ถูกต้อง'},400);
        const year=month.slice(0,4), annual=requestUrl.searchParams.get('annual')==='1';
        const filter=annual?`coach_payroll_month=gte.${year}-01-01&coach_payroll_month=lte.${year}-12-31`:`coach_payroll_month=eq.${month}-01`;
        const er=await supabase.request(`finance_entries?coach_payroll_coach_id=eq.${id}&${filter}&entry_type=eq.expense&status=eq.open&cancelled_at=is.null&select=id,total_amount,notes,coach_payroll_month,entry_date`);
        if(!er.ok)return json({success:false,error:'โหลดค่าตอบแทนไม่สำเร็จ'},502);
        const entries=await er.json(), history=[];
        for(const entry of entries){
          const pr=await supabase.request(`finance_payments?entry_id=eq.${entry.id}&select=amount,payment_date,payment_method,reference_number&order=payment_date.asc`);
          if(!pr.ok)return json({success:false,error:'โหลดสถานะชำระไม่สำเร็จ'},502);
          const payments=await pr.json(),total=Math.round(Number(entry.total_amount)*100),paid=payments.reduce((a,b)=>a+Math.round(Number(b.amount)*100),0);
          const parts=/^เงินเดือน (\d+(?:\.\d{1,2})?) บาท \| คลาสเสริม (\d+(?:\.\d{1,2})?) บาท(?:\n|$)/.exec(entry.notes||'');
          const valid=parts && Math.round(Number(parts[1])*100)+Math.round(Number(parts[2])*100)===total;
          history.push({id:entry.id,month:entry.coach_payroll_month.slice(0,7),entry_date:entry.entry_date,total:total/100,paid:paid/100,balance:Math.max(0,total-paid)/100,salary:valid?Number(parts[1]):null,extra:valid?Number(parts[2]):null,status:paid>=total?'paid':paid>0?'partial':'pending',voucher:total>0&&paid===total,payments});
        }
        return json({success:true,payroll:history.find(p=>p.month===month)||null,history});
      }
      if (requestUrl.searchParams.get('mode') === 'coach-payroll') {
        if (!isOwner) return json({success:false,error:'Owner only'},403);
        const id=requestUrl.searchParams.get('coach_id')||'', month=requestUrl.searchParams.get('month')||'';
        if(!/^[1-9]\d{0,17}$/.test(id)||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return json({success:false,error:'ข้อมูลโค้ชหรือเดือนไม่ถูกต้อง'},400);
        const [coach]=await coachRows(`id=eq.${id}&select=id,display_name&limit=1`);
        if(!coach)return json({success:false,error:'ไม่พบโค้ช'},404);
        const [er,cr]=await Promise.all([supabase.request(`finance_entries?coach_payroll_coach_id=eq.${id}&coach_payroll_month=eq.${month}-01&status=eq.open&cancelled_at=is.null&select=*&limit=1`),supabase.request('finance_categories?type=eq.expense&is_active=eq.true&select=id,name&order=id.asc')]);
        if(!er.ok||!cr.ok)return json({success:false,error:'โหลดข้อมูลตั้งยอดไม่ได้ กรุณาตรวจสอบ SQL C2.3'},502);
        const [entry]=await er.json(),categories=await cr.json();
        if(request.method==='GET'){
          let paid=0;
          if(entry){const r=await supabase.request(`finance_payments?entry_id=eq.${entry.id}&select=amount`);if(!r.ok)return json({success:false,error:'โหลดสถานะชำระไม่ได้'},502);paid=(await r.json()).reduce((a,b)=>a+Math.round(Number(b.amount)*100),0)/100;}
          return json({success:true,entry:entry||null,paid,categories});
        }
        if(request.method!=='POST')return json({success:false,error:'Method not allowed'},405);
        if(entry)return json({success:false,error:'ตั้งยอดเดือนนี้แล้ว กรุณาจัดการที่หน้าการเงิน'},409);
        const b=await request.json().catch(()=>null), valid=v=>typeof v==='string'&&/^\d{1,9}(\.\d{1,2})?$/.test(v);
        if(!b||!valid(b.salary)||!valid(b.extra)||typeof b.note!=='string'||b.note.length>500||!categories.some(c=>String(c.id)===String(b.category_id)))return json({success:false,error:'กรุณาตรวจสอบยอดเงินและหมวดรายจ่าย'},400);
        const total=(Math.round(Number(b.salary)*100)+Math.round(Number(b.extra)*100))/100;
        if(total<=0)return json({success:false,error:'ยอดรวมต้องมากกว่า 0'},400);
        const r=await supabase.request('finance_entries',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({entry_type:'expense',category_id:b.category_id,description:`ค่าตอบแทน Coach — ${coach.display_name} (${month})`,counterparty_name:coach.display_name,total_amount:total,entry_date:month+'-01',due_date:null,notes:`เงินเดือน ${b.salary} บาท | คลาสเสริม ${b.extra} บาท\n${b.note}`,status:'open',coach_payroll_coach_id:id,coach_payroll_month:month+'-01'})});
        if(!r.ok)return json({success:false,error:r.status===409?'มีรายการตั้งยอดแล้ว':'ตั้งยอดไม่สำเร็จ'},r.status===409?409:502);
        return json({success:true,entry:(await r.json())[0]},201);
      }
      if (requestUrl.searchParams.get('mode') === 'coach-compensation') {
        if (!isOwner) return json({success:false,error:'Owner only'},403);
        const id=requestUrl.searchParams.get('coach_id')||'';
        if (!/^[1-9]\d{0,17}$/.test(id)) return json({success:false,error:'กรุณาเลือกโค้ช'},400);
        const coaches=await coachRows(`id=eq.${id}&select=id&limit=1`);
        if (!coaches.length) return json({success:false,error:'ไม่พบโค้ช'},404);
        const cr=await supabase.request('classes?select=id,name&order=id.asc');
        if(!cr.ok) return json({success:false,error:'โหลดประเภทคลาสไม่สำเร็จ'},502);
        const classes=await cr.json();
        if(request.method==='GET') {
          const r=await supabase.request(`gym_coach_compensation?coach_id=eq.${id}&select=*&order=effective_date.desc`);
          if(!r.ok) return json({success:false,error:'โหลดค่าตอบแทนไม่สำเร็จ กรุณาตรวจสอบ SQL C1'},502);
          return json({success:true,classes,history:await r.json()});
        }
        if(request.method!=='POST') return json({success:false,error:'Method not allowed'},405);
        const b=await request.json().catch(()=>null);
        const money=v=>typeof v==='string'&&/^\d{1,10}(\.\d{1,2})?$/.test(v);
        const d=b?.effective_date;
        if(!b||!['salary','class','both'].includes(b.pay_type)||!money(b.salary)||typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d||!b.rates||typeof b.rates!=='object'||Array.isArray(b.rates)) return json({success:false,error:'ข้อมูลไม่ถูกต้อง'},400);
        const ids=new Set(classes.map(c=>String(c.id)));
        if(Object.entries(b.rates).some(([k,v])=>!ids.has(k)||!money(v))) return json({success:false,error:'อัตราคลาสไม่ถูกต้อง'},400);
        if(b.pay_type==='class'&&Number(b.salary)!==0||b.pay_type==='salary'&&Object.keys(b.rates).length) return json({success:false,error:'รูปแบบค่าตอบแทนไม่ตรงกับอัตรา'},400);
        const r=await supabase.request('gym_coach_compensation',{method:'POST',body:JSON.stringify({coach_id:id,effective_date:d,pay_type:b.pay_type,salary:b.salary,rates:b.rates})});
        if(!r.ok) return json({success:false,error:r.status===409?'มีอัตราสำหรับวันที่นี้แล้ว กรุณาเลือกวันที่เริ่มใหม่':'บันทึกไม่สำเร็จ'},r.status===409?409:502);
        return json({success:true});
      }
      if (request.method === "POST" && requestUrl.searchParams.get("mode") === "coach-access") {
        return await handleCoachAccess(request, json, isOwner);
      }
      if (requestUrl.searchParams.get("mode") === "coach-attendance") {
        if (!isOwner && !isCoach) return json({success:false,error:"ไม่มีสิทธิ์"},401);
        return await handleCoachAttendance(request,json,isOwner,authenticatedCoach);
      }

if (!isCoach && !isOwner) {
  return json(
    {
      success: false,
      error: "ไม่มีสิทธิ์ใช้งาน"
    },
    401
  );
}
      
if (request.method === "POST") {
  if (!isOwner) {
    return json({
      success: false,
      error: "Owner only"
    }, 403);
  }

  
const url = new URL(request.url);

if (url.searchParams.get("mode") !== "finance") {
  return json({ success: false, error: "Unknown mode" }, 404);
}

const body = await request.json();

if (body?.action === "edit_opening_balance") {
  const valid = v => typeof v === "string" && /^\d{1,12}(\.\d{1,2})?$/.test(v);
  if (![body.cash,body.bank,body.old_cash,body.old_bank].every(valid) || !Number.isSafeInteger(body.revision) || body.revision < 0 || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 1000) return json({success:false,error:"ข้อมูลยอดเงินหรือเหตุผลไม่ถูกต้อง"},400);
  const r=await supabase.request("rpc/finance_edit_opening_balance",{method:"POST",body:JSON.stringify({p_cash:body.cash,p_bank:body.bank,p_old_cash:body.old_cash,p_old_bank:body.old_bank,p_revision:body.revision,p_reason:body.reason.trim()})});
  if(!r.ok){const e=await r.json().catch(()=>({}));return json({success:false,error:e.code==='P0001'?e.message:'แก้ไขยอดยกมาไม่สำเร็จ'},400);}
  return json({success:true});
}

if (body?.action === "set_opening_balance") {
  const valid = v => typeof v === "string" && /^\d{1,12}(\.\d{1,2})?$/.test(v);
  if (!valid(body.cash) || !valid(body.bank)) return json({success:false,error:"กรุณาระบุยอดเงินไม่ติดลบและทศนิยมไม่เกิน 2 ตำแหน่ง"},400);
  const r = await supabase.request("finance_opening_balance", {method:"POST",body:JSON.stringify({id:1,cash:body.cash,bank:body.bank})});
  if (!r.ok) return json({success:false,error:r.status===409?"กำหนดยอดยกมาแล้ว กรุณาโหลดข้อมูลใหม่":"บันทึกยอดยกมาไม่สำเร็จ"},r.status===409?409:500);
  return json({success:true});
}

if (["edit_entry", "cancel_entry"].includes(body?.action)) {
  const id = Number(body.entry_id);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof body.expected_updated_at !== "string" || !body.data || typeof body.data !== "object") return json({success:false,error:"ข้อมูลไม่ถูกต้อง"},400);
  const r = await supabase.request("rpc/finance_manage_entry", {method:"POST",body:JSON.stringify({p_id:id,p_action:body.action === "edit_entry" ? "edit" : "cancel",p_expected_updated_at:body.expected_updated_at,p_data:body.data})});
  if (!r.ok) { const err=await r.json().catch(()=>({})); return json({success:false,error:err.code === "P0001" ? err.message : "จัดการรายการไม่สำเร็จ กรุณาตรวจสอบฐานข้อมูล"},400); }
  return json({success:true});
}

// Owner-only: record actual cash/bank movement through the database RPC.
if (body?.action === "record_payment") {
  const entryId = Number(body.entry_id);
  const installmentId = body.installment_id == null || body.installment_id === ""
    ? null : Number(body.installment_id);
  const paymentAmount = Number(body.amount);
  const paymentDate = body.payment_date;
  const paymentMethod = body.payment_method;

  const validDate = typeof paymentDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(paymentDate) &&
    !Number.isNaN(Date.parse(`${paymentDate}T00:00:00Z`)) &&
    new Date(`${paymentDate}T00:00:00Z`).toISOString().slice(0, 10) === paymentDate;

  if (!Number.isSafeInteger(entryId) || entryId <= 0 ||
      (installmentId !== null && (!Number.isSafeInteger(installmentId) || installmentId <= 0)) ||
      !Number.isFinite(paymentAmount) || paymentAmount <= 0 ||
      !Number.isSafeInteger(Math.round(paymentAmount * 100)) ||
      Math.abs(paymentAmount * 100 - Math.round(paymentAmount * 100)) > 0.000001 ||
      !validDate || !["cash", "transfer"].includes(paymentMethod) ||
      (body.reference_number != null && typeof body.reference_number !== "string") ||
      (body.notes != null && typeof body.notes !== "string") ||
      (body.slip_path != null && typeof body.slip_path !== "string") ||
      String(body.reference_number || "").length > 200 ||
      String(body.notes || "").length > 2000 ||
      String(body.slip_path || "").length > 500) {
    return json({ success: false, error: "ข้อมูลการชำระเงินไม่ถูกต้อง" }, 400);
  }

  const paymentResponse = await supabase.request("rpc/finance_record_payment", {
    method: "POST",
    body: JSON.stringify({
      p_entry_id: entryId,
      p_installment_id: installmentId,
      p_amount: paymentAmount,
      p_payment_date: paymentDate,
      p_payment_method: paymentMethod,
      p_reference_number: body.reference_number?.trim() || null,
      p_slip_path: body.slip_path?.trim() || null,
      p_notes: body.notes?.trim() || null
    })
  });

  if (!paymentResponse.ok) {
    const details = await paymentResponse.text();
    console.error("Finance payment RPC failed:", details);
    return json({ success: false, error: "บันทึกชำระเงินไม่สำเร็จ กรุณาตรวจสอบยอดคงค้างและข้อมูลรายการ" }, 400);
  }

  return json({ success: true, message: "บันทึกการชำระเงินจริงสำเร็จ" });
}

const { entry_type, category_id, description, counterparty_name,
  total_amount, entry_date, due_date, notes } = body;

if (!["income", "expense"].includes(entry_type)) {
  return json({ success: false, error: "ประเภทรายการไม่ถูกต้อง" }, 400);
}


const amount = Number(total_amount);
const categoryId = Number(category_id);

function isValidDate(value) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value;
}

if (
  !Number.isFinite(amount) ||
  amount <= 0 ||
  !Number.isSafeInteger(Math.round(amount * 100)) ||
  Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001 ||
  !Number.isSafeInteger(categoryId) ||
  categoryId <= 0 ||
  typeof description !== "string" ||
  !description.trim() ||
  description.length > 500 ||
  !isValidDate(entry_date) ||
  (due_date != null && due_date !== "" && !isValidDate(due_date))
) {
  return json({
    success: false,
    error: "ข้อมูลรายการไม่ถูกต้อง"
  }, 400);
}


const categoryResponse = await supabase.request(
  `finance_categories?id=eq.${categoryId}&type=eq.${entry_type}&is_active=eq.true&select=id`
);

if (!categoryResponse.ok) {
  return json({ success: false, error: "ตรวจสอบหมวดหมู่ไม่สำเร็จ" }, 500);
}

const categories = await categoryResponse.json();

if (categories.length !== 1) {
  return json({ success: false, error: "หมวดหมู่ไม่ถูกต้อง" }, 400);
}

const response = await supabase.request("finance_entries", {
  method: "POST",
  headers: { Prefer: "return=representation" },
  body: JSON.stringify({
    entry_type,
    category_id: categoryId,
    description: description.trim(),
    counterparty_name: counterparty_name || null,
    total_amount: amount,
    entry_date,
    due_date: due_date || null,
    notes: notes || null,
    status: "open"
  })
});

if (!response.ok) {
  console.error("Finance insert failed:", await response.text());
  return json({ success: false, error: "บันทึกรายการไม่สำเร็จ" }, 500);
}

const rows = await response.json();

return json({ success: true, entry: rows[0] }, 201);

}

const url = new URL(request.url);

if (url.searchParams.get("mode") === "yearly-report") {
  if (!isOwner) return json({ success: false, error: "Owner only" }, 403);
  const year = Number(url.searchParams.get("year"));
  if (!Number.isSafeInteger(year) || year < 2020 || year > 2100) {
    return json({ success: false, error: "Invalid year" }, 400);
  }
  const start = `${year}-01-01T00:00:00+07:00`;
  const end = `${year + 1}-01-01T00:00:00+07:00`;
  const monthRows = Array.from({ length: 12 }, (_, index) => ({
    month: `${year}-${String(index + 1).padStart(2, "0")}`,
    memberIncome: 0, newMembers: 0, renewals: 0
  }));
  // Paginate so that a growing membership history is not silently truncated.
  async function allRows(path) {
    const rows = [];
    for (let offset = 0; offset < 100000; offset += 500) {
      const response = await supabase.request(`${path}&limit=500&offset=${offset}`);
      if (!response.ok) {
        console.error("Yearly report query failed:", await response.text());
        throw new Error("โหลดข้อมูลรายงานย้อนหลังไม่สำเร็จ");
      }
      const batch = await response.json();
      rows.push(...batch);
      if (batch.length < 500) return rows;
    }
    throw new Error("ข้อมูลรายงานมากเกินขีดจำกัด กรุณาติดต่อผู้ดูแลระบบ");
  }
  let attendanceCounts = null;
  try {
    const liveStart = `${year}-01-01`;
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const rows = liveStart > today ? [] : await allRows(`attendance?select=id,member_id,session_id,class_sessions!inner(session_date,status)&class_sessions.session_date=gte.${liveStart}&class_sessions.session_date=lt.${year+1}-01-01&class_sessions.session_date=lte.${today}&class_sessions.status=neq.cancelled&order=id.asc`);
    const counts = new Map(), seen = new Set();
    for (const r of rows) {
      if (r.member_id == null || r.session_id == null) continue;
      const key = `${r.member_id}:${r.session_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const id = String(r.member_id);
      counts.set(id,(counts.get(id)||0)+1);
    }
    attendanceCounts = Object.fromEntries(counts);
  } catch (e) { console.error('Member attendance report failed',e); }
  const [registrations, renewals] = await Promise.all([
    allRows(`member_registration?select=id,payment_amount,approved_at&registration_status=eq.approved&approved_at=gte.${encodeURIComponent(start)}&approved_at=lt.${encodeURIComponent(end)}&order=approved_at.asc,id.asc`),
    allRows(`membership_transactions?select=id,amount,approved_at&transaction_type=eq.renewal&payment_status=eq.paid&approved_at=gte.${encodeURIComponent(start)}&approved_at=lt.${encodeURIComponent(end)}&order=approved_at.asc,id.asc`)
  ]);
  const bangkokMonth = value => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit"
    }).formatToParts(date);
    const partsByType = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${partsByType.year}-${partsByType.month}`;
  };
  for (const item of registrations) {
    const month = bangkokMonth(item.approved_at);
    const row = monthRows.find(row => row.month === month);
    if (!row) continue;
    row.newMembers += 1; // Approved registrations, not a historical active-member snapshot.
    row.memberIncome += Number(item.payment_amount || 0);
  }
  for (const item of renewals) {
    const month = bangkokMonth(item.approved_at);
    const row = monthRows.find(row => row.month === month);
    if (!row) continue;
    row.renewals += 1;
    row.memberIncome += Number(item.amount || 0);
  }
  return json({ success: true, year, months: monthRows, attendanceCounts,
    note: "Member income is grouped by approval date in Bangkok; November 2026 is a trial month." });
}

if (url.searchParams.get("mode") === "finance") {
  if (!isOwner) {
    return json({ error: "Owner only" }, 403);
  }

  const tables = [
    "finance_categories",
    "finance_entries",
    "finance_installments",
    "finance_payments",
    "finance_opening_balance"
  ];

  async function financeRows(path) {
    const rows = [];
    for (let offset=0; offset<100000; offset+=500) {
      const response=await supabase.request(`${path}&order=id.asc&limit=500&offset=${offset}`);
      if (!response.ok) throw new Error("โหลดข้อมูลบัญชีไม่สำเร็จ");
      const batch=await response.json();
      if (!Array.isArray(batch)) throw new Error("ข้อมูลบัญชีไม่ถูกต้อง");
      rows.push(...batch);
      if(batch.length<500) return rows;
    }
    throw new Error("ข้อมูลบัญชีเกินขีดจำกัด");
  }
  const results = await Promise.all(tables.map(table=>financeRows(`${table}?select=*`)));
  let balanceMemberPayments=null;
  try {
    const [registrations, renewals]=await Promise.all([
      financeRows("member_registration?select=id,member_id,nickname,first_name,last_name,membership_plan,payment_amount,payment_method,approved_at&registration_status=eq.approved"),
      financeRows("membership_transactions?select=id,member_id,membership_plan,amount,payment_method,approved_at,members(nickname,full_name)&transaction_type=eq.renewal&payment_status=eq.paid")
    ]);
    balanceMemberPayments=[...registrations.map(r=>({id:`registration-${r.id}`,memberId:r.member_id,name:r.nickname||[r.first_name,r.last_name].filter(Boolean).join(" "),plan:r.membership_plan,amount:r.payment_amount,method:r.payment_method,date:r.approved_at})),...renewals.map(r=>({id:`renewal-${r.id}`,memberId:r.member_id,name:r.members?.nickname||r.members?.full_name||"",plan:r.membership_plan,amount:r.amount,method:r.payment_method,date:r.approved_at}))];
  } catch(e) { console.error("Balance membership history unavailable",e); }

  return json({
    success: true,
    categories: results[0],
    entries: results[1],
    installments: results[2],
    payments: results[3],
    openingBalance: results[4][0] || null,
    balanceMemberPayments
  });
}
if (url.searchParams.get("mode") === "auth") {
  return json({
    success: true,
    role: isOwner ? "owner" : "coach"
  });
}
      const today = getBangkokDateString();

    const [
  membersResponse,
  sessionsResponse,
  attendanceResponse,
  beltLevelsResponse,
  currentBeltsResponse,
  beltHistoryResponse
] = await Promise.all([
 supabase.request(
  "members?select=id,display_name,nickname,full_name,member_status,member_group,membership_plan,membership_start_date,membership_expiry_date,total_sessions,remaining_sessions,is_guest,created_at"
),

  supabase.request(
  `class_sessions?select=id,start_time,end_time,class_id,status,classes(id,name)&session_date=eq.${today}&status=eq.open`
),

  supabase.request(
    "attendance?select=id,session_id,member_id"
  ),

  supabase.request(
    "belt_levels" +
      "?active=eq.true" +
      "&select=id,code,name_th,rank_order,color_hex" +
      "&order=rank_order.asc"
  ),
supabase.request(
  "member_current_belts" +
    "?select=member_id,belt_level_id,belt_code,belt_name,color_hex,stripe_count,awarded_date"
),

supabase.request(
  "member_belt_history" +
    "?select=id,member_id,belt_level_id,stripe_count,awarded_date,awarded_by,note,belt_levels(id,code,name_th,color_hex)" +
    "&order=awarded_date.desc,id.desc"
)
]);

      if (!membersResponse.ok) {
        const errorText = await membersResponse.text();

        return json(
          {
            success: false,
            error: errorText
          },
          500
        );
      }

      if (!sessionsResponse.ok) {
        const errorText = await sessionsResponse.text();

        return json(
          {
            success: false,
            error: errorText
          },
          500
        );
      }

      if (!attendanceResponse.ok) {
        const errorText = await attendanceResponse.text();

        return json(
          {
            success: false,
            error: errorText
          },
          500
        );
      }
if (!beltLevelsResponse.ok) {
  const errorText =
    await beltLevelsResponse.text();

  return json(
    {
      success: false,
      error: "โหลดระดับสายไม่สำเร็จ",
      details: errorText
    },
    500
  );
}
      const members = await membersResponse.json();
      const sessions = await sessionsResponse.json();
      const attendance = await attendanceResponse.json();
      const beltLevels = await beltLevelsResponse.json();
      if (!currentBeltsResponse.ok) {
  const errorText =
    await currentBeltsResponse.text();

  return json(
    {
      success: false,
      error:
        "โหลดข้อมูลสายปัจจุบันของสมาชิกไม่สำเร็จ",
      details: errorText
    },
    500
  );
}

const currentBelts =
  await currentBeltsResponse.json();
  if (!beltHistoryResponse.ok) {
  const details =
    await beltHistoryResponse.text();

  return json(
    {
      success: false,
      error:
        "โหลดประวัติระดับสายไม่สำเร็จ",
      details
    },
    500
  );
}

const beltHistory =
  await beltHistoryResponse.json();

const beltByMemberId = new Map(
  currentBelts.map((belt) => [
    Number(belt.member_id),
    belt
  ])
);

const membersWithBelts =
  members.map((member) => ({
    ...member,
    current_belt:
      beltByMemberId.get(Number(member.id)) ||
      null
  }));
      let pendingRegistrations = [];
let approvedRegistrations = [];
let rejectedRegistrations = [];

if (isOwner) {
  const registrationResponse = await supabase.request(
    "member_registration" +
      "?select=" +
      [
        "id",
        "created_at",
        "line_user_id",
        "line_display_name",
        "line_picture_url",
        "first_name",
        "last_name",
        "nickname",
        "phone",
        "email",
        "birth_date",
        "gender",
        "medical_conditions",
        "allergies",
        "emergency_contact_name",
        "emergency_contact_relationship",
        "emergency_contact_phone",
        "membership_plan",
        "payment_method",
        "payment_status",
        "registration_status",
        "private_request_status","private_request_note","private_quote_amount","private_quote_sessions","private_quote_start","private_quote_end","private_quote_terms","private_quote_sent_at",
        "slip_url",
        "payment_amount",
        "member_id",
        "approved_at",
        "approved_by",
        "coach_note",
        "rejected_at",
        "rejected_by",
        "rejection_reason"
      ].join(",") +
      "&registration_status=in.(pending,approved,rejected)" +
      "&order=created_at.desc"
  );

  if (!registrationResponse.ok) {
    const errorText =
      await registrationResponse.text();

    return json(
      {
        success: false,
        error:
          "โหลดคำขอสมัครสมาชิกไม่สำเร็จ",
        details: errorText
      },
      500
    );
  }

  const registrationRows =
  await registrationResponse.json();

const registrationsWithSlips =
  await Promise.all(
    registrationRows.map(async (registration) => {
      let slipSignedUrl = null;

      if (registration.slip_url) {
        slipSignedUrl =
          await supabase.createSignedUrl(
            "payment-slips",
            registration.slip_url,
            3600
          );
      }

      return {
        ...registration,
        slip_signed_url: slipSignedUrl
      };
    })
  );
  pendingRegistrations = registrationsWithSlips.filter(r => r.registration_status === "pending");
  approvedRegistrations = registrationsWithSlips.filter(r => r.registration_status === "approved").sort((a,b) => (Date.parse(b.approved_at || b.created_at) || 0) - (Date.parse(a.approved_at || a.created_at) || 0));
  rejectedRegistrations = registrationsWithSlips.filter(r => r.registration_status === "rejected").sort((a,b) => (Date.parse(b.rejected_at || b.created_at) || 0) - (Date.parse(a.rejected_at || a.created_at) || 0));
}

      let activeMembers = 0;
      let expiringSoon = 0;
      let expiredMembers = 0;

      for (const member of members) {
        if (
          member.is_guest ||
          !member.membership_expiry_date
        ) {
          continue;
        }

        const daysRemaining = calculateDaysRemaining(
          member.membership_expiry_date,
          today
        );

        if (daysRemaining < 0) {
          expiredMembers += 1;
        } else {
          activeMembers += 1;

          if (daysRemaining <= 7) {
            expiringSoon += 1;
          }
        }
      }

      const expiringMembers = members
        .filter((member) => {
          if (
            member.is_guest ||
            !member.membership_expiry_date
          ) {
            return false;
          }

          const daysLeft = calculateDaysRemaining(
            member.membership_expiry_date,
            today
          );

          return daysLeft >= 0 && daysLeft <= 7;
        })
        .map((member) => ({
          id: member.id,
          name: member.nickname?.trim() || member.full_name?.trim() || "ไม่ระบุชื่อ",
          expiry_date: member.membership_expiry_date,
          daysLeft: calculateDaysRemaining(
            member.membership_expiry_date,
            today
          )
        }));

      const todayNewMemberCount = members.filter((member) => {
        if (member.is_guest || !member.created_at) {
          return false;
        }

        return member.created_at.slice(0, 10) === today;
      }).length;

      const todaySessionIds = new Set(
        sessions.map((session) => Number(session.id))
      );

      const todayAttendance = attendance.filter((record) =>
        todaySessionIds.has(Number(record.session_id))
      );

      const classes = sessions.map((session) => {
        const attendanceCount = todayAttendance.filter(
          (record) =>
            Number(record.session_id) === Number(session.id)
        ).length;

        return {
          id: session.id,
          name:
            session.classes?.name ||
            `คลาส ${session.class_id || ""}`.trim(),
          startTime: session.start_time,
          endTime: session.end_time,
          attendanceCount
        };
      });
let pendingRenewals = [];
let renewalTestRequests = [];
let renewalTestError = false;
if (isOwner && process.env.VERCEL_ENV === "preview") {
  try {
    const r = await supabase.request("gym_renewal_request_test?select=*&order=created_at.desc&limit=100");
    if (!r.ok) throw Error("test requests unavailable");
    renewalTestRequests = await r.json();
    const qr=await supabase.request("gym_private_request_quote_test?select=*");
    if(!qr.ok) throw Error("test quotes unavailable");
    const quotes=await qr.json();
    renewalTestRequests=renewalTestRequests.map(r=>({...r,private_quote:quotes.find(q=>String(q.request_id)===String(r.id))||null}));
  } catch(e) { renewalTestError = true; }
}

if (isOwner) {
  const renewalResponse = await supabase.request(
    "membership_transactions" +
      "?transaction_type=eq.renewal" +
      "&payment_status=eq.pending" +
      "&select=" +
      [
        "id",
        "member_id",
        "line_user_id",
        "transaction_type",
        "membership_plan",
        "amount",
        "payment_method",
        "payment_status",
        "slip_url",
        "requested_at",
        "members(id,display_name,nickname,full_name,member_group)"
      ].join(",") +
      "&order=requested_at.asc"
  );

  if (!renewalResponse.ok) {
    const details =
      await renewalResponse.text();

    return json(
      {
        success: false,
        error:
          "โหลดคำขอต่ออายุสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

 const renewalRows =
  await renewalResponse.json();

pendingRenewals =
  await Promise.all(
    renewalRows.map(async (renewal) => {
      let slipSignedUrl = null;

      if (renewal.slip_url) {
        slipSignedUrl =
          await supabase.createSignedUrl(
            "payment-slips",
            renewal.slip_url,
            3600
          );
      }

      return {
        ...renewal,
        slip_signed_url: slipSignedUrl
      };
    })
  );
}
// ==============================
// Dashboard การเงิน
// รวมสมัครสมาชิกใหม่ + ต่ออายุ
// ==============================

let finance = {
  todayRevenue: 0,
  monthRevenue: 0,
  todayCash: 0,
  todayTransfer: 0
};
let recentPayments = [];
let paymentHistory = [];

if (isOwner) {
  const [
    renewalFinanceResponse,
    registrationFinanceResponse
  ] = await Promise.all([
    // รายรับจากการต่ออายุ
    supabase.request(
  "membership_transactions" +
    "?payment_status=eq.paid&transaction_type=eq.renewal" +
    "&select=id,member_id,amount,payment_method,approved_at,membership_plan,slip_url,members(display_name,nickname,full_name)"
),
    // รายรับจากการสมัครสมาชิกใหม่
   supabase.request(
  "member_registration" +
  "?registration_status=eq.approved" +
  "&select=id,member_id,payment_amount,payment_method,approved_at,membership_plan,slip_url,line_display_name,nickname,first_name,last_name"
)
  ]);

  if (!renewalFinanceResponse.ok) {
    const details =
      await renewalFinanceResponse.text();

    return json(
      {
        success: false,
        error:
          "โหลดข้อมูลการเงินจากการต่ออายุไม่สำเร็จ",
        details
      },
      500
    );
  }

  if (!registrationFinanceResponse.ok) {
    const details =
      await registrationFinanceResponse.text();

    return json(
      {
        success: false,
        error:
          "โหลดข้อมูลการเงินจากการสมัครสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const renewalTransactions =
    await renewalFinanceResponse.json();

  const registrationTransactions =
    await registrationFinanceResponse.json();

  // รวมข้อมูลให้อยู่ในรูปแบบเดียวกัน
const allTransactions = [
  ...renewalTransactions.map((item) => ({
    id: `renewal-${item.id}`,
    type: "renewal",
    memberId:
  item.member_id == null ? null : Number(item.member_id),
    memberName:
      item.members?.nickname?.trim() || item.members?.full_name?.trim() ||
      "สมาชิก",
    membershipPlan:
      item.membership_plan || "-",
    amount:
      Number(item.amount || 0),
    paymentMethod:
      item.payment_method || "",
    approvedAt:
      item.approved_at || null,
    slipPath: item.slip_url || null
  })),

  ...registrationTransactions.map((item) => ({
    id: `registration-${item.id}`,
    type: "registration",
    memberId:
    item.member_id == null ? null : Number(item.member_id),
    memberName:
      item.nickname?.trim() ||
      [item.first_name, item.last_name]
        .filter(Boolean)
        .join(" ") ||
      "สมาชิก",
    membershipPlan:
      item.membership_plan || "-",
    amount:
      Number(item.payment_amount || 0),
    paymentMethod:
      item.payment_method || "",
    approvedAt:
      item.approved_at || null,
    slipPath: item.slip_url || null
  }))
];

  // Signed links are generated only for owner-authorized payment history.
  // Never return raw storage paths to the browser.
  const transactionsWithSlips = await Promise.all(allTransactions.map(async (item) => {
    let slipSignedUrl = null;
    if (item.slipPath) {
      try {
        slipSignedUrl = await supabase.createSignedUrl("payment-slips", item.slipPath, 3600);
      } catch (error) {
        console.error("Could not sign payment slip", item.id, error);
      }
    }
    const { slipPath, ...safeItem } = item;
    return { ...safeItem, slipSignedUrl, hasSlip: Boolean(item.slipPath) };
  }));

  const currentMonth =
    today.slice(0, 7);

  finance = transactionsWithSlips.reduce(
    (summary, transaction) => {
      if (
        !transaction.amount ||
        !transaction.approvedAt
      ) {
        return summary;
      }

      const approvedDate =
        new Intl.DateTimeFormat(
          "en-CA",
          {
            timeZone: "Asia/Bangkok",
            year: "numeric",
            month: "2-digit",
            day: "2-digit"
          }
        ).format(
          new Date(
            transaction.approvedAt
          )
        );

      const approvedMonth =
        approvedDate.slice(0, 7);

      // รายรับเดือนนี้
      if (
        approvedMonth === currentMonth
      ) {
        summary.monthRevenue +=
          transaction.amount;
      }

      // รายรับวันนี้
      if (approvedDate === today) {
        summary.todayRevenue +=
          transaction.amount;

        if (
          transaction.paymentMethod ===
          "cash"
        ) {
          summary.todayCash +=
            transaction.amount;
        }

        if (
          transaction.paymentMethod ===
          "transfer"
        ) {
          summary.todayTransfer +=
            transaction.amount;
        }
      }

      return summary;
    },
    {
      todayRevenue: 0,
      monthRevenue: 0,
      todayCash: 0,
      todayTransfer: 0
    }
  );
 recentPayments =
transactionsWithSlips
 .filter(
 (transaction) =>
 transaction.approvedAt
 ).sort(
(a, b) =>
 new Date(b.approvedAt) -
 new Date(a.approvedAt)
 )
.slice(0, 10);
paymentHistory =
  transactionsWithSlips
    .filter(
      (transaction) =>
        transaction.approvedAt &&
        transaction.memberId
    )
    .sort(
      (a, b) =>
        new Date(b.approvedAt) -
        new Date(a.approvedAt)
    );
}
   
return json({
        success: true,
        today,
        members: membersWithBelts.filter(
  (member) => !member.is_guest
),

        totalMembers: members.filter(
          (member) => !member.is_guest
        ).length,
        activeMembers,
        expiringSoon,
        expiredMembers,
        expiringMembers,

        todayClassCount: sessions.length,
        todayAttendanceCount: todayAttendance.length,
        todayNewMemberCount,
        todayExpiringCount: expiringMembers.length,
        pendingRegistrationCount:
         pendingRegistrations.length,

       pendingRegistrations,
       approvedRegistrations,
       rejectedRegistrations,
       approvedRegistrationCount: approvedRegistrations.length,
       rejectedRegistrationCount: rejectedRegistrations.length,
       pendingRenewalCount:
  pendingRenewals.length,

pendingRenewals,
renewalTestRequests,
renewalTestError,

finance,

recentPayments,

paymentHistory,

beltLevels,

beltHistory,

classes
      });
    } catch (error) {
      console.error("Admin dashboard error:", error);

      return json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : "เกิดข้อผิดพลาด"
        },
        500
      );
    }
  }
};
