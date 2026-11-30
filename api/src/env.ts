import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

for (const envFile of [".env.local", ".env"]) {
  const full = path.resolve(process.cwd(), envFile);
  if (fs.existsSync(full)) {
    dotenv.config({ path: full });
  }
}

