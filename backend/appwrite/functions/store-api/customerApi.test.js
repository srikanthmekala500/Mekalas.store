const test = require("node:test");
const assert = require("node:assert/strict");
const { createCustomerApi } = require("./customerApi");

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function createDatabase(initialData = {}) {
  let data = clone(initialData);
  let nextKey = 0;

  function get(path) {
    return String(path || "").split("/").filter(Boolean)
      .reduce((value, key) => value?.[key], data);
  }

  function set(path, value) {
    const keys = String(path || "").split("/").filter(Boolean);
    if (!keys.length) {
      data = value === null ? {} : clone(value);
      return;
    }
    let node = data;
    keys.slice(0, -1).forEach((key) => {
      if (!node[key] || typeof node[key] !== "object") node[key] = {};
      node = node[key];
    });
    if (value === null) delete node[keys[keys.length - 1]];
    else node[keys[keys.length - 1]] = clone(value);
  }

  function ref(path = "") {
    return {
      key: String(path || "").split("/").filter(Boolean).pop() || null,
      once: async () => ({ val: () => clone(get(path)) }),
      set: async (value) => set(path, value),
      push: () => {
        const key = `test-${++nextKey}`;
        return { key, set: async (value) => set(path ? `${path}/${key}` : key, value) };
      },
      transaction: async (update) => {
        const current = clone(get(path));
        const next = update(current);
        if (next === undefined) {
          return { committed: false, snapshot: { val: () => clone(current) } };
        }
        set(path, next);
        return { committed: true, snapshot: { val: () => clone(next) } };
      },
    };
  }

  return { ref };
}

function createHarness(collections) {
  const user = {
    uid: "customer-1",
    email: "customer@example.com",
    phone: "+919876543210",
    phoneVerification: true,
    displayName: "Customer One",
  };
  const database = createDatabase({
    products: {
      "goat-curry-cut": {
        id: "goat-curry-cut",
        name: "Goat Curry Cut",
        category: "Goat",
        weight: "500 g",
        price: 125,
        stockQuantity: 10,
      },
    },
  });
  const auth = {
    verifyIdToken: async (token) => {
      if (token !== "customer-token") throw new Error("Invalid token.");
      return user;
    },
  };
  const api = createCustomerApi({
    auth,
    database,
    createNotification: async () => {},
    collections,
  });
  return { api };
}

function createOrderPayload() {
  return {
    idempotencyKey: "customer-order-request-001",
    customerName: "Customer One",
    email: "customer@example.com",
    phone: "+919876543210",
    address: "1 Store Road",
    deliveryDate: "2026-12-06",
    fulfillment: "Pickup",
    items: [{ id: "goat-curry-cut", quantity: 2 }],
  };
}

test("customer order creation returns a saved order that list and track actions can read", async () => {
  const { api } = createHarness();
  const created = await api.execute("createOrder", createOrderPayload(), "customer-token");

  assert.equal(created.order.id, "test-1");
  assert.equal(created.order.total, 250);
  assert.equal(created.order.status, "pending_confirmation");

  const listed = await api.execute("listCustomerOrders", {}, "customer-token");
  assert.equal(listed.orders.length, 1);
  assert.equal(listed.orders[0].id, created.order.id);

  const tracked = await api.execute("getCustomerOrder", { orderId: created.order.id }, "customer-token");
  assert.equal(tracked.order.id, created.order.id);
  assert.equal(tracked.order.total, created.order.total);
});

test("repeated checkout with the same idempotency key returns the existing order", async () => {
  const { api } = createHarness();
  const payload = createOrderPayload();
  const first = await api.execute("createOrder", payload, "customer-token");
  const repeated = await api.execute("createOrder", payload, "customer-token");

  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.order.id, first.order.id);
  assert.equal((await api.execute("listCustomerOrders", {}, "customer-token")).orders.length, 1);
});

test("collection-backed order reads still enforce customer ownership", async () => {
  const projectedOrders = [
    { id: "owned-order", uid: "customer-1", total: 250 },
    { id: "other-order", uid: "customer-2", total: 500 },
  ];
  const { api } = createHarness({
    async listOrders(uid) {
      return projectedOrders.filter((order) => order.uid === uid);
    },
    async getOrder(id) {
      return projectedOrders.find((order) => order.id === id) || null;
    },
  });

  const listed = await api.execute("listCustomerOrders", {}, "customer-token");
  assert.deepEqual(listed.orders.map((order) => order.id), ["owned-order"]);
  const owned = await api.execute("getCustomerOrder", { orderId: "owned-order" }, "customer-token");
  assert.equal(owned.order.total, 250);
  await assert.rejects(
    api.execute("getCustomerOrder", { orderId: "other-order" }, "customer-token"),
    (error) => error.code === "not-found" && error.status === 404,
  );
});
