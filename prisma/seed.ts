import { PrismaClient } from "@prisma/client";
import { loadDump, resolveSeedMode, runSeed } from "./seed-lib";

// Runs on every Vercel deploy (`npm run build`). The default "safe" mode never
// deletes or overwrites existing rows, so admin CMS edits survive deploys.
// Intentional reset from data/portfolio-seed.json: `npm run db:seed:reset`
// (or SEED_MODE=overwrite). See prisma/seed-lib.ts for all modes.
const prisma = new PrismaClient();

async function main() {
  const mode = resolveSeedMode();
  console.log(
    `Seeding personal portfolio database from data/portfolio-seed.json (mode: ${mode})...`
  );
  await runSeed(prisma, loadDump(), mode);
  console.log("Seed complete.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
