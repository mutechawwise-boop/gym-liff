import { supabase as renewalTestSupabase } from "./lib/supabase.js";
const renewalTestJson=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
const renewalPaymentTest = {async fetch(request, body){
 try {
 if(process.env.VERCEL_ENV!=='preview') return renewalTestJson({error:'Preview only'},403);
 if(request.method!=='POST')return renewalTestJson({error:'POST only'},405);
 const b=body;
 if(typeof b.idToken!=='string'||!process.env.LINE_CHANNEL_ID)return renewalTestJson({error:'LINE login required'},401);
 const v=await fetch('https://api.line.me/oauth2/v2.1/verify',{method:'POST',body:new URLSearchParams({id_token:b.idToken,client_id:process.env.LINE_CHANNEL_ID})});
 const profile=await v.json(); if(!v.ok||!profile.sub)return renewalTestJson({error:'LINE verification failed'},401);
 const get=async path=>{const r=await renewalTestSupabase.request(path);if(!r.ok)throw Error('Database lookup failed');return r.json();};
 const members=await get('members?line_user_id=eq.'+encodeURIComponent(profile.sub)+'&select=id');
 if(members.length!==1)return renewalTestJson({error:'Member not found'},404);
 const transactions=await get(`membership_transactions?member_id=eq.${members[0].id}&transaction_type=eq.renewal&payment_status=eq.pending&select=id`);
 const ids=transactions.map(t=>String(t.id)).filter(x=>/^\d+$/.test(x));
 const quotes=ids.length?await get(`gym_renewal_quote_test?transaction_id=in.(${ids.join(',')})&select=*`):[];
 const requests=await get(`gym_renewal_request_test?member_id=eq.${members[0].id}&select=id,membership_plan`);
 const privateIds=requests.map(x=>String(x.id)).filter(x=>/^\d+$/.test(x));
 const privateQuotes=privateIds.length?await get(`gym_private_request_quote_test?request_id=in.(${privateIds.join(',')})&notified_at=not.is.null&select=*`):[];
 for(const q of privateQuotes) quotes.push({...q,source:'private',package_type:requests.find(r=>String(r.id)===String(q.request_id)).membership_plan,updated_at:q.created_at});
 if(b.action==='list'){
 const oldSlips=ids.length?await get(`gym_renewal_slip_test?transaction_id=in.(${ids.join(',')})&select=transaction_id,review_status,review_reason`):[];
 const privateSlips=privateIds.length?await get(`gym_private_slip_test?request_id=in.(${privateIds.join(',')})&select=request_id,review_status,review_reason`):[];
 return renewalTestJson({quotes:quotes.map(q=>{const row=q.source==='private'?privateSlips.find(s=>String(s.request_id)===String(q.request_id)):oldSlips.find(s=>String(s.transaction_id)===String(q.transaction_id));return {...q,submitted:!!row,review_status:row?.review_status||null,review_reason:row?.review_reason||null};})});
 }
 if(b.action!=='submit')return renewalTestJson({error:'Invalid action'},400);
 const q=quotes.find(x=>b.source==='private'?x.source==='private'&&String(x.request_id)===String(b.request_id):x.source!=='private'&&String(x.transaction_id)===String(b.transaction_id));
 if(!q||q.updated_at!==b.quote_updated_at)return renewalTestJson({error:'Quote changed; reload'},409);
 const slip=b.slip_data;
 if(typeof slip!=='string'||slip.length>1400000||!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(slip))return renewalTestJson({error:'JPEG/PNG only, max 1 MB'},400);
 const table=q.source==='private'?'gym_private_slip_test':'gym_renewal_slip_test',key=q.source==='private'?'request_id':'transaction_id',id=q[key];
 const existing=await get(`${table}?${key}=eq.${id}&select=review_status,submitted_at,amount`);
 if(existing.length){const old=existing[0];if(old.review_status!=='rejected')return renewalTestJson({error:'Already submitted'},409);
 if(Number(old.amount)!==Number(q.amount))return renewalTestJson({error:'Quote changed'},409);
 const r=await renewalTestSupabase.request(`${table}?${key}=eq.${id}&review_status=eq.rejected&submitted_at=eq.${encodeURIComponent(old.submitted_at)}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({slip_data:slip,submitted_at:new Date().toISOString(),review_status:'pending',review_reason:null,reviewed_at:null})});
 if(!r.ok)return renewalTestJson({error:'Save failed'},502);if(!(await r.json()).length)return renewalTestJson({error:'Reload required'},409);return renewalTestJson({success:true});}
 if(q.source==='private'){
 const r=await renewalTestSupabase.request('gym_private_slip_test',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({request_id:q.request_id,amount:q.amount,slip_data:slip})});
 if(r.status===409)return renewalTestJson({error:'Already submitted'},409);
 if(!r.ok)return renewalTestJson({error:'Save failed'},502);
 return renewalTestJson({success:true});
 }
 const r=await renewalTestSupabase.request('gym_renewal_slip_test',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({transaction_id:q.transaction_id,quote_updated_at:q.updated_at,amount:q.amount,slip_data:slip})});
 if(r.status===409)return renewalTestJson({error:'Already submitted'},409);
 if(!r.ok)return renewalTestJson({error:'Save failed'},502);
 return renewalTestJson({success:true});
 }catch(e){return renewalTestJson({error:'Request failed'},500);}
}};

const MEMBERSHIP_PRICES = {
  thai: {
    drop_in: 500,
    class_pass_4: 1500,
    class_pass_8: 2000,
    class_pass_12: 2500,
    adult_monthly: 2900,
    kids_monthly: 2900
  },

  foreigner: {
    drop_in: 500,
    class_pass_12: 3000,
    adult_monthly: 3500,
    kids_monthly: 3500
  }
};

import { activeCoach } from "./lib/coach-auth.js";
// Shared atomic check-in. Authentication is performed by the caller before this RPC.
async function callAtomicCheckin(supabaseUrl, secretKey, params) {
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/gym_checkin_atomic`, {
    method: "POST",
    headers: {
      apikey: secretKey,
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(params)
  });
  if (!response.ok) {
    const details = await response.text();
    const error = new Error("Atomic check-in failed");
    error.details = details;
    error.status = /not active|not started|expired|no access|no remaining|not open today/i.test(details) ? 403 : 500;
    throw error;
  }
  return response.json();
}

// Notify only after a newly committed, session-based teacher check-in.
async function notifyTeacherCheckin(supabaseUrl, secretKey, memberId, result) {
  if (result.alreadyCheckedIn !== false || result.sessionBased !== true) return "skipped";
  try {
    const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    if (!token) return "not_configured";
    const response = await fetch(`${supabaseUrl}/rest/v1/members?id=eq.${memberId}&select=line_user_id`, {
      headers: {apikey: secretKey, Authorization: `Bearer ${secretKey}`}, signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) return "failed";
    const rows = await response.json();
    const recipient = rows.length === 1 ? rows[0].line_user_id : null;
    if (!recipient) return "no_line";
    const remaining = Number(result.remainingSessions);
    if (!Number.isInteger(remaining) || remaining < 0) return "failed";
    const total = Number(result.totalSessions);
    const balance = Number.isInteger(total) && total > 0 ? `${remaining}/${total}` : String(remaining);
    const plan = result.membershipPlan === "private_session" ? "Private รายครั้ง" : result.membershipPlan === "drop_in" ? "Drop-in" : "Class Pass";
    const message = `GAMBIT JIUJITSU\nเช็กชื่อเข้าเรียนสำเร็จ\nแพ็กเกจ: ${plan}\nใช้สิทธิ์ 1 ครั้ง\nคงเหลือ ${balance} ครั้ง`;
    const push = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST", headers: {Authorization: `Bearer ${token}`, "Content-Type": "application/json"},
      body: JSON.stringify({to: recipient, messages: [{type: "text", text: message}]}), signal: AbortSignal.timeout(5000)
    });
    return push.ok ? "sent" : "failed";
  } catch { return "failed"; }
}

async function handleTeacherCheckin(request, body) {
  const json = (data, status = 200) => new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
  const adminKey = request.headers.get("x-admin-key");
  const isOwner = Boolean(process.env.OWNER_KEY) && adminKey === process.env.OWNER_KEY;
  let coach;
  try { coach = isOwner ? null : await activeCoach(request); }
  catch { return json({error:"ตรวจสอบสิทธิ์ Coach ไม่สำเร็จ"},500); }
  if (!isOwner && !coach) return json({error:"ไม่มีสิทธิ์เช็กชื่อแทนนักเรียน"},401);

  const sessionId = Number(body.sessionId);
  const memberId = Number(body.memberId);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0 ||
      !Number.isSafeInteger(memberId) || memberId <= 0) {
    return json({ error: "ข้อมูลคลาสหรือสมาชิกไม่ถูกต้อง" }, 400);
  }
  const supabaseUrl = process.env.SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !secretKey) return json({ error: "ตั้งค่า Supabase ไม่ครบ" }, 500);

  try {
    const result = await callAtomicCheckin(supabaseUrl, secretKey, {
      p_session_id: sessionId,
      p_member_id: memberId,
      p_checkin_method: "teacher",
      // Verified LINE identity is recorded for individual Coach auditability.
      // Existing RPC parameter and check-in rules are unchanged.
      p_checked_in_by: isOwner ? "owner" : `coach:${coach.id}`
    });
    const lineNotification = await notifyTeacherCheckin(supabaseUrl, secretKey, memberId, result);
    return json({
      success: true,
      lineNotification,
      alreadyCheckedIn: result.alreadyCheckedIn,
      message: result.alreadyCheckedIn ? "นักเรียนเช็กชื่อคลาสนี้แล้ว" : "ครูเช็กชื่อให้เรียบร้อยแล้ว",
      attendance: {
        id: result.attendanceId,
        session_id: sessionId,
        member_id: memberId,
        checked_in_at: result.checkedInAt,
        checkin_method: result.checkinMethod || "teacher",
        checked_in_by: isOwner ? "owner" : `coach:${coach.id}`
      },
      checkinCount: result.checkinCount,
      remainingSessions: result.remainingSessions
    });
  } catch (error) {
    return json({ error: "ครูเช็กชื่อไม่สำเร็จ", details: error.details || error.message }, error.status || 500);
  }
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

    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    try {
      const body = await request.json();
      if (body?.mode === "renewal_payment_test") return renewalPaymentTest.fetch(request, body);
      if (body?.mode === "coach_booking_list") {
        const owner = Boolean(process.env.OWNER_KEY) && request.headers.get("x-admin-key") === process.env.OWNER_KEY;
        if (!owner && !await activeCoach(request)) return json({error:"ไม่มีสิทธิ์"},401);
        const sid = Number(body.sessionId);
        if (!Number.isSafeInteger(sid) || sid <= 0) return json({error:"รหัสคลาสไม่ถูกต้อง"},400);
        const url = process.env.SUPABASE_URL, secret = process.env.SUPABASE_SECRET_KEY;
        if (!url || !secret) return json({error:"ตั้งค่า Supabase ไม่ครบ"},500);
        const headers = {apikey:secret, Authorization:`Bearer ${secret}`};
        const rows = [];
        for (let offset=0;;offset+=500) {
          const r = await fetch(`${url}/rest/v1/gym_class_bookings?session_id=eq.${sid}&status=eq.booked&select=member_id&order=id.asc&limit=500&offset=${offset}`,{headers});
          if (!r.ok) return json({error:"โหลดรายชื่อผู้จองไม่สำเร็จ"},502);
          const page=await r.json(); rows.push(...page);
          if (page.length<500) break;
        }
        return json({success:true,bookings:rows});
      }
      if (body && body.mode === "teacher_checkin") {
        return handleTeacherCheckin(request, body);
      }

const idToken = body.idToken;

const mode = String(
  body.mode || "checkin"
).trim();
const requestedSessionId =
  Number(body.sessionId);
      if (!idToken) {
        return json({ error: "ไม่พบ LINE ID token" }, 400);
      }

      const supabaseUrl = process.env.SUPABASE_URL;
      const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;
      const lineChannelId = process.env.LINE_CHANNEL_ID;

      if (!supabaseUrl || !supabaseSecretKey || !lineChannelId) {
        return json(
          { error: "ตั้งค่า Environment Variables ไม่ครบ" },
          500
        );
      }

      // ตรวจสอบตัวตนกับ LINE
      const verifyBody = new URLSearchParams({
        id_token: idToken,
        client_id: lineChannelId
      });

      const verifyResponse = await fetch(
        "https://api.line.me/oauth2/v2.1/verify",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: verifyBody
        }
      );

      const lineProfile = await verifyResponse.json();

      if (!verifyResponse.ok || !lineProfile.sub) {
        return json(
          {
            error: "ยืนยันตัวตนกับ LINE ไม่สำเร็จ",
            details: lineProfile
          },
          401
        );
      }

      const lineUserId = lineProfile.sub;
      const displayName = lineProfile.name || "สมาชิก";
      const now = new Date().toISOString();

      function getThailandDateKey(dateValue) {
        const date = new Date(dateValue);

        const thailandTime = new Date(
          date.getTime() + 7 * 60 * 60 * 1000
        );

        return thailandTime.toISOString().slice(0, 10);
      }

      const commonHeaders = {
        apikey: supabaseSecretKey,
        Authorization: `Bearer ${supabaseSecretKey}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      };

      const todayThailand = getThailandDateKey(now);
      // Booking is independent of attendance and never deducts entitlements.
      if (['booking_list','booking_add','booking_cancel'].includes(mode)) {
        const db = async (path, options={}) => {
          const r = await fetch(`${supabaseUrl}/rest/v1/${path}`, {...options, headers:{...commonHeaders,...options.headers}});
          if (!r.ok) { console.error('booking database error',r.status); throw new Error('booking database error'); }
          return r.status===204 ? null : await r.json();
        };
        const members = await db(`members?line_user_id=eq.${encodeURIComponent(lineUserId)}&select=id,member_status,membership_plan,membership_start_date,membership_expiry_date,remaining_sessions&limit=2`);
        if(members.length!==1) return json({error:'ไม่พบสมาชิกหรือข้อมูลสมาชิกซ้ำ'},403);
        const m=members[0];
        const own=`member_id=eq.${m.id}`;
        const sid=Number(body.sessionId);
        if(mode!=='booking_list' && (!Number.isSafeInteger(sid)||sid<=0)) return json({error:'คลาสไม่ถูกต้อง'},400);
        if(mode==='booking_cancel') {
          await db(`gym_class_bookings?${own}&session_id=eq.${sid}&status=eq.booked`,{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({status:'cancelled',cancelled_at:now})});
          return json({success:true});
        }
        const branches=await db('gym_branches?active=eq.true&select=id,name&order=id');
        const access=await db(`member_classes?${own}&status=eq.active&select=class_id`);
        const ids=access.map(x=>Number(x.class_id)).filter(Number.isSafeInteger);
        const bids=branches.map(x=>Number(x.id)).filter(Number.isSafeInteger);
        const bookings=await db(`gym_class_bookings?${own}&status=eq.booked&select=session_id`);
        const booked=new Set(bookings.map(x=>String(x.session_id)));
        const eligible=m.member_status==='active' && m.membership_start_date && m.membership_expiry_date && (!(/^(class_pass|drop_in|private_session)/.test(m.membership_plan||'')) || Number(m.remaining_sessions)>0);
        const sessions=ids.length&&bids.length ? await db(`class_sessions?session_date=eq.${todayThailand}&status=eq.open&class_id=in.(${ids.join(',')})&branch_id=in.(${bids.join(',')})&select=id,branch_id,display_name,session_date,start_time,end_time,classes(name)&order=start_time.asc`) : [];
        const clock=new Date(Date.now()+7*3600000).toISOString().slice(11,19);
        const canBook=x=>Boolean(eligible && x.session_date>=m.membership_start_date && x.session_date<=m.membership_expiry_date && String(x.start_time).slice(0,8)>clock && !/private/i.test((x.display_name||'')+' '+(x.classes?.name||'')));
        if(mode==='booking_list') return json({success:true,branches,sessions:sessions.filter(x=>canBook(x)||booked.has(String(x.id))).map(x=>({...x,booked:booked.has(String(x.id)),canBook:canBook(x)}))});
        const session=sessions.find(x=>Number(x.id)===sid);
        if(!session||!canBook(session)) return json({error:'ไม่สามารถจองคลาสนี้ได้'},403);
        if(!booked.has(String(sid))) await db('gym_class_bookings?on_conflict=session_id,member_id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({session_id:sid,member_id:m.id,status:'booked',booked_at:now,cancelled_at:null})});
        return json({success:true});
      }

// =====================================
// PROFILE MODE
// โหลดข้อมูลสมาชิกโดยไม่ต้องมีคลาสเปิด
// =====================================

if (mode === "profile") {
  const profileMemberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
      `&select=id,line_user_id,display_name,nickname,member_status,member_group,membership_plan,membership_start_date,membership_expiry_date,total_sessions,remaining_sessions,checkin_count` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!profileMemberResponse.ok) {
    const details =
      await profileMemberResponse.text();

    return json(
      {
        success: false,
        error: "อ่านข้อมูลสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const profileMembers =
    await profileMemberResponse.json();


  // ==============================
  // มี MEMBER แล้ว
  // ==============================

if (profileMembers.length > 0) {
  const member = profileMembers[0];

  // ==============================
  // อ่านระดับสายปัจจุบัน
  // ==============================

  const beltResponse = await fetch(
    `${supabaseUrl}/rest/v1/member_current_belts` +
      `?member_id=eq.${member.id}` +
      `&select=` +
      `member_id,` +
      `belt_level_id,` +
      `belt_code,` +
      `belt_name,` +
      `color_hex,` +
      `awarded_date,` +
      `stripe_count` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!beltResponse.ok) {
    const details =
      await beltResponse.text();

    return json(
      {
        success: false,
        error:
          "อ่านข้อมูลระดับสายไม่สำเร็จ",
        details
      },
      500
    );
  }

  const beltRows =
    await beltResponse.json();

  const currentBelt =
    beltRows[0] || null;

    return json({
      success: true,
      state: "member",

      lineProfile: {
        displayName,
        pictureUrl:
          lineProfile.picture || null
      },

      member: {
        id: member.id,

        memberCode:
          `GJ-${String(member.id).padStart(
            4,
            "0"
          )}`,

        displayName:
          member.display_name ||
          displayName,

        nickname:
          member.nickname || null,

        memberStatus:
          member.member_status,

        memberGroup:
            member.member_group,

          membershipPlan:
          member.membership_plan,

        membershipStartDate:
          member.membership_start_date,

        membershipExpiryDate:
          member.membership_expiry_date,

        totalSessions:
          member.total_sessions,

        remainingSessions:
          member.remaining_sessions,

        checkinCount:
          Number(
            member.checkin_count || 0
          ),

belt: currentBelt
  ? {
      levelId:
        currentBelt.belt_level_id,

      code:
        currentBelt.belt_code,

      name:
        currentBelt.belt_name,

      color:
        currentBelt.color_hex,

      stripeCount:
        Number(
          currentBelt.stripe_count || 0
        ),

      awardedDate:
        currentBelt.awarded_date
    }
  : null
      }
    });
  }


  // ==============================
  // ยังไม่มี MEMBER
  // ตรวจคำขอสมัครที่ยัง pending
  // ==============================

  const registrationResponse =
    await fetch(
      `${supabaseUrl}/rest/v1/member_registration` +
        `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
        `&registration_status=eq.pending` +
        `&select=id,registration_status,created_at,membership_plan` +
        `&order=created_at.desc` +
        `&limit=1`,
      {
        headers: commonHeaders
      }
    );

  if (!registrationResponse.ok) {
    const details =
      await registrationResponse.text();

    return json(
      {
        success: false,
        error:
          "ตรวจสอบคำขอสมัครสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const registrations =
    await registrationResponse.json();


  // ==============================
  // สมัครแล้ว แต่รอ Owner อนุมัติ
  // ==============================

  if (registrations.length > 0) {
    return json({
      success: true,
      state: "pending",

      lineProfile: {
        displayName,
        pictureUrl:
          lineProfile.picture || null
      },

      registration:
        registrations[0]
    });
  }


  // ==============================
  // ยังไม่เคยสมัคร
  // ==============================

  return json({
    success: true,
    state: "not_registered",

    lineProfile: {
      displayName,
      pictureUrl:
        lineProfile.picture || null
    }
  });
}
// =====================================
// HISTORY MODE
// โหลดประวัติการเข้าเรียนของสมาชิก
// =====================================

if (mode === "history") {
  const memberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
      `&select=id,display_name,nickname` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!memberResponse.ok) {
    const details = await memberResponse.text();

    return json(
      {
        error: "อ่านข้อมูลสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const members = await memberResponse.json();

  if (members.length === 0) {
    return json(
      {
        error: "ยังไม่พบข้อมูลสมาชิก"
      },
      404
    );
  }

  const member = members[0];

  const attendanceResponse = await fetch(
    `${supabaseUrl}/rest/v1/attendance` +
      `?member_id=eq.${member.id}` +
      `&select=` +
  `id,` +
  `session_id,` +
  `checked_in_at,` +
  `checkin_method,` +
  `note,` +
  `class_sessions(` +
    `id,` +
    `session_date,` +
    `start_time,` +
    `end_time,` +
    `class_id,` +
    `classes(` +
      `id,` +
      `name` +
    `)` +
  `)` +
      `&order=checked_in_at.desc` +
      `&limit=50`,
    {
      headers: commonHeaders
    }
  );

  if (!attendanceResponse.ok) {
    const details = await attendanceResponse.text();

    return json(
      {
        error: "โหลดประวัติการเข้าเรียนไม่สำเร็จ",
        details
      },
      500
    );
  }

  const attendance = await attendanceResponse.json();

  return json({
    success: true,
    mode: "history",
    member: {
      id: member.id,
      displayName:
        member.display_name ||
        member.nickname ||
        displayName
    },
    history: attendance
  });
}
// =====================================
// PAYMENT HISTORY MODE
// โหลดประวัติการชำระเงินของสมาชิก
// =====================================

if (mode === "payment_history") {
  // หาสมาชิกจาก LINE ที่ Login อยู่
  const memberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
      `&select=id,display_name,nickname` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!memberResponse.ok) {
    const details =
      await memberResponse.text();

    return json(
      {
        error: "อ่านข้อมูลสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const members =
    await memberResponse.json();

  if (!members.length) {
    return json(
      {
        error: "ไม่พบข้อมูลสมาชิก"
      },
      404
    );
  }

  const member = members[0];

  // อ่านประวัติการชำระเงิน
  const paymentResponse = await fetch(
    `${supabaseUrl}/rest/v1/membership_transactions` +
      `?member_id=eq.${member.id}` +
      `&select=` +
        `id,` +
        `transaction_type,` +
        `membership_plan,` +
        `amount,` +
        `payment_method,` +
        `payment_status,` +
        `requested_at,` +
        `approved_at,` +
        `note` +
      `&order=requested_at.desc`,
    {
      headers: commonHeaders
    }
  );

  if (!paymentResponse.ok) {
    const details =
      await paymentResponse.text();

    return json(
      {
        error:
          "โหลดประวัติการชำระเงินไม่สำเร็จ",
        details
      },
      500
    );
  }

  const payments =
    await paymentResponse.json();

  return json({
    success: true,
    mode: "payment_history",

    member: {
      id: member.id,
      displayName:
        member.display_name ||
        member.nickname ||
        displayName
    },

    payments
  });
}
// =====================================
// RENEW MODE
// ส่งคำขอต่ออายุสมาชิก
// =====================================

if (mode === "private_live_payment") {
  const id=String(body.id||''); if(!/^[1-9]\d{0,17}$/.test(id))return json({error:'Invalid ID'},400);
  const mr=await renewalTestSupabase.request('members?line_user_id=eq.'+encodeURIComponent(lineUserId)+'&select=id');
  if(!mr.ok)return json({error:'Member lookup failed'},502);const ms=await mr.json();if(ms.length!==1)return json({error:'Member not found'},404);
  const path='gym_private_requests?id=eq.'+id+'&member_id=eq.'+ms[0].id+'&status=eq.pending&quote_sent_at=not.is.null';
  const qr=await renewalTestSupabase.request(path+'&select=id,membership_plan,quote_amount,quote_start,quote_end,quote_sessions,quote_method,quote_terms,payment_submitted_at,payment_rejection_reason');
  if(!qr.ok)return json({error:'Quote lookup failed'},502);const q=(await qr.json())[0];if(!q)return json({error:'ไม่พบยอดชำระ'},404);
  if(body.action==='get')return json({quote:q});
  if(body.action!=='submit'||q.payment_submitted_at)return json({error:'ส่งรายการแล้วหรือคำสั่งไม่ถูกต้อง'},409);
  const slip=body.slip_data||null;
  if((q.quote_method==='transfer'&&!slip)||(slip&&(typeof slip!=='string'||slip.length>1400000||!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(slip))))return json({error:'กรุณาแนบ JPEG/PNG ไม่เกิน 1 MB'},400);
  const saved=await renewalTestSupabase.request(path+'&payment_submitted_at=is.null',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({payment_slip:slip,payment_rejection_reason:null,payment_submitted_at:new Date().toISOString()})});
  if(!saved.ok)return json({error:'บันทึกไม่สำเร็จ'},502);if(!(await saved.json()).length)return json({error:'ส่งรายการแล้ว'},409);return json({success:true});
}
if (mode === "private_request") {
  const plan=body.membershipPlan,note=body.note||'';
  if(!['private_monthly','private_session'].includes(plan)||typeof note!=='string'||note.length>1000)return json({error:'ข้อมูลไม่ถูกต้อง'},400);
  const r=await renewalTestSupabase.request(`members?line_user_id=eq.${encodeURIComponent(lineUserId)}&select=id,display_name,nickname`);
  if(!r.ok)return json({error:'อ่านสมาชิกไม่สำเร็จ'},502);
  const rows=await r.json();if(rows.length!==1)return json({error:'ไม่พบสมาชิกหรือบัญชีซ้ำ'},404);
  const m=rows[0];const result=await renewalTestSupabase.request('gym_private_requests',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({member_id:m.id,member_name:m.display_name||m.nickname||'สมาชิก',membership_plan:plan,note})});
  if(result.status===409)return json({error:'มีคำขอ Private ที่ยังรอดำเนินการอยู่'},409);
  if(!result.ok)return json({error:'บันทึกคำขอไม่สำเร็จ'},502);
  return json({success:true});
}
if (mode === "renew_request_test") {
  if (process.env.VERCEL_ENV !== "preview") return json({error:"Preview only"},403);
  const plan = String(body.membershipPlan || "");
  const note = body.note;
  if (typeof note !== "string" || note.length > 1000) return json({error:"หมายเหตุไม่เกิน 1000 ตัวอักษร"},400);
  const privatePlan = ["private_monthly","private_session"].includes(plan);
  const mr = await renewalTestSupabase.request(`members?line_user_id=eq.${encodeURIComponent(lineUserId)}&select=id,display_name,nickname`);
  if (!mr.ok) return json({error:"อ่านสมาชิกไม่สำเร็จ"},502);
  const ms = await mr.json();
  if (ms.length !== 1) return json({error:"ไม่พบสมาชิกหรือบัญชีซ้ำ"},404);
  let amount = null;
  if (!privatePlan) {
    const rr = await renewalTestSupabase.request(`member_registration?line_user_id=eq.${encodeURIComponent(lineUserId)}&registration_status=eq.approved&select=nationality&order=created_at.desc&limit=1`);
    if (!rr.ok) return json({error:"อ่านราคาไม่สำเร็จ"},502);
    const rows = await rr.json();
    const prices = MEMBERSHIP_PRICES[rows[0]?.nationality];
    if (!prices || !Object.prototype.hasOwnProperty.call(prices,plan)) return json({error:"แพ็กเกจไม่ถูกต้อง"},400);
    amount = prices[plan];
    const method=body.paymentMethod, slip=body.slip_data;
    if(!['cash','transfer'].includes(method)|| (method==='transfer'&&!slip))return json({error:'กรุณาเลือกวิธีชำระเงินและแนบสลิปเมื่อโอน'},400);
    if(slip!=null && (typeof slip!=='string'||slip.length>1400000||!/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(slip)))return json({error:'JPEG/PNG ไม่เกิน 1 MB'},400);
    const saved=await renewalTestSupabase.request('rpc/gym_submit_regular_renewal_test',{method:'POST',body:JSON.stringify({p_member_id:ms[0].id,p_name:ms[0].display_name||ms[0].nickname||'สมาชิก',p_plan:plan,p_note:note,p_amount:amount,p_method:method,p_slip:slip||null})});
    if(saved.status===409)return json({error:'มีคำขอทดสอบแพ็กเกจนี้แล้ว'},409);
    if(!saved.ok)return json({error:'บันทึกการชำระเงินทดสอบไม่สำเร็จ'},502);
    return json({success:true});
  }
  const r = await renewalTestSupabase.request("gym_renewal_request_test",{method:"POST",headers:{Prefer:"return=minimal"},body:JSON.stringify({member_id:ms[0].id,member_name:ms[0].display_name || ms[0].nickname || "สมาชิก",membership_plan:plan,note,amount})});
  if (r.status === 409) return json({error:"มีคำขอทดสอบแพ็กเกจนี้แล้ว"},409);
  if (!r.ok) {console.error("renew_request_test",r.status,await r.text());return json({error:"บันทึกคำขอทดสอบไม่สำเร็จ"},502);}
  return json({success:true});
}
if (mode === "renew_prices") {
  const r = await fetch(`${supabaseUrl}/rest/v1/member_registration?line_user_id=eq.${encodeURIComponent(lineUserId)}&registration_status=eq.approved&select=nationality&order=created_at.desc&limit=1`, {headers: commonHeaders});
  if (!r.ok) return json({error:"โหลดราคาไม่สำเร็จ"},502);
  const rows = await r.json();
  const nationality = rows[0]?.nationality;
  if (!Object.prototype.hasOwnProperty.call(MEMBERSHIP_PRICES,nationality)) return json({error:"ไม่พบข้อมูลสัญชาติ กรุณาติดต่อยิม"},400);
  return json({success:true,prices:MEMBERSHIP_PRICES[nationality]});
}

if (mode === "renew") {
  const membershipPlan =
    String(body.membershipPlan || "").trim();

  const paymentMethod =
    String(body.paymentMethod || "").trim();

const slipBase64 =
  String(body.slipBase64 || "").trim();

const slipMimeType =
  String(body.slipMimeType || "").trim();

const slipFileName =
  String(body.slipFileName || "").trim();

  if (!membershipPlan) {
    return json(
      { error: "กรุณาเลือกแพ็กเกจ" },
      400
    );
  }

  if (
    paymentMethod !== "cash" &&
    paymentMethod !== "transfer"
  ) {
    return json(
      { error: "กรุณาเลือกวิธีชำระเงิน" },
      400
    );
  }

const allowedPlans = [
  "drop_in",
  "adult_monthly",
  "kids_monthly",
  "class_pass_4",
  "class_pass_8",
  "class_pass_12"
];

  if (!allowedPlans.includes(membershipPlan)) {
    return json(
      { error: "แพ็กเกจไม่ถูกต้อง" },
      400
    );
  }

  // หาสมาชิกจาก LINE ที่ Login อยู่
  const memberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
      `&select=id,line_user_id,display_name` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!memberResponse.ok) {
    const details =
      await memberResponse.text();

    return json(
      {
        error: "อ่านข้อมูลสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const members =
    await memberResponse.json();

  if (members.length === 0) {
    return json(
      { error: "ไม่พบข้อมูลสมาชิก" },
      404
    );
  }

  const member = members[0];
  const registrationResponse = await fetch(
  `${supabaseUrl}/rest/v1/member_registration` +
    `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
    `&registration_status=eq.approved` +
    `&select=nationality` +
    `&order=created_at.desc` +
    `&limit=1`,
  {
    headers: commonHeaders
  }
);

if (!registrationResponse.ok) {
  const details =
    await registrationResponse.text();

  return json(
    {
      error: "อ่านข้อมูลสัญชาติสมาชิกไม่สำเร็จ",
      details
    },
    500
  );
}

const registrations =
  await registrationResponse.json();

const nationality =
  String(
    registrations[0]?.nationality || ""
  ).trim();

if (
  nationality !== "thai" &&
  nationality !== "foreigner"
) {
  return json(
    {
      error:
        "ไม่พบข้อมูลสัญชาติของสมาชิก กรุณาติดต่อยิม"
    },
    400
  );
}



const nationalityPrices =
  MEMBERSHIP_PRICES[nationality];

if (
  !Object.prototype.hasOwnProperty.call(
    nationalityPrices,
    membershipPlan
  )
) {
  return json(
    {
      error:
        "แพ็กเกจนี้ไม่สามารถใช้กับสัญชาติของสมาชิกได้"
    },
    400
  );
}

const paymentAmount =
  nationalityPrices[membershipPlan];

  // กันการกดส่งคำขอซ้ำ
  const pendingResponse = await fetch(
    `${supabaseUrl}/rest/v1/membership_transactions` +
      `?member_id=eq.${member.id}` +
      `&transaction_type=eq.renewal` +
      `&payment_status=eq.pending` +
      `&select=id` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!pendingResponse.ok) {
    const details =
      await pendingResponse.text();

    return json(
      {
        error: "ตรวจสอบคำขอต่ออายุไม่สำเร็จ",
        details
      },
      500
    );
  }

  const pendingTransactions =
    await pendingResponse.json();

  if (pendingTransactions.length > 0) {
    return json(
      {
        error:
          "คุณมีคำขอต่ออายุที่กำลังรอตรวจสอบอยู่แล้ว"
      },
      409
    );
  }
let slipPath = null;

if (paymentMethod === "transfer") {
  if (!slipBase64 || !slipMimeType) {
    return json(
      {
        error: "กรุณาแนบหลักฐานการโอน"
      },
      400
    );
  }

  const allowedMimeTypes = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  if (!allowedMimeTypes.includes(slipMimeType)) {
    return json(
      {
        error:
          "รองรับเฉพาะไฟล์ JPG, PNG หรือ WEBP"
      },
      400
    );
  }

  const base64Data =
    slipBase64.includes(",")
      ? slipBase64.split(",").pop()
      : slipBase64;

  const binaryString =
    atob(base64Data);

  const bytes =
    new Uint8Array(binaryString.length);

  for (
    let index = 0;
    index < binaryString.length;
    index += 1
  ) {
    bytes[index] =
      binaryString.charCodeAt(index);
  }

  if (bytes.byteLength > 5 * 1024 * 1024) {
    return json(
      {
        error: "ไฟล์สลิปมีขนาดเกิน 5 MB"
      },
      400
    );
  }

  const extensionMap = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp"
  };

  const extension =
    extensionMap[slipMimeType];

  const safeUserId =
    lineUserId.replace(
      /[^a-zA-Z0-9_-]/g,
      "_"
    );

  const storageFileName =
    `${safeUserId}/renewal-${Date.now()}.${extension}`;

  const uploadResponse = await fetch(
    `${supabaseUrl}/storage/v1/object/payment-slips/` +
      encodeURIComponent(storageFileName)
        .replace(/%2F/g, "/"),
    {
      method: "POST",
      headers: {
        apikey: supabaseSecretKey,
        Authorization:
          `Bearer ${supabaseSecretKey}`,
        "Content-Type": slipMimeType,
        "x-upsert": "false"
      },
      body: bytes
    }
  );

  if (!uploadResponse.ok) {
    const details =
      await uploadResponse.text();

    return json(
      {
        error:
          "อัปโหลดหลักฐานการโอนไม่สำเร็จ",
        details
      },
      500
    );
  }

  slipPath = storageFileName;
}
  // สร้างคำขอต่ออายุ
  const transactionResponse = await fetch(
    `${supabaseUrl}/rest/v1/membership_transactions`,
    {
      method: "POST",
      headers: {
        ...commonHeaders,
        Prefer: "return=representation"
      },
   body: JSON.stringify({
  member_id: member.id,
  line_user_id: lineUserId,
  transaction_type: "renewal",
  note: String(body.note || "").slice(0,1000),
  membership_plan: membershipPlan,
  amount: paymentAmount,
  payment_method: paymentMethod,
  payment_status: "pending",
  slip_url:
    paymentMethod === "transfer"
      ? slipPath
      : null
})
    }
  );

  if (!transactionResponse.ok) {
    const details =
      await transactionResponse.text();

    return json(
      {
        error: "ส่งคำขอต่ออายุไม่สำเร็จ",
        details
      },
      500
    );
  }

  const transactions =
    await transactionResponse.json();

  return json({
    success: true,
    mode: "renew",
    message:
      "ส่งคำขอต่ออายุเรียบร้อยแล้ว",
    transaction: transactions[0]
  });
}
    // =====================================
// SESSIONS MODE
// โหลดคลาสวันนี้ที่สมาชิกมีสิทธิ์
// =====================================

if (mode === "sessions") {

  // หาสมาชิกจาก LINE
  const memberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
      `&select=id,member_status,membership_start_date,membership_expiry_date` +
      `&limit=1`,
    {
      headers: commonHeaders
    }
  );

  if (!memberResponse.ok) {
    const details =
      await memberResponse.text();

    return json(
      {
        error:
          "อ่านข้อมูลสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }

  const members =
    await memberResponse.json();

  if (!members.length) {
    return json(
      {
        error:
          "ยังไม่พบข้อมูลสมาชิก"
      },
      404
    );
  }

  const member =
    members[0];

  if (member.member_status !== "active") {
    return json(
      {
        error:
          "สมาชิกยังไม่พร้อมใช้งาน"
      },
      403
    );
  }

  if (
    member.membership_start_date &&
    todayThailand <
      member.membership_start_date
  ) {
    return json(
      {
        error:
          "สิทธิ์สมาชิกยังไม่เริ่มใช้งาน"
      },
      403
    );
  }

  if (
    member.membership_expiry_date &&
    todayThailand >
      member.membership_expiry_date
  ) {
    return json(
      {
        error:
          "สมาชิกหมดอายุแล้ว"
      },
      403
    );
  }


  // อ่านคลาสที่สมาชิกมีสิทธิ์
  const accessResponse = await fetch(
    `${supabaseUrl}/rest/v1/member_classes` +
      `?member_id=eq.${member.id}` +
      `&status=eq.active` +
      `&select=class_id`,
    {
      headers: commonHeaders
    }
  );

  if (!accessResponse.ok) {
    const details =
      await accessResponse.text();

    return json(
      {
        error:
          "อ่านสิทธิ์คลาสไม่สำเร็จ",
        details
      },
      500
    );
  }

  const classAccess =
    await accessResponse.json();

  const classIds =
    [
      ...new Set(
        classAccess
          .map(
            (item) =>
              Number(item.class_id)
          )
          .filter(
            (id) =>
              Number.isInteger(id) &&
              id > 0
          )
      )
    ];

  if (!classIds.length) {
    return json({
      success: true,
      mode: "sessions",
      date: todayThailand,
      sessions: []
    });
  }


  // ดึงเฉพาะคลาสวันนี้
  // ที่เปิดอยู่และสมาชิกมีสิทธิ์
  const sessionsResponse = await fetch(
    `${supabaseUrl}/rest/v1/class_sessions` +
      `?session_date=eq.${todayThailand}` +
      `&status=eq.open` +
      `&class_id=in.(${classIds.join(",")})` +
      `&select=id,class_id,session_date,start_time,end_time,classes(id,name)` +
      `&order=start_time.asc`,
    {
      headers: commonHeaders
    }
  );

  if (!sessionsResponse.ok) {
    const details =
      await sessionsResponse.text();

    return json(
      {
        error:
          "โหลดคลาสวันนี้ไม่สำเร็จ",
        details
      },
      500
    );
  }

  const sessions =
    await sessionsResponse.json();

  return json({
    success: true,
    mode: "sessions",
    date: todayThailand,
    sessions
  });
}
// =====================================
// CHECK-IN MODE
// ต้องระบุคลาสที่จะเช็กชื่อ
// =====================================

if (
  !Number.isInteger(requestedSessionId) ||
  requestedSessionId <= 0
) {
  return json(
    {
      error: "กรุณาเลือกคลาสที่จะเช็กชื่อ"
    },
    400
  );
}

const sessionResponse = await fetch(
  `${supabaseUrl}/rest/v1/class_sessions` +
    `?id=eq.${requestedSessionId}` +
    `&session_date=eq.${todayThailand}` +
    `&status=eq.open` +
    `&select=id,class_id,session_date,start_time,end_time` +
    `&limit=1`,
  {
    headers: commonHeaders
  }
);

      if (!sessionResponse.ok) {
        const details = await sessionResponse.text();

        return json(
          {
            error: "ไม่สามารถอ่านข้อมูลคลาสวันนี้",
            details
          },
          500
        );
      }

      const sessions = await sessionResponse.json();

    if (sessions.length === 0) {
  return json(
    {
      error:
        "ไม่พบคลาสที่เลือก หรือคลาสนี้ไม่ได้เปิดอยู่วันนี้"
    },
    404
  );
}

const session =
  sessions[0];

const sessionId =
  session.id;

      // ค้นหาสมาชิกจาก LINE User ID
      const memberResponse = await fetch(
        `${supabaseUrl}/rest/v1/members` +
         `?line_user_id=eq.${encodeURIComponent(lineUserId)}` +
`&select=id,line_user_id,display_name,checkin_count,last_checkin,member_status,membership_plan,membership_start_date,membership_expiry_date,total_sessions,remaining_sessions` +
`&limit=1`,
        {
          headers: commonHeaders
        }
      );

      if (!memberResponse.ok) {
        const details = await memberResponse.text();

        return json(
          {
            error: "อ่านข้อมูลสมาชิกไม่สำเร็จ",
            details
          },
          500
        );
      }

      const members = await memberResponse.json();
      let currentMember;

      // สร้างสมาชิกใหม่ หากยังไม่มีในระบบ
      if (members.length === 0) {
  return json(
    {
      error: "ยังไม่พบข้อมูลสมาชิก",
      message:
  "กรุณาสมัครสมาชิกและรอการอนุมัติก่อนเช็กชื่อ"
    },
    403
  );
}

currentMember = members[0];

if (currentMember.member_status !== "active") {
  return json(
    {
      error: "สมาชิกยังไม่พร้อมใช้งาน",
      message:
  "กรุณาติดต่อยิมเพื่อตรวจสอบสถานะสมาชิก"
    },
    403
  );
}
if (
  currentMember.membership_start_date &&
  todayThailand <
    currentMember.membership_start_date
) {
  return json(
    {
      error: "สมาชิกยังไม่ถึงวันเริ่มใช้งาน",
      message:
        "สิทธิ์สมาชิกของคุณยังไม่เริ่มใช้งาน"
    },
    403
  );
}

if (
  currentMember.membership_expiry_date &&
  todayThailand >
    currentMember.membership_expiry_date
) {
  return json(
    {
      error: "สมาชิกหมดอายุแล้ว",
      message:
        "กรุณาต่ออายุสมาชิกก่อนเข้าเรียน"
    },
    403
  );
}
      // =====================================
// ตรวจสิทธิ์เข้าเรียนของสมาชิก
// =====================================

const classAccessResponse = await fetch(
  `${supabaseUrl}/rest/v1/member_classes` +
    `?member_id=eq.${currentMember.id}` +
    `&class_id=eq.${Number(session.class_id)}` +
    `&status=eq.active` +
    `&select=id` +
    `&limit=1`,
  {
    headers: commonHeaders
  }
);

if (!classAccessResponse.ok) {
  const details =
    await classAccessResponse.text();

  return json(
    {
      error:
        "ตรวจสอบสิทธิ์เข้าเรียนไม่สำเร็จ",
      details
    },
    500
  );
}

const classAccess =
  await classAccessResponse.json();

if (!classAccess.length) {
  return json(
    {
      error:
        "คุณไม่มีสิทธิ์เข้าเรียนคลาสนี้",
      message:
        "กรุณาเลือกคลาสที่อยู่ในสิทธิ์สมาชิกของคุณ"
    },
    403
  );
}
// Atomic RPC handles duplicate checks, membership rules and session deductions.
      let result;
      try {
        result = await callAtomicCheckin(supabaseUrl, supabaseSecretKey, {
          p_session_id: sessionId,
          p_member_id: currentMember.id,
          p_checkin_method: "student",
          p_checked_in_by: lineUserId
        });
      } catch (error) {
        return json({
          error: "เช็กชื่อไม่สำเร็จ",
          details: error.details || error.message
        }, error.status || 500);
      }

      const membershipPlan = String(currentMember.membership_plan || "");
      const isSessionBased = membershipPlan.startsWith("class_pass_") || membershipPlan === "drop_in" || membershipPlan === "private_session";
      return json({
        success: true,
        alreadyCheckedIn: result.alreadyCheckedIn,
        message: result.alreadyCheckedIn ? "คลาสนี้เช็กชื่อเรียบร้อยแล้ว" : "เช็กอินสำเร็จ",
        displayName: currentMember.display_name || displayName,
        checkinCount: result.checkinCount,
        checkedInAt: result.checkedInAt,
        checkinMethod: result.checkinMethod || "student",
        sessionId,
        memberId: currentMember.id,
        memberStatus: currentMember.member_status,
        membershipStartDate: currentMember.membership_start_date,
        membershipExpiryDate: currentMember.membership_expiry_date,
        membershipPlan: currentMember.membership_plan || null,
        totalSessions: isSessionBased ? currentMember.total_sessions : null,
        remainingSessions: isSessionBased ? result.remainingSessions : null
      });
    } catch (error) {
      return json(
        {
          error: "ระบบเกิดข้อผิดพลาด",
          details:
            error instanceof Error
              ? error.message
              : String(error)
        },
        500
      );
    }
  }
};
