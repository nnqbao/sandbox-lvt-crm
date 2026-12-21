/**
 * Trợ lý (chat góc dưới, góp ý tập huấn 2026-12-21): answers by rules, never with AI. This query returns
 * the signed-in person's own data for one day — công tác (approved copies only), việc riêng, lỗi được
 * ghi nhận của chính họ, and the school's thực đơn. Công việc được giao come from work.listMine.
 */
import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { query } from "./_generated/server";
import { loadPublicDutiesOverlapping } from "./dutyRange";
import { dutyListTitle, dutyLocationLabel } from "./assignmentPolicy";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function vnDayBounds(date: string) {
  const start = Date.parse(`${date}T00:00:00+07:00`);
  return { start, end: start + 24 * 3600 * 1000 };
}

export const myDay = query({
  args: { date: v.string() },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    const user = userId ? await ctx.db.get(userId) : null;
    if (!user || user.status !== "active" || user.mustChangePassword) throw new Error("FORBIDDEN");
    if (!YMD.test(args.date)) throw new Error("INVALID_DATE");
    const me = String(user._id);
    const duties = (await loadPublicDutiesOverlapping(ctx, args.date, args.date))
      .filter((duty: any) => {
        if ((duty.participantUserIds || []).map(String).includes(me)) return true;
        if ((duty.unitUserIds || []).map(String).includes(me)) return true;
        return Boolean(user.departmentId && (duty.departmentIds || []).map(String).includes(String(user.departmentId)));
      })
      .map((duty: any) => ({
        title: dutyListTitle(duty),
        time: duty.allDay ? "Cả ngày" : [duty.startTime, duty.endTime].filter(Boolean).join(" – "),
        location: dutyLocationLabel(duty, []) || "",
      }))
      .sort((a: any, b: any) => a.time.localeCompare(b.time));
    const { start, end } = vnDayBounds(args.date);
    const todos = (
      await ctx.db
        .query("personalTodos")
        .withIndex("by_user_active_due", (q) => q.eq("userId", user._id).eq("active", true).gte("dueAt", start).lt("dueAt", end))
        .collect()
    ).map((todo) => ({ title: todo.title, done: Boolean(todo.completedAt), dueAt: todo.dueAt || 0 }));
    const faults = (await ctx.db.query("personnelFaults").withIndex("by_target", (q) => q.eq("targetUserId", me).eq("active", true)).collect())
      .filter((row) => row.violationDate === args.date)
      .map((row) => ({ reason: row.reason }));
    const menu = await ctx.db.query("boardingMenus").withIndex("by_date", (q) => q.eq("date", args.date)).first();
    return {
      date: args.date,
      name: user.name || "",
      duties,
      todos,
      faults,
      menu: menu ? { normal: menu.normal || "", buddhist: menu.buddhist || "", catholic: menu.catholic || "", dessert: menu.dessert || "" } : null,
    };
  },
});
