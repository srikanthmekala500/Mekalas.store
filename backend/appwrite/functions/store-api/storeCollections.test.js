const test = require("node:test");
const assert = require("node:assert/strict");
const { createStoreCollections, documentId } = require("./storeCollections");

function createDatabases() {
  const documents = new Map();
  function key(collectionId, id) {
    return `${collectionId}:${id}`;
  }
  return {
    documents,
    async getDocument(_databaseId, collectionId, id) {
      const document = documents.get(key(collectionId, id));
      if (!document) {
        const error = new Error("Document not found.");
        error.code = 404;
        throw error;
      }
      return structuredClone(document);
    },
    async createDocument(_databaseId, collectionId, id, data) {
      const documentKey = key(collectionId, id);
      if (documents.has(documentKey)) {
        const error = new Error("Document already exists.");
        error.code = 409;
        throw error;
      }
      const document = { $id: id, ...structuredClone(data) };
      documents.set(documentKey, document);
      return structuredClone(document);
    },
    async updateDocument(_databaseId, collectionId, id, data) {
      const documentKey = key(collectionId, id);
      if (!documents.has(documentKey)) {
        const error = new Error("Document not found.");
        error.code = 404;
        throw error;
      }
      const document = { ...documents.get(documentKey), ...structuredClone(data) };
      documents.set(documentKey, document);
      return structuredClone(document);
    },
    async upsertDocuments(_databaseId, collectionId, batch) {
      for (const { $id, ...data } of batch) {
        const documentKey = key(collectionId, $id);
        documents.set(documentKey, {
          ...(documents.get(documentKey) || {}),
          $id,
          ...structuredClone(data),
        });
      }
    },
    async deleteDocument(_databaseId, collectionId, id) {
      documents.delete(key(collectionId, id));
    },
    async listDocuments(_databaseId, collectionId, queries) {
      let result = [...documents.values()].filter((document) => (
        [...documents.keys()].some((documentKey) => (
          documentKey.startsWith(`${collectionId}:`) && documentKey.endsWith(`:${document.$id}`)
        ))
      ));
      let offset = 0;
      let limit = result.length;
      for (const encodedQuery of queries) {
        const query = JSON.parse(encodedQuery);
        if (query.method === "equal") {
          result = result.filter((document) => query.values.includes(document[query.attribute]));
        } else if (query.method === "offset") {
          offset = query.values[0];
        } else if (query.method === "limit") {
          limit = query.values[0];
        }
      }
      return { documents: result.slice(offset, offset + limit), total: result.length };
    },
  };
}

function createDatabase(initialData) {
  return {
    ref(path = "") {
      return {
        async once() {
          const value = String(path).split("/").filter(Boolean)
            .reduce((current, segment) => current?.[segment], initialData);
          return { val: () => structuredClone(value) };
        },
      };
    },
  };
}

test("Store collection projections preserve product and order models", async () => {
  const databases = createDatabases();
  const collections = createStoreCollections({
    databases,
    databaseId: "store",
    productsCollectionId: "products",
    ordersCollectionId: "orders",
  });
  const source = createDatabase({
    products: {
      "goat-curry-cut": {
        id: "goat-curry-cut",
        name: "Goat Curry Cut",
        category: "Goat",
        price: 125.5,
        stockQuantity: 7,
        createdAt: 10,
        updatedAt: 20,
      },
    },
    orders: {
      order123: {
        uid: "customer-1",
        customerName: "Customer One",
        phone: "+919876543210",
        address: "1 Store Road",
        items: [{ id: "goat-curry-cut", quantity: 2 }],
        subtotal: 251,
        shippingCharge: 30,
        total: 281,
        paymentMethod: "cash_on_delivery",
        paymentStatus: "due",
        status: "pending_confirmation",
        createdAt: 30,
        updatedAt: 40,
      },
    },
  });

  await collections.syncChanged(source, [
    "products/goat-curry-cut/stockQuantity",
    "orders/order123/status",
  ]);

  const product = (await collections.listProducts())[0];
  assert.equal(product.id, "goat-curry-cut");
  assert.equal(product.stockQuantity, 7);
  assert.equal(product.price, 125.5);

  const order = await collections.getOrder("order123");
  assert.equal(order.uid, "customer-1");
  assert.equal(order.shippingCharge, 30);
  assert.deepEqual(order.items, [{ id: "goat-curry-cut", quantity: 2 }]);

  const storedProduct = databases.documents.get(
    `products:${documentId("product", "goat-curry-cut")}`,
  );
  assert.equal(storedProduct.productId, "goat-curry-cut");
  assert.equal(storedProduct.stock, 7);
  assert.equal(storedProduct.isAvailable, true);

  const storedOrder = databases.documents.get(
    `orders:${documentId("order", "order123")}`,
  );
  assert.equal(storedOrder.customerId, "customer-1");
  assert.equal(storedOrder.deliveryFee, 30);
  assert.deepEqual(JSON.parse(storedOrder.items), [{ id: "goat-curry-cut", quantity: 2 }]);
});

test("initial projection seeding does not overwrite existing collection documents", async () => {
  const databases = createDatabases();
  const collections = createStoreCollections({
    databases,
    databaseId: "store",
    productsCollectionId: "products",
    ordersCollectionId: "orders",
  });
  await collections.createProductIfMissing({ id: "item-1", name: "Original", price: 10 });
  await collections.createProductIfMissing({ id: "item-1", name: "Changed", price: 20 });

  const product = (await collections.listProducts())[0];
  assert.equal(product.name, "Original");
  assert.equal(product.price, 10);
});

test("projected order listing is scoped by customer ID", async () => {
  const collections = createStoreCollections({
    databases: createDatabases(),
    databaseId: "store",
    productsCollectionId: "products",
    ordersCollectionId: "orders",
  });
  await collections.createOrderIfMissing({ id: "order-a", uid: "customer-a", items: [] });
  await collections.createOrderIfMissing({ id: "order-b", uid: "customer-b", items: [] });

  const orders = await collections.listOrders("customer-a");
  assert.deepEqual(orders.map((order) => order.id), ["order-a"]);
});
