const crypto = require("crypto");
const os = require("os");
const path = require("path");

// Configured and managed servers can implement different completion rules,
// even when they identify themselves as the same product and version.
const bundledLaunches = new WeakSet();
exports.isBundledLaunch = (launch) => bundledLaunches.has(launch);

// Where the editor can fetch a newer Basedpyright than the one this package
// pins.
//
// Unlike the Rust servers, this is an *upgrade tier* rather than the only way
// to get one: the `basedpyright` dependency below is always present, so
// uninstalling drops back to it and can never leave the user with nothing.
// It lets users pick up newer Basedpyright maintenance releases between
// updates to this adapter.
//
// `basedpyright` declares no required runtime dependency (only an optional
// `fsevents`, whose absence it reports and works around), so extracting the
// published tarball is the whole install.
exports.managedServer = {
  source: "npm",
  displayName: "Basedpyright",
  packages: ["basedpyright"],
  module: "node_modules/basedpyright/dist/pyright-langserver.js",
  bundled: true,
};

exports.resolveServer = async (context, configuredPath) => {
  const selection = await context.resolver.select({
    configuredPath,
    configuredKind: "auto",
    managed: () => {
      const install = context.getManagedServer();
      return install ? { path: install.modulePath, version: install.version } : null;
    },
    bundledPath: () =>
      require("basedpyright/package.json").version === "1.40.3"
        ? require.resolve("./bundled-server")
        : require.resolve("basedpyright/dist/pyright-langserver.js"),
    kind: "node",
    allowShellWrapper: true,
  });
  if (!selection) return null;
  // Every process generation owns a separate worker cancellation channel.
  const cancellationName = crypto.randomBytes(21).toString("hex");
  const launch = await context.resolver.launch(selection, {
    args: ["--stdio", `--cancellationReceive=file:${cancellationName}`],
    cwd: context.rootPath,
    transport: "stdio",
    // The pinned server requests workspace/configuration on initialized.
    // Managed or user-selected versions may need an initial notification.
    pullsInitialSettings: selection.source === "bundled",
    fileCancellationFolder: path.join(
      os.tmpdir(),
      "python-languageserver-cancellation",
      cancellationName,
    ),
  });
  if (launch && selection.source === "bundled") bundledLaunches.add(launch);
  return launch;
};
