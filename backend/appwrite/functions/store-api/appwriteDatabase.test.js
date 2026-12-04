const test = require("node:test");
const assert = require("node:assert/strict");
const { createAppwriteDatabase } = require("./appwriteDatabase");

function createTablesDB(initialRows = []) {
  const rows = new Map(initialRows.map((row) => [row.$id, structuredClone(row)]));
  let transactionId = 0;
  const transactions = new Map();

  return {
    async listRows(_databaseId, _tableId, queries) {
      let result = [...rows.values()];
      let offset = 0;
      let limit = result.length;
      for (const encodedQuery of queries) {
        const query = JSON.parse(encodedQuery);
        if (query.method === "equal") {
          result = result.filter((row) => query.values.includes(row[query.attribute]));
        } else if (query.method === "startsWith") {
          result = result.filter((row) => row[query.attribute].startsWith(query.values[0]));
        } else if (query.method === "offset") {
          offset = query.values[0];
        } else if (query.method === "limit") {
          limit = query.values[0];
        }
      }
      return { rows: result.slice(offset, offset + limit), total: result.length };
    },
    async createRow(_databaseId, _tableId, rowId, data) {
      if (rows.has(rowId)) {
        const error = new Error("Row already exists.");
        error.code = 409;
        throw error;
      }
      rows.set(rowId, { $id: rowId, ...structuredClone(data) });
      return rows.get(rowId);
    },
    async deleteRow(_databaseId, _tableId, rowId) {
      rows.delete(rowId);
    },
    async createTransaction() {
      const id = `transaction-${++transactionId}`;
      transactions.set(id, []);
      return { $id: id };
    },
    async createOperations(id, operations) {
      transactions.set(id, operations);
    },
    async updateTransaction(id, commit) {
      if (!commit) return;
      for (const operation of transactions.get(id)) {
        if (operation.action === "delete") {
          rows.delete(operation.rowId);
        } else {
          rows.set(operation.rowId, {
            $id: operation.rowId,
            ...structuredClone(operation.data),
          });
        }
      }
    },
    rows,
  };
}

test("Appwrite update replaces requested child values and removes null children", async () => {
  const tablesDB = createTablesDB([
    { $id: "profile", path: "users/customer-1/profile", value: JSON.stringify({ name: "Old name" }) },
    { $id: "cart", path: "users/customer-1/cart/item-1", value: JSON.stringify({ quantity: 2 }) },
    { $id: "other", path: "users/customer-2/profile", value: JSON.stringify({ name: "Other customer" }) },
  ]);
  const database = createAppwriteDatabase(tablesDB, "db", "records");

  await database.ref("users/customer-1").update({
    profile: { name: "New name" },
    cart: null,
  });

  assert.deepEqual((await database.ref("users/customer-1").once("value")).val(), {
    profile: { name: "New name" },
  });
  assert.deepEqual((await database.ref("users/customer-2/profile").once("value")).val(), {
    name: "Other customer",
  });
});

test("Appwrite transaction returning undefined leaves records unchanged", async () => {
  const tablesDB = createTablesDB([
    { $id: "profile", path: "users/customer-1/profile", value: JSON.stringify({ name: "Customer" }) },
  ]);
  const database = createAppwriteDatabase(tablesDB, "db", "records");

  const result = await database.ref("users/customer-1/profile").transaction(() => undefined);

  assert.equal(result.committed, false);
  assert.deepEqual(result.snapshot.val(), { name: "Customer" });
  assert.deepEqual((await database.ref("users/customer-1/profile").once("value")).val(), { name: "Customer" });
});

test("committed product and order changes are delivered to projection sync", async () => {
  const tablesDB = createTablesDB();
  const committedPaths = [];
  const database = createAppwriteDatabase(tablesDB, "db", "records", {
    onCommit: async (paths) => committedPaths.push(...paths),
  });

  await database.ref().transaction((state) => ({
    ...state,
    products: { product1: { price: 12 } },
    orders: { order1: { total: 24 } },
  }));

  assert.deepEqual(new Set(committedPaths), new Set([
    "products/product1/price",
    "orders/order1/total",
  ]));
});
