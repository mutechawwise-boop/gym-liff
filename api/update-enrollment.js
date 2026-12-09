import { activeCoach } from "./lib/coach-auth.js";
import {
  pushMemberCard,
  pushLineMessage
} from "./lib/line.js";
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
      const accessKey =
  request.headers.get("x-admin-key");

const adminKey =
  process.env.ADMIN_KEY;

const ownerKey =
  process.env.OWNER_KEY;

const isAdmin = Boolean(await activeCoach(request));

const isOwner =
  ownerKey &&
  accessKey === ownerKey;

if (!isAdmin && !isOwner) {
  return json(
    { error: "ไม่มีสิทธิ์ใช้งาน" },
    401
  );
}
      const supabaseUrl = process.env.SUPABASE_URL;
      const supabaseSecretKey =
        process.env.SUPABASE_SECRET_KEY;

      if (!supabaseUrl || !supabaseSecretKey) {
        return json(
          {
            error:
              "ตั้งค่า Supabase Environment Variables ไม่ครบ"
          },
          500
        );
      }

      const body = await request.json();
     const mode = String(
  body.mode || "update_class"
).trim();
// =====================================
// OWNER แก้ไขข้อมูลสมาชิก
// =====================================

if (mode === "update_member") {

  // อนุญาตเฉพาะ Owner
  if (!isOwner) {
    return json(
      {
        error:
          "เฉพาะ Owner เท่านั้นที่สามารถแก้ไขข้อมูลสมาชิกได้"
      },
      403
    );
  }

  const memberId =
    Number(body.memberId);

  if (
    !Number.isInteger(memberId) ||
    memberId <= 0
  ) {
    return json(
      {
        error:
          "Member ID ไม่ถูกต้อง"
      },
      400
    );
  }


  const nickname =
    String(
      body.nickname || ""
    ).trim();

  const memberStatus =
    String(
      body.memberStatus || ""
    ).trim();

  const memberGroup =
    String(
      body.memberGroup || ""
    ).trim();

  const membershipPlan =
    String(
      body.membershipPlan || ""
    ).trim();

  const membershipStartDate =
    String(
      body.membershipStartDate || ""
    ).trim();

  const membershipExpiryDate =
    String(
      body.membershipExpiryDate || ""
    ).trim();


  // =============================
  // Validation
  // =============================

  if (
    ![
      "active",
      "inactive",
      "suspended"
    ].includes(memberStatus)
  ) {
    return json(
      {
        error:
          "สถานะสมาชิกไม่ถูกต้อง"
      },
      400
    );
  }


  if (
    ![
      "adult",
      "kids"
    ].includes(memberGroup)
  ) {
    return json(
      {
        error:
          "กลุ่มสมาชิกต้องเป็น ADULT หรือ KIDS"
      },
      400
    );
  }


  const allowedPlans = [
    "drop_in",
    "adult_monthly",
    "kids_monthly",
    "class_pass_4",
    "class_pass_8",
    "class_pass_12",
    "private"
  ];

  if (
    !allowedPlans.includes(
      membershipPlan
    )
  ) {
    return json(
      {
        error:
          "แพ็กเกจสมาชิกไม่ถูกต้อง"
      },
      400
    );
  }


  if (
    !membershipStartDate ||
    !membershipExpiryDate
  ) {
    return json(
      {
        error:
          "กรุณาระบุวันที่เริ่มและวันหมดอายุ"
      },
      400
    );
  }


  if (
    membershipExpiryDate <
    membershipStartDate
  ) {
    return json(
      {
        error:
          "วันหมดอายุต้องไม่ก่อนวันที่เริ่ม"
      },
      400
    );
  }


  // =============================
  // Session-based package
  // =============================

  const isDropIn =
    membershipPlan === "drop_in";

  const isClassPass =
    membershipPlan.startsWith(
      "class_pass_"
    );

  const isSessionBased =
    isDropIn || isClassPass;


  let totalSessions = null;
  let remainingSessions = null;


  if (isDropIn) {

    totalSessions = 1;

    remainingSessions =
      Number(
        body.remainingSessions ?? 1
      );

  } else if (isClassPass) {

    const match =
      membershipPlan.match(
        /^class_pass_(\d+)$/
      );

    totalSessions =
      match
        ? Number(match[1])
        : 0;

    remainingSessions =
      Number(
        body.remainingSessions ?? 0
      );


    if (
      !Number.isInteger(
        remainingSessions
      ) ||
      remainingSessions < 0 ||
      remainingSessions >
        totalSessions
    ) {
      return json(
        {
          error:
            "จำนวนสิทธิ์คงเหลือไม่ถูกต้อง"
        },
        400
      );
    }

  }


  const headers = {
    apikey:
      supabaseSecretKey,

    Authorization:
      `Bearer ${supabaseSecretKey}`,

    "Content-Type":
      "application/json",

    Prefer:
      "return=representation"
  };


  // =============================
  // Update Member
  // =============================

  const updateResponse =
    await fetch(
      `${supabaseUrl}/rest/v1/members` +
        `?id=eq.${memberId}`,
      {
        method: "PATCH",

        headers,

        body: JSON.stringify({
          nickname:
            nickname || null,

          member_status:
            memberStatus,

          member_group:
            memberGroup,

          membership_plan:
            membershipPlan,

          membership_start_date:
            membershipStartDate,

          membership_expiry_date:
            membershipExpiryDate,

          total_sessions:
            isSessionBased
              ? totalSessions
              : null,

          remaining_sessions:
            isSessionBased
              ? remainingSessions
              : null
        })
      }
    );


  if (!updateResponse.ok) {

    const details =
      await updateResponse.text();

    return json(
      {
        error:
          "แก้ไขข้อมูลสมาชิกไม่สำเร็จ",

        details
      },
      500
    );
  }


  const updatedRows =
    await updateResponse.json();


  return json({
    success: true,

    message:
      "แก้ไขข้อมูลสมาชิกเรียบร้อยแล้ว",

    member:
      updatedRows[0] || null
  });
}
if (mode === "approve_renewal") {
  const renewalId = Number(body.renewalId);
const membershipStartDate =
  String(
    body.membershipStartDate || ""
  ).trim();

const membershipExpiryDate =
  String(
    body.membershipExpiryDate || ""
  ).trim();

if (
  !membershipStartDate ||
  !membershipExpiryDate
) {
  return json(
    {
      error:
        "กรุณากำหนดวันที่เริ่มและวันที่หมดอายุ"
    },
    400
  );
}

if (
  membershipExpiryDate <
  membershipStartDate
) {
  return json(
    {
      error:
        "วันที่หมดอายุต้องไม่ก่อนวันที่เริ่ม"
    },
    400
  );
}
  if (!Number.isInteger(renewalId) || renewalId <= 0) {
    return json(
      { error: "Renewal ID ไม่ถูกต้อง" },
      400
    );
  }

  const headers = {
    apikey: supabaseSecretKey,
    Authorization: `Bearer ${supabaseSecretKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };

  // อ่านคำขอต่ออายุ
  const renewalResponse = await fetch(
    `${supabaseUrl}/rest/v1/membership_transactions` +
      `?id=eq.${renewalId}` +
      `&transaction_type=eq.renewal` +
      `&select=*` +
      `&limit=1`,
    {
      headers
    }
  );

  if (!renewalResponse.ok) {
    const details = await renewalResponse.text();

    return json(
      {
        error: "อ่านคำขอต่ออายุไม่สำเร็จ",
        details
      },
      500
    );
  }

  const renewalRows =
    await renewalResponse.json();

  const renewal = renewalRows[0];

  if (!renewal) {
    return json(
      { error: "ไม่พบคำขอต่ออายุ" },
      404
    );
  }

  if (renewal.payment_status !== "pending") {
    return json(
      {
        error:
          "คำขอต่ออายุนี้ไม่ได้อยู่ในสถานะรอตรวจสอบ"
      },
      400
    );
  }

  const membershipPlan =
    String(
      renewal.membership_plan || ""
    ).trim();

 const isClassPass =
  membershipPlan.startsWith("class_pass_");

const isDropIn =
  membershipPlan === "drop_in";

const isSessionBased =
  isClassPass || isDropIn;

let totalSessions = null;

let remainingSessions = null;

  if (isDropIn) {

  totalSessions = 1;
  remainingSessions = 1;

} else if (isClassPass) {

  const sessionMatch =
    membershipPlan.match(/^class_pass_(\d+)$/);

  const sessions =
    sessionMatch
      ? Number(sessionMatch[1])
      : 0;

  if (!Number.isInteger(sessions) || sessions <= 0) {
    return json(
      {
        error:
          "ไม่สามารถอ่านจำนวนครั้งจากแพ็กเกจได้"
      },
      400
    );
  }

  totalSessions = sessions;
  remainingSessions = sessions;
}

  // อ่าน Member ปัจจุบัน
  const memberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?id=eq.${renewal.member_id}` +
      `&select=*` +
      `&limit=1`,
    {
      headers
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

  const memberRows =
    await memberResponse.json();

  const member = memberRows[0];

  if (!member) {
    return json(
      { error: "ไม่พบข้อมูลสมาชิก" },
      404
    );
  }
const todayDate =
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());

const shouldActivateNow =
  membershipStartDate <= todayDate;
  // อัปเดตสมาชิก
  
 let updateMemberResponse = null;

if (shouldActivateNow) {
  updateMemberResponse = await fetch(
    `${supabaseUrl}/rest/v1/members` +
      `?id=eq.${renewal.member_id}`,
    {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        member_status: "active",
        expiry_7_day_notified_at: null,
        expiry_1_day_notified_at: null,
        expiry_expired_notified_at: null,
        membership_plan: membershipPlan,
        membership_start_date:
  membershipStartDate,
membership_expiry_date:
  membershipExpiryDate,
       total_sessions: isSessionBased
  ? totalSessions
  : null,

remaining_sessions: isSessionBased
  ? remainingSessions
  : null
      })
    }
  );

  if (!updateMemberResponse.ok) {
    const details =
      await updateMemberResponse.text();

    return json(
      {
        error:
          "อัปเดตข้อมูลสมาชิกไม่สำเร็จ",
        details
      },
      500
    );
  }
  }

  // ปิดคำขอต่ออายุ
  const approveResponse = await fetch(
    `${supabaseUrl}/rest/v1/membership_transactions` +
      `?id=eq.${renewalId}`,
    {
      method: "PATCH",
      headers,
 body: JSON.stringify({
  payment_status: "paid",

  membership_start_date:
    membershipStartDate,

  membership_expiry_date:
    membershipExpiryDate,

  activated_at:
    shouldActivateNow
      ? new Date().toISOString()
      : null,

  approved_at:
    new Date().toISOString(),

  approved_by: "owner"
})
    }
  );

  if (!approveResponse.ok) {
    const details =
      await approveResponse.text();

    return json(
      {
        error:
          "ต่ออายุสมาชิกสำเร็จ แต่เปลี่ยนสถานะรายการไม่สำเร็จ",
        details
      },
      500
    );
  }
// ส่ง LINE หลังอนุมัติสำเร็จ
try {
  if (shouldActivateNow && updateMemberResponse) {
    const updatedMemberRows =
      await updateMemberResponse.json();

    const updatedMember =
      updatedMemberRows[0];

    if (updatedMember) {
      await pushMemberCard(
        renewal.line_user_id,
        updatedMember,
        "✅ ต่ออายุสมาชิกเรียบร้อยแล้ว"
      );
    }
} else {

  const planText =
  isDropIn
    ? "Drop-in 1 ครั้ง"
    : isClassPass
      ? `Class Pass ${totalSessions} ครั้ง`
      : membershipPlan === "adult_monthly"
        ? "Adult Monthly"
        : membershipPlan === "kids_monthly"
          ? "Kids Monthly"
          : membershipPlan;

  const sessionText =
  isSessionBased
    ? `\nสิทธิ์ใหม่: ${totalSessions} / ${totalSessions} ครั้ง`
    : "";

  await pushLineMessage(
    renewal.line_user_id,
    `✅ ต่ออายุสมาชิกเรียบร้อยแล้ว\n\n` +
      `แพ็กใหม่: ${planText}` +
      `${sessionText}\n` +
      `เริ่มใช้งาน: ${membershipStartDate}\n` +
      `หมดอายุ: ${membershipExpiryDate}\n\n` +
      `แพ็กปัจจุบันยังสามารถใช้งานได้จนกว่าจะหมดอายุ`
  );

}
} catch (lineError) {
  console.error(
    "LINE renewal notification failed:",
    lineError
  );
}
  return json({
    success: true,
    message:
      "อนุมัติการต่ออายุสมาชิกเรียบร้อยแล้ว"
  });
}
      const memberId = Number(body.memberId);
      const classId = Number(body.classId);
      const status = body.status;

      if (!memberId || !classId) {
        return json(
          {
            error:
              "memberId หรือ classId ไม่ถูกต้อง"
          },
          400
        );
      }

      if (!["active", "inactive"].includes(status)) {
        return json(
          {
            error:
              "สถานะต้องเป็น active หรือ inactive"
          },
          400
        );
      }

      const headers = {
        apikey: supabaseSecretKey,
        Authorization: `Bearer ${supabaseSecretKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=representation"
      };

      const response = await fetch(
        `${supabaseUrl}/rest/v1/member_classes` +
          `?on_conflict=member_id,class_id`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            member_id: memberId,
            class_id: classId,
            status
          })
        }
      );

      if (!response.ok) {
        const details = await response.text();

        return json(
          {
            error:
              "บันทึกการลงทะเบียนคลาสไม่สำเร็จ",
            details
          },
          500
        );
      }

      const enrollment = await response.json();

      return json({
        success: true,
        enrollment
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
