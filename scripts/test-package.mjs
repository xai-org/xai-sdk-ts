#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MIRROR_PACKAGE_NAME, renameTarball } from "./rename-artifact.mjs";

const ROOT = path.join(fileURLToPath(new URL("..", import.meta.url)));
const TEMP = await mkdtemp(path.join(os.tmpdir(), "xai-sdk-package-"));
const PACKAGE = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    encoding: "utf8",
    stdio: options.capture ? "pipe" : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (options.capture) {
      process.stderr.write(result.stdout ?? "");
      process.stderr.write(result.stderr ?? "");
    }
    throw new Error(`${command} exited with status ${result.status}`);
  }
  return result.stdout ?? "";
}

function runNode(args, options) {
  return run(process.execPath, args, options);
}

function runNpm(args, options = {}) {
  return run(process.platform === "win32" ? "npm.cmd" : "npm", args, options);
}

async function smoke(tarball, name, dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  await writeFile(path.join(dir, "esm.mjs"), `
    import { Grok, RealtimeConnection, SDK_USER_AGENT, SDK_VERSION, SpaceXAI, SpaceXSI, connectRealtime } from "${name}";
    if (SDK_VERSION !== ${JSON.stringify(PACKAGE.version)}) throw new Error("bad ESM version");
    if (SDK_USER_AGENT !== \`xai-sdk/\${SDK_VERSION} (typescript)\`) throw new Error("bad ESM user agent");
    if (typeof SpaceXSI !== "function") throw new Error("missing ESM client");
    if (SpaceXAI !== SpaceXSI) throw new Error("missing ESM SpaceXAI alias");
    if (Grok !== SpaceXSI) throw new Error("missing ESM Grok alias");
    if (typeof connectRealtime !== "function") throw new Error("missing ESM connectRealtime");
    if (typeof RealtimeConnection !== "function") throw new Error("missing ESM RealtimeConnection");
    const sdkClient = new SpaceXSI({ apiKey: "test" });
    if (typeof sdkClient.images.generate !== "function") throw new Error("missing ESM images");
    if (typeof sdkClient.voice.realtime.connect !== "function") throw new Error("missing ESM voice.realtime.connect");
    if (typeof sdkClient.voice.calls.hangup !== "function") throw new Error("missing ESM voice.calls.hangup");
    const { xSearch } = await import("${name}/tools");
    if (xSearch().type !== "x_search") throw new Error("missing ESM tool helpers");
  `);
  await writeFile(path.join(dir, "cjs.cjs"), `
    const { Grok, RealtimeConnection, SDK_USER_AGENT, SDK_VERSION, SpaceXAI, SpaceXSI, connectRealtime } = require("${name}");
    if (SDK_VERSION !== ${JSON.stringify(PACKAGE.version)}) throw new Error("bad CJS version");
    if (SDK_USER_AGENT !== \`xai-sdk/\${SDK_VERSION} (typescript)\`) throw new Error("bad CJS user agent");
    if (typeof SpaceXSI !== "function") throw new Error("missing CJS client");
    if (SpaceXAI !== SpaceXSI) throw new Error("missing CJS SpaceXAI alias");
    if (Grok !== SpaceXSI) throw new Error("missing CJS Grok alias");
    if (typeof connectRealtime !== "function") throw new Error("missing CJS connectRealtime");
    if (typeof RealtimeConnection !== "function") throw new Error("missing CJS RealtimeConnection");
    const sdkClient = new SpaceXSI({ apiKey: "test" });
    if (typeof sdkClient.images.generate !== "function") throw new Error("missing CJS images");
    if (typeof sdkClient.voice.realtime.connect !== "function") throw new Error("missing CJS voice.realtime.connect");
    if (typeof sdkClient.voice.calls.hangup !== "function") throw new Error("missing CJS voice.calls.hangup");
    const { xSearch } = require("${name}/tools");
    if (xSearch().type !== "x_search") throw new Error("missing CJS tool helpers");
  `);
  await writeFile(path.join(dir, "consumer.ts"), `
    import {
      Grok,
      SpaceXAI,
      SpaceXSI,
      connectRealtime,
      isImageGenerationCall,
      type CreateParams,
      type DeletedResponse,
      type ImageEditParams,
      type ImageGenerateParams,
      type ImageResponse,
      type KnownImageModelId,
      type ImageGenerationCall,
      type KnownModelId,
      type ModelId,
      type OutputItem,
      type RealtimeClientEvent,
      type RealtimeServerEvent,
      type RealtimeServerEventOf,
      type RealtimeUnknownServerEvent,
      type Tool,
    } from "${name}";
    import { xSearch } from "${name}/tools";
    const xSearchTool: Tool = xSearch({ allowed_x_handles: ["xai"] });
    // @ts-expect-error Tool helper options are checked.
    void xSearch({ allowed_x_handle: ["xai"] });
    const model: KnownModelId = "grok-4.7";
    const futureModel: ModelId = "grok-released-after-this-sdk";
    const deleted: DeletedResponse | null = null;
    const functionTool: Tool = {
      type: "function",
      name: "example",
      parameters: { type: "object" },
    };
    const webSearchTool: Tool = { type: "web_search" };
    const params: CreateParams = {
      model,
      input: "test",
      tools: [{ type: "web_search" }],
    };
    const client: SpaceXSI = new SpaceXSI({ apiKey: "test", fetch: globalThis.fetch });
    const legacyClient: SpaceXAI = new SpaceXAI({ apiKey: "test" });
    const renamedClient: SpaceXSI = legacyClient;
    const grokClient: Grok = new Grok({ apiKey: "test" });
    const grokAsSpaceXSI: SpaceXSI = grokClient;
    const imageModel: KnownImageModelId = "grok-imagine-image-2.0";
    const generate: ImageGenerateParams = {
      model: imageModel,
      prompt: "test",
      response_format: "b64_json",
    };
    const edit: ImageEditParams = {
      model: imageModel,
      prompt: "test",
      images: [new Blob(["png"], { type: "image/png" }), { file_id: "file_1" }],
    };
    const imageResponse: ImageResponse | null = null;
    const imageTool: Tool = { type: "image_generation" };
    const outputItems: Array<OutputItem> = [];
    const imageCalls: Array<ImageGenerationCall> = outputItems.filter(isImageGenerationCall);
    void client.voice.speak({ text: "Hi [pause] there.", language: "en" });
    // @ts-expect-error Unknown speech tags are type errors in string literals.
    void client.voice.speak({ text: "Hi [laff] there.", language: "en" });
    const rtEvent: RealtimeClientEvent = { type: "response.create" };
    const rtDone: RealtimeServerEventOf<"response.done"> | null = null;
    const rtServerEvent: RealtimeServerEvent | null = rtDone;
    const rtUnknown: RealtimeServerEventOf<"response.future_event"> | null = null;
    const rtUnknownEvent: RealtimeUnknownServerEvent | null = rtUnknown;
    const rtNarrow = (e: RealtimeServerEvent) =>
      e.type === "response.done" ? e.response.status : e.type;
    void [connectRealtime, rtEvent, rtServerEvent, rtUnknownEvent, rtNarrow];
    void [model, futureModel, deleted, functionTool, webSearchTool, params, client, renamedClient, grokAsSpaceXSI, xSearchTool];
    void [imageModel, generate, edit, imageResponse, imageTool, imageCalls];
  `);
  await writeFile(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        lib: ["ES2022", "DOM", "DOM.Iterable"],
      },
      include: ["consumer.ts"],
    }),
  );
  await writeFile(
    path.join(dir, "tsconfig.node.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2024",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        lib: ["ES2024"],
        types: ["node"],
        typeRoots: [path.join(ROOT, "node_modules", "@types")],
      },
      include: ["consumer.ts"],
    }),
  );

  runNpm(
    [
      "install",
      "--ignore-scripts",
      "--no-package-lock",
      "--no-audit",
      "--no-fund",
      tarball,
    ],
    { cwd: dir },
  );
  runNode(["esm.mjs"], { cwd: dir });
  runNode(["cjs.cjs"], { cwd: dir });
  runNode(
    [path.join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"],
    { cwd: dir },
  );
  runNode(
    [path.join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.node.json"],
    { cwd: dir },
  );

  const installed = JSON.parse(
    await readFile(path.join(dir, "node_modules", ...name.split("/"), "package.json"), "utf8"),
  );
  assert.equal(installed.name, name);
  assert.equal(installed.version, PACKAGE.version);
}

try {
  const packed = JSON.parse(
    runNpm(["pack", "--json", "--pack-destination", TEMP], { capture: true }),
  );
  assert(Array.isArray(packed) && packed.length === 1, "npm pack returned an unexpected report");

  const report = packed[0];
  const paths = report.files.map((file) => file.path);
  for (const file of paths) {
    assert(
      file === "package.json" ||
        file === "README.md" ||
        file === "CHANGELOG.md" ||
        file === "LICENSE" ||
        file === "NOTICE" ||
        file.startsWith("dist/"),
      `unexpected file in tarball: ${file}`,
    );
    assert(!file.endsWith(".map"), `source map should not ship: ${file}`);
  }
  assert(paths.includes("CHANGELOG.md"), "tarball is missing CHANGELOG.md, which README.md links to");
  assert(paths.includes("dist/index.js"), "tarball is missing dist/index.js");
  assert(paths.includes("dist/index.d.ts"), "tarball is missing dist/index.d.ts");
  assert(paths.includes("dist/tools.js"), "tarball is missing dist/tools.js");
  assert(paths.includes("dist/tools.d.ts"), "tarball is missing dist/tools.d.ts");

  const tarball = path.join(TEMP, report.filename);
  await smoke(tarball, PACKAGE.name, path.join(TEMP, "primary"));

  // Every release also publishes this build as MIRROR_PACKAGE_NAME (see release.yml).
  const mirror = await renameTarball(tarball, MIRROR_PACKAGE_NAME, path.join(TEMP, "mirror-pack"));
  await smoke(mirror.path, MIRROR_PACKAGE_NAME, path.join(TEMP, "mirror"));
  console.log(`Package smoke passed: ${report.filename} and ${mirror.filename} (${paths.length} files)`);
} finally {
  await rm(TEMP, { recursive: true, force: true });
}
