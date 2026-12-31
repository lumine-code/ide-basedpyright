const { it, mock } = require("node:test");
const assert = require("node:assert/strict");
const { hash } = require("node:crypto");
const initialSearchPath = require("../../lib/initial-search-path");

const probe = ["-c", "read the interpreter search path"];
const digest = hash("sha256", probe[1]);
const options = { cwd: __dirname, encoding: "utf8", shell: false };
const paths = JSON.stringify({ prefix: "env", path: ["lib"] });

it("shares only the initial matching pair, with no reuse across microtasks", async () => {
  const run = mock.fn(() => paths);
  const execute = initialSearchPath(run, digest);
  assert.equal(execute("python3", probe, options), paths);
  assert.equal(execute("python3", [...probe], { ...options }), paths);
  assert.equal(run.mock.callCount(), 1);
  execute("python3", probe, options);
  assert.equal(run.mock.callCount(), 2);

  const other = initialSearchPath(run, digest);
  other("python3", probe, options);
  await Promise.resolve();
  other("python3", probe, options);
  assert.equal(run.mock.callCount(), 4);
});

it("passes through different commands, arguments, working directories and execution options", () => {
  for (const [command, args, opts] of [
    ["python", probe, options],
    ["/venv/bin/python3", probe, options],
    ["python3", ["-I", ...probe], options],
    ["python3", ["-c", "unrelated"], options],
    ["python3", probe, { ...options, cwd: __filename }],
    ["python3", probe, { ...options, env: {} }],
    ["python3", probe, { ...options, shell: true }],
    ["python3", probe, { ...options, encoding: "buffer" }],
  ]) {
    const run = mock.fn(() => paths);
    const execute = initialSearchPath(run, digest);
    execute("python3", probe, options);
    execute(command, args, opts);
    execute("python3", probe, options);
    assert.equal(run.mock.callCount(), 3);
    assert.deepEqual(run.mock.calls[1].arguments, [command, args, opts]);
  }
});

it("keeps interpreter failures and invalid output observable", () => {
  for (const result of [
    "not JSON",
    "{}",
    '{"path":[0],"prefix":"env"}',
    " ".repeat(65536) + paths,
  ]) {
    const run = mock.fn(() => result);
    const execute = initialSearchPath(run, digest);
    for (let i = 0; i < 2; i++) assert.equal(execute("python", probe, options), result);
    assert.equal(run.mock.callCount(), 2);
  }
  const run = mock.fn(() => {
    throw new Error("unavailable");
  });
  const execute = initialSearchPath(run, digest);
  for (let i = 0; i < 2; i++) assert.throws(() => execute("python", probe, options), /unavailable/);
  assert.equal(run.mock.callCount(), 2);
});
