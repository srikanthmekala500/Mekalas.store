const fs = require("node:fs");
const { Client, TablesDB } = require("node-appwrite");
const { createAppwriteDatabase } = require("../functions/store-api/appwriteDatabase");

const fileIndex = process.argv.indexOf("--file");
const filePath = fileIndex >= 0 ? process.argv[fileIndex + 1] : "";
const endpoint = process.env.APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const databaseId = process.env.APPWRITE_DATABASE_ID || "mekala_store_db";
const tableId = process.env.APPWRITE_STORE_TABLE_ID || "store_records";

if (!filePath || !endpoint || !projectId || !apiKey) {
  throw new Error("Usage: node importHistoricalOrders.cjs --file <orders.json> with Appwrite environment configured.");
}

function isOrderId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,36}$/.test(value);
}

function normalizeOrderRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Each exported order must be a JSON object.");
  }
  const id = String(record.id || record.$id || "");
  const data = record.data && typeof record.data === "object" ? record.data : record;
  if (!isOrderId(id) || !Array.isArray(data.items)) {
    throw new Error("Each order needs a valid id and an items array.");
  }
  return {
    ...data,
    email: String(data.email || data.customerEmail || "").trim().toLowerCase(),
    phone: String(data.phone || data.customerPhone || "").trim(),
    archiveSource: "legacy-order-export",
    archivedAt: Date.now(),
    archived: true,
  };
}

async function main() {
  const exported = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const orders = Array.isArray(exported) ? exported : exported.orders;
  if (!Array.isArray(orders)) {
    throw new Error("Export file must contain an orders array.");
  }

  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  const database = createAppwriteDatabase(new TablesDB(client), databaseId, tableId);
  const seen = new Set();
  for (const record of orders) {
    const id = String(record?.id || record?.$id || "");
    if (!isOrderId(id) || seen.has(id)) throw new Error("Export contains an invalid or duplicate order ID.");
    seen.add(id);
  }

  let imported = 0;
  let alreadyArchived = 0;
  for (const record of orders) {
    const id = String(record.id || record.$id);
    const path = `orderArchive/${id}`;
    const existing = await database.ref(path).once("value");
    if (existing.val()) {
      alreadyArchived += 1;
      continue;
    }
    await database.ref(path).set(normalizeOrderRecord(record));
    imported += 1;
  }
  console.log(`Archived ${imported} historical order(s) in Appwrite; skipped ${alreadyArchived} existing archive record(s). No other legacy data was imported.`);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
