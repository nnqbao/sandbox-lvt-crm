/**
 * Bán trú — lớp bán trú, students, chay calendars, the day's meal list (đợt 1, owner 2026-12-11).
 *
 * Quản lý bán trú (or admin/mod): every lớp bán trú; create/edit/delete lớp, assign Nghiệp vụ users,
 * add/move/remove students, import the school's Excel, set the Phật giáo / Công giáo chay calendars.
 * Nghiệp vụ bán trú: only the lớp assigned to them; edit each student's meal (diet, manual chay
 * days, allergy note). Every function re-checks this here; the UI only hides buttons.
 * Regular classes (Lớp học) are never listed: the student picker shows the whole-school student list.
 */
import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { currentUserOrThrow, resolveUserMenuAccess, type DbCtx } from "./lib";
import { writeAudit } from "./homeroomContext";
import { vietnamDateFromUtcMs } from "./homeroomTime";
import { pickSchoolYearForDate } from "./supervisorAttendancePolicy";
import {
  BOARDING_CLASS_DUPLICATE,
  BOARDING_CLASS_HAS_STUDENTS,
  BOARDING_CLASS_NOT_FOUND,
  BOARDING_DATE_INVALID,
  BOARDING_DIET_INVALID,
  BOARDING_FORBIDDEN,
  BOARDING_MANAGER_REQUIRED,
  BOARDING_STAFF_INVALID,
  BOARDING_STUDENT_ALREADY,
  BOARDING_STUDENT_INVALID,
  BOARDING_YEAR_NOT_FOUND,
  boardingRoleFor,
  canWorkOnClass,
  cleanAllergyNote,
  cleanClassInput,
  cleanDates,
  isDiet,
  isReligion,
  matchClassName,
  matchName,
  foldedName,
  mealMenuOn,
  type BoardingRole,
} from "./boardingPolicy";

type Actor = {
  user: any;
  userId: string;
  role: BoardingRole;
  assignedClassIds: Set<string>;
};

async function boardingActorOrThrow(ctx: DbCtx): Promise<Actor> {
  const user = await currentUserOrThrow(ctx);
  if (user.status !== "active") throw new Error("USER_NOT_ACTIVE");
  if (user.mustChangePassword) throw new Error("PASSWORD_CHANGE_REQUIRED");
  const access = await resolveUserMenuAccess(ctx, user);
  const role = boardingRoleFor(user.role, access.boarding);
  if (!role) throw new Error(BOARDING_FORBIDDEN);
  const assigned = await ctx.db
    .query("boardingClassStaff")
    .withIndex("by_user", (q) => q.eq("userId", String(user._id)))
    .collect();
  return {
    user,
    userId: String(user._id),
    role,
    assignedClassIds: new Set(assigned.map((row) => String(row.classId))),
  };
}

function assertManager(actor: Actor) {
  if (actor.role !== "manager") throw new Error(BOARDING_MANAGER_REQUIRED);
}

async function yearOrThrow(ctx: DbCtx, schoolYearId?: string) {
  const years = await ctx.db.query("schoolYears").collect();
  if (schoolYearId) {
    const year = years.find((row) => String(row._id) === schoolYearId);
    if (!year) throw new Error(BOARDING_YEAR_NOT_FOUND);
    return { year, years };
  }
  const today = vietnamDateFromUtcMs(Date.now());
  const year = pickSchoolYearForDate(years, today) || years.find((row) => row.active) || null;
  if (!year) throw new Error(BOARDING_YEAR_NOT_FOUND);
  return { year, years };
}

async function classOrThrow(ctx: DbCtx, classId: string) {
  const id = ctx.db.normalizeId("boardingClasses", classId);
  const row = id ? await ctx.db.get(id) : null;
  if (!row || !row.active) throw new Error(BOARDING_CLASS_NOT_FOUND);
  return row;
}

async function memberOrThrow(ctx: DbCtx, memberId: string) {
  const id = ctx.db.normalizeId("boardingMembers", memberId);
  const row = id ? await ctx.db.get(id) : null;
  if (!row || !row.active) throw new Error(BOARDING_STUDENT_INVALID);
  return row;
}

async function calendarsFor(ctx: DbCtx, schoolYearId: string) {
  const rows = await ctx.db
    .query("boardingFastingCalendars")
    .withIndex("by_year_religion", (q) => q.eq("schoolYearId", schoolYearId))
    .collect();
  const dates = (religion: string) => rows.find((row) => row.religion === religion)?.dates || [];
  return { buddhist: dates("buddhist"), catholic: dates("catholic") };
}

/** Main class name of each student in the year (active enrollment), for display only. */
async function mainClassNames(ctx: DbCtx, schoolYearId: string, studentIds: string[]) {
  const wanted = new Set(studentIds);
  const out = new Map<string, string>();
  if (!wanted.size) return out;
  const classes = await ctx.db
    .query("homeroomClasses")
    .withIndex("by_year", (q) => q.eq("schoolYearId", schoolYearId))
    .collect();
  const className = new Map(classes.map((row) => [String(row._id), row.name]));
  if (wanted.size > 80) {
    const enrollments = await ctx.db
      .query("classEnrollments")
      .withIndex("by_year_status", (q) => q.eq("schoolYearId", schoolYearId).eq("status", "active"))
      .collect();
    for (const row of enrollments) {
      if (wanted.has(String(row.studentId))) out.set(String(row.studentId), className.get(String(row.classId)) || "");
    }
    return out;
  }
  for (const studentId of wanted) {
    const rows = await ctx.db
      .query("classEnrollments")
      .withIndex("by_student_year", (q) => q.eq("studentId", studentId).eq("schoolYearId", schoolYearId))
      .collect();
    const active = rows.find((row) => row.status === "active") || rows[rows.length - 1];
    if (active) out.set(studentId, className.get(String(active.classId)) || "");
  }
  return out;
}

async function userNames(ctx: DbCtx, userIds: string[]) {
  const out = new Map<string, string>();
  for (const userId of new Set(userIds)) {
    const id = ctx.db.normalizeId("users", userId);
    const user = id ? await ctx.db.get(id) : null;
    if (user) out.set(userId, user.name || user.email || "");
  }
  return out;
}

/** Users who may be assigned to a lớp bán trú: active, with Nghiệp vụ or Quản lý bán trú (or admin/mod). */
async function staffCandidates(ctx: DbCtx) {
  const [users, groups] = await Promise.all([
    ctx.db.query("users").withIndex("by_status", (q) => q.eq("status", "active")).collect(),
    ctx.db.query("permissionGroups").collect(),
  ]);
  const boardingLevel = new Map(
    groups
      .filter((group) => group.active)
      .map((group) => [String(group._id), (group.menuAccess || []).find((entry) => entry.menu === "boarding")?.access]),
  );
  return users
    .filter((user) => {
      if (user.role === "admin" || user.role === "moderator") return true;
      const level = user.permissionGroupId ? boardingLevel.get(String(user.permissionGroupId)) : undefined;
      return level === "boarding_staff" || level === "boarding_manager";
    })
    .map((user) => ({ _id: String(user._id), name: user.name || user.email || "", email: user.email || "" }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

/* --------------------------------- queries --------------------------------- */

/** The actor's Bán trú role (null = no access to lớp bán trú; the old Kỳ bán trú list may still show). */
export const myRole = query({
  args: {},
  handler: async (ctx) => {
    const user = await currentUserOrThrow(ctx);
    if (user.status !== "active" || user.mustChangePassword) return null;
    const access = await resolveUserMenuAccess(ctx, user);
    return boardingRoleFor(user.role, access.boarding);
  },
});

/** Menu Bán trú landing: the actor's role and the lớp bán trú they can open. */
export const overview = query({
  args: { schoolYearId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    const { year, years } = await yearOrThrow(ctx, args.schoolYearId);
    const yearId = String(year._id);
    const classes = (
      await ctx.db
        .query("boardingClasses")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect()
    ).filter((row) => canWorkOnClass(actor.role, actor.assignedClassIds, String(row._id)));
    const staffRows = (
      await Promise.all(
        classes.map((row) =>
          ctx.db.query("boardingClassStaff").withIndex("by_class", (q) => q.eq("classId", String(row._id))).collect(),
        ),
      )
    ).flat();
    const names = await userNames(ctx, staffRows.map((row) => String(row.userId)));
    const members =
      actor.role === "manager"
        ? await ctx.db
            .query("boardingMembers")
            .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
            .collect()
        : (
            await Promise.all(
              classes.map((row) =>
                ctx.db
                  .query("boardingMembers")
                  .withIndex("by_class_active", (q) => q.eq("classId", String(row._id)).eq("active", true))
                  .collect(),
              ),
            )
          ).flat();
    const counts = new Map<string, { total: number; chay: number; allergy: number }>();
    for (const member of members) {
      const entry = counts.get(String(member.classId)) || { total: 0, chay: 0, allergy: 0 };
      entry.total += 1;
      if (member.diet !== "none") entry.chay += 1;
      if (member.allergyNote) entry.allergy += 1;
      counts.set(String(member.classId), entry);
    }
    return {
      role: actor.role,
      schoolYear: { _id: yearId, name: year.name, startDate: year.startDate, endDate: year.endDate },
      schoolYears:
        actor.role === "manager"
          ? years
              .map((row) => ({ _id: String(row._id), name: row.name, active: row.active }))
              .sort((a, b) => b.name.localeCompare(a.name))
          : [],
      classes: classes
        .map((row) => ({
          _id: String(row._id),
          name: row.name,
          room: row.room || "",
          gender: row.gender || "",
          note: row.note || "",
          counts: counts.get(String(row._id)) || { total: 0, chay: 0, allergy: 0 },
          staff: staffRows
            .filter((staff) => String(staff.classId) === String(row._id))
            .map((staff) => ({ userId: String(staff.userId), name: names.get(String(staff.userId)) || "" })),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true })),
      staffCandidates: actor.role === "manager" ? await staffCandidates(ctx) : [],
    };
  },
});

/** One lớp bán trú with its students and how each eats on `date` (default today). */
export const classDetail = query({
  args: { classId: v.string(), date: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    const row = await classOrThrow(ctx, args.classId);
    if (!canWorkOnClass(actor.role, actor.assignedClassIds, String(row._id))) throw new Error(BOARDING_FORBIDDEN);
    const date = args.date || vietnamDateFromUtcMs(Date.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(BOARDING_DATE_INVALID);
    const members = await ctx.db
      .query("boardingMembers")
      .withIndex("by_class_active", (q) => q.eq("classId", String(row._id)).eq("active", true))
      .collect();
    const calendars = await calendarsFor(ctx, row.schoolYearId);
    const sets = { buddhist: new Set(calendars.buddhist), catholic: new Set(calendars.catholic) };
    const mainClass = await mainClassNames(ctx, row.schoolYearId, members.map((m) => String(m.studentId)));
    const students = await Promise.all(
      members.map(async (member) => {
        const id = ctx.db.normalizeId("students", String(member.studentId));
        return [String(member.studentId), id ? await ctx.db.get(id) : null] as const;
      }),
    );
    const studentMap = new Map(students);
    return {
      date,
      canManage: actor.role === "manager",
      class: { _id: String(row._id), name: row.name, room: row.room || "", gender: row.gender || "", note: row.note || "" },
      members: members
        .map((member) => {
          const student = studentMap.get(String(member.studentId));
          return {
            _id: String(member._id),
            studentId: String(member.studentId),
            fullName: student?.fullName || "(học sinh không còn trong hệ thống)",
            dateOfBirth: student?.dateOfBirth || "",
            gender: student?.gender || "",
            mainClass: mainClass.get(String(member.studentId)) || "",
            diet: member.diet,
            allergyNote: member.allergyNote || "",
            extraChayDates: member.extraChayDates || [],
            noChayDates: member.noChayDates || [],
            menuToday: mealMenuOn(member, date, sets),
          };
        })
        .sort(
          (a, b) =>
            a.mainClass.localeCompare(b.mainClass, "vi", { numeric: true }) ||
            a.fullName.split(" ").slice(-1)[0].localeCompare(b.fullName.split(" ").slice(-1)[0], "vi") ||
            a.fullName.localeCompare(b.fullName, "vi"),
        ),
    };
  },
});

/** Whole-school student list for "Thêm học sinh" (managers): name, birth date, main class, current lớp bán trú. */
export const studentPicker = query({
  args: { schoolYearId: v.string() },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const { year } = await yearOrThrow(ctx, args.schoolYearId);
    const yearId = String(year._id);
    const [enrollments, classes, members, boardingClasses] = await Promise.all([
      ctx.db
        .query("classEnrollments")
        .withIndex("by_year_status", (q) => q.eq("schoolYearId", yearId).eq("status", "active"))
        .collect(),
      ctx.db.query("homeroomClasses").withIndex("by_year", (q) => q.eq("schoolYearId", yearId)).collect(),
      ctx.db
        .query("boardingMembers")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect(),
      ctx.db
        .query("boardingClasses")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect(),
    ]);
    const activeStudents = await ctx.db.query("students").withIndex("by_status", (q) => q.eq("status", "active")).collect();
    const studentById = new Map(activeStudents.map((row) => [String(row._id), row]));
    const className = new Map(classes.map((row) => [String(row._id), row.name]));
    const boardingName = new Map(boardingClasses.map((row) => [String(row._id), row.name]));
    const memberClass = new Map(members.map((row) => [String(row.studentId), String(row.classId)]));
    const out = [];
    for (const enrollment of enrollments) {
      const student = studentById.get(String(enrollment.studentId));
      if (!student) continue;
      const boardingClassId = memberClass.get(String(enrollment.studentId)) || "";
      out.push({
        _id: String(enrollment.studentId),
        fullName: student.fullName,
        dateOfBirth: student.dateOfBirth || "",
        mainClass: className.get(String(enrollment.classId)) || "",
        boardingClassId,
        boardingClassName: boardingClassId ? boardingName.get(boardingClassId) || "" : "",
      });
    }
    return out.sort(
      (a, b) =>
        a.mainClass.localeCompare(b.mainClass, "vi", { numeric: true }) || a.fullName.localeCompare(b.fullName, "vi"),
    );
  },
});

export const fastingCalendars = query({
  args: { schoolYearId: v.string() },
  handler: async (ctx, args) => {
    await boardingActorOrThrow(ctx);
    const { year } = await yearOrThrow(ctx, args.schoolYearId);
    return { schoolYearId: String(year._id), startDate: year.startDate, endDate: year.endDate, ...(await calendarsFor(ctx, String(year._id))) };
  },
});

/**
 * Students eating bán trú on `date` (the Excel the school prints), limited to the lớp the actor
 * can open. Đợt 2 adds attendance; for now every active student counts.
 */
export const dayList = query({
  args: { date: v.string(), classId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error(BOARDING_DATE_INVALID);
    const years = await ctx.db.query("schoolYears").collect();
    const year = pickSchoolYearForDate(years, args.date);
    if (!year) return { date: args.date, rows: [], totals: { total: 0, normal: 0, buddhist: 0, catholic: 0 } };
    const yearId = String(year._id);
    const classes = (
      await ctx.db
        .query("boardingClasses")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect()
    ).filter(
      (row) =>
        canWorkOnClass(actor.role, actor.assignedClassIds, String(row._id)) &&
        (!args.classId || String(row._id) === args.classId),
    );
    const classIds = new Set(classes.map((row) => String(row._id)));
    const members = (
      await ctx.db
        .query("boardingMembers")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect()
    ).filter((member) => classIds.has(String(member.classId)));
    const calendars = await calendarsFor(ctx, yearId);
    const sets = { buddhist: new Set(calendars.buddhist), catholic: new Set(calendars.catholic) };
    const mainClass = await mainClassNames(ctx, yearId, members.map((m) => String(m.studentId)));
    const classById = new Map(classes.map((row) => [String(row._id), row]));
    const totals = { total: 0, normal: 0, buddhist: 0, catholic: 0 };
    const rows = [];
    for (const member of members) {
      const student = await ctx.db.get(member.studentId as any);
      if (!student) continue;
      const menu = mealMenuOn(member, args.date, sets);
      totals.total += 1;
      totals[menu] += 1;
      const boardingClass = classById.get(String(member.classId))!;
      rows.push({
        className: boardingClass.name,
        room: boardingClass.room || "",
        fullName: (student as any).fullName,
        dateOfBirth: (student as any).dateOfBirth || "",
        gender: (student as any).gender || "",
        mainClass: mainClass.get(String(member.studentId)) || "",
        diet: member.diet,
        menu,
        allergyNote: member.allergyNote || "",
      });
    }
    rows.sort(
      (a, b) =>
        a.className.localeCompare(b.className, "vi", { numeric: true }) ||
        a.mainClass.localeCompare(b.mainClass, "vi", { numeric: true }) ||
        a.fullName.localeCompare(b.fullName, "vi"),
    );
    return { date: args.date, rows, totals };
  },
});

/* -------------------------------- mutations -------------------------------- */

async function assertUniqueClassName(ctx: DbCtx, schoolYearId: string, name: string, excludeId?: string) {
  const rows = await ctx.db
    .query("boardingClasses")
    .withIndex("by_year_active", (q) => q.eq("schoolYearId", schoolYearId).eq("active", true))
    .collect();
  if (rows.some((row) => matchName(row.name) === matchName(name) && String(row._id) !== String(excludeId || ""))) {
    throw new Error(BOARDING_CLASS_DUPLICATE);
  }
}

export const createClass = mutation({
  args: { schoolYearId: v.string(), name: v.string(), room: v.optional(v.string()), gender: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const { year } = await yearOrThrow(ctx, args.schoolYearId);
    const clean = cleanClassInput(args);
    await assertUniqueClassName(ctx, String(year._id), clean.name);
    const now = Date.now();
    const id = await ctx.db.insert("boardingClasses", {
      schoolYearId: String(year._id),
      ...clean,
      active: true,
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    });
    await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.class_created", details: JSON.stringify({ classId: id, name: clean.name }) });
    return id;
  },
});

export const updateClass = mutation({
  args: { classId: v.string(), name: v.string(), room: v.optional(v.string()), gender: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const row = await classOrThrow(ctx, args.classId);
    const clean = cleanClassInput(args);
    await assertUniqueClassName(ctx, row.schoolYearId, clean.name, String(row._id));
    await ctx.db.patch(row._id, { ...clean, updatedBy: actor.userId, updatedAt: Date.now() });
    await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.class_updated", details: JSON.stringify({ classId: row._id, name: clean.name }) });
  },
});

export const removeClass = mutation({
  args: { classId: v.string() },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const row = await classOrThrow(ctx, args.classId);
    const member = await ctx.db
      .query("boardingMembers")
      .withIndex("by_class_active", (q) => q.eq("classId", String(row._id)).eq("active", true))
      .first();
    if (member) throw new Error(BOARDING_CLASS_HAS_STUDENTS);
    await ctx.db.patch(row._id, { active: false, updatedBy: actor.userId, updatedAt: Date.now() });
    for (const staff of await ctx.db.query("boardingClassStaff").withIndex("by_class", (q) => q.eq("classId", String(row._id))).collect()) {
      await ctx.db.delete(staff._id);
    }
    await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.class_removed", details: JSON.stringify({ classId: row._id, name: row.name }) });
  },
});

/** Replace the Nghiệp vụ bán trú users assigned to a lớp. */
export const setClassStaff = mutation({
  args: { classId: v.string(), userIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const row = await classOrThrow(ctx, args.classId);
    const wanted = [...new Set(args.userIds.map((id) => id.trim()).filter(Boolean))];
    if (wanted.length > 10) throw new Error(BOARDING_STAFF_INVALID);
    const allowed = new Set((await staffCandidates(ctx)).map((user) => user._id));
    if (wanted.some((id) => !allowed.has(id))) throw new Error(BOARDING_STAFF_INVALID);
    const current = await ctx.db.query("boardingClassStaff").withIndex("by_class", (q) => q.eq("classId", String(row._id))).collect();
    for (const staff of current) if (!wanted.includes(String(staff.userId))) await ctx.db.delete(staff._id);
    const now = Date.now();
    for (const userId of wanted) {
      if (!current.some((staff) => String(staff.userId) === userId)) {
        await ctx.db.insert("boardingClassStaff", { classId: String(row._id), userId, createdBy: actor.userId, createdAt: now });
      }
    }
    await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.class_staff_set", details: JSON.stringify({ classId: row._id, userIds: wanted }) });
  },
});

async function activeMembershipForStudent(ctx: DbCtx, studentId: string, schoolYearId: string) {
  const rows = await ctx.db
    .query("boardingMembers")
    .withIndex("by_student_year", (q) => q.eq("studentId", studentId).eq("schoolYearId", schoolYearId))
    .collect();
  return rows.find((row) => row.active) || null;
}

async function insertMember(
  ctx: MutationCtx,
  actor: Actor,
  classRow: any,
  studentId: string,
  extra: { diet?: string; allergyNote?: string } = {},
) {
  const sid = ctx.db.normalizeId("students", studentId);
  const student = sid ? await ctx.db.get(sid) : null;
  if (!student || student.status !== "active") throw new Error(BOARDING_STUDENT_INVALID);
  const existing = await activeMembershipForStudent(ctx, String(student._id), classRow.schoolYearId);
  if (existing) throw new Error(BOARDING_STUDENT_ALREADY);
  const now = Date.now();
  return await ctx.db.insert("boardingMembers", {
    classId: String(classRow._id),
    schoolYearId: classRow.schoolYearId,
    studentId: String(student._id),
    diet: extra.diet && isDiet(extra.diet) ? extra.diet : "none",
    allergyNote: cleanAllergyNote(extra.allergyNote),
    active: true,
    createdBy: actor.userId,
    createdAt: now,
    updatedAt: now,
  });
}

/** Add students to a lớp bán trú. A student already in another lớp is reported, not moved. */
export const addMembers = mutation({
  args: { classId: v.string(), studentIds: v.array(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const row = await classOrThrow(ctx, args.classId);
    if (args.studentIds.length > 200) throw new Error(BOARDING_STUDENT_INVALID);
    const added: string[] = [];
    const skipped: { studentId: string; reason: string }[] = [];
    for (const studentId of [...new Set(args.studentIds)]) {
      try {
        await insertMember(ctx, actor, row, studentId);
        added.push(studentId);
      } catch (error) {
        skipped.push({ studentId, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    if (added.length) {
      await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.members_added", details: JSON.stringify({ classId: row._id, count: added.length }) });
    }
    return { added: added.length, skipped };
  },
});

export const removeMember = mutation({
  args: { memberId: v.string() },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const member = await memberOrThrow(ctx, args.memberId);
    const now = Date.now();
    await ctx.db.patch(member._id, { active: false, leftAt: now, leftReason: "removed", updatedBy: actor.userId, updatedAt: now });
    await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.member_removed", details: JSON.stringify({ memberId: member._id, classId: member.classId }) });
  },
});

export const moveMember = mutation({
  args: { memberId: v.string(), classId: v.string() },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const member = await memberOrThrow(ctx, args.memberId);
    const target = await classOrThrow(ctx, args.classId);
    if (target.schoolYearId !== member.schoolYearId) throw new Error(BOARDING_CLASS_NOT_FOUND);
    await ctx.db.patch(member._id, { classId: String(target._id), updatedBy: actor.userId, updatedAt: Date.now() });
    await writeAudit(ctx, { actorUserId: actor.userId, action: "boarding.member_moved", details: JSON.stringify({ memberId: member._id, from: member.classId, to: target._id }) });
  },
});

/** Meal settings of one student: diet, manual chay / không chay days, allergy note. */
export const updateMember = mutation({
  args: {
    memberId: v.string(),
    diet: v.string(),
    allergyNote: v.optional(v.string()),
    extraChayDates: v.optional(v.array(v.string())),
    noChayDates: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    const member = await memberOrThrow(ctx, args.memberId);
    if (!canWorkOnClass(actor.role, actor.assignedClassIds, String(member.classId))) throw new Error(BOARDING_FORBIDDEN);
    if (!isDiet(args.diet)) throw new Error(BOARDING_DIET_INVALID);
    const extraChayDates = cleanDates(args.extraChayDates);
    const noChayDates = cleanDates(args.noChayDates).filter((date) => !extraChayDates.includes(date));
    await ctx.db.patch(member._id, {
      diet: args.diet,
      allergyNote: cleanAllergyNote(args.allergyNote),
      extraChayDates,
      noChayDates,
      updatedBy: actor.userId,
      updatedAt: Date.now(),
    });
  },
});

export const setFastingCalendar = mutation({
  args: { schoolYearId: v.string(), religion: v.string(), dates: v.array(v.string()) },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    if (!isReligion(args.religion)) throw new Error(BOARDING_DIET_INVALID);
    const { year } = await yearOrThrow(ctx, args.schoolYearId);
    const dates = cleanDates(args.dates);
    if (dates.some((date) => date < year.startDate || date > year.endDate)) throw new Error(BOARDING_DATE_INVALID);
    const existing = await ctx.db
      .query("boardingFastingCalendars")
      .withIndex("by_year_religion", (q) => q.eq("schoolYearId", String(year._id)).eq("religion", args.religion))
      .first();
    const now = Date.now();
    if (existing) await ctx.db.patch(existing._id, { dates, updatedBy: actor.userId, updatedAt: now });
    else {
      await ctx.db.insert("boardingFastingCalendars", {
        schoolYearId: String(year._id),
        religion: args.religion,
        dates,
        updatedBy: actor.userId,
        updatedAt: now,
      });
    }
    await writeAudit(ctx, {
      actorUserId: actor.userId,
      action: "boarding.fasting_calendar_set",
      details: JSON.stringify({ schoolYearId: year._id, religion: args.religion, count: dates.length }),
    });
  },
});

/* --------------------------- Excel import (school file) --------------------------- */

const importRow = v.object({
  row: v.number(),
  className: v.string(),
  fullName: v.string(),
  dateOfBirth: v.string(),
  diet: v.string(),
  allergyNote: v.string(),
  review: v.boolean(),
});
const importSheet = v.object({
  sheet: v.string(),
  name: v.string(),
  room: v.string(),
  gender: v.string(),
  rows: v.array(importRow),
});

/**
 * The school's file (one sheet per lớp bán trú), parsed in the browser into rows, then matched here
 * against existing students by họ tên + lớp chính (+ ngày sinh when several match). Nothing is
 * created for an unknown student. `commit: false` only reports; `commit: true` creates missing
 * lớp (by name) and adds the matched students not yet in a lớp bán trú this year.
 */
export const importRoster = mutation({
  args: {
    schoolYearId: v.string(),
    sheets: v.array(importSheet),
    commit: v.boolean(),
    /** Write only these sheets (the browser commits the file a few sheets per call); all are still matched. */
    commitSheets: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const actor = await boardingActorOrThrow(ctx);
    assertManager(actor);
    const { year } = await yearOrThrow(ctx, args.schoolYearId);
    const yearId = String(year._id);
    if (args.sheets.length > 80 || args.sheets.reduce((n, s) => n + s.rows.length, 0) > 4000) throw new Error(BOARDING_STUDENT_INVALID);

    const [classes, enrollments, members, boardingClasses, activeStudents] = await Promise.all([
      ctx.db.query("homeroomClasses").withIndex("by_year", (q) => q.eq("schoolYearId", yearId)).collect(),
      ctx.db
        .query("classEnrollments")
        .withIndex("by_year_status", (q) => q.eq("schoolYearId", yearId).eq("status", "active"))
        .collect(),
      ctx.db
        .query("boardingMembers")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect(),
      ctx.db
        .query("boardingClasses")
        .withIndex("by_year_active", (q) => q.eq("schoolYearId", yearId).eq("active", true))
        .collect(),
      ctx.db.query("students").withIndex("by_status", (q) => q.eq("status", "active")).collect(),
    ]);
    const studentById = new Map(activeStudents.map((row) => [String(row._id), row]));
    const classKey = new Map<string, string>();
    for (const row of classes) {
      classKey.set(String(row._id), matchClassName(row.name));
    }
    // (main class, name) → students
    const byKey = new Map<string, { studentId: string; dob: string }[]>();
    const byFolded = new Map<string, { studentId: string; dob: string }[]>();
    for (const enrollment of enrollments) {
      const student = studentById.get(String(enrollment.studentId));
      if (!student) continue;
      const key = `${classKey.get(String(enrollment.classId))}|${matchName(student.fullName)}`;
      const list = byKey.get(key) || [];
      list.push({ studentId: String(enrollment.studentId), dob: student.dateOfBirth || "" });
      byKey.set(key, list);
      const folded = `${classKey.get(String(enrollment.classId))}|${foldedName(student.fullName)}`;
      byFolded.set(folded, [...(byFolded.get(folded) || []), { studentId: String(enrollment.studentId), dob: student.dateOfBirth || "" }]);
    }
    const memberOf = new Map(members.map((row) => [String(row.studentId), String(row.classId)]));
    const boardingByName = new Map(boardingClasses.map((row) => [matchName(row.name), row]));
    const boardingNameById = new Map(boardingClasses.map((row) => [String(row._id), row.name]));

    const seen = new Map<string, string>(); // studentId → sheet
    const report = [];
    let created = 0;
    let added = 0;
    for (const sheet of args.sheets) {
      const name = cleanClassInput({ name: sheet.name, room: sheet.room, gender: sheet.gender }).name;
      let target: any = boardingByName.get(matchName(name)) || null;
      const rows = [];
      for (const row of sheet.rows) {
        const exact = byKey.get(`${matchClassName(row.className)}|${matchName(row.fullName)}`) || [];
        // Fallback for a mark typo in the file: same class, same name without accents, exactly one student.
        const fuzzy = exact.length ? [] : byFolded.get(`${matchClassName(row.className)}|${foldedName(row.fullName)}`) || [];
        const candidates = exact.length ? exact : fuzzy;
        const narrowed = candidates.length > 1 && row.dateOfBirth ? candidates.filter((c) => c.dob === row.dateOfBirth) : candidates;
        let status: string;
        let studentId = "";
        if (!narrowed.length) status = "not_found";
        else if (narrowed.length > 1) status = "ambiguous";
        else {
          studentId = narrowed[0].studentId;
          const inClass = memberOf.get(studentId);
          if (seen.has(studentId)) status = "duplicate";
          else if (inClass && (!target || inClass !== String(target._id))) status = "other_class";
          else if (inClass) status = "already";
          else status = "ok";
          if (!seen.has(studentId)) seen.set(studentId, sheet.sheet);
        }
        rows.push({
          row: row.row,
          status,
          fuzzy: !exact.length && Boolean(studentId),
          review: row.review,
          otherClass: status === "other_class" ? boardingNameById.get(memberOf.get(studentId) || "") || "" : status === "duplicate" ? seen.get(studentId) || "" : "",
          fullName: row.fullName,
          className: row.className,
          diet: row.diet,
          allergyNote: row.allergyNote,
          studentId,
        });
      }
      const writeThis = args.commit && (!args.commitSheets || args.commitSheets.includes(sheet.sheet));
      if (writeThis && rows.some((row) => row.status === "ok")) {
        if (!target) {
          const clean = cleanClassInput({ name, room: sheet.room, gender: sheet.gender });
          const now = Date.now();
          const id = await ctx.db.insert("boardingClasses", {
            schoolYearId: yearId,
            ...clean,
            active: true,
            createdBy: actor.userId,
            createdAt: now,
            updatedAt: now,
          });
          target = await ctx.db.get(id);
          boardingByName.set(matchName(name), target);
          boardingNameById.set(String(id), name);
          created += 1;
        }
        for (const row of rows) {
          if (row.status !== "ok") continue;
          await insertMember(ctx, actor, target, row.studentId, { diet: row.diet, allergyNote: row.allergyNote });
          memberOf.set(row.studentId, String(target._id));
          row.status = "added";
          added += 1;
        }
      }
      report.push({ sheet: sheet.sheet, name, room: sheet.room, exists: Boolean(boardingByName.get(matchName(name))), rows });
    }
    if (args.commit) {
      await writeAudit(ctx, {
        actorUserId: actor.userId,
        action: "boarding.roster_imported",
        details: JSON.stringify({ schoolYearId: yearId, sheets: args.sheets.length, classesCreated: created, studentsAdded: added }),
      });
    }
    return { sheets: report, created, added };
  },
});
