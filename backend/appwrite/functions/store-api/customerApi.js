const crypto = require("node:crypto");
const defaultProducts = require("../../../catalog.json");

const REWARD_TIERS = [30, 20, 10];
const MAX_ORDER_ITEMS = 20;

function apiError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function entries(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).filter(([, item]) => item && typeof item === "object")
    : [];
}

function localDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function money(value) {
  return Math.round(value * 100) / 100;
}

function normalizeDiscount(discount, id) {
  const discountType = discount.discountType === "fixed" ? "fixed" : "percentage";
  const discountValue = Number(discount.discountValue ?? discount.percent);
  if (!Number.isFinite(discountValue)
    || (discountType === "percentage" && (discountValue <= 0 || discountValue > 90))
    || (discountType === "fixed" && (discountValue <= 0 || discountValue > 10000000))) return null;
  const date = localDate();
  const usageLimit = Number(discount.usageLimit || 1);
  const usageCount = Number(discount.usageCount || 0);
  let status = "available";
  if (discount.deleted || discount.active === false || discount.status === "inactive") status = "inactive";
  else if (discount.expiresAt && discount.expiresAt < date) status = "expired";
  else if (discount.startsAt && discount.startsAt > date) status = "inactive";
  else if ((usageLimit <= 1 && (discount.consumedByOrderId || discount.status === "used"))
    || (usageLimit > 1 && usageCount >= usageLimit)) status = "used";
  else if (discount.reservedByOrderId) status = "applied";
  return {
    id,
    discountId: discount.discountId || id,
    ...discount,
    discountType,
    discountValue,
    percent: discountType === "percentage" ? discountValue : 0,
    status,
  };
}

function eligibleCoupon(coupon, { uid, subtotal, priorOrders, date }) {
  if (!coupon || coupon.deleted || coupon.active !== true) return "This coupon code is inactive or no longer available.";
  if (coupon.customerUid && coupon.customerUid !== uid) return "This coupon code is assigned to another customer.";
  if (coupon.startsAt && coupon.startsAt > date) return `This coupon starts on ${coupon.startsAt}.`;
  if (coupon.expiresAt && coupon.expiresAt < date) return "This coupon code has expired.";
  if (coupon.firstOrderOnly && priorOrders > 0) return "This coupon is valid on first orders only.";
  if (Number(coupon.usageLimit) > 0 && Number(coupon.usageCount || 0) >= Number(coupon.usageLimit)) {
    return "This coupon has reached its maximum usage limit.";
  }
  if (subtotal < Number(coupon.minimumOrderAmount || 0)) {
    return `Minimum order of ₹${Number(coupon.minimumOrderAmount || 0)} is required for this coupon.`;
  }
  const value = Number(coupon.discountValue || 0);
  if (!Number.isFinite(value) || value <= 0 || (coupon.discountType === "fixed" ? value > 10000000 : value > 90)) {
    return "This coupon has an invalid discount configuration.";
  }
  return "";
}

function discountAmount(discount, subtotal) {
  if (!discount || subtotal < Number(discount.minimumOrderAmount || 0)) return 0;
  const amount = discount.discountType === "fixed"
    ? Number(discount.discountValue)
    : subtotal * Number(discount.discountValue) / 100;
  const capped = Number(discount.maximumDiscountAmount || 0) > 0
    ? Math.min(amount, Number(discount.maximumDiscountAmount))
    : amount;
  return money(Math.min(capped, subtotal));
}

function mergeProducts(root) {
  const products = new Map(defaultProducts.map((product) => [product.id, { ...product, status: "active" }]));
  entries(root.products).forEach(([id, product]) => {
    if (product.deleted) products.delete(id);
    else products.set(id, { ...products.get(id), ...product, id });
  });
  entries(root.catalog?.products).forEach(([id, product]) => {
    if (product.deleted) products.delete(id);
    else products.set(id, { ...products.get(id), ...product, id });
  });
  return products;
}

function normalizedPhone(phone) {
  return String(phone || "").replace(/[^\d+]/g, "");
}

function canViewArchivedOrder(user, order) {
  const emailMatches = user.emailVerification === true
    && Boolean(user.email)
    && String(order.email || order.customerEmail || "").toLowerCase() === user.email.toLowerCase();
  const phoneMatches = user.phoneVerification === true
    && Boolean(user.phone)
    && normalizedPhone(order.phone || order.customerPhone) === normalizedPhone(user.phone);
  return emailMatches || phoneMatches;
}

function createCustomerApi({ auth, database, createNotification, collections, projectionError }) {
  async function getUser(jwt) {
    if (!jwt) throw apiError("unauthenticated", "Sign in to continue.", 401);
    try {
      return await auth.verifyIdToken(jwt);
    } catch {
      throw apiError("unauthenticated", "Your Appwrite session is invalid or has expired. Sign in again.", 401);
    }
  }

  async function getOrdersFor(uid) {
    const orders = await database.ref("orders").once("value");
    const ordersById = new Map();
    if (collections) {
      try {
        (await collections.listOrders(uid)).forEach((order) => {
          if (order.id) ordersById.set(order.id, order);
        });
      } catch (error) {
        projectionError?.(error, "orders");
      }
    }
    entries(orders.val())
      .filter(([, order]) => order.uid === uid)
      .forEach(([id, order]) => ordersById.set(id, { id, ...order }));
    return [...ordersById.values()];
  }

  async function getArchiveFor(user) {
    const snapshot = await database.ref("orderArchive").once("value");
    return entries(snapshot.val())
      .filter(([, order]) => canViewArchivedOrder(user, order))
      .map(([id, order]) => ({ ...order, id, archived: true }));
  }

  async function createOrder(user, payload) {
    const items = payload.items;
    if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ORDER_ITEMS) {
      throw apiError("invalid-argument", "Your basket must contain between 1 and 20 products.");
    }
    if (typeof payload.customerName !== "string" || !payload.customerName.trim()) {
      throw apiError("invalid-argument", "Enter the customer's name.");
    }
    if (typeof payload.phone !== "string" || !payload.phone.trim()) {
      throw apiError("invalid-argument", "Enter a phone number for the order.");
    }

    const idempotencyKey = typeof payload.idempotencyKey === "string" ? payload.idempotencyKey : "";
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      throw apiError("invalid-argument", "The order request could not be verified. Please retry checkout.");
    }
    const currentOrders = await getOrdersFor(user.uid);
    const existing = currentOrders.find((order) => order.idempotencyKey === idempotencyKey);
    if (existing) return { order: existing, duplicate: true };

    const rootSnapshot = await database.ref().once("value");
    const root = rootSnapshot.val() || {};
    const productMap = mergeProducts(root);
    const seen = new Set();
    const normalizedItems = items.map((item) => {
      if (!item || typeof item.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(item.id)
        || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 100) {
        throw apiError("invalid-argument", "Your basket contains an invalid product or quantity.");
      }
      const variantId = typeof item.variantId === "string" ? item.variantId.trim() : "";
      const key = `${item.id}::${variantId}`;
      if (seen.has(key)) throw apiError("invalid-argument", "Your basket contains a repeated product.");
      seen.add(key);
      const product = productMap.get(item.id);
      if (!product || product.status === "inactive" || product.deleted) {
        throw apiError("failed-precondition", "A product in your basket is no longer available.", 409);
      }
      const variant = variantId ? product.variants?.find((entry) => entry.id === variantId) : null;
      if (variantId && !variant) throw apiError("failed-precondition", `Selected option for ${product.name} is no longer available.`, 409);
      const unitPrice = money(Number(variant?.price ?? product.price));
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        throw apiError("failed-precondition", "A product in your basket has an invalid price.", 409);
      }
      return {
        id: item.id,
        name: product.name,
        category: product.category,
        weight: variant?.weight || product.weight,
        unitPrice,
        price: unitPrice,
        quantity: item.quantity,
        subtotal: money(unitPrice * item.quantity),
        sku: variant?.sku || product.sku || "",
        ...(variantId ? { variantId, variantLabel: variant.label || variant.weight || "" } : {}),
      };
    });

    const subtotal = money(normalizedItems.reduce((sum, item) => sum + item.subtotal, 0));
    const date = localDate();
    const couponCode = typeof payload.couponCode === "string" ? payload.couponCode.trim().toUpperCase() : "";
    let coupon = null;
    let couponDiscount = 0;
    if (couponCode) {
      coupon = root.coupons?.[couponCode];
      const reason = eligibleCoupon(coupon, {
        uid: user.uid,
        subtotal,
        priorOrders: currentOrders.length,
        date,
      });
      if (reason) throw apiError("failed-precondition", reason, 409);
      couponDiscount = discountAmount({
        discountType: coupon.discountType === "fixed" ? "fixed" : "percentage",
        discountValue: Number(coupon.discountValue),
        minimumOrderAmount: Number(coupon.minimumOrderAmount || 0),
        maximumDiscountAmount: Number(coupon.maximumDiscountAmount || 0),
      }, subtotal);
    }

    const personalDiscountId = payload.personalDiscountApplied && typeof payload.personalDiscountId === "string"
      ? payload.personalDiscountId
      : "";
    const personalDiscount = personalDiscountId
      ? root.customers?.[user.uid]?.personalDiscounts?.[personalDiscountId]
      : null;
    if (personalDiscountId && (!personalDiscount || personalDiscount.deleted || personalDiscount.active !== true
      || (personalDiscount.customerUid && personalDiscount.customerUid !== user.uid)
      || (personalDiscount.expiresAt && personalDiscount.expiresAt < date)
      || (personalDiscount.startsAt && personalDiscount.startsAt > date)
      || Number(personalDiscount.usageCount || 0) >= Number(personalDiscount.usageLimit || 1)
      || personalDiscount.reservedByOrderId)) {
      throw apiError("failed-precondition", "This personal offer is no longer available.", 409);
    }
    const personalDiscountAmount = personalDiscount ? discountAmount({
      discountType: personalDiscount.discountType === "fixed" ? "fixed" : "percentage",
      discountValue: Number(personalDiscount.discountValue ?? personalDiscount.percent),
      minimumOrderAmount: Number(personalDiscount.minimumOrderAmount || 0),
      maximumDiscountAmount: Number(personalDiscount.maximumDiscountAmount || 0),
    }, Math.max(0, subtotal - couponDiscount)) : 0;

    const completedOrders = currentOrders.filter((order) => ["completed", "delivered"].includes(order.status)).length;
    const rewardPercent = user.phoneVerification === true ? REWARD_TIERS[completedOrders] || 0 : 0;
    const rewardApplied = payload.rewardApplied === true;
    if (rewardApplied && (!rewardPercent || Number(payload.rewardPercent) !== rewardPercent)) {
      throw apiError("failed-precondition", "Your phone reward is not available. Refresh your reward balance and try again.", 409);
    }
    const rewardDiscount = rewardApplied ? money(Math.max(0, subtotal - couponDiscount - personalDiscountAmount) * rewardPercent / 100) : 0;
    const afterDiscounts = Math.max(0, subtotal - couponDiscount - personalDiscountAmount - rewardDiscount);

    const settings = root.settings?.general || {};
    const shippingMethod = Array.isArray(settings.shippingMethods)
      ? settings.shippingMethods.find((method) => method.id === payload.shippingMethodId && method.active !== false)
      : null;
    const shippingCharge = payload.fulfillment === "Delivery"
      ? Number(shippingMethod?.charge ?? settings.defaultShippingCharge ?? 0)
      : 0;
    if (!Number.isFinite(shippingCharge) || shippingCharge < 0) throw apiError("failed-precondition", "The store shipping settings are invalid.", 409);
    const taxPercent = settings.taxEnabled === true ? Number(settings.taxRatePercent || 0) : 0;
    const taxAmount = money(afterDiscounts * taxPercent / 100);
    const total = money(afterDiscounts + shippingCharge + taxAmount);
    const orderId = database.ref("orders").push().key;
    const now = Date.now();
    const order = {
      id: orderId,
      uid: user.uid,
      idempotencyKey,
      customerName: payload.customerName.trim().slice(0, 100),
      email: user.email || String(payload.email || "").trim(),
      phone: normalizedPhone(user.phone || payload.phone),
      address: typeof payload.address === "string" ? payload.address.trim().slice(0, 1000) : "",
      deliveryDate: typeof payload.deliveryDate === "string" ? payload.deliveryDate : "",
      fulfillment: payload.fulfillment === "Delivery" ? "Delivery" : "Pickup",
      shippingMethod: shippingMethod?.name || "",
      items: normalizedItems,
      subtotal,
      couponCode,
      couponDiscount,
      personalDiscountId,
      personalDiscountAmount,
      rewardApplied,
      rewardAppliedPercent: rewardApplied ? rewardPercent : 0,
      rewardIndex: rewardApplied ? completedOrders : null,
      rewardReserved: rewardApplied,
      rewardConsumed: false,
      rewardRestored: false,
      personalDiscountReserved: Boolean(personalDiscount),
      personalDiscountConsumed: false,
      personalDiscountRestored: false,
      discountTotal: money(couponDiscount + personalDiscountAmount + rewardDiscount),
      shippingCharge,
      taxAmount,
      total,
      paymentMethod: "cash_on_delivery",
      paymentStatus: "due",
      status: "pending_confirmation",
      createdAt: now,
      updatedAt: now,
      stockDeducted: false,
    };

    const transaction = await database.ref().transaction((currentValue) => {
      const state = currentValue || {};
      if (!state.orders) state.orders = {};
      if (Object.values(state.orders).some((entry) => entry?.uid === user.uid && entry.idempotencyKey === idempotencyKey)) {
        return state;
      }
      for (const item of normalizedItems) {
        const product = state.products?.[item.id] || state.catalog?.products?.[item.id];
        if (!product || !Number.isFinite(Number(product.stockQuantity))) continue;
        if (Number(product.stockQuantity) < item.quantity) {
          throw apiError("failed-precondition", `${item.name} does not have enough stock.`, 409);
        }
        const updated = { ...product, stockQuantity: Number(product.stockQuantity) - item.quantity, updatedAt: now };
        if (state.products?.[item.id]) state.products[item.id] = updated;
        if (state.catalog?.products?.[item.id]) state.catalog.products[item.id] = updated;
        state.inventory = state.inventory || { logs: {} };
        state.inventory.logs = state.inventory.logs || {};
        const logId = database.ref("inventory/logs").push().key;
        state.inventory.logs[logId] = {
          productId: item.id,
          productName: item.name,
          type: "order_sale",
          delta: -item.quantity,
          previousStock: Number(product.stockQuantity),
          newStock: updated.stockQuantity,
          orderId,
          actorUid: user.uid,
          createdAt: now,
        };
        order.stockDeducted = true;
      }
      if (couponCode) {
        state.coupons[couponCode].usageCount = Number(state.coupons[couponCode].usageCount || 0) + 1;
        state.coupons[couponCode].redemptions = state.coupons[couponCode].redemptions || {};
        state.coupons[couponCode].redemptions[orderId] = { uid: user.uid, status: "used", createdAt: now };
      }
      if (personalDiscount) {
        const discount = state.customers[user.uid].personalDiscounts[personalDiscountId];
        discount.usageCount = Number(discount.usageCount || 0) + 1;
        discount.reservedByOrderId = orderId;
        discount.reservedAt = now;
      }
      if (rewardApplied) {
        const rewardId = `reward-${completedOrders}`;
        order.rewardId = rewardId;
        state.rewards = state.rewards || {};
        state.rewards[user.uid] = state.rewards[user.uid] || { redemptions: {} };
        state.rewards[user.uid].redemptions = state.rewards[user.uid].redemptions || {};
        state.rewards[user.uid].redemptions[rewardId] = {
          rewardId,
          customerUid: user.uid,
          orderId,
          rewardIndex: completedOrders,
          discountPercent: rewardPercent,
          status: "reserved",
          reservedAt: now,
          history: { [orderId]: { status: "reserved", createdAt: now } },
        };
      }
      state.orders[orderId] = order;
      return state;
    });
    if (!transaction.committed) throw apiError("internal", "The order could not be saved.", 500);
    await createNotification({
      type: "new_order",
      title: "New order received",
      message: `${order.customerName} placed order #${orderId.slice(-8)}.`,
      severity: "info",
      targetType: "order",
      targetId: orderId,
      link: "/admin/orders",
    });
    return { order: { id: orderId, ...order } };
  }

  async function execute(action, payload, jwt) {
    if (action === "publicListProducts") {
      const snapshot = await database.ref().once("value");
      const root = snapshot.val() || {};
      const products = new Map(defaultProducts.map((product) => [product.id, { ...product, status: "active" }]));
      if (collections) {
        try {
          (await collections.listProducts()).forEach((product) => {
            if (!product.deleted && product.id) products.set(product.id, product);
          });
        } catch (error) {
          projectionError?.(error, "products");
        }
      }
      entries(root.products).forEach(([id, product]) => {
        if (product.deleted) products.delete(id);
        else products.set(id, { ...products.get(id), ...product, id });
      });
      entries(root.catalog?.products).forEach(([id, product]) => {
        if (product.deleted) products.delete(id);
        else products.set(id, { ...products.get(id), ...product, id });
      });
      return {
        products: [...products.values()].filter((product) => payload.includeInactive || product.status !== "inactive"),
      };
    }
    if (action === "publicListCategories") {
      const snapshot = await database.ref("categories").once("value");
      const categories = new Map([
        ["goat", { id: "goat", name: "Goat", slug: "goat", description: "Fresh bone-in and boneless goat cuts.", subcategories: ["Curry Cut", "Boneless", "Biryani Cut"], active: true, sortOrder: 1 }],
        ["sheep", { id: "sheep", name: "Sheep", slug: "sheep", description: "Tender sheep chops, ribs, and shoulder cuts.", subcategories: ["Chops", "Shoulder", "Curry Cut"], active: true, sortOrder: 2 }],
        ["mutton", { id: "mutton", name: "Mutton", slug: "mutton", description: "Fresh mutton mince and slow-cook specials.", subcategories: ["Mince", "Specials"], active: true, sortOrder: 3 }],
      ]);
      entries(snapshot.val()).forEach(([id, category]) => {
        if (category.deleted) categories.delete(id);
        else categories.set(id, { ...category, id, subcategories: Array.isArray(category.subcategories) ? category.subcategories : [] });
      });
      return {
        categories: [...categories.values()]
          .filter((category) => payload.includeInactive || category.active !== false)
          .sort((left, right) => Number(left.sortOrder || 99) - Number(right.sortOrder || 99)),
      };
    }
    if (action === "publicGetSettings") {
      const snapshot = await database.ref("settings/general").once("value");
      return { settings: snapshot.val() || null };
    }

    const user = await getUser(jwt);
    if (action === "ensureProfile") {
      const profileRef = database.ref(`users/${user.uid}/profile`);
      const snapshot = await profileRef.once("value");
      const existing = snapshot.val() || {};
      const profile = {
        ...existing,
        uid: user.uid,
        name: String(payload.name || user.displayName || "").trim().slice(0, 80),
        email: user.email || "",
        phoneNumber: user.phoneNumber || "",
        createdAt: existing.createdAt || Date.now(),
        updatedAt: Date.now(),
      };
      await profileRef.set(profile);
      return { profile };
    }
    if (action === "createAdminAccessRequest") {
      const snapshot = await database.ref(`admin/accessRequests/${user.uid}`).once("value");
      const current = snapshot.val();
      if (current?.status === "approved") throw apiError("failed-precondition", "This account already has administrator access.", 409);
      const now = Date.now();
      const request = {
        uid: user.uid,
        name: String(payload.name || user.displayName || "").trim().slice(0, 80),
        email: user.email || "",
        status: "pending",
        createdAt: current?.createdAt || now,
        updatedAt: now,
      };
      await database.ref(`admin/accessRequests/${user.uid}`).set(request);
      return { request };
    }
    if (action === "registerPushSubscription") {
      const subscription = payload.subscription;
      if (!subscription || typeof subscription.endpoint !== "string" || !subscription.keys?.p256dh || !subscription.keys?.auth) {
        throw apiError("invalid-argument", "The browser push subscription is invalid.");
      }
      const id = crypto.createHash("sha256").update(subscription.endpoint).digest("hex").slice(0, 40);
      await database.ref(`users/${user.uid}/notificationTokens/${id}`).set({
        token: JSON.stringify(subscription),
        updatedAt: Date.now(),
      });
      return { registered: true };
    }
    if (action === "createOrder") return createOrder(user, payload);
    if (action === "validateCoupon") {
      const orders = await getOrdersFor(user.uid);
      const snapshot = await database.ref(`coupons/${String(payload.code || "").trim().toUpperCase()}`).once("value");
      const coupon = snapshot.val();
      const subtotal = Number(payload.subtotal || 0);
      const reason = eligibleCoupon(coupon, { uid: user.uid, subtotal, priorOrders: orders.length, date: localDate() });
      if (reason) return { valid: false, reason, discountAmount: 0 };
      const amount = discountAmount({
        discountType: coupon.discountType === "fixed" ? "fixed" : "percentage",
        discountValue: Number(coupon.discountValue),
        minimumOrderAmount: Number(coupon.minimumOrderAmount || 0),
        maximumDiscountAmount: Number(coupon.maximumDiscountAmount || 0),
      }, subtotal);
      return { valid: true, reason: "", discountAmount: amount, coupon: { ...coupon, code: String(payload.code).toUpperCase() } };
    }
    if (action === "listCustomerOrders") {
      const [orders, archived] = await Promise.all([getOrdersFor(user.uid), getArchiveFor(user)]);
      return {
        orders: [...orders, ...archived].sort((left, right) => Number(right.createdAt || 0) - Number(left.createdAt || 0)),
      };
    }
    if (action === "getCustomerOrder") {
      const orderId = String(payload.orderId || "");
      const liveSnapshot = await database.ref(`orders/${orderId}`).once("value");
      let liveOrder = liveSnapshot.val();
      if (!liveOrder && collections) {
        try {
          liveOrder = await collections.getOrder(orderId);
        } catch (error) {
          projectionError?.(error, "orders");
        }
      }
      if (liveOrder?.uid === user.uid) return { order: { id: orderId, ...liveOrder } };
      const archiveSnapshot = await database.ref(`orderArchive/${orderId}`).once("value");
      const archivedOrder = archiveSnapshot.val();
      if (archivedOrder && canViewArchivedOrder(user, archivedOrder)) {
        return { order: { ...archivedOrder, id: orderId, archived: true } };
      }
      throw apiError("not-found", "Order not found.", 404);
    }
    if (action === "listPersonalDiscounts") {
      const snapshot = await database.ref(`customers/${user.uid}/personalDiscounts`).once("value");
      return { discounts: entries(snapshot.val()).map(([id, discount]) => normalizeDiscount(discount, id)).filter(Boolean) };
    }
    if (action === "getRewardProgress") {
      const [orders, rewardsSnapshot, profileSnapshot] = await Promise.all([
        getOrdersFor(user.uid),
        database.ref(`rewards/${user.uid}/redemptions`).once("value"),
        database.ref(`users/${user.uid}/profile`).once("value"),
      ]);
      const profile = profileSnapshot.val() || {};
      const rewards = entries(rewardsSnapshot.val()).map(([id, reward]) => ({ id, ...reward }));
      const usedIndices = new Set(rewards
        .filter((reward) => ["used", "reserved"].includes(reward.status))
        .map((reward) => reward.rewardIndex));
      const completedOrders = orders.filter((order) => ["completed", "delivered"].includes(order.status)).length;
      const nextIndex = Math.max(completedOrders, Number(profile.rewardUsedCount || 0));
      return {
        verifiedPhone: user.phoneNumber || profile.phoneNumber || "",
        accountVerified: user.phoneVerification === true,
        completedOrders,
        usedRewardOrders: Number(profile.rewardUsedCount || 0),
        restoredRewardIndices: profile.restoredRewardIndices || [],
        rewardRedemptions: rewards,
        rewardLevelCount: nextIndex,
        nextDiscountPercent: user.phoneVerification === true && !usedIndices.has(nextIndex) ? REWARD_TIERS[nextIndex] || 0 : 0,
      };
    }
    throw apiError("not-found", "Store API action not found.", 404);
  }

  return { execute };
}

module.exports = { createCustomerApi, canViewArchivedOrder };
