#!/usr/bin/env node
// Makes the npm package that dist generates tell Apple silicon from Intel.
//
// usage: node scripts/npm-apple-silicon.mjs PACKAGE_DIRECTORY
//
// dist's installer goes by Node's architecture, which is x64 for a Node that runs under
// Rosetta. There is no Intel build, so those Macs need the Apple silicon one, and Intel
// Macs a plain message. Stops the release if dist's installer has changed shape.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const path = join(process.argv[2], "binary.js");
const source = readFileSync(path, "utf8");
const anchor = '  if (rawOsType === "Linux") {\n';
const parts = source.split(anchor);
if (parts.length !== 2 || !/\blet arch = "";/.test(parts[0]) || !/\bconst error = /.test(parts[0])) {
  throw new Error(`${path} is not the installer this script knows`);
}

const { bin } = JSON.parse(readFileSync(join(process.argv[2], "package.json"), "utf8"));
const message = JSON.stringify(`${Object.keys(bin)[0]} needs a Mac with Apple silicon.`);
const mac = `  if (rawOsType === "Darwin" && rawArchitecture === "x64") {
    const chip = require("child_process").spawnSync(
      "/usr/sbin/sysctl",
      ["-n", "hw.optional.arm64"],
      { encoding: "utf8" },
    );
    if ((chip.stdout || "").trim() !== "1") {
      error(${message});
    }
    arch = "aarch64";
  }

`;
writeFileSync(path, parts[0] + mac + anchor + parts[1]);
