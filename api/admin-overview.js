import { activeCoach } from "./lib/coach-auth.js";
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

    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }

    try {
       
const adminKey =
  request.headers.get("x-admin-key");

const isOwner = Boolean(process.env.OWNER_KEY) && adminKey === process.env.OWNER_KEY;
const isCoach = !isOwner && Boolean(await activeCoach(request));

if (!isCoach && !isOwner) {
  return json(
    {
      success: false,
      error: "ไม่มีสิทธิ์ใช้งานหน้า Admin"
    },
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

      const headers = {
        apikey: supabaseSecretKey,
        Authorization: `Bearer ${supabaseSecretKey}`,
        Accept: "application/json"
      };

      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Bangkok",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(new Date());
      const requestUrl =
  new URL(request.url);

const requestedDate =
  requestUrl.searchParams.get("date") ||
  today;

if (
  !/^\d{4}-\d{2}-\d{2}$/.test(
    requestedDate
  )
) {
  return json(
    {
      error:
        "รูปแบบวันที่ไม่ถูกต้อง"
    },
    400
  );
}

const [
  currentYear,
  currentMonth
] = requestedDate
  .split("-")
  .map(Number);

const monthStart =
  `${requestedDate.slice(0, 7)}-01`;

const monthEnd =
  new Date(
    Date.UTC(
      currentYear,
      currentMonth,
      0
    )
  )
    .toISOString()
    .slice(0, 10);
  

      // ดึงคลาสของวันที่ Coach เลือก

const sessionsResponse = await fetch(
  `${supabaseUrl}/rest/v1/class_sessions` +
    `?session_date=eq.${requestedDate}` +
    `&status=eq.open` +
    `&select=id,session_date,start_time,end_time,status,note,branch_id,display_name,classes(id,name)` +
    `&order=start_time.asc`,
  { headers }
);

      if (!sessionsResponse.ok) {
        const details = await sessionsResponse.text();

        return json(
          {
            error: "อ่านข้อมูลคลาสไม่สำเร็จ",
            details
          },
          500
        );
      }

      const sessions = await sessionsResponse.json();
      const monthlySessionsResponse =
  await fetch(
    `${supabaseUrl}/rest/v1/class_sessions` +
      `?session_date=gte.${monthStart}` +
      `&session_date=lte.${monthEnd}` +
      `&select=id,class_id,session_date,start_time,end_time,status,note,branch_id,display_name,classes(id,name)` +
      `&order=session_date.asc,start_time.asc`,
    { headers }
  );

if (!monthlySessionsResponse.ok) {

  const details =
    await monthlySessionsResponse.text();

  return json(
    {
      error:
        "อ่านตารางคลาสรายเดือนไม่สำเร็จ",
      details
    },
    500
  );
}

const monthlySessions =
  await monthlySessionsResponse.json();
const branchesResponse = await fetch(`${supabaseUrl}/rest/v1/gym_branches?select=id,name&order=id.asc`, {headers});
const branches = branchesResponse.ok ? await branchesResponse.json() : [];
let bookingCounts = null;
try {
  const ids = sessions.map(s => Number(s.id)).filter(n => Number.isSafeInteger(n) && n > 0);
  const counts = {};
  for (const id of ids) counts[id] = 0;
  for (let i=0;i<ids.length;i+=50) {
    for (let offset=0;;offset+=500) {
      const r=await fetch(`${supabaseUrl}/rest/v1/gym_class_bookings?session_id=in.(${ids.slice(i,i+50).join(',')})&status=eq.booked&select=session_id&order=id.asc&limit=500&offset=${offset}`,{headers});
      if (!r.ok) throw Error('booking count unavailable');
      const rows=await r.json();
      for(const row of rows) counts[row.session_id]=(counts[row.session_id]||0)+1;
      if(rows.length<500) break;
    }
  }
  bookingCounts=counts;
} catch(e) { console.warn('booking count unavailable'); }


      // ดึงสมาชิกทั้งหมด
     const membersResponse = await fetch(
  `${supabaseUrl}/rest/v1/members` +
    `?select=` +
    `id,` +
    `display_name,` +
    `full_name,` +
    `nickname,` +
    `phone,` +
    `member_status,member_group,` +
     `membership_plan,` +
     `membership_start_date,membership_expiry_date,` +
     `remaining_sessions,` +
    `is_guest,` +
    `member_classes(class_id,status)` +
    `&order=display_name.asc`,
  { headers }
);

      if (!membersResponse.ok) {
        const details = await membersResponse.text();

        return json(
          {
            error: "อ่านข้อมูลสมาชิกไม่สำเร็จ",
            details
          },
          500
        );
      }

      const rawMembers = await membersResponse.json();

      // ดึงข้อมูลสายปัจจุบันของสมาชิก
      const beltsResponse = await fetch(
        `${supabaseUrl}/rest/v1/member_current_belts` +
          `?select=member_id,belt_level_id,belt_code,belt_name,rank_order,color_hex,awarded_date,awarded_by,note`,
        { headers }
      );

      if (!beltsResponse.ok) {
        const details = await beltsResponse.text();

        return json(
          {
            error: "อ่านข้อมูลสายของสมาชิกไม่สำเร็จ",
            details
          },
          500
        );
      }

      const currentBelts = await beltsResponse.json();

      const beltByMemberId = new Map(
        currentBelts.map((belt) => [
          belt.member_id,
          belt
        ])
      );

      // รวมข้อมูลสมาชิกกับสายปัจจุบัน
      const members = rawMembers.map((member) => ({
        ...member,
        current_belt:
          beltByMemberId.get(member.id) || null
      }));
// ดึงระดับสายทั้งหมดสำหรับแบบฟอร์มเปลี่ยนสาย
const beltLevelsResponse = await fetch(
  `${supabaseUrl}/rest/v1/belt_levels` +
    `?active=eq.true` +
    `&select=id,code,name_th,rank_order,color_hex` +
    `&order=rank_order.asc`,
  { headers }
);

if (!beltLevelsResponse.ok) {
  const details = await beltLevelsResponse.text();

  return json(
    {
      error: "อ่านรายการระดับสายไม่สำเร็จ",
      details
    },
    500
  );
}

const beltLevels = await beltLevelsResponse.json();
      // ดึงการเช็กชื่อของคลาสวันนี้
      // ดึงประเภทคลาสทั้งหมดสำหรับแบบฟอร์มเปิดคลาส
const classesResponse = await fetch(
  `${supabaseUrl}/rest/v1/classes` +
    `?active=eq.true` +
    `&select=id,name,description` +
    `&order=name.asc`,
  { headers }
);

if (!classesResponse.ok) {
  const details = await classesResponse.text();

  return json(
    {
      error: "อ่านรายการประเภทคลาสไม่สำเร็จ",
      details
    },
    500
  );
}

const classes = await classesResponse.json();
      const sessionIds = sessions.map(
        (session) => session.id
      );

      let attendance = [];

      if (sessionIds.length > 0) {
        const attendanceResponse = await fetch(
          `${supabaseUrl}/rest/v1/attendance` +
            `?session_id=in.(${sessionIds.join(",")})` +
            `&select=id,session_id,member_id,checked_in_at,checkin_method,checked_in_by,note`,
          { headers }
        );

        if (!attendanceResponse.ok) {
          const details =
            await attendanceResponse.text();

          return json(
            {
              error:
                "อ่านข้อมูลการเช็กชื่อไม่สำเร็จ",
              details
            },
            500
          );
        }

        attendance =
          await attendanceResponse.json();
      }



// Resolve recorded Coach IDs server-side; the browser receives display names only.
const coachIds = [...new Set(attendance.map(row => /^coach:(\d+)$/.exec(String(row.checked_in_by || ""))?.[1]).filter(Boolean))];
const coachNames = {};
if (coachIds.length) {
  const coachResponse = await fetch(
    `${supabaseUrl}/rest/v1/gym_coaches?id=in.(${coachIds.join(",")})&select=id,display_name`,
    { headers }
  );
  if (coachResponse.ok) {
    for (const row of await coachResponse.json()) coachNames[String(row.id)] = row.display_name;
  }
}
return json({
  success: true,
  date: today,

  sessions,

  monthlySessions,
  branches,
  bookingCounts,

  members,

  attendance,
  coachNames,

  beltLevels,

  classes
});
    } catch (error) {
      return json(
        {
          error: "ระบบ Admin เกิดข้อผิดพลาด",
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
