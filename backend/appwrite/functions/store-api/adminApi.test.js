const test = require("node:test");
const assert = require("node:assert/strict");
const { createStoreApi } = require("./adminApi");

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function makeDatabase(initialData = {}) {
  let data = clone(initialData);
  let nextKey = 0;

  function segments(path) {
    return path ? String(path).split("/").filter(Boolean) : [];
  }

  function get(path) {
    return segments(path).reduce((value, key) => value?.[key], data);
  }

  function set(path, value) {
    const keys = segments(path);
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
      key: path ? String(path).split("/").pop() : null,
      once: async () => ({ val: () => clone(get(path)) }),
      set: async (value) => set(path, value),
      update: async (values) => {
        Object.entries(values).forEach(([key, value]) => set(path ? `${path}/${key}` : key, value));
      },
      remove: async () => set(path, null),
      push: () => {
        const key = `test-${++nextKey}`;
        return { key, set: async (value) => set(path ? `${path}/${key}` : key, value) };
      },
      transaction: async (updateFn) => {
        const updated = updateFn(clone(get(path)));
        if (updated === undefined) return { committed: false, snapshot: { val: () => clone(get(path)) } };
        set(path, updated);
        return { committed: true, snapshot: { val: () => clone(get(path)) } };
      },
    };
  }

  return { ref, getData: () => clone(data) };
}

function createHarness(initialData = {}, token = {
  uid: "admin-1",
  admin: true,
  adminRole: "super_admin",
  email: "admin@example.com",
}, uploadImage = async () => ({ url: "https://example.com/image" })) {
  const database = makeDatabase(initialData);
  const auth = {
    verifyIdToken: async (value) => {
      if (value !== "valid-token") throw new Error("invalid token");
      return token;
    },
    listUsers: async () => ({ users: [] }),
    updateUser: async () => ({}),
    setCustomUserClaims: async () => {},
  };
  const messaging = { sendEachForMulticast: async () => ({ successCount: 0, failureCount: 0 }) };
  return { api: createStoreApi({ auth, database, messaging, uploadImage }), database };
}

test("admin access is rejected unless a validated token or Appwrite profile grants admin", async () => {
  const { api } = createHarness({ "admin/users": { "customer-1": { role: "customer" } } }, {
    uid: "customer-1",
    admin: true,
    email: "customer@example.com",
  });
  await assert.rejects(
    api.execute("adminSavePersonalDiscount", {}, "valid-token"),
    (error) => error.code === "permission-denied" && error.status === 403,
  );
});

test("personal discount assignment persists under the customer path and preserves usage state", async () => {
  const initialData = {
    users: {
      "customer-1": { profile: { name: "Customer One" } },
    },
    admin: {
      users: { "admin-1": { role: "admin", adminRole: "super_admin" } },
    },
    customers: {
      "customer-1": {
        personalDiscounts: {
          discount1: {
            customerUid: "customer-1",
            discountId: "discount1",
            usageCount: 2,
            reservedByOrderId: "order-1",
            reservedAt: 123,
          },
        },
      },
    },
  };
  const { api, database } = createHarness(initialData);
  const result = await api.execute("adminSavePersonalDiscount", {
    discount: {
      customerUid: "customer-1",
      discountId: "discount1",
      discountType: "percentage",
      discountValue: 20,
      title: "Special offer",
      active: true,
      usageLimit: 5,
    },
  }, "valid-token");

  assert.equal(result.discountId, "discount1");
  assert.equal(result.usageCount, 2);
  assert.equal(database.getData().customers["customer-1"].personalDiscounts.discount1.reservedByOrderId, "order-1");
  assert.equal(database.getData().customers["customer-1"].personalDiscounts.discount1.discountValue, 20);
});

test("cancelling an order restores stock and coupon usage in the same transaction", async () => {
  const initialData = {
    admin: { users: { "admin-1": { role: "admin" } } },
    orders: {
      order12345678: {
        uid: "customer-1",
        status: "confirmed",
        paymentStatus: "due",
        stockDeducted: true,
        items: [{ id: "goat-cut", name: "Goat Cut", quantity: 2 }],
        couponCode: "SAVE10",
      },
    },
    products: { "goat-cut": { name: "Goat Cut", stockQuantity: 3 } },
    catalog: { products: { "goat-cut": { name: "Goat Cut", stockQuantity: 3 } } },
    coupons: { SAVE10: { usageCount: 4 } },
  };
  const { api, database } = createHarness(initialData);
  const result = await api.execute("updateOrder", {
    orderId: "order12345678",
    status: "cancelled",
    cancellationReason: "Customer requested cancellation",
  }, "valid-token");
  const data = database.getData();

  assert.equal(result.order.status, "cancelled");
  assert.equal(data.products["goat-cut"].stockQuantity, 5);
  assert.equal(data.catalog.products["goat-cut"].stockQuantity, 5);
  assert.equal(data.orders.order12345678.stockRestored, true);
  assert.equal(data.coupons.SAVE10.usageCount, 3);
  assert.equal(Object.keys(data.orders.order12345678.statusAudit).length, 1);
});

test("unknown actions fail explicitly", async () => {
  const { api } = createHarness({ admin: { users: { "admin-1": { role: "admin" } } } });
  await assert.rejects(
    api.execute("notAnAction", {}, "valid-token"),
    (error) => error.code === "not-found" && error.status === 404,
  );
});

test("catalog image uploads require a valid image payload and admin product permission", async () => {
  let uploaded;
  const { api } = createHarness({
    admin: { users: { "admin-1": { role: "admin", adminRole: "super_admin" } } },
  }, undefined, async (image) => {
    uploaded = image;
    return { url: "https://example.com/catalog-image" };
  });
  const result = await api.execute("adminUploadImage", {
    fileName: "catalog-image.png",
    contentType: "image/png",
    base64: "aGVsbG8=",
  }, "valid-token");

  assert.equal(result.url, "https://example.com/catalog-image");
  assert.deepEqual(uploaded, {
    fileName: "catalog-image.png",
    contentType: "image/png",
    base64: "aGVsbG8=",
  });
  await assert.rejects(
    api.execute("adminUploadImage", {
      fileName: "catalog-image.svg",
      contentType: "image/svg+xml",
      base64: "aGVsbG8=",
    }, "valid-token"),
    (error) => error.code === "invalid-argument",
  );
  await assert.rejects(
    api.execute("adminUploadImage", {
      fileName: "catalog-image.png",
      contentType: "image/png",
      base64: "aGVsbG8=",
    }),
    (error) => error.code === "unauthenticated",
  );
});
