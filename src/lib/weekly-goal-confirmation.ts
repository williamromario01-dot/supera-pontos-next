import { ObjectId, type ClientSession, type Db, type Document } from "mongodb";

import { ACTIVITY_COLLECTIONS, type ActivityRecord, type WeeklyScoreLedger } from "./activity-persistence-types.ts";
import { buildWeeklyLedgerInsert } from "./activity-persistence.ts";
import { calculateProportionalPoints } from "./weekly-scoring.ts";

const variants = (id: ObjectId) => [id, id.toHexString()];

export class WeeklyGoalConflictError extends Error {}

export type WeeklyGoalItem = {
  categoryId: ObjectId;
  categoryName: string;
  goal: number;
  unit: string;
};

export async function reconcileActivitiesForConfirmedGoal(
  db: Pick<Db, "collection">,
  input: {
    companyId: ObjectId;
    schoolId: ObjectId;
    classId: ObjectId | null;
    weekStart: string;
    items: WeeklyGoalItem[];
    actorId: ObjectId;
    now: Date;
    session: ClientSession;
  },
): Promise<{ creditedActivities: number; creditedPoints: number; pendingActivities: number }> {
  const { schoolId, classId, weekStart, items, session, now } = input;
  let scopedStudentIds: ObjectId[] | null = null;
  if (classId) {
    const classroom = await db.collection("classes").findOne({
      _id: classId, schoolId: { $in: variants(schoolId) }, active: { $ne: false },
    }, { projection: { studentIds: 1 }, session });
    if (!classroom) throw new WeeklyGoalConflictError("Turma não encontrada para reconciliar as atividades.");
    scopedStudentIds = (Array.isArray(classroom.studentIds) ? classroom.studentIds : [])
      .filter((id: unknown) => ObjectId.isValid(String(id)))
      .map((id: unknown) => new ObjectId(String(id)));
  } else {
    // Class-specific goals keep precedence. A later school-wide confirmation must
    // not overwrite snapshots already frozen for those students.
    const classGoals = await db.collection("weeklyGoals").find({
      schoolId: { $in: variants(schoolId) }, weekStart, classId: { $ne: null },
    }, { projection: { classId: 1 }, session }).toArray();
    const classIds = classGoals.filter((goal) => ObjectId.isValid(String(goal.classId))).map((goal) => new ObjectId(String(goal.classId)));
    if (classIds.length) {
      const classes = await db.collection("classes").find({ _id: { $in: classIds }, schoolId: { $in: variants(schoolId) } }, { projection: { studentIds: 1 }, session }).toArray();
      const excluded = new Set(classes.flatMap((row) => Array.isArray(row.studentIds) ? row.studentIds : []).map(String));
      scopedStudentIds = (await db.collection("users").find({ schoolId: { $in: variants(schoolId) }, role: "student", active: { $ne: false } }, { projection: { _id: 1 }, session }).toArray())
        .filter((student) => !excluded.has(String(student._id))).map((student) => student._id as ObjectId);
    }
  }

  const activityFilter: Document = {
    schoolId: { $in: variants(schoolId) }, weekStart,
    categoryId: { $in: items.flatMap((item) => variants(item.categoryId)) },
  };
  if (scopedStudentIds) activityFilter.studentId = { $in: scopedStudentIds.flatMap(variants) };
  const activities = await db.collection<ActivityRecord>(ACTIVITY_COLLECTIONS.records)
    .find(activityFilter, { session }).toArray();
  const pendingActivities = activities.filter((activity) => activity.status === "pending").length;
  const eligible = activities.filter((activity) => activity.status === "approved" || activity.status === "corrected");
  const groups = new Map<string, ActivityRecord[]>();
  for (const activity of eligible) {
    const key = `${String(activity.studentId)}:${String(activity.categoryId)}`;
    groups.set(key, [...(groups.get(key) ?? []), activity]);
  }

  const categories = await db.collection("categories").find({
    _id: { $in: items.map((item) => item.categoryId) },
  }, { projection: { defaultPoints: 1 }, session }).toArray();
  const maximumByCategory = new Map(categories.map((row) => [String(row._id), Number(row.defaultPoints)]));
  let creditedPoints = 0;
  let creditedActivities = 0;

  for (const grouped of groups.values()) {
    const first = grouped[0];
    const item = items.find((candidate) => String(candidate.categoryId) === String(first.categoryId));
    if (!item) continue;
    const maximumPoints = maximumByCategory.get(String(first.categoryId));
    if (!Number.isSafeInteger(maximumPoints) || maximumPoints! < 0) {
      throw new WeeklyGoalConflictError(`A categoria ${item.categoryName} não possui conversão de pontos válida.`);
    }
    const ledgers = db.collection<WeeklyScoreLedger>(ACTIVITY_COLLECTIONS.ledgers);
    let ledger = await db.collection(ACTIVITY_COLLECTIONS.ledgers).findOne({
      schoolId: { $in: variants(schoolId) }, studentId: { $in: variants(first.studentId) },
      categoryId: { $in: variants(first.categoryId) }, weekStart,
    }, { session }) as WeeklyScoreLedger | null;
    if (ledger && (ledger.configurationSnapshot.targetQuantity !== item.goal
      || ledger.configurationSnapshot.maximumPoints !== maximumPoints)) {
      throw new WeeklyGoalConflictError(`Já existe snapshot congelado incompatível para ${item.categoryName}. Nenhuma pontuação foi alterada.`);
    }
    if (!ledger) {
      ledger = buildWeeklyLedgerInsert({
        companyId: first.companyId, schoolId: first.schoolId, studentId: first.studentId,
        categoryId: first.categoryId, weekStart: first.weekStart, weekEnd: first.weekEnd,
        configurationSnapshot: {
          schoolId: schoolId.toHexString(), categoryId: first.categoryId.toHexString(),
          targetQuantity: item.goal, maximumPoints: maximumPoints!, frozenAt: now,
        }, now,
      });
      await ledgers.insertOne(ledger, { session });
    }
    const approvedQuantity = grouped.reduce((total, activity) => total + Number(activity.approvedQuantity ?? 0), 0);
    const calculatedPoints = calculateProportionalPoints({ approvedQuantity, targetQuantity: item.goal, maximumPoints: maximumPoints! });
    const difference = calculatedPoints - ledger.creditedPoints;
    if (difference < 0) throw new WeeklyGoalConflictError(`A reconciliação reduziria pontos já creditados para ${item.categoryName}.`);
    if (difference > 0) {
      const changed = await ledgers.updateOne({ _id: ledger._id, revision: ledger.revision, creditedPoints: ledger.creditedPoints }, {
        $set: { approvedQuantity, calculatedPoints, creditedPoints: calculatedPoints, updatedAt: now }, $inc: { revision: 1 },
      }, { session });
      if (changed.matchedCount !== 1) throw new WeeklyGoalConflictError("O ledger semanal foi alterado simultaneamente.");
      const balance = await db.collection("users").updateOne({
        _id: first.studentId, companyId: { $in: variants(first.companyId) },
        schoolId: { $in: variants(schoolId) }, role: "student", active: { $ne: false },
      }, { $inc: { points: difference }, $set: { updatedAt: now } }, { session });
      if (balance.matchedCount !== 1) throw new WeeklyGoalConflictError("Não foi possível atualizar o saldo do aluno.");
      await db.collection("pointEvents").insertOne({
        _id: new ObjectId(), studentId: first.studentId, categoryId: first.categoryId,
        educatorId: input.actorId, points: difference, createdAt: now,
        companyId: first.companyId, schoolId, source: "weekly_goal_backfill",
        weeklyScoreLedgerId: ledger._id,
        idempotencyKey: `weekly-goal:${schoolId}:${classId ?? "school"}:${weekStart}:${ledger._id}`,
        compensating: false,
      }, { session });
      creditedPoints += difference;
      creditedActivities += grouped.length;
    }
  }
  return { creditedActivities, creditedPoints, pendingActivities };
}
