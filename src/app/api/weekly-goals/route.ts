import { NextRequest, NextResponse } from "next/server";
import { ObjectId, type Document } from "mongodb";

import clientPromise from "@/lib/mongodb";
import { authenticateRequest, hasRequiredRole, schoolExists } from "@/lib/auth";
import { getCategoryScopeFilter } from "@/lib/category-scope";
import { parseCivilDate, resolveOperationalSchoolId } from "@/lib/planner";
import { getActivityWeek } from "@/lib/weekly-calendar";
import { reconcileActivitiesForConfirmedGoal, WeeklyGoalConflictError } from "@/lib/weekly-goal-confirmation";

const STAFF = ["super_admin", "admin", "educator"] as const;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const variants = (id: ObjectId) => [id, id.toHexString()];
const officialWeekStart = (date: string) => getActivityWeek(new Date(`${date}T12:00:00Z`)).weekStart;
const temporalState = (weekStart: string, now = new Date()) => {
  const current = getActivityWeek(now).weekStart;
  return weekStart < current ? "closed" : weekStart > current ? "future" : "current";
};

async function scope(request: NextRequest, body?: Record<string, unknown>) {
  const result = await authenticateRequest(request);
  if (!result.authenticated) return { error: bad("Não autenticado.", 401) };
  const { auth } = result;
  if (!hasRequiredRole(auth, [...STAFF, "student"])) return { error: bad("Sem permissão.", 403) };
  const requestedSchool = body?.schoolId ?? request.nextUrl.searchParams.get("schoolId");
  const schoolId = auth.role === "student" ? auth.schoolId : resolveOperationalSchoolId(auth, requestedSchool);
  if (!schoolId) return { error: bad(auth.role === "super_admin" ? "Selecione uma escola válida." : "Usuário sem escola.", 403) };
  const rawClassId = body?.classId ?? request.nextUrl.searchParams.get("classId");
  const classId = rawClassId ? ObjectId.isValid(String(rawClassId)) ? new ObjectId(String(rawClassId)) : null : null;
  if (rawClassId && !classId) return { error: bad("Turma inválida.") };
  return { auth, schoolId, classId };
}

export async function GET(request: NextRequest) {
  try {
    const access = await scope(request);
    if ("error" in access) return access.error;
    const requested = parseCivilDate(request.nextUrl.searchParams.get("weekStart"));
    if (!requested) return bad("Semana inválida.");
    const weekStart = officialWeekStart(requested);
    const db = (await clientPromise).db("supera_pontos");
    let effectiveClassId: ObjectId | null = access.classId ?? null;
    if (access.auth.role === "student") {
      const studentClass = await db.collection("classes").findOne({ schoolId: { $in: variants(access.schoolId) }, studentIds: { $in: variants(access.auth.userId) }, active: { $ne: false } }, { projection: { _id: 1 } });
      effectiveClassId = studentClass?._id instanceof ObjectId ? studentClass._id : null;
    }
    const filter: Document = { schoolId: { $in: variants(access.schoolId) }, weekStart };
    if (effectiveClassId) filter.classId = { $in: variants(effectiveClassId) };
    else filter.$or = [{ classId: null }, { classId: { $exists: false } }];
    let goal = await db.collection("weeklyGoals").findOne(filter);
    if (!goal && effectiveClassId) goal = await db.collection("weeklyGoals").findOne({ schoolId: { $in: variants(access.schoolId) }, weekStart, $or: [{ classId: null }, { classId: { $exists: false } }] });
    let items = goal?.items ?? [];
    if (access.auth.role === "student" && items.length) {
      const ledgers = await db.collection("weeklyScoreLedgers").find({ schoolId: access.schoolId, studentId: access.auth.userId, weekStart }).toArray();
      const quantities = new Map(ledgers.map((ledger) => [String(ledger.categoryId), Number(ledger.approvedQuantity ?? 0)]));
      items = items.map((item: Document) => ({ ...item, realized: quantities.get(String(item.categoryId)) ?? 0 }));
    }
    const period = temporalState(weekStart);
    const locked = period === "closed" || period === "current" && Boolean(goal);
    const awaitingFilter: Document = { schoolId: { $in: variants(access.schoolId) }, weekStart };
    if (effectiveClassId) {
      const classroom = await db.collection("classes").findOne({ _id: effectiveClassId, schoolId: { $in: variants(access.schoolId) } }, { projection: { studentIds: 1 } });
      const studentIds = (classroom?.studentIds ?? []).filter((id: unknown) => ObjectId.isValid(String(id))).map((id: unknown) => new ObjectId(String(id)));
      awaitingFilter.studentId = { $in: studentIds.flatMap(variants) };
    }
    const awaitingGoalActivities = goal ? 0 : await db.collection("activityRecords").countDocuments(awaitingFilter);
    const status = !goal ? period === "future" ? "future_editable" : period === "closed" ? "closed" : "not_configured" : locked ? "confirmed_locked" : "future_editable";
    return NextResponse.json({ weekStart, scope: effectiveClassId ? "class" : "school", status, locked, awaitingGoalActivities, goal: goal ? { id: String(goal._id), weekStart, classId: goal.classId ? String(goal.classId) : null, items, updatedAt: goal.updatedAt, updatedBy: goal.updatedBy ? String(goal.updatedBy) : null, confirmedAt: goal.confirmedAt ?? (locked ? goal.createdAt : null), confirmedBy: goal.confirmedBy ? String(goal.confirmedBy) : locked && goal.createdBy ? String(goal.createdBy) : null, history: goal.history ?? [] } : null });
  } catch (error) { console.error("Erro ao consultar meta semanal:", error); return bad("Erro interno ao consultar meta semanal.", 500); }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const access = await scope(request, body);
    if ("error" in access) return access.error;
    if (!hasRequiredRole(access.auth, STAFF)) return bad("Este perfil não pode configurar metas.", 403);
    if (!(await schoolExists(access.schoolId))) return bad("Escola não encontrada.", 404);
    const requested = parseCivilDate(body.weekStart);
    if (!requested) return bad("Semana inválida.");
    const weekStart = officialWeekStart(requested);
    const period = temporalState(weekStart);
    if (period === "closed") return bad("Semanas encerradas não podem receber ou alterar metas.", 409);
    if (period === "current" && body.confirmCurrentWeek !== true) return bad("Confirme explicitamente o bloqueio das metas da semana vigente.", 409);
    const client = await clientPromise;
    const db = client.db("supera_pontos");
    if (access.auth.role === "educator") {
      if (!access.classId) return bad("Educadores devem selecionar uma turma.", 403);
      const assigned = await db.collection("classes").findOne({ _id: access.classId, schoolId: { $in: variants(access.schoolId) }, educatorId: { $in: variants(access.auth.userId) }, active: { $ne: false } });
      if (!assigned) return bad("Turma não autorizada para este educador.", 403);
    } else if (access.classId) {
      const belongs = await db.collection("classes").findOne({ _id: access.classId, schoolId: { $in: variants(access.schoolId) }, active: { $ne: false } });
      if (!belongs) return bad("Turma não encontrada nesta unidade.", 404);
    }
    if (!Array.isArray(body.items) || body.items.length > 50) return bad("Informe metas válidas para as categorias.");
    const parsed = body.items.map((value) => {
      const row = value as Record<string, unknown>;
      return { categoryId: ObjectId.isValid(String(row.categoryId)) ? new ObjectId(String(row.categoryId)) : null, goal: Number(row.goal), unit: typeof row.unit === "string" ? row.unit.trim() : "" };
    });
    if (parsed.some((item) => !item.categoryId || !Number.isFinite(item.goal) || item.goal <= 0 || item.goal > 1_000_000 || !item.unit || item.unit.length > 60)) return bad("Cada meta precisa de categoria, valor positivo e unidade de medida.");
    if (new Set(parsed.map((item) => String(item.categoryId))).size !== parsed.length) return bad("Não repita categorias na mesma semana.");
    const categories = parsed.length ? await db.collection("categories").find({ $and: [getCategoryScopeFilter(access.schoolId), { _id: { $in: parsed.map((item) => item.categoryId!) } }] }).toArray() : [];
    if (categories.length !== parsed.length) return bad("Uma ou mais categorias não pertencem à escola.", 403);
    const names = new Map(categories.map((category) => [String(category._id), String(category.name ?? "")]));
    const items = parsed.map((item) => ({ categoryId: item.categoryId!, categoryName: names.get(String(item.categoryId)) ?? "", goal: item.goal, unit: item.unit }));
    const identity: Document = { schoolId: access.schoolId, weekStart, classId: access.classId ?? null };
    const school = await db.collection("schools").findOne({ _id: access.schoolId }, { projection: { companyId: 1 } });
    if (!school?.companyId || !ObjectId.isValid(String(school.companyId))) return bad("Empresa da unidade não identificada.", 409);
    const now = new Date();
    const session = client.startSession();
    let reconciliation = { creditedActivities: 0, creditedPoints: 0, pendingActivities: 0 };
    try {
      await session.withTransaction(async () => {
        const serialization = await db.collection("schools").updateOne({ _id: access.schoolId, active: { $ne: false } }, { $inc: { weeklyGoalMutationRevision: 1 } }, { session });
        if (serialization.matchedCount !== 1) throw new WeeklyGoalConflictError("A unidade foi alterada simultaneamente.");
        const previous = await db.collection("weeklyGoals").findOne(identity, { session });
        if (period === "current" && previous) throw new WeeklyGoalConflictError("As metas desta semana já estão confirmadas e bloqueadas.");
        if (period === "current" && access.classId) {
          const frozenSchoolGoal = await db.collection("weeklyGoals").findOne({ schoolId: { $in: variants(access.schoolId) }, weekStart, $or: [{ classId: null }, { classId: { $exists: false } }] }, { session, projection: { _id: 1 } });
          if (frozenSchoolGoal) throw new WeeklyGoalConflictError("Uma meta efetiva da unidade já está congelada para esta turma nesta semana.");
        }
        const update: Document = { $set: { items, updatedBy: access.auth.userId, updatedAt: now, ...(period === "current" ? { confirmedAt: now, confirmedBy: access.auth.userId, status: "confirmed" } : { status: "draft" }) }, $setOnInsert: { _id: new ObjectId(), schoolId: access.schoolId, weekStart, classId: access.classId ?? null, createdBy: access.auth.userId, createdAt: now } };
        if (previous) update.$push = { history: { items: previous.items ?? [], changedBy: access.auth.userId, changedAt: now } };
        const filter = previous ? { ...identity, _id: previous._id, updatedAt: previous.updatedAt } : { ...identity, _id: { $exists: false } };
        const saved = await db.collection("weeklyGoals").updateOne(filter, update, { upsert: !previous, session });
        if (previous && saved.matchedCount !== 1) throw new WeeklyGoalConflictError("As metas foram alteradas simultaneamente. Recarregue a página.");
        if (period === "current") reconciliation = await reconcileActivitiesForConfirmedGoal(db, { companyId: new ObjectId(String(school.companyId)), schoolId: access.schoolId, classId: access.classId ?? null, weekStart, items, actorId: access.auth.userId, now, session });
      });
    } finally { await session.endSession(); }
    return NextResponse.json({ message: period === "current" ? "Metas confirmadas e bloqueadas." : "Metas futuras salvas.", reconciliation, goal: { weekStart, classId: access.classId ? String(access.classId) : null, items: items.map((item) => ({ ...item, categoryId: String(item.categoryId) })), updatedBy: String(access.auth.userId), updatedAt: now, confirmedAt: period === "current" ? now : null, confirmedBy: period === "current" ? String(access.auth.userId) : null } });
  } catch (error) { console.error("Erro ao salvar meta semanal:", error); if (error instanceof WeeklyGoalConflictError) return bad(error.message, 409); return bad("Erro interno ao salvar meta semanal.", 500); }
}
