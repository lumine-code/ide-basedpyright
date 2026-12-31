// Entry point for the pinned server only. Keep the process API private to
// its main module. Neither Node's built-ins nor the analysis workers change.
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Lumine uses Node 24 synchronous module hooks, including in Electron's Node mode.
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");

const entry = require.resolve("basedpyright/dist/pyright-langserver.js");
const server = pathToFileURL(entry).href;
const processes = pathToFileURL(require.resolve("./startup-processes")).href;
process.argv[1] = entry;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL === server &&
      (specifier === "child_process" || specifier === "node:child_process")
    )
      return { shortCircuit: true, url: processes };
    return next(specifier, context);
  },
});
try {
  require(entry);
} finally {
  hook.deregister();
}
