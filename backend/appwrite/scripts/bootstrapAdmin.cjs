const { Client, Query, TablesDB, Users } = require("node-appwrite");
const { createAppwriteDatabase } = require("../functions/store-api/appwriteDatabase");

const endpoint = process.env.APPWRITE_ENDPOINT;
const projectId = process.env.APPWRITE_PROJECT_ID;
const apiKey = process.env.APPWRITE_API_KEY;
const email = String(process.env.APPWRITE_BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
const databaseId = process.env.APPWRITE_DATABASE_ID || "mekala_store_db";
const tableId = process.env.APPWRITE_STORE_TABLE_ID || "store_records";

if (!endpoint || !projectId || !apiKey || !email) {
  throw new Error("Set APPWRITE_ENDPOINT, APPWRITE_PROJECT_ID, APPWRITE_API_KEY, and APPWRITE_BOOTSTRAP_ADMIN_EMAIL.");
}

async function main() {
  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  const users = new Users(client);
  const matches = await users.list([Query.equal("email", email), Query.limit(2)]);
  if (matches.users.length !== 1) {
    throw new Error(`Expected exactly one Appwrite user for ${email}; found ${matches.users.length}.`);
  }
  const user = matches.users[0];
  const database = createAppwriteDatabase(new TablesDB(client), databaseId, tableId);
  const now = Date.now();
  await database.ref(`users/${user.$id}/profile`).set({
    uid: user.$id,
    name: user.name || "",
    email: user.email || email,
    phoneNumber: user.phone || "",
    createdAt: new Date(user.$createdAt).getTime() || now,
    updatedAt: now,
  });
  await database.ref(`admin/users/${user.$id}`).set({
    uid: user.$id,
    role: "admin",
    adminRole: "super_admin",
    permissions: [
      "overview", "products", "orders", "customers", "inventory",
      "categories", "discounts", "reports", "shipping", "settings", "notifications",
    ],
    disabled: false,
    createdAt: now,
    updatedAt: now,
  });
  await users.updateLabels(user.$id, ["admin", "admin-role:super_admin"]);
  console.log(`Bootstrapped Appwrite super administrator ${email}.`);
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
