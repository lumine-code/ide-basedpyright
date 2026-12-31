const { describe, beforeEach, afterEach, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
const { serverContext } = require("../../spec/helpers/server-context");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolveServer: resolveServerWithContext, managedServer } = require("../../lib/server");
const resolveServer = (configuredPath, managedServer = null) =>
  resolveServerWithContext(
    serverContext({ rootPath: specDirectory, managedServer }),
    configuredPath,
  );

const main = require("../../lib/main");

const register = () => {
  let adapter;
  const service = {
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
    getSessions: () => [],
    restart: async () => {},
  };
  const disposable = main.consumeIde(service);
  return { adapter, disposable };
};

describe("ide-basedpyright documentation projections", () => {
  let adapter;
  let disposable;

  beforeEach(() => {
    ({ adapter, disposable } = register());
  });
  afterEach(() => disposable.dispose());

  it("recognizes console examples in Python and unlabeled documentation blocks", () => {
    const contexts = [
      { scopeName: "source.python", language: "python" },
      { scopeName: "source.python.ipy", language: "ipython" },
      { scopeName: "text.plain", language: "pycon" },
      { language: "python-console" },
      { scopeName: "text.plain" },
      {},
    ];
    for (const context of contexts) {
      const projection = adapter.getDocumentationCodeBlockProjection({
        text: "\n>>> print(1)\n1",
        ...context,
      });
      assert.equal(projection.scopeName, "source.python");
      assert.equal(projection.text, "\nprint(1)\n");
    }
  });

  it("respects explicit non-Python fences, even when their input is valid Python", () => {
    for (const context of [
      { scopeName: "source.haskell", language: "haskell" },
      { scopeName: "source.js", language: "javascript" },
      { scopeName: "text.plain", language: "text" },
      { language: "unknown" },
    ]) {
      assert.equal(
        adapter.getDocumentationCodeBlockProjection({ text: ">>> reverse [1, 2, 3]", ...context }),
        null,
      );
    }
  });

  it("requires the first nonblank line to be a separated primary prompt", () => {
    for (const text of [
      "",
      "   \n",
      ">>>value",
      "... print(1)",
      "Example:\n>>> print(1)",
      "value >>> 1",
      "(function) def example() -> None",
    ]) {
      assert.equal(
        adapter.getDocumentationCodeBlockProjection({ text, scopeName: "source.python" }),
        null,
      );
    }
  });

  it("maps prompts and input back to CRLF documentation while leaving output neutral", () => {
    const text =
      "  >>> for item in [1, 2]:\r\n  ...     print(item)\r\n  1\r\n  ... output\r\n  >>> done = True\r\n";
    const projection = adapter.getDocumentationCodeBlockProjection({ text });
    assert.equal(projection.text, "for item in [1, 2]:\n    print(item)\n\n\ndone = True\n");

    const prompts = projection.regions.filter((region) => region.scopes);
    assert.deepEqual(
      prompts.map(({ start, end }) => text.slice(start, end)),
      [">>>", "...", ">>>"],
    );
    for (const prompt of prompts)
      assert.deepEqual(prompt.scopes, ["source.python", "punctuation.definition.prompt.python"]);

    const input = projection.regions.filter((region) => region.projectedStart !== undefined);
    assert.deepEqual(
      input.map(({ start, end }) => text.slice(start, end)),
      ["for item in [1, 2]:", "    print(item)", "done = True"],
    );
    for (const region of input)
      assert.equal(
        projection.text.slice(
          region.projectedStart,
          region.projectedStart + region.end - region.start,
        ),
        text.slice(region.start, region.end),
      );

    for (const output of ["  1", "  ... output"]) {
      const start = text.indexOf(output);
      assert.equal(
        projection.regions.some(
          (region) => region.start < start + output.length && region.end > start,
        ),
        false,
      );
    }
  });

  it("stops continuations at output and resumes only at a matching primary prompt", () => {
    const text = "\t>>> first = 1\n ... wrong_indent\n\t... output\n\t>>> second = 2";
    const projection = adapter.getDocumentationCodeBlockProjection({ text });
    assert.equal(projection.text, "first = 1\n\n\nsecond = 2");
    assert.deepEqual(
      projection.regions
        .filter((region) => region.scopes)
        .map(({ start, end }) => text.slice(start, end)),
      [">>>", ">>>"],
    );
  });

  it("lets the syntax owner reject a projection that produces no parsed input", async () => {
    await lumine.packages.activatePackage("language-python");
    const ide = await lumine.packages.loadPackage("ide");
    const { renderDocumentationCodeBlock } = require(
      require("node:path").join(ide.path, "lib/documentation-code-block"),
    );
    const projection = adapter.getDocumentationCodeBlockProjection({ text: ">>>\n..." });
    assert.equal(projection.text, "\n");
    assert.equal(
      await renderDocumentationCodeBlock({ text: ">>>\n...", scopeName: "source.python" }, adapter),
      null,
    );
    const rendered = await renderDocumentationCodeBlock(
      { text: ">>> 1", scopeName: "source.python" },
      adapter,
    );
    assert.equal(rendered?.textContent, ">>> 1");
  });
});

describe("ide-basedpyright IPython source service", () => {
  const leases = [];
  afterEach(() => {
    for (const lease of leases.splice(0).reverse()) lease.dispose();
  });
  const editor = (scopeName, filePath) => ({
    getGrammar: () => ({ scopeName }),
    getPath: () => filePath,
  });
  it("uses the selected grammar rather than the filename to request IPython projections", () => {
    const { adapter } = register();
    assert.equal(adapter.needsDocumentTransform(editor("source.python", "plain.py")), false);
    assert.equal(adapter.needsDocumentTransform(editor("source.python.ipy", "mixed.ipy")), true);
    assert.equal(adapter.needsDocumentTransform(editor("source.python", "mixed.ipy")), false);
    assert.equal(adapter.needsDocumentTransform(editor("source.python.ipy", "mixed.py")), true);
  });
  it("uses root scopes before falling back to an unclassified IPython filename", () => {
    const { adapter } = register();
    const scoped = (scopes) => ({
      getRootScopeDescriptor: () => ({ getScopesArray: () => scopes }),
      getPath: () => "mixed.ipy",
    });
    assert.equal(adapter.needsDocumentTransform(scoped(["source.python"])), false);
    assert.equal(adapter.needsDocumentTransform(scoped(["source.python.ipy"])), true);
    assert.equal(adapter.needsDocumentTransform({ getPath: () => "mixed.ipy" }), true);
  });
  it("does not let disposal of an older provider remove its replacement", async () => {
    const first = { isApplicable: () => true, project: mock.fn() };
    const snapshot = { text: "value = 1", isCurrent: () => true };
    const second = {
      isApplicable: () => true,
      project: mock.fn(async () => snapshot),
    };
    const old = main.consumeIPythonSource(first);
    leases.push(old, main.consumeIPythonSource(second));
    old.dispose();
    const { adapter } = register();
    const item = editor("source.python.ipy", "mixed.ipy");
    const signal = new AbortController().signal;
    assert.equal(await adapter.getDocumentProjection(item, { signal }), snapshot);
    globalThis.assertCalledWith(second.project, item, { signal });
    assert.equal(first.project.mock.callCount(), 0);
  });
  it("refuses unavailable or stale projections rather than forwarding mixed source", async () => {
    const { adapter } = register();
    const item = editor("source.python.ipy", "mixed.ipy");
    await assert.rejects(adapter.getDocumentProjection(item));
    leases.push(
      main.consumeIPythonSource({
        isApplicable: () => true,
        project: async () => ({ text: "hidden", isCurrent: () => false }),
      }),
    );
    await assert.rejects(adapter.getDocumentProjection(item));
  });
});

describe("ide-basedpyright server resolution", () => {
  it("prefers the configured path", async () => {
    const launch = await resolveServer(process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.equal(launch.args[0], "--stdio");
    assert.match(launch.args[1], /^--cancellationReceive=file:[0-9a-f]{42}$/);
    assert.equal(
      launch.fileCancellationFolder,
      path.join(os.tmpdir(), "python-languageserver-cancellation", launch.args[1].split(":")[1]),
    );
  });
  it("falls back to the bundled server module", async () => {
    const launch = await resolveServer("");
    assert.equal(launch.pullsInitialSettings, true);
    assert.equal(launch.command, process.execPath);
    assert.equal(fs.existsSync(launch.args[0]), true);
    assert.equal(launch.args[0], require.resolve("../../lib/bundled-server"));
    assert.match(launch.args[2], /^--cancellationReceive=file:[0-9a-f]{42}$/);
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("keeps the initial settings notification for configured servers", async () => {
    const launch = await resolveServer(require.resolve("basedpyright/dist/pyright-langserver.js"));
    assert.equal(launch.args[0], require.resolve("basedpyright/dist/pyright-langserver.js"));
    assert.notEqual(launch.pullsInitialSettings, true);
  });

  it("gives concurrent servers separate cancellation channels", async () => {
    const [first, second] = await Promise.all([resolveServer(""), resolveServer("")]);
    assert.notEqual(first.fileCancellationFolder, second.fileCancellationFolder);
  });

  it("launches a managed copy the same way as the bundled one", async () => {
    const managed = {
      modulePath: require.resolve("basedpyright/dist/pyright-langserver.js"),
      version: "1.40.999",
    };
    const launch = await resolveServer("", managed);
    assert.notEqual(launch.pullsInitialSettings, true);
    assert.equal(launch.command, process.execPath);
    assert.equal(launch.args[0], managed.modulePath);
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(launch.version, "1.40.999");
  });

  it("returns to the server this package ships once the managed copy is gone", async () => {
    // Uninstalling is safe precisely because this floor is always there.
    const launch = await resolveServer("", null);
    assert.equal(fs.existsSync(launch.args[0]), true);
    assert.equal(launch.version, undefined);
  });

  it("declares the bundled floor so uninstall is offered as a fallback", () => {
    assert.equal(managedServer.source, "npm");
    assert.equal(managedServer.bundled, true);
    assert.deepEqual(managedServer.packages, ["basedpyright"]);
  });
});

describe("ide-basedpyright member refinement", () => {
  const uri = require("node:url").pathToFileURL(path.join(specDirectory, "example.py")).href;
  const position = { line: 3, character: 5 };
  const serverInfo = { name: "basedpyright", version: "1.40.3" };
  const member = (label) => ({
    label,
    kind: 3,
    sortText: `12.9999.${label}`,
    data: { uri, position: { line: 3, character: 5 }, symbolLabel: label },
  });
  let adapter, session, disposable;
  beforeEach(async () => {
    ({ adapter, disposable } = register());
    session = { launch: await resolveServer(""), serverInfo, state: "running" };
  });
  afterEach(() => disposable.dispose());
  const prepare = (items, overrides = {}) =>
    adapter.prepareMemberCompletions(items, { session, uri, position, prefix: "", ...overrides });

  it("trusts only the exact bundled launch and supported server version", async () => {
    const items = [member("sqrt")];
    assert.equal(prepare(items).refine("sqr")[0].label, "sqrt");
    const modulePath = require.resolve("basedpyright/dist/pyright-langserver.js");
    for (const change of [
      { launch: { ...session.launch } },
      { launch: await resolveServer(modulePath) },
      { launch: await resolveServer("", { modulePath, version: serverInfo.version }) },
      { state: "stopped" },
      { serverInfo: undefined },
      { serverInfo: { ...serverInfo, version: "1.40.4" } },
      { serverInfo: { ...serverInfo, name: "pyright" } },
    ])
      assert.equal(prepare(items, { session: { ...session, ...change } }), null);
  });

  it("refines the prepared dot list repeatedly without retaining stale resolve data", () => {
    const original = member("sqrt");
    const { refine } = prepare([original, member("square")]);
    original.label = "changed";
    original.data.symbolLabel = "changed";
    assert.equal(refine("sqr"), null, "The server decides a potentially fuzzy match");
    assert.equal(refine(""), null);
    assert.equal(refine("š"), null);
    const first = refine("squ");
    first[0].data.position.character = 100;
    const next = refine("SQ");
    assert.deepEqual(
      next.map(({ label }) => label),
      ["sqrt", "square"],
    );
    assert.deepEqual(
      next.map(({ data }) => data.symbolLabel),
      ["sqrt", "square"],
    );
    assert.deepEqual(
      next.map(({ data }) => data.position.character),
      [7, 7],
    );
    assert.ok(next[0].data.position !== next[1].data.position);
  });

  it("declines the entire list for ambiguous labels, edits or unrecognized server data", () => {
    const other = member("isqrt");
    for (const unsafe of [
      member("sqrt"),
      member("šqrt"),
      { ...other, sortText: "07.0001.isqrt" },
      { ...other, kind: 15 },
      { ...other, insertTextFormat: 2, insertText: "isqrt($1)" },
      { ...other, textEdit: { newText: "isqrt" } },
      { ...other, additionalTextEdits: [{ newText: "import math" }] },
      { ...other, commitCharacters: ["("] },
      { ...other, command: { command: "server.action" } },
      ...[
        { uri: uri + ".other" },
        { position: { line: 3, character: 6 } },
        { symbolLabel: "alias" },
        { moduleUri: uri },
        { autoImportText: "from math import isqrt" },
        { unknown: true },
      ].map((change) => ({ ...other, data: { ...other.data, ...change } })),
    ])
      assert.equal(prepare([member("sqrt"), unsafe]), null);
  });
});

describe("ide-basedpyright adapter", () => {
  let adapter;
  let disposable;

  beforeEach(async () => {
    // Applies the configSchema, so the defaults the adapter reads are the ones
    // the manifest declares rather than undefined.
    await lumine.packages.activatePackage("ide-basedpyright");
    ({ adapter, disposable } = register());
  });
  afterEach(async () => {
    disposable.dispose();
    lumine.config.unset("ide-basedpyright.analysis.warnSlowFileEnumeration");
    for (const scopeSelector of [".source.python", ".source.python.ipy"])
      lumine.config.unset("ide-basedpyright.features.diagnostics", { scopeSelector });
    await lumine.packages.deactivatePackage("ide-basedpyright");
  });

  it("registers with the language-server service", () => {
    assert.equal(adapter.id, "ide-basedpyright");
    assert.deepEqual(adapter.grammarScopes, ["source.python", "source.python.ipy"]);
    assert.deepEqual(adapter.settingsKeyPaths, ["ide-basedpyright"]);
    assert.deepEqual(adapter.restartKeyPaths, ["ide-basedpyright.serverPath"]);
  });

  it("keeps push diagnostics independent of the local visibility switches", () => {
    const combinations = [
      { python: false, ipython: false },
      { python: true, ipython: false },
      { python: false, ipython: true },
      { python: true, ipython: true },
    ];

    for (const { python, ipython } of combinations) {
      lumine.config.set("ide-basedpyright.features.diagnostics", python, {
        scopeSelector: ".source.python",
      });
      lumine.config.set("ide-basedpyright.features.diagnostics", ipython, {
        scopeSelector: ".source.python.ipy",
      });

      assert.deepEqual(adapter.getInitializationOptions(), { disablePullDiagnostics: true });
    }
  });

  it("maps editor settings into the server's configuration sections", () => {
    lumine.config.set("ide-basedpyright.analysis.typeCheckingMode", "strict");
    lumine.config.set("ide-basedpyright.analysis.extraPaths", ["src", "vendor"]);
    lumine.config.set("ide-basedpyright.pythonPath", "/usr/bin/python3");

    const settings = adapter.getSettings();
    assert.equal(settings.python.pythonPath, "/usr/bin/python3");
    assert.equal(settings.python.analysis.typeCheckingMode, "strict");
    assert.deepEqual(settings.python.analysis.extraPaths, ["src", "vendor"]);
    // The server pulls both spellings of both sections; every answer must
    // agree with what was pushed.
    assert.deepEqual(adapter.getWorkspaceConfiguration("python.analysis").extraPaths, [
      "src",
      "vendor",
    ]);
    assert.equal(adapter.getWorkspaceConfiguration("python").pythonPath, "/usr/bin/python3");
    assert.equal(adapter.getWorkspaceConfiguration("basedpyright").pythonPath, "/usr/bin/python3");
    assert.deepEqual(adapter.getWorkspaceConfiguration("basedpyright.analysis").extraPaths, [
      "src",
      "vendor",
    ]);
    assert.equal(adapter.getWorkspaceConfiguration("editor"), undefined);
  });

  it("omits an unset path rather than sending an empty one", () => {
    // Basedpyright merges what it is sent over pyrightconfig.json, so an empty
    // string or list would silently win over the project's own configuration.
    const { python } = adapter.getSettings();
    assert.equal("pythonPath" in python, true);
    assert.equal(python.pythonPath, undefined);
    assert.equal(python.venvPath, undefined);
    assert.equal(python.analysis.stubPath, undefined);
    assert.equal(python.analysis.extraPaths, undefined);
    assert.equal(python.analysis.include, undefined);
    // Booleans have no empty state, so they are always sent.
    assert.equal(python.analysis.useLibraryCodeForTypes, true);
  });

  it("can silence the slow workspace-enumeration warning", () => {
    assert.equal(
      adapter.getWorkspaceConfiguration("basedpyright.analysis").fileEnumerationTimeout,
      undefined,
    );

    lumine.config.set("ide-basedpyright.analysis.warnSlowFileEnumeration", false);

    assert.equal(
      adapter.getWorkspaceConfiguration("basedpyright.analysis").fileEnumerationTimeout,
      Number.MAX_SAFE_INTEGER,
    );
  });
});

describe("ide-basedpyright features", () => {
  const { configSchema } = require("../../package.json");

  it("offers a switch only for what Basedpyright advertises", () => {
    // Verified against the server's own initialize response, not its docs:
    // Basedpyright 1.39.10 adds call hierarchy, inlay hints and semantic tokens
    // over open-source Pyright. Its only formatting capability is the
    // brace-triggered on-type edit; it has no whole-document formatter, code
    // lens, or type hierarchy.
    assert.deepEqual(Object.keys(configSchema.features.properties), [
      "diagnostics",
      "autocomplete",
      "hover",
      "signature",
      "definition",
      "references",
      "callHierarchy",
      "symbols",
      "format",
      "rename",
      "codeActions",
      "inlayHints",
      "semanticTokens",
    ]);
  });

  it("defaults every feature on", () => {
    for (const [name, schema] of Object.entries(configSchema.features.properties))
      assert.equal(`${name}: ${schema.default}`, `${name}: true`);
  });
});

describe("ide-basedpyright shared server resolution", () => {
  it("uses the configured server without reading an invalid managed installation", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    const { resolveServer: resolveWithContext } = require("../../lib/server");
    const launch = await resolveWithContext(context, process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.equal(launch.version, undefined);
    assert.equal(getManagedServer.mock.callCount(), 0);
  });

  it("reports an invalid managed installation before considering the bundled server", async () => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    const { resolveServer: resolveWithContext } = require("../../lib/server");
    await assert.rejects(resolveWithContext(context, ""), {
      message: "The managed installation is corrupt.",
    });
    assert.deepEqual(globalThis.callArgs(getManagedServer), [[]]);
  });

  it("preserves an unavailable selection as null", async () => {
    const { resolveServer: resolveWithContext } = require("../../lib/server");
    const resolver = { select: mock.fn(async () => null) };
    assert.equal(await resolveWithContext({ rootPath: specDirectory, resolver }, ""), null);
  });
});
