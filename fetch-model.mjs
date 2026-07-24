// One-time setup script: mirrors the plant-disease TFJS model into your own
// project's public/model/ folder, so your production build has ZERO
// dependency on any third-party server at runtime.
//
// Run once (Node 18+, has built-in fetch):
//   node fetch-model.mjs
//
// Then in App.jsx, MODEL_URL / LABELS_URL already default to the local
// paths this script writes to ("/model/model.json", "/model/class_indices.json"),
// so no further code changes are needed.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const SOURCE_BASE = "https://raw.githubusercontent.com/rexsimiloluwah/PLANT-DISEASE-CLASSIFIER-WEB-APP-TENSORFLOWJS/master";
const MODEL_JSON_URL = `${SOURCE_BASE}/tensorflowjs-model/model.json`;
const LABELS_JSON_URL = `${SOURCE_BASE}/class_indices.json`;
const OUT_DIR = path.join(process.cwd(), "public", "model");

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
  return res.json();
}

async function fetchBinary(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  console.log("Fetching model.json...");
  const modelJson = await fetchJson(MODEL_JSON_URL);
  await writeFile(path.join(OUT_DIR, "model.json"), JSON.stringify(modelJson));

  console.log("Fetching class_indices.json...");
  const labels = await fetchJson(LABELS_JSON_URL);
  await writeFile(path.join(OUT_DIR, "class_indices.json"), JSON.stringify(labels));

  // model.json's weightsManifest lists every binary shard file
  // (e.g. group1-shard1of4.bin), stored alongside model.json in the same folder.
  const modelDirUrl = MODEL_JSON_URL.slice(0, MODEL_JSON_URL.lastIndexOf("/"));
  const shardPaths = (modelJson.weightsManifest || [])
    .flatMap((entry) => entry.paths || []);

  if (shardPaths.length === 0) {
    console.warn("No weight shard paths found in model.json — check the source model format.");
  }

  for (const shardPath of shardPaths) {
    console.log(`Fetching ${shardPath}...`);
    const bytes = await fetchBinary(`${modelDirUrl}/${shardPath}`);
    await writeFile(path.join(OUT_DIR, shardPath), bytes);
  }

  console.log(`\nDone. Model mirrored into ${OUT_DIR}`);
  console.log("Commit this folder to your repo (or your build/deploy pipeline)");
  console.log("so production serves it from your own domain — no external calls.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
