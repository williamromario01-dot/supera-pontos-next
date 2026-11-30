import { NextRequest, NextResponse } from "next/server";
import { ObjectId, type Document } from "mongodb";
import clientPromise from "@/lib/mongodb";
import { authenticateRequest } from "@/lib/auth";
import { resolveWeeklyReportSchool } from "@/lib/weekly-management-report-access";
import type { StudentCategoryMetric, StudentMetric, WeeklyReport } from "@/lib/weekly-management-report-types";

const DB_NAME = "supera_pontos";
const numberParam = (value: string | null, fallback: number, maximum: number) => Math.min(maximum, Math.max(1, Number.parseInt(value || "", 10) || fallback));
const total = (metrics: StudentCategoryMetric[], field: "realized" | "creditedPoints" | "pendingActivities" | "correctedActivities" | "rejectedActivities") => metrics.reduce((sum, metric) => sum + Number(metric[field] || 0), 0);

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const authenticated = await authenticateRequest(request);
  if (!authenticated.authenticated) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const access = resolveWeeklyReportSchool(authenticated.auth, request.nextUrl.searchParams.get("schoolId"));
  if (!access.allowed) return NextResponse.json({ error: access.error }, { status: access.status });
  const { id } = await context.params;
  if (!id || id.length > 100) return NextResponse.json({ error: "Relatório inválido." }, { status: 400 });

  const db = (await clientPromise).db(DB_NAME);
  const report = await db.collection<Document & { _id: string; schoolId: ObjectId }>("weeklyReports").findOne(
    { _id: id, schoolId: access.schoolId, status: "CLOSED" },
    { projection: { weekStart: 1, nextWeekStartAt: 1, studentMetrics: 1, categoryMetrics: 1, classMetrics: 1, educatorMetrics: 1 } },
  ) as unknown as Pick<WeeklyReport, "weekStart" | "studentMetrics" | "categoryMetrics" | "classMetrics" | "educatorMetrics"> & { nextWeekStartAt?: Date } | null;
  if (!report) return NextResponse.json({ error: "Relatório não encontrado." }, { status: 404 });

  const params = request.nextUrl.searchParams;
  const studentId = params.get("studentId") || "";
  const metrics = report.studentMetrics || [];
  if (studentId) {
    const student = metrics.find((item) => item.studentId === studentId);
    if (!student) return NextResponse.json({ error: "Aluno não encontrado no relatório." }, { status: 404 });
    return NextResponse.json({ studentId, categories: student.categoryMetrics || [] }, { headers: { "Cache-Control": "no-store" } });
  }

  const search = (params.get("search") || "").trim().toLocaleLowerCase("pt-BR");
  const classId = params.get("classId") || "";
  const educatorId = params.get("educatorId") || "";
  const categoryId = params.get("categoryId") || "";
  const status = params.get("status") || "ALL";
  const educatorClassIds = new Set(report.educatorMetrics.find((item) => item.educatorId === educatorId)?.classIds || []);
  const matchesStatus = (rows: StudentCategoryMetric[]) => status === "ALL" || rows.some((row) => status === "PENDING" ? Number(row.pendingActivities) > 0 : status === "CORRECTED" ? Number(row.correctedActivities) > 0 : status === "REJECTED" ? Number(row.rejectedActivities) > 0 : status === "APPROVED" ? Number(row.approvedActivities) > 0 : true);
  const filtered = metrics.filter((student) => {
    const rows = categoryId ? student.categoryMetrics.filter((row) => row.categoryId === categoryId) : student.categoryMetrics;
    return (!search || student.studentName.toLocaleLowerCase("pt-BR").includes(search))
      && (!classId || student.classIds.includes(classId))
      && (!educatorId || student.classIds.some((id) => educatorClassIds.has(id)))
      && (!categoryId || rows.length > 0)
      && matchesStatus(rows);
  }).sort((a, b) => a.studentName.localeCompare(b.studentName, "pt-BR"));

  const page = numberParam(params.get("page"), 1, 100000);
  const pageSize = numberParam(params.get("pageSize"), 20, 100);
  const pageItems = filtered.slice((page - 1) * pageSize, page * pageSize);
  const bonusStudentIds = pageItems.map((item) => item.studentId).filter(ObjectId.isValid).map((value) => new ObjectId(value));
  const bonusRows = bonusStudentIds.length ? await db.collection("pointEvents").aggregate<{ _id: ObjectId; points: number }>([
    { $match: { studentId: { $in: bonusStudentIds }, source: "special_bonus", createdAt: { $gte: new Date(`${report.weekStart}T00:00:00-03:00`), $lt: report.nextWeekStartAt || new Date(new Date(`${report.weekStart}T00:00:00-03:00`).getTime() + 7 * 86400000) } } },
    { $group: { _id: "$studentId", points: { $sum: "$points" } } },
  ]).toArray() : [];
  const bonuses = new Map(bonusRows.map((row) => [String(row._id), Number(row.points || 0)]));
  const students = pageItems.map((student: StudentMetric) => {
    const rows = categoryId ? student.categoryMetrics.filter((row) => row.categoryId === categoryId) : student.categoryMetrics;
    return { studentId: student.studentId, studentName: student.studentName, classIds: student.classIds, approvedQuantity: total(rows, "realized"), proportionalPoints: total(rows, "creditedPoints"), specialBonusPoints: bonuses.get(student.studentId) || 0, pendingActivities: total(rows, "pendingActivities") };
  });

  return NextResponse.json({
    students,
    pagination: { page, pageSize, total: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)) },
    filters: {
      classes: report.classMetrics.map((item) => ({ id: item.classId, name: item.className })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      educators: report.educatorMetrics.map((item) => ({ id: item.educatorId, name: item.educatorName })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      categories: report.categoryMetrics.map((item) => ({ id: item.categoryId, name: item.categoryName })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    },
  }, { headers: { "Cache-Control": "no-store" } });
}
