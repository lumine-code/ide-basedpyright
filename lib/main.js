const { resolveServer, managedServer, isBundledLaunch } = require("./server");

const GRAMMAR_SCOPES = ["source.python", "source.python.ipy"];
let ipythonProviders = new Map();
const currentIPythonSource = (providers) => [...providers.values()].at(-1) ?? null;
const unavailableProjection = () =>
  new Error("IPython source projection is unavailable for this document");
const isIPython = (editor) => {
  const scopeName = editor?.getGrammar?.()?.scopeName;
  if (scopeName) return scopeName === "source.python.ipy";
  const descriptor = editor?.getRootScopeDescriptor?.();
  const scopes = Array.isArray(descriptor) ? descriptor : descriptor?.getScopesArray?.() || [];
  if (scopes.length) return scopes.includes("source.python.ipy");
  return /\.ipy$/i.test(editor?.getPath?.() || "");
};
const needsProjection = (editor) =>
  !!editor && lumine.textEditors?.roleFor?.(editor) !== "fragment" && isIPython(editor);
const DISABLED_FILE_ENUMERATION_TIMEOUT = Number.MAX_SAFE_INTEGER;
const setting = (key) => lumine.config.get(`ide-basedpyright.${key}`);

// An empty setting means "no opinion", not "the empty value": Basedpyright
// merges what it is sent over what a `pyrightconfig.json` says, so sending ""
// as a stub path or [] as an include list would silently win over the
// project's own configuration. Booleans have no empty state and are always
// sent.
const text = (key) => setting(key) || undefined;
const list = (key) => {
  const value = setting(key);
  return value?.length ? value : undefined;
};

const analysisSettings = () => ({
  typeCheckingMode: setting("analysis.typeCheckingMode"),
  diagnosticMode: setting("analysis.diagnosticMode"),
  // Basedpyright exposes the warning's delay but no off switch. Its source
  // enumerator compares elapsed milliseconds with this value in seconds, so
  // the largest exact JSON integer disables the notification without skipping
  // the scan itself.
  fileEnumerationTimeout: setting("analysis.warnSlowFileEnumeration")
    ? undefined
    : DISABLED_FILE_ENUMERATION_TIMEOUT,
  extraPaths: list("analysis.extraPaths"),
  stubPath: text("analysis.stubPath"),
  typeshedPaths: list("analysis.typeshedPaths"),
  include: list("analysis.include"),
  exclude: list("analysis.exclude"),
  ignore: list("analysis.ignore"),
  autoSearchPaths: setting("analysis.autoSearchPaths"),
  useLibraryCodeForTypes: setting("analysis.useLibraryCodeForTypes"),
  autoImportCompletions: setting("analysis.autoImportCompletions"),
  logLevel: setting("analysis.logLevel"),
});

const pythonSettings = () => ({
  pythonPath: text("pythonPath"),
  venvPath: text("venvPath"),
  analysis: analysisSettings(),
});

module.exports = {
  activate() {
    ipythonProviders.clear();
    ipythonProviders = new Map();
  },
  deactivate() {
    ipythonProviders.clear();
  },
  consumeIPythonSource(service) {
    const providers = ipythonProviders;
    let record = providers.get(service);
    if (record) record.references++;
    else {
      record = { service, references: 1 };
      providers.set(service, record);
    }
    return new (require("lumine").Disposable)(() => {
      if (providers.get(service) !== record) return;
      if (--record.references === 0) providers.delete(service);
    });
  },
  consumeIde(service) {
    const providers = ipythonProviders;
    const adapter = {
      id: "ide-basedpyright",
      displayName: "Basedpyright Language Server",
      // Keep the real .ipy URI and Python language identifier. Its literal
      // cells are hidden by the shared AST source projection before sync.
      grammarScopes: GRAMMAR_SCOPES,
      getDocumentationCodeBlockProjection({ text, scopeName, language }) {
        return require("./documentation-projections").pythonDoctestProjection(
          text,
          scopeName,
          language,
        );
      },
      needsDocumentTransform: needsProjection,
      prepareMemberCompletions(items, context) {
        if (!isBundledLaunch(context.session.launch)) return null;
        return require("./member-completions")(items, context);
      },
      async getDocumentProjection(editor, { signal } = {}) {
        const record = currentIPythonSource(providers);
        const current = () =>
          ipythonProviders === providers &&
          currentIPythonSource(providers) === record &&
          providers.get(record?.service) === record;
        try {
          if (!record || !current() || !record.service.isApplicable(editor) || !current()) {
            throw unavailableProjection();
          }
          const snapshot = await record.service.project(editor, { signal });
          if (!current() || !snapshot?.isCurrent?.() || !current()) throw unavailableProjection();
          return snapshot;
        } catch (error) {
          if (!current()) throw unavailableProjection();
          throw error;
        }
      },
      sessionScope: "project-root",
      settingsKeyPaths: ["ide-basedpyright"],
      restartKeyPaths: ["ide-basedpyright.serverPath"],
      managedServer,
      async resolveServer(context) {
        return resolveServer(context, setting("serverPath"));
      },
      getInitializationOptions() {
        // Keep the transport independent of local diagnostic visibility. Push
        // reports remain cached while hidden, and workspace analysis can finish
        // its progress without waiting for a disabled client's pull request.
        return { disablePullDiagnostics: true };
      },
      getSettings() {
        return { python: pythonSettings() };
      },
      // Basedpyright asks for both spellings; the answers are the same
      // objects, since its settings are a superset of Pyright's.
      getWorkspaceConfiguration(section) {
        if (section === "python" || section === "basedpyright") return pythonSettings();
        if (section === "python.analysis" || section === "basedpyright.analysis")
          return analysisSettings();
        return section ? undefined : { python: pythonSettings() };
      },
    };

    return service.registerAdapter(adapter);
  },
};
