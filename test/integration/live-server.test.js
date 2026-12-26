const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const main = require("../../lib/main");
const { LiveLspClient, fileUri } = require("../../spec/helpers/live-lsp-client");

const DIAGNOSTIC_SCOPES = [".source.python", ".source.python.ipy"];

describe("ide-basedpyright bundled server", () => {
  let adapter, client, disposable, rootPath;

  beforeEach(
    async () => {
      // A cold Basedpyright process can take more than 15 seconds to finish its
      // dynamic capability registration on a loaded Windows CI runner.

      rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "ide-basedpyright-live-"));
      await lumine.packages.activatePackage("ide-basedpyright");
      disposable = main.consumeIde({
        registerAdapter(registered) {
          adapter = registered;
          return { dispose() {} };
        },
      });
      client = new LiveLspClient(adapter, rootPath);
    },
    { timeout: 60000 },
  );

  afterEach(
    async () => {
      await client.stop();
      disposable.dispose();
      lumine.config.unset("ide-basedpyright.analysis.diagnosticMode");
      lumine.config.unset("ide-basedpyright.features.diagnostics");
      for (const scopeSelector of DIAGNOSTIC_SCOPES)
        lumine.config.unset("ide-basedpyright.features.diagnostics", { scopeSelector });
      await lumine.packages.deactivatePackage("ide-basedpyright");
      fs.rmSync(rootPath, { recursive: true, force: true });
    },
    { timeout: 60000 },
  );

  it(
    "advertises and serves Basedpyright's complete shared IDE surface",
    { timeout: 60000 },
    async () => {
      lumine.config.set("ide-basedpyright.analysis.diagnosticMode", "workspace");
      const filePath = path.join(rootPath, "example.py");
      const source = 'answer: int = "wrong"\nanswer.bi';
      fs.writeFileSync(filePath, source);
      const { capabilities, serverInfo } = await client.start();
      assert.equal(serverInfo.name, "basedpyright");
      assert.deepEqual(capabilities.notebookDocumentSync.notebookSelector[0].cells, [
        { language: "python" },
      ]);
      assert.equal(capabilities.callHierarchyProvider, true);
      assert.equal(capabilities.inlayHintProvider, true);
      assert.equal(capabilities.semanticTokensProvider.full, true);
      assert.equal(capabilities.documentOnTypeFormattingProvider.firstTriggerCharacter, "{");

      const uri = fileUri(filePath);
      client.open(uri, source);
      const diagnostics = await client.waitFor(() => {
        const reports = client
          .messages("textDocument/publishDiagnostics")
          .map(({ params }) => params);
        return reports.some(({ diagnostics = [] }) =>
          diagnostics.some(({ message }) => /assign/i.test(message)),
        )
          ? reports.flatMap(({ diagnostics = [] }) => diagnostics)
          : null;
      }, "assignment diagnostic");
      assert.equal(
        diagnostics.some(({ message }) => /assign/i.test(message)),
        true,
      );
      assert.deepEqual(client.registrations("textDocument/diagnostic"), []);

      const completion = await client.request("textDocument/completion", {
        textDocument: { uri },
        position: { line: 1, character: 9 },
      });
      const items = Array.isArray(completion) ? completion : completion.items;
      assert.ok(items.map(({ label }) => label).includes("bit_count"));
    },
  );

  it(
    "finishes workspace progress in push mode when diagnostics are disabled",
    { timeout: 60000 },
    async () => {
      lumine.config.set("ide-basedpyright.analysis.diagnosticMode", "workspace");
      for (const scopeSelector of DIAGNOSTIC_SCOPES)
        lumine.config.set("ide-basedpyright.features.diagnostics", false, { scopeSelector });
      const filePath = path.join(rootPath, "example.py");
      const source = 'answer: int = "wrong"\nprint(answer)\n';
      fs.writeFileSync(filePath, source);

      await client.start();
      const uri = fileUri(filePath);
      client.open(uri, source);
      await Promise.all([
        client.request("textDocument/documentSymbol", { textDocument: { uri } }),
        client.request("textDocument/semanticTokens/full", { textDocument: { uri } }),
        client.request("textDocument/inlayHint", {
          textDocument: { uri },
          range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
        }),
      ]);

      const progress = await client.waitFor(() => {
        const values = client.messages("$/progress").map(({ params }) => params.value);
        return values.some(({ kind }) => kind === "end") ? values : null;
      }, "closed workspace progress");
      assert.equal(
        progress.some(({ kind }) => kind === "begin"),
        true,
      );
      assert.equal(
        progress.some(({ kind }) => kind === "report"),
        true,
      );
      assert.deepEqual(client.registrations("textDocument/diagnostic"), []);
    },
  );

  for (const { label, python, ipython, extension } of [
    { label: "Python", python: true, ipython: false, extension: "ipy" },
    { label: "IPython", python: false, ipython: true, extension: "py" },
  ]) {
    it(
      `finishes workspace progress when only ${label} diagnostics are visible`,
      { timeout: 60000 },
      async () => {
        lumine.config.set("ide-basedpyright.analysis.diagnosticMode", "workspace");
        lumine.config.set("ide-basedpyright.features.diagnostics", python, {
          scopeSelector: ".source.python",
        });
        lumine.config.set("ide-basedpyright.features.diagnostics", ipython, {
          scopeSelector: ".source.python.ipy",
        });
        const pythonPath = path.join(rootPath, "workspace.py");
        fs.writeFileSync(pythonPath, 'workspace_value: int = "wrong"\n');
        const filePath = path.join(rootPath, `active.${extension}`);
        const source = 'active_value: int = "wrong"\nprint(active_value)\n';
        fs.writeFileSync(filePath, source);

        await client.start();
        const uri = fileUri(filePath);
        client.open(uri, source);
        await Promise.all([
          client.request("textDocument/documentSymbol", { textDocument: { uri } }),
          client.request("textDocument/semanticTokens/full", { textDocument: { uri } }),
          client.request("textDocument/inlayHint", {
            textDocument: { uri },
            range: { start: { line: 0, character: 0 }, end: { line: 2, character: 0 } },
          }),
        ]);
        await client.waitFor(
          () => client.messages("textDocument/publishDiagnostics").length,
          "pushed workspace diagnostics",
        );

        const progress = await client.waitFor(() => {
          const values = client.messages("$/progress").map(({ params }) => params.value);
          return values.some(({ kind }) => kind === "end") ? values : null;
        }, "closed workspace progress");
        assert.equal(
          progress.some(({ kind }) => kind === "begin"),
          true,
        );
        assert.equal(
          progress.some(({ kind }) => kind === "report"),
          true,
        );
        assert.deepEqual(client.registrations("textDocument/diagnostic"), []);
      },
    );
  }
});
