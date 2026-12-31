const { hash } = require("node:crypto");

// Exact Python -c script used by Basedpyright 1.40.3's FullAccessHost to
// report sys.path and sys.prefix. A different script always runs normally.
const SEARCH_PATH = "d8a7c87965c4ad49200fda06dd4fb09f6229e65c4a188553889562c01c615510";

// Partial stub discovery and library watcher setup ask for the same paths
// twice in one synchronous configuration pass. Share only that initial pair.
module.exports = function initialSearchPath(run, digest = SEARCH_PATH) {
  let first;
  let finished = false;
  function finish() {
    first = undefined;
    finished = true;
  }
  return function execFileSync(command, args, options) {
    if (finished) return run(...arguments);
    const previous = first;
    if (previous) finish();
    if (
      arguments.length !== 3 ||
      (command !== "python" && command !== "python3") ||
      !Array.isArray(args) ||
      args.length !== 2 ||
      args[0] !== "-c" ||
      typeof args[1] !== "string" ||
      options?.encoding !== "utf8" ||
      options.shell !== false ||
      Object.keys(options).length !== 3 ||
      typeof options.cwd !== "string" ||
      hash("sha256", args[1]) !== digest
    )
      return run(...arguments);

    if (previous) {
      if (previous.command === command && previous.cwd === options.cwd) return previous.output;
      return run(...arguments);
    }

    finished = true;
    const output = run(...arguments);
    if (typeof output === "string" && output.length <= 65536) {
      try {
        const info = JSON.parse(output);
        if (
          typeof info?.prefix === "string" &&
          Array.isArray(info.path) &&
          info.path.every((entry) => typeof entry === "string")
        ) {
          first = { command, cwd: options.cwd, output };
          finished = false;
          queueMicrotask(finish);
        }
      } catch {
        // The server diagnoses malformed interpreter output itself.
      }
    }
    return output;
  };
};
