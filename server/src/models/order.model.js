import { Db_Pool } from "../config/db_conn.js";
import crypto from "crypto";

// Product name clean karne ke liye helper (extra space/tab hatana)
const normalizeProductName = (name) => String(name || "").replace(/\s+/g, " ").trim();

// Purane orders ke "Testing Product (x1), Rohit Pro (x2)" string ko structured array me badalna
const parseOrderProductNames = (productNamesStr) => {
    if (!productNamesStr) return [];
    const merged = new Map();

    productNamesStr
        .split(",")
        .map(part => part.trim())
        .filter(Boolean)
        .forEach(part => {
            const match = part.match(/^(.*)\s+\(x(\d+)\)$/i);
            const rawName = match ? match[1] : part;
            const qty = match ? Number(match[2]) : 1;
            const cleanName = normalizeProductName(rawName);
            const key = cleanName.toLowerCase();

            if (merged.has(key)) {
                merged.get(key).quantity += qty;
            } else {
                merged.set(key, { name: cleanName, quantity: qty });
            }
        });

    return [...merged.values()];
};

// Orders list ke liye inventory table se ek baar me product_id, price aur image URL hydrate karna
const hydrateOrdersWithProducts = async (orders) => {
    if (!orders || orders.length === 0) return [];

    const idsToLookup = [];
    const namesToLookup = [];

    orders.forEach(order => {
        if (order.products_json) {
            try {
                const parsed = JSON.parse(order.products_json);
                if (Array.isArray(parsed)) {
                    parsed.forEach(item => {
                        if (item.image === undefined) {
                            if (item.product_id) idsToLookup.push(item.product_id);
                            else if (item.name) namesToLookup.push(item.name);
                        }
                    });
                    return;
                }
            } catch {
                // fallback below
            }
        }
        if (order.product_names) {
            parseOrderProductNames(order.product_names).forEach(p => namesToLookup.push(p.name));
        }
    });

    const idMap = {};
    const nameMap = {};
    const uniqueIds = [...new Set(idsToLookup)].filter(Boolean);
    const uniqueNames = [...new Set(namesToLookup.map(n => n.toLowerCase()))].filter(Boolean);

    if (uniqueIds.length > 0 || uniqueNames.length > 0) {
        const conditions = [];
        const params = [];
        if (uniqueIds.length > 0) {
            conditions.push("id IN (?)");
            params.push(uniqueIds);
        }
        if (uniqueNames.length > 0) {
            conditions.push("LOWER(TRIM(REPLACE(name, CHAR(9), ''))) IN (?)");
            params.push(uniqueNames);
        }

        const [invRows] = await Db_Pool.query(
            `SELECT id, name, sale_price, image FROM inventory WHERE ${conditions.join(" OR ")} ORDER BY id DESC`,
            params
        );
        invRows.forEach(p => {
            idMap[p.id] = p;
            const norm = normalizeProductName(p.name).toLowerCase();
            // Pehli active/latest match ko store karein
            if (!nameMap[norm]) nameMap[norm] = p;
        });
    }

    return orders.map(order => {
        let productsList = [];
        if (order.products_json) {
            try {
                const parsed = JSON.parse(order.products_json);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    productsList = parsed.map(item => {
                        const inv = (item.product_id && idMap[item.product_id]) ||
                            (item.name && nameMap[normalizeProductName(item.name).toLowerCase()]);
                        return {
                            ...item,
                            price: item.price ?? item.unit_price ?? (inv ? Number(inv.sale_price) : null),
                            image: item.image ?? (inv ? inv.image : null)
                        };
                    });
                }
            } catch {
                productsList = [];
            }
        }

        if (productsList.length === 0 && order.product_names) {
            productsList = parseOrderProductNames(order.product_names).map(item => {
                const inv = nameMap[item.name.toLowerCase()];
                return {
                    product_id: inv ? inv.id : null,
                    name: inv ? normalizeProductName(inv.name) : item.name,
                    quantity: item.quantity,
                    price: inv ? Number(inv.sale_price) : null,
                    image: inv ? inv.image : null
                };
            });
        }

        return {
            productsList,
            primaryImage: productsList.find(p => p.image)?.image || null
        };
    });
};

// Order tracking milestones helper (Current status ke hisaab se step-by-step timeline banata hai)
const buildOrderTimeline = (status, createdAt) => {
    const normalized = (status || "pending").toLowerCase();

    // Agar order cancel ho gaya ho to special cancelled timeline return karein
    if (normalized === "cancelled") {
        return [
            { step: "Order Placed", key: "pending", completed: true, is_current: false, description: "Your product order has been received" },
            { step: "Cancelled", key: "cancelled", completed: true, is_current: true, description: "This order was cancelled" }
        ];
    }

    const stages = [
        { step: "Order Placed", key: "pending", description: "Your order has been placed successfully" },
        { step: "Confirmed & Assigned", key: "assigned", description: "Seller confirmed your order and assigned a delivery partner" },
        { step: "Shipped / Out for Delivery", key: "out_for_delivery", description: "Your order is on the way to your doorstep" },
        { step: "Delivered", key: "completed", description: "Order delivered successfully" }
    ];

    // Status ko stage index me map karna
    const statusIndexMap = {
        pending: 0,
        confirmed: 1,
        assigned: 1,
        packed: 1,
        shipped: 2,
        out_for_delivery: 2,
        in_progress: 2,
        completed: 3,
        delivered: 3
    };

    const currentIndex = statusIndexMap[normalized] ?? 0;

    return stages.map((stage, idx) => ({
        ...stage,
        completed: idx <= currentIndex,
        is_current: idx === currentIndex,
        timestamp: idx === 0 ? createdAt : null
    }));
};

export const OrderModel = {
    // 1. Unique Product Order ID generate karna (e.g. PRD-988D5A)
    generateOrderId: () => {
        const randomHex = crypto.randomBytes(3).toString("hex").toUpperCase();
        return `PRD-${randomHex}`;
    },

    // 2. 6-digit Delivery Verification OTP generate karna
    generateDeliveryOTP: () => {
        return Math.floor(100000 + Math.random() * 900000).toString();
    },

    // 3. User ke cart se sirf product items fetch karna (Checkout fallback ke liye)
    getCartProductItems: async (userId) => {
        const [rows] = await Db_Pool.query(
            "SELECT item_id AS product_id, quantity FROM user_cart WHERE user_id = ? AND item_type = 'product'",
            [userId]
        );
        return rows;
    },

    // 4. Naya Product Order place karna (Transaction ke sath stock check + deduction + cart cleanup)
    createProductOrder: async ({
        userId,
        items,
        address,
        phone,
        payment_method = "Cash on Delivery",
        clearCart = true
    }) => {
        const conn = await Db_Pool.getConnection();

        try {
            await conn.beginTransaction();

            const productIds = [...new Set(items.map(i => Number(i.product_id)).filter(Boolean))];
            if (productIds.length === 0) {
                throw Object.assign(new Error("Valid product_id values are required"), { statusCode: 400 });
            }

            // Row lock ke sath inventory details fetch karna taaki concurrent orders me stock mismatch na ho
            const [dbProducts] = await conn.query(
                `SELECT id, name, image, vendor_id, qty, sale_price, gst_percentage 
                 FROM inventory 
                 WHERE id IN (?) AND status = 'active' AND shop = 1 
                 FOR UPDATE`,
                [productIds]
            );

            const productMap = {};
            dbProducts.forEach(p => {
                productMap[p.id] = p;
            });

            let subtotal = 0;
            let totalGstAmount = 0;
            let primaryVendorId = 0;
            const productNameParts = [];
            const orderedItemsSummary = [];

            // Har item ka stock aur price verify karna
            for (const item of items) {
                const pid = Number(item.product_id);
                const qty = Number(item.quantity) || 1;
                const product = productMap[pid];

                if (!product) {
                    throw Object.assign(new Error(`Product with ID ${pid} is unavailable or not found`), { statusCode: 404 });
                }

                if (qty <= 0) {
                    throw Object.assign(new Error(`Invalid quantity for product ${product.name}`), { statusCode: 400 });
                }

                if (Number(product.qty) < qty) {
                    throw Object.assign(
                        new Error(`Insufficient stock for '${product.name}' (Available: ${product.qty})`),
                        { statusCode: 400 }
                    );
                }

                const unitPrice = Number(product.sale_price);
                const lineSubtotal = unitPrice * qty;
                const gstPct = Number(product.gst_percentage) || 0;
                const lineGst = (lineSubtotal * gstPct) / 100;

                subtotal += lineSubtotal;
                totalGstAmount += lineGst;

                if (!primaryVendorId && product.vendor_id) {
                    primaryVendorId = Number(product.vendor_id);
                }

                productNameParts.push(`${product.name} (x${qty})`);
                orderedItemsSummary.push({
                    product_id: pid,
                    name: normalizeProductName(product.name),
                    quantity: qty,
                    price: unitPrice,
                    unit_price: unitPrice,
                    gst_percentage: gstPct,
                    line_total: Math.round((lineSubtotal + lineGst) * 100) / 100,
                    image: product.image || null
                });

                // Inventory se stock kam karna
                const [stockUpdate] = await conn.query(
                    "UPDATE inventory SET qty = qty - ? WHERE id = ? AND qty >= ?",
                    [qty, pid, qty]
                );

                if (stockUpdate.affectedRows === 0) {
                    throw Object.assign(new Error(`Out of stock while processing '${product.name}'`), { statusCode: 400 });
                }
            }

            subtotal = Math.round(subtotal * 100) / 100;
            totalGstAmount = Math.round(totalGstAmount * 100) / 100;
            const effectiveGstPct = subtotal > 0 ? Math.round((totalGstAmount / subtotal) * 10000) / 100 : 0;
            const totalAmount = Math.round((subtotal + totalGstAmount) * 100) / 100;

            const bookingId = OrderModel.generateOrderId();
            const deliveryOtp = OrderModel.generateDeliveryOTP();
            const productNamesStr = productNameParts.join(", ");

            // product_orders table me naya order insert karna
            const orderPayload = {
                user_id: userId,
                booking_id: bookingId,
                product_names: productNamesStr,
                products_json: JSON.stringify(orderedItemsSummary),
                total_amount: totalAmount,
                subtotal: subtotal,
                gst_amount: totalGstAmount,
                gst_percentage: effectiveGstPct,
                status: "pending",
                payment_method: payment_method,
                address: address,
                phone: phone,
                tracking_id: null,
                extra_price: 0.00,
                extra_reason: null,
                vendor_id: primaryVendorId || 0,
                beautician_id: 0,
                otp: deliveryOtp,
                rating: 0,
                refund_status: "none"
            };

            const [insertResult] = await conn.query(
                "INSERT INTO product_orders SET ?",
                [orderPayload]
            );

            // Agar clearCart enabled hai to user_cart se ordered products hata dena
            if (clearCart) {
                await conn.query(
                    "DELETE FROM user_cart WHERE user_id = ? AND item_type = 'product' AND item_id IN (?)",
                    [userId, productIds]
                );
            }

            await conn.commit();

            return {
                id: insertResult.insertId,
                order_id: bookingId,
                booking_id: bookingId,
                product_names: productNamesStr,
                image: orderedItemsSummary[0]?.image || null,
                products: orderedItemsSummary,
                items: orderedItemsSummary,
                subtotal,
                gst_amount: totalGstAmount,
                gst_percentage: effectiveGstPct,
                total_amount: totalAmount,
                status: "pending",
                payment_method,
                address,
                phone,
                otp: deliveryOtp,
                tracking_id: null
            };
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    },

    // 5. Logged-in user ke sabhi product orders fetch karna (Pagination + Status filter ke sath)
    getUserOrders: async (userId, { status, page = 1, limit = 20 }) => {
        const offset = (Number(page) - 1) * Number(limit);
        let whereClauses = ["user_id = ?"];
        const params = [userId];

        if (status) {
            const normalized = status.toLowerCase();
            if (normalized === "upcoming" || normalized === "active") {
                whereClauses.push("status IN ('pending', 'confirmed', 'assigned', 'packed', 'shipped', 'out_for_delivery', 'in_progress')");
            } else {
                whereClauses.push("LOWER(status) = ?");
                params.push(normalized);
            }
        }

        const whereSQL = "WHERE " + whereClauses.join(" AND ");

        // Total count nikalna
        const [countRows] = await Db_Pool.query(
            `SELECT COUNT(*) AS total FROM product_orders ${whereSQL}`,
            params
        );
        const total = countRows[0]?.total || 0;

        // Paginated orders list fetch karna
        const [rows] = await Db_Pool.query(
            `SELECT id, booking_id, product_names, products_json, subtotal, gst_amount, gst_percentage, total_amount,
                    extra_price, extra_reason, status, payment_method, address, phone, tracking_id,
                    otp, rating, refund_status, review_text, vendor_id, beautician_id, created_at
             FROM product_orders
             ${whereSQL}
             ORDER BY id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        const hydratedList = await hydrateOrdersWithProducts(rows);

        return {
            total,
            page: Number(page),
            limit: Number(limit),
            totalPages: Math.ceil(total / Number(limit)),
            orders: rows.map((row, idx) => {
                const { products_json, ...rest } = row;
                return {
                    ...rest,
                    order_id: row.booking_id,
                    image: hydratedList[idx]?.primaryImage || null,
                    products: hydratedList[idx]?.productsList || []
                };
            })
        };
    },

    // 6. Single order details & live tracking timeline fetch karna (ID ya PRD-XXXXXX se)
    getOrderTrackingDetails: async (orderIdentifier, userId) => {
        const isNumeric = /^\d+$/.test(String(orderIdentifier));
        const whereClause = isNumeric
            ? "(po.id = ? OR po.booking_id = ?) AND po.user_id = ?"
            : "po.booking_id = ? AND po.user_id = ?";
        const params = isNumeric
            ? [orderIdentifier, orderIdentifier, userId]
            : [orderIdentifier, userId];

        const [rows] = await Db_Pool.query(
            `SELECT po.*,
                    b.name AS delivery_partner_name,
                    b.phone AS delivery_partner_phone,
                    b.profile_pic AS delivery_partner_image,
                    b.rating AS delivery_partner_rating,
                    b.current_lat AS delivery_partner_lat,
                    b.current_lon AS delivery_partner_lon,
                    v.name AS vendor_name,
                    v.city AS vendor_city
             FROM product_orders po
             LEFT JOIN users b ON po.beautician_id = b.id AND po.beautician_id > 0
             LEFT JOIN vendors v ON po.vendor_id = v.id AND po.vendor_id > 0
             WHERE ${whereClause}
             LIMIT 1`,
            params
        );

        const order = rows[0];
        if (!order) return null;

        const [hydrated] = await hydrateOrdersWithProducts([order]);

        return {
            id: order.id,
            order_id: order.booking_id,
            booking_id: order.booking_id,
            product_names: order.product_names,
            image: hydrated?.primaryImage || null,
            products: hydrated?.productsList || [],
            status: order.status,
            tracking_id: order.tracking_id,
            otp: order.otp,
            subtotal: order.subtotal,
            gst_amount: order.gst_amount,
            total_amount: order.total_amount,
            payment_method: order.payment_method,
            address: order.address,
            phone: order.phone,
            created_at: order.created_at,
            vendor: order.vendor_id > 0 ? {
                id: order.vendor_id,
                name: order.vendor_name,
                city: order.vendor_city
            } : null,
            delivery_partner: order.beautician_id > 0 ? {
                id: order.beautician_id,
                name: order.delivery_partner_name,
                phone: order.delivery_partner_phone,
                image: order.delivery_partner_image,
                rating: order.delivery_partner_rating,
                lat: order.delivery_partner_lat,
                lng: order.delivery_partner_lon
            } : null,
            timeline: buildOrderTimeline(order.status, order.created_at)
        };
    }
};
