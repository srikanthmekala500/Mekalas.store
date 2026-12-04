const {
  Account,
  Client,
  Databases,
  TablesDB,
  Query,
  Storage,
  Users,
} = require("node-appwrite");
const crypto = require("node:crypto");
const webpush = require("web-push");
const { createAppwriteDatabase } = require("./appwriteDatabase");
const { createStoreCollections } = require("./storeCollections");
const { createStoreApi } = require("./adminApi");

function createServerClient() {
  const endpoint = process.env.APPWRITE_ENDPOINT;
  const projectId = process.env.APPWRITE_PROJECT_ID;
  const apiKey = process.env.APPWRITE_API_KEY;
  if (!endpoint || !projectId || !apiKey) {
    throw new Error("Appwrite endpoint, project ID, and server API key must be configured.");
  }
  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  return { client, projectId };
}

function createAuthAdapter({ endpoint, projectId, users }) {
  function normalize(user) {
    if (!user) return null;
    return {
      ...user,
      uid: user.$id,
      displayName: user.name || "",
      phoneNumber: user.phone || "",
      disabled: user.status === false,
      metadata: {
        creationTime: user.$createdAt,
        lastSignInTime: "",
      },
    };
  }

  return {
    async verifyIdToken(jwt) {
      const userClient = new Client().setEndpoint(endpoint).setProject(projectId).setJWT(jwt);
      return normalize(await new Account(userClient).get());
    },
    async listUsers(limit) {
      const result = await users.list([Query.limit(limit)]);
      return { users: result.users.map(normalize), pageToken: null };
    },
    async getUserByEmail(email) {
      const result = await users.list([Query.equal("email", email), Query.limit(1)]);
      if (!result.users.length) {
        const error = new Error("User not found.");
        error.code = "auth/user-not-found";
        throw error;
      }
      return normalize(result.users[0]);
    },
    async updateUser(uid, updates) {
      if (typeof updates.disabled === "boolean") {
        return normalize(await users.updateStatus(uid, !updates.disabled));
      }
      throw new Error("Unsupported Appwrite user update.");
    },
    async setCustomUserClaims(uid, claims) {
      const labels = claims.admin === true
        ? ["admin", `admin-role:${claims.adminRole || "staff"}`]
        : [];
      return users.updateLabels(uid, labels);
    },
  };
}

function createMessagingAdapter() {
  return {
    async sendEachForMulticast({ tokens, data }) {
      const publicKey = process.env.WEB_PUSH_PUBLIC_KEY;
      const privateKey = process.env.WEB_PUSH_PRIVATE_KEY;
      if (!publicKey || !privateKey) {
        throw new Error("Web Push keys are not configured in the Appwrite Function.");
      }
      webpush.setVapidDetails(
        process.env.WEB_PUSH_SUBJECT || "mailto:store@example.com",
        publicKey,
        privateKey,
      );
      const responses = await Promise.all(tokens.map(async (token) => {
        try {
          const subscription = JSON.parse(token);
          await webpush.sendNotification(subscription, JSON.stringify(data || {}));
          return true;
        } catch {
          return false;
        }
      }));
      const successCount = responses.filter(Boolean).length;
      return { successCount, failureCount: responses.length - successCount };
    },
  };
}

module.exports = async ({ req, log, error }) => {
  try {
    const body = req.bodyJson || {};
    if (typeof body.action !== "string" || !body.action) {
      return Response.json({ error: "Choose an API action.", code: "invalid-argument" }, { status: 400 });
    }

    const { client, projectId } = createServerClient();
    const endpoint = process.env.APPWRITE_ENDPOINT;
    const databaseId = process.env.APPWRITE_DATABASE_ID || "mekala_store_db";
    const tableId = process.env.APPWRITE_STORE_TABLE_ID || "store_records";

    const productsCollectionId = process.env.APPWRITE_PRODUCTS_COLLECTION_ID || "mekala_products";
    const ordersCollectionId = process.env.APPWRITE_ORDERS_COLLECTION_ID || "mekala_orders";
    const databases = new Databases(client);
    const tablesDB = new TablesDB(client);
    const users = new Users(client);
    const storage = new Storage(client);
    const bucketId = process.env.APPWRITE_STORAGE_BUCKET_ID || "catalog_images";
    const collections = createStoreCollections({
      databases,
      databaseId,
      productsCollectionId,
      ordersCollectionId,
    });
    let database;
    database = createAppwriteDatabase(tablesDB, databaseId, tableId, {
      onCommit: (changedPaths) => collections.syncChanged(database, changedPaths),
      onCommitError: (caught, paths) => {
        error(`Store collection projection failed for ${paths.join(", ")}: ${caught?.message || "unknown error"}`);
      },
    });
    const api = createStoreApi({
      auth: createAuthAdapter({ endpoint, projectId, users }),
      database,
      messaging: createMessagingAdapter(),
      collections,
      projectionError: (caught, collection) => {
        error(`Store ${collection} collection read failed; using the canonical store table: ${caught?.message || "unknown error"}`);
      },
      uploadImage: async ({ fileName, contentType, base64 }) => {
        const bytes = Buffer.from(base64, "base64");
        const fileId = crypto.randomUUID().replace(/-/g, "").slice(0, 32);
        const file = new File([bytes], fileName, { type: contentType });
        await storage.createFile(bucketId, fileId, file);
        const fileUrl = new URL(
          `${endpoint.replace(/\/+$/, "")}/storage/buckets/${encodeURIComponent(bucketId)}/files/${encodeURIComponent(fileId)}/view`,
        );
        fileUrl.searchParams.set("project", projectId);
        return { fileId, url: fileUrl.toString() };
      },
    });
    const jwt = req.headers?.["x-store-user-jwt"] || "";
    const result = await api.execute(body.action, body.payload || {}, jwt);
    return Response.json({ ...result, api: "mekala-store-api" });
  } catch (caught) {
    const status = Number.isInteger(caught?.status) ? caught.status : 500;
    const code = typeof caught?.code === "string" ? caught.code : "internal";
    if (status >= 500) {
      error(`Store API action failed (${code}): ${caught?.message || "unknown error"}`);
    } else {
      log(`Store API rejected a request (${code}).`);
    }
    return Response.json({
      error: status >= 500 ? "The Appwrite operation could not be completed." : caught.message,
      code,
    }, { status });
  }
};

module.exports.createAuthAdapter = createAuthAdapter;
