import { asyncHandler } from "../../utils/asyncHandler.js";
import { OrderModel } from "../../models/order.model.js";
import { AddressModel } from "../../models/address.model.js";
import { UserModel } from "../../models/user.model.js";
import { CatalogModel } from "../../models/catalog.model.js";
import { sendPushToUser } from "../../utils/firebasePush.js";

// ========================================================
// 1. PLACE PRODUCT ORDER (POST /api/v1/orders)
// Customer cart se ya direct products array bhej kar order place kar sakta hai
// ========================================================
export const placeProductOrder = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const {
        address_id,
        address: customAddress,
        city: customCity,
        phone: customPhone,
        payment_method = "Cash on Delivery",
        products,
        items,
        clear_cart = true
    } = req.body;

    // 1. User profile fetch karna (default phone fallback ke liye)
    const user = await UserModel.findById(userId);
    const deliveryPhone = customPhone || user?.phone || "";

    if (!deliveryPhone) {
        return res.status(400).json({
            success: false,
            message: "Delivery phone number is required"
        });
    }

    // 2. Delivery address & city resolve karna (pehle saved address_id check karein, warna body address use karein)
    let finalAddress = customAddress ? String(customAddress).trim() : "";
    let deliveryCity = customCity ? String(customCity).trim() : "";

    if (address_id) {
        const savedAddr = await AddressModel.findByIdAndUserId(address_id, userId);
        if (!savedAddr) {
            return res.status(404).json({
                success: false,
                message: "Selected delivery address not found"
            });
        }
        deliveryCity = savedAddr.city || deliveryCity;
        finalAddress = savedAddr.city
            ? `${savedAddr.full_address}, ${savedAddr.city}`
            : savedAddr.full_address;
    } else if (finalAddress && deliveryCity) {
        finalAddress = `${finalAddress}, ${deliveryCity}`;
    }

    if (!finalAddress) {
        return res.status(400).json({
            success: false,
            message: "Delivery address (or valid address_id) is required"
        });
    }

    // Operational city availability check (agar deliveryCity di gayi hai to active cities me check karein)
    if (deliveryCity) {
        const cityCheck = await CatalogModel.checkCityAvailability(deliveryCity);
        if (!cityCheck.isAvailable) {
            return res.status(400).json({
                success: false,
                service_available: false,
                message: `Coming soon! Product delivery is not available in '${deliveryCity}' yet.`,
                available_cities: cityCheck.availableCities
            });
        }
    }

    // 3. Order items determine karna (products/items array ya user_cart se auto-pickup)
    const rawItems = Array.isArray(products)
        ? products
        : (Array.isArray(items) ? items : null);

    let normalizedItems = [];

    if (rawItems && rawItems.length > 0) {
        normalizedItems = rawItems.map(item => ({
            product_id: item.product_id || item.item_id || item.id,
            quantity: Number(item.quantity) || 1
        }));
    } else {
        // Agar body me products nahi bheje hain to customer ke cart se product items uthana
        normalizedItems = await OrderModel.getCartProductItems(userId);
    }

    if (!normalizedItems || normalizedItems.length === 0) {
        return res.status(400).json({
            success: false,
            message: "No products found to order. Please pass products array or add products to your cart."
        });
    }

    // 4. Order create karna (with DB transaction & stock deduction)
    try {
        const order = await OrderModel.createProductOrder({
            userId,
            items: normalizedItems,
            address: finalAddress,
            phone: deliveryPhone,
            payment_method,
            clearCart: clear_cart !== false
        });

        // Non-blocking product order push notification
        sendPushToUser({
            userId,
            title: "Order Placed Successfully 🛍️",
            body: `Your product order ${order.booking_id} (₹${order.total_amount}) has been placed.`,
            type: "order",
            productOrderId: order.id,
            data: { order_id: order.booking_id, status: "pending", type: "order_created" }
        }).catch(err => console.error("Order Push Error:", err.message));

        res.status(201).json({
            success: true,
            message: "Product order placed successfully!",
            order
        });
    } catch (error) {
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            message: error.message || "Failed to place product order"
        });
    }
});

// ========================================================
// 2. PRODUCT ORDERS LIST (GET /api/v1/orders)
// Logged-in customer ke sabhi product orders fetch karna
// ========================================================
export const getProductOrders = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { status, page = 1, limit = 20 } = req.query;

    const result = await OrderModel.getUserOrders(userId, { status, page, limit });

    res.json({
        success: true,
        count: result.orders.length,
        ...result
    });
});

// ========================================================
// 3. TRACK PRODUCT ORDER (GET /api/v1/orders/:id/track)
// Order status timeline, tracking_id aur delivery partner details return karta hai
// ========================================================
export const trackProductOrder = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { id } = req.params;

    const trackingData = await OrderModel.getOrderTrackingDetails(id, userId);

    if (!trackingData) {
        return res.status(404).json({
            success: false,
            message: `Product order '${id}' not found`
        });
    }

    res.json({
        success: true,
        tracking: trackingData
    });
});

// ========================================================
// 4. GET SINGLE PRODUCT ORDER DETAILS (GET /api/v1/orders/:id)
// Single product order ki details fetch karne ke liye helper endpoint
// ========================================================
export const getProductOrderById = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { id } = req.params;

    const orderData = await OrderModel.getOrderTrackingDetails(id, userId);

    if (!orderData) {
        return res.status(404).json({
            success: false,
            message: `Product order '${id}' not found`
        });
    }

    res.json({
        success: true,
        order: orderData
    });
});

// ========================================================
// 5. GET PRODUCT ORDER BILL / INVOICE (GET /api/v1/orders/:id/invoice)
// Product Order ka invoice response PDF format ke hisaab se return karta hai
// ========================================================
export const getProductOrderInvoice = asyncHandler(async (req, res) => {
    const userId = req.user.id;
    const { id } = req.params;

    const orderData = await OrderModel.getOrderTrackingDetails(id, userId);
    if (!orderData) {
        return res.status(404).json({
            success: false,
            message: `Product order '${id}' not found`
        });
    }

    const user = await UserModel.findById(userId);
    const items = (orderData.products || []).map(p => {
        const qty = Number(p.quantity) || 1;
        const unitPrice = Number(p.price ?? p.unit_price) || 0;
        return {
            product_id: p.product_id || null,
            description: p.name,
            qty,
            price: unitPrice,
            total: Math.round(unitPrice * qty * 100) / 100
        };
    });

    const formattedDate = orderData.created_at
        ? new Date(orderData.created_at).toLocaleString("en-IN", {
            timeZone: "Asia/Kolkata",
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true
        })
        : "";

    res.json({
        success: true,
        invoice: {
            company: {
                name: "NOVA BEAUTY",
                tagline: "SALON FEEL AT HOME",
                footer_note: "Thank you for choosing Nova Beauty. This is a computer-generated invoice."
            },
            invoice_number: `INV-${orderData.booking_id}`,
            invoice_date: formattedDate,
            invoice_date_iso: orderData.created_at,
            order_id: orderData.booking_id,
            status: String(orderData.status || "pending").toUpperCase(),
            raw_status: orderData.status || "pending",
            bill_to: {
                name: user?.name || "Customer",
                address: orderData.address || "",
                city: user?.city || "",
                phone: orderData.phone || user?.phone || "",
                email: user?.email || "N/A"
            },
            payment_method: orderData.payment_method || "Cash on Delivery",
            items,
            summary: {
                subtotal: Number(orderData.subtotal) || 0,
                gst_amount: Number(orderData.gst_amount) || 0,
                total: Number(orderData.total_amount) || 0
            }
        }
    });
});
