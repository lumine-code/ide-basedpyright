const { serverContext } = require("./server-context");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const { LspTestClient } = require(
  path.join(lumine.packages.resolvePackagePath("ide"), "spec", "helpers", "live-lsp-client"),
);

class LiveLspClient extends LspTestClient {
  constructor(adapter, rootPath) {
    super(adapter, rootPath, { timeout: 15000 });
    this.dynamicRegistrations = new Map();
    this.partialResults = new Map();
    this.partialResultCounter = 0;
  }

  async start() {
    const launch = await this.adapter.resolveServer(serverContext({ rootPath: this.rootPath }));
    this.connect(launch);

    // vscode-jsonrpc reserves $/progress for its token API, so a catch-all
    // notification handler never sees it. A named handler mirrors ide
    // and makes work-done progress observable in the live specs.
    this.connection.onNotification("$/progress", (params) => {
      const partial = this.partialResults.get(params.token);
      if (partial) partial(params.value);
      else this.notifications.push({ method: "$/progress", params });
    });

    this.connection.onRequest("workspace/applyEdit", () => ({ applied: true }));
    this.connection.onRequest("workspace/workspaceFolders", () => this.workspaceFolders);
    this.connection.onRequest("client/registerCapability", ({ registrations = [] }) => {
      for (const registration of registrations)
        this.dynamicRegistrations.set(registration.id, registration);
      return null;
    });
    this.connection.onRequest("client/unregisterCapability", (params) => {
      for (const registration of params.unregisterations || params.unregistrations || [])
        this.dynamicRegistrations.delete(registration.id);
      return null;
    });
    this.connection.onRequest("window/workDoneProgress/create", () => null);
    this.connection.listen();

    const rootUri = pathToFileURL(this.rootPath).href;
    this.workspaceFolders = [{ uri: rootUri, name: path.basename(this.rootPath) }];
    const initializationOptions = await this.adapter.getInitializationOptions?.({
      rootPath: this.rootPath,
      rootUri,
    });
    const result = await this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "Lumine adapter integration specs", version: "1.0.0" },
      rootUri,
      workspaceFolders: this.workspaceFolders,
      capabilities: {
        workspace: {
          applyEdit: true,
          configuration: true,
          workspaceFolders: true,
          diagnostics: { refreshSupport: true },
          workspaceEdit: {
            documentChanges: true,
            resourceOperations: ["create", "rename", "delete"],
          },
        },
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: true },
          publishDiagnostics: { relatedInformation: true, versionSupport: true },
          diagnostic: { dynamicRegistration: true, relatedDocumentSupport: true },
          completion: {
            dynamicRegistration: true,
            completionItem: {
              snippetSupport: true,
              labelDetailsSupport: true,
              documentationFormat: ["markdown", "plaintext"],
            },
          },
          hover: { dynamicRegistration: true, contentFormat: ["markdown", "plaintext"] },
          signatureHelp: { dynamicRegistration: true },
          definition: { dynamicRegistration: true, linkSupport: true },
          references: { dynamicRegistration: true },
          documentSymbol: { dynamicRegistration: true, hierarchicalDocumentSymbolSupport: true },
          onTypeFormatting: { dynamicRegistration: true },
          rename: { dynamicRegistration: true, prepareSupport: true },
          codeAction: { dynamicRegistration: true, dataSupport: true },
          inlayHint: { dynamicRegistration: true },
          semanticTokens: {
            dynamicRegistration: true,
            requests: { full: true },
            tokenTypes: [],
            tokenModifiers: [],
            formats: ["relative"],
          },
        },
        window: { workDoneProgress: true },
        general: { positionEncodings: ["utf-16"] },
      },
      initializationOptions,
    });
    this.connection.sendNotification("initialized", {});
    if (!launch.pullsInitialSettings)
      this.connection.sendNotification("workspace/didChangeConfiguration", {
        settings: (await this.adapter.getSettings?.(this.configurationContext())) ?? {},
      });
    return result;
  }

  open(uri, text) {
    this.connection.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "python", version: 1, text },
    });
  }

  registrations(method) {
    return [...this.dynamicRegistrations.values()].filter(
      (registration) => registration.method === method,
    );
  }

  startWorkspaceDiagnostics() {
    const token = `ide-basedpyright-live-diagnostic-${++this.partialResultCounter}`;
    const items = [];
    const provider = this.registrations("textDocument/diagnostic")[0]?.registerOptions;
    const params = { previousResultIds: [], partialResultToken: token };
    if (provider?.identifier) params.identifier = provider.identifier;
    this.partialResults.set(token, (partial) => items.push(...(partial?.items || [])));
    // Basedpyright keeps the workspace request open after returning its first
    // partial batch. That is useful to this spec: production ide also
    // consumes the partial results, while work-done progress is a separate
    // token whose `end` is the behavior under test. Own the eventual rejection
    // so teardown does not leave an unhandled promise.
    const pending = this.connection
      .sendRequest("workspace/diagnostic", params)
      .then(
        (report) => items.push(...(report?.items || [])),
        () => {},
      )
      .finally(() => this.partialResults.delete(token));
    return { items, pending };
  }

  waitFor(check, label, timeout = 30000) {
    return globalThis.conditionPromise(
      check,
      () => label + "; stderr: " + this.stderr,
      timeout,
      25,
    );
  }

  async stop() {
    try {
      await super.stop();
    } finally {
      if (this.launch?.fileCancellationFolder)
        await fs.promises.rm(this.launch.fileCancellationFolder, { recursive: true, force: true });
    }
  }
}

exports.LiveLspClient = LiveLspClient;
exports.fileUri = (filePath) => pathToFileURL(filePath).href;
