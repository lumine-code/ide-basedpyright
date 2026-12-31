const processes = require("node:child_process");
const initialSearchPath = require("./initial-search-path");

module.exports = {
  ...processes,
  execFileSync: initialSearchPath(processes.execFileSync),
};
