const {
  Client,
  Databases,
  Permission,
  Role,
  Storage,
  TablesDB,
  TablesDBIndexType,
} = require("node-appwrite");

const endpoint = process.env.APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const databaseId = process.env.APPWRITE_DATABASE_ID || "mekala_store";
const tableId = process.env.APPWRITE_STORE_TABLE_ID || "store_records";
const bucketId = process.env.APPWRITE_STORAGE_BUCKET_ID || "catalog_images";

if (!endpoint || !projectId || !apiKey) {
  throw new Error("Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, and APPWRITE_API_KEY in the process environment.");
}

const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
const databases = new Databases(client);
const tablesDB = new TablesDB(client);
const storage = new Storage(client);

async function createIfMissing(operation) {
  try {
    await operation();
  } catch (error) {
    if (error?.code !== 409) throw error;
  }
}

async function setup() {
  await createIfMissing(() => databases.create(databaseId, "Mekala Store"));
  await createIfMissing(() => tablesDB.createTable(
    databaseId,
    tableId,
    "Store records",
    [],
    false,
  ));
  await createIfMissing(() => tablesDB.createStringColumn(
    databaseId,
    tableId,
    "path",
    512,
    true,
  ));
  await createIfMissing(() => tablesDB.createStringColumn(
    databaseId,
    tableId,
    "value",
    16000,
    true,
  ));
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
  await createIfMissing(() => storage.createBucket(
    bucketId,
    "Catalog images",
    [Permission.read(Role.any())],
    false,
    true,
    5 * 1024 * 1024,
    ["jpg", "jpeg", "png", "webp"],
  ));
  await storage.updateBucket(
    bucketId,
    "Catalog images",
    [Permission.read(Role.any())],
    false,
    true,
    5 * 1024 * 1024,
    ["jpg", "jpeg", "png", "webp"],
  );
  console.log(`Appwrite database "${databaseId}", private table "${tableId}", and image bucket "${bucketId}" are ready.`);
}

setup().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
