import { Db_Pool } from "../config/db_conn.js";

export const ReviewModel = {
    // 1. Appointment ke liye rating aur review_text save karna (aur beautician avg rating update karna)
    submitAppointmentReview: async ({ bookingIdentifier, userId, rating, reviewText }) => {
        const isNumeric = /^\d+$/.test(String(bookingIdentifier));
        const whereClause = isNumeric
            ? "(id = ? OR booking_id = ?) AND user_id = ?"
            : "booking_id = ? AND user_id = ?";
        const params = isNumeric
            ? [bookingIdentifier, bookingIdentifier, userId]
            : [bookingIdentifier, userId];

        const [rows] = await Db_Pool.query(
            `SELECT id, booking_id, beautician_id, service_name, status, rating, review_text 
             FROM appointments WHERE ${whereClause} LIMIT 1`,
            params
        );

        const appointment = rows[0];
        if (!appointment) {
            return { error: "Appointment not found", statusCode: 404 };
        }

        if ((appointment.status || "").toLowerCase() !== "completed") {
            return { error: "You can only review a completed appointment", statusCode: 400 };
        }

        await Db_Pool.query(
            "UPDATE appointments SET rating = ?, review_text = ? WHERE id = ? AND user_id = ?",
            [rating, reviewText, appointment.id, userId]
        );

        // Agar beautician assigned thi to uski average rating update karein
        if (appointment.beautician_id && Number(appointment.beautician_id) > 0) {
            await Db_Pool.query(
                `UPDATE users u
                 SET u.rating = (
                     SELECT ROUND(AVG(a.rating), 2)
                     FROM appointments a
                     WHERE a.beautician_id = ? AND a.rating > 0
                 )
                 WHERE u.id = ?`,
                [appointment.beautician_id, appointment.beautician_id]
            );
        }

        return {
            review: {
                id: appointment.id,
                type: "appointment",
                booking_id: appointment.booking_id,
                item_name: appointment.service_name,
                rating,
                review_text: reviewText
            }
        };
    },

    // 2. Product Order ke liye rating aur review_text save karna
    submitProductOrderReview: async ({ orderIdentifier, userId, rating, reviewText }) => {
        const isNumeric = /^\d+$/.test(String(orderIdentifier));
        const whereClause = isNumeric
            ? "(id = ? OR booking_id = ?) AND user_id = ?"
            : "booking_id = ? AND user_id = ?";
        const params = isNumeric
            ? [orderIdentifier, orderIdentifier, userId]
            : [orderIdentifier, userId];

        const [rows] = await Db_Pool.query(
            `SELECT id, booking_id, product_names, status, rating, review_text 
             FROM product_orders WHERE ${whereClause} LIMIT 1`,
            params
        );

        const order = rows[0];
        if (!order) {
            return { error: "Product order not found", statusCode: 404 };
        }

        const status = (order.status || "").toLowerCase();
        if (status !== "completed" && status !== "delivered") {
            return { error: "You can only review a delivered/completed product order", statusCode: 400 };
        }

        await Db_Pool.query(
            "UPDATE product_orders SET rating = ?, review_text = ? WHERE id = ? AND user_id = ?",
            [rating, reviewText, order.id, userId]
        );

        return {
            review: {
                id: order.id,
                type: "product",
                booking_id: order.booking_id,
                item_name: order.product_names,
                rating,
                review_text: reviewText
            }
        };
    },

    // 3. Public Reviews & Testimonials fetch karna (Filters: type, service_id, service_name, min_rating, city, only_with_text)
    getReviews: async ({
        type = "appointment",
        service_id,
        service_name,
        product_name,
        beautician_id,
        city,
        min_rating = 1,
        only_with_text = false,
        page = 1,
        limit = 20
    }) => {
        const offset = (Number(page) - 1) * Number(limit);

        // Product Order reviews fetch karne ka case
        if (type === "product") {
            const whereClauses = ["po.rating >= ?"];
            const params = [Number(min_rating) || 1];

            if (only_with_text) {
                whereClauses.push("po.review_text IS NOT NULL AND TRIM(po.review_text) != ''");
            }
            if (product_name) {
                whereClauses.push("po.product_names LIKE ?");
                params.push(`%${product_name}%`);
            }

            const whereSQL = "WHERE " + whereClauses.join(" AND ");

            const [statsRows] = await Db_Pool.query(
                `SELECT COUNT(*) AS total,
                        ROUND(AVG(po.rating), 2) AS average_rating,
                        SUM(CASE WHEN po.rating = 5 THEN 1 ELSE 0 END) AS star_5,
                        SUM(CASE WHEN po.rating = 4 THEN 1 ELSE 0 END) AS star_4,
                        SUM(CASE WHEN po.rating = 3 THEN 1 ELSE 0 END) AS star_3,
                        SUM(CASE WHEN po.rating = 2 THEN 1 ELSE 0 END) AS star_2,
                        SUM(CASE WHEN po.rating = 1 THEN 1 ELSE 0 END) AS star_1
                 FROM product_orders po ${whereSQL}`,
                params
            );

            const [rows] = await Db_Pool.query(
                `SELECT po.id, po.booking_id, po.product_names AS item_name, po.rating, po.review_text, po.created_at,
                        COALESCE(u.name, 'Customer') AS customer_name, u.profile_pic AS customer_image
                 FROM product_orders po
                 LEFT JOIN users u ON po.user_id = u.id
                 ${whereSQL}
                 ORDER BY po.id DESC
                 LIMIT ? OFFSET ?`,
                [...params, Number(limit), Number(offset)]
            );

            const stats = statsRows[0] || {};
            const total = Number(stats.total) || 0;

            return {
                total,
                page: Number(page),
                limit: Number(limit),
                totalPages: Math.ceil(total / Number(limit)),
                summary: {
                    total_reviews: total,
                    average_rating: Number(stats.average_rating) || 0,
                    rating_breakdown: {
                        5: Number(stats.star_5) || 0,
                        4: Number(stats.star_4) || 0,
                        3: Number(stats.star_3) || 0,
                        2: Number(stats.star_2) || 0,
                        1: Number(stats.star_1) || 0
                    }
                },
                reviews: rows.map(r => ({ ...r, type: "product" }))
            };
        }

        // Default: Service Appointments reviews
        const whereClauses = ["a.rating >= ?"];
        const params = [Number(min_rating) || 1];

        if (only_with_text) {
            whereClauses.push("a.review_text IS NOT NULL AND TRIM(a.review_text) != ''");
        }
        if (city) {
            whereClauses.push("LOWER(TRIM(a.city)) = LOWER(TRIM(?))");
            params.push(city);
        }
        if (beautician_id) {
            whereClauses.push("a.beautician_id = ?");
            params.push(Number(beautician_id));
        }
        if (service_id) {
            // service_id ke basis par service name nikal kar appointments me match karein
            const [svc] = await Db_Pool.query("SELECT name FROM services WHERE id = ? LIMIT 1", [service_id]);
            if (svc[0]?.name) {
                whereClauses.push("(a.service_id = ? OR a.service_name LIKE ?)");
                params.push(Number(service_id), `%${svc[0].name.trim()}%`);
            } else {
                whereClauses.push("a.service_id = ?");
                params.push(Number(service_id));
            }
        } else if (service_name) {
            whereClauses.push("a.service_name LIKE ?");
            params.push(`%${service_name}%`);
        }

        const whereSQL = "WHERE " + whereClauses.join(" AND ");

        const [statsRows] = await Db_Pool.query(
            `SELECT COUNT(*) AS total,
                    ROUND(AVG(a.rating), 2) AS average_rating,
                    SUM(CASE WHEN a.rating = 5 THEN 1 ELSE 0 END) AS star_5,
                    SUM(CASE WHEN a.rating = 4 THEN 1 ELSE 0 END) AS star_4,
                    SUM(CASE WHEN a.rating = 3 THEN 1 ELSE 0 END) AS star_3,
                    SUM(CASE WHEN a.rating = 2 THEN 1 ELSE 0 END) AS star_2,
                    SUM(CASE WHEN a.rating = 1 THEN 1 ELSE 0 END) AS star_1
             FROM appointments a ${whereSQL}`,
            params
        );

        const [rows] = await Db_Pool.query(
            `SELECT a.id, a.booking_id, a.service_id, a.beautician_id, a.service_name AS item_name,
                    COALESCE(NULLIF(TRIM(a.customer_name), ''), u.name, 'Customer') AS customer_name,
                    u.profile_pic AS customer_image,
                    b.name AS beautician_name,
                    a.city, a.rating, a.review_text, a.created_at
             FROM appointments a
             LEFT JOIN users u ON a.user_id = u.id
             LEFT JOIN users b ON a.beautician_id = b.id
             ${whereSQL}
             ORDER BY a.id DESC
             LIMIT ? OFFSET ?`,
            [...params, Number(limit), Number(offset)]
        );

        const stats = statsRows[0] || {};
        const total = Number(stats.total) || 0;

        return {
            total,
            page: Number(page),
            limit: Number(limit),
            totalPages: Math.ceil(total / Number(limit)),
            summary: {
                total_reviews: total,
                average_rating: Number(stats.average_rating) || 0,
                rating_breakdown: {
                    5: Number(stats.star_5) || 0,
                    4: Number(stats.star_4) || 0,
                    3: Number(stats.star_3) || 0,
                    2: Number(stats.star_2) || 0,
                    1: Number(stats.star_1) || 0
                }
            },
            reviews: rows.map(r => ({ ...r, type: "appointment" }))
        };
    },

    // 4. Logged-in customer ke khud ke diye gaye sabhi reviews (Appointments + Product Orders)
    getUserReviews: async (userId) => {
        const [apptReviews] = await Db_Pool.query(
            `SELECT id, 'appointment' AS type, booking_id, service_name AS item_name, rating, review_text, city, created_at
             FROM appointments
             WHERE user_id = ? AND rating > 0
             ORDER BY id DESC`,
            [userId]
        );

        const [productReviews] = await Db_Pool.query(
            `SELECT id, 'product' AS type, booking_id, product_names AS item_name, rating, review_text, NULL AS city, created_at
             FROM product_orders
             WHERE user_id = ? AND rating > 0
             ORDER BY id DESC`,
            [userId]
        );

        const combined = [...apptReviews, ...productReviews].sort(
            (a, b) => new Date(b.created_at) - new Date(a.created_at)
        );
        return combined;
    }
};
