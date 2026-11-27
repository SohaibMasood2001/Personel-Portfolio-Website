import { readFileSync } from "fs";
import { join } from "path";
import type { PrismaClient } from "@prisma/client";
import { DEFAULT_GUARDRAILS_BY_SLUG } from "../src/lib/product-guardrails";

export type SeedProject = {
  title: string;
  slug: string;
  shortDesc: string;
  longDesc: string;
  techStack: string[] | string;
  features: unknown[] | string;
  screenshots: string[] | string;
  thumbnail: string | null;
  githubUrl: string | null;
  liveUrl: string | null;
  demoVideoUrl?: string | null;
  proofAsset?: string | null;
  guardrails?: string[] | string;
  status: string;
  featured: boolean;
  accentColor: string;
  architecture: unknown;
  category: string;
  order: number;
};

export type SeedDump = {
  projects: SeedProject[];
  settings: { key: string; value: string }[];
  siteContent: { section: string; data: unknown }[];
};

/**
 * - `safe` (default, used by `npm run build` on every deploy): never deletes and
 *   never updates existing rows. Projects are only inserted when the Project
 *   table is empty (fresh database bootstrap), so projects removed via the
 *   admin CMS are not resurrected. Missing settings / site-content sections
 *   are inserted; existing ones are left untouched.
 * - `insert-missing`: like `safe`, but also inserts any seed project whose slug
 *   is not in the database. Existing rows are still never updated or deleted.
 * - `overwrite`: intentional reset. Upserts everything from the seed file
 *   (overwriting CMS edits) and deletes projects not present in the seed file.
 */
export type SeedMode = "safe" | "insert-missing" | "overwrite";

export type SeedClient = Pick<PrismaClient, "project" | "setting" | "siteContent">;

export type SeedResult = {
  mode: SeedMode;
  projectsCreated: number;
  projectsUpdated: number;
  projectsSkipped: number;
  projectsDeleted: number;
  settingsCreated: number;
  settingsUpdated: number;
  contentCreated: number;
  contentUpdated: number;
};

const SEED_MODES: readonly SeedMode[] = ["safe", "insert-missing", "overwrite"];

export function resolveSeedMode(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env
): SeedMode {
  if (argv.includes("--overwrite") || argv.includes("--reset")) return "overwrite";
  if (argv.includes("--insert-missing")) return "insert-missing";
  const raw = (env.SEED_MODE ?? "").trim().toLowerCase();
  if (!raw) return "safe";
  if (raw === "reset") return "overwrite";
  if ((SEED_MODES as readonly string[]).includes(raw)) return raw as SeedMode;
  throw new Error(
    `Unknown SEED_MODE "${env.SEED_MODE}". Expected one of: ${SEED_MODES.join(", ")}.`
  );
}

export function loadDump(): SeedDump {
  const path = join(__dirname, "..", "data", "portfolio-seed.json");
  return JSON.parse(readFileSync(path, "utf8")) as SeedDump;
}

function asJsonString(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function projectRow(project: SeedProject) {
  const guardrails =
    project.guardrails ?? DEFAULT_GUARDRAILS_BY_SLUG[project.slug] ?? [];
  return {
    title: project.title,
    slug: project.slug,
    shortDesc: project.shortDesc,
    longDesc: project.longDesc,
    techStack: asJsonString(project.techStack),
    features: asJsonString(project.features),
    screenshots: asJsonString(project.screenshots ?? []),
    thumbnail: project.thumbnail,
    githubUrl: null as string | null,
    liveUrl: project.liveUrl,
    demoVideoUrl: project.demoVideoUrl ?? null,
    proofAsset: project.proofAsset ?? null,
    guardrails: asJsonString(guardrails),
    status: project.status,
    featured: project.featured,
    accentColor: project.accentColor,
    architecture: asJsonString(project.architecture),
    category: project.category,
    order: project.order,
  };
}

export async function runSeed(
  prisma: SeedClient,
  dump: SeedDump,
  mode: SeedMode,
  log: (msg: string) => void = console.log
): Promise<SeedResult> {
  const result: SeedResult = {
    mode,
    projectsCreated: 0,
    projectsUpdated: 0,
    projectsSkipped: 0,
    projectsDeleted: 0,
    settingsCreated: 0,
    settingsUpdated: 0,
    contentCreated: 0,
    contentUpdated: 0,
  };
  const overwrite = mode === "overwrite";

  // --- Projects ---
  if (overwrite) {
    const dumpSlugs = dump.projects.map((p) => p.slug);
    const deleted = await prisma.project.deleteMany({
      where: { slug: { notIn: dumpSlugs } },
    });
    result.projectsDeleted = deleted.count;
    if (deleted.count > 0) {
      log(`  Removed ${deleted.count} project(s) not in the seed file.`);
    }
  }

  const insertProjects =
    overwrite ||
    mode === "insert-missing" ||
    (await prisma.project.count()) === 0;

  if (!insertProjects) {
    result.projectsSkipped = dump.projects.length;
    log("  Projects already exist; leaving them untouched.");
  } else {
    for (const project of dump.projects) {
      const row = projectRow(project);
      const existing = await prisma.project.findUnique({
        where: { slug: project.slug },
        select: { id: true },
      });
      if (!existing) {
        await prisma.project.create({ data: row });
        result.projectsCreated++;
        log(`  Project created: ${project.title}`);
      } else if (overwrite) {
        await prisma.project.update({ where: { slug: project.slug }, data: row });
        result.projectsUpdated++;
        log(`  Project overwritten: ${project.title}`);
      } else {
        result.projectsSkipped++;
      }
    }
  }

  // --- Settings ---
  for (const setting of dump.settings) {
    const existing = await prisma.setting.findUnique({
      where: { key: setting.key },
      select: { id: true },
    });
    if (!existing) {
      await prisma.setting.create({
        data: { key: setting.key, value: setting.value },
      });
      result.settingsCreated++;
    } else if (overwrite) {
      await prisma.setting.update({
        where: { key: setting.key },
        data: { value: setting.value },
      });
      result.settingsUpdated++;
    }
  }

  // --- Site content ---
  for (const row of dump.siteContent) {
    const data = asJsonString(row.data);
    const existing = await prisma.siteContent.findUnique({
      where: { section: row.section },
      select: { id: true },
    });
    if (!existing) {
      await prisma.siteContent.create({ data: { section: row.section, data } });
      result.contentCreated++;
    } else if (overwrite) {
      await prisma.siteContent.update({
        where: { section: row.section },
        data: { data },
      });
      result.contentUpdated++;
    }
  }

  log(
    `  Projects: ${result.projectsCreated} created, ${result.projectsUpdated} overwritten, ` +
      `${result.projectsSkipped} left untouched, ${result.projectsDeleted} deleted`
  );
  log(
    `  Settings: ${result.settingsCreated} created, ${result.settingsUpdated} overwritten; ` +
      `content sections: ${result.contentCreated} created, ${result.contentUpdated} overwritten`
  );
  return result;
}
