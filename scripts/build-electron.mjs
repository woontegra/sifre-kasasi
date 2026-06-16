import * as esbuild from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

/** xlsx esbuild ile paketlenince çalışma zamanı hatalarına yol açabiliyor; node_modules’ten yüklenir */
const external = ["electron", "xlsx"];

async function run() {
  await esbuild.build({
    entryPoints: [path.join(root, "electron/main.ts")],
    bundle: true,
    platform: "node",
    target: "node20",
    outfile: path.join(root, "dist-electron/main.js"),
    external,
    format: "cjs",
    sourcemap: false,
    legalComments: "none",
  });

  await esbuild.build({
    entryPoints: [path.join(root, "electron/preload.ts")],
    bundle: true,
    platform: "node",
    target: "node20",
    outfile: path.join(root, "dist-electron/preload.js"),
    external,
    format: "cjs",
    sourcemap: false,
    legalComments: "none",
  });

  console.log("electron bundle ok -> dist-electron/");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
