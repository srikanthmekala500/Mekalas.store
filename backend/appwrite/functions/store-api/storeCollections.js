const crypto = require("node:crypto");
const { Query } = require("node-appwrite");

const PAGE_SIZE = 100;
const MAX_PROJECTED_VALUE_LENGTH = 16000;

function documentId(type, sourceId) {
  return crypto.createHash("sha256").update(`${type}:${sourceId}`).digest("hex").slice(0, 32);
}

function numericValue(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
}

function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function serializeData(value) {
  const data = JSON.stringify(value);
  if (data.length > MAX_PROJECTED_VALUE_LENGTH) {
    throw new Error("Store projection data exceeds the supported Appwrite string attribute size.");
  }
  return data;
}

function toProductDocument(product, sourceId) {
  return {
    productId: sourceId,
    name: stringValue(product.name),
    slug: stringValue(product.slug || product.id || sourceId),
    category: stringValue(product.category),
    description: stringValue(product.description),
    price: numericValue(product.price),
    image: stringValue(product.image),
    stock: Math.max(0, Math.trunc(numericValue(product.stockQuantity ?? product.stock))),
    isAvailable: product.deleted !== true && product.status !== "inactive",
    createdAt: String(product.createdAt ?? ""),
    updatedAt: String(product.updatedAt ?? ""),
    data: serializeData({ ...product, id: product.id || sourceId }),
  };
}

function toOrderDocument(order, sourceId) {
  return {
    orderId: sourceId,
    customerId: stringValue(order.uid || order.customerId),
    customerName: stringValue(order.customerName),
    phone: stringValue(order.phone || order.customerPhone),
    address: stringValue(order.address),
    items: serializeData(Array.isArray(order.items) ? order.items : []),
    subtotal: numericValue(order.subtotal),
    deliveryFee: numericValue(order.shippingCharge ?? order.deliveryFee),
    total: numericValue(order.total),
    paymentMethod: stringValue(order.paymentMethod),
    paymentStatus: stringValue(order.paymentStatus),
    orderStatus: stringValue(order.status || order.orderStatus),
    createdAt: String(order.createdAt ?? ""),
    updatedAt: String(order.updatedAt ?? ""),
    data: serializeData({ ...order, id: order.id || sourceId }),
  };
}

function decodeDocument(document, idField) {
  if (typeof document.data === "string") {
    const data = JSON.parse(document.data);
    return { ...data, id: data.id || document[idField] };
  }
  return document;
}

function createStoreCollections({ databases, databaseId, productsCollectionId, ordersCollectionId }) {
  async function getDocument(collectionId, type, sourceId) {
    try {
      return await databases.getDocument(databaseId, collectionId, documentId(type, sourceId));
    } catch (error) {
      if (Number(error?.code || error?.status) === 404) return null;
      throw error;
    }
  }

  async function writeDocument(collectionId, type, sourceId, data, { createOnly = false } = {}) {
    const id = documentId(type, sourceId);
    if (createOnly) {
      try {
        await databases.createDocument(databaseId, collectionId, id, data, []);
      } catch (error) {
        if (Number(error?.code || error?.status) !== 409) throw error;
      }
      return;
    }

    const existing = await getDocument(collectionId, type, sourceId);
    if (existing) {
      await databases.updateDocument(databaseId, collectionId, id, data);
      return;
    }
    try {
      await databases.createDocument(databaseId, collectionId, id, data, []);
    } catch (error) {
      if (Number(error?.code || error?.status) !== 409) throw error;
      await databases.updateDocument(databaseId, collectionId, id, data);
    }
  }

  async function writeDocuments(collectionId, documents) {
    for (let offset = 0; offset < documents.length; offset += PAGE_SIZE) {
      const batch = documents.slice(offset, offset + PAGE_SIZE).map(({ type, sourceId, data }) => ({
        $id: documentId(type, sourceId),
        ...data,
      }));
      await databases.upsertDocuments(databaseId, collectionId, batch);
    }
  }

  async function deleteDocument(collectionId, type, sourceId) {
    const existing = await getDocument(collectionId, type, sourceId);
    if (!existing) return;
    await databases.deleteDocument(databaseId, collectionId, existing.$id);
  }

  async function listDocuments(collectionId, queries = []) {
    const documents = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = await databases.listDocuments(databaseId, collectionId, [
        ...queries,
        Query.limit(PAGE_SIZE),
        Query.offset(offset),
      ]);
      documents.push(...page.documents);
      if (documents.length >= page.total || page.documents.length === 0) break;
    }
    return documents;
  }

  async function listProducts() {
    const documents = await listDocuments(productsCollectionId);
    return documents.map((document) => decodeDocument(document, "productId"));
  }

  async function listOrders(customerId) {
    const queries = customerId ? [Query.equal("customerId", customerId)] : [];
    const documents = await listDocuments(ordersCollectionId, queries);
    return documents.map((document) => decodeDocument(document, "orderId"));
  }

  async function getOrder(orderId) {
    const document = await getDocument(ordersCollectionId, "order", orderId);
    return document ? decodeDocument(document, "orderId") : null;
  }

  async function createProductIfMissing(product, sourceId = product.id) {
    await writeDocument(
      productsCollectionId,
      "product",
      sourceId,
      toProductDocument(product, sourceId),
      { createOnly: true },
    );
  }

  async function createOrderIfMissing(order, sourceId = order.id) {
    await writeDocument(
      ordersCollectionId,
      "order",
      sourceId,
      toOrderDocument(order, sourceId),
      { createOnly: true },
    );
  }

  async function syncChanged(database, changedPaths) {
    const productIds = new Set();
    const orderIds = new Set();
    let allProducts = false;
    let allOrders = false;

    for (const path of changedPaths) {
      const parts = path.split("/");
      if (parts[0] === "products") {
        if (parts.length < 2) allProducts = true;
        else productIds.add(parts[1]);
      } else if (parts[0] === "catalog" && parts[1] === "products") {
        if (parts.length < 3) allProducts = true;
        else productIds.add(parts[2]);
      } else if (parts[0] === "orders") {
        if (parts.length < 2) allOrders = true;
        else orderIds.add(parts[1]);
      }
    }

    let products = {};
    let catalog = {};
    if (productIds.size || allProducts) {
      const [productsSnapshot, catalogSnapshot] = await Promise.all([
        database.ref("products").once("value"),
        database.ref("catalog/products").once("value"),
      ]);
      products = productsSnapshot.val() || {};
      catalog = catalogSnapshot.val() || {};
      if (allProducts) {
        Object.keys(products).forEach((id) => productIds.add(id));
        Object.keys(catalog).forEach((id) => productIds.add(id));
      }
    }
    let orders = {};
    if (orderIds.size || allOrders) {
      const ordersSnapshot = await database.ref("orders").once("value");
      orders = ordersSnapshot.val() || {};
      if (allOrders) Object.keys(orders).forEach((id) => orderIds.add(id));
    }
    const productDocuments = [];
    for (const id of productIds) {
      const product = products[id];
      const overlay = catalog[id];
      if (!product && !overlay) {
        await deleteDocument(productsCollectionId, "product", id);
        continue;
      }
      productDocuments.push({
        type: "product",
        sourceId: id,
        data: toProductDocument({
          ...(product || {}),
          ...(overlay || {}),
          id,
          deleted: product?.deleted === true || overlay?.deleted === true,
        }, id),
      });
    }
    await writeDocuments(productsCollectionId, productDocuments);

    const orderDocuments = [];
    for (const id of orderIds) {
      const order = orders[id];
      if (!order) {
        await deleteDocument(ordersCollectionId, "order", id);
        continue;
      }
      orderDocuments.push({
        type: "order",
        sourceId: id,
        data: toOrderDocument(order, id),
      });
    }
    await writeDocuments(ordersCollectionId, orderDocuments);
  }

  return {
    createOrderIfMissing,
    createProductIfMissing,
    getOrder,
    listOrders,
    listProducts,
    syncChanged,
  };
}

module.exports = {
  createStoreCollections,
  documentId,
  toOrderDocument,
  toProductDocument,
};
