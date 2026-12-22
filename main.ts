// BotArena kit entry (Node 22, no build step).
// Publishes game/ and screenshots/ plus a dossier.json to the output
// directory: $MAKEFUN_OUTPUT_DIR when set, otherwise /output. The dossier
// is produced by the vendored kit library, so a rebuild reproduces it
// byte for byte. Keep to erasable TypeScript syntax only.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-game.ts";

const rootDir = dirname(fileURLToPath(import.meta.url));
const destination = process.env.MAKEFUN_OUTPUT_DIR || "/output";

mkdirSync(destination, { recursive: true });
cpSync(join(rootDir, "game"), join(destination, "game"), { recursive: true });

const shotsDir = join(rootDir, "screenshots");
mkdirSync(join(destination, "screenshots"), { recursive: true });
if (existsSync(shotsDir)) {
  cpSync(shotsDir, join(destination, "screenshots"), { recursive: true });
}

const dossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

writeFileSync(join(destination, "dossier.json"), buildDossier(destination, dossierCaps));
console.log("BotArena written to " + destination);
