const test = require("node:test");
const assert = require("node:assert/strict");
const { copyLegacyRows, setupAppwrite } = require("./setupDatabase.cjs");
const { documentId } = require("../functions/store-api/storeCollections");

function conflict(message) {
  const error = new Error(message);
  error.code = 409;
  return error;
}

function missing(message) {
  const error = new Error(message);
  error.code = 404;
  return error;
}

function createHarness() {
  const state = {
    databases: new Set(),
    collections: new Map(),
    tables: new Map(),
    buckets: new Set(),
    documents: new Map(),
    createDatabaseCalls: 0,
    createCollectionCalls: 0,
    createTableCalls: 0,
  };
  const collectionKey = (databaseId, collectionId) => `${databaseId}:${collectionId}`;
  const documentKey = (databaseId, collectionId, id) => `${databaseId}:${collectionId}:${id}`;
  const databases = {
    async create(id) {
      state.createDatabaseCalls += 1;
      if (state.databases.has(id)) throw conflict("Database already exists.");
      state.databases.add(id);
    },
    async createCollection(databaseId, collectionId, _name, permissions, documentSecurity) {
      state.createCollectionCalls += 1;
      const key = collectionKey(databaseId, collectionId);
      if (state.collections.has(key)) throw conflict("Collection already exists.");
      state.collections.set(key, {
        $id: collectionId,
        attributes: [],
        indexes: [],
        permissions,
        documentSecurity,
      });
    },
    async getCollection(databaseId, collectionId) {
      return structuredClone(state.collections.get(collectionKey(databaseId, collectionId)));
    },
    async createStringAttribute(databaseId, collectionId, key, size) {
      return addAttribute(databaseId, collectionId, key, "string", size);
    },
    async createFloatAttribute(databaseId, collectionId, key) {
      return addAttribute(databaseId, collectionId, key, "float");
    },
    async createIntegerAttribute(databaseId, collectionId, key) {
      return addAttribute(databaseId, collectionId, key, "integer");
    },
    async createBooleanAttribute(databaseId, collectionId, key) {
      return addAttribute(databaseId, collectionId, key, "boolean");
    },
    async createIndex(databaseId, collectionId, key, type, attributes) {
      const collection = state.collections.get(collectionKey(databaseId, collectionId));
      if (collection.indexes.some((index) => index.key === key)) throw conflict("Index already exists.");
      collection.indexes.push({ key, type, attributes, status: "available" });
    },
    async getDocument(databaseId, collectionId, id) {
      const document = state.documents.get(documentKey(databaseId, collectionId, id));
      if (!document) throw missing("Document not found.");
      return structuredClone(document);
    },
    async createDocument(databaseId, collectionId, id, data) {
      const key = documentKey(databaseId, collectionId, id);
      if (state.documents.has(key)) throw conflict("Document already exists.");
      const document = { $id: id, ...structuredClone(data) };
      state.documents.set(key, document);
      return document;
    },
    async updateDocument(databaseId, collectionId, id, data) {
      const key = documentKey(databaseId, collectionId, id);
      if (!state.documents.has(key)) throw missing("Document not found.");
      const document = { ...state.documents.get(key), ...structuredClone(data) };
      state.documents.set(key, document);
      return document;
    },
    async deleteDocument(databaseId, collectionId, id) {
      state.documents.delete(documentKey(databaseId, collectionId, id));
    },
    async listDocuments(databaseId, collectionId, queries) {
      const documents = [...state.documents.entries()]
        .filter(([key]) => key.startsWith(`${databaseId}:${collectionId}:`))
        .map(([, document]) => document);
      let offset = 0;
      let limit = documents.length;
      for (const encodedQuery of queries) {
        const query = JSON.parse(encodedQuery);
        if (query.method === "offset") offset = query.values[0];
        if (query.method === "limit") limit = query.values[0];
      }
      return { documents: documents.slice(offset, offset + limit), total: documents.length };
    },
  };

  function addAttribute(databaseId, collectionId, key, type, size) {
    const collection = state.collections.get(collectionKey(databaseId, collectionId));
    if (collection.attributes.some((attribute) => attribute.key === key)) {
      throw conflict("Attribute already exists.");
    }
    collection.attributes.push({ key, type, size, status: "available" });
  }

  const tablesDB = {
    async createTable(databaseId, tableId) {
      state.createTableCalls += 1;
      const key = collectionKey(databaseId, tableId);
      if (state.tables.has(key)) throw conflict("Table already exists.");
      state.tables.set(key, { columns: [], indexes: [], rows: new Map() });
    },
    async createStringColumn(databaseId, tableId, key) {
      const table = state.tables.get(collectionKey(databaseId, tableId));
      if (table.columns.some((column) => column.key === key)) throw conflict("Column already exists.");
      table.columns.push({ key, status: "available" });
    },
    async getTable(databaseId, tableId) {
      return structuredClone(state.tables.get(collectionKey(databaseId, tableId)));
    },
    async createIndex(databaseId, tableId, key) {
      const table = state.tables.get(collectionKey(databaseId, tableId));
      if (table.indexes.some((index) => index.key === key)) throw conflict("Index already exists.");
      table.indexes.push({ key });
    },
    async listRows(databaseId, tableId) {
      const table = state.tables.get(collectionKey(databaseId, tableId));
      const rows = table ? [...table.rows.values()] : [];
      return { rows, total: rows.length };
    },
  };
  const storage = {
    async createBucket(id) {
      if (state.buckets.has(id)) throw conflict("Bucket already exists.");
      state.buckets.add(id);
    },
  };
  return { databases, state, storage, tablesDB };
}

test("Appwrite setup is idempotent and preserves existing projection documents", async () => {
  const harness = createHarness();
  const config = {
    databaseId: "mekala_store_db",
    tableId: "store_records",
    productsCollectionId: "mekala_products",
    ordersCollectionId: "mekala_orders",
    bucketId: "catalog_images",
  };
  await setupAppwrite({ ...harness, config, log: () => {} });

  const productsCollection = harness.state.collections.get("mekala_store_db:mekala_products");
  const ordersCollection = harness.state.collections.get("mekala_store_db:mekala_orders");
  assert.deepEqual(
    productsCollection.attributes.map((attribute) => attribute.key),
    ["productId", "name", "slug", "category", "description", "price", "image", "stock", "isAvailable", "createdAt", "updatedAt", "data"],
  );
  assert.deepEqual(
    ordersCollection.attributes.map((attribute) => attribute.key),
    ["orderId", "customerId", "customerName", "phone", "address", "items", "subtotal", "deliveryFee", "total", "paymentMethod", "paymentStatus", "orderStatus", "createdAt", "updatedAt", "data"],
  );
  assert.equal(productsCollection.documentSecurity, true);
  assert.deepEqual(productsCollection.permissions, []);
  assert.deepEqual(
    ordersCollection.indexes.map((index) => index.key),
    ["customer_created_idx", "status_created_idx"],
  );

  const productKey = `mekala_store_db:mekala_products:${documentId("product", "goat-curry-cut")}`;
  const existingProduct = harness.state.documents.get(productKey);
  existingProduct.name = "Keep this existing name";
  harness.state.documents.set(productKey, existingProduct);
  const resourceCounts = {
    databases: harness.state.databases.size,
    collections: harness.state.collections.size,
    tables: harness.state.tables.size,
    buckets: harness.state.buckets.size,
    products: [...harness.state.documents.keys()].filter((key) => key.includes(":mekala_products:")).length,
  };

  const result = await setupAppwrite({ ...harness, config, log: () => {} });

  assert.deepEqual(result, {
    databaseId: "mekala_store_db",
    tableId: "store_records",
    productsCollectionId: "mekala_products",
    ordersCollectionId: "mekala_orders",
    bucketId: "catalog_images",
    migration: { copied: 0, skipped: 0 },
  });
  assert.equal(harness.state.createDatabaseCalls, 2);
  assert.equal(harness.state.createCollectionCalls, 4);
  assert.equal(harness.state.createTableCalls, 2);
  assert.deepEqual({
    databases: harness.state.databases.size,
    collections: harness.state.collections.size,
    tables: harness.state.tables.size,
    buckets: harness.state.buckets.size,
    products: [...harness.state.documents.keys()].filter((key) => key.includes(":mekala_products:")).length,
  }, resourceCounts);
  assert.equal(harness.state.documents.get(productKey).name, "Keep this existing name");
});

test("legacy row copy skips existing rows without overwriting target values", async () => {
  const sourceRows = [
    { $id: "row-existing", path: "orders/order-1", value: "{\"total\":100}" },
    { $id: "row-new", path: "products/product-1", value: "{\"price\":5}" },
    { $id: "lock", path: "__meta/transaction-lock", value: "{}" },
  ];
  const targetRows = new Map([
    ["row-existing", { $id: "row-existing", path: "orders/order-1", value: "{\"total\":200}" }],
  ]);
  const tablesDB = {
    async listRows(databaseId) {
      return { rows: databaseId === "legacy" ? sourceRows : [...targetRows.values()], total: databaseId === "legacy" ? sourceRows.length : targetRows.size };
    },
    async createRow(_databaseId, _tableId, id, data) {
      if (targetRows.has(id)) throw conflict("Row already exists.");
      targetRows.set(id, { $id: id, ...data });
    },
  };

  const result = await copyLegacyRows(tablesDB, {
    sourceDatabaseId: "legacy",
    sourceTableId: "store_records",
    databaseId: "target",
    tableId: "store_records",
  });

  assert.deepEqual(result, { copied: 1, skipped: 1 });
  assert.equal(targetRows.get("row-existing").value, "{\"total\":200}");
  assert.equal(targetRows.has("row-new"), true);
  assert.equal(targetRows.has("lock"), false);
});
