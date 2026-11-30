import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcryptjs";
import { MongoClient, ObjectId } from "mongodb";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { chromium } from "@playwright/test";

if (process.env.NODE_ENV === "production") throw new Error("Homologação não pode usar produção.");
const baseURL = "http://127.0.0.1:3400";
const outputDir = path.join(process.cwd(), "artifacts", "activity-report-expansion");
await mkdir(outputDir, { recursive: true });
const repl = await MongoMemoryReplSet.create({ binary: { downloadDir: path.join(process.cwd(), "node_modules", ".cache", "mongodb-memory-server") }, replSet: { count: 1, storageEngine: "wiredTiger" }, instanceOpts: [{ dbName: "supera_pontos" }] });
const uri = repl.getUri("supera_pontos");
if (!uri.startsWith("mongodb://127.0.0.1:")) throw new Error("Mongo de homologação deve ser local.");
const mongo = new MongoClient(uri); await mongo.connect(); const db = mongo.db("supera_pontos");
const company = new ObjectId(), school = new ObjectId(), admin = new ObjectId(), educator = new ObjectId(), student = new ObjectId(), classId = new ObjectId(), category = new ObjectId();
const password = crypto.randomBytes(18).toString("base64url"), passwordHash = await bcrypt.hash(password, 10), now = new Date();
await db.collection("companies").insertOne({ _id: company, tradeName: "Empresa Visual", active: true, billingExemption: true });
await db.collection("schools").insertOne({ _id: school, companyId: company, name: "Unidade Visual", active: true });
await db.collection("users").insertMany([{ _id: admin, companyId: company, schoolId: school, name: "Administrador Visual", email: "admin.activity-report@homolog.local", passwordHash, role: "admin", active: true }, { _id: educator, companyId: company, schoolId: school, name: "Educador Visual", email: "educator.activity-report@homolog.local", passwordHash, role: "educator", active: true }, { _id: student, companyId: company, schoolId: school, name: "Ana Alfabética", email: "student.activity-report@homolog.local", passwordHash, role: "student", active: true, points: 50 }]);
const group = { students: 1, studentsWithRecords: 1, pedagogicalCoveragePercentage: 100, goalReachedStudents: 1, comparableStudents: 1, evolvedStudents: 1, maintainedStudents: 0, declinedStudents: 0, approvedQuantity: 8, creditedPoints: 80, approvedActivities: 1, pendingActivities: 1, correctedActivities: 1, rejectedActivities: 1 };
const categoryMetric = { categoryId: String(category), categoryName: "Categoria Personalizada Visual", goal: 10, realized: 8, performancePercentage: 80, goalReached: false, applicable: true, previousRealized: 5, previousPerformancePercentage: 50, evolutionStatus: "EVOLVED", evolutionDeltaPercentagePoints: 30, creditedPoints: 80, approvedActivities: 1, pendingActivities: 1, correctedActivities: 1, rejectedActivities: 1 };
await db.collection("weeklyReports").insertOne({ _id: `${school}:2026-11-16`, companyId: company, schoolId: school, companyName: "Empresa Visual", schoolName: "Unidade Visual", weekStart: "2026-11-16", weekEnd: "2026-11-22", periodStartAt: new Date("2026-11-16T03:00:00Z"), nextWeekStartAt: new Date("2026-11-23T03:00:00Z"), closedAt: now, status: "CLOSED", reportVersion: 2, generatedBy: "automatic", timezone: "America/Sao_Paulo", scoringMode: "automatic", summary: { activeStudents: 1, activeEducators: 1, activeClasses: 1, pointsAwarded: 80, specialBonusPoints: 100, approvedQuantity: 8, pendingActivities: 1, correctedActivities: 1, rejectedActivities: 1, pointsRedeemed: 0, redemptions: 0, comparableStudents: 1, evolvedStudents: 1, maintainedStudents: 0, declinedStudents: 0, insufficientDataStudents: 0, evolvedAmongAllActiveStudentsPercentage: 100, evolvedAmongComparableStudentsPercentage: 100, studentsWithPedagogicalRecords: 1, studentsWithoutPedagogicalRecords: 0, pedagogicalCoveragePercentage: 100 }, studentMetrics: [{ studentId: String(student), studentName: "Ana Alfabética", classIds: [String(classId)], classNames: ["Turma Visual"], categoryMetrics: [categoryMetric], goalReached: false, evolutionStatus: "EVOLVED", hasPedagogicalRecords: true, performancePercentage: 80, previousPerformancePercentage: 50, evolutionDeltaPercentagePoints: 30 }], categoryMetrics: [{ categoryId: String(category), categoryName: "Categoria Personalizada Visual", weeklyGoal: 10, ...group }], educatorMetrics: [{ educatorId: String(educator), educatorName: "Educador Visual", classIds: [String(classId)], classNames: ["Turma Visual"], categoriesWorked: 1, recordCount: 4, ...group }], classMetrics: [{ classId: String(classId), className: "Turma Visual", educatorId: String(educator), educatorName: "Educador Visual", ...group }], attendanceMetrics: { available: false }, referralMetrics: { available: true, total: 0, byStatus: {}, byAttendanceStatus: {} }, salesMetrics: { available: false }, redemptionMetrics: { available: true, count: 0, pointsSpent: 0, items: [] }, inventoryMetrics: { available: true, snapshotOnly: true, movementAvailable: false, lowStockAvailable: false, products: [], outOfStockProducts: 0 } });
await db.collection("pointEvents").insertOne({ _id: new ObjectId(), studentId: student, schoolId: school, companyId: company, source: "special_bonus", points: 100, createdAt: new Date("2026-11-18T12:00:00Z") });

const server = spawn(process.execPath, [path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next"), "start", "--hostname", "127.0.0.1", "--port", "3400"], { cwd: process.cwd(), env: { ...process.env, MONGODB_URI: uri, APP_URL: baseURL }, stdio: "ignore" });
let browser;
try {
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(baseURL)).ok) break; } catch {} await new Promise((resolve) => setTimeout(resolve, 1000)); }
  browser = await chromium.launch({ headless: true });
  for (const device of [{ name: "mobile", viewport: { width: 390, height: 844 } }, { name: "desktop", viewport: { width: 1440, height: 1000 } }]) {
    const context = await browser.newContext({ viewport: device.viewport, locale: "pt-BR", timezoneId: "America/Sao_Paulo" }); const page = await context.newPage(); let detailRequests = 0;
    page.on("request", (request) => { if (request.url().includes("/activities?")) detailRequests += 1; });
    await page.goto(baseURL); await page.getByRole("button", { name: /^Administrador\b/i }).click(); await page.locator("#email").fill("admin.activity-report@homolog.local"); await page.locator("#password").fill(password); const loginResponse = page.waitForResponse((response) => response.url().endsWith("/api/auth/login") && response.request().method() === "POST"); await page.getByRole("button", { name: /Entrar no Sistema/i }).click(); if (!(await loginResponse).ok()) throw new Error("Login da homologação falhou.");
    await page.goto(`${baseURL}/management-reports`); const heading = page.getByRole("heading", { name: "Atividades pedagógicas" }); await heading.waitFor(); const activitySection = heading.locator("xpath=ancestor::section");
    const toggle = activitySection.getByRole("button", { name: "Expandir atividades pedagógicas" }); if (await toggle.getAttribute("aria-expanded") !== "false" || detailRequests !== 0) throw new Error("Detalhes foram carregados antes da expansão.");
    await page.screenshot({ path: path.join(outputDir, `${device.name}-closed.png`), fullPage: true }); await toggle.click(); await activitySection.getByRole("button", { name: /Ana Alfabética/ }).waitFor();
    await activitySection.getByLabel("Pesquisar aluno").fill("Ana"); await activitySection.getByLabel("Filtrar turma").selectOption(String(classId)); await activitySection.getByLabel("Filtrar educador").selectOption(String(educator)); await activitySection.getByLabel("Filtrar categoria").selectOption(String(category)); await activitySection.getByLabel("Filtrar situação").selectOption("PENDING");
    await activitySection.getByRole("button", { name: /Ana Alfabética/ }).click(); await activitySection.getByRole("heading", { name: "Categoria Personalizada Visual" }).waitFor();
    const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth })); if (layout.scrollWidth > layout.width + 1) throw new Error(`Overflow em ${device.name}: ${JSON.stringify(layout)}`);
    await page.screenshot({ path: path.join(outputDir, `${device.name}-expanded.png`), fullPage: true }); await context.close();
  }
  console.log(JSON.stringify({ desktop: true, mobile: true, lazyLoading: true, filters: true, secondLevel: true, outputDir }));
} finally { if (browser) await browser.close(); server.kill(); await mongo.close(); await repl.stop(); }
