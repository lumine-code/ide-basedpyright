const { describe, beforeEach, afterEach, mock, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable, Disposable } = require("lumine");

describe("IPython source provider ownership", () => {
  let main, editor, adapter, leases;

  beforeEach(async () => {
    const pack = await lumine.packages.activatePackage("ide-basedpyright");
    main = pack.mainModule;
    leases = new CompositeDisposable();
    editor = await lumine.workspace.open();
    leases.add(
      main.consumeIde({
        registerAdapter(value) {
          adapter = value;
          return new Disposable();
        },
      }),
    );
  });

  afterEach(async () => {
    leases.dispose();
    await lumine.packages.deactivatePackage("ide-basedpyright");
    editor.destroy();
  });

  function provider(name) {
    const snapshot = { name, isCurrent: () => true };
    return {
      isApplicable: () => true,
      project: mock.fn(async () => snapshot),
      snapshot,
    };
  }

  function publish(service) {
    const edge = lumine.packages.serviceHub.provide("ipython.source", "1.0.0", service);
    leases.add(edge);
    return edge;
  }

  it("keeps a shared payload available until its last ServiceHub edge retires", async () => {
    const source = provider("Shared");
    const first = publish(source);
    const second = publish(source);
    first.dispose();
    assert.equal(await adapter.getDocumentProjection(editor), source.snapshot);
    second.dispose();
    await assert.rejects(adapter.getDocumentProjection(editor));
  });

  it("uses the newest distinct provider and falls back when it retires", async () => {
    const first = provider("First");
    const second = provider("Second");
    publish(first);
    const newer = publish(second);
    assert.equal(await adapter.getDocumentProjection(editor), second.snapshot);
    newer.dispose();
    assert.equal(await adapter.getDocumentProjection(editor), first.snapshot);
  });

  it("ignores an old manual lease after reactivation with the same payload", async () => {
    const source = provider("Shared");
    const old = main.consumeIPythonSource(source);
    leases.add(old);
    await lumine.packages.deactivatePackage("ide-basedpyright");
    const pack = await lumine.packages.activatePackage("ide-basedpyright");
    main = pack.mainModule;
    leases.add(main.consumeIPythonSource(source));
    leases.add(
      main.consumeIde({
        registerAdapter(value) {
          adapter = value;
          return new Disposable();
        },
      }),
    );
    old.dispose();
    assert.equal(await adapter.getDocumentProjection(editor), source.snapshot);
  });

  it("rejects a projection returned after its source edge retires", async () => {
    const source = provider("Late");
    let resolve;
    const result = new Promise((done) => {
      resolve = done;
    });
    source.project.mock.mockImplementation(() => result);
    const edge = publish(source);
    const pending = adapter.getDocumentProjection(editor);
    edge.dispose();
    resolve(source.snapshot);
    await assert.rejects(pending);
  });

  it("keeps a pending projection valid while one shared edge remains", async () => {
    const source = provider("Shared");
    let resolve;
    const result = new Promise((done) => {
      resolve = done;
    });
    source.project.mock.mockImplementation(() => result);
    const first = publish(source);
    publish(source);
    const pending = adapter.getDocumentProjection(editor);
    first.dispose();
    resolve(source.snapshot);
    assert.equal(await pending, source.snapshot);
  });

  it("does not accept an old adapter projection after package deactivation", async () => {
    const source = provider("Late");
    let resolve;
    const result = new Promise((done) => {
      resolve = done;
    });
    source.project.mock.mockImplementation(() => result);
    publish(source);
    const pending = adapter.getDocumentProjection(editor);
    await lumine.packages.deactivatePackage("ide-basedpyright");
    resolve(source.snapshot);
    await assert.rejects(pending);
  });

  it("preserves live provider errors", async () => {
    const source = provider("Failed");
    const failure = new Error("Current source failed");
    source.project.mock.mockImplementation(async () => {
      throw failure;
    });
    publish(source);
    await assert.rejects(adapter.getDocumentProjection(editor), {
      message: "Current source failed",
    });
  });

  it("rejects a projection superseded by a newer source provider", async () => {
    const old = provider("Old");
    let resolve;
    const result = new Promise((done) => {
      resolve = done;
    });
    old.project.mock.mockImplementation(() => result);
    publish(old);
    const pending = adapter.getDocumentProjection(editor);
    const newer = provider("New");
    publish(newer);
    resolve(old.snapshot);
    await assert.rejects(pending);
    assert.equal(await adapter.getDocumentProjection(editor), newer.snapshot);
  });

  it("does not invoke projection work after applicability retires the provider", async () => {
    const source = provider("Retired");
    const edge = publish(source);
    source.isApplicable = () => {
      edge.dispose();
      return true;
    };
    await assert.rejects(adapter.getDocumentProjection(editor));
    assert.equal(source.project.mock.callCount(), 0);
  });

  it("normalizes an obsolete provider failure to unavailable projection", async () => {
    const source = provider("Retired");
    let reject;
    const result = new Promise((resolve, fail) => {
      reject = fail;
    });
    source.project.mock.mockImplementation(() => result);
    const edge = publish(source);
    const pending = adapter.getDocumentProjection(editor);
    edge.dispose();
    reject(new Error("Obsolete source failed"));
    await assert.rejects(pending, {
      message: "IPython source projection is unavailable for this document",
    });
  });

  for (const method of ["applicability", "snapshot"]) {
    it(`normalizes retired ${method} errors while preserving live ones`, async () => {
      const source = provider("Retired");
      const edge = publish(source);
      const fail = () => {
        edge.dispose();
        throw new Error(`Obsolete ${method} error`);
      };
      if (method === "applicability") source.isApplicable = fail;
      else source.snapshot.isCurrent = fail;
      await assert.rejects(adapter.getDocumentProjection(editor), {
        message: "IPython source projection is unavailable for this document",
      });

      const live = provider("Live");
      const liveFailure = () => {
        throw new Error(`Current ${method} error`);
      };
      if (method === "applicability") live.isApplicable = liveFailure;
      else live.snapshot.isCurrent = liveFailure;
      publish(live);
      await assert.rejects(adapter.getDocumentProjection(editor), {
        message: `Current ${method} error`,
      });
    });
  }
});
