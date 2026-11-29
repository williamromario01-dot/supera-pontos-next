import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ObjectId } from "mongodb";

import { loadRoute } from "./helpers/load-route.mjs";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("manual point launches remain available in legacy and automatic school modes", async () => {
  const route = await read("src/app/api/points/route.ts");

  assert.doesNotMatch(route, /requireSchoolScoringMode/);
  assert.doesNotMatch(route, /WRONG_SCORING_ENGINE/);
  assert.match(route, /source: specialPointBonus \? "special_bonus" : "manual"/);
});

test("automatic submissions and approvals remain restricted to automatic mode", async () => {
  const submission = await read("src/lib/activity-submission-service.ts");
  const approval = await read("src/lib/activity-approval-service.ts");

  assert.match(submission, /requireSchoolScoringMode\(db, input\.schoolId, "automatic"/);
  assert.match(approval, /requireSchoolScoringMode\(db, input\.schoolId, "automatic"/);
});

test("manual scoring keeps authorization, tenant scope, categories and atomic balance updates", async () => {
  const route = await read("src/app/api/points/route.ts");

  assert.match(route, /ALLOWED_ROLES = \["super_admin", "admin", "educator"\]/);
  assert.match(route, /sameId\(student\.schoolId, effectiveSchoolId\)/);
  assert.match(route, /categoryBelongsToSchool\(category, effectiveSchoolId\)/);
  assert.match(route, /session\.withTransaction/);
  assert.match(route, /\$inc: \{ points \}/);
});

const sameId = (left, right) => String(left) === String(right);

function matches(document, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = document[key];
    if (expected && typeof expected === "object" && !(expected instanceof ObjectId)) {
      if ("$ne" in expected) return !sameId(actual, expected.$ne);
    }
    return sameId(actual, expected);
  });
}

function apiFixture({ role, mode, bookState }) {
  const companyId = new ObjectId();
  const schoolId = new ObjectId();
  const actorId = new ObjectId();
  const studentId = new ObjectId();
  const categoryId = new ObjectId();
  const customCategoryId = new ObjectId();
  const auth = {
    role,
    schoolId,
    userId: actorId,
    user: { _id: actorId, companyId, schoolId, role, name: role === "admin" ? "Admin" : "Educador" },
  };
  const data = {
    users: [{ _id: studentId, companyId, schoolId, role: "student", active: true, points: 0, name: "Aluno P0" }],
    schools: [{ _id: schoolId, companyId, active: true, scoringMode: mode }],
    categories: [
      { _id: categoryId, schoolId, active: true, name: "Participacao" },
      { _id: customCategoryId, schoolId, active: true, name: "Categoria personalizada", custom: true },
    ],
    pointEvents: [],
    categoryOverrides: [],
    studentBookAssignments: bookState === "none" ? [] : [{
      _id: new ObjectId(), companyId, schoolId, studentId, active: bookState === "active",
      status: bookState, dueAt: bookState === "overdue" ? new Date("2020-01-01T00:00:00Z") : null,
    }],
    activityRecords: [],
  };
  const db = {
    collection(name) {
      assert.ok(name in data, `unexpected collection ${name}`);
      return {
        findOne: async (filter) => data[name].find((row) => matches(row, filter)) ?? null,
        insertOne: async (document) => {
          data[name].push({ _id: document._id ?? new ObjectId(), ...document });
          return { insertedId: document._id };
        },
        updateOne: async (filter, update) => {
          const document = data[name].find((row) => matches(row, filter));
          if (!document) return { matchedCount: 0, modifiedCount: 0 };
          Object.assign(document, update.$set ?? {});
          for (const [key, value] of Object.entries(update.$inc ?? {})) document[key] = Number(document[key] ?? 0) + value;
          return { matchedCount: 1, modifiedCount: 1 };
        },
      };
    },
  };
  const client = {
    db: () => db,
    startSession: () => ({ withTransaction: async (operation) => operation(), endSession: async () => {} }),
  };
  const route = loadRoute("src/app/api/points/route.ts", {
    "@/lib/mongodb": { __esModule: true, default: Promise.resolve(client) },
    "@/lib/auth": {
      authenticateRequest: async () => ({ authenticated: true, auth }),
      getSchoolObjectId: (value) => ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : null,
      hasRequiredRole: (current, roles) => roles.includes(current.role),
      schoolExists: async (id) => data.schools.some((school) => sameId(school._id, id)),
    },
    "@/lib/category-scope": { categoryBelongsToSchool: (category, id) => sameId(category.schoolId, id) },
    "@/lib/category-management": {
      lockCategorySchool: async () => {},
      categoryOverride: async () => null,
      isSharedCategory: () => false,
      CategoryConflict: class CategoryConflict extends Error {},
    },
    "@/lib/schools": { isSchoolArchived: () => false },
    "@/lib/subscription-access": {
      getOperationalAccessForAuth: async () => ({ canPerformOperationalMutation: true }),
      subscriptionPastDueResponseForAccess: () => ({ error: "subscription" }),
    },
    "@/lib/school-scoring-mode": {
      resolveSpecialPointBonusIdempotencyKey: () => null,
      SpecialPointBonusValidationError: class SpecialPointBonusValidationError extends Error {},
    },
  });
  const request = (overrides = {}) => ({
    headers: new Headers(),
    json: async () => ({ studentId: String(studentId), categoryId: String(categoryId), points: 50, ...overrides }),
  });
  return { auth, categoryId, companyId, customCategoryId, data, request, route, schoolId, studentId };
}

for (const role of ["educator", "admin"]) {
  for (const mode of ["legacy", "automatic"]) {
    for (const bookState of ["none", "active"]) {
      test(`${role} launches manual points with ${bookState} books and ${mode} scoring`, async () => {
        const fixture = apiFixture({ role, mode, bookState });
        const assignmentsBefore = JSON.stringify(fixture.data.studentBookAssignments);
        const response = await fixture.route.POST(fixture.request());
        assert.equal(response.status, 201, await response.text());
        assert.equal(fixture.data.users[0].points, 50);
        assert.equal(fixture.data.pointEvents.length, 1);
        assert.equal(fixture.data.pointEvents[0].source, "manual");
        assert.equal(String(fixture.data.pointEvents[0].companyId), String(fixture.companyId));
        assert.equal(String(fixture.data.pointEvents[0].schoolId), String(fixture.schoolId));
        assert.equal(JSON.stringify(fixture.data.studentBookAssignments), assignmentsBefore, "manual points must not mutate book progression");
        assert.equal(fixture.data.activityRecords.length, 0, "manual points must not invent automatic activities");
      });
    }
  }
}

for (const bookState of ["completed", "overdue", "inactive"]) {
  test(`manual points remain available when the student's book is ${bookState}`, async () => {
    const fixture = apiFixture({ role: "educator", mode: "automatic", bookState });
    const response = await fixture.route.POST(fixture.request({ points: 25 }));
    assert.equal(response.status, 201, await response.text());
    assert.equal(fixture.data.users[0].points, 25);
  });
}

test("manual points accept traditional values, extras and custom categories without approval", async () => {
  const fixture = apiFixture({ role: "educator", mode: "automatic", bookState: "none" });
  for (const points of [50, 25, 5, 17]) {
    const response = await fixture.route.POST(fixture.request({
      categoryId: String(points === 17 ? fixture.customCategoryId : fixture.categoryId),
      points,
    }));
    assert.equal(response.status, 201, await response.text());
  }
  assert.equal(fixture.data.users[0].points, 97);
  assert.deepEqual(fixture.data.pointEvents.map((event) => event.points), [50, 25, 5, 17]);
  assert.ok(fixture.data.pointEvents.every((event) => event.source === "manual"));
});

test("two legitimate manual launches create exactly two events and the exact resulting balance", async () => {
  const fixture = apiFixture({ role: "admin", mode: "automatic", bookState: "none" });
  assert.equal((await fixture.route.POST(fixture.request({ points: 5 }))).status, 201);
  assert.equal((await fixture.route.POST(fixture.request({ points: 5 }))).status, 201);
  assert.equal(fixture.data.pointEvents.length, 2);
  assert.equal(fixture.data.users[0].points, 10);
});

test("manual point API preserves school isolation", async () => {
  const fixture = apiFixture({ role: "educator", mode: "automatic", bookState: "none" });
  fixture.data.users[0].schoolId = new ObjectId();
  const response = await fixture.route.POST(fixture.request());
  assert.equal(response.status, 403);
  assert.equal(fixture.data.users[0].points, 0);
  assert.equal(fixture.data.pointEvents.length, 0);
});
