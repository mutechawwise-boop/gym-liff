import {
  pushLineMessage,
  pushMemberCard
} from "./lib/line.js";

import { supabase } from "./lib/supabase.js";


function getBangkokDateString() {
  const parts =
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());

  const values =
    Object.fromEntries(
      parts.map((part) => [
        part.type,
        part.value
      ])
    );

  return `${values.year}-${values.month}-${values.day}`;
}


function calculateDaysRemaining(
  expiryDate,
  todayDate
) {
  const expiry =
    new Date(`${expiryDate}T00:00:00Z`);

  const today =
    new Date(`${todayDate}T00:00:00Z`);

  return Math.round(
    (expiry.getTime() - today.getTime()) /
      (1000 * 60 * 60 * 24)
  );
}


function getSessionCountFromPlan(
  membershipPlan
) {
  const plan =
    String(membershipPlan || "").trim();

  const match =
    plan.match(/^class_pass_(\d+)$/);

  if (!match) {
    return null;
  }

  const sessions =
    Number(match[1]);

  if (
    !Number.isInteger(sessions) ||
    sessions <= 0
  ) {
    return null;
  }

  return sessions;
}


async function updateMember(
  memberId,
  payload
) {
  const response =
    await supabase.request(
      `members?id=eq.${encodeURIComponent(
        memberId
      )}`,
      {
        method: "PATCH",
        headers: {
          Prefer: "return=representation"
        },
        body: JSON.stringify(payload)
      }
    );

  if (!response.ok) {
    const details =
      await response.text();

    throw new Error(
      `อัปเดตสมาชิกไม่สำเร็จ: ${details}`
    );
  }

  const rows =
    await response.json();

  return rows[0] || null;
}


async function updateTransaction(
  transactionId,
  payload
) {
  const response =
    await supabase.request(
      `membership_transactions?id=eq.${encodeURIComponent(
        transactionId
      )}`,
      {
        method: "PATCH",
        headers: {
          Prefer: "return=representation"
        },
        body: JSON.stringify(payload)
      }
    );

  if (!response.ok) {
    const details =
      await response.text();

    throw new Error(
      `อัปเดตรายการต่ออายุไม่สำเร็จ: ${details}`
    );
  }

  const rows =
    await response.json();

  return rows[0] || null;
}


async function updateNotificationDate(
  memberId,
  columnName
) {
  const response =
    await supabase.request(
      `members?id=eq.${encodeURIComponent(
        memberId
      )}`,
      {
        method: "PATCH",
        headers: {
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          [columnName]:
            new Date().toISOString()
        })
      }
    );

  if (!response.ok) {
    const errorText =
      await response.text();

    throw new Error(
      `อัปเดต ${columnName} ไม่สำเร็จ: ${errorText}`
    );
  }
}


/* =====================================
   ACTIVATE SCHEDULED RENEWALS
===================================== */

async function activateScheduledRenewals(
  today,
  results
) {
  const response =
    await supabase.request(
      "membership_transactions" +
        "?transaction_type=eq.renewal" +
        "&payment_status=eq.paid" +
        "&activated_at=is.null" +
        "&membership_start_date=not.is.null" +
        "&membership_expiry_date=not.is.null" +
        `&membership_start_date=lte.${today}` +
        "&select=*" +
        "&order=membership_start_date.asc,id.asc"
    );

  if (!response.ok) {
    const details =
      await response.text();

    throw new Error(
      `โหลดแพ็กที่รอเริ่มไม่สำเร็จ: ${details}`
    );
  }

  const renewals =
    await response.json();

  results.scheduledRenewals =
    renewals.length;

  for (const renewal of renewals) {
    try {
      const membershipPlan =
        String(
          renewal.membership_plan || ""
        ).trim();

      if (!membershipPlan) {
        throw new Error(
          "รายการต่ออายุไม่มี membership_plan"
        );
      }

      const isClassPass =
        membershipPlan.startsWith(
          "class_pass_"
        );

      let totalSessions = null;
      let remainingSessions = null;

      if (isClassPass) {
        const sessions =
          getSessionCountFromPlan(
            membershipPlan
          );

        if (!sessions) {
          throw new Error(
            "ไม่สามารถอ่านจำนวนครั้งจากแพ็กเกจ"
          );
        }

        totalSessions = sessions;
        remainingSessions = sessions;
      }

      const updatedMember =
        await updateMember(
          renewal.member_id,
          {
            member_status: "active",

            membership_plan:
              membershipPlan,

            membership_start_date:
              renewal.membership_start_date,

            membership_expiry_date:
              renewal.membership_expiry_date,

            total_sessions:
              isClassPass
                ? totalSessions
                : null,

            remaining_sessions:
              isClassPass
                ? remainingSessions
                : null,

            // เริ่มแพ็กใหม่
            // จึงเปิดรอบแจ้งเตือนใหม่ด้วย
            expiry_7_day_notified_at:
              null,

            expiry_1_day_notified_at:
              null,

            expiry_expired_notified_at:
              null
          }
        );

      // ต้องเปิดแพ็กสำเร็จก่อน
      // ถึงค่อยประทับ activated_at
      await updateTransaction(
        renewal.id,
        {
          activated_at:
            new Date().toISOString()
        }
      );

      results.activatedRenewals += 1;

      if (
        updatedMember &&
        renewal.line_user_id
      ) {
        try {
          await pushMemberCard(
            renewal.line_user_id,
            updatedMember,
            "✅ แพ็กสมาชิกใหม่เริ่มใช้งานแล้ว"
          );
        } catch (lineError) {
          results.errors.push({
            type: "activation_line",
            transactionId:
              renewal.id,
            memberId:
              renewal.member_id,
            error:
              lineError instanceof Error
                ? lineError.message
                : String(lineError)
          });
        }
      }

    } catch (renewalError) {
      results.errors.push({
        type: "activation",
        transactionId:
          renewal.id,
        memberId:
          renewal.member_id,
        error:
          renewalError instanceof Error
            ? renewalError.message
            : String(renewalError)
      });
    }
  }
}


/* =====================================
   CHECK CURRENT MEMBERSHIPS
===================================== */

async function db(path, method = "GET", body, prefer = "return=representation") {
  const r = await supabase.request(path, {method, headers:{Prefer:prefer}, ...(body === undefined ? {} : {body:JSON.stringify(body)})});
  if (!r.ok) throw new Error(`Database ${method} failed (${r.status})`);
  return r.status === 204 ? [] : await r.json();
}
const errText = e => String(e?.message || e).slice(0,500);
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
async function notify(member, type, column, days, finished, results, manual = false) {
  if (notifiedInCycle(member,column)) return;
  const key = [member.id, member.membership_plan, member.membership_start_date, member.membership_expiry_date, type].join(":");
  const filter = `membership_notification_logs?notification_key=eq.${encodeURIComponent(key)}`;
  const name = member.nickname || member.full_name || "สมาชิก";
  let language = "th";
  const registrations = await db(`member_registration?member_id=eq.${member.id}&select=preferred_language&order=id.desc&limit=1`).catch(()=>[]);
  if (registrations[0]?.preferred_language === "en") language = "en";
  const payload = {run_id:results.runId,member_id:member.id,member_nickname:name,membership_plan:member.membership_plan,expiry_date:member.membership_expiry_date,notification_type:type,notification_key:key,language,status:"pending",...(manual?{error_message:"รอตรวจสอบ: ไม่พบประวัติแจ้งหมดอายุรอบปัจจุบัน"}:{})};
  await db("membership_notification_logs?on_conflict=notification_key", "POST", payload, "resolution=ignore-duplicates,return=representation");
  const existing = (await db(filter))[0];
  if (!existing || existing.status !== "pending" || manual || existing.error_message) return;
  const claimed = await db(filter+"&status=eq.pending","PATCH",{status:"sending",run_id:results.runId,attempt_count:existing.attempt_count+1,updated_at:new Date().toISOString(),error_message:null});
  if (!claimed.length) return;
  if (!member.line_user_id) {
    await db(filter,"PATCH",{status:"failed",error_message:"Missing LINE user ID",updated_at:new Date().toISOString()});
    results.errors.push({memberId:member.id,error:"Missing LINE user ID"}); results.failedNotifications++; return;
  }
  const en = language === "en";
  const reason = type === "expired" ? (finished && days>0 ? (en?"Your package sessions have been used up.":"แพ็กเกจของคุณใช้ครบจำนวนครั้งแล้ว") : (en?"Your membership has expired.":"สมาชิกของคุณหมดอายุแล้ว")) : (en?`Your membership expires in ${days} day(s).`:`สมาชิกของคุณจะหมดอายุในอีก ${days} วัน`);
  try {
    await pushLineMessage(member.line_user_id, `🥋 GAMBIT JIUJITSU\n\n${en?"Hello":"สวัสดีคุณ"} ${name}\n${reason}\n${en?"Expiry date":"วันที่หมดอายุ"}: ${member.membership_expiry_date}\n\n${en?"You can renew through our membership system.":"สามารถต่ออายุสมาชิกผ่านระบบได้ครับ"}`);
  } catch(e) {
    await db(filter,"PATCH",{status:"failed",error_message:errText(e),updated_at:new Date().toISOString()});
    results.failedNotifications++; results.errors.push({memberId:member.id,error:errText(e)}); return;
  }
  // Keep sending state if persistence fails after LINE accepted; do not blindly retry.
  await db(filter,"PATCH",{status:"sent",sent_at:new Date().toISOString(),updated_at:new Date().toISOString()});
  results[type === "expired" ? "sentExpired" : type === "1_day" ? "sent1Day" : "sent7Days"]++;
  await db(`members?id=eq.${member.id}&membership_plan=eq.${encodeURIComponent(member.membership_plan)}&membership_start_date=${member.membership_start_date?"eq."+encodeURIComponent(member.membership_start_date):"is.null"}&membership_expiry_date=eq.${encodeURIComponent(member.membership_expiry_date)}`,"PATCH",{[column]:new Date().toISOString()});
}
async function checkCurrentMemberships(today, results) {
  const members = [];
  for(let offset=0;;offset+=500){
    const rows=await db(`members?select=id,full_name,nickname,line_user_id,member_status,membership_plan,membership_start_date,membership_expiry_date,total_sessions,remaining_sessions,expiry_7_day_notified_at,expiry_1_day_notified_at,expiry_expired_notified_at&order=id.asc&limit=500&offset=${offset}`);
    members.push(...rows); if(rows.length<500) break;
  }
  results.checked=members.length;
  for(const member of members){
    try {
      if(!member.membership_expiry_date){results.skipped++;continue;}
      const days=calculateDaysRemaining(member.membership_expiry_date,today);
      if(!Number.isFinite(days)) throw new Error("Invalid expiry date");
      const plan=String(member.membership_plan||"");
      // Only the current reminder is actionable; old early failures are historical.
      const cycle = [member.id, member.membership_plan, member.membership_start_date, member.membership_expiry_date].join(":");
      for (const [type, due] of [["7_day",7],["1_day",1]]) {
        if (days < due) await db(`membership_notification_logs?notification_key=eq.${encodeURIComponent(cycle+":"+type)}&status=in.(pending,failed)`, "PATCH", {status:"skipped",updated_at:new Date().toISOString()});
      }
      const finished=(plan.startsWith("class_pass_")||plan==="private_session") && member.remaining_sessions!=null && Number(member.remaining_sessions)<=0;
      if(days<=0||finished){
        if(member.member_status!=="inactive") await updateMember(member.id,{member_status:"inactive"});
        results.expiredMembers++;
        await notify(member,"expired","expiry_expired_notified_at",days,finished,results,days<0 || member.member_status==="inactive");
      }else{
        if(member.member_status!=="active") await updateMember(member.id,{member_status:"active"});
        if(days===1) await notify(member,"1_day","expiry_1_day_notified_at",days,false,results);
        else if(days===7) await notify(member,"7_day","expiry_7_day_notified_at",days,false,results);
        else results.skipped++;
      }
    }catch(e){results.errors.push({type:"membership_check",memberId:member.id,error:errText(e)});}
  }
}


export default {
  async fetch(request) {
    
    if (request.method !== "GET") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json" }
      });
    }

    const cronSecret = process.env.CRON_SECRET;
    const authorization = request.headers.get("authorization");

    if (!cronSecret || authorization !== `Bearer ${cronSecret}`) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" }
      });
    }
  
    const json =
      (data, status = 200) =>
        new Response(
          JSON.stringify(data),
          {
            status,
            headers: {
              "Content-Type":
                "application/json; charset=utf-8",

              "Cache-Control":
                "no-store"
            }
          }
        );

    let runId;
    try {
      const today =
        getBangkokDateString();

      runId = (await db("membership_notification_runs", "POST", {run_date:today}))[0].id;
      const results = {
        today, runId, failedNotifications:0,

        // Scheduled Renewal
        scheduledRenewals: 0,
        activatedRenewals: 0,

        // Current Membership
        checked: 0,
        expiredMembers: 0,
        sent7Days: 0,
        sent1Day: 0,
        sentExpired: 0,
        skipped: 0,

        errors: []
      };


      /*
       * สำคัญ:
       * เปิดแพ็กใหม่ก่อน
       * แล้วค่อยเช็กการหมดอายุ
       *
       * เช่นแพ็กเก่าหมด 31/08
       * และแพ็กใหม่เริ่ม 01/09
       * วันที่ 01/09 ระบบจะเปิดแพ็กใหม่ก่อน
       * จึงไม่ส่งข้อความหมดอายุของแพ็กเก่าซ้ำ
       */
      await activateScheduledRenewals(
        today,
        results
      );

      await checkCurrentMemberships(
        today,
        results
      );


      await db(`membership_notification_runs?id=eq.${runId}`,"PATCH",{finished_at:new Date().toISOString(),status:results.errors.length?"partial":"success",checked_count:results.checked,sent_count:results.sent7Days+results.sent1Day+results.sentExpired,failed_count:results.failedNotifications,skipped_count:results.skipped,error_message:results.errors.length?JSON.stringify(results.errors).slice(0,4000):null});
      return json({
        success:
          results.errors.length === 0,

        ...results
      });

    } catch (error) {
      if(runId) {try {await db(`membership_notification_runs?id=eq.${runId}`,"PATCH",{status:"failed",finished_at:new Date().toISOString(),error_message:errText(error)});}catch(e){console.error("Run log update failed",errText(e));}}
      console.error(
        "Membership expiry / activation error:",
        error
      );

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
