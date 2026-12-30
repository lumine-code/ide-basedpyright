const { fileURLToPath } = require("node:url");
const { version } = require("basedpyright/package.json");

const identifier = /^[A-Za-z_]\w*$/;
const kinds = new Set([2, 3, 6, 7, 9, 10, 20, 21, 25]);
const fields = new Set(["label", "kind", "sortText", "data"]);
const dataFields = new Set(["uri", "position", "symbolLabel", "funcParensDisabled"]);

function sameFile(uri, wireUri) {
  // Basedpyright can return an escaped lower-case drive letter on Windows.
  if (
    typeof uri !== "string" ||
    typeof wireUri !== "string" ||
    /[?#]/.test(uri) ||
    /[?#]/.test(wireUri)
  )
    return false;
  try {
    const file = (value) =>
      fileURLToPath(value).replace(/^[a-z](?=:)/, (drive) => drive.toUpperCase());
    return file(uri) === file(wireUri);
  } catch {
    return false;
  }
}

// Basedpyright 1.40.3 accepts a contiguous run after skipping an initial
// segment. If its greedy scan could encounter gaps, leave the entire decision
// to the server. An arbitrary subsequence can overmatch (ftl → factorial).
function matches(name, prefix) {
  const start = name.indexOf(prefix[0]);
  if (start < 0) return false;
  if (name.startsWith(prefix, start)) return true;
  let index = start;
  for (let i = 1; i < prefix.length; i++) {
    index = name.indexOf(prefix[i], index + 1);
    if (index < 0) return false;
  }
  return null;
}

// Retain the validated names and wire fields independently of the session,
// the original list and each new result. Resolve needs the current cursor.
function refiner(members, line, column) {
  return (prefix) => {
    if (typeof prefix !== "string" || !identifier.test(prefix)) return null;
    const needle = prefix.toLocaleLowerCase();
    const character = column + prefix.length;
    const results = [];
    for (const { name, label, kind, sortText, data } of members) {
      const match = matches(name, needle);
      if (match === null) return null;
      if (match)
        results.push({ label, kind, sortText, data: { ...data, position: { line, character } } });
    }
    return results.length ? results : null;
  };
}

// Basedpyright 1.40.3 eagerly supplies all insertion data for these plain
// members. A list first requested inside the word can still resolve its docs
// independently, but only the original dot list covers every later prefix.
module.exports = function prepareMemberCompletions(items, { session, uri, position, prefix }) {
  if (
    version !== "1.40.3" ||
    session.serverInfo?.name !== "basedpyright" ||
    session.serverInfo.version !== version ||
    session.state !== "running" ||
    typeof prefix !== "string" ||
    (prefix !== "" && !identifier.test(prefix)) ||
    !Number.isSafeInteger(position?.line) ||
    position.line < 0 ||
    !Number.isSafeInteger(position.character) ||
    position.character <= prefix.length ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > 256
  )
    return null;
  const wireUri = items[0]?.data?.uri;
  if (!sameFile(uri, wireUri)) return null;
  const members = prefix ? null : [];
  const seen = new Set();
  for (const item of items) {
    if (!item || Object.keys(item).some((key) => !fields.has(key))) return null;
    const { label, kind, sortText, data } = item;
    if (
      typeof label !== "string" ||
      !identifier.test(label) ||
      seen.has(label) ||
      !kinds.has(kind) ||
      typeof sortText !== "string" ||
      !/^(?:04|1[0-4])\.9999\./.test(sortText) ||
      sortText.slice(8) !== label ||
      data?.uri !== wireUri ||
      data.symbolLabel !== label ||
      Object.keys(data).some((key) => !dataFields.has(key)) ||
      (data.funcParensDisabled !== undefined && data.funcParensDisabled !== true) ||
      data.position?.line !== position.line ||
      Object.keys(data.position).length !== 2 ||
      data.position.character !== position.character
    )
      return null;
    seen.add(label);
    if (!members) continue;
    // With a nonempty member name, declared and private symbols lose their
    // empty-prefix priority. Enum members and dunder names keep theirs.
    members.push({
      name: label.toLocaleLowerCase(),
      label,
      kind,
      sortText:
        sortText.startsWith("04.") || sortText.startsWith("14.") ? sortText : `12.9999.${label}`,
      data: { ...data },
    });
  }
  const policy = { detailsAreInformational: true };
  if (members) policy.refine = refiner(members, position.line, position.character);
  return policy;
};
