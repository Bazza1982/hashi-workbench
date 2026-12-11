#!/usr/bin/env node
"use strict";

const crypto = require("crypto");
const { execFileSync } = require("child_process");
const fs = require("fs");
const { createRequire } = require("module");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WORKBENCH_ROOT = ROOT;
const WORKBENCH_ICON_FILENAME = "hashi-workbench-icon.ico";
const WORKBENCH_ICON_PATH = path.join(__dirname, "icon.ico");
const WORKBENCH_ICON_MANIFEST_PATH = path.join(__dirname, "icon-manifest.json");
const WORKBENCH_EXECUTABLE_NAME = "HASHI Workbench.exe";
const DEFAULT_OUT = path.join(
  process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || ROOT, "AppData", "Local"),
  "HASHI",
  "Workbench",
  "App"
);

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token !== "--out" || !argv[index + 1]) throw new Error(`unknown or incomplete argument: ${token}`);
    args.out = path.resolve(argv[index + 1]);
    index += 1;
  }
  return args;
}

function ensureFile(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error(`required file missing: ${filePath}`);
  }
}

function normalizeGeneratedTextFile(filePath) {
  ensureFile(filePath);
  const text = fs.readFileSync(filePath, "utf8");
  const lineFeedNormalized = text
    .replace(/\r\n?/gu, "\n")
    .replace(
      /(<div id="root"><\/div>)\n+(?:[ \t]*\n)*[ \t]*<\/body>/u,
      "$1\n  </body>"
    );
  const normalized = process.platform === "win32"
    ? lineFeedNormalized.replace(/\n/gu, "\r\n")
    : lineFeedNormalized;
  if (normalized !== text) fs.writeFileSync(filePath, normalized, "utf8");
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function copyDirectory(source, destination) {
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {
    throw new Error(`required directory missing: ${source}`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

function copyDirectoryFiltered(source, destination, filter) {
  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {
    throw new Error(`required directory missing: ${source}`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true, filter });
}

function copyRuntimeContent(destination) {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  copyDirectoryFiltered(
    path.join(WORKBENCH_ROOT, "standalone_desktop"),
    path.join(destination, "standalone_desktop"),
    (source) => path.basename(source) !== "__pycache__" && !/\\.py[co]$/iu.test(source)
  );
  copyDirectory(path.join(WORKBENCH_ROOT, ".package-build", "desktop-runtime"), path.join(destination, "desktop-runtime"));
  copyDirectoryFiltered(
    path.join(WORKBENCH_ROOT, "nagare"),
    path.join(destination, "nagare"),
    (source) => path.basename(source) !== "__pycache__" && !/\.py[co]$/iu.test(source)
  );
  copyDirectory(
    path.join(WORKBENCH_ROOT, "flow", "workflows"),
    path.join(destination, "flow", "workflows")
  );
  for (const name of ["config", "contracts", "templates"]) {
    copyDirectory(
      path.join(WORKBENCH_ROOT, "superloops", name),
      path.join(destination, "superloops", name)
    );
  }
  for (const name of ["docs", "specs"]) {
    copyDirectory(path.join(WORKBENCH_ROOT, name), path.join(destination, name));
  }
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md", "requirements-workbench.txt"]) {
    copyFile(path.join(WORKBENCH_ROOT, name), path.join(destination, name));
  }
}

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function validateWorkbenchIcon() {
  ensureFile(WORKBENCH_ICON_PATH);
  ensureFile(WORKBENCH_ICON_MANIFEST_PATH);
  const manifest = JSON.parse(fs.readFileSync(WORKBENCH_ICON_MANIFEST_PATH, "utf8"));
  const iconFiles = Array.isArray(manifest.files)
    ? manifest.files.filter(
      (entry) => String(entry?.file || "") === path.basename(WORKBENCH_ICON_PATH)
    )
    : [];
  if (
    Number(manifest.schema_version) !== 1
    || String(manifest.asset_id || "") !== "hashi-workbench-v2-icon-v1"
    || iconFiles.length !== 1
  ) {
    throw new Error("Workbench icon manifest contract is invalid");
  }
  const actualSha256 = sha256(WORKBENCH_ICON_PATH);
  const expectedSha256 = String(iconFiles[0].sha256 || "").toLowerCase();
  if (actualSha256 !== expectedSha256) {
    throw new Error("Workbench icon checksum does not match its repository manifest");
  }
  return { assetId: String(manifest.asset_id), path: WORKBENCH_ICON_PATH, sha256: actualSha256 };
}

function sourceCommit() {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT, encoding: "utf8", windowsHide: true,
  }).trim();
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error("Workbench package source commit is invalid");
  const dirty = execFileSync(
    "git", ["status", "--porcelain", "--untracked-files=no"],
    { cwd: ROOT, encoding: "utf8", windowsHide: true }
  ).trim();
  if (dirty) throw new Error("refusing to package Workbench from a dirty tracked source tree");
  return commit;
}

function findElectronZipDir(electronVersion) {
  const cacheRoot = path.join(process.env.LOCALAPPDATA || "", "electron", "Cache");
  if (!cacheRoot || !fs.existsSync(cacheRoot)) return null;
  const wanted = `electron-v${electronVersion}-win32-x64.zip`.toLowerCase();
  const pending = [cacheRoot];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile() && entry.name.toLowerCase() === wanted) return current;
    }
  }
  return null;
}

function stageApplication(stage, workbenchIcon) {
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  copyFile(path.join(__dirname, "main.cjs"), path.join(stage, "main.cjs"));
  copyFile(path.join(__dirname, "preload.cjs"), path.join(stage, "preload.cjs"));
  copyFile(path.join(__dirname, "presence_bridge.cjs"), path.join(stage, "presence_bridge.cjs"));
  // The built-in browser ships as its own app.asar/desktop-components closure
  // (staged below); copying it again under desktop/browser would duplicate the
  // same renderer, locale, design-system and asset payload at runtime.
  copyDirectoryFiltered(
    path.join(__dirname, "desktop"),
    path.join(stage, "desktop"),
    (source) => source !== path.join(__dirname, "desktop", "browser"),
  );
  copyFile(path.join(__dirname, "media_lifecycle.cjs"), path.join(stage, "media_lifecycle.cjs"));
  require("./desktop/package_components.cjs").stageComponents(WORKBENCH_ROOT, path.join(stage, "desktop-components"));
  copyFile(path.join(__dirname, "save_text_file.cjs"), path.join(stage, "save_text_file.cjs"));
  copyFile(path.join(__dirname, "chat_resource_policy.mjs"), path.join(stage, "chat_resource_policy.mjs"));
  copyFile(path.join(__dirname, "chat_resource_opener.cjs"), path.join(stage, "chat_resource_opener.cjs"));
  copyFile(path.join(__dirname, "chat_attachments.cjs"), path.join(stage, "chat_attachments.cjs"));
  copyFile(path.join(__dirname, "fileshare_paths.cjs"), path.join(stage, "fileshare_paths.cjs"));
  // main.cjs requires these at load time; without them the packaged app
  // throws Cannot find module before any window or server starts.
  copyFile(path.join(__dirname, "selection_proof.cjs"), path.join(stage, "selection_proof.cjs"));
  copyFile(path.join(__dirname, "selection_release.cjs"), path.join(stage, "selection_release.cjs"));
  copyFile(path.join(__dirname, "selection_revocations.cjs"), path.join(stage, "selection_revocations.cjs"));
  copyFile(path.join(__dirname, "quit_revocation_finalizer.cjs"), path.join(stage, "quit_revocation_finalizer.cjs"));
  copyFile(path.join(__dirname, "startup.html"), path.join(stage, "startup.html"));
  copyFile(path.join(__dirname, "startup.js"), path.join(stage, "startup.js"));
  copyFile(path.join(WORKBENCH_ROOT, "debug_log.cjs"), path.join(stage, "debug_log.cjs"));
  copyDirectory(path.join(WORKBENCH_ROOT, "dist"), path.join(stage, "ui"));
  copyDirectory(path.join(WORKBENCH_ROOT, "public", "kasumi-app"), path.join(stage, "kasumi-app"));
  copyDirectory(path.join(WORKBENCH_ROOT, "node_modules", "sharp"), path.join(stage, "node_modules", "sharp"));
  copyDirectory(path.join(WORKBENCH_ROOT, "node_modules", "@img", "colour"), path.join(stage, "node_modules", "@img", "colour"));
  copyDirectory(path.join(WORKBENCH_ROOT, "node_modules", "@img", "sharp-win32-x64"), path.join(stage, "node_modules", "@img", "sharp-win32-x64"));
  copyDirectory(path.join(WORKBENCH_ROOT, "node_modules", "detect-libc"), path.join(stage, "node_modules", "detect-libc"));
  copyFile(workbenchIcon.path, path.join(stage, "icon.ico"));
  copyFile(WORKBENCH_ICON_MANIFEST_PATH, path.join(stage, "icon-manifest.json"));
  copyFile(path.join(ROOT, "LICENSE"), path.join(stage, "LICENSE.txt"));
  for (const name of ["LICENSE_SCOPE.md", "NOTICE_WORKBENCH.md", "THIRD_PARTY_NOTICES.md", "REUSE.toml"]) {
    copyFile(path.join(ROOT, name), path.join(stage, name));
  }
  copyDirectory(path.join(ROOT, "LICENSES"), path.join(stage, "LICENSES"));
  fs.mkdirSync(path.join(stage, "kasumi"), { recursive: true });
  for (const name of ["LICENSE", "NOTICE.md"]) {
    copyFile(path.join(ROOT, "kasumi", name), path.join(stage, "kasumi", name));
  }
  fs.writeFileSync(
    path.join(stage, "package.json"),
    `${JSON.stringify({
      name: "hashi-workbench-electron-runtime",
      productName: "HASHI Workbench",
      version: JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version,
      private: true,
      license: "SEE LICENSE IN LICENSE_SCOPE.md",
      main: "main.cjs",
    }, null, 2)}\n`,
    "utf8"
  );
}

function assertOutput(output, workbenchIcon) {
  const executable = path.join(output, WORKBENCH_EXECUTABLE_NAME);
  const asar = path.join(output, "resources", "app.asar");
  const runtimeIcon = path.join(output, "resources", WORKBENCH_ICON_FILENAME);
  const runtimeContent = path.join(output, "resources", "workbench-runtime");
  ensureFile(executable); ensureFile(asar); ensureFile(runtimeIcon);
  ensureFile(path.join(runtimeContent, "standalone_desktop", "worker.py"));
  ensureFile(path.join(runtimeContent, "desktop-runtime", "host.exe"));
  ensureFile(path.join(runtimeContent, "desktop-runtime", "python-3.14.10", "python.exe"));
  ensureFile(path.join(runtimeContent, "nagare", "workbench_runner.py"));
  ensureFile(path.join(runtimeContent, "flow", "workflows", "examples", "smoke_test.yaml"));
  ensureFile(path.join(runtimeContent, "superloops", "config", "orchestration_guidance.json"));
  ensureFile(path.join(runtimeContent, "docs", "MINATO_README.md"));
  ensureFile(path.join(runtimeContent, "requirements-workbench.txt"));
  if (sha256(runtimeIcon) !== workbenchIcon.sha256) throw new Error("packaged Workbench runtime icon differs from its repository source");
  if (fs.existsSync(path.join(output, "resources", "app"))) throw new Error("loose Electron resources/app source is forbidden");
  return { executable, asar, runtimeContent, runtimeIcon };
}

function assertWindowsManifest(executable, NtExecutable, NtExecutableResource) {
  const parsedExecutable = NtExecutable.from(fs.readFileSync(executable));
  const resources = NtExecutableResource.from(parsedExecutable);
  const manifests = resources.entries.filter((entry) => entry.type === 24);
  if (manifests.length !== 1) throw new Error(`expected exactly one Windows application manifest, found ${manifests.length}`);
  const content = Buffer.from(manifests[0].bin).toString("utf8");
  const normalized = content.trim();
  if (!normalized.startsWith("<?xml") || !normalized.endsWith("</assembly>")) {
    throw new Error("Windows application manifest contains non-XML trailing data");
  }
  const executionLevel = normalized.match(/requestedExecutionLevel\s+level="([^"]+)"/)?.[1];
  if (executionLevel !== "asInvoker") throw new Error(`unexpected Windows execution level: ${executionLevel || "missing"}`);
  return { executionLevel, bytes: Buffer.byteLength(normalized, "utf8") };
}

async function build(args) {
  ensureFile(path.join(WORKBENCH_ROOT, "package.json"));
  ensureFile(path.join(__dirname, "main.cjs"));
  ensureFile(path.join(__dirname, "preload.cjs"));
  ensureFile(path.join(__dirname, "save_text_file.cjs"));
  ensureFile(path.join(__dirname, "chat_resource_policy.mjs"));
  ensureFile(path.join(__dirname, "chat_resource_opener.cjs"));
  ensureFile(path.join(__dirname, "chat_attachments.cjs"));
  ensureFile(path.join(__dirname, "fileshare_paths.cjs"));
  ensureFile(path.join(__dirname, "startup.html"));
  ensureFile(path.join(__dirname, "startup.js"));
  ensureFile(path.join(WORKBENCH_ROOT, "package.json"));
  const sourceCommitId = sourceCommit();
  const npmBuild = process.platform === "win32"
    ? { executable: process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", "npm.cmd run build"] }
    : { executable: "npm", args: ["run", "build"] };
  execFileSync(npmBuild.executable, npmBuild.args, {
    cwd: WORKBENCH_ROOT, stdio: "inherit", windowsHide: true,
  });
  ensureFile(path.join(WORKBENCH_ROOT, "dist", "index.html"));
  normalizeGeneratedTextFile(path.join(WORKBENCH_ROOT, "public", "kasumi-app", "index.html"));
  const workbenchIcon = validateWorkbenchIcon();
  const workbenchPackage = JSON.parse(fs.readFileSync(path.join(WORKBENCH_ROOT, "package.json"), "utf8"));
  const electronVersion = String(workbenchPackage.devDependencies?.electron || "");
  if (!/^\d+\.\d+\.\d+$/.test(electronVersion)) throw new Error("the HASHI Workbench Electron version must be exactly pinned");

  const requireFromWorkbench = createRequire(path.join(WORKBENCH_ROOT, "package.json"));
  const { packager } = requireFromWorkbench("@electron/packager");
  const { NtExecutable, NtExecutableResource } = requireFromWorkbench("resedit");
  const esbuild = requireFromWorkbench("esbuild");
  const { flipFuses, FuseState, FuseVersion, FuseV1Options, getCurrentFuseWire } = requireFromWorkbench("@electron/fuses");

  const buildRoot = path.join(path.dirname(args.out), ".package-build");
  const stage = path.join(buildRoot, "stage");
  const packageOutput = path.join(buildRoot, "package");
  fs.rmSync(buildRoot, { recursive: true, force: true });
  fs.mkdirSync(buildRoot, { recursive: true });
  stageApplication(stage, workbenchIcon);
  await esbuild.build({
    entryPoints: [path.join(WORKBENCH_ROOT, "server", "observed_index.js")],
    outfile: path.join(stage, "server-bundle.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: true,
    legalComments: "none",
    external: ["sharp"],
    banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  });

  const transformed = await esbuild.transform(fs.readFileSync(path.join(stage, "main.cjs"), "utf8"), {
    loader: "js", minify: true, legalComments: "none", target: "node22",
  });
  fs.writeFileSync(path.join(stage, "main.cjs"), transformed.code, "utf8");

  const electronZipDir = findElectronZipDir(electronVersion);
  const packagedPaths = await packager({
    dir: stage,
    name: "HASHI Workbench",
    executableName: path.parse(WORKBENCH_EXECUTABLE_NAME).name,
    appVersion: workbenchPackage.version,
    buildVersion: workbenchPackage.version,
    appCopyright: "Copyright (c) 2026 Barry Li. All rights reserved.",
    platform: "win32",
    arch: "x64",
    electronVersion,
    ...(electronZipDir ? { electronZipDir } : {}),
    out: packageOutput,
    overwrite: true,
    icon: path.join(stage, "icon.ico"),
    asar: { unpack: "**/*.{dll,node}" },
    prune: false,
    junk: true,
    win32metadata: {
      CompanyName: "HASHI",
      FileDescription: "HASHI Workbench",
      ProductName: "HASHI Workbench",
      InternalName: "HashiWorkbench",
      OriginalFilename: WORKBENCH_EXECUTABLE_NAME,
    },
  });
  if (!Array.isArray(packagedPaths) || packagedPaths.length !== 1) {
    throw new Error(`unexpected Electron package output: ${JSON.stringify(packagedPaths)}`);
  }

  const packagedDir = packagedPaths[0];
  const packagedExe = path.join(packagedDir, WORKBENCH_EXECUTABLE_NAME);
  copyFile(workbenchIcon.path, path.join(packagedDir, "resources", WORKBENCH_ICON_FILENAME));
  copyRuntimeContent(path.join(packagedDir, "resources", "workbench-runtime"));
  const fusePolicy = {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,
  };
  await flipFuses(packagedExe, fusePolicy);
  const fuseWire = await getCurrentFuseWire(packagedExe);
  for (const [option, enabled] of Object.entries(fusePolicy)) {
    if (option === "version") continue;
    const expected = enabled ? FuseState.ENABLE : FuseState.DISABLE;
    if (fuseWire[option] !== expected) throw new Error(`Electron fuse verification failed: ${option}`);
  }
  const windowsManifest = assertWindowsManifest(packagedExe, NtExecutable, NtExecutableResource);

  fs.rmSync(args.out, { recursive: true, force: true });
  fs.cpSync(packagedDir, args.out, { recursive: true });
  const protectedFiles = assertOutput(args.out, workbenchIcon);
  const manifest = {
    schema_version: 1,
    ok: true,
    component_id: "hashi.workbench",
    component_version: workbenchPackage.version,
    product: "HASHI Workbench",
    gateway_protocol: "workbench_v1",
    authentication: "hashi_remote_shared_token",
    agent_runtime_bundled: false,
    model_runtime_bundled: false,
    electron_version: electronVersion,
    platform: "win32-x64",
    asar: true,
    loose_source_shipped: false,
    run_as_node: false,
    embedded_asar_integrity: true,
    only_load_app_from_asar: true,
    windows_manifest_validated: true,
    windows_manifest_bytes: windowsManifest.bytes,
    requested_execution_level: windowsManifest.executionLevel,
    workbench_icon_asset_id: workbenchIcon.assetId,
    workbench_icon_sha256: workbenchIcon.sha256,
    runtime_icon: path.relative(args.out, protectedFiles.runtimeIcon).replaceAll(path.sep, "/"),
    runtime_icon_sha256: sha256(protectedFiles.runtimeIcon),
    signed: false,
    source_commit: sourceCommitId,
    source_tree_clean: true,
    executable_sha256: sha256(protectedFiles.executable),
    app_asar_sha256: sha256(protectedFiles.asar),
    bundled_ui: true,
    bundled_local_api: true,
    bundled_image_preview: true,
    bundled_workflow_runtime: true,
    bundled_workflow_content: true,
    output: args.out,
  };
  fs.writeFileSync(
    path.join(args.out, "electron-package-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
  fs.rmSync(buildRoot, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(manifest)}\n`);
  return manifest;
}

if (require.main === module) {
  build(parseArgs(process.argv.slice(2))).catch((error) => {
    process.stderr.write(`HASHI Workbench packaging failed: ${error.stack || error}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  assertOutput,
  assertWindowsManifest,
  build,
  findElectronZipDir,
  parseArgs,
  sourceCommit,
  stageApplication,
};
