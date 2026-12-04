const crypto = require("node:crypto");
const { Query } = require("node-appwrite");

const PAGE_SIZE = 100;
const MAX_TRANSACTION_OPERATIONS = 100;
const MAX_VALUE_LENGTH = 16000;
const LOCK_PATH = "__meta/transaction-lock";
const LOCK_ID = documentId(LOCK_PATH);

function documentId(path) {
  return crypto.createHash("sha256").update(path).digest("hex").slice(0, 32);
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function decodeRecord(record) {
  try {
    return JSON.parse(record.value);
  } catch {
    throw new Error(`Appwrite store record "${record.path}" contains invalid JSON.`);
  }
}

function setNested(root, path, value) {
  const keys = path ? path.split("/") : [];
  if (!keys.length) return value;
  let node = root;
  keys.slice(0, -1).forEach((key) => {
    if (!node[key] || typeof node[key] !== "object" || Array.isArray(node[key])) node[key] = {};
    node = node[key];
  });
  node[keys[keys.length - 1]] = value;
  return root;
}

function deleteNested(root, path) {
  const keys = path ? path.split("/") : [];
  if (!keys.length) return {};
  let node = root;
  for (const key of keys.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== "object" || Array.isArray(node[key])) return root;
    node = node[key];
  }
  delete node[keys[keys.length - 1]];
  return root;
}

function flatten(path, value, result = []) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (!entries.length && path) result.push({ path, value: "{}" });
    else entries.forEach(([key, child]) => flatten(path ? `${path}/${key}` : key, child, result));
  } else {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string" || serialized.length > MAX_VALUE_LENGTH) {
      throw new Error(`Appwrite store value at "${path}" exceeds the supported size.`);
    }
    result.push({ path, value: serialized });
  }
  return result;
}

function isWithin(path, base) {
  return !base || path === base || path.startsWith(`${base}/`);
}

function buildSubtree(records, path) {
  const matching = records.filter((record) => isWithin(record.path, path));
  const exact = matching.find((record) => record.path === path);
  let result = exact ? decodeRecord(exact) : {};
  for (const record of matching) {
    if (record.path === path) continue;
    const relativePath = path ? record.path.slice(path.length + 1) : record.path;
    result = setNested(result, relativePath, decodeRecord(record));
  }
  return matching.length ? result : null;
}

function createAppwriteDatabase(tablesDB, databaseId, tableId, { onCommit, onCommitError } = {}) {
  async function listAll() {
    const documents = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await tablesDB.listRows(databaseId, tableId, [
        Query.limit(PAGE_SIZE),
        Query.offset(offset),
      ]);
      documents.push(...page.rows.filter((row) => !row.path.startsWith("__meta/")));
      if (documents.length >= page.total || page.rows.length === 0) break;
      if (documents.length > 10000) throw new Error("Appwrite store exceeded the supported record count.");
    }
    return documents;
  }

  async function listSubtree(path) {
    const queries = [
      Query.limit(PAGE_SIZE),
      Query.startsWith("path", path ? `${path}/` : ""),
    ];
    const documents = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await tablesDB.listRows(databaseId, tableId, [
        ...queries,
        Query.offset(offset),
      ]);
      documents.push(...page.rows);
      if (documents.length >= page.total || page.rows.length === 0) break;
      if (documents.length > 10000) throw new Error("Appwrite store exceeded the supported record count.");
    }
    if (path) {
      const exact = await tablesDB.listRows(databaseId, tableId, [
        Query.equal("path", path),
        Query.limit(1),
      ]);
      documents.push(...exact.rows);
    }
    return documents;
  }

  async function read(path) {
    const records = path ? await listSubtree(path) : await listAll();
    return buildSubtree(records, path);
  }

  async function writeOperations(beforeRecords, path, value) {
    const before = new Map(beforeRecords
      .filter((record) => isWithin(record.path, path))
      .map((record) => [record.path, record]));
    const after = value === null || value === undefined ? [] : flatten(path, value);
    const afterByPath = new Map(after.map((record) => [record.path, record]));
    const operations = [];

    before.forEach((record, key) => {
      if (!afterByPath.has(key)) {
        operations.push({
          action: "delete",
          databaseId,
          tableId,
          rowId: record.$id,
        });
      }
    });
    after.forEach((record) => {
      const existing = before.get(record.path);
      if (existing && existing.value === record.value) return;
      operations.push({
        action: existing ? "update" : "create",
        databaseId,
        tableId,
        rowId: documentId(record.path),
        ...(existing ? {} : { data: { path: record.path, value: record.value } }),
        ...(existing ? { data: { path: record.path, value: record.value } } : {}),
      });
    });

    if (!operations.length) return;
    if (operations.length > MAX_TRANSACTION_OPERATIONS) {
      throw new Error(`Appwrite transaction needs ${operations.length} operations; the limit is ${MAX_TRANSACTION_OPERATIONS}.`);
    }
    const transaction = await tablesDB.createTransaction(60);
    try {
      await tablesDB.createOperations(transaction.$id, operations);
      await tablesDB.updateTransaction(transaction.$id, true);
    } catch (error) {
      await tablesDB.updateTransaction(transaction.$id, false, true).catch(() => {});
      throw error;
    }
    if (onCommit) {
      const pathsByRowId = new Map(beforeRecords.map((record) => [record.$id, record.path]));
      const changedPaths = operations.map((operation) => (
        operation.data?.path || pathsByRowId.get(operation.rowId)
      )).filter(Boolean);
      try {
        await onCommit(changedPaths);
      } catch (error) {
        if (!onCommitError) throw error;
        onCommitError(error, changedPaths);
      }
    }
  }

  async function mutate(path, updater) {
    const lock = await acquireLock();
    try {
      const snapshot = await listAll();
      const current = buildSubtree(snapshot, path);
      const next = updater(clone(current));
      if (next === undefined) {
        return { committed: false, snapshot: { val: () => clone(current) } };
      }
      await writeOperations(snapshot, path, next);
      return { committed: true, snapshot: { val: () => clone(next) } };
    } finally {
      await tablesDB.deleteRow(databaseId, tableId, lock).catch((error) => {
        if (error?.code !== 404) throw error;
      });
    }
  }

  async function acquireLock() {
    const startedAt = Date.now();
    while (Date.now() - startedAt < 20000) {
      try {
        await tablesDB.createRow(databaseId, tableId, LOCK_ID, {
          path: LOCK_PATH,
          value: JSON.stringify({ createdAt: Date.now() }),
        });
        return LOCK_ID;
      } catch (error) {
        if (error?.code !== 409) throw error;
        const page = await tablesDB.listRows(databaseId, tableId, [
          Query.equal("path", LOCK_PATH),
          Query.limit(1),
        ]);
        const lock = page.rows[0];
        if (lock) {
          const createdAt = decodeRecord(lock).createdAt;
          if (!Number.isFinite(createdAt) || Date.now() - createdAt > 60000) {
            await tablesDB.deleteRow(databaseId, tableId, LOCK_ID).catch(() => {});
            continue;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error("Another Appwrite store transaction is still running. Retry shortly.");
  }

  function ref(path = "") {
    const normalizedPath = String(path || "").replace(/^\/+|\/+$/g, "");
    return {
      key: normalizedPath ? normalizedPath.split("/").pop() : null,
      once: async () => {
        const value = await read(normalizedPath);
        return { val: () => clone(value) };
      },
      set: (value) => mutate(normalizedPath, () => value),
      update: async (values) => {
        if (!values || typeof values !== "object" || Array.isArray(values)) {
          throw new Error("Appwrite store updates must be an object.");
        }
        await mutate(normalizedPath, (current) => {
          let updated = current && typeof current === "object" && !Array.isArray(current)
            ? current
            : {};
          Object.entries(values).forEach(([key, value]) => {
            updated = value === null
              ? deleteNested(updated, key)
              : setNested(updated, key, value);
          });
          return updated;
        });
      },
      remove: async () => mutate(normalizedPath, () => null),
      push: () => {
        const key = crypto.randomUUID().replace(/-/g, "").slice(0, 20);
        return { key, set: (value) => ref(normalizedPath ? `${normalizedPath}/${key}` : key).set(value) };
      },
      transaction: async (updateFn) => mutate(normalizedPath, updateFn),
    };
  }

  return { ref };
}

module.exports = { createAppwriteDatabase, flatten, buildSubtree };
