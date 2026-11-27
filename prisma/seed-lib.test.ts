// Run with: npm run test:seed  (node:test via tsx, no database needed)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolveSeedMode,
  runSeed,
  type SeedClient,
  type SeedDump,
  type SeedProject,
} from "./seed-lib";

type Row = Record<string, unknown> & { id: string };

/** Minimal in-memory stand-in for the Prisma delegates used by runSeed. */
function makeTable(keyField: string) {
  const rows = new Map<string, Row>();
  let nextId = 1;
  const keyOf = (where: Record<string, unknown>) => String(where[keyField]);
  return {
    rows,
    delegate: {
      async count() {
        return rows.size;
      },
      async findUnique({ where }: { where: Record<string, unknown> }) {
        return rows.get(keyOf(where)) ?? null;
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const key = String(data[keyField]);
        if (rows.has(key)) throw new Error(`unique violation on ${key}`);
        const row = { id: `id${nextId++}`, ...data };
        rows.set(key, row);
        return row;
      },
      async update({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) {
        const row = rows.get(keyOf(where));
        if (!row) throw new Error("record not found");
        Object.assign(row, data);
        return row;
      },
      async deleteMany({
        where,
      }: {
        where: Record<string, { notIn: string[] }>;
      }) {
        const keep = new Set(where[keyField].notIn);
        let count = 0;
        for (const key of [...rows.keys()]) {
          if (!keep.has(key)) {
            rows.delete(key);
            count++;
          }
        }
        return { count };
      },
      async upsert() {
        throw new Error("upsert should not be used by the seed");
      },
    },
  };
}

function makeDb() {
  const project = makeTable("slug");
  const setting = makeTable("key");
  const siteContent = makeTable("section");
  const client = {
    project: project.delegate,
    setting: setting.delegate,
    siteContent: siteContent.delegate,
  } as unknown as SeedClient;
  return { client, project, setting, siteContent };
}

function seedProject(slug: string, title: string): SeedProject {
  return {
    title,
    slug,
    shortDesc: "short",
    longDesc: "long",
    techStack: ["ts"],
    features: [],
    screenshots: [],
    thumbnail: null,
    githubUrl: null,
    liveUrl: null,
    status: "live",
    featured: false,
    accentColor: "#000",
    architecture: {},
    category: "web",
    order: 1,
  };
}

const dump: SeedDump = {
  projects: [seedProject("alpha", "Alpha (seed)"), seedProject("beta", "Beta (seed)")],
  settings: [
    { key: "siteName", value: "Seed name" },
    { key: "newKey", value: "Seed value" },
  ],
  siteContent: [
    { section: "about", data: { text: "seed about" } },
    { section: "faq", data: [] },
  ],
};

const quiet = () => {};

test("fresh database: safe mode bootstraps everything", async () => {
  const db = makeDb();
  const r = await runSeed(db.client, dump, "safe", quiet);
  assert.equal(db.project.rows.size, 2);
  assert.equal(db.setting.rows.size, 2);
  assert.equal(db.siteContent.rows.size, 2);
  assert.equal(r.projectsCreated, 2);
  assert.equal(r.projectsDeleted, 0);
});

async function populatedDb() {
  const db = makeDb();
  await runSeed(db.client, dump, "safe", quiet);
  // Simulate admin CMS edits after the first deploy.
  db.project.rows.get("alpha")!.title = "Alpha (edited in CMS)";
  db.project.rows.delete("beta"); // deleted via CMS
  await db.project.delegate.create({ data: { slug: "cms-only", title: "Added in CMS" } });
  db.setting.rows.get("siteName")!.value = "CMS name";
  db.setting.rows.delete("newKey");
  db.siteContent.rows.get("about")!.data = "cms about";
  return db;
}

test("safe mode never deletes, overwrites or resurrects projects", async () => {
  const db = await populatedDb();
  const r = await runSeed(db.client, dump, "safe", quiet);
  assert.deepEqual([...db.project.rows.keys()].sort(), ["alpha", "cms-only"]);
  assert.equal(db.project.rows.get("alpha")!.title, "Alpha (edited in CMS)");
  assert.equal(r.projectsDeleted, 0);
  assert.equal(r.projectsCreated, 0);
  // Existing settings/content untouched; missing setting re-inserted.
  assert.equal(db.setting.rows.get("siteName")!.value, "CMS name");
  assert.equal(db.setting.rows.get("newKey")!.value, "Seed value");
  assert.equal(db.siteContent.rows.get("about")!.data, "cms about");
  assert.equal(r.settingsUpdated + r.contentUpdated, 0);
});

test("insert-missing mode adds missing seed projects without touching others", async () => {
  const db = await populatedDb();
  const r = await runSeed(db.client, dump, "insert-missing", quiet);
  assert.deepEqual([...db.project.rows.keys()].sort(), ["alpha", "beta", "cms-only"]);
  assert.equal(db.project.rows.get("alpha")!.title, "Alpha (edited in CMS)");
  assert.equal(r.projectsCreated, 1);
  assert.equal(r.projectsDeleted, 0);
  assert.equal(db.setting.rows.get("siteName")!.value, "CMS name");
});

test("overwrite mode resets to the seed file (explicit opt-in)", async () => {
  const db = await populatedDb();
  const r = await runSeed(db.client, dump, "overwrite", quiet);
  assert.deepEqual([...db.project.rows.keys()].sort(), ["alpha", "beta"]);
  assert.equal(db.project.rows.get("alpha")!.title, "Alpha (seed)");
  assert.equal(r.projectsDeleted, 1);
  assert.equal(db.setting.rows.get("siteName")!.value, "Seed name");
  assert.equal(db.siteContent.rows.get("about")!.data, JSON.stringify({ text: "seed about" }));
});

test("resolveSeedMode defaults to safe and honours flags/env", () => {
  assert.equal(resolveSeedMode([], {}), "safe");
  assert.equal(resolveSeedMode(["--overwrite"], {}), "overwrite");
  assert.equal(resolveSeedMode(["--reset"], {}), "overwrite");
  assert.equal(resolveSeedMode(["--insert-missing"], {}), "insert-missing");
  assert.equal(resolveSeedMode([], { SEED_MODE: "overwrite" }), "overwrite");
  assert.equal(resolveSeedMode([], { SEED_MODE: "Reset" }), "overwrite");
  assert.equal(resolveSeedMode([], { SEED_MODE: "" }), "safe");
  assert.throws(() => resolveSeedMode([], { SEED_MODE: "wipe" }));
});
