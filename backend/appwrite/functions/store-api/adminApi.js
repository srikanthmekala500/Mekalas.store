const ALL_PERMISSIONS = [
  "overview",
  "products",
  "orders",
  "customers",
  "inventory",
  "categories",
  "discounts",
  "reports",
  "shipping",
  "settings",
  "notifications",
];

const ROLE_PERMISSIONS = {
  super_admin: ALL_PERMISSIONS,
  manager: [
    "overview",
    "products",
    "orders",
    "customers",
    "inventory",
    "categories",
    "discounts",
    "reports",
    "shipping",
    "notifications",
  ],
  staff: ["overview", "orders", "inventory", "shipping", "notifications"],
  viewer: ["overview", "reports"],
};

const DEFAULT_CATEGORIES = [
  { id: "goat", name: "Goat", slug: "goat", description: "Fresh bone-in and boneless goat cuts.", subcategories: ["Curry Cut", "Boneless", "Biryani Cut"], active: true, sortOrder: 1 },
  { id: "sheep", name: "Sheep", slug: "sheep", description: "Tender sheep chops, ribs, and shoulder cuts.", subcategories: ["Chops", "Shoulder", "Curry Cut"], active: true, sortOrder: 2 },
  { id: "mutton", name: "Mutton", slug: "mutton", description: "Fresh mutton mince and slow-cook specials.", subcategories: ["Mince", "Specials"], active: true, sortOrder: 3 },
];
const DEFAULT_PRODUCT_IDS = new Set([
  "goat-curry-cut",
  "lamb-rib-chops",
  "goat-boneless",
  "mutton-mince",
  "sheep-shoulder",
]);
const defaultProducts = require("../../../catalog.json");
const { createCustomerApi } = require("./customerApi");

const DEFAULT_SETTINGS = {
  storeName: "Mekala.Store",
  tagline: "Sheep & Goat Butcher",
  phone: "+91 7799272575",
  email: "srikanthmekala500@gmail.com",
  address: "Opposite Yellamma Temple, Indiramma Colony, Siddipet, Telangana",
  gstin: "",
  logoUrl: "/mekala-logo.png",
  currency: "INR",
  currencySymbol: "₹",
  taxEnabled: false,
  taxLabel: "GST",
  taxRatePercent: 0,
  defaultShippingCharge: 0,
  defaultFreeShippingThreshold: 1000,
  shippingMethods: [
    { id: "sunday-standard", name: "Sunday Chilled Delivery", description: "6:00 AM – 12:00 PM chilled delivery", charge: 0, freeAbove: 0, estimatedDays: "Next Sunday", active: true },
  ],
  notifications: {
    newOrder: true,
    newCustomer: true,
    lowStock: true,
    outOfStock: true,
    paymentFailed: true,
    orderCancelled: true,
    refundRequested: true,
  },
};

const ORDER_STATUSES = [
  "pending_confirmation",
  "pending",
  "confirmed",
  "processing",
  "preparing",
  "packed",
  "ready",
  "shipped",
  "out_for_delivery",
  "delivered",
  "completed",
  "cancelled",
  "returned",
  "refunded",
];

const ALLOWED_NEXT_STATUSES = {
  pending_confirmation: ["confirmed", "processing", "cancelled"],
  pending: ["confirmed", "processing", "cancelled"],
  confirmed: ["processing", "preparing", "packed", "cancelled"],
  processing: ["packed", "ready", "shipped", "cancelled"],
  preparing: ["packed", "ready", "shipped", "cancelled"],
  packed: ["shipped", "out_for_delivery", "cancelled"],
  ready: ["shipped", "out_for_delivery", "cancelled"],
  shipped: ["out_for_delivery", "delivered", "cancelled", "returned"],
  out_for_delivery: ["delivered", "cancelled", "returned"],
  delivered: ["completed", "returned", "refunded"],
  completed: ["returned", "refunded"],
  returned: ["refunded"],
  refunded: [],
  cancelled: [],
};

const STATUS_TIMESTAMP_FIELDS = {
  pending_confirmation: "pendingAt",
  pending: "pendingAt",
  confirmed: "confirmedAt",
  processing: "processingAt",
  preparing: "preparingAt",
  packed: "packedAt",
  ready: "readyAt",
  shipped: "shippedAt",
  out_for_delivery: "outForDeliveryAt",
  delivered: "deliveredAt",
  completed: "completedAt",
  cancelled: "cancelledAt",
  returned: "returnedAt",
  refunded: "refundedAt",
};

const INVALID_KEY = /[.#$/\[\]]/;

function apiError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function resolvePermissions(adminRole, customPermissions) {
  if (adminRole === "super_admin") return [...ALL_PERMISSIONS];
  if (Array.isArray(customPermissions) && customPermissions.length) {
    return customPermissions.filter((permission) => ALL_PERMISSIONS.includes(permission));
  }
  return [...(ROLE_PERMISSIONS[adminRole] || ROLE_PERMISSIONS.super_admin)];
}

function validKey(value, label) {
  if (typeof value !== "string" || !value || INVALID_KEY.test(value)) {
    throw apiError("invalid-argument", `Choose a valid ${label}.`);
  }
  return value;
}

function validUid(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw apiError("invalid-argument", `Choose a valid ${label}.`);
  }
  return value;
}

function objectEntries(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).filter(([, item]) => item && typeof item === "object")
    : [];
}

function asIso(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? (typeof value === "string" ? value : "") : date.toISOString();
}

function sortNewest(items, field = "createdAt") {
  const timestamp = (value) => {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...items].sort((a, b) => timestamp(b[field]) - timestamp(a[field]));
}

function validateDateOnly(value, label) {
  if (typeof value !== "string" || (value && !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
    throw apiError("invalid-argument", `Enter a valid ${label}.`);
  }
  if (!value) return;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw apiError("invalid-argument", `Enter a valid ${label}.`);
  }
}

function finiteRange(value, label, min = 0, max = 10000000) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw apiError("invalid-argument", `Enter a valid ${label}.`);
  }
  return number;
}

function validateImageUrl(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 1000) {
    throw apiError("invalid-argument", "Enter a valid image URL.");
  }
  const trimmed = value.trim();
  if (trimmed.startsWith("/")) return trimmed;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw apiError("invalid-argument", "Enter a valid image URL.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw apiError("invalid-argument", "Image URLs must use HTTPS.");
  }
  return url.href;
}

function serializeOrder(id, order = {}) {
  const timestampFields = [
    "createdAt",
    "updatedAt",
    "confirmedAt",
    "shippedAt",
    "deliveredAt",
    "completedAt",
    "cancelledAt",
  ];
  return {
    ...order,
    id,
    ...Object.fromEntries(timestampFields.map((field) => [field, asIso(order[field]) || order[field] || ""])),
  };
}

function createStoreApi({ auth, database, messaging, uploadImage, collections, projectionError }) {
  const dbRoot = database.ref();
  const customerApi = createCustomerApi({
    auth,
    database,
    createNotification,
    collections,
    projectionError,
  });

  async function read(path) {
    const snapshot = await database.ref(path).once("value");
    return snapshot.val();
  }

  async function authorize(idToken, permission) {
    let token;
    try {
      token = await auth.verifyIdToken(idToken, true);
    } catch {
      throw apiError("unauthenticated", "Your session is invalid or has expired. Sign in again.", 401);
    }

    const [profile, adminProfile] = await Promise.all([
      read(`users/${token.uid}/profile`),
      read(`admin/users/${token.uid}`),
    ]);
    const hasAdminClaim = Array.isArray(token.labels) && token.labels.includes("admin");
    if (adminProfile?.disabled === true) {
      throw apiError("permission-denied", "This administrator account has been disabled.", 403);
    }
    if (adminProfile?.role !== "admin") {
      throw apiError("permission-denied", "This account does not have administrator access.", 403);
    }

    const adminRole = adminProfile.adminRole || "super_admin";
    const permissions = resolvePermissions(adminRole, adminProfile.permissions);
    if (permission && !permissions.includes(permission)) {
      throw apiError("permission-denied", `Your role (${adminRole.replace(/_/g, " ")}) does not have permission for ${permission}.`, 403);
    }

    return { uid: token.uid, token, adminRole, permissions, hasAdminClaim, profile: profile || {}, adminProfile };
  }

  async function logActivity(actor, { action, targetType, targetId = "", summary = "", metadata = null }) {
    const ref = database.ref("admin/activityLogs").push();
    await ref.set({
      action,
      targetType,
      targetId: String(targetId || ""),
      summary,
      ...(metadata ? { metadata } : {}),
      actorUid: actor.uid,
      actorEmail: actor.token.email || "",
      actorRole: actor.adminRole,
      createdAt: Date.now(),
    });
  }

  async function createNotification({ type, title, message, severity = "info", targetType = "", targetId = "", link = "/admin" }) {
    const ref = database.ref("admin/notifications").push();
    await ref.set({
      type,
      title,
      message,
      severity,
      targetType,
      targetId: String(targetId || ""),
      link,
      read: false,
      createdAt: Date.now(),
    });
  }

  async function getProducts() {
    const [products, catalog] = await Promise.all([
      read("products"),
      read("catalog/products"),
    ]);
    const result = new Map(defaultProducts.map((product) => [
      product.id,
      { ...product, status: product.status || "active" },
    ]));
    if (collections) {
      try {
        (await collections.listProducts()).forEach((product) => {
          if (!product.deleted && product.id) result.set(product.id, product);
        });
      } catch (error) {
        projectionError?.(error, "products");
      }
    }
    for (const [id, product] of objectEntries(products)) {
      if (product.deleted !== true) result.set(id, { ...product, id });
    }
    for (const [id, overlay] of objectEntries(catalog)) {
      if (overlay.deleted === true) result.delete(id);
      else result.set(id, { ...(result.get(id) || {}), ...overlay, id });
    }
    return [...result.values()];
  }

  async function getCategories() {
    const saved = await read("categories");
    const map = new Map(DEFAULT_CATEGORIES.map((category) => [category.id, category]));
    objectEntries(saved).forEach(([id, category]) => {
      if (category.deleted === true) map.delete(id);
      else map.set(id, { ...category, id, subcategories: Array.isArray(category.subcategories) ? category.subcategories : [] });
    });
    return [...map.values()].sort((a, b) => Number(a.sortOrder ?? 99) - Number(b.sortOrder ?? 99));
  }

  async function getOrders(limit = 500) {
    const ordersById = new Map();
    if (collections) {
      try {
        (await collections.listOrders()).forEach((order) => {
          if (order.id) ordersById.set(order.id, serializeOrder(order.id, order));
        });
      } catch (error) {
        projectionError?.(error, "orders");
      }
    }
    objectEntries(await read("orders")).forEach(([id, order]) => {
      ordersById.set(id, serializeOrder(id, order));
    });
    const orders = [...ordersById.values()];
    return sortNewest(orders).slice(0, limit);
  }

  async function listCustomers(limit = 200) {
    const [
      authResult,
      profileData,
      adminProfileData,
      orderData,
      accessRequests,
      customerData,
    ] = await Promise.all([
      auth.listUsers(Math.min(Math.max(1, limit), 200)),
      read("users"),
      read("admin/users"),
      read("orders"),
      read("admin/accessRequests"),
      read("customers"),
    ]);
    const profiles = Object.fromEntries(objectEntries(profileData).map(([uid, record]) => [uid, record.profile || {}]));
    const adminProfiles = adminProfileData || {};
    const authByUid = new Map((authResult.users || []).map((user) => [user.uid, user]));
    const uids = new Set([...Object.keys(profiles), ...authByUid.keys()]);
    const ordersByUid = new Map();
    objectEntries(orderData).forEach(([id, raw]) => {
      if (!raw.uid) return;
      const list = ordersByUid.get(raw.uid) || [];
      list.push(serializeOrder(id, raw));
      ordersByUid.set(raw.uid, list);
    });
    const customerUids = [...uids].filter((uid) => adminProfiles[uid]?.role !== "admin");
    const rewardTiers = [30, 20, 10];
    const customers = customerUids.map((uid) => {
      const profile = profiles[uid] || {};
      const userRecord = profileData?.[uid] || {};
      const authUser = authByUid.get(uid);
      const addresses = objectEntries(userRecord.addresses)
        .map(([id, address]) => ({ ...address, id }))
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
      const primaryAddress = addresses.find((address) => address.label) || addresses[0] || null;
      const userOrders = sortNewest(ordersByUid.get(uid) || []);
      const completedOrders = userOrders.filter((order) => ["completed", "delivered"].includes(order.status)).length;
      const totalSpending = userOrders
        .filter((order) => !["cancelled", "refunded"].includes(order.status))
        .reduce((sum, order) => sum + Number(order.total || 0), 0);
      const nextRewardPercent = rewardTiers[Math.min(completedOrders, rewardTiers.length)] || 0;
      return {
        uid,
        email: authUser?.email || profile.email || "",
        displayName: authUser?.displayName || profile.name || "",
        phoneNumber: authUser?.phoneNumber || profile.phoneNumber || primaryAddress?.phone || "",
        disabled: Boolean(authUser?.disabled ?? adminProfiles[uid]?.disabled),
        createdAt: authUser?.metadata?.creationTime || asIso(profile.createdAt),
        lastSignInAt: authUser?.metadata?.lastSignInTime || "",
        addresses,
        primaryAddress: primaryAddress ? {
          recipient: primaryAddress.recipient || "",
          phone: primaryAddress.phone || "",
          line1: primaryAddress.line1 || "",
          line2: primaryAddress.line2 || "",
          city: primaryAddress.city || "",
          state: primaryAddress.state || "",
          postalCode: primaryAddress.postalCode || "",
          label: primaryAddress.label || "",
        } : null,
        totalOrders: userOrders.length,
        totalSpending: Math.round(totalSpending * 100) / 100,
        completedOrders,
        orders: userOrders.slice(0, 20),
        nextRewardPercent,
        pendingReward: nextRewardPercent > 0 ? `${nextRewardPercent}% off` : "Reward complete",
      };
    });
    const personalDiscounts = [];
    objectEntries(customerData).forEach(([uid, customer]) => {
      objectEntries(customer.personalDiscounts).forEach(([id, discount]) => {
        personalDiscounts.push({
          ...discount,
          id,
          discountId: discount.discountId || id,
          customerUid: discount.customerUid || uid,
          assignedAt: asIso(discount.assignedAt),
          consumedAt: asIso(discount.consumedAt),
          redeemedAt: asIso(discount.redeemedAt),
          reservedAt: asIso(discount.reservedAt),
          lastRedeemedAt: asIso(discount.lastRedeemedAt),
        });
      });
    });
    return {
      customers,
      personalDiscounts,
      adminRequests: objectEntries(accessRequests).map(([uid, data]) => ({ ...data, uid, createdAt: asIso(data.createdAt) })),
      nextPageToken: authResult.pageToken || null,
    };
  }

  async function getDashboard(actor) {
    const [
      orders,
      products,
      categories,
      users,
      adminUsers,
      inventoryLogs,
      activityLogs,
      notifications,
      settings,
      coupons,
      customerResult,
    ] = await Promise.all([
      getOrders(500),
      getProducts(),
      getCategories(),
      read("users"),
      read("admin/users"),
      read("inventory/logs"),
      read("admin/activityLogs"),
      read("admin/notifications"),
      read("settings/general"),
      read("coupons"),
      listCustomers(200),
    ]);
    const allCustomers = customerResult.customers;
    const customerProfiles = allCustomers.map((customer) => ({
      uid: customer.uid,
      name: customer.displayName,
      email: customer.email,
      phoneNumber: customer.phoneNumber,
      disabled: customer.disabled,
      createdAt: customer.createdAt,
    }));
    const staffUsers = objectEntries(adminUsers)
      .filter(([, profile]) => profile.role === "admin")
      .map(([uid, profile]) => ({
        uid,
        name: users?.[uid]?.profile?.name || "",
        email: users?.[uid]?.profile?.email || "",
        role: profile.role,
        adminRole: profile.adminRole || "staff",
        permissions: profile.permissions || [],
        disabled: Boolean(profile.disabled),
        createdAt: asIso(profile.createdAt),
      }));
    const activeOrders = orders.filter((order) => !["delivered", "completed", "cancelled", "refunded", "returned"].includes(order.status));
    const allProducts = products;
    const lowStockProducts = allProducts.filter((product) => {
      const stock = Number(product.stockQuantity);
      return Number.isFinite(stock) && stock > 0 && stock <= Number(product.lowStockThreshold ?? 5);
    });
    const outOfStockProducts = allProducts.filter((product) => Number(product.stockQuantity) <= 0);
    const data = {
      metrics: {
        recentOrders: orders.length,
        openOrders: activeOrders.length,
        products: allProducts.length,
        customers: customerProfiles.length,
        lowStockCount: lowStockProducts.length,
        outOfStockCount: outOfStockProducts.length,
      },
      orders,
      recentOrders: orders.slice(0, 10),
      products: allProducts,
      categories,
      recentCustomers: sortNewest(allCustomers).slice(0, 8),
      customerProfiles,
      staffUsers,
      lowStockProducts,
      outOfStockProducts,
      coupons: objectEntries(coupons)
        .filter(([, coupon]) => coupon.deleted !== true)
        .map(([id, coupon]) => ({ ...coupon, id, code: coupon.code || id, createdAt: asIso(coupon.createdAt) })),
      personalDiscounts: customerResult.personalDiscounts,
      adminRequests: customerResult.adminRequests,
      inventoryLogs: sortNewest(objectEntries(inventoryLogs).map(([id, log]) => ({ ...log, id, createdAt: asIso(log.createdAt) }))).slice(0, 100),
      activityLogs: sortNewest(objectEntries(activityLogs).map(([id, log]) => ({ ...log, id, createdAt: asIso(log.createdAt) }))).slice(0, 50),
      notifications: sortNewest(objectEntries(notifications).map(([id, item]) => ({ ...item, id, createdAt: asIso(item.createdAt) }))).slice(0, 50),
      settings: { ...DEFAULT_SETTINGS, ...(settings || {}) },
    };
    if (!actor.permissions.includes("products")) {
      data.products = [];
      data.categories = [];
    } else if (!actor.permissions.includes("categories")) {
      data.categories = [];
    }
    if (!actor.permissions.includes("orders")) {
      data.orders = [];
      data.recentOrders = [];
    }
    if (!actor.permissions.includes("customers")) {
      data.customerProfiles = [];
      data.recentCustomers = [];
    }
    if (!actor.permissions.includes("discounts")) {
      data.coupons = [];
      data.personalDiscounts = [];
    }
    if (!actor.permissions.includes("inventory")) {
      data.inventoryLogs = [];
      data.lowStockProducts = [];
      data.outOfStockProducts = [];
    }
    if (!actor.permissions.includes("settings")) {
      data.staffUsers = [];
      data.adminRequests = [];
      data.activityLogs = [];
    }
    if (!actor.permissions.includes("notifications")) data.notifications = [];
    return data;
  }

  async function requireIdToken(idToken, permission) {
    return authorize(idToken, permission);
  }

  async function saveProduct(actor, product) {
    if (!product || typeof product.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(product.id)) {
      throw apiError("invalid-argument", "Enter a valid product ID.");
    }
    const name = typeof product.name === "string" ? product.name.trim() : "";
    if (!name || name.length > 100) throw apiError("invalid-argument", "Product name must be between 1 and 100 characters.");
    const categories = await getCategories();
    const categoryNames = categories.map((item) => item.name);
    if (typeof product.category !== "string" || (!categoryNames.includes(product.category) && !["Goat", "Sheep", "Mutton"].includes(product.category))) {
      throw apiError("invalid-argument", "Choose a valid product category.");
    }
    if (typeof product.weight !== "string" || !product.weight.trim() || product.weight.trim().length > 20) {
      throw apiError("invalid-argument", "Enter a valid product weight.");
    }
    const price = Number(product.price);
    if (!Number.isFinite(price) || price <= 0 || price > 10000000) {
      throw apiError("invalid-argument", "Enter a valid selling price.");
    }
    const originalPrice = product.originalPrice !== undefined && product.originalPrice !== null && product.originalPrice !== ""
      ? Number(product.originalPrice)
      : null;
    if (originalPrice !== null && (!Number.isFinite(originalPrice) || originalPrice <= price || originalPrice > 10000000)) {
      throw apiError("invalid-argument", "Regular price must be greater than selling price.");
    }
    if (typeof product.description !== "string" || !product.description.trim() || product.description.trim().length > 1000) {
      throw apiError("invalid-argument", "Product description must be between 1 and 1000 characters.");
    }
    const image = validateImageUrl(product.image);
    const images = Array.isArray(product.images)
      ? product.images.filter((image) => typeof image === "string" && image.trim()).slice(0, 8).map((image) => validateImageUrl(image))
      : [];
    if (!images.includes(image)) images.unshift(image);
    const stockQuantity = product.stockQuantity === undefined || product.stockQuantity === null || product.stockQuantity === ""
      ? undefined
      : Number(product.stockQuantity);
    if (stockQuantity !== undefined && (!Number.isFinite(stockQuantity) || stockQuantity < 0 || stockQuantity > 1000000)) {
      throw apiError("invalid-argument", "Enter a valid stock quantity.");
    }
    const lowStockThreshold = product.lowStockThreshold === undefined || product.lowStockThreshold === null || product.lowStockThreshold === ""
      ? 5
      : Number(product.lowStockThreshold);
    if (!Number.isFinite(lowStockThreshold) || lowStockThreshold < 0 || lowStockThreshold > 100000) {
      throw apiError("invalid-argument", "Low stock threshold must be 0 or greater.");
    }
    const variants = Array.isArray(product.variants)
      ? product.variants.filter((variant) => variant && typeof variant.label === "string" && variant.label.trim()).slice(0, 20).map((variant, index) => ({
        id: typeof variant.id === "string" && variant.id.trim() ? variant.id.trim() : `var-${index + 1}`,
        label: variant.label.trim().slice(0, 40),
        weight: typeof variant.weight === "string" && variant.weight.trim() ? variant.weight.trim().slice(0, 20) : product.weight.trim(),
        price: Number.isFinite(Number(variant.price)) && Number(variant.price) > 0 ? Number(variant.price) : price,
        ...(variant.originalPrice && Number(variant.originalPrice) > 0 ? { originalPrice: Number(variant.originalPrice) } : {}),
        sku: typeof variant.sku === "string" ? variant.sku.trim().slice(0, 40) : "",
        ...(variant.stockQuantity !== undefined && variant.stockQuantity !== "" && Number.isFinite(Number(variant.stockQuantity))
          ? { stockQuantity: Math.max(0, Number(variant.stockQuantity)) }
          : {}),
      }))
      : [];
    const discountPercent = originalPrice
      ? Math.round((1 - price / originalPrice) * 100)
      : Number.isFinite(Number(product.discountPercent)) ? Math.max(0, Math.min(95, Number(product.discountPercent))) : 0;
    const existing = await read(`products/${product.id}`);
    const saved = {
      id: product.id,
      name,
      category: product.category,
      subcategory: typeof product.subcategory === "string" ? product.subcategory.trim().slice(0, 60) : "",
      weight: product.weight.trim(),
      price,
      image,
      images,
      description: product.description.trim(),
      status: product.status === "inactive" ? "inactive" : "active",
      featured: Boolean(product.featured),
      lowStockThreshold,
      ...(stockQuantity !== undefined ? { stockQuantity } : {}),
      sku: typeof product.sku === "string" ? product.sku.trim().slice(0, 40) : "",
      ...(originalPrice ? { originalPrice } : {}),
      discountPercent,
      ...(typeof product.badge === "string" && product.badge.trim() ? { badge: product.badge.trim().slice(0, 40) } : {}),
      ...(variants.length ? { variants } : {}),
      ...(existing?.createdAt ? { createdAt: existing.createdAt } : { createdAt: Date.now() }),
      updatedAt: Date.now(),
    };
    const updates = {};
    updates[`products/${saved.id}`] = saved;
    updates[`catalog/products/${saved.id}`] = saved;
    await dbRoot.update(updates);
    await logActivity(actor, {
      action: existing ? "product_updated" : "product_created",
      targetType: "product",
      targetId: saved.id,
      summary: `${existing ? "Updated" : "Added"} product ${saved.name} (₹${saved.price})`,
    });
    return saved;
  }

  async function updateOrder(actor, payload) {
    const orderId = validUid(payload.orderId, "order");
    const { status, paymentStatus } = payload;
    const cancellationReason = typeof payload.cancellationReason === "string" ? payload.cancellationReason.trim() : "";
    const courierName = typeof payload.courierName === "string" ? payload.courierName.trim().slice(0, 80) : undefined;
    const trackingNumber = typeof payload.trackingNumber === "string" ? payload.trackingNumber.trim().slice(0, 80) : undefined;
    const estimatedDeliveryDate = typeof payload.estimatedDeliveryDate === "string" ? payload.estimatedDeliveryDate.trim() : undefined;
    const shippingMethod = typeof payload.shippingMethod === "string" ? payload.shippingMethod.trim().slice(0, 80) : undefined;
    const deliveryNotes = typeof payload.deliveryNotes === "string" ? payload.deliveryNotes.trim().slice(0, 300) : undefined;
    const refundReason = typeof payload.refundReason === "string" ? payload.refundReason.trim().slice(0, 300) : "";
    const refundAmount = payload.refundAmount !== undefined ? Number(payload.refundAmount) : undefined;
    const hasShippingUpdate = [courierName, trackingNumber, estimatedDeliveryDate, shippingMethod, deliveryNotes].some((value) => value !== undefined);
    if (status !== undefined && !ORDER_STATUSES.includes(status)) throw apiError("invalid-argument", "Choose a valid order status.");
    if (paymentStatus !== undefined && !["due", "pending", "collected", "refunded", "failed"].includes(paymentStatus)) {
      throw apiError("invalid-argument", "Choose a valid payment status.");
    }
    if (estimatedDeliveryDate) validateDateOnly(estimatedDeliveryDate, "estimated delivery date");
    if (refundAmount !== undefined && (!Number.isFinite(refundAmount) || refundAmount < 0 || refundAmount > 10000000)) {
      throw apiError("invalid-argument", "Enter a valid refund amount.");
    }
    if (status === undefined && paymentStatus === undefined && !hasShippingUpdate) {
      throw apiError("invalid-argument", "Choose an order status, payment, or shipping update.");
    }
    if (status === "cancelled" && !cancellationReason) {
      throw apiError("invalid-argument", "Enter a cancellation reason.");
    }

    const now = Date.now();
    const auditId = database.ref(`orders/${orderId}/statusAudit`).push().key;
    let savedOrder = null;
    const transaction = await dbRoot.transaction((rootValue) => {
      if (!rootValue || !rootValue.orders || !rootValue.orders[orderId]) return;
      const root = rootValue;
      const before = root.orders[orderId];
      const beforeStatus = before.status || "pending_confirmation";
      const normalizedBeforeStatus = beforeStatus === "awaiting_confirmation" ? "pending_confirmation" : beforeStatus;
      const nextStatus = status || beforeStatus;
      if (paymentStatus !== undefined
        && ((before.paymentStatus === "failed" && paymentStatus !== "failed")
          || (before.paymentStatus === "refunded" && paymentStatus !== "refunded")
          || (before.paymentStatus === "collected" && ["due", "pending", "failed"].includes(paymentStatus)))) {
        throw apiError("failed-precondition", "This payment status cannot move backwards or reopen a failed payment.", 409);
      }
      if (paymentStatus === "collected" && (beforeStatus === "cancelled" || nextStatus === "cancelled")) {
        throw apiError("failed-precondition", "A cancelled order cannot be marked as paid.", 409);
      }
      if (beforeStatus !== nextStatus && !ALLOWED_NEXT_STATUSES[normalizedBeforeStatus]?.includes(nextStatus)) {
        throw apiError("failed-precondition", "This status change is not allowed in the order lifecycle.", 409);
      }

      const update = { updatedAt: now };
      if (nextStatus === "confirmed") update.priceNeedsVerification = false;
      if (STATUS_TIMESTAMP_FIELDS[nextStatus] && beforeStatus !== nextStatus) update[STATUS_TIMESTAMP_FIELDS[nextStatus]] = now;
      if (status !== undefined) update.status = nextStatus;
      if (paymentStatus !== undefined) update.paymentStatus = paymentStatus;
      if (nextStatus === "cancelled") update.cancellationReason = cancellationReason || before.cancellationReason || "";
      if (courierName !== undefined) update.courierName = courierName;
      if (trackingNumber !== undefined) update.trackingNumber = trackingNumber;
      if (estimatedDeliveryDate !== undefined) update.estimatedDeliveryDate = estimatedDeliveryDate;
      if (shippingMethod !== undefined) update.shippingMethod = shippingMethod;
      if (deliveryNotes !== undefined) update.deliveryNotes = deliveryNotes;
      if (refundReason) update.refundReason = refundReason;
      if (refundAmount !== undefined) update.refundAmount = refundAmount;
      if (paymentStatus === "refunded" && status === undefined && ["delivered", "completed", "returned"].includes(beforeStatus)) {
        update.status = "refunded";
        update.refundedAt = now;
      }

      const cancelling = nextStatus === "cancelled" && beforeStatus !== "cancelled";
      const returningOrRefunding = ["returned", "refunded"].includes(nextStatus)
        && !["returned", "refunded"].includes(beforeStatus);
      const paymentRefunded = paymentStatus === "refunded" && before.paymentStatus !== "refunded";
      const legacyPendingPayment = before.paymentMethod === "upi"
        && before.paymentStatus === "pending"
        && (before.rewardConsumed || before.personalDiscountConsumed);
      const releasePendingPayment = ["failed", "refunded"].includes(paymentStatus)
        && before.paymentMethod === "upi"
        && (before.rewardReserved || before.personalDiscountReserved || legacyPendingPayment);
      const restoreReward = (cancelling || releasePendingPayment)
        && (before.rewardConsumed || before.rewardReserved)
        && before.rewardRestored !== true;
      const restoreDiscount = (cancelling || releasePendingPayment)
        && (before.personalDiscountConsumed || before.personalDiscountReserved)
        && before.personalDiscountRestored !== true;
      const consumeReward = paymentStatus === "collected"
        && before.rewardReserved
        && before.rewardConsumed !== true;
      const consumeDiscount = paymentStatus === "collected"
        && before.personalDiscountReserved
        && before.personalDiscountConsumed !== true;
      const restoringStock = payload.restoreStock !== false
        && (cancelling || returningOrRefunding || paymentRefunded)
        && before.stockDeducted === true && before.stockRestored !== true;
      if (restoringStock) {
        for (const item of Array.isArray(before.items) ? before.items : []) {
          const productId = item.id;
          if (typeof productId !== "string" || !productId) continue;
          const product = root.products?.[productId] || root.catalog?.products?.[productId];
          if (!product || !Number.isFinite(Number(product.stockQuantity))) continue;
          const quantity = Math.max(0, Number(item.quantity || 1));
          const previousStock = Number(product.stockQuantity);
          const nextStock = previousStock + quantity;
          const updatedProduct = { ...product, stockQuantity: nextStock, updatedAt: now };
          if (root.products?.[productId]) root.products[productId] = updatedProduct;
          if (root.catalog?.products?.[productId]) root.catalog.products[productId] = updatedProduct;
          const logId = database.ref("inventory/logs").push().key;
          const inventoryLog = {
            productId,
            productName: item.name || product.name || productId,
            sku: item.sku || product.sku || "",
            type: "order_restore",
            delta: quantity,
            previousStock,
            newStock: nextStock,
            orderId,
            reason: nextStatus === "cancelled"
              ? `Stock restored on cancellation (#${orderId.slice(-8)})`
              : `Stock restored on ${nextStatus} (#${orderId.slice(-8)})`,
            actorUid: actor.uid,
            actorEmail: actor.token.email || "",
            createdAt: now,
          };
          root.inventory = root.inventory || {};
          root.inventory.logs = root.inventory.logs || {};
          root.inventory.logs[logId] = inventoryLog;
        }
        update.stockRestored = true;
        update.stockRestoredAt = now;
      }

      if (cancelling && before.couponCode && before.couponRestored !== true) {
        const coupon = root.coupons?.[before.couponCode];
        if (coupon) {
          coupon.usageCount = Math.max(0, Number(coupon.usageCount || 0) - 1);
          coupon.updatedAt = now;
        }
        const couponRedemption = root.coupons?.[before.couponCode]?.redemptions?.[orderId];
        if (couponRedemption) {
          couponRedemption.status = "restored";
          couponRedemption.restoredAt = now;
        }
        update.couponRestored = true;
      }
      if (consumeReward && before.rewardId && before.uid) {
        const reward = root.rewards?.[before.uid]?.redemptions?.[before.rewardId];
        if (!reward || reward.orderId !== orderId || reward.status !== "reserved") {
          throw apiError("failed-precondition", "The reward reservation for this order could not be verified.", 409);
        }
        reward.status = "used";
        reward.redeemedAt = now;
        delete reward.reservedAt;
        reward.updatedAt = now;
        const history = root.rewards[before.uid].redemptions[before.rewardId].history || {};
        root.rewards[before.uid].redemptions[before.rewardId].history = {
          ...history,
          [orderId]: { ...(history[orderId] || {}), status: "used", redeemedAt: now },
        };
        update.rewardConsumed = true;
        update.rewardReserved = false;
      }
      if (restoreReward && before.rewardId && before.uid) {
        const reward = root.rewards?.[before.uid]?.redemptions?.[before.rewardId];
        if (!reward || reward.orderId !== orderId) {
          throw apiError("failed-precondition", "The reward redemption for this order could not be verified.", 409);
        }
        reward.status = "restored";
        reward.restoredAt = now;
        reward.updatedAt = now;
        const history = reward.history || {};
        reward.history = { ...history, [orderId]: { ...(history[orderId] || {}), status: "restored", restoredAt: now } };
        const profile = root.users?.[before.uid]?.profile;
        if (profile) {
          const restoredIndices = Array.isArray(profile.restoredRewardIndices) ? profile.restoredRewardIndices : [];
          if (Number.isSafeInteger(before.rewardIndex)) {
            profile.restoredRewardIndices = [...new Set([...restoredIndices, before.rewardIndex])];
          } else {
            profile.rewardUsedCount = Math.max(0, Math.min(3, Number(profile.rewardUsedCount || 0)) - 1);
          }
          profile.updatedAt = now;
        }
        update.rewardConsumed = false;
        update.rewardReserved = false;
        update.rewardRestored = true;
        update.rewardRestoredAt = now;
      }
      if (consumeDiscount && before.personalDiscountId && before.uid) {
        const discount = root.customers?.[before.uid]?.personalDiscounts?.[before.personalDiscountId];
        if (!discount || discount.reservedByOrderId !== orderId) {
          throw apiError("failed-precondition", "The personal discount reservation for this order could not be verified.", 409);
        }
        discount.status = "used";
        discount.consumedByOrderId = orderId;
        discount.consumedAt = now;
        discount.redeemedByUid = before.uid;
        discount.redeemedOrderId = orderId;
        discount.redeemedAt = now;
        delete discount.reservedByOrderId;
        delete discount.reservedAt;
        discount.updatedAt = now;
        update.personalDiscountConsumed = true;
        update.personalDiscountReserved = false;
      }
      if (restoreDiscount && before.personalDiscountId && before.uid) {
        const discount = root.customers?.[before.uid]?.personalDiscounts?.[before.personalDiscountId];
        if (!discount || (discount.consumedByOrderId !== orderId && discount.reservedByOrderId !== orderId)) {
          throw apiError("failed-precondition", "The personal discount redemption for this order could not be verified.", 409);
        }
        discount.status = discount.active === true ? "active" : "inactive";
        if (typeof discount.expiresAt === "string" && discount.expiresAt && discount.expiresAt < new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(now))) {
          discount.status = "expired";
        }
        discount.lastRedeemedOrderId = discount.redeemedOrderId || discount.consumedByOrderId || "";
        discount.lastRedeemedByUid = discount.redeemedByUid || before.uid;
        discount.lastRedeemedAt = discount.redeemedAt || discount.consumedAt || now;
        delete discount.consumedByOrderId;
        delete discount.consumedAt;
        delete discount.redeemedByUid;
        delete discount.redeemedOrderId;
        delete discount.redeemedAt;
        delete discount.reservedByOrderId;
        delete discount.reservedAt;
        discount.updatedAt = now;
        const redemption = discount.redemptions?.[orderId];
        if (redemption) {
          redemption.status = "restored";
          redemption.restoredAt = now;
        }
        discount.redemptions = {
          ...(discount.redemptions || {}),
          [orderId]: { ...(redemption || {}), orderId, customerUid: before.uid, status: "restored", restoredAt: now },
        };
        update.personalDiscountConsumed = false;
        update.personalDiscountReserved = false;
        update.personalDiscountRestored = true;
        update.personalDiscountRestoredAt = now;
      }

      root.orders[orderId] = { ...before, ...update };
      root.orders[orderId].statusAudit = {
        ...(before.statusAudit || {}),
        [auditId]: {
          fromStatus: beforeStatus,
          toStatus: update.status || beforeStatus,
          paymentStatus: paymentStatus || before.paymentStatus || "due",
          cancellationReason: update.status === "cancelled" ? cancellationReason || before.cancellationReason || "" : "",
          trackingNumber: trackingNumber ?? before.trackingNumber ?? "",
          courierName: courierName ?? before.courierName ?? "",
          actorUid: actor.uid,
          actorEmail: actor.token.email || "",
          changedAt: now,
        },
      };
      savedOrder = {
        id: orderId,
        ...update,
        status: update.status || beforeStatus,
        paymentStatus: update.paymentStatus || before.paymentStatus || "due",
      };
      return root;
    }, undefined, false);

    if (!transaction.committed) throw apiError("not-found", "That order no longer exists.", 404);
    await logActivity(actor, {
      action: "order_updated",
      targetType: "order",
      targetId: orderId,
      summary: `Updated order #${orderId.slice(-8)} (${savedOrder.status}${paymentStatus ? `, payment: ${paymentStatus}` : ""})`,
    });
    if (savedOrder.status === "cancelled") {
      await createNotification({
        type: "order_cancelled",
        title: `Order #${orderId.slice(-8)} cancelled`,
        message: cancellationReason || "Order was cancelled by admin.",
        severity: "warning",
        targetType: "order",
        targetId: orderId,
        link: "/admin/orders",
      });
    }
    return { order: savedOrder };
  }

  async function dispatch(action, actor, payload) {
    switch (action) {
      case "verifyAdmin":
        return {
          isAdmin: true,
          uid: actor.uid,
          adminRole: actor.adminRole,
          permissions: actor.permissions,
          claimSynced: actor.hasAdminClaim,
        };
      case "adminDashboard":
        return getDashboard(actor);
      case "adminListOrders": {
        await authorize(payload.__idToken, "orders");
        const requested = Number(payload.limit);
        const limit = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 500) : 250;
        return { orders: await getOrders(limit) };
      }
      case "adminListProducts":
        await authorize(payload.__idToken, "products");
        return { products: await getProducts(), categories: await getCategories() };
      case "adminUploadImage": {
        const { fileName, contentType, base64 } = payload;
        const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
        if (
          typeof fileName !== "string"
          || !fileName.trim()
          || typeof contentType !== "string"
          || !allowedTypes.includes(contentType)
          || typeof base64 !== "string"
          || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
          || base64.length > Math.ceil((5 * 1024 * 1024) / 3) * 4
        ) {
          throw apiError("invalid-argument", "Provide a PNG, JPG, or WebP image up to 5 MB.");
        }
        const result = await uploadImage({
          fileName: fileName.trim().replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 60),
          contentType,
          base64,
        });
        return { url: result.url };
      }
      case "adminUpdateProduct": {
        const saved = await saveProduct(actor, payload.product);
        return { product: saved };
      }
      case "adminBulkUpdateProducts": {
        if (!Array.isArray(payload.products) || !payload.products.length || payload.products.length > 100) {
          throw apiError("invalid-argument", "Provide between 1 and 100 products for bulk update.");
        }
        const categories = await getCategories();
        const saved = [];
        for (const item of payload.products) {
          const product = await saveProduct(actor, { ...item, category: item.category || categories[0]?.name });
          saved.push(product);
        }
        await logActivity(actor, {
          action: "products_bulk_updated",
          targetType: "product",
          targetId: `${saved.length} products`,
          summary: `Bulk updated ${saved.length} catalog product(s)`,
        });
        return { products: saved };
      }
      case "adminDeleteProduct": {
        await authorize(payload.__idToken, "products");
        const productId = validUid(payload.productId, "product");
        const product = await read(`products/${productId}`);
        const isDefault = DEFAULT_PRODUCT_IDS.has(productId) || Boolean(product?.isDefault);
        if (isDefault) {
          await dbRoot.update({
            [`products/${productId}/deleted`]: true,
            [`catalog/products/${productId}/deleted`]: true,
            [`products/${productId}/updatedAt`]: Date.now(),
            [`catalog/products/${productId}/updatedAt`]: Date.now(),
          });
        } else {
          await dbRoot.update({ [`products/${productId}`]: null, [`catalog/products/${productId}`]: null });
        }
        await logActivity(actor, { action: "product_deleted", targetType: "product", targetId: productId, summary: `Deleted product ${productId}` });
        return { productId };
      }
      case "adminAdjustInventory": {
        await authorize(payload.__idToken, "inventory");
        const productId = validUid(payload.productId, "product");
        const type = payload.type || "adjustment";
        const quantity = Number(payload.quantity);
        const newStock = payload.newStock !== undefined ? Number(payload.newStock) : undefined;
        if (!["stock_in", "stock_out", "adjustment"].includes(type)) throw apiError("invalid-argument", "Choose a valid inventory movement type.");
        if (newStock === undefined && (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1000000)) {
          throw apiError("invalid-argument", "Enter a valid positive adjustment quantity.");
        }
        if (newStock !== undefined && (!Number.isFinite(newStock) || newStock < 0 || newStock > 1000000)) {
          throw apiError("invalid-argument", "Stock quantity cannot be negative.");
        }
        let movement;
        const logId = database.ref("inventory/logs").push().key;
        const tx = await dbRoot.transaction((rootValue) => {
          if (!rootValue) return;
          const root = rootValue;
          const current = root.products?.[productId] || root.catalog?.products?.[productId];
          if (!current || current.deleted) return;
          const previousStock = Number.isFinite(Number(current.stockQuantity)) ? Number(current.stockQuantity) : 0;
          const nextStock = newStock !== undefined
            ? Math.round(newStock)
            : type === "stock_out" ? previousStock - Math.round(quantity) : previousStock + Math.round(quantity);
          if (nextStock < 0) throw apiError("failed-precondition", `Cannot deduct ${quantity} unit(s); only ${previousStock} available.`, 409);
          const threshold = payload.lowStockThreshold !== undefined && Number.isFinite(Number(payload.lowStockThreshold))
            ? Math.max(0, Math.round(Number(payload.lowStockThreshold)))
            : Number(current.lowStockThreshold ?? 5);
          movement = {
            id: logId,
            productId,
            productName: current.name || productId,
            sku: current.sku || "",
            type,
            delta: nextStock - previousStock,
            previousStock,
            newStock: nextStock,
            lowStockThreshold: threshold,
            reason: typeof payload.reason === "string" && payload.reason.trim()
              ? payload.reason.trim().slice(0, 200)
              : `Manual ${type.replace("_", " ")}`,
            actorUid: actor.uid,
            actorEmail: actor.token.email || "",
            createdAt: Date.now(),
          };
          const updatedProduct = { ...current, stockQuantity: nextStock, lowStockThreshold: threshold, updatedAt: Date.now() };
          root.products = root.products || {};
          root.products[productId] = updatedProduct;
          if (root.catalog?.products?.[productId]) root.catalog.products[productId] = updatedProduct;
          root.inventory = root.inventory || {};
          root.inventory.logs = root.inventory.logs || {};
          root.inventory.logs[logId] = movement;
          return root;
        }, undefined, false);
        if (!tx.committed || !movement) throw apiError("not-found", "Product not found in catalog.", 404);
        if (movement.newStock === 0 || movement.newStock <= movement.lowStockThreshold) {
          await createNotification({
            type: movement.newStock === 0 ? "out_of_stock" : "low_stock",
            title: `${movement.newStock === 0 ? "Out of stock" : "Low stock"}: ${movement.productName}`,
            message: movement.newStock === 0
              ? `${movement.productName} stock reached 0.`
              : `${movement.productName} has ${movement.newStock} unit(s) remaining.`,
            severity: movement.newStock === 0 ? "critical" : "warning",
            targetType: "product",
            targetId: productId,
            link: "/admin/inventory",
          });
        }
        await logActivity(actor, {
          action: "inventory_adjusted",
          targetType: "product",
          targetId: productId,
          summary: `Adjusted ${movement.productName} stock: ${movement.previousStock} → ${movement.newStock} (${movement.reason})`,
        });
        return { movement };
      }
      case "adminSaveCategory": {
        await authorize(payload.__idToken, "categories");
        const category = payload.category || {};
        const name = typeof category.name === "string" ? category.name.trim() : "";
        if (!name || name.length > 60) throw apiError("invalid-argument", "Category name must be between 1 and 60 characters.");
        const id = typeof category.id === "string" && category.id.trim()
          ? category.id.trim().toLowerCase()
          : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        if (!/^[a-z0-9][a-z0-9_-]{0,59}$/.test(id)) throw apiError("invalid-argument", "Enter a valid category ID.");
        const subcategories = Array.isArray(category.subcategories)
          ? [...new Set(category.subcategories.map((item) => String(item).trim()).filter(Boolean))].slice(0, 30)
          : [];
        const saved = {
          id,
          name,
          slug: id,
          description: typeof category.description === "string" ? category.description.trim().slice(0, 500) : "",
          image: typeof category.image === "string" && category.image.trim() ? validateImageUrl(category.image) : "",
          subcategories,
          active: category.active !== false,
          sortOrder: Number.isFinite(Number(category.sortOrder)) ? Number(category.sortOrder) : 10,
          deleted: false,
          updatedAt: Date.now(),
        };
        await database.ref(`categories/${id}`).update(saved);
        await logActivity(actor, { action: "category_saved", targetType: "category", targetId: id, summary: `Saved category "${name}" (${saved.active ? "active" : "inactive"})` });
        return { category: { ...saved, updatedAt: asIso(saved.updatedAt) } };
      }
      case "adminDeleteCategory": {
        await authorize(payload.__idToken, "categories");
        const id = typeof payload.categoryId === "string" ? payload.categoryId : "";
        if (!/^[a-z0-9][a-z0-9_-]{0,59}$/.test(id)) throw apiError("invalid-argument", "Choose a valid category.");
        if (DEFAULT_CATEGORIES.some((category) => category.id === id)) {
          await database.ref(`categories/${id}`).update({ deleted: true, active: false, updatedAt: Date.now() });
        } else {
          await database.ref(`categories/${id}`).remove();
        }
        await logActivity(actor, { action: "category_deleted", targetType: "category", targetId: id, summary: `Deleted category "${id}"` });
        return { categoryId: id };
      }
      case "adminSaveCoupon": {
        await authorize(payload.__idToken, "discounts");
        const coupon = payload.coupon || {};
        const code = typeof coupon.code === "string" ? coupon.code.trim().toUpperCase() : "";
        if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw apiError("invalid-argument", "Coupon code must be 3-40 uppercase letters, numbers, dashes, or underscores.");
        const discountType = coupon.discountType === "fixed" ? "fixed" : "percentage";
        const discountValue = Number(coupon.discountValue);
        if (!Number.isFinite(discountValue)
          || (discountType === "percentage" && (discountValue < 1 || discountValue > 90))
          || (discountType === "fixed" && (discountValue < 1 || discountValue > 10000000))) {
          throw apiError("invalid-argument", "Enter a valid coupon discount value.");
        }
        const startsAt = typeof coupon.startsAt === "string" ? coupon.startsAt.trim() : "";
        const expiresAt = typeof coupon.expiresAt === "string" ? coupon.expiresAt.trim() : "";
        validateDateOnly(startsAt, "coupon start date");
        validateDateOnly(expiresAt, "coupon expiry date");
        if (startsAt && expiresAt && expiresAt < startsAt) throw apiError("invalid-argument", "Expiry date must be on or after start date.");
        const minimumOrderAmount = finiteRange(coupon.minimumOrderAmount || 0, "minimum order amount");
        const maximumDiscountAmount = finiteRange(coupon.maximumDiscountAmount || 0, "maximum discount amount");
        const usageLimit = Math.round(finiteRange(coupon.usageLimit || 0, "coupon usage limit", 0, 10000000));
        const perCustomerLimit = Math.round(finiteRange(coupon.perCustomerLimit || 0, "per-customer usage limit", 0, 10000000));
        const ref = database.ref(`coupons/${code}`);
        let saved;
        const tx = await ref.transaction((existing) => {
          saved = {
            ...(existing || {}),
            code,
            title: typeof coupon.title === "string" && coupon.title.trim() ? coupon.title.trim().slice(0, 80) : code,
            description: typeof coupon.description === "string" ? coupon.description.trim().slice(0, 500) : "",
            discountType,
            discountValue,
            minimumOrderAmount,
            maximumDiscountAmount,
            usageLimit,
            perCustomerLimit,
            usageCount: Number(existing?.usageCount || 0),
            firstOrderOnly: Boolean(coupon.firstOrderOnly),
            customerUid: typeof coupon.customerUid === "string" ? coupon.customerUid.trim() : "",
            startsAt,
            expiresAt,
            active: coupon.active !== false,
            deleted: false,
            createdAt: existing?.createdAt || Date.now(),
            updatedAt: Date.now(),
          };
          return saved;
        }, undefined, false);
        if (!tx.committed) throw apiError("internal", "The coupon could not be saved.", 500);
        await logActivity(actor, { action: "coupon_saved", targetType: "coupon", targetId: code, summary: `Saved coupon ${code}` });
        return { coupon: { ...saved, id: code, createdAt: asIso(saved.createdAt) } };
      }
      case "adminDeleteCoupon": {
        await authorize(payload.__idToken, "discounts");
        const code = typeof payload.code === "string" ? payload.code.trim().toUpperCase() : "";
        if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw apiError("invalid-argument", "Choose a valid coupon.");
        await database.ref(`coupons/${code}`).update({ active: false, deleted: true, updatedAt: Date.now() });
        await logActivity(actor, { action: "coupon_deleted", targetType: "coupon", targetId: code, summary: `Deleted coupon ${code}` });
        return { code };
      }
      case "adminListCustomers": {
        await authorize(payload.__idToken, "customers");
        const requested = Number(payload.limit);
        return listCustomers(Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 200) : 100);
      }
      case "adminUpdateCustomerStatus": {
        await authorize(payload.__idToken, "customers");
        const uid = validUid(payload.uid, "customer");
        const adminProfile = await read(`admin/users/${uid}`);
        if (adminProfile?.role === "admin") throw apiError("permission-denied", "Cannot change customer status for an administrator account.", 403);
        const disabled = Boolean(payload.disabled);
        await auth.updateUser(uid, { disabled });
        await database.ref(`admin/users/${uid}`).update({ disabled, updatedAt: Date.now() });
        await logActivity(actor, {
          action: disabled ? "customer_disabled" : "customer_enabled",
          targetType: "customer",
          targetId: uid,
          summary: `${disabled ? "Disabled" : "Enabled"} customer account ${uid}`,
        });
        return { uid, disabled };
      }
      case "adminSavePersonalDiscount": {
        await authorize(payload.__idToken, "discounts");
        const discount = payload.discount || {};
        const customerUid = validUid(discount.customerUid, "customer");
        const requestedId = typeof discount.discountId === "string" ? discount.discountId : "";
        if (requestedId && !/^[A-Za-z0-9_-]{1,128}$/.test(requestedId)) throw apiError("invalid-argument", "Choose a valid personal discount.");
        const [profile, adminProfile] = await Promise.all([
          read(`users/${customerUid}/profile`),
          read(`admin/users/${customerUid}`),
        ]);
        if (!profile || adminProfile?.role === "admin") throw apiError("not-found", "Choose an existing customer account.", 404);
        const discountId = requestedId || database.ref(`customers/${customerUid}/personalDiscounts`).push().key;
        const discountType = discount.discountType === "fixed" ? "fixed" : "percentage";
        const discountValue = Number(discount.discountValue ?? discount.percent);
        const title = typeof discount.title === "string" ? discount.title.trim() : "";
        const startsAt = discount.startsAt || "";
        const expiresAt = discount.expiresAt || "";
        if (!Number.isFinite(discountValue)
          || (discountType === "percentage" && (discountValue < 1 || discountValue > 90))
          || (discountType === "fixed" && (discountValue < 1 || discountValue > 10000000))) {
          throw apiError("invalid-argument", "Enter a valid discount value.");
        }
        if (!title || title.length > 80) throw apiError("invalid-argument", "Discount title must be between 1 and 80 characters.");
        if (typeof discount.description === "string" && discount.description.length > 500) throw apiError("invalid-argument", "Discount description must be 500 characters or fewer.");
        const minimumOrderAmount = finiteRange(discount.minimumOrderAmount || 0, "minimum order amount");
        const maximumDiscountAmount = finiteRange(discount.maximumDiscountAmount || 0, "maximum discount amount");
        const usageLimit = Math.max(1, Math.round(finiteRange(discount.usageLimit || 1, "discount usage limit", 1, 10000000)));
        validateDateOnly(startsAt, "discount start date");
        validateDateOnly(expiresAt, "discount expiration date");
        if (startsAt && expiresAt && expiresAt < startsAt) throw apiError("invalid-argument", "Expiry date must be on or after the start date.");
        if (typeof discount.active !== "boolean") throw apiError("invalid-argument", "Choose whether the personal discount is active.");
        const ref = database.ref(`customers/${customerUid}/personalDiscounts/${discountId}`);
        let saved;
        const tx = await ref.transaction((current) => {
          if (current && current.customerUid !== customerUid) {
            throw apiError("permission-denied", "This personal discount belongs to a different customer.", 403);
          }
          const consumed = Boolean(current?.consumedByOrderId);
          const currentDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
          const status = consumed ? "used"
            : expiresAt && expiresAt < currentDate ? "expired"
              : startsAt && startsAt > currentDate || !discount.active ? "inactive" : "active";
          saved = {
            ...(current || {}),
            customerUid,
            discountId,
            discountType,
            discountValue,
            percent: discountType === "percentage" ? discountValue : 0,
            title,
            description: typeof discount.description === "string" ? discount.description.trim().slice(0, 500) : "",
            minimumOrderAmount,
            maximumDiscountAmount,
            usageLimit,
            usageCount: Number(current?.usageCount || 0),
            startsAt,
            expiresAt,
            active: consumed ? current.active === true : discount.active,
            status,
            assignedAt: current?.assignedAt || Date.now(),
            updatedAt: Date.now(),
          };
          return saved;
        }, undefined, false);
        if (!tx.committed || !saved) throw apiError("internal", "The personal discount could not be saved.", 500);
        await logActivity(actor, { action: "personal_discount_saved", targetType: "personalDiscount", targetId: discountId, summary: `Saved personal discount "${saved.title}" for customer ${customerUid}` });
        return {
          discountId,
          customerUid,
          discountType,
          discountValue,
          percent: saved.percent,
          title: saved.title,
          description: saved.description,
          minimumOrderAmount: saved.minimumOrderAmount,
          maximumDiscountAmount: saved.maximumDiscountAmount,
          usageLimit: saved.usageLimit,
          usageCount: saved.usageCount,
          startsAt,
          expiresAt,
          active: saved.active,
          status: saved.status,
        };
      }
      case "adminDeletePersonalDiscount": {
        await authorize(payload.__idToken, "discounts");
        const discountId = validKey(payload.discountId || payload.customerUid, "personal discount");
        const customers = objectEntries(await read("customers"));
        let foundUid = "";
        for (const [uid, customer] of customers) {
          if (customer.personalDiscounts?.[discountId]) {
            foundUid = uid;
            break;
          }
        }
        if (!foundUid) return { discountId };
        const ref = database.ref(`customers/${foundUid}/personalDiscounts/${discountId}`);
        const tx = await ref.transaction((current) => {
          if (!current) return current;
          if (current.reservedByOrderId) {
            throw apiError("failed-precondition", "This discount is attached to an active order and cannot be deleted yet.", 409);
          }
          return {
            ...current,
            active: false,
            status: current.consumedByOrderId ? "used" : "inactive",
            deleted: true,
            deletedAt: Date.now(),
            updatedAt: Date.now(),
          };
        }, undefined, false);
        if (!tx.committed) throw apiError("internal", "The personal discount could not be deleted.", 500);
        await logActivity(actor, { action: "personal_discount_deleted", targetType: "personalDiscount", targetId: discountId, summary: `Removed personal discount ${discountId}` });
        return { discountId };
      }
      case "adminSaveStoreSettings": {
        await authorize(payload.__idToken, "settings");
        const incoming = payload.settings;
        if (!incoming || typeof incoming !== "object") throw apiError("invalid-argument", "Provide valid store settings.");
        const shippingMethods = Array.isArray(incoming.shippingMethods)
          ? incoming.shippingMethods.filter((method) => method && typeof method.name === "string" && method.name.trim()).slice(0, 15).map((method, index) => ({
            id: typeof method.id === "string" && method.id.trim() ? method.id.trim().slice(0, 40) : `method-${index + 1}`,
            name: method.name.trim().slice(0, 60),
            description: typeof method.description === "string" ? method.description.trim().slice(0, 200) : "",
            charge: finiteRange(method.charge || 0, "shipping charge"),
            freeAbove: finiteRange(method.freeAbove || 0, "free-shipping threshold"),
            estimatedDays: typeof method.estimatedDays === "string" ? method.estimatedDays.trim().slice(0, 40) : "",
            active: method.active !== false,
          }))
          : DEFAULT_SETTINGS.shippingMethods;
        const taxRatePercent = finiteRange(incoming.taxRatePercent || 0, "tax rate", 0, 50);
        const defaultShippingCharge = finiteRange(incoming.defaultShippingCharge || 0, "default shipping charge");
        const defaultFreeShippingThreshold = finiteRange(incoming.defaultFreeShippingThreshold || 0, "default free-shipping threshold");
        const settings = {
          storeName: typeof incoming.storeName === "string" && incoming.storeName.trim() ? incoming.storeName.trim().slice(0, 80) : DEFAULT_SETTINGS.storeName,
          tagline: typeof incoming.tagline === "string" ? incoming.tagline.trim().slice(0, 100) : DEFAULT_SETTINGS.tagline,
          phone: typeof incoming.phone === "string" ? incoming.phone.trim().slice(0, 30) : DEFAULT_SETTINGS.phone,
          email: typeof incoming.email === "string" ? incoming.email.trim().slice(0, 120) : DEFAULT_SETTINGS.email,
          address: typeof incoming.address === "string" ? incoming.address.trim().slice(0, 300) : DEFAULT_SETTINGS.address,
          gstin: typeof incoming.gstin === "string" ? incoming.gstin.trim().slice(0, 30) : "",
          logoUrl: typeof incoming.logoUrl === "string" && incoming.logoUrl.trim() ? validateImageUrl(incoming.logoUrl) : DEFAULT_SETTINGS.logoUrl,
          currency: "INR",
          currencySymbol: "₹",
          taxEnabled: Boolean(incoming.taxEnabled),
          taxLabel: typeof incoming.taxLabel === "string" && incoming.taxLabel.trim() ? incoming.taxLabel.trim().slice(0, 20) : "GST",
          taxRatePercent,
          defaultShippingCharge,
          defaultFreeShippingThreshold,
          shippingMethods,
          notifications: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.notifications).map((key) => [key, incoming.notifications?.[key] !== false])),
          updatedAt: Date.now(),
          updatedBy: actor.uid,
        };
        await database.ref("settings/general").update(settings);
        await logActivity(actor, { action: "settings_updated", targetType: "storeSettings", targetId: "general", summary: "Updated store, tax, shipping, and notification settings" });
        return { settings: { ...settings, updatedAt: asIso(settings.updatedAt) } };
      }
      case "adminGrantAdminAccess": {
        await authorize(payload.__idToken, "settings");
        const email = typeof payload.email === "string" ? payload.email.trim() : "";
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw apiError("invalid-argument", "Enter a valid Appwrite account email.");
        let user;
        try {
          user = await auth.getUserByEmail(email);
        } catch (caught) {
          if (caught?.code === "auth/user-not-found") throw apiError("not-found", "No Appwrite account exists for that email. Create the account first.", 404);
          throw caught;
        }
        if (user.disabled) throw apiError("failed-precondition", "This Appwrite account is disabled. Enable it before granting admin access.", 409);
        const adminRole = ["super_admin", "manager", "staff", "viewer"].includes(payload.adminRole) ? payload.adminRole : "manager";
        const permissions = resolvePermissions(adminRole, payload.permissions);
        const [profile, adminProfile] = await Promise.all([
          read(`users/${user.uid}/profile`),
          read(`admin/users/${user.uid}`),
        ]);
        const updates = {
          [`users/${user.uid}/profile`]: {
            ...(profile || {}),
            uid: user.uid,
            name: user.displayName || profile?.name || "",
            email: user.email || email,
            phoneNumber: user.phoneNumber || profile?.phoneNumber || null,
            createdAt: profile?.createdAt || Date.now(),
            updatedAt: Date.now(),
          },
          [`admin/users/${user.uid}`]: {
            ...(adminProfile || {}),
            uid: user.uid,
            role: "admin",
            adminRole,
            permissions,
            disabled: false,
            updatedAt: Date.now(),
          },
        };
        const request = await read(`admin/accessRequests/${user.uid}`);
        if (request) updates[`admin/accessRequests/${user.uid}`] = { ...request, status: "approved", reviewedAt: Date.now(), reviewedBy: actor.uid };
        await dbRoot.update(updates);
        await auth.setCustomUserClaims(user.uid, { admin: true, role: "admin", adminRole, permissions });
        await logActivity(actor, { action: "admin_access_granted", targetType: "adminUser", targetId: user.uid, summary: `Granted ${adminRole} access to ${user.email || email}` });
        return { uid: user.uid, email: user.email || email, adminRole, permissions, alreadyAdmin: adminProfile?.role === "admin" };
      }
      case "adminUpdateStaffRole": {
        await authorize(payload.__idToken, "settings");
        const uid = validUid(payload.uid, "administrator account");
        const revoke = payload.revoke === true;
        if (uid === actor.uid && revoke) throw apiError("failed-precondition", "You cannot revoke your own administrator access.", 409);
        if (revoke) {
          await database.ref(`admin/users/${uid}`).update({ role: "customer", adminRole: null, permissions: null, updatedAt: Date.now() });
          await auth.setCustomUserClaims(uid, { admin: false, role: "customer", adminRole: null, permissions: [] });
          await logActivity(actor, { action: "admin_access_revoked", targetType: "adminUser", targetId: uid, summary: `Revoked administrator access for ${uid}` });
          return { uid, revoked: true };
        }
        const adminRole = ["super_admin", "manager", "staff", "viewer"].includes(payload.adminRole) ? payload.adminRole : "staff";
        const permissions = resolvePermissions(adminRole, payload.permissions);
        await database.ref(`admin/users/${uid}`).update({ role: "admin", adminRole, permissions, updatedAt: Date.now() });
        await auth.setCustomUserClaims(uid, { admin: true, role: "admin", adminRole, permissions });
        await logActivity(actor, { action: "admin_role_updated", targetType: "adminUser", targetId: uid, summary: `Updated staff role for ${uid} to ${adminRole}` });
        return { uid, adminRole, permissions };
      }
      case "adminMarkNotificationRead": {
        await authorize(payload.__idToken, "notifications");
        const notifications = await read("admin/notifications") || {};
        if (payload.markAll === true) {
          const updates = {};
          Object.entries(notifications).forEach(([id, item]) => {
            if (item && item.read !== true) {
              updates[`admin/notifications/${id}/read`] = true;
              updates[`admin/notifications/${id}/readAt`] = Date.now();
              updates[`admin/notifications/${id}/readBy`] = actor.uid;
            }
          });
          if (Object.keys(updates).length) await dbRoot.update(updates);
          return { markedCount: Object.keys(updates).length / 3 };
        }
        const notificationId = validKey(payload.notificationId, "notification");
        const notification = await read(`admin/notifications/${notificationId}`);
        if (!notification) throw apiError("not-found", "Notification not found.", 404);
        await database.ref(`admin/notifications/${notificationId}`).update({ read: true, readAt: Date.now(), readBy: actor.uid });
        return { notificationId, read: true };
      }
      case "adminBroadcastOfferNotification": {
        await authorize(payload.__idToken, "discounts");
        const title = String(payload.title || "Sunday Fresh Cuts Offer — Up to 30% Off!").trim().slice(0, 120);
        const body = String(payload.body || "Order fresh goat, sheep & mutton cuts before Saturday night for chilled Sunday delivery.").trim().slice(0, 240);
        const image = String(payload.image || "/hero-butcher.jpg").trim();
        const link = String(payload.link || "/offers").trim();
        const users = await read("users");
        const tokens = [];
        objectEntries(users).forEach(([, user]) => {
          objectEntries(user.notificationTokens).forEach(([, tokenRecord]) => {
            if (typeof tokenRecord.token === "string" && tokenRecord.token) tokens.push(tokenRecord.token);
          });
        });
        if (!tokens.length) return { sentCount: 0, failureCount: 0, message: "No customer notification tokens registered yet." };
        let sentCount = 0;
        let failureCount = 0;
        for (let index = 0; index < tokens.length; index += 500) {
          const response = await messaging.sendEachForMulticast({
            tokens: tokens.slice(index, index + 500),
            data: { title, body, image, link, icon: "/mekala-logo.png" },
          });
          sentCount += response.successCount;
          failureCount += response.failureCount;
        }
        await logActivity(actor, {
          action: "broadcast_offer_notification",
          targetType: "notification",
          summary: `Sent promotional notification to ${sentCount} customer(s)`,
          metadata: { title, sentCount, failureCount },
        });
        return { sentCount, failureCount };
      }
      case "adminUpdateOrderStatus":
      case "updateOrder":
        await authorize(payload.__idToken, "orders");
        return updateOrder(actor, payload);
      default:
        throw apiError("not-found", "Admin action not found.", 404);
    }
  }

  async function execute(action, payload, idToken) {
    const customerActions = [
      "publicListProducts",
      "publicListCategories",
      "publicGetSettings",
      "ensureProfile",
      "createAdminAccessRequest",
      "registerPushSubscription",
      "createOrder",
      "validateCoupon",
      "listCustomerOrders",
      "getCustomerOrder",
      "listPersonalDiscounts",
      "getRewardProgress",
    ];
    if (customerActions.includes(action)) {
      return customerApi.execute(action, payload || {}, idToken);
    }

    if (![
      "verifyAdmin",
      "adminDashboard",
      "adminGrantAdminAccess",
      "adminUpdateStaffRole",
      "adminListOrders",
      "updateOrder",
      "adminUpdateOrderStatus",
      "adminDeleteProduct",
      "adminListProducts",
      "adminUploadImage",
      "adminUpdateProduct",
      "adminBulkUpdateProducts",
      "adminAdjustInventory",
      "adminSaveCategory",
      "adminDeleteCategory",
      "adminSaveCoupon",
      "adminDeleteCoupon",
      "adminListCustomers",
      "adminUpdateCustomerStatus",
      "adminSavePersonalDiscount",
      "adminDeletePersonalDiscount",
      "adminSaveStoreSettings",
      "adminMarkNotificationRead",
      "adminBroadcastOfferNotification",
    ].includes(action)) {
      throw apiError("not-found", "Admin action not found.", 404);
    }
    const actor = await requireIdToken(idToken);
    const permissionByAction = {
      adminDashboard: "overview",
      adminGrantAdminAccess: "settings",
      adminUpdateStaffRole: "settings",
      adminListOrders: "orders",
      updateOrder: "orders",
      adminUpdateOrderStatus: "orders",
      adminDeleteProduct: "products",
      adminListProducts: "products",
      adminUploadImage: "products",
      adminUpdateProduct: "products",
      adminBulkUpdateProducts: "products",
      adminAdjustInventory: "inventory",
      adminSaveCategory: "categories",
      adminDeleteCategory: "categories",
      adminSaveCoupon: "discounts",
      adminDeleteCoupon: "discounts",
      adminListCustomers: "customers",
      adminUpdateCustomerStatus: "customers",
      adminSavePersonalDiscount: "discounts",
      adminDeletePersonalDiscount: "discounts",
      adminSaveStoreSettings: "settings",
      adminMarkNotificationRead: "notifications",
      adminBroadcastOfferNotification: "discounts",
    };
    if (permissionByAction[action] && !actor.permissions.includes(permissionByAction[action])) {
      throw apiError("permission-denied", `Your role (${actor.adminRole.replace(/_/g, " ")}) does not have permission for ${permissionByAction[action]}.`, 403);
    }
    return dispatch(action, actor, { ...payload, __idToken: idToken });
  }

  return { execute };
}

module.exports = {
  ALL_PERMISSIONS,
  ROLE_PERMISSIONS,
  createStoreApi,
  resolvePermissions,
};
