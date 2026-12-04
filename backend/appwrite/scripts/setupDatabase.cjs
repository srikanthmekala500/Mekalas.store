const {
  Client,
  Databases,
  DatabasesIndexType,
  Permission,
  Query,
  Role,
  Storage,
  TablesDB,
  TablesDBIndexType,
} = require("node-appwrite");
const defaultProducts = require("../../catalog.json");
const { createAppwriteDatabase } = require("../functions/store-api/appwriteDatabase");
const { createStoreCollections } = require("../functions/store-api/storeCollections");

const PRODUCT_ATTRIBUTES = [
  ["productId", "createStringAttribute", [128, true]],
  ["name", "createStringAttribute", [255, true]],
  ["slug", "createStringAttribute", [255, true]],
  ["category", "createStringAttribute", [128, true]],
  ["description", "createStringAttribute", [4096, true]],
  ["price", "createFloatAttribute", [true, 0]],
  ["image", "createStringAttribute", [2048, true]],
  ["stock", "createIntegerAttribute", [true, 0]],
  ["isAvailable", "createBooleanAttribute", [true]],
  ["createdAt", "createStringAttribute", [40, true]],
  ["updatedAt", "createStringAttribute", [40, true]],
  ["data", "createStringAttribute", [16000, true]],
];

const ORDER_ATTRIBUTES = [
  ["orderId", "createStringAttribute", [128, true]],
  ["customerId", "createStringAttribute", [128, true]],
  ["customerName", "createStringAttribute", [255, true]],
  ["phone", "createStringAttribute", [64, true]],
  ["address", "createStringAttribute", [2048, true]],
  ["items", "createStringAttribute", [16000, true]],
  ["subtotal", "createFloatAttribute", [true, 0]],
  ["deliveryFee", "createFloatAttribute", [true, 0]],
  ["total", "createFloatAttribute", [true, 0]],
  ["paymentMethod", "createStringAttribute", [64, true]],
  ["paymentStatus", "createStringAttribute", [64, true]],
  ["orderStatus", "createStringAttribute", [64, true]],
  ["createdAt", "createStringAttribute", [40, true]],
  ["updatedAt", "createStringAttribute", [40, true]],
  ["data", "createStringAttribute", [16000, true]],
];

const PRODUCT_INDEXES = [
  ["slug_idx", ["slug"]],
  ["category_idx", ["category"]],
  ["availability_idx", ["isAvailable"]],
];

const ORDER_INDEXES = [
  ["customer_created_idx", ["customerId", "createdAt"]],
  ["status_created_idx", ["orderStatus", "createdAt"]],
];

function isConflict(error) {
  return Number(error?.code || error?.status) === 409;
}

async function createIfMissing(operation) {
  try {
    await operation();
    return true;
  } catch (error) {
    if (!isConflict(error)) throw error;
    return false;
  }
}

function schemaAttribute(collection, key) {
  return collection.attributes?.find((attribute) => attribute.key === key);
}

function assertAttributeTypes(collection, definitions) {
  if (collection.documentSecurity !== true || (collection.permissions || []).length > 0) {
    throw new Error(
      `Collection "${collection.$id}" must remain private with document-level security enabled. Existing permissions were not changed.`,
    );
  }
  for (const [key, method, args] of definitions) {
    const attribute = schemaAttribute(collection, key);
    if (!attribute) continue;
    const expectedType = method.replace("create", "").replace("Attribute", "").toLowerCase();
    if (attribute.type !== expectedType) {
      throw new Error(
        `Collection "${collection.$id}" attribute "${key}" is ${attribute.type}, expected ${expectedType}. Existing schema was not changed.`,
      );
    }
    if (method === "createStringAttribute" && attribute.size < args[0]) {
      throw new Error(
        `Collection "${collection.$id}" attribute "${key}" is too small for this Store API. Existing schema was not changed.`,
      );
    }
    if (attribute.status === "failed") {
      throw new Error(`Appwrite failed to create attribute "${key}" in collection "${collection.$id}".`);
    }
  }
}

function assertIndexDefinitions(collection, definitions) {
  for (const [key, fields] of definitions) {
    const index = collection.indexes?.find((item) => item.key === key);
    if (!index) continue;
    if (index.type !== DatabasesIndexType.Key
      || fields.length !== index.attributes?.length
      || fields.some((field, position) => index.attributes[position] !== field)) {
      throw new Error(
        `Collection "${collection.$id}" index "${key}" does not match the Store API schema. Existing index was not changed.`,
      );
    }
  }
}

async function waitForSchema(databases, databaseId, collectionId, attributes, indexes = []) {
  const deadline = Date.now() + 90000;
  let lastCollection;
  while (Date.now() < deadline) {
    lastCollection = await databases.getCollection(databaseId, collectionId);
    assertAttributeTypes(lastCollection, attributes);
    const attributesReady = attributes.every(([key]) => schemaAttribute(lastCollection, key)?.status === "available");
    const indexesReady = indexes.every(([key]) => (
      lastCollection.indexes?.find((index) => index.key === key)?.status === "available"
    ));
    if (attributesReady && indexesReady) return lastCollection;
    if (lastCollection.attributes?.some((attribute) => attribute.status === "failed")
      || lastCollection.indexes?.some((index) => index.status === "failed")) {
      throw new Error(`Appwrite failed to prepare the schema for collection "${collectionId}".`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for the schema of collection "${collectionId}".`);
}

async function ensureCollection(databases, databaseId, collectionId, name, attributes, indexes) {
  await createIfMissing(() => databases.createCollection(
    databaseId,
    collectionId,
    name,
    [],
    true,
    true,
  ));

  for (const [key, method, args] of attributes) {
    await createIfMissing(() => databases[method](databaseId, collectionId, key, ...args));
  }

  await waitForSchema(databases, databaseId, collectionId, attributes);
  for (const [key, fields] of indexes) {
    await createIfMissing(() => databases.createIndex(
      databaseId,
      collectionId,
      key,
      DatabasesIndexType.Key,
      fields,
    ));
  }
  const collection = await waitForSchema(databases, databaseId, collectionId, attributes, indexes);
  assertIndexDefinitions(collection, indexes);
}

async function waitForTableColumns(tablesDB, databaseId, tableId, expectedColumns) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const table = await tablesDB.getTable(databaseId, tableId);
    const ready = expectedColumns.every((key) => (
      table.columns?.some((column) => column.key === key && column.status === "available")
    ));
    if (ready) return;
    if (table.columns?.some((column) => column.status === "failed")) {
      throw new Error(`Appwrite failed to prepare columns for table "${tableId}".`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for columns in table "${tableId}".`);
}

async function copyLegacyRows(tablesDB, {
  sourceDatabaseId,
  sourceTableId,
  databaseId,
  tableId,
}) {
  if (!sourceDatabaseId || sourceDatabaseId === databaseId) return { copied: 0, skipped: 0 };

  let copied = 0;
  let skipped = 0;
  for (let offset = 0; ; offset += 100) {
    const page = await tablesDB.listRows(sourceDatabaseId, sourceTableId, [
      Query.limit(100),
      Query.offset(offset),
    ]);
    for (const row of page.rows) {
      if (String(row.path || "").startsWith("__meta/")) continue;
      const created = await createIfMissing(() => tablesDB.createRow(
        databaseId,
        tableId,
        row.$id,
        { path: row.path, value: row.value },
      ));
      if (created) copied += 1;
      else skipped += 1;
    }
    if (offset + page.rows.length >= page.total || page.rows.length === 0) break;
    if (offset + page.rows.length > 10000) {
      throw new Error("Legacy store exceeds the supported 10,000-row migration limit.");
    }
  }
  return { copied, skipped };
}

function mergedSeedProducts(root) {
  const products = new Map(defaultProducts.map((product) => [product.id, { ...product, status: "active" }]));
  for (const [id, product] of Object.entries(root.products || {})) {
    products.set(id, { ...products.get(id), ...product, id });
  }
  for (const [id, product] of Object.entries(root.catalog?.products || {})) {
    products.set(id, { ...products.get(id), ...product, id });
  }
  return [...products.values()];
}

async function setupAppwrite({
  databases,
  tablesDB,
  storage,
  config = {},
  log = console.log,
}) {
  const databaseId = config.databaseId || "mekala_store_db";
  const tableId = config.tableId || "store_records";
  const productsCollectionId = config.productsCollectionId || "mekala_products";
  const ordersCollectionId = config.ordersCollectionId || "mekala_orders";
  const bucketId = config.bucketId || "catalog_images";

  await createIfMissing(() => databases.create(databaseId, "MEKALA Store Database"));
  await createIfMissing(() => tablesDB.createTable(
    databaseId,
    tableId,
    "Store records",
    [],
    false,
  ));
  await createIfMissing(() => tablesDB.createStringColumn(databaseId, tableId, "path", 512, true));
  await createIfMissing(() => tablesDB.createStringColumn(databaseId, tableId, "value", 16000, true));
  await waitForTableColumns(tablesDB, databaseId, tableId, ["path", "value"]);
  await createIfMissing(() => tablesDB.createIndex(
    databaseId,
    tableId,
    "path_unique",
    TablesDBIndexType.Unique,
    ["path"],
  ));
  await createIfMissing(() => tablesDB.createIndex(
    databaseId,
    tableId,
    "path_prefix",
    TablesDBIndexType.Fulltext,
    ["path"],
  ));

  await ensureCollection(
    databases,
    databaseId,
    productsCollectionId,
    "Products",
    PRODUCT_ATTRIBUTES,
    PRODUCT_INDEXES,
  );
  await ensureCollection(
    databases,
    databaseId,
    ordersCollectionId,
    "Orders",
    ORDER_ATTRIBUTES,
    ORDER_INDEXES,
  );

  await createIfMissing(() => storage.createBucket(
    bucketId,
    "Catalog images",
    [Permission.read(Role.any())],
    false,
    true,
    5 * 1024 * 1024,
    ["jpg", "jpeg", "png", "webp"],
  ));

  let migration = { copied: 0, skipped: 0 };
  if (config.legacyDatabaseId) {
    migration = await copyLegacyRows(tablesDB, {
      sourceDatabaseId: config.legacyDatabaseId,
      sourceTableId: config.legacyTableId || tableId,
      databaseId,
      tableId,
    });
  }

  const storeDatabase = createAppwriteDatabase(tablesDB, databaseId, tableId);
  const rootSnapshot = await storeDatabase.ref().once("value");
  const root = rootSnapshot.val() || {};
  const collections = createStoreCollections({
    databases,
    databaseId,
    productsCollectionId,
    ordersCollectionId,
  });
  for (const product of mergedSeedProducts(root)) {
    await collections.createProductIfMissing(product, product.id);
  }
  for (const [id, order] of Object.entries(root.orders || {})) {
    if (order && typeof order === "object") {
      await collections.createOrderIfMissing(order, id);
    }
  }

  log(`Appwrite database "${databaseId}" is ready.`);
  log(`Products collection: ${productsCollectionId}`);
  log(`Orders collection: ${ordersCollectionId}`);
  log(`Private Store records table: ${tableId}`);
  log(`Catalog image bucket: ${bucketId} (existing bucket settings were not changed).`);
  if (config.legacyDatabaseId && config.legacyDatabaseId !== databaseId) {
    log(`Copied ${migration.copied} legacy row(s); skipped ${migration.skipped} row(s) already present. The source database was not changed.`);
  }
  return { databaseId, tableId, productsCollectionId, ordersCollectionId, bucketId, migration };
}

async function main() {
  const endpoint = process.env.APPWRITE_ENDPOINT;
  const projectId = process.env.APPWRITE_PROJECT_ID;
  const apiKey = process.env.APPWRITE_API_KEY;
  if (!endpoint || !projectId || !apiKey) {
    throw new Error("Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, and APPWRITE_API_KEY in the process environment.");
  }

  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  await setupAppwrite({
    databases: new Databases(client),
    tablesDB: new TablesDB(client),
    storage: new Storage(client),
    config: {
      databaseId: process.env.APPWRITE_DATABASE_ID || "mekala_store_db",
      tableId: process.env.APPWRITE_STORE_TABLE_ID || "store_records",
      productsCollectionId: process.env.APPWRITE_PRODUCTS_COLLECTION_ID || "mekala_products",
      ordersCollectionId: process.env.APPWRITE_ORDERS_COLLECTION_ID || "mekala_orders",
      bucketId: process.env.APPWRITE_STORAGE_BUCKET_ID || "catalog_images",
      legacyDatabaseId: process.env.APPWRITE_LEGACY_DATABASE_ID || "",
      legacyTableId: process.env.APPWRITE_LEGACY_STORE_TABLE_ID || "store_records",
    },
  });
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  copyLegacyRows,
  ensureCollection,
  setupAppwrite,
};
